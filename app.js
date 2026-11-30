/* Vector V2 (Bin picking) dashboard: decrypts the lab's state and the live feed in the browser and renders them.
   Data: raw.githubusercontent.com/aiZKP/attune_pipeline/data/state.enc.json (the lab's state, on every publish) and
   signals.enc.json (the live feed, every minute, read through the GitHub API). ?src=local reads ./data/ instead.
   Every string from the data is inserted with textContent. */
"use strict";
(function () {
  const params = new URLSearchParams(location.search);
  const CONF = {
    dataBase: params.get("src") === "local" ? "./data/" : "https://raw.githubusercontent.com/aiZKP/attune_pipeline/data/",
    signalsApi: "https://api.github.com/repos/aiZKP/attune_pipeline/contents/signals.enc.json?ref=data",
    stateMs: 60000, signalsMs: 20000, keyStore: "attune.key.v1",
  };

  // ------------------------------------------------------------------------------------------ utils
  const $ = (sel, r) => (r || document).querySelector(sel);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  function h(tag, props) {
    const e = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") e.className = v;
        else if (k === "text") e.textContent = v;
        else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (let i = 2; i < arguments.length; i++) append(e, arguments[i]);
    return e;
  }
  function append(e, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach((x) => append(e, x)); return; }
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  const SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, text) {
    const e = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k of Object.keys(attrs)) if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const isNum = (x) => typeof x === "number" && isFinite(x);
  const fmtInt = (n) => (isNum(n) ? n.toLocaleString("en-US") : "—");
  const pct1 = (x) => (isNum(x) ? (100 * x).toFixed(1) + "%" : "—");
  // half up on the written decimals: 0.4685 shows as 0.469, as Session A writes it
  const score3 = (x) => (isNum(x) ? (Math.round(x * 1000 + 1e-9) / 1000).toFixed(3) : "—");
  const b64d = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  function b64e(u8) { let o = ""; u8.forEach((b) => { o += String.fromCharCode(b); }); return btoa(o); }
  function ago(iso) {
    const t = Date.parse(iso);
    if (!isFinite(t)) return "—";
    const sec = Math.max(0, (Date.now() - t) / 1000);
    if (sec < 90) return Math.round(sec) + " s ago";
    if (sec < 5400) return Math.round(sec / 60) + " min ago";
    if (sec < 172800) return Math.round(sec / 3600) + " h ago";
    return Math.round(sec / 86400) + " days ago";
  }
  function until(iso) {
    const ms = Date.parse(iso) - Date.now();
    if (!isFinite(ms)) return "—";
    if (ms <= 0) return "ended";
    const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60);
    return d > 0 ? d + " d " + hh + " h" : hh > 0 ? hh + " h " + (m % 60) + " min" : m + " min";
  }
  function when(iso) {
    const t = Date.parse(iso);
    return isFinite(t) ? new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : String(iso || "—");
  }
  const owner = (image) => String(image || "").replace(/^ghcr\.io\//, "").split("@")[0];
  const TZ = "Europe/Berlin";   // the rounds run on CET
  const fmtDay = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: TZ });
  const fmtCET = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  // ------------------------------------------------------------------------------------------ crypto and data
  async function deriveRaw(pass, saltB64, iter) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: b64d(saltB64), iterations: iter }, base, 256);
    return new Uint8Array(bits);
  }
  async function decryptBlob(blob, raw) {
    const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["decrypt"]);
    let bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(blob.iv) }, key, b64d(blob.ct)));
    if (blob.z === "gzip") {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function getJSON(name) {
    const r = await fetch(CONF.dataBase + name + "?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(name + ": HTTP " + r.status);
    return r.json();
  }
  async function getSignalsBlob() {
    if (params.get("src") !== "local") {
      try {
        const r = await fetch(CONF.signalsApi, { cache: "no-cache", headers: { Accept: "application/vnd.github.raw+json" } });
        if (r.ok) return [await r.json(), "live"];
      } catch (e) { /* the delayed copy below */ }
    }
    return [await getJSON("signals.enc.json"), "delayed"];
  }

  let BLOB = null, STATE = null, RAW = null, SIG = null, SIG_CT = null, SIG_SRC = "", SIG_ERR = "", sigBusy = false, stateBusy = false;
  // round: the round the viewer picked in the round selector (null: the running round)
  const UI = { tab: store.get("attune.v2.tab") || "overview", filter: "all", open: {}, round: null };
  const keyName = () => CONF.keyStore + ":" + (BLOB ? BLOB.salt : "");
  const V2 = () => (SIG && SIG.v2) || {};
  const roundNow = () => { const v = V2(), bp = (STATE && STATE.binpick) || {}; return (v.round && v.round.n) || bp.round || 1; };

  // ------------------------------------------------------------------------------------------ small pieces
  const CHIPS = {
    kept: ["good", "✓", "Kept"], banned: ["critical", "⊘", "Banned"], running: ["info", "▶", "Running"],
    queued: ["neutral", "•", "Queued"], research: ["neutral", "✎", "Research"], invalid: ["serious", "!", "Invalid"],
    tested: ["neutral", "◦", "Tested"], replaced: ["neutral", "–", "Replaced"], used: ["good", "✓", "Used"],
    parked: ["neutral", "■", "Parked"], open: ["info", "?", "Open"], "dead end": ["critical", "✕", "Dead end"],
    ready: ["good", "✓", "Ready"], planned: ["neutral", "•", "Planned"],
    "gate-running": ["info", "▶", "Gate running"], passed: ["good", "✓", "Passed"], "kept for time": ["good", "✓", "Kept for time"],
    withdrawn: ["neutral", "–", "Withdrawn"], not_built: ["neutral", "•", "Not built"], measured: ["neutral", "◦", "Measured"],
  };
  function chip(state, label) {
    const c = CHIPS[state] || ["neutral", "•", state || "—"];
    return h("span", { class: "chip " + c[0] }, h("span", { class: "ico", "aria-hidden": "true", text: c[1] }), label || c[2]);
  }
  function panel(title, sub) {
    const p = h("section", { class: "panel" }, h("h2", { text: title }), sub ? h("p", { class: "sub", text: sub }) : null);
    for (let i = 2; i < arguments.length; i++) append(p, arguments[i]);
    return p;
  }
  function table(heads, rows, cls) {
    const t = h("table", { class: cls || null }, h("thead", null, h("tr", null, heads.map((x) => h("th", { class: x.num ? "num" : null, text: x.t || x })))));
    const tb = h("tbody");
    rows.forEach((r) => tb.append(r instanceof Node ? r : h("tr", null, r.map((c, i) => (c instanceof Node && c.tagName === "TD" ? c : h("td", { class: heads[i] && heads[i].num ? "num" : null }, c))))));
    t.append(tb);
    return h("div", { class: "tablewrap" }, t);
  }
  const methodState = (m) => (m.measured && m.measured.verdict) || m.state || "queued";
  function sixSets(m) {
    const sets = (m.measured && m.measured.sets) || [];
    return sets.find((x) => /six sets/i.test(x.name || "")) || sets.find((x) => (x.n || 0) >= 2000) || null;
  }

  // ------------------------------------------------------------------------------------------ rounds
  // binpick.rounds_data["<n>"] holds one round's facts (label, starts, ends, entry_deadline, checkpoints, goal, board,
  // board_note, rule) and where its data lives: chart, versions and task are each the name of an existing field (of
  // binpick, else of the state) or the data itself. A future round only adds an entry. Rounds 1 and 2 also work
  // without one, from the fields they have always used.
  const ROUND_DEFAULTS = {
    1: { chart: "scores", versions: "scores",
      rule: "One method at a time against the best version on 6,000 scenes; kept only if gained − lost is at least 2·√(gained + lost). Click a row for the details." },
    2: { chart: "progress", versions: "levels2", task: "task2",
      rule: "One method at a time against the base on the same pile scenes; kept only if the mean scene-score gain is at least twice its standard error. Click a row for the details." },
  };
  function field(v) {
    if (typeof v !== "string") return v === undefined ? null : v;
    const bp = STATE.binpick || {};
    return bp[v] !== undefined ? bp[v] : STATE[v] !== undefined ? STATE[v] : null;
  }
  function roundInfo(n) {
    const bp = STATE.binpick || {}, d = Object.assign({}, ROUND_DEFAULTS[n] || {}, (bp.rounds_data || {})[String(n)] || {});
    // the running round's dates come from the live feed (the organisers' API) when it has them
    const cur = roundNow(), live = n === cur ? (V2().round || {}) : {};
    const ends = live.ends || d.ends || (n === cur ? bp.round_ends : null) || null, te = Date.parse(ends);
    const status = d.status || (n < cur ? "closed" : n > cur ? "next" : isFinite(te) && te < Date.now() ? "deciding" : "running");
    return { n, d, label: d.label || "Round " + n, status, starts: live.starts || d.starts || null, ends,
      deadline: d.entry_deadline || null, chart: field(d.chart), versions: field(d.versions) || [], task: field(d.task) };
  }
  function roundNums() {
    const bp = STATE.binpick || {}, set = new Set([1, roundNow()]);
    Object.keys(bp.rounds_data || {}).forEach((k) => { const n = parseInt(k, 10); if (n > 0) set.add(n); });
    if (bp.progress || (bp.levels2 || []).length) set.add(2);
    return Array.from(set).sort((a, b) => a - b);
  }
  const selRound = () => (roundNums().indexOf(UI.round) >= 0 ? UI.round : roundNow());
  const ROUND_WORD = { closed: "closed", running: "running", deciding: "being decided", next: "next" };
  // One row above everything it scopes: the KPIs, the score chart, the versions, the ideas, the methods and the board.
  function roundBar() {
    const sel = selRound();
    return h("div", { class: "roundbar", role: "group", "aria-label": "The round every tab shows" },
      roundNums().map((n) => {
        const r = roundInfo(n);
        return h("button", { type: "button", class: "seg", "aria-pressed": n === sel ? "true" : "false", onclick: () => { UI.round = n; UI.filter = "all"; render(); } },
          r.label, h("span", { class: "st", text: " · " + (ROUND_WORD[r.status] || r.status) }));
      }));
  }
  // The best entries of a round as {uid, score, scenes, block, who}: the live list when it is that round's (for the
  // round before, the list still in its final check), else the board recorded in rounds_data. A live list without
  // top_round is round 1's.
  function boardOf(r) {
    const v = V2(), tr = v.top_round === undefined || v.top_round === null ? 1 : v.top_round;
    const live = (t) => ({ uid: t[0], score: t[1], scenes: t[2], block: t[3], who: owner(t[4]) });
    if (tr === r.n && (v.top || []).length) return { rows: v.top.map(live), src: "live" };
    if (tr === r.n + 1 && (v.top_prev || []).length) return { rows: v.top_prev.map(live), src: "final check" };
    return { rows: (r.d.board || []).map((b) => ({ uid: b.uid, score: b.score, scenes: b.scenes, block: b.block, who: b.who || "" })), src: "recorded" };
  }
  const chartKind = (c) => (Array.isArray(c) ? "solved" : c && typeof c === "object" && (c.ours || c.first) ? "score" : null);
  const chartObj = (r) => (r.chart && !Array.isArray(r.chart) ? r.chart : {});
  // the round's goal and checkpoints win over the chart's own (older data kept a goal band [lo, hi] in the chart)
  const goalOf = (r) => (isNum(r.d.goal) ? r.d.goal : chartObj(r).goal);
  const checkpointsOf = (r) => (r.d.checkpoints || chartObj(r).checkpoints || []).filter(isNum);

  // ------------------------------------------------------------------------------------------ header and KPIs
  function renderStatus() {
    const box = $("#status");
    if (!box) return;
    if (!RAW) { box.replaceChildren(); return; }
    const t = SIG ? Date.parse(SIG.generated) : NaN, age = (Date.now() - t) / 1000;
    const cls = !SIG ? "down" : age < 240 && SIG_SRC === "live" ? "live" : age < 900 ? "late" : "down";
    const txt = !SIG ? "live feed: " + (SIG_ERR || "loading…") : "live feed " + ago(SIG.generated) + (SIG_SRC === "live" ? "" : " (delayed copy)");
    box.replaceChildren(h("span", { class: "dot " + cls, "aria-hidden": "true" }), txt);
    $("#updated").textContent = STATE ? "lab state " + ago(STATE.generated) : "";
  }
  function kpi(label, value, detail, accent) {
    return h("div", { class: "kpi" + (accent ? " accent" : "") }, h("div", { class: "k", text: label }), h("div", { class: "v", text: value }), h("div", { class: "d", text: detail || "" }));
  }
  function renderKpis() {
    const r = roundInfo(selRound()), bp = STATE.binpick || {}, en = (STATE.pipeline || {}).entry || {};
    const board = boardOf(r).rows, lead = board[0], third = board[2];
    const vs = Array.isArray(r.versions) ? r.versions : [], last = vs.length ? vs[vs.length - 1] : null;
    const leader = kpi("Leader", lead ? score3(lead.score) : "—", lead ? (lead.who || "—") + (lead.uid ? " · UID " + lead.uid : "") : "no entry in round " + r.n + " yet");
    const thirdK = kpi("Third place", third ? score3(third.score) : "—", third ? (r.status === "closed" ? "the last paid place" : "a place needs more than this") : "still open");
    const dayOf = (iso) => new Date(Date.parse(iso)).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    const timeOf = (iso) => new Date(Date.parse(iso)).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const timeK = r.status === "closed" ? kpi("Round " + r.n + " ended", r.ends ? dayOf(r.ends) : "—", r.ends ? timeOf(r.ends) + " · closed" : "closed")
      : r.status === "next" ? kpi("Round " + r.n + " starts", r.starts ? dayOf(r.starts) : "—", r.starts ? timeOf(r.starts) + " · in " + until(r.starts) : "not announced yet")
        : kpi("Round " + r.n + " ends in", until(r.ends), r.ends ? when(r.ends) : "");
    const entry = kpi("Our entry", en.uid ? "UID " + en.uid : "—", en.fee_paid ? "fee paid" : "registered · not entered · fee " + (en.fee_tao || 0.1) + " TAO");
    if (last && isNum(last.solved) && last.of) {
      return h("div", { class: "kpis" },
        kpi("Our best version", pct1(last.solved / last.of), last.name + " · " + last.solved + " of " + last.of + " fresh scenes", true),
        kpi("Goal", pct1(isNum(r.d.goal) ? r.d.goal : bp.goal), "every scene solved"), leader, thirdK, timeK, entry);
    }
    const goal = goalOf(r), cps = checkpointsOf(r), has = last && isNum(last.score);
    return h("div", { class: "kpis" },
      kpi("Our round-" + r.n + " score", has ? score3(last.score) : "—", has ? last.name + (isNum(last.picks) ? " · mean of " + fmtInt(last.picks) + " picks" : "") : (r.n === roundNow() && bp.r2_status) || "not measured yet", true),
      kpi("Goal", isNum(goal) ? goal.toFixed(2) : "Top 3", isNum(goal) ? (cps.length ? "checkpoints " + cps.map((x) => x.toFixed(2)).join(" · ") : "mean pick score") : "of round " + r.n),
      leader, thirdK, timeK, entry);
  }

  // ------------------------------------------------------------------------------------------ overview
  function renderPipeline() {
    const pl = STATE.pipeline || {}, stages = pl.stages || [];
    const idx = stages.findIndex((x) => x.id === pl.stage);
    const running = ((STATE.binpick || {}).methods || []).filter((m) => methodState(m) === "running");
    return panel("Pipeline: cycle " + (pl.cycle || "—"), pl.rule_line || ("Best version " + (pl.best || "—") + ". One method at a time: kept only if it gains at least twice its noise on 6,000 scenes."),
      h("ol", { class: "stages" }, stages.map((st, i) => h("li", { class: "stage" + (i < idx ? " done" : i === idx ? " now" : ""), title: st.what || "" },
        h("div", { class: "n", text: st.name }), h("div", { class: "w", text: st.who || "" })))),
      h("div", { class: "note", text: pl.note || "" }),
      running.length ? h("div", { class: "note" }, "Running now: ", running.map((m) => m.id).join(", ")) : null);
  }
  // The live cards alone: shown while binpick.machines_rank is missing.
  function liveMachines(ms, list) {
    if (!list.length) return panel("Computers", "Eight machines: three with 32 cores, three with 38, one pod with 51 CPUs, one with 4", h("div", { class: "empty", text: "No machine status yet." }));
    return panel("Computers", "Eight machines: three with 32 cores, three with 38, one pod with 51 CPUs, one with 4 · checked " + ago(ms.at),
      h("div", { class: "grid three" }, list.map((m) => {
        if (!m.reachable) return h("div", { class: "machine" }, h("div", { class: "name", text: m.name }), h("div", { class: "role", text: m.role || "" }), chip("invalid", "Not reachable"));
        const busy = Math.round(100 * (m.busy || 0));
        return h("div", { class: "machine" },
          h("div", { class: "name" }, m.name, " ", busy >= 15 ? chip("running", "Working") : chip("neutral", "Idle")),
          h("div", { class: "role", text: m.role || "" }),
          h("div", { class: "meter", role: "img", "aria-label": "Load " + busy + " percent" }, h("span", { style: null, "data-w": busy })),
          h("div", { class: "row" }, h("span", { text: "load " + busy + "% of " + m.cores + " cores" }), h("span", { text: (m.mem_used_gb || 0) + " / " + Math.round(m.mem_total_gb || 0) + " GB" })),
          h("div", { class: "doing", text: m.doing || "idle" }));
      })));
  }
  // Session A's speed ranking (binpick.machines_rank, shown in its order) joined by name with each machine's live
  // status from the watcher (load, what runs now). The load is taken against the ranking's usable cores when it
  // names them (the pod shows 104 threads but may use 51).
  function renderMachines() {
    const ms = V2().machines || {}, list = ms.machines || [], bp = STATE.binpick || {}, rank = bp.machines_rank;
    if (!Array.isArray(rank) || !rank.length) return liveMachines(ms, list);
    const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
    const live = {}, seen = {};
    list.forEach((m) => { live[norm(m.name)] = m; });
    const fast = Math.max.apply(null, rank.map((m) => (isNum(m.scenes_per_h) ? m.scenes_per_h : 0)).concat([1e-9]));
    const td = (label, content, cls) => h("td", { "data-label": label, class: cls || null }, content);
    const nowCell = (m, lv) => {
      if (!lv) return h("span", { class: "meta", text: list.length ? "not in the live status" : "no live status yet" });
      if (!lv.reachable) return chip("invalid", "Not reachable");
      const n = parseInt(m.cores, 10), cores = n > 0 ? n : lv.cores, load = Array.isArray(lv.load) ? lv.load[0] : null;
      const busy = Math.round(100 * Math.min(1, isNum(load) && cores ? load / cores : lv.busy || 0));
      return h("div", { class: "now" },
        h("div", { class: "doing" }, busy >= 15 ? chip("running", "Working") : chip("neutral", "Idle"), /^\s*idle\s*$/i.test(lv.doing || "idle") ? null : " " + lv.doing),
        h("div", { class: "loadrow" }, h("div", { class: "meter", role: "img", "aria-label": "Load " + busy + " percent" }, h("span", { "data-w": busy })),
          h("span", { class: "meta", text: busy + "% of " + cores + " cores" })));
    };
    let pos = 0;
    const rows = rank.map((m) => {
      const k = norm(m.name), lv = live[k], measured = isNum(m.scenes_per_h);
      seen[k] = true;
      const hw = [m.cores ? "cores " + m.cores : null, isNum(m.mem_gb) ? fmtInt(m.mem_gb) + " GB" : null, m.docker === true ? "Docker" : m.docker === false ? "no Docker" : null].filter(Boolean).join(" · ");
      return h("tr", null,
        td("Rank", measured ? String(++pos) : "—", "num"),
        td("Machine", [h("strong", { text: m.name || "—" }), m.host ? h("span", { class: "sub2", text: m.host }) : null]),
        td("Hardware", [m.cpu || "—", hw ? h("span", { class: "sub2", text: hw }) : null]),
        td("Scenes / h", measured ? h("span", { class: "speed" }, h("span", { class: "track" }, h("span", { class: "sbar", "data-w": Math.round((100 * m.scenes_per_h) / fast) })), h("span", { text: m.scenes_per_h.toFixed(1) }))
          : h("span", { class: "meta", text: "not measured" }), "num"),
        td("s / pick", isNum(m.s_per_pick) ? m.s_per_pick.toFixed(1) : "—", "num"),
        td("Role", m.role || "—"),
        td("Now", nowCell(m, lv)));
    });
    list.filter((m) => !seen[norm(m.name)]).forEach((m) => rows.push(h("tr", null, td("Rank", "—", "num"), td("Machine", h("strong", { text: m.name || "—" })),
      td("Hardware", h("span", { class: "meta", text: "not in the ranking" })), td("Scenes / h", "—", "num"), td("s / pick", "—", "num"), td("Role", m.role || "—"), td("Now", nowCell({}, m)))));
    return panel("Computers: speed ranking and current jobs", "Session A's ranking (1 first), joined with each machine's live status" + (ms.at ? " · checked " + ago(ms.at) : " · no live status yet"),
      table([{ t: "#", num: true }, "Machine", "Hardware", { t: "Scenes / h", num: true }, { t: "s / pick", num: true }, "Role", "Now (live)"], rows, "stack ranked"),
      bp.machines_rank_note ? h("p", { class: "note", text: bp.machines_rank_note }) : null);
  }
  function applyMeters(root) { root.querySelectorAll("[data-w]").forEach((e) => { e.style.width = Math.max(1, Math.min(100, +e.getAttribute("data-w") || 0)) + "%"; }); }

  // ------------------------------------------------------------------------------------------ charts
  // One chart form for every round: a recessive grid, reference lines labelled in the right margin, our series in the
  // accent and the board in neutral inks, selective value labels, a crosshair that snaps to the nearest measurement
  // with one tooltip listing every series there (keyboard: arrow keys), and the numbers again in a table view. Drawn
  // once the panel is in the page, at the box's own width, so text is never scaled (redrawn on resize).
  function lineChart(cfg) {
    const box = h("div", { class: "chartbox" });
    box.__draw = (w) => drawChart(box, cfg, w);
    return box;
  }
  function drawCharts(root) {
    root.querySelectorAll(".chartbox").forEach((b) => {
      if (!b.__draw) return;
      try { b.__draw(b.clientWidth); } catch (e) { b.replaceChildren(h("div", { class: "empty", text: "This chart failed to draw: " + (e && e.message ? e.message : e) })); }
    });
  }
  // labels sorted by y and pushed apart to at least `gap`, kept within [lo, hi]; each gets ty
  function spread(items, gap, lo, hi) {
    items.sort((a, b) => a.y - b.y);
    items.forEach((it, i) => { it.ty = Math.max(it.y, i ? items[i - 1].ty + gap : lo); });
    for (let i = items.length - 1; i >= 0; i--) { const top = i === items.length - 1 ? hi : items[i + 1].ty - gap; if (items[i].ty > top) items[i].ty = top; }
    return items;
  }
  function legendRow(keys) {
    return h("div", { class: "legend" }, keys.map((k) => h("span", { class: "item" }, h("span", { class: "lk " + k.cls, "aria-hidden": "true" }), k.label)));
  }
  function drawChart(box, c, width) {
    const W = Math.max(300, Math.round(width || 0)), compact = W < 560;
    const H = compact ? 280 : Math.round(Math.min(340, Math.max(280, 0.3 * W)));
    const L = compact ? 34 : 44, R = compact ? 64 : 124, T = c.marks.length ? 34 : 14, B = 28, pw = W - L - R, ph = H - T - B;
    const X = (x) => L + (c.x1 === c.x0 ? pw / 2 : ((x - c.x0) / (c.x1 - c.x0)) * pw);
    const Y = (v) => T + ((c.y1 - v) / (c.y1 - c.y0)) * ph;
    const svg = s("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, role: "group", "aria-label": c.aria });
    const tip = h("div", { class: "tip", hidden: true });
    box.replaceChildren(svg, tip);
    const add = (el) => { svg.append(el); return el; };
    const textW = (el) => { try { return el.getComputedTextLength(); } catch (e) { return 6.5 * (el.textContent || "").length; } };
    // grid, y ticks and the x axis
    const nY = Math.floor((c.y1 - c.y0) / c.ystep + 1e-9);
    for (let i = 0; i <= nY; i++) {
      const v = c.y0 + i * c.ystep;
      add(s("line", { class: "gridline", x1: L, x2: W - R, y1: Y(v), y2: Y(v) }));
      add(s("text", { x: L - 6, y: Y(v) + 4, "text-anchor": "end" }, c.ytick(v)));
    }
    add(s("line", { class: "axis", x1: L, x2: W - R, y1: H - B, y2: H - B }));
    // x labels: a label that would touch the one before it is dropped (on the index axis the last one always stays)
    const xl = [];
    const xlab = (x, text, keep) => {
      const anchor = x < L + 18 ? "start" : x > W - R - 18 ? "end" : "middle", t = add(s("text", { x: x, y: H - B + 17, "text-anchor": anchor }, text)), w = textW(t);
      const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2, prev = xl[xl.length - 1];
      if (prev && x0 < prev.x1 + 8) { if (!keep) { t.remove(); return; } prev.el.remove(); xl.pop(); }
      xl.push({ el: t, x1: x0 + w });
    };
    if (c.kind === "time") {
      const day = 86400000, off = 3600000;   // a tick at each midnight, CET
      const every = Math.max(1, Math.ceil(48 / ((pw * day) / (c.x1 - c.x0))));
      for (let t = Math.ceil((c.x0 + off) / day) * day - off, k = 0; t <= c.x1; t += day, k++) {
        add(s("line", { class: "axis", x1: X(t), x2: X(t), y1: H - B, y2: H - B + 4 }));
        if (k % every === 0) xlab(X(t), fmtDay(t), false);
      }
    } else {
      const n = c.names.length, every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 46))));
      c.names.forEach((nm, i) => { if ((i % every === 0 && n - 1 - i >= every) || i === n - 1) xlab(X(i), nm, i === n - 1); });
    }
    // reference lines (checkpoints, goal, the board's line) with their labels in the right margin
    const refl = [];
    c.refs.forEach((rf) => {
      if (isNum(rf.y2)) {
        add(s("rect", { class: "band", x: L, y: Y(rf.y2), width: pw, height: Math.max(0, Y(rf.y) - Y(rf.y2)) }));
        refl.push({ y: (Y(rf.y) + Y(rf.y2)) / 2, ly: (Y(rf.y) + Y(rf.y2)) / 2, t: compact ? rf.short : rf.label, cls: rf.cls });
      } else {
        add(s("line", { class: "ref " + (rf.cls || ""), x1: L, x2: W - R, y1: Y(rf.y), y2: Y(rf.y) }));
        refl.push({ y: Y(rf.y), ly: Y(rf.y), t: compact ? rf.short : rf.label, cls: rf.cls });
      }
    });
    spread(refl, 13, T - 4, H - B).forEach((lb) => {
      if (Math.abs(lb.ty - lb.ly) > 2) add(s("path", { class: "leader", d: "M" + (W - R) + " " + lb.ly + " L" + (W - R + 4) + " " + lb.ty }));
      add(s("text", { class: "reflab " + (lb.cls || ""), x: W - R + 6, y: lb.ty + 4 }, lb.t));
    });
    // vertical marks (entry decision, now, round end): labels above the plot, in two rows when they would collide
    const placed = [];
    c.marks.forEach((m) => {
      if (!(m.x >= c.x0 && m.x <= c.x1)) return;
      const x = X(m.x);
      add(s("line", { class: "mark " + (m.cls || ""), x1: x, x2: x, y1: T - 2, y2: H - B }));
      if (!m.label) return;
      const t = add(s("text", { class: "marklab " + (m.cls || ""), x: x, y: T - 19 }, m.label)), w = textW(t);
      const opts = [[x - 4 - w, 0, "end", x - 4], [x + 4, 0, "start", x + 4], [x - 4 - w, 1, "end", x - 4], [x + 4, 1, "start", x + 4]];
      const ok = opts.find((o) => o[0] >= 2 && o[0] + w <= W - 2 && !placed.some((p) => p.row === o[1] && o[0] < p.x1 + 8 && o[0] + w + 8 > p.x0));
      if (!ok) { t.remove(); return; }
      placed.push({ x0: ok[0], x1: ok[0] + w, row: ok[1] });
      t.setAttribute("x", ok[3]); t.setAttribute("text-anchor", ok[2]); t.setAttribute("y", ok[1] ? T - 7 : T - 19);
    });
    // series: context first, ours last so it sits on top; markers above every line
    const nowX = isNum(c.now) ? Math.min(c.now, c.x1) : null, drawOrder = c.series.slice().reverse();
    drawOrder.forEach((se) => {
      const pts = se.pts;
      if (!pts.length) return;
      let d = "";
      if (se.mode === "step") {
        d = "M" + X(pts[0].x) + " " + Y(pts[0].y);
        for (let i = 1; i < pts.length; i++) d += " H" + X(pts[i].x) + " V" + Y(pts[i].y);
        se.endX = nowX !== null && nowX > pts[pts.length - 1].x ? nowX : pts[pts.length - 1].x;
        d += " H" + X(se.endX);
      } else if (se.mode === "line") {
        d = pts.map((p, i) => (i ? "L" : "M") + X(p.x) + " " + Y(p.y)).join(" ");
        se.endX = pts[pts.length - 1].x;
      } else {   // dots: no line; the end label sits with the others at "now", tied to the last dot by a leader
        se.endX = nowX !== null && nowX > pts[pts.length - 1].x ? nowX : pts[pts.length - 1].x;
      }
      if (d) add(s("path", { class: "sl " + se.cls, d: d }));
    });
    drawOrder.forEach((se) => se.pts.forEach((p) => add(s("circle", { class: "pt " + se.cls, cx: X(p.x), cy: Y(p.y), r: se.cls === "ours" ? 4.5 : 4 }))));
    // selective value labels: the first, the best (when apart from the ends) and the last point of a series
    c.series.forEach((se) => {
      if (!se.labels || !se.pts.length) return;
      const pts = se.pts, ys = pts.map((p) => p.y), at = new Set();
      if (/first/.test(se.labels)) at.add(0);
      if (/last/.test(se.labels)) at.add(pts.length - 1);
      if (/best/.test(se.labels)) { const bi = ys.indexOf(Math.max.apply(null, ys)); if (pts.length - 1 - bi > 2 && bi > 1) at.add(bi); }
      // on a line, a label goes under its point when the line climbs away from it there, so the line never crosses it
      const under = (i) => se.mode === "line" && [pts[i - 1], pts[i + 1]].some((q) => q && q.y > pts[i].y);
      at.forEach((i) => add(s("text", { class: "lab halo", x: X(pts[i].x), y: Y(pts[i].y) + (under(i) ? 19 : -10), "text-anchor": i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle" }, c.fmt(pts[i].y))));
    });
    // end labels where a series ends (at "now" for the step lines), pushed apart with a leader when they converge
    const ends = c.series.filter((se) => se.end && se.pts.length).map((se) => { const p = se.pts[se.pts.length - 1]; return { y: Y(p.y), ly: Y(p.y), t: se.end(p), se: se }; });
    spread(ends, 14, T + 4, H - B - 4).forEach((e) => {
      const x = X(e.se.endX), t = add(s("text", { class: "lab halo", x: x + 7, y: e.ty + 4 }, e.t));
      if (x + 7 + textW(t) > W - R - 2) { t.setAttribute("x", x - 6); t.setAttribute("text-anchor", "end"); t.setAttribute("y", e.ly - 8); return; }
      const x0 = e.se.mode === "dots" ? X(e.se.pts[e.se.pts.length - 1].x) + 6 : x + 1;
      if (Math.abs(e.ty - e.ly) > 2 || x0 < x - 2) add(s("path", { class: "leader", d: "M" + x0 + " " + e.ly + " L" + (x + 1) + " " + e.ly + " L" + (x + 5) + " " + e.ty }));
    });
    // hover and keyboard layer
    const evs = Array.from(new Set([].concat.apply([], c.series.map((se) => se.pts.map((p) => p.x))))).sort((a, b) => a - b);
    const xh = add(s("line", { class: "xhair", y1: T, y2: H - B, visibility: "hidden" })), hot = add(s("g"));
    const hit = add(s("rect", { class: "hit", x: L - 4, y: T, width: pw + 8, height: ph, tabindex: 0, "aria-label": c.aria + ". The arrow keys step through the measurements." }));
    let cur = -1;
    const hide = () => { tip.hidden = true; xh.setAttribute("visibility", "hidden"); hot.replaceChildren(); };
    const show = (i) => {
      if (!evs.length) return;
      cur = Math.max(0, Math.min(evs.length - 1, i));
      const x = evs[cur], px = X(x), rows = [], notes = [];
      xh.setAttribute("x1", px); xh.setAttribute("x2", px); xh.setAttribute("visibility", "visible");
      hot.replaceChildren();
      c.series.forEach((se) => {
        let p = null;
        for (const q of se.pts) { if (q.x <= x) p = q; else break; }
        if (!p || (c.kind === "index" && p.x !== x)) return;
        rows.push(h("div", { class: "row" }, h("span", { class: "lk " + se.cls, "aria-hidden": "true" }), h("strong", { text: c.fmt(p.y) }), h("span", { class: "nm", text: se.label + (p.name ? " · " + p.name : "") })));
        if (p.x === x) {
          hot.append(s("circle", { class: "pt hot " + se.cls, cx: px, cy: Y(p.y), r: 6 }));
          if (p.meta) notes.push(p.meta);
          if (p.note) notes.push(p.note);
        }
      });
      tip.replaceChildren();
      append(tip, [h("div", { class: "th", text: c.head(x) }), rows, notes.map((n) => h("div", { class: "meta", text: n }))]);
      tip.hidden = false;
      // beside the crosshair, inside the plot when it fits (the margin labels stay readable)
      const tw = tip.offsetWidth || 260;
      let left = px + 14;
      if (left + tw > W - R && px - 14 - tw >= 0) left = px - 14 - tw;
      tip.style.left = Math.max(0, Math.min(left, W - tw)) + "px";
      tip.style.top = T + "px";
    };
    const nearest = (ev) => {
      const b = svg.getBoundingClientRect(), px = ((ev.clientX - b.left) * W) / (b.width || W);
      let bi = 0;
      evs.forEach((x, i) => { if (Math.abs(X(x) - px) < Math.abs(X(evs[bi]) - px)) bi = i; });
      return bi;
    };
    hit.addEventListener("pointermove", (ev) => show(nearest(ev)));
    hit.addEventListener("pointerdown", (ev) => show(nearest(ev)));
    hit.addEventListener("pointerleave", hide);
    hit.addEventListener("focus", () => show(cur >= 0 ? cur : evs.length - 1));
    hit.addEventListener("blur", hide);
    hit.addEventListener("keydown", (ev) => {
      const k = ev.key;
      if (k === "ArrowLeft" || k === "ArrowDown") show(cur - 1);
      else if (k === "ArrowRight" || k === "ArrowUp") show(cur + 1);
      else if (k === "Home") show(0);
      else if (k === "End") show(evs.length - 1);
      else if (k === "Escape") hide();
      else return;
      ev.preventDefault();
    });
  }

  // ------------------------------------------------------------------------------------------ score progress per round
  // Round 1's form: scenes solved of a fresh set, version after version (the state's scores).
  function solvedPanel(r) {
    const title = "Score progress: round " + r.n + (r.status === "closed" ? " (closed)" : "");
    const pts = (Array.isArray(r.chart) ? r.chart : []).filter((p) => p && isNum(p.solved) && isNum(p.of) && p.of > 0);
    if (pts.length < 2) return panel(title, "", h("div", { class: "empty", text: "Not enough measurements for a chart yet." }));
    const vals = pts.map((p) => (100 * p.solved) / p.of), lo = Math.min(Math.floor(Math.min.apply(null, vals)) - 1, 93);
    const bp = STATE.binpick || {}, board = boardOf(r).rows, third = board[2] ? board[2].score : bp.rank_line;
    const goal = 100 * (isNum(r.d.goal) ? r.d.goal : isNum(bp.goal) ? bp.goal : 1);
    const refs = [{ y: goal, label: "goal " + goal.toFixed(0) + "%", short: "goal", cls: "goal" }];
    if (isNum(third) && 100 * third < goal && 100 * third > lo) refs.push({ y: 100 * third, label: "third place " + (100 * third).toFixed(1) + "%", short: "3rd " + (100 * third).toFixed(1) + "%", cls: "cp" });
    const chart = lineChart({
      aria: "Share of fresh scenes solved by each measured version in round " + r.n, kind: "index", x0: 0, x1: pts.length - 1,
      names: pts.map((p) => String(p.name)), y0: lo, y1: 100, ystep: 100 - lo > 5 ? 2 : 1, ytick: (v) => v + "%", fmt: (v) => v.toFixed(1) + "%",
      head: (x) => String(pts[x].name), refs: refs, marks: [], now: null,
      series: [{ label: "solved", cls: "ours", mode: "line", labels: "first,best,last",
        pts: pts.map((p, i) => ({ x: i, y: vals[i], name: "", meta: fmtInt(p.solved) + " of " + fmtInt(p.of) + " fresh scenes", note: "fresh set " + (p.set || "—") + (isNum(p.paired) ? " · the version before: " + p.paired : "") })) }],
    });
    const rows = pts.slice().reverse().map((p) => [p.name, h("td", { class: "num", text: fmtInt(p.solved) + " of " + fmtInt(p.of) }), h("td", { class: "num", text: pct1(p.solved / p.of) }), p.set || "—",
      h("td", { class: "num", text: isNum(p.paired) ? String(p.paired) : "—" }), p.at ? when(p.at) : "—", p.note || (p.method ? "with " + p.method : "")]);
    return panel(title, "Share of fresh scenes solved by each measured version", chart,
      h("p", { class: "note", text: "Versions in the order they were measured, each on a fresh set of 1,000 scenes never used to choose." }),
      h("details", null, h("summary", { text: "The numbers as a table" }),
        table(["Version", { t: "Solved", num: true }, { t: "Share", num: true }, "Fresh set", { t: "The version before", num: true }, "Measured", "Note"], rows)));
  }
  // Round 2's form (and any later round's): mean pick score over the round's time, from start to end, with our
  // candidates, the research copy, the board's first and third places, the checkpoints, the goal and the entry decision.
  function scorePanel(r) {
    const g = chartObj(r), ok = (p) => p && isNum(p.score) && isFinite(Date.parse(p.t)), byT = (a, b) => Date.parse(a.t) - Date.parse(b.t);
    const ours = (g.ours || []).filter(ok).sort(byT), research = (g.research || []).filter(ok).sort(byT);
    const first = (g.first || []).filter(ok).sort(byT), third = (g.third || []).filter(ok).sort(byT);
    const t0 = Date.parse(g.t0 || r.starts), t1 = Date.parse(r.ends || g.t1), title = g.title || "Score progress: round " + r.n;
    if ((!ours.length && !first.length) || !isFinite(t0) || !isFinite(t1) || t1 <= t0) return panel(title, g.sub || "", h("div", { class: "empty", text: "No measurements for round " + r.n + " yet." }));
    const goal = goalOf(r), cps = checkpointsOf(r);
    const ys = [].concat(ours, research, first, third).map((p) => p.score).concat(cps, isNum(goal) ? [goal] : Array.isArray(goal) ? goal.filter(isNum) : []);
    const y0 = Math.min(isNum(g.y0) ? g.y0 : 1, Math.floor(10 * Math.min.apply(null, ys)) / 10);
    const y1 = Math.max(isNum(g.y1) ? g.y1 : 0, Math.ceil(20 * (Math.max.apply(null, ys) + 0.03)) / 20);
    const refs = cps.map((v) => ({ y: v, label: "checkpoint " + v.toFixed(2), short: v.toFixed(2), cls: "cp" }));
    if (isNum(goal)) refs.push({ y: goal, label: "goal " + goal.toFixed(2), short: "goal " + goal.toFixed(2), cls: "goal" });
    else if (Array.isArray(goal) && goal.length === 2 && goal.every(isNum)) refs.push({ y: goal[0], y2: goal[1], label: "goal " + goal[0].toFixed(2) + " to " + goal[1].toFixed(2), short: "goal", cls: "goal" });
    const marks = [], now = g.now ? Date.parse(g.now) : Date.now();
    if (r.deadline && isFinite(Date.parse(r.deadline))) marks.push({ x: Date.parse(r.deadline), label: "entry decision", cls: "deadline" });
    (g.marks || []).forEach((m) => { const x = m ? Date.parse(m.t) : NaN; if (isFinite(x) && !marks.some((k) => k.label === m.label)) marks.push({ x: x, label: String(m.label || ""), cls: "deadline" }); });
    if (now > t0 && now < t1) marks.push({ x: now, label: "now", cls: "now" });
    marks.push({ x: t1, label: "round ends", cls: "end" });
    const P = (p, name, note) => ({ x: Date.parse(p.t), y: p.score, name: name || "", note: note || "" });
    const series = [
      { label: "our candidate", cls: "ours", mode: "step", labels: "first", end: (p) => (p.name ? p.name + " " : "") + score3(p.y), pts: ours.map((p) => P(p, p.name, p.note ? (p.name ? p.name + ": " : "") + p.note : "")) },
      { label: "research copy", cls: "research", mode: "dots", end: (p) => "research " + score3(p.y), pts: research.map((p) => P(p, "", p.name)) },
      { label: "board, first place", cls: "first", mode: "step", end: (p) => "first " + score3(p.y), pts: first.map((p) => P(p, p.who)) },
      { label: "board, third place", cls: "third", mode: "step", end: (p) => "third " + score3(p.y), pts: third.map((p) => P(p, p.who)) },
    ].filter((se) => se.pts.length);
    const names = { ours: "our candidate (fresh scenes)", research: "research copy (not a candidate)", first: "board, first place", third: "board, third place: a rank needs more" };
    const keys = series.map((se) => ({ cls: se.cls, label: names[se.cls] || se.label }));
    const refWords = [cps.length ? "checkpoints " + cps.map((v) => v.toFixed(2)).join(", ") : "", isNum(goal) ? "the goal " + goal.toFixed(2) : ""].filter(Boolean).join(" and ");
    if (refWords) keys.push({ cls: "ref", label: refWords });
    const chart = lineChart({ aria: title + " (round " + r.n + ")", kind: "time", x0: t0, x1: t1, y0: y0, y1: y1, ystep: 0.1, ytick: (v) => v.toFixed(1), fmt: score3,
      head: (x) => fmtCET(x) + " CET", refs: refs, marks: marks, now: now, series: series });
    const at = (t) => fmtCET(Date.parse(t));
    const rows = ours.map((p) => [p.name || "Our candidate", h("td", { class: "num", text: score3(p.score) }), at(p.t), p.note || ""])
      .concat(research.map((p) => ["Research copy", h("td", { class: "num", text: score3(p.score) }), at(p.t), p.name || ""]))
      .concat(first.map((p) => ["Board, first place", h("td", { class: "num", text: score3(p.score) }), at(p.t), p.who || ""]))
      .concat(third.map((p) => ["Board, third place", h("td", { class: "num", text: score3(p.score) }), at(p.t), p.who || ""]));
    return panel(title, g.sub || "", legendRow(keys), chart, g.note ? h("p", { class: "note", text: g.note }) : null,
      h("details", null, h("summary", { text: "The numbers as a table" }), table(["", { t: "Score", num: true }, "When (CET)", "Note"], rows)));
  }
  function renderScore(r) {
    const k = chartKind(r.chart);
    return k === "solved" ? solvedPanel(r) : k === "score" ? scorePanel(r)
      : panel("Score progress: round " + r.n, "", h("div", { class: "empty", text: "No measurements for round " + r.n + " yet." }));
  }

  function alertItem(a) {
    const key = /KEY|BOARD|ACTIVE|PUBLIC|MAINNET/.test(a.text || "");
    return h("li", { class: key ? "key" : null }, h("span", { class: "t", text: when(a.at) }), String(a.text || "").slice(0, 420));
  }
  // The two rounds side by side: what each was, how it ended or stands, what we did (binpick.rounds, written by Session A).
  function renderRounds() {
    const r = (STATE.binpick || {}).rounds;
    if (!r || !(r.rows || []).length) return null;
    return panel(r.title || "The rounds: where each one stands", r.sub || "",
      table(["", r.head1 || "Round 1 (closed)", r.head2 || "Round 2 (running)"], r.rows.map((x) => [h("strong", { text: x[0] }), x[1], x[2]])),
      r.note ? h("p", { class: "note", text: r.note }) : null);
  }
  function renderTask(r) {
    const t = r.task;
    if (!t || !(t.rows || []).length) return null;
    return panel(t.title || "Round " + r.n + ": the task", t.sub || "",
      table(["", t.head1 || "Round 1 (" + ROUND_WORD[roundInfo(1).status] + ")", t.head2 || "Round 2 (" + ROUND_WORD[roundInfo(2).status] + ")"], t.rows.map((x) => [h("strong", { text: x[0] }), x[1], x[2]])),
      t.note ? h("p", { class: "note", text: t.note }) : null);
  }
  function renderVersions(r) {
    const l = Array.isArray(r.versions) ? r.versions : [];
    if (!l.length || r.d.versions === r.d.chart) return null;   // the chart's table view already lists them
    if (isNum(l[0].solved)) {
      return panel("Round " + r.n + ": our measured versions", "Scenes solved of a fresh set, newest first",
        table(["Version", { t: "Solved", num: true }, { t: "Share", num: true }, "Fresh set", "Note"],
          l.slice().reverse().map((x) => [x.name, h("td", { class: "num", text: fmtInt(x.solved) + " of " + fmtInt(x.of) }), h("td", { class: "num", text: pct1(x.solved / x.of) }), x.set || "—", x.note || ""])));
    }
    return panel("Round " + r.n + ": our measured versions", "Mean pick score on fresh pile scenes (1.0 would be every target picked at once)",
      table(["Version", { t: "Score", num: true }, { t: "Picks", num: true }, { t: "Picked", num: true }, { t: "Mean robot time", num: true }, { t: "Parts out", num: true }, "Note"],
        l.slice().reverse().map((x) => [x.name, h("td", { class: "num", text: score3(x.score) }), h("td", { class: "num", text: fmtInt(x.picks) }), h("td", { class: "num", text: isNum(x.picked) ? pct1(x.picked) : "—" }),
          h("td", { class: "num", text: isNum(x.time_s) ? x.time_s.toFixed(2) + " s" : "—" }), h("td", { class: "num", text: isNum(x.outs) ? String(x.outs) : "—" }), x.note || ""])));
  }
  // Session A's idea queue (binpick.ideas), in its order. An idea without a round belongs to the running round.
  function renderIdeas(r) {
    const all = (STATE.binpick || {}).ideas, title = "Idea queue";
    if (!Array.isArray(all) || !all.length) return panel(title, "", h("div", { class: "empty", text: "No ideas yet" }));
    const cur = roundNow(), list = all.filter((it) => it && (isNum(it.round) ? it.round : cur) === r.n);
    if (!list.length) return panel(title, "", h("div", { class: "empty", text: "No ideas recorded for round " + r.n + "." }));
    const counts = {}, lanes = {}, order = ["gate-running", "passed", "queued", "kept", "parked", "banned"];
    list.forEach((it) => { counts[it.state] = (counts[it.state] || 0) + 1; lanes[it.lane] = (lanes[it.lane] || 0) + 1; });
    const rank = (k) => (order.indexOf(k) + 1) || 99;
    const td = (label, content, cls) => h("td", { "data-label": label, class: cls || null }, content);
    const rows = list.map((it) => h("tr", null,
      td("Idea", [h("span", { class: "mono idn", text: it.id || "" }), " ", it.title || ""]),
      td("Lane", h("span", { class: "lane", text: it.lane || "—" })),
      td("Pool", it.pool || "—"), td("Gain", it.gain || "—"), td("Risk", it.risk || "—"),
      td("Test", h("span", { class: /\b[a-z]+\.[a-zA-Z]+\b/.test(it.test || "") ? "mono" : null, text: it.test || "—" })),   // a setting in mono, prose not
      td("State", chip(it.state)), td("Result", it.result || "—")));
    const laneWords = Object.keys(lanes).map((k) => lanes[k] + " in lane " + k).join(", ");
    return panel(title, "Session A's ideas in queue order: " + list.length + " (" + laneWords + ")",
      h("div", { class: "filters" }, Object.keys(counts).sort((a, b) => rank(a) - rank(b)).map((k) => chip(k, (CHIPS[k] ? CHIPS[k][2] : k) + " " + counts[k]))),
      table(["Idea", "Lane", "Pool", "Gain", "Risk", "Test", "State", "Result"], rows, "stack ideas"));
  }
  function renderOverview() {
    const v = V2(), r = roundInfo(selRound()), alerts = (v.alerts || (SIG && SIG.alerts) || []).slice().reverse();
    const team = ((v.discord || {}).team || []).slice().reverse();
    return [
      renderScore(r), renderRounds(), renderTask(r), renderVersions(r), renderIdeas(r),
      h("div", { class: "grid two" }, renderPipeline(),
        panel("Latest from the organisers", "Their messages in the SN58 channel",
          team.length ? h("ul", { class: "feed" }, team.slice(0, 2).map((m) => h("li", { class: "key" }, h("span", { class: "t", text: m.at }), h("span", { class: "who", text: m.who }), m.text))) : h("div", { class: "empty", text: "Nothing yet." }))),
      renderMachines(),
      panel("Latest alerts", "From the watches (site, code, chain, Discord)",
        alerts.length ? h("ul", { class: "feed" }, alerts.slice(0, 4).map((a) => alertItem({ at: a.at, text: String(a.text || "").slice(0, 230) + (String(a.text || "").length > 230 ? "…" : "") }))) : h("div", { class: "empty", text: "No alerts." })),
    ];
  }

  // ------------------------------------------------------------------------------------------ methods
  function renderMethods() {
    const bp = STATE.binpick || {}, r = roundInfo(selRound());
    const ms = (bp.methods || []).filter((m) => (m.round || 1) === r.n).slice().reverse();
    const title = "Round " + r.n + " methods" + (r.status === "closed" ? " (closed)" : "") + ", newest first";
    if (!ms.length) return [panel(title, r.d.rule || "", h("div", { class: "empty", text: (r.n === 2 && bp.r2_methods_note) || "No method for round " + r.n + " yet." }))];
    const six = r.n === 1;   // round 1 decided on 6,000 scenes: its result column shows those numbers
    const counts = {};
    ms.forEach((m) => { const st = methodState(m); counts[st] = (counts[st] || 0) + 1; });
    let order = ["all", "running", "kept", "banned", "invalid", "queued", "research", "tested", "replaced"];
    order = order.concat(Object.keys(counts).filter((k) => order.indexOf(k) < 0));
    const filters = h("div", { class: "filters", role: "group", "aria-label": "Filter by status" }, order.filter((k) => k === "all" || counts[k]).map((k) =>
      h("button", { class: "chip", type: "button", "aria-pressed": UI.filter === k ? "true" : "false", onclick: () => { UI.filter = k; render(); } },
        k === "all" ? "All " + ms.length : (CHIPS[k] ? CHIPS[k][2] : k) + " " + counts[k])));
    const short = (m) => (m.result ? String(m.result).slice(0, 90) + (String(m.result).length > 90 ? "…" : "") : "—");
    const rows = [];
    ms.filter((m) => UI.filter === "all" || methodState(m) === UI.filter).forEach((m) => {
      const st = methodState(m), sx = six ? sixSets(m) : null, open = !!UI.open[m.id];
      const res = sx ? h("span", null, sx.before + " → " + sx.after + "  (", h("span", { class: "gain", text: "+" + sx.gained }), " ", h("span", { class: "loss", text: "−" + sx.lost }), ", bar " + sx.bar + ")") : short(m);
      rows.push(h("tr", { class: "click", tabindex: 0, onclick: () => { UI.open[m.id] = !open; render(); }, onkeydown: (ev) => { if (ev.key === "Enter") { UI.open[m.id] = !open; render(); } } },
        h("td", { class: "mono", text: m.id }), h("td", { class: "num", text: m.cycle || "—" }), h("td", null, chip(st)), h("td", { text: m.title || "" }), h("td", null, res)));
      if (open) {
        const dl = h("dl", { class: "kv" });
        [["Aimed at", m.targets], ["Session A's test", m.a_test], ["Result", m.result], ["Session B's note", m.measured && m.measured.note], ["Measured", m.measured && m.measured.measured_at ? when(m.measured.measured_at) + " against " + (m.measured.base || "the best version") : null]]
          .forEach((kv) => { if (kv[1]) dl.append(h("dt", { text: kv[0] }), h("dd", { text: String(kv[1]) })); });
        rows.push(h("tr", { class: "detail" }, h("td", { colspan: 5 }, dl)));
      }
    });
    return [panel(title, r.d.rule || "", filters,
      table(["Method", { t: "Cycle", num: true }, "Status", "What it is", six ? "On 6,000 scenes: before → after (gained, lost, bar)" : "Result"], rows))];
  }

  // ------------------------------------------------------------------------------------------ research
  function renderResearch() {
    const r = STATE.research || {}, items = r.items || [];
    return [panel("Research findings, newest first", r.note || "", items.length ? items.map((it) => h("div", { class: "finding" },
      h("div", { class: "head" }, h("span", { class: "mono meta", text: it.id }), h("span", { class: "title", text: it.title }), chip(it.status), h("span", { class: "meta", text: it.date || "" }),
        (it.methods || []).length ? h("span", { class: "meta", text: "→ " + it.methods.join(", ") }) : null),
      h("p", { text: it.finding || "" }))) : h("div", { class: "empty", text: "No findings recorded yet." }))];
  }

  // ------------------------------------------------------------------------------------------ monitoring
  function renderMonitoring() {
    const v = V2(), counts = v.counts || {}, rules = v.rules || {}, slot = v.slot || {}, vault = v.vault || {}, en = (STATE.pipeline || {}).entry || {};
    const rn = roundNow(), r2 = rn >= 2, bp = STATE.binpick || {};
    // the board follows the round selector; the rest of this tab is the running round's
    const rs = roundInfo(selRound()), bo = boardOf(rs), isCur = rs.n === rn;
    const vs = Array.isArray(rs.versions) ? rs.versions : [], lastV = vs.length ? vs[vs.length - 1] : null;
    const num = (t) => h("td", { class: "num", text: t });
    const row = (t, i) => [String(i + 1), t.who || "—", num(score3(t.score)), num(fmtInt(t.scenes)), num(fmtInt(t.block)), t.uid ? "UID " + t.uid : ""];
    const boardRows = bo.rows.map(row);
    if (lastV) {
      const sc = isNum(lastV.score) ? lastV.score : isNum(lastV.solved) && lastV.of ? lastV.solved / lastV.of : null;
      boardRows.push(["—", "ours (" + lastV.name + ", measured here, not entered)", num(score3(sc)), num(fmtInt(isNum(lastV.picks) ? lastV.picks : lastV.of)), num("—"), en.uid ? "UID " + en.uid : ""]);
    }
    const boardSub = bo.src === "live" ? "Best entries on the organisers' site" + (v.api_at ? " · read " + ago(v.api_at) : "")
      : bo.src === "final check" ? "Round " + rs.n + "'s best entries, still in their final check on the organisers' site" : "As recorded when round " + rs.n + " closed";
    const boardNote = isCur ? (r2 ? bp.board_note : null) : rs.d.board_note;
    const shares = (rules.rank_shares || []).map((x) => Math.round(100 * x) + "%").join(" / ");
    const kv = (pairs) => { const dl = h("dl", { class: "kv" }); pairs.forEach((p) => { if (p[1] !== null && p[1] !== undefined && p[1] !== "") dl.append(h("dt", { text: p[0] }), h("dd", { text: String(p[1]) })); }); return dl; };
    const disc = v.discord || {}, team = (disc.team || []).slice().reverse(), other = (disc.other || []).slice().reverse();
    const alerts = (v.alerts || (SIG && SIG.alerts) || []).slice().reverse();
    return [
      h("div", { class: "grid two" },
        panel("The board: round " + rs.n, boardSub, boardRows.length ? table(["#", "Entry", { t: "Score", num: true }, { t: "Scenes", num: true }, { t: "Commit block", num: true }, ""], boardRows) : h("div", { class: "empty", text: "No entry in round " + rs.n + " yet." }),
          isCur && r2 && (v.entries || []).length ? h("h3", { text: "Round " + rn + ": every entry so far" }) : null,
          isCur && r2 && (v.entries || []).length ? table(["Entry", "Status", { t: "Scenes", num: true }, { t: "Score so far", num: true }, "Committed", ""],
            v.entries.map((e) => [owner(e[1]), String(e[2] || "").replace(/_/g, " "), h("td", { class: "num", text: e[4] ? (e[3] || 0) + " / " + e[4] : "—" }), h("td", { class: "num", text: score3(e[5]) }), when(e[7] + "Z"), "UID " + e[0]])) : null,
          boardNote ? h("p", { class: "note", text: boardNote }) : null,
          h("h3", { text: "Round and entries" }),
          kv([["Round", v.round ? v.round.n + " · ends " + when(v.round.ends) + " (in " + until(v.round.ends) + ")" : null], ["Entries scored", counts.scored], ["Being played now", counts.phase1], ["Invalid / unpaid", (counts.invalid || 0) + " / " + (counts.unpaid || 0)], ["Scenes per entry", r2 && bp.sizes2 ? bp.sizes2 : rules.scenes ? rules.scenes + ", then " + rules.phase2_scenes + " re-run on the organisers' side" : null], ["Pay split of the top three", shares], r2 ? ["Final check of round " + (rn - 1), (counts.passed || 0) + " passed, " + (counts.disqualified || 0) + " refused, " + (counts.scored || 0) + " waiting"] : ["Next round's skill (bin-picking-v2)", v.skills && "bin-picking-v2" in v.skills ? (v.skills["bin-picking-v2"] ? "ACTIVE" : "listed, switched off") : null]])),
        panel("Fee and our slot", "What an entry needs",
          kv([["Our UID", slot.uid], ["Registered at block", fmtInt(slot.registered_block)], ["Entry fee", ((v.fee && v.fee.tao) || en.fee_tao || 0.1) + " TAO per entry"], ["Fee paid", en.fee_paid ? "yes" : "not yet"], ["Image pushed", en.image_pushed ? "yes" : "not yet"], ["Candidate", en.candidate], ["Fee vault holds", isNum(vault.tao) ? vault.tao + " TAO (" + Math.round(vault.tao / 0.1) + " fees)" : null], ["Chain head", fmtInt(slot.head)]]),
          en.deadline_note ? h("p", { class: "note", text: en.deadline_note }) : null,
          h("h3", { text: "Newest entries on chain" }),
          h("ul", { class: "feed" }, (v.chain_log || []).slice().reverse().slice(0, 8).map((ln) => h("li", { text: String(ln).replace(/ hotkey .*$/, "") }))))),
      h("div", { class: "grid two" },
        panel("Alerts", "Everything the watches raised, newest first", alerts.length ? h("ul", { class: "feed" }, alerts.slice(0, 30).map(alertItem)) : h("div", { class: "empty", text: "No alerts." })),
        panel("Discord: SN58 channel", "The organisers first, then other miners (their words, unverified)",
          h("ul", { class: "feed" }, team.slice(0, 5).map((m) => h("li", { class: "key" }, h("span", { class: "t", text: m.at }), h("span", { class: "who", text: m.who }), m.text)),
            other.slice(0, 8).map((m) => h("li", null, h("span", { class: "t", text: m.at }), h("span", { class: "who", text: m.who }), m.text))))),
    ];
  }

  // ------------------------------------------------------------------------------------------ verification
  function renderVerification() {
    const vf = STATE.verification;
    if (!vf) return [panel("Verification", "", h("div", { class: "empty", text: "No final record yet." }))];
    const o = vf.ours || {}, lim = vf.limits || {}, dl = vf.deadlines || {}, img = vf.image || {};
    const eq = (x) => (x && isNum(x.equal) ? x.equal + " of " + (x.paired || x.compared) : "—");
    const okEq = (x) => !!x && x.equal === (x.paired || x.compared);
    const det = (vf.determinism_B || {}).determinism || {};
    const mark = (ok, text) => h("span", { class: ok ? "pass" : "fail", text: text });
    const rows = [
      ["Two runs give the same actions", "all equal", mark(okEq(det), eq(det))],
      ["Live path against re-run path", "all equal", mark(okEq(vf.phase1_vs_phase2_hashes_A_C), eq(vf.phase1_vs_phase2_hashes_A_C))],
      ["1 CPU against 4 CPUs", "all equal", mark(okEq(vf.cpus1_vs_cpus4_hashes), eq(vf.cpus1_vs_cpus4_hashes))],
      ["Machine against machine", "all equal", mark(okEq(vf.worker_vs_this_machine_hashes), eq(vf.worker_vs_this_machine_hashes))],
      ["First answer", "10 s (our margin 7 s)", mark(lim.first_act_max_s <= 10, (lim.first_act_max_s || 0).toFixed(2) + " s at most")],
      ["Later answers", "2 s (our margin 1.3 s)", mark(lim.later_act_max_s <= 2, (lim.later_act_max_s || 0).toFixed(2) + " s at most")],
      ["Late or timed-out steps", "none", mark((lim.late_acts || 0) === 0 && (lim.step_timeouts || 0) === 0, (lim.late_acts || 0) + " late, " + (lim.step_timeouts || 0) + " timed out")],
      ["Whole scene, re-run on 4 CPUs", "45 s (our margin 15 s)", mark(lim.phase2_cpus4_wall_max_s <= 45, (lim.phase2_cpus4_wall_max_s || 0).toFixed(1) + " s at most")],
      ["Whole scene on 1 CPU (our own safety check)", "our margin 32 s", mark(lim.phase2_cpus1_wall_max_s <= 45, (lim.phase2_cpus1_wall_max_s || 0).toFixed(1) + " s at most")],
      ["Memory", "8 GB", mark((lim.peak_rss_mb || 0) < 8000, ((lim.peak_rss_mb || 0) / 1000).toFixed(2) + " GB at peak")],
      ["Rehearsed successes confirmed by the harness", "all", mark(o.verdict_check && o.verdict_check.mismatch_count === 0, o.verdict_check ? o.verdict_check.plan_success_harness_success + " of " + o.verdict_check.plan_success : "—")],
    ];
    const cls = o.by_class || {}, outc = o.outcomes || {}, ways = vf.ways_of_success || {};
    return [
      panel(roundNow() >= 2 ? "Round 1's last version: verification" : "Verification of the best version", "Cycle " + vf.cycle + " · image " + (img.tag || "—") + " · final set " + ((vf.set || {}).seed || "—") + ": " + (o.successes || "—") + " of " + ((vf.set || {}).scenes || "—") + " solved" + (o.ci95 ? " (95% " + o.ci95.map((x) => (100 * x).toFixed(1)).join("–") + "%)" : ""),
        table(["Check", "Limit", "Measured"], rows)),
      h("div", { class: "grid two" },
        panel("By kind of scene", "Hardest class that applies", table(["Class", { t: "Solved", num: true }, { t: "Of", num: true }, { t: "Share", num: true }], Object.keys(cls).map((k) => [k, h("td", { class: "num", text: cls[k][0] }), h("td", { class: "num", text: cls[k][1] }), h("td", { class: "num", text: pct1(cls[k][0] / cls[k][1]) })]))),
        panel("How scenes ended, and which pinch won", "", table(["Outcome", { t: "Scenes", num: true }], Object.keys(outc).map((k) => [k.replace(/_/g, " "), h("td", { class: "num", text: outc[k] })])),
          h("h3", { text: "Successes by family" }), table(["Family", { t: "Scenes", num: true }], Object.keys(ways).map((k) => [k.replace(/_/g, " "), h("td", { class: "num", text: ways[k] })])))),
    ];
  }

  // ------------------------------------------------------------------------------------------ round 2
  function renderRound2() {
    const r = STATE.round2;
    if (!r) return [panel("Round 2", "", h("div", { class: "empty", text: "No plan recorded yet." }))];
    const a = r.announcement || {}, v = V2();
    const v2on = v.skills && v.skills["bin-picking-v2"];
    return [
      panel("Round 2: what the organisers said", (a.who || "") + " · " + when(a.at), h("p", { class: "note", text: a.text || "" }),
        h("p", null, roundNow() >= 2 ? chip("running", "Round " + roundNow() + " is running") : chip(v2on ? "running" : "queued", v2on ? "bin-picking-v2 is ACTIVE" : "bin-picking-v2 is listed, not yet active")),
        h("ul", { class: "feed" }, (r.known || []).map((k) => h("li", { text: k })))),
      h("div", { class: "grid two" },
        panel(roundNow() >= 2 ? "Round-2 plan" : "Day-one plan", roundNow() >= 2 ? "In order" : "In order; nothing here waits for us except the organisers' release", table(["Step", "What", "State"], (r.plan || []).map((p) => [p.step, p.detail, chip(/ready/.test(p.state || "") ? "ready" : /waiting/.test(p.state || "") ? "queued" : "planned", p.state)]))),
        panel("Lessons from round 1", "What we change", (r.lessons || []).map((l) => h("div", { class: "finding" }, h("div", { class: "title", text: l.title }), h("p", { text: l.text }))))),
      panel("What we carry over", "", h("ul", { class: "feed" }, (r.assets || []).map((k) => h("li", { text: k })))),
    ];
  }

  // ------------------------------------------------------------------------------------------ render
  const TABS = [["overview", "Overview", renderOverview], ["methods", "Methods", renderMethods], ["research", "Research", renderResearch],
    ["monitoring", "Monitoring", renderMonitoring], ["verification", "Verification", renderVerification], ["round2", "Round 2", renderRound2]];
  function render() {
    if (!STATE) return;
    $("#lock-btn").hidden = false;
    const tab = TABS.find((t) => t[0] === UI.tab) || TABS[0], rsel = selRound();
    const nm = ((STATE.binpick || {}).methods || []).filter((m) => (m.round || 1) === rsel).length, nr = ((STATE.research || {}).items || []).length;
    const nav = h("nav", { class: "tabs", role: "tablist" }, TABS.map((t) => h("button", { type: "button", role: "tab", "aria-selected": t[0] === tab[0] ? "true" : "false",
      onclick: () => { UI.tab = t[0]; store.set("attune.v2.tab", t[0]); render(); } }, t[1], t[0] === "methods" ? h("span", { class: "count", text: nm }) : t[0] === "research" ? h("span", { class: "count", text: nr }) : null)));
    let head, body;
    try { head = [roundBar(), renderKpis()]; } catch (e) { head = [panel("The header failed to draw", String(e && e.message ? e.message : e))]; }
    try { body = tab[2](); } catch (e) { body = [panel("This view failed to draw", String(e && e.message ? e.message : e))]; }
    const app = $("#app");
    app.replaceChildren();
    append(app, [head, nav, h("div", { role: "tabpanel" }, body)]);
    applyMeters(app);
    drawCharts(app);
    renderStatus();
    $("#foot").textContent = "Decrypted in your browser. The lab state updates on every publish; the live feed (board, chain, Discord, computers) every minute.";
  }
  function renderLock(msg) {
    $("#lock-btn").hidden = true;
    const input = h("input", { type: "password", autocomplete: "current-password", placeholder: "Passphrase", "aria-label": "Passphrase" });
    const remember = h("input", { type: "checkbox", checked: true });
    const err = h("div", { class: "err", role: "alert", text: msg || "" });
    const btn = h("button", { class: "btn primary", type: "submit", text: "Unlock" });
    const form = h("form", { class: "lock", onsubmit: async (ev) => {
      ev.preventDefault();
      if (!input.value) return;
      btn.disabled = true; err.textContent = "Deriving the key…";
      try {
        const raw = await deriveRaw(input.value, BLOB.salt, BLOB.iter);
        STATE = await decryptBlob(BLOB, raw); RAW = raw;
        if (remember.checked) store.set(keyName(), b64e(raw));
        render(); refreshSignals();
      } catch (e) { err.textContent = "That passphrase does not open this data. Try again."; btn.disabled = false; input.select(); }
    } }, h("h1", { text: "Unlock the dashboard" }), h("p", { text: "The data is encrypted. Enter the passphrase (DASHBOARD_PASSPHRASE in your .env)." }),
      input, h("label", null, remember, "Remember on this device"), btn, err);
    $("#app").replaceChildren(form);
    renderStatus();
    input.focus();
  }

  // ------------------------------------------------------------------------------------------ refresh
  async function refreshState() {
    if (stateBusy || !RAW) return;
    stateBusy = true;
    try {
      const b = await getJSON("state.enc.json");
      if (!BLOB || b.ct !== BLOB.ct) {
        if (BLOB && b.salt !== BLOB.salt) { BLOB = b; STATE = null; RAW = null; renderLock("The key changed; enter the passphrase again."); return; }
        STATE = await decryptBlob(b, RAW); BLOB = b; render();
      } else renderStatus();
    } catch (e) { $("#updated").textContent = "refresh failed: " + e.message; }
    finally { stateBusy = false; }
  }
  async function refreshSignals() {
    if (sigBusy || document.hidden || !RAW || !BLOB) { renderStatus(); return; }
    sigBusy = true;
    try {
      const got = await getSignalsBlob(), b = got[0];
      SIG_SRC = got[1]; SIG_ERR = "";
      if (b.ct !== SIG_CT) {
        if (b.salt !== BLOB.salt) SIG_ERR = "the live feed uses another key";
        else { SIG = await decryptBlob(b, RAW); SIG_CT = b.ct; if (STATE) render(); }
      }
    } catch (e) { SIG_ERR = e.message; }
    finally { sigBusy = false; renderStatus(); }
  }
  function toggleTheme() {
    const root = document.documentElement;
    const cur = root.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next); store.set("attune.theme", next);
  }
  let resizeTimer = 0;
  function onResize() { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (STATE) drawCharts($("#app")); }, 150); }
  async function boot() {
    $("#theme-btn").addEventListener("click", toggleTheme);
    $("#lock-btn").addEventListener("click", () => { store.del(keyName()); RAW = null; STATE = null; SIG = null; SIG_CT = null; renderLock(); });
    window.addEventListener("resize", onResize);
    try { BLOB = await getJSON("state.enc.json"); }
    catch (e) { $("#app").replaceChildren(h("section", { class: "panel" }, h("div", { class: "empty", text: "No dashboard data published yet (" + e.message + ")." }))); return; }
    const saved = store.get(keyName());
    if (saved) { try { RAW = b64d(saved); STATE = await decryptBlob(BLOB, RAW); } catch (e) { store.del(keyName()); RAW = null; STATE = null; } }
    if (STATE) render(); else renderLock();
    setInterval(refreshState, CONF.stateMs);
    setInterval(refreshSignals, CONF.signalsMs);
    setInterval(() => { if (STATE && UI.tab === "overview") renderStatus(); }, 5000);
    refreshSignals();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshState(); refreshSignals(); } });
  }
  if (typeof window !== "undefined" && window.__ATTUNE_TEST__) {
    window.addEventListener("resize", onResize);
    window.__ATTUNE_TEST__({ setState: (st, sig) => { STATE = st; SIG = sig; RAW = new Uint8Array(1); BLOB = { salt: "x" }; SIG_SRC = "live"; }, render, setTab: (t) => { UI.tab = t; }, setRound: (n) => { UI.round = n; }, openAll: () => { ((STATE.binpick || {}).methods || []).forEach((m) => { UI.open[m.id] = true; }); } });
  } else boot();
})();
