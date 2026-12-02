/* Vector V2 (Bin picking) dashboard: decrypts the lab's state and the live feed in the browser and renders them.
   Data: raw.githubusercontent.com/aiZKP/attune_pipeline/data/state.enc.json (the lab's state, on every publish) and
   signals.enc.json (the live feed, every minute, read through the GitHub API). ?src=local reads ./data/ instead.
   The page (2 Dec 2026, the round loop): round tabs; the selected round's numbers; the three sessions' live steps; the
   pipeline board; the machines; the round's score chart; the announcements.
   Every string from the data is inserted as text (textContent or text nodes), never as HTML.
   Test hook: a local harness may define window.__DASH_FIXTURE__ = {state, signals, round?, now?} before this file
   loads; the page then renders that fixture and fetches and decrypts nothing. Production never defines it. */
"use strict";
(function () {
  const params = new URLSearchParams(location.search);
  const FX = window.__DASH_FIXTURE__;
  const FIX = FX && Object.prototype.toString.call(FX) === "[object Object]" ? FX : null;
  const CONF = {
    dataBase: params.get("src") === "local" ? "./data/" : "https://raw.githubusercontent.com/aiZKP/attune_pipeline/data/",
    signalsApi: "https://api.github.com/repos/aiZKP/attune_pipeline/contents/signals.enc.json?ref=data",
    stateMs: 60000, signalsMs: 20000, keyStore: "attune.key.v1",
    staleMs: 30 * 60000, feedItems: 15, cardsShown: 8, textCut: 280,
  };
  // a fixture may pin the clock, so a harness can show a round in progress
  const SKEW = FIX && typeof FIX.now === "string" && isFinite(Date.parse(FIX.now)) ? Date.parse(FIX.now) - Date.now() : 0;
  const now = () => Date.now() + SKEW;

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
  // numbers may arrive as text ("0.80", "+0.004"): read them, anything else is NaN
  const toNum = (x) => (isNum(x) ? x : typeof x === "string" && /^\s*[+-]?\d+(\.\d+)?\s*$/.test(x) ? parseFloat(x) : NaN);
  const fmtInt = (n) => (isNum(n) ? n.toLocaleString("en-US") : "—");
  // half up on the written decimals: 0.4685 shows as 0.469, as Session A writes it
  const score3 = (x) => (isNum(x) ? (Math.round(x * 1000 + 1e-9) / 1000).toFixed(3) : "—");
  const fix2 = (x) => (isNum(x) ? x.toFixed(2) : "—");
  const fix3 = (x) => (isNum(x) ? x.toFixed(3) : "—");
  const signed3 = (x) => (isNum(x) ? (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(3) : "—");
  const pct0 = (x) => (isNum(x) ? Math.round(100 * x) + "%" : "—");
  const pct1 = (x) => (isNum(x) ? (100 * x).toFixed(1) + "%" : "—");
  const arr = (x) => (Array.isArray(x) ? x : []);
  const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
  // any value as short plain text (lists joined, objects as "key value" pairs)
  function txt(v) {
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.map(txt).filter(Boolean).join(", ");
    if (typeof v === "object") return Object.keys(v).map((k) => k + " " + txt(v[k])).join(" · ");
    return String(v);
  }
  const b64d = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  function b64e(u8) { let o = ""; u8.forEach((b) => { o += String.fromCharCode(b); }); return btoa(o); }

  // ------------------------------------------------------------------------------------------ time (shown in CET)
  const TZ = "Europe/Berlin";   // the rounds run on CET
  const ZONES = { CET: "+01:00", CEST: "+02:00", UTC: "Z", GMT: "Z", Z: "Z" };
  // ISO times, epoch seconds, and the Discord watch's "2026-12-01 00:46:17 CET"
  function tms(x) {
    if (isNum(x)) return x < 1e11 ? x * 1000 : x;
    if (typeof x !== "string" || !x.trim()) return NaN;
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(CET|CEST|UTC|GMT|Z)$/.exec(x.trim());
    const t = m ? Date.parse(m[1] + "T" + m[2] + ZONES[m[3]]) : Date.parse(x);
    return isFinite(t) ? t : NaN;
  }
  const fmtWhen = (t) => (isFinite(t) ? new Date(t).toLocaleString("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
  const fmtDay = (t) => new Date(t).toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "short" });
  function ago(t) {
    if (!isFinite(t)) return "—";
    const sec = Math.max(0, (now() - t) / 1000);
    if (sec < 10) return "just now";
    if (sec < 90) return Math.round(sec) + " s ago";
    if (sec < 5400) return Math.round(sec / 60) + " min ago";
    if (sec < 172800) return Math.round(sec / 3600) + " h ago";
    return Math.round(sec / 86400) + " days ago";
  }
  // the header's line changes at most once a minute (it is read out by screen readers)
  function agoCoarse(t) {
    if (!isFinite(t)) return "—";
    const sec = Math.max(0, (now() - t) / 1000);
    return sec < 60 ? "under a minute ago" : sec < 5400 ? Math.floor(sec / 60) + " min ago" : ago(t);
  }
  function left(ms) {
    if (!isFinite(ms)) return "—";
    const t = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(t / 86400), hh = Math.floor((t % 86400) / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
    return d > 0 ? d + " d " + hh + " h " + mm + " min" : hh > 0 ? hh + " h " + mm + " min " + ss + " s" : mm > 0 ? mm + " min " + ss + " s" : ss + " s";
  }
  // live text: the ticker rewrites these every second
  const agoEl = (t) => h("span", { "data-ago": isFinite(t) ? t : null, text: ago(t) });
  const cdEl = (t) => h("span", { "data-cd": isFinite(t) ? t : null, text: left(t - now()) });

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
  // round: the round the viewer picked (null: the running round); open: which cards, lists and tables are expanded
  const UI = { round: null, open: {} };
  let BOUNDARY = null;   // the next round start or end: the page redraws when it passes
  const keyName = () => CONF.keyStore + ":" + (BLOB ? BLOB.salt : "");
  const V2 = () => obj(SIG && SIG.v2);
  const LOOP = () => obj(SIG && SIG.loop);
  const BP = () => obj(STATE && STATE.binpick);

  // ------------------------------------------------------------------------------------------ sessions
  // Each session keeps one colour everywhere (style.css: --ca, --cb, --xa).
  const SESS = [
    { id: "claude-a", cls: "ca", name: "Claude A", short: "A" },
    { id: "claude-b", cls: "cb", name: "Claude B", short: "B" },
    { id: "codex-a", cls: "xa", name: "Codex A", short: "Cx" },
  ];
  const sessOf = (id) => SESS.find((x) => x.id === String(id || "").toLowerCase()) || null;
  const sClass = (id) => { const x = sessOf(id); return x ? "s-" + x.cls : "s-none"; };
  // a session's name beside its colour: identity is never colour alone
  function whoTag(id, label) {
    const x = sessOf(id);
    return h("span", { class: "who " + sClass(id) }, h("span", { class: "sw", "aria-hidden": "true" }), label || (x ? x.name : String(id || "unknown")));
  }

  // ------------------------------------------------------------------------------------------ small pieces
  const CHIP = {
    proposed: ["neutral", "○", "proposed"], implemented: ["neutral", "◐", "implemented"], verifying: ["run", "▶", "verifying"],
    verified: ["good", "✓", "verified"], parked: ["neutral", "■", "parked"], banned: ["crit", "⊘", "banned"],
    queued: ["neutral", "•", "queued"], scoring: ["run", "▶", "scoring"], scored: ["good", "✓", "scored"], lost: ["crit", "✕", "lost"],
  };
  function chip(kind, icon, label) {
    return h("span", { class: "chip " + kind }, h("span", { class: "ico", "aria-hidden": "true", text: icon }), label);
  }
  function stateChip(st) {
    const c = CHIP[String(st || "").toLowerCase()] || ["neutral", "•", String(st || "—")];
    return chip(c[0], c[1], c[2]);
  }
  function panel(title, sub) {
    const p = h("section", { class: "panel" }, h("div", { class: "ph" }, h("h2", { text: title }), sub ? h("p", { class: "sub" }, sub) : null));
    for (let i = 2; i < arguments.length; i++) append(p, arguments[i]);
    return p;
  }
  // a fraction shown as a bar: [n, total], {done, total}, a share 0..1, a percent, or "n/total"
  function progOf(p) {
    const mk = (a, b) => (isNum(a) && isNum(b) && b > 0 ? { done: a, total: b, f: Math.max(0, Math.min(1, a / b)) } : null);
    if (Array.isArray(p)) return p.length >= 2 ? mk(toNum(p[0]), toNum(p[1])) : null;
    if (p && typeof p === "object") return mk(toNum(p.done !== undefined ? p.done : p.n), toNum(p.total !== undefined ? p.total : p.of));
    const x = toNum(p);
    if (isNum(x)) return x >= 0 && x <= 1 ? { f: x } : x > 1 && x <= 100 ? { f: x / 100 } : null;
    const m = typeof p === "string" ? /^\s*(\d+)\s*(?:\/|of)\s*(\d+)\s*$/.exec(p) : null;
    return m ? mk(+m[1], +m[2]) : null;
  }
  function progressBar(pg, label) {
    const pc = Math.round(100 * pg.f);
    return h("div", { class: "prog" },
      h("div", { class: "track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pc), "aria-label": label || "progress" },
        h("span", { class: "fill", "data-w": pc })),
      h("span", { class: "pl", text: (isNum(pg.done) ? fmtInt(pg.done) + " / " + fmtInt(pg.total) + " · " : "") + pc + "%" }));
  }
  // widths are set through the CSSOM (the CSP allows no inline style attribute)
  function applyWidths(root) {
    root.querySelectorAll("[data-w]").forEach((e) => { e.style.width = Math.max(0, Math.min(100, +e.getAttribute("data-w") || 0)) + "%"; });
  }
  // a card's forecast or screen: an object, or the card's own text "{time: +0.004, wins: +0.010}" (not JSON)
  function kvParse(x) {
    if (x && typeof x === "object" && !Array.isArray(x)) return x;
    if (typeof x !== "string" || !x.trim()) return null;
    const body = x.trim().replace(/^\{/, "").replace(/\}$/, ""), parts = [];
    let depth = 0, cur = "";
    for (const ch of body) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      if (ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
    }
    parts.push(cur);
    const out = {};
    let any = false;
    parts.forEach((p) => {
      const i = p.indexOf(":");
      if (i <= 0) return;
      const k = p.slice(0, i).trim().replace(/^["']|["']$/g, ""), v = p.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      out[k] = v === "null" || v === "" ? null : isNum(toNum(v)) ? toNum(v) : v;
      any = true;
    });
    return any ? out : { text: x };
  }
  function fmtForecast(f) {
    if (!f) return "";
    if (f.text) return f.text;
    const parts = Object.keys(f).filter((k) => f[k] !== null && f[k] !== undefined).map((k) => k + " " + (isNum(f[k]) ? signed3(f[k]) : txt(f[k])));
    return parts.join(" · ");
  }
  function fmtScreen(sc) {
    if (!sc) return "";
    if (sc.text) return sc.text;
    const d = toNum(sc.d), se = toNum(sc.se), n = toNum(sc.scenes);
    if (!isNum(d)) return isNum(n) ? "not run yet (" + fmtInt(n) + " scenes planned)" : "not run yet";
    return ["d " + signed3(d) + (isNum(se) ? " ± " + fix3(se) : ""), isNum(n) ? "on " + fmtInt(n) + " scenes" : "",
      sc.outs !== null && sc.outs !== undefined ? "outs " + txt(sc.outs) : "", sc.verdict ? String(sc.verdict) : ""].filter(Boolean).join(" · ");
  }
  function kvList(pairs) {
    const dl = h("dl", { class: "kv" });
    pairs.forEach((p) => { if (p[1] !== null && p[1] !== undefined && p[1] !== "") dl.append(h("dt", { text: p[0] }), h("dd", { text: String(p[1]) })); });
    return dl.childNodes.length ? dl : null;
  }

  // ------------------------------------------------------------------------------------------ rounds
  // binpick.rounds_data["<n>"] holds one round's facts (label, starts, ends, entry_deadline, checkpoints, goal, board,
  // board_note) and where its data lives: chart and versions are each the name of an existing field (of binpick, else
  // of the state) or the data itself.
  const ROUND_DEFAULTS = { 1: { chart: "scores", versions: "scores" }, 2: { chart: "progress", versions: "levels2" } };
  function field(v) {
    if (typeof v !== "string") return v === undefined ? null : v;
    const bp = BP();
    return bp[v] !== undefined ? bp[v] : STATE && STATE[v] !== undefined ? STATE[v] : null;
  }
  function liveRound() {
    const n = parseInt((V2().round || {}).n, 10);
    return n > 0 ? n : parseInt(BP().round, 10) || 1;
  }
  function roundNums() {
    const set = new Set([liveRound()]);
    Object.keys(obj(BP().rounds_data)).forEach((k) => { const n = parseInt(k, 10); if (n > 0) set.add(n); });
    return Array.from(set).sort((a, b) => a - b);
  }
  const selRound = () => (roundNums().indexOf(UI.round) >= 0 ? UI.round : liveRound());
  // the loop's champion belongs to one round (champion.round; the running round when it does not say)
  function champRound() { const n = parseInt(obj(LOOP().champion).round, 10); return n > 0 ? n : liveRound(); }
  const isChampRound = (r) => !!SIG && !!LOOP().champion && r.n === champRound();
  function roundInfo(n) {
    const d = Object.assign({}, ROUND_DEFAULTS[n] || {}, obj(obj(BP().rounds_data)[String(n)]));
    const cur = liveRound(), live = n === cur ? obj(V2().round) : {};
    const starts = tms(live.starts || d.starts), ends = tms(live.ends || d.ends || (n === cur ? BP().round_ends : null));
    const status = d.status || (n < cur ? "closed" : n > cur ? "next" : isFinite(ends) && ends <= now() ? "deciding" : "running");
    return { n, d, label: d.label || "Round " + n, status, starts, ends, deadline: tms(d.entry_deadline) };
  }
  const ROUND_WORD = { closed: "closed", running: "running", deciding: "being decided", next: "next" };
  function nextBoundary() {
    const t = now(), xs = [];
    roundNums().forEach((n) => { const r = roundInfo(n); [r.starts, r.ends].forEach((x) => { if (isFinite(x) && x > t) xs.push(x); }); });
    return xs.length ? Math.min.apply(null, xs) : null;
  }
  const team = (image) => String(image || "").replace(/^ghcr\.io\//, "").split("@")[0].split("/")[0];
  // A round's best entries as {uid, score, team}: the live list when it is that round's (the round before: the list
  // still in its final check), else the board recorded in rounds_data, else the newest point of the board's history.
  function boardOf(r) {
    const v = V2(), tr = parseInt(v.top_round, 10) || liveRound();
    const live = (t) => ({ uid: t[0], score: toNum(t[1]), scenes: t[2], team: team(t[4]), image: String(t[4] || "") });
    if (tr === r.n && arr(v.top).length) return { rows: v.top.filter(Array.isArray).map(live), src: "live" };
    if (tr === r.n + 1 && arr(v.top_prev).length) return { rows: v.top_prev.filter(Array.isArray).map(live), src: "final check" };
    const rec = arr(r.d.board).filter((b) => b && typeof b === "object");
    if (rec.length) return { rows: rec.map((b) => ({ uid: b.uid, score: toNum(b.score), team: b.who || b.team || "" })), src: "recorded" };
    const hist = arr(LOOP().board_history).filter((p) => p && parseInt(p.round, 10) === r.n);
    if (hist.length) {
      const p = hist[hist.length - 1];
      return { rows: arr(p.top).filter(Boolean).map((e) => ({ uid: e.uid, score: toNum(e.score), team: e.team || "" })), src: "history", at: tms(p.at) };
    }
    return { rows: [], src: null };
  }
  // Our score in a round: the champion in its round; elsewhere the round's last measured version.
  function oursOf(r) {
    if (isChampRound(r)) {
      const c = obj(LOOP().champion), nb = obj(c.numbers), sc = toNum(nb.score);
      return isNum(sc) ? { kind: "champ", score: sc, se: toNum(nb.se), p: toNum(nb.p_rank), c } : { kind: "wait", text: c.state || "no champion yet" };
    }
    const vs = arr(field(r.d.versions)), last = vs.length ? vs[vs.length - 1] : null;
    if (last && isNum(toNum(last.score))) return { kind: "version", score: toNum(last.score), name: last.name, picks: toNum(last.picks) };
    if (last && isNum(last.solved) && isNum(last.of) && last.of > 0) return { kind: "share", score: last.solved / last.of, name: last.name, solved: last.solved, of: last.of };
    const ch = obj(field(r.d.chart)), pts = arr(ch.ours).filter((p) => p && isNum(toNum(p.score)) && isFinite(tms(p.t)));
    if (pts.length) { const p = pts.sort((a, b) => tms(a.t) - tms(b.t))[pts.length - 1]; return { kind: "version", score: toNum(p.score), name: p.name }; }
    return { kind: "none" };
  }
  // The goal: in the champion's round the bar (the live bar, else the champion's, else its provisional one), the target
  // and the long run; elsewhere what rounds_data holds (goal, checkpoints).
  function goalOf(r) {
    const liveBar = r.n === liveRound() ? toNum(V2().bar) : NaN, c = obj(LOOP().champion);
    if (isChampRound(r) && c.goal && typeof c.goal === "object") {
      const g = c.goal, gb = toNum(g.bar), gp = toNum(g.bar_provisional), lr = toNum(g.long_run);
      return { kind: "champ", bar: isNum(liveBar) ? liveBar : isNum(gb) ? gb : gp, prov: !isNum(liveBar) && !isNum(gb) && isNum(gp),
        target: toNum(g.target), longRun: isNum(lr) ? lr : 0.85, note: g.note ? String(g.note) : "" };
    }
    const ch = field(r.d.chart), share = Array.isArray(ch), co = share ? {} : obj(ch);
    const goal = isNum(toNum(r.d.goal)) ? toNum(r.d.goal) : toNum(co.goal);
    const cps = arr(r.d.checkpoints || co.checkpoints).map(toNum).filter(isNum);
    return { kind: "record", bar: isNum(liveBar) ? liveBar : toNum(r.d.bar), goal, cps, share };
  }

  // ------------------------------------------------------------------------------------------ 1. round tabs
  function roundTabs() {
    const sel = selRound();
    return h("div", { class: "roundtabs", role: "group", "aria-label": "The round shown in the numbers and the chart" },
      roundNums().map((n) => {
        const r = roundInfo(n);
        return h("button", { type: "button", class: "rtab", "aria-pressed": n === sel ? "true" : "false", onclick: () => { UI.round = n; render(); } },
          h("span", { class: "rl", text: r.label }), h("span", { class: "rs " + r.status, text: ROUND_WORD[r.status] || r.status }));
      }));
  }

  // ------------------------------------------------------------------------------------------ 2. the round's numbers
  const ORD = ["1st", "2nd", "3rd"];
  function statCard(cls, key, label) {
    const c = h("div", { class: "card stat " + (cls || "") }, h("div", { class: "k" }, key ? h("span", { class: "lk " + key, "aria-hidden": "true" }) : null, label));
    for (let i = 3; i < arguments.length; i++) append(c, arguments[i]);
    return c;
  }
  function scoreCard(r) {
    const o = oursOf(r);
    if (o.kind === "champ") {
      const base = o.c.base ? "base: " + txt(o.c.base) : "";
      return statCard("ours", "ours", "Our score (the loop's champion)",
        h("div", { class: "v" }, score3(o.score), isNum(o.se) ? h("span", { class: "pm", text: " ± " + fix3(o.se) }) : null),
        h("div", { class: "d" }, "P(rank) ", h("strong", { text: pct0(o.p) }), o.c.updated ? [" · updated ", agoEl(tms(o.c.updated))] : null),
        base ? h("div", { class: "d2 clamp2", text: base, title: base }) : null);
    }
    if (o.kind === "wait") return statCard("ours", "ours", "Our score (the loop's champion)", h("div", { class: "v", text: "—" }), h("div", { class: "d2 clamp3", text: o.text, title: o.text }));
    if (o.kind === "version" || o.kind === "share") {
      const what = o.kind === "share" ? fmtInt(o.solved) + " of " + fmtInt(o.of) + " fresh scenes (" + pct1(o.score) + ")" : isNum(o.picks) ? "mean of " + fmtInt(o.picks) + " picks" : "";
      return statCard("ours", "ours", "Our score",
        h("div", { class: "v", text: score3(o.score) }),
        h("div", { class: "d" }, h("strong", { text: o.name || "our version" }), what ? " · " + what : ""),
        h("div", { class: "d2", text: "our last measured version in this round" + (SIG && LOOP().champion && r.status !== "closed" ? "; the loop's champion is for round " + champRound() : "") }));
    }
    return statCard("ours", "ours", "Our score", h("div", { class: "v", text: "—" }), h("div", { class: "d2", text: "nothing measured in this round" }));
  }
  function goalCard(r) {
    const g = goalOf(r);
    const row = (key, label, value, extra) => h("div", { class: "grow" }, h("span", { class: "lk " + key, "aria-hidden": "true" }), h("span", { class: "gl", text: label }), h("span", { class: "gv" }, value, extra || null));
    if (g.kind === "champ") {
      return statCard("goal", null, "The goal",
        h("div", { class: "grows" },
          row("ref-bar", "bar", isNum(g.bar) ? score3(g.bar) : "none yet", g.prov ? h("span", { class: "tagnote", text: "provisional" }) : null),
          row("ref-target", "target", isNum(g.target) ? score3(g.target) : h("span", { class: "muted", text: "not set yet" })),
          row("ref-long", "long run", fix2(g.longRun))),
        g.note ? h("div", { class: "d2 clamp3", text: g.note, title: g.note }) : null);
    }
    const goalText = !isNum(g.goal) ? "—" : g.share ? score3(g.goal) : fix2(g.goal);
    return statCard("goal", null, "The goal",
      h("div", { class: "grows" },
        row("ref-goal", "goal", goalText),
        g.cps.length ? row("ref-cp", "checkpoints", g.cps.map(fix2).join(" · ")) : null,
        row("ref-bar", "bar", isNum(g.bar) ? score3(g.bar) : h("span", { class: "muted", text: r.n === liveRound() ? "none this round" : "none recorded" }))),
      h("div", { class: "d2", text: "as recorded for " + r.label.toLowerCase() + (g.share && g.goal >= 1 ? " · the goal: every scene solved" : "") }));
  }
  function topCard(r) {
    const label = r.status === "closed" ? "The final top 3" : "The top 3 now";
    if (r.status === "next") return statCard("top", null, label, h("div", { class: "empty small", text: "No entries yet: the round has not started." }));
    const b = boardOf(r), rows = b.rows.slice(0, 3);
    if (!rows.length) return statCard("top", null, label, h("div", { class: "empty small", text: "No entries yet." }));
    const src = b.src === "live" ? ["live board · read ", agoEl(tms(V2().api_at || (SIG && SIG.generated)))]
      : b.src === "final check" ? "the organisers' list for the round before" : b.src === "recorded" ? "as recorded when the round closed"
        : b.src === "history" ? ["last change ", agoEl(b.at)] : "";
    return statCard("top", null, label,
      h("ol", { class: "trows" }, rows.map((e, i) => h("li", { class: "trow" },
        h("span", { class: "lk r" + (i + 1), "aria-hidden": "true" }), h("span", { class: "rk", text: ORD[i] }),
        h("span", { class: "tm", title: e.image || null }, h("strong", { text: e.team || "—" }), e.uid !== undefined && e.uid !== null ? h("span", { class: "uid", text: " uid " + e.uid }) : null),
        h("span", { class: "sc", text: score3(e.score) })))),
      h("div", { class: "d2" }, src));
  }
  function timeCard(r) {
    const dl = isFinite(r.deadline) && r.deadline > now() ? h("div", { class: "d2" }, "entry deadline " + fmtWhen(r.deadline) + " (in ", cdEl(r.deadline), ")") : null;
    if (r.status === "running") {
      return statCard("time", null, r.label + " ends in", h("div", { class: "v cd" }, cdEl(r.ends)), h("div", { class: "d", text: isFinite(r.ends) ? "ends " + fmtWhen(r.ends) + " CET" : "end not announced" }), dl);
    }
    if (r.status === "next") {
      const span = isFinite(r.starts) && r.starts > now() ? cdEl(r.starts) : "starting";
      return statCard("time", null, r.label + " starts in", h("div", { class: "v cd" }, span),
        h("div", { class: "d", text: (isFinite(r.starts) ? fmtWhen(r.starts) : "start not announced") + " → " + (isFinite(r.ends) ? fmtWhen(r.ends) + " CET" : "end not announced") }), dl);
    }
    if (r.status === "deciding") return statCard("time", null, r.label, h("div", { class: "v", text: "Ended" }), h("div", { class: "d", text: "being decided since " + fmtWhen(r.ends) + " CET" }));
    return statCard("time", null, r.label + " ended", h("div", { class: "v", text: isFinite(r.ends) ? fmtDay(r.ends) : "—" }),
      h("div", { class: "d", text: isFinite(r.ends) ? fmtWhen(r.ends) + " CET · closed" : "closed" }));
  }
  function headerCards(r) {
    return h("section", { class: "cards4", "aria-label": r.label + ": the numbers" }, scoreCard(r), goalCard(r), topCard(r), timeCard(r));
  }

  // ------------------------------------------------------------------------------------------ 3. live steps
  function stepCard(x, st) {
    if (!st || typeof st !== "object") {
      return h("article", { class: "card step s-" + x.cls }, h("div", { class: "sh" }, whoTag(x.id)), h("div", { class: "std", text: SIG ? "no status yet" : "waiting for the live feed" }));
    }
    const upd = tms(st.updated), since = tms(st.since), stale = isFinite(upd) && now() - upd > CONF.staleMs, pg = progOf(st.progress);
    const item = st.item && st.item !== "-" ? String(st.item) : "";
    return h("article", { class: "card step s-" + x.cls + (stale ? " is-stale" : ""), "data-stale-at": isFinite(upd) ? upd : null },
      h("div", { class: "sh" }, whoTag(x.id),
        h("span", { class: "badge stale", hidden: !stale, title: "no update for more than 30 minutes" }, h("span", { class: "ico", "aria-hidden": "true", text: "!" }), "stale")),
      h("div", { class: "stp", text: st.step || "unknown step" }),
      st.detail ? h("div", { class: "std", text: String(st.detail) }) : null,
      item ? h("div", { class: "sti" }, h("span", { class: "mono tag", text: item })) : null,
      pg ? progressBar(pg, x.name + ": progress") : null,
      h("div", { class: "stt" }, "since ", agoEl(since), " · updated ", agoEl(upd)));
  }
  function stepStrip() {
    const L = LOOP(), ss = obj(L.sessions);
    const sub = !SIG ? "Waiting for the live feed." : L.error ? "The loop's feed failed (" + L.error + ")." : ["Each session's current step · loop read ", agoEl(tms(L.updated))];
    return panel("Live steps", sub, h("div", { class: "steps" }, SESS.map((x) => stepCard(x, ss[x.id]))));
  }

  // ------------------------------------------------------------------------------------------ 4. pipeline board
  const ideasText = (x) => (Array.isArray(x) ? x.map(String).join(", ") : x === null || x === undefined ? "" : String(x));
  const idsOf = (x) => (Array.isArray(x) ? x.map(String) : typeof x === "string" && x.trim() ? x.split(/\s*,\s*/) : []);
  // ids side by side, each kept whole ("I-0006" never breaks at its hyphen)
  function idList(list, cls) {
    const out = h("div", { class: "ids " + (cls || "") });
    list.forEach((x, i) => { if (i) out.append(" · "); out.append(h("span", { class: "id", text: x })); });
    return out;
  }
  function ideaCard(it, withState) {
    const key = "idea:" + (it.id || it.title), f = fmtForecast(kvParse(it.forecast)), sc = fmtScreen(kvParse(it.screen));
    return h("details", { class: "icard " + sClass(it.author), open: !!UI.open[key], ontoggle: (ev) => { UI.open[key] = ev.currentTarget.open; } },
      h("summary", null,
        h("span", { class: "ctop" }, h("span", { class: "mono cid", text: it.id || "—" }), it.lane ? h("span", { class: "lane", text: String(it.lane) }) : null,
          withState ? stateChip(it.state) : null),
        h("span", { class: "ctitle", text: it.title || "(no title)" }),
        h("span", { class: "cby" }, whoTag(it.author))),
      h("div", { class: "cbody" },
        it.summary ? h("p", { text: String(it.summary) }) : null,
        kvList([["Pool", it.pool ? txt(it.pool) : ""], ["Forecast", f], ["Screen", sc], ["Card", it.path ? String(it.path) : ""]])));
  }
  // Claude A builds a cycle's bundles; Claude B scores them
  function bundleCard(b) {
    const st = String(b.state || ""), scoring = /scor/i.test(st) && !/scored/i.test(st), pg = progOf(b.progress), ideas = idsOf(b.ideas);
    return h("article", { class: "ccard s-ca" },
      h("div", { class: "ctop" }, h("span", { class: "mono cid", text: b.cycle !== undefined && b.cycle !== null ? String(b.cycle) : "—" }), stateChip(st)),
      h("div", { class: "ctitle", text: fmtInt(toNum(b.n_bundles)) + " bundles" + (ideas.length ? " over " + ideas.length + " ideas" : "") }),
      ideas.length ? idList(ideas, "cmeta mono") : null,
      pg ? h("div", { class: "s-cb" }, progressBar(pg, "Claude B: scoring progress")) : null,
      h("div", { class: "cby" }, whoTag("claude-a"), scoring || /scored/i.test(st) ? whoTag("claude-b", scoring ? "Claude B scoring" : "Claude B scored") : null));
  }
  function successCard(e, i) {
    const t = tms(e.at), d = toNum(e.d), p = toNum(e.p_rank);
    return h("article", { class: "ccard s-ca" + (i === 0 ? " champ" : "") },
      h("div", { class: "ctop" }, e.cycle !== undefined && e.cycle !== null ? h("span", { class: "mono cid", text: String(e.cycle) }) : null,
        i === 0 ? chip("good", "★", "champion") : null),
      h("div", { class: "cscore" }, h("strong", { text: score3(toNum(e.score)) }), isNum(toNum(e.se)) ? h("span", { class: "pm", text: " ± " + fix3(toNum(e.se)) }) : null),
      isNum(d) || isNum(p) ? h("div", { class: "cmeta", text: [isNum(d) ? "d " + signed3(d) : "", isNum(p) ? "P(rank) " + pct0(p) : ""].filter(Boolean).join(" · ") }) : null,
      idsOf(e.ideas).length ? idList(idsOf(e.ideas), "cmeta mono") : null,
      h("div", { class: "cmeta" }, isFinite(t) ? [fmtWhen(t), " · ", agoEl(t)] : null),
      h("div", { class: "cby" }, whoTag("claude-a")));
  }
  function lostCard(x) {
    const d = toNum(x.d), se = toNum(x.se);
    return h("article", { class: "ccard s-ca lost" },
      h("div", { class: "ctop" }, h("span", { class: "mono cid", text: x.cycle !== undefined && x.cycle !== null ? String(x.cycle) : "—" }), chip("crit", "✕", "lost")),
      Array.isArray(x.bundle) ? idList(x.bundle.map(String), "ctitle mono") : x.bundle !== undefined && x.bundle !== null ? h("div", { class: "ctitle mono", text: txt(x.bundle) }) : null,
      h("div", { class: "cscore" }, h("strong", { text: score3(toNum(x.score)) })),
      h("div", { class: "cmeta", text: [isNum(d) ? "d " + signed3(d) + (isNum(se) ? " ± " + fix3(se) : "") : "",
        x.on !== undefined && x.on !== null && x.on !== "" ? "on " + txt(x.on) : ""].filter(Boolean).join(" · ") }),
      h("div", { class: "cby" }, whoTag("claude-a")));
  }
  function column(title, list, cardFn, emptyText, extra) {
    const key = "col:" + title, all = !!UI.open[key], n = list.length, shown = all ? list : list.slice(0, CONF.cardsShown);
    return h("section", { class: "col", "aria-label": title + ": " + n },
      h("header", { class: "colh" }, h("h3", { text: title }), h("span", { class: "count", text: String(n) })),
      n ? h("div", { class: "cards" }, shown.map(cardFn)) : h("div", { class: "cempty", text: emptyText }),
      n > CONF.cardsShown ? h("button", { type: "button", class: "linkbtn more", text: all ? "Show fewer" : "Show all " + n, onclick: () => { UI.open[key] = !all; render(); } }) : null,
      extra || null);
  }
  function pipelineBoard() {
    const L = LOOP(), sel = selRound(), VB = obj(L.views_by_round);
    if (!SIG) return panel("Pipeline", "Waiting for the live feed.");
    if (L.error) return panel("Pipeline", "The loop's feed failed (" + L.error + ").");
    // the board follows the round tab: closed rounds show their history, the loop's round its live queues
    const V = VB[String(sel)] ? obj(VB[String(sel)]) : sel === champRound() ? obj(L.views) : null;
    if (!V) return panel("Pipeline · round " + sel, "No queue history for round " + sel + " (the queues started in round 2's last days).");
    const parked = arr(V.parked_ideas);
    const parkedEl = parked.length
      ? h("details", { class: "parked", open: !!UI.open.parked, ontoggle: (ev) => { UI.open.parked = ev.currentTarget.open; } },
        h("summary", { text: parked.length + " parked" }),
        h("ul", null, parked.map((it) => h("li", null, h("span", { class: "mono", text: (it.id || "—") + " " }), it.title || ""))))
      : h("div", { class: "parked", text: "0 parked" });
    const success = arr(V.success).filter(Boolean).slice().sort((a, b) => (tms(b.at) || 0) - (tms(a.at) || 0));
    return panel("Pipeline · round " + sel, h("span", { class: "legendline" }, "Cards in their author's colour: ", whoTag("claude-a"), " ", whoTag("codex-a"),
      " · bundles and the success list belong to Claude A, scoring to ", whoTag("claude-b")),
      h("div", { class: "board" },
        column("Idea queue", arr(V.idea_queue).filter(Boolean), (it) => ideaCard(it, true), "No ideas waiting", parkedEl),
        column("Cycle queue", arr(V.cycle_queue).filter(Boolean), (it) => ideaCard(it, false), "No verified idea waits for a cycle"),
        column("Bundle queue", arr(V.bundle_queue).filter(Boolean), bundleCard, "No cycle queued"),
        column("Success", success, successCard, "No champion yet"),
        column("Banned ideas", arr(V.banned_ideas).filter(Boolean).slice().reverse(), (it) => ideaCard(it, false), "None banned"),
        column("Banned bundles", arr(V.banned_bundles).filter(Boolean).slice().reverse(), lostCard, "None banned")));
  }

  // ------------------------------------------------------------------------------------------ 5. machines
  function sessionPills(by) {
    const b = obj(by);
    return h("span", { class: "pills" }, SESS.map((x) => {
      const n = toNum(b[x.id]), k = isNum(n) ? n : 0;
      return h("span", { class: "pill s-" + x.cls + (k ? "" : " zero"), title: x.name + ": " + k + " session" + (k === 1 ? "" : "s") + " on this machine" },
        h("span", { class: "sw", "aria-hidden": "true" }), x.short + " " + k);
    }));
  }
  function machineCard(m, f, key) {
    const ownerId = (m && m.owner) || (f && f.owner);
    const ownerName = sessOf(ownerId) ? sessOf(ownerId).name : ownerId ? String(ownerId) : "no owner";
    if (!m) {
      const word = f.configured ? "no live status yet" : "not set up yet";
      return h("article", { class: "card mcard pending " + sClass(ownerId) },
        h("div", { class: "mh" }, h("strong", { class: "mname", text: f.name || key }), chip("neutral", "○", word)),
        f.role ? h("div", { class: "mrole clamp2", text: String(f.role), title: String(f.role) }) : null,
        h("div", { class: "mrow" }, h("span", { text: isNum(toNum(f.cores)) ? fmtInt(toNum(f.cores)) + " cores planned" : "cores not known" }), f.fleet ? h("span", { text: String(f.fleet) + " fleet" }) : null),
        h("div", { class: "mfoot" }, whoTag(ownerId, ownerName)));
    }
    const busy = toNum(m.busy), pc = isNum(busy) ? Math.round(100 * busy) : null, load = arr(m.load).map(toNum);
    const mem = isNum(toNum(m.mem_used_gb)) && isNum(toNum(m.mem_total_gb)) ? toNum(m.mem_used_gb).toFixed(1) + " / " + Math.round(toNum(m.mem_total_gb)) + " GB" : "memory —";
    const cores = toNum(m.cores), role = m.role || (f && f.role) || "";
    return h("article", { class: "card mcard " + sClass(ownerId) + (m.reachable ? "" : " down") },
      h("div", { class: "mh" }, h("strong", { class: "mname", text: m.name || (f && f.name) || key }),
        m.reachable ? chip("good", "●", "reachable") : chip("crit", "✕", "not reachable")),
      role ? h("div", { class: "mrole clamp2", text: String(role), title: String(role) }) : null,
      m.reachable ? [
        h("div", { class: "load" },
          h("div", { class: "track", role: "img", "aria-label": "busy " + (pc === null ? "unknown" : pc + " percent") }, h("span", { class: "fill", "data-w": pc === null ? 0 : pc })),
          h("span", { class: "lv", text: pc === null ? "—" : pc + "% busy" })),
        h("div", { class: "mrow" }, h("span", { text: (isNum(cores) ? fmtInt(cores) : "—") + " cores" + (load.length && isNum(load[0]) ? " · load " + load[0].toFixed(1) : "") }), h("span", { text: mem })),
        h("div", { class: "mdoing clamp2", text: m.doing ? String(m.doing) : "idle", title: m.doing ? String(m.doing) : null }),
      ] : h("div", { class: "merr", text: m.error ? String(m.error) : "no answer" }),
      h("div", { class: "mfoot" }, whoTag(ownerId, ownerName), m.reachable ? sessionPills(m.sessions_by_owner) : null));
  }
  function machinesPanel() {
    const ms = obj(V2().machines), live = arr(ms.machines).filter((m) => m && typeof m === "object"), fleet = obj(LOOP().fleet);
    const byAlias = {}, used = new Set();
    live.forEach((m) => { if (m.alias) byAlias[String(m.alias)] = m; });
    const keys = Object.keys(fleet).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const cards = keys.map((k) => { const m = byAlias[k]; if (m) used.add(m); return machineCard(m || null, obj(fleet[k]), k); });
    live.filter((m) => !used.has(m)).forEach((m) => cards.push(machineCard(m, null, m.name || m.key || "machine")));
    const sub = !SIG ? "Waiting for the live feed." : ["Live status", ms.at ? [" · checked ", agoEl(tms(ms.at))] : " · no live status yet",
      " · the coloured counts are sessions on each machine (A Claude A, B Claude B, Cx Codex A)"];
    return panel("Machines", sub, cards.length ? h("div", { class: "machines" }, cards) : h("div", { class: "empty", text: "No machine status yet." }));
  }

  // ------------------------------------------------------------------------------------------ 6. the round's score chart
  // One form for every round: a recessive grid, threshold lines labelled in the right margin, our line in Claude A's
  // colour, the board's 1st, 2nd and 3rd places in a grey ramp, a crosshair that snaps to the nearest measurement with
  // one tooltip listing every series (keyboard: the arrow keys), and the numbers again as a table. Drawn once the panel
  // is in the page, at the box's own width, so text is never scaled (redrawn on resize).
  function chartBox(cfg) {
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
  function niceDomain(ys, hint) {
    let lo = ys.length ? Math.min.apply(null, ys) : isNum(hint.y0) ? hint.y0 : 0;
    let hi = ys.length ? Math.max.apply(null, ys) : isNum(hint.y1) ? hint.y1 : 1;
    const top = hi;
    const pad = Math.max(0.01, 0.08 * (hi - lo));
    lo -= pad; hi += pad;
    const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5].find((st) => (hi - lo) / st <= 8) || 1;
    let y0 = Math.floor(lo / step + 1e-9) * step, y1 = Math.ceil(hi / step - 1e-9) * step;
    if (y0 < 0) y0 = 0;
    if (top <= 1 && y1 > 1) y1 = 1;
    if (y1 <= y0) y1 = y0 + step;
    return { y0, y1, step, digits: step < 0.1 ? 2 : 1 };
  }
  // equal thresholds share one line and one label
  function mergeRefs(refs) {
    const out = [];
    refs.forEach((rf) => {
      const o = out.find((x) => Math.abs(x.y - rf.y) < 1e-9);
      if (o) { o.label += " · " + rf.label; o.short += " · " + rf.short; } else out.push(Object.assign({}, rf));
    });
    return out;
  }
  // collapse a step series to its changes
  function steps(list) {
    return list.filter((p, i) => i === 0 || p.y !== list[i - 1].y || p.name !== list[i - 1].name);
  }
  function refsOf(r, g) {
    const refs = [];
    const bar = (v, prov) => ({ y: v, cls: "ref-bar", label: "bar " + score3(v) + (prov ? " (provisional)" : ""), short: "bar " + score3(v) + (prov ? " (p)" : "") });
    if (g.kind === "champ") {
      if (isNum(g.bar)) refs.push(bar(g.bar, g.prov));
      if (isNum(g.target)) refs.push({ y: g.target, cls: "ref-target", label: "target " + score3(g.target), short: "target " + score3(g.target) });
      if (isNum(g.longRun)) refs.push({ y: g.longRun, cls: "ref-long", label: "long run " + fix2(g.longRun), short: fix2(g.longRun) });
    } else {
      if (isNum(g.bar)) refs.push(bar(g.bar, false));
      g.cps.forEach((v) => refs.push({ y: v, cls: "ref-cp", label: "checkpoint " + fix2(v), short: fix2(v) }));
      if (isNum(g.goal)) refs.push({ y: g.goal, cls: "ref-goal", label: "goal " + (g.share ? score3(g.goal) : fix2(g.goal)), short: "goal " + (g.share ? score3(g.goal) : fix2(g.goal)) });
    }
    return refs;
  }
  const REF_WORDS = { "ref-bar": "the bar: a rank needs more", "ref-target": "the target", "ref-long": "the long-run goal", "ref-goal": "the round's goal", "ref-cp": "checkpoints" };
  function refKeys(refs) {
    const seen = new Set(), keys = [];
    refs.forEach((rf) => { if (!seen.has(rf.cls)) { seen.add(rf.cls); keys.push({ cls: rf.cls, label: REF_WORDS[rf.cls] || "threshold" }); } });
    return keys;
  }
  // The running round and later ones over time: our champion (loop.views.success) and the round's recorded candidates,
  // the research copy, the board's 1st/2nd/3rd (rounds_data's chart, then loop.board_history), the thresholds.
  function timeModel(r, g) {
    const champ = isChampRound(r), live = r.n === liveRound();
    const P = (t, y, extra) => (y === null || y === undefined ? null : Object.assign({ x: tms(t), y: toNum(y) }, extra || {}));
    const clean = (list) => list.filter((p) => p && isFinite(p.x) && isNum(p.y)).sort((a, b) => a.x - b.x);
    let ours = clean(arr(g.ours).map((p) => p && P(p.t, p.score, { name: p.name ? String(p.name) : "", note: p.note ? String(p.note) : "" })));
    if (champ) {
      ours = clean(ours.concat(arr(obj(LOOP().views).success).map((e) => (e && (e.round === undefined || e.round === null || parseInt(e.round, 10) === r.n)
        ? P(e.at, e.score, { se: toNum(e.se), name: e.cycle !== undefined && e.cycle !== null ? "cycle " + e.cycle : "champion", note: ideasText(e.ideas) ? "ideas " + ideasText(e.ideas) : "", champ: true }) : null))));
    }
    const research = clean(arr(g.research).map((p) => p && P(p.t, p.score, { name: p.name ? String(p.name) : "" })));
    const tops = [g.first, g.second, g.third].map((l) => arr(l).map((p) => p && P(p.t, p.score, { name: p.who ? String(p.who) : "" })));
    arr(LOOP().board_history).forEach((b) => {
      if (!b || parseInt(b.round, 10) !== r.n) return;
      arr(b.top).slice(0, 3).forEach((e, i) => { if (e) tops[i].push(P(b.at, e.score, { name: [e.team, e.uid !== undefined && e.uid !== null ? "uid " + e.uid : ""].filter(Boolean).join(", ") })); });
    });
    // the live board as its newest point when the history has none for this round
    const v = V2();
    if (live && (parseInt(v.top_round, 10) || liveRound()) === r.n && tops.every((l) => !l.length)) {
      arr(v.top).slice(0, 3).forEach((t, i) => { if (Array.isArray(t)) tops[i].push(P(v.api_at || (SIG && SIG.generated), t[1], { name: team(t[4]) + ", uid " + t[0] })); });
    }
    const board = tops.map((l) => steps(clean(l)));
    // the time span: the chart's own start (or the round's), to the round's end, widened to every point
    let x0 = tms(g.t0), x1 = isFinite(r.ends) ? r.ends : tms(g.t1);
    if (!isFinite(x0) || (isFinite(r.starts) && r.starts < x0)) x0 = isFinite(r.starts) ? r.starts : x0;
    const all = [].concat(ours, research, board[0], board[1], board[2]);
    all.forEach((p) => { if (!isFinite(x0) || p.x < x0) x0 = p.x; if (!isFinite(x1) || p.x > x1) x1 = p.x; });
    if (!isFinite(x0) || !isFinite(x1) || x1 <= x0) return null;
    const gm = goalOf(r), refs = mergeRefs(refsOf(r, gm));
    const ys = [];
    all.forEach((p) => { ys.push(p.y); if (isNum(p.se)) ys.push(p.y + p.se, p.y - p.se); });
    refs.forEach((rf) => ys.push(rf.y));
    const dom = niceDomain(ys, g);
    const until = live ? Math.min(now(), x1) : x1;
    const series = [
      { cls: "ours", label: champ ? "our champion" : "our candidate", mode: "step", until, pts: ours, end: (q, cp) => (cp || q.champ || !q.name ? "ours" : q.name) + " " + score3(q.y) },
      { cls: "research", label: "research copy (not a candidate)", mode: "dots", pts: research, end: (q) => "research " + score3(q.y) },
      { cls: "r1", label: "board, 1st place", mode: "step", until, pts: board[0], end: (q) => "1st " + score3(q.y) },
      { cls: "r2", label: "board, 2nd place", mode: "step", until, pts: board[1], end: (q) => "2nd " + score3(q.y) },
      { cls: "r3", label: "board, 3rd place", mode: "step", until, pts: board[2], end: (q) => "3rd " + score3(q.y) },
    ].filter((se) => se.pts.length);
    const marks = [], t = now();
    if (isFinite(r.deadline) && r.deadline > x0 && r.deadline < x1) marks.push({ x: r.deadline, label: "entry deadline", cls: "deadline" });
    arr(g.marks).forEach((m) => { const x = m ? tms(m.t) : NaN; if (isFinite(x) && !marks.some((k) => k.label === m.label)) marks.push({ x, label: String(m.label || ""), cls: "deadline" }); });
    if (t > x0 && t < x1) marks.push({ x: t, label: "now", cls: "now" });
    if (isFinite(r.ends) && r.ends <= x1) marks.push({ x: r.ends, label: "round ends", cls: "end" });
    const keys = series.map((se) => ({ cls: se.cls, label: se.label })).concat(refKeys(refs));
    const rows = [];
    series.forEach((se) => se.pts.forEach((q) => rows.push([se.label, h("td", { class: "num", text: score3(q.y) + (isNum(q.se) ? " ± " + fix3(q.se) : "") }), fmtWhen(q.x), [q.name, q.note].filter(Boolean).join(": ")])));
    refs.forEach((rf) => rows.push([rf.label, h("td", { class: "num", text: score3(rf.y) }), "", "threshold"]));
    const what = champ ? "our champion" : "our candidates";
    return {
      sub: "Score over the round: " + what + ", the board's 1st, 2nd and 3rd places, and the thresholds. Times in CET.",
      note: g.note ? String(g.note) : "",
      keys, heads: ["", { t: "Score", num: true }, "When (CET)", "Note"], rows,
      cfg: { aria: r.label + ": " + what + " and the board's top three over time", kind: "time", x0, x1, y0: dom.y0, y1: dom.y1, ystep: dom.step,
        ytick: (y) => y.toFixed(dom.digits), fmt: score3, head: (x) => fmtWhen(x) + " CET", refs, marks, now: until, series,
        empty: "No scores yet for " + r.label.toLowerCase() },
    };
  }
  // Round 1's form: the share of fresh scenes solved, version after version (the state's scores).
  function indexModel(r, list) {
    const pts = list.filter((p) => p && isNum(p.solved) && isNum(p.of) && p.of > 0);
    if (pts.length < 2) return null;
    const vals = pts.map((p) => p.solved / p.of), gm = goalOf(r);
    const refs = refsOf(r, gm);
    boardOf(r).rows.slice(0, 3).forEach((b, i) => { if (isNum(b.score)) refs.push({ y: b.score, cls: "ref-board", label: ORD[i] + " " + score3(b.score), short: ORD[i] + " " + score3(b.score) }); });
    const merged = mergeRefs(refs), dom = niceDomain(vals.concat(merged.map((x) => x.y)), {});
    const series = [{ cls: "ours", label: "our versions", mode: "line", pts: pts.map((p, i) => ({ x: i, y: vals[i], name: String(p.name || ""), note: fmtInt(p.solved) + " of " + fmtInt(p.of) + " fresh scenes" + (p.set ? ", set " + p.set : "") })),
      end: (q) => q.name + " " + score3(q.y) }];
    const keys = [{ cls: "ours", label: "our versions (share of 1,000 fresh scenes solved)" }].concat(refKeys(refs.filter((x) => x.cls !== "ref-board")), [{ cls: "ref-board", label: "the board's final 1st, 2nd, 3rd" }]);
    const rows = pts.slice().reverse().map((p) => [String(p.name || ""), h("td", { class: "num", text: fmtInt(p.solved) + " of " + fmtInt(p.of) }), h("td", { class: "num", text: pct1(p.solved / p.of) }), p.set ? String(p.set) : "—", p.note ? String(p.note) : p.method ? "with " + p.method : ""]);
    return {
      sub: "Round 1 was scored as the share of scenes solved: our versions in the order they were measured, each on a fresh set of 1,000 scenes.",
      note: "", keys, heads: ["Version", { t: "Solved", num: true }, { t: "Share", num: true }, "Fresh set", "Note"], rows,
      cfg: { aria: r.label + ": share of fresh scenes solved by each measured version", kind: "index", x0: 0, x1: pts.length - 1, names: pts.map((p) => String(p.name || "")),
        y0: dom.y0, y1: dom.y1, ystep: dom.step, ytick: (y) => y.toFixed(dom.digits), fmt: score3, head: (x) => String(pts[x].name || ""), refs: merged, marks: [], now: null, series, empty: "" },
    };
  }
  function legendRow(keys) {
    return h("div", { class: "legend" }, keys.map((k) => h("span", { class: "item" }, h("span", { class: "lk " + k.cls, "aria-hidden": "true" }), k.label)));
  }
  function tableView(heads, rows) {
    if (!rows.length) return null;
    const t = h("table", null, h("thead", null, h("tr", null, heads.map((x) => h("th", { class: x.num ? "num" : null, text: x.t || x })))),
      h("tbody", null, rows.map((row) => h("tr", null, row.map((c, i) => (c instanceof Node && c.tagName === "TD" ? c : h("td", { class: heads[i] && heads[i].num ? "num" : null }, c)))))));
    return h("details", { class: "tview", open: !!UI.open.tview, ontoggle: (ev) => { UI.open.tview = ev.currentTarget.open; } },
      h("summary", { text: "The numbers as a table" }), h("div", { class: "tablewrap" }, t));
  }
  function scorePanel(r) {
    const raw = field(r.d.chart);
    const m = Array.isArray(raw) ? indexModel(r, raw) : timeModel(r, obj(raw));
    if (!m) return panel(r.label + ": score over time", null, h("div", { class: "empty", text: "No measurements for " + r.label.toLowerCase() + " yet." }));
    return panel(r.label + (m.cfg.kind === "index" ? ": share of scenes solved" : ": score over time"), m.sub,
      legendRow(m.keys), chartBox(m.cfg), m.note ? h("p", { class: "note", text: m.note }) : null, tableView(m.heads, m.rows));
  }
  function drawChart(box, c, width) {
    const W = Math.max(280, Math.round(width || 0)), compact = W < 620;
    const H = compact ? 280 : Math.round(Math.min(380, Math.max(300, 0.3 * W)));
    const L = compact ? 38 : 48, R = compact ? 92 : 176, T = c.marks.length ? 38 : 16, B = 30, pw = W - L - R, ph = H - T - B, xr = L + pw;
    const X = (x) => L + (c.x1 === c.x0 ? pw / 2 : ((x - c.x0) / (c.x1 - c.x0)) * pw);
    const Y = (v) => T + ((c.y1 - v) / (c.y1 - c.y0)) * ph;
    const svg = s("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, role: "group", "aria-label": c.aria });
    const tip = h("div", { class: "tip", hidden: true });
    box.replaceChildren(svg, tip);
    const add = (el) => { svg.append(el); return el; };
    const textW = (el) => { try { return el.getComputedTextLength(); } catch (e) { return 6.5 * (el.textContent || "").length; } };
    // grid and y ticks: solid hairlines
    const nY = Math.round((c.y1 - c.y0) / c.ystep);
    for (let i = 0; i <= nY; i++) {
      const v = c.y0 + i * c.ystep;
      add(s("line", { class: "gridline", x1: L, x2: xr, y1: Y(v), y2: Y(v) }));
      add(s("text", { class: "tick", x: L - 6, y: Y(v) + 4, "text-anchor": "end" }, c.ytick(v)));
    }
    add(s("line", { class: "axis", x1: L, x2: xr, y1: T + ph, y2: T + ph }));
    // x labels: a label that would touch the one before it is dropped (on the index axis the last one always stays)
    const xl = [];
    const xlab = (x, text, keep) => {
      const anchor = x < L + 18 ? "start" : x > xr - 18 ? "end" : "middle", t = add(s("text", { class: "tick", x, y: T + ph + 18, "text-anchor": anchor }, text)), w = textW(t);
      const a = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2, prev = xl[xl.length - 1];
      if (prev && a < prev.x1 + 10) { if (!keep) { t.remove(); return; } prev.el.remove(); xl.pop(); }
      xl.push({ el: t, x1: a + w });
    };
    if (c.kind === "time") {
      const day = 86400000, off = 3600000;   // a tick at each midnight, CET
      const every = Math.max(1, Math.ceil(52 / ((pw * day) / (c.x1 - c.x0))));
      for (let t = Math.ceil((c.x0 + off) / day) * day - off, k = 0; t <= c.x1; t += day, k++) {
        add(s("line", { class: "axis", x1: X(t), x2: X(t), y1: T + ph, y2: T + ph + 4 }));
        if (k % every === 0) xlab(X(t), fmtDay(t), false);
      }
    } else {
      const n = c.names.length, every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(pw / 48))));
      c.names.forEach((nm, i) => { if ((i % every === 0 && n - 1 - i >= every) || i === n - 1) xlab(X(i), nm, i === n - 1); });
    }
    // vertical marks (entry deadline, now, round end): labels above the plot, in two rows when they would collide
    const placed = [];
    c.marks.forEach((m) => {
      if (!(m.x >= c.x0 && m.x <= c.x1)) return;
      const x = X(m.x);
      add(s("line", { class: "mark " + (m.cls || ""), x1: x, x2: x, y1: T - 2, y2: T + ph }));
      if (!m.label) return;
      const t = add(s("text", { class: "marklab " + (m.cls || ""), x, y: T - 21 }, m.label)), w = textW(t);
      const opts = [[x - 4 - w, 0, "end", x - 4], [x + 4, 0, "start", x + 4], [x - 4 - w, 1, "end", x - 4], [x + 4, 1, "start", x + 4]];
      const ok = opts.find((o) => o[0] >= 2 && o[0] + w <= W - 2 && !placed.some((p) => p.row === o[1] && o[0] < p.x1 + 8 && o[0] + w + 8 > p.x0));
      if (!ok) { t.remove(); return; }
      placed.push({ x0: ok[0], x1: ok[0] + w, row: ok[1] });
      t.setAttribute("x", ok[3]); t.setAttribute("text-anchor", ok[2]); t.setAttribute("y", ok[1] ? T - 8 : T - 21);
    });
    // thresholds: dashed, across the plot
    c.refs.forEach((rf) => add(s("line", { class: "ref " + rf.cls, x1: L, x2: xr, y1: Y(rf.y), y2: Y(rf.y) })));
    // series: context first, ours last so it sits on top; the se whiskers under the markers
    const order = c.series.slice().reverse();
    order.forEach((se) => {
      const p = se.pts;
      if (!p.length) return;
      const last = p[p.length - 1];
      se.endX = se.mode === "step" && isNum(se.until) && se.until > last.x ? se.until : last.x;
      let d = "";
      if (se.mode === "step") {
        d = "M" + X(p[0].x) + " " + Y(p[0].y);
        for (let i = 1; i < p.length; i++) d += " H" + X(p[i].x) + " V" + Y(p[i].y);
        d += " H" + X(se.endX);
      } else if (se.mode === "line") d = p.map((q, i) => (i ? "L" : "M") + X(q.x) + " " + Y(q.y)).join(" ");
      if (d) add(s("path", { class: "sl " + se.cls, d }));
    });
    order.forEach((se) => se.pts.forEach((q) => {
      if (isNum(q.se) && q.se > 0) add(s("line", { class: "whisker " + se.cls, x1: X(q.x), x2: X(q.x), y1: Y(Math.min(c.y1, q.y + q.se)), y2: Y(Math.max(c.y0, q.y - q.se)) }));
    }));
    order.forEach((se) => se.pts.forEach((q) => add(s("circle", { class: "pt " + se.cls, cx: X(q.x), cy: Y(q.y), r: 4 }))));
    if (!c.series.some((se) => se.pts.length) && c.empty) add(s("text", { class: "emptynote", x: L + pw / 2, y: T + ph / 2, "text-anchor": "middle" }, c.empty));
    // labels: thresholds and the series that reach the right edge in the right margin, the others where they end
    const margin = c.refs.map((rf) => ({ y: Y(rf.y), ly: Y(rf.y), t: compact ? rf.short : rf.label, cls: "reflab " + rf.cls }));
    const inside = [];
    c.series.forEach((se) => {
      if (!se.end || !se.pts.length) return;
      const q = se.pts[se.pts.length - 1], it = { y: Y(q.y), ly: Y(q.y), t: se.end(q, compact), cls: "lab halo", se };
      (X(se.endX) > xr - 24 ? margin : inside).push(it);
    });
    spread(margin, 13, T - 4, T + ph + 6).forEach((lb) => {
      const x0 = lb.se ? X(lb.se.endX) + 1 : xr;
      if (Math.abs(lb.ty - lb.ly) > 2 || x0 < xr) add(s("path", { class: "leader", d: "M" + x0 + " " + lb.ly + " L" + (xr + 2) + " " + lb.ly + " L" + (xr + 5) + " " + lb.ty }));
      const t = add(s("text", { class: lb.cls.replace(" halo", ""), x: xr + 7, y: lb.ty + 4 }, lb.t));
      // a margin label never runs past the chart's edge: shortened with an ellipsis (the legend and the table keep it whole)
      for (let str = lb.t; textW(t) > W - xr - 9 && str.length > 4;) { str = str.slice(0, -2); t.textContent = str + "…"; }
    });
    spread(inside, 14, T + 4, T + ph - 4).forEach((e) => {
      const x = X(e.se.endX), t = add(s("text", { class: e.cls, x: x + 7, y: e.ty + 4 }, e.t));
      if (x + 7 + textW(t) > xr - 2) { t.setAttribute("x", x - 6); t.setAttribute("text-anchor", "end"); t.setAttribute("y", e.ly - 8); return; }
      const x0 = e.se.mode === "dots" ? X(e.se.pts[e.se.pts.length - 1].x) + 6 : x + 1;
      if (Math.abs(e.ty - e.ly) > 2 || x0 < x - 2) add(s("path", { class: "leader", d: "M" + x0 + " " + e.ly + " L" + (x + 1) + " " + e.ly + " L" + (x + 5) + " " + e.ty }));
    });
    // hover and keyboard layer
    const evs = Array.from(new Set([].concat.apply([], c.series.map((se) => se.pts.map((p) => p.x))))).sort((a, b) => a - b);
    const xh = add(s("line", { class: "xhair", y1: T, y2: T + ph, visibility: "hidden" })), hot = add(s("g"));
    const hit = add(s("rect", { class: "hit", x: L - 4, y: T, width: pw + 8, height: ph, tabindex: evs.length ? 0 : null, "aria-label": c.aria + ". The arrow keys step through the measurements." }));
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
        if (!p || ((c.kind === "index" || se.mode === "dots") && p.x !== x)) return;
        rows.push(h("div", { class: "row" }, h("span", { class: "lk " + se.cls, "aria-hidden": "true" }),
          h("strong", { text: c.fmt(p.y) + (isNum(p.se) ? " ± " + fix3(p.se) : "") }), h("span", { class: "nm", text: se.label + (p.name ? " · " + p.name : "") })));
        if (p.x === x) {
          hot.append(s("circle", { class: "pt hot " + se.cls, cx: px, cy: Y(p.y), r: 6 }));
          if (p.note) notes.push(p.note);
        }
      });
      tip.replaceChildren();
      append(tip, [h("div", { class: "th", text: c.head(x) }), rows, notes.map((n) => h("div", { class: "meta", text: n }))]);
      tip.hidden = false;
      // beside the crosshair, inside the plot when it fits (the margin labels stay readable)
      const tw = tip.offsetWidth || 260;
      let lx = px + 14;
      if (lx + tw > xr && px - 14 - tw >= 0) lx = px - 14 - tw;
      tip.style.left = Math.max(0, Math.min(lx, W - tw)) + "px";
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

  // ------------------------------------------------------------------------------------------ 7. announcements
  // The organisers' messages, other Discord messages and the watches' alerts, newest first. All of it is untrusted
  // text: it goes in as text, and links stay plain text.
  const squash = (x) => String(x || "").replace(/\s+/g, " ").trim().toLowerCase();
  function feedItems() {
    const v = V2(), disc = obj(v.discord), items = [], seen = [];
    arr(disc.team).forEach((m) => { if (m) { items.push({ kind: "team", t: tms(m.at), who: m.who, text: m.text }); seen.push(squash(m.text).slice(0, 40)); } });
    arr(disc.other).forEach((m) => { if (m) { items.push({ kind: "discord", t: tms(m.at), who: m.who, text: m.text }); seen.push(squash(m.text).slice(0, 40)); } });
    const alerts = v.alerts !== undefined ? arr(v.alerts) : arr(SIG && SIG.alerts);
    alerts.forEach((a) => {
      if (!a) return;
      const t = squash(a.text);
      // the Discord watch also raises an alert for a key message: show the message once
      if (/^discord\b/.test(t) && seen.some((p) => p.length >= 12 && t.indexOf(p) >= 0)) return;
      items.push({ kind: "alert", t: tms(a.at), who: "", text: a.text });
    });
    return items.sort((a, b) => (isFinite(b.t) ? b.t : 0) - (isFinite(a.t) ? a.t : 0)).slice(0, CONF.feedItems);
  }
  const FEED_LABEL = { team: "Organisers", discord: "Discord", alert: "Alert" };
  function feedItem(it) {
    const full = String(it.text || ""), cut = full.length > CONF.textCut, key = "feed:" + it.kind + ":" + it.t + ":" + full.slice(0, 32);
    let open = !!UI.open[key];
    const body = h("div", { class: "ftext", text: cut && !open ? full.slice(0, CONF.textCut).trimEnd() + "…" : full });
    const btn = cut ? h("button", { type: "button", class: "linkbtn", "aria-expanded": open ? "true" : "false", text: open ? "less" : "more" }) : null;
    if (btn) {
      btn.addEventListener("click", () => {
        open = !open; UI.open[key] = open;
        body.textContent = open ? full : full.slice(0, CONF.textCut).trimEnd() + "…";
        btn.textContent = open ? "less" : "more"; btn.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }
    return h("li", { class: "fitem " + it.kind },
      h("div", { class: "fhead" }, h("span", { class: "flabel " + it.kind, text: FEED_LABEL[it.kind] }),
        h("span", { class: "ft" }, isFinite(it.t) ? [fmtWhen(it.t), " · ", agoEl(it.t)] : "time unknown"),
        it.who ? h("span", { class: "fwho", text: String(it.who) }) : null),
      body, btn);
  }
  function announcements() {
    if (!SIG) return panel("Announcements", "Waiting for the live feed.");
    const items = feedItems();
    return panel("Announcements", "The organisers' Discord messages, other miners' messages (unverified) and the watches' alerts, newest first",
      items.length ? h("ul", { class: "feed" }, items.map(feedItem)) : h("div", { class: "empty", text: "Nothing yet." }));
  }

  // ------------------------------------------------------------------------------------------ render
  function renderStatus() {
    const box = $("#status");
    if (!box) return;
    if (!RAW) { box.replaceChildren(); $("#updated").textContent = ""; return; }
    const t = SIG ? tms(SIG.generated) : NaN, age = (now() - t) / 1000;
    const cls = !SIG ? "down" : FIX ? "live" : age < 240 && SIG_SRC === "live" ? "live" : age < 900 ? "late" : "down";
    const line = !SIG ? "live feed: " + (SIG_ERR || "loading…") : "live feed updated " + agoCoarse(t) + (FIX ? " (fixture)" : SIG_SRC === "live" ? "" : " (delayed copy)");
    if (box.getAttribute("data-line") !== cls + line) {
      box.setAttribute("data-line", cls + line);
      box.replaceChildren(h("span", { class: "dot " + cls, "aria-hidden": "true" }), line);
    }
    const st = STATE ? "lab state updated " + agoCoarse(tms(STATE.generated)) : "";
    if ($("#updated").textContent !== st) $("#updated").textContent = st;
  }
  // every second: countdowns, relative times, the stale marks; a redraw when a round starts or ends
  function tick() {
    const t = now();
    if (STATE && BOUNDARY && t >= BOUNDARY) { BOUNDARY = null; render(); return; }
    document.querySelectorAll("[data-cd]").forEach((e) => { e.textContent = left(+e.getAttribute("data-cd") - t); });
    document.querySelectorAll("[data-ago]").forEach((e) => { e.textContent = ago(+e.getAttribute("data-ago")); });
    document.querySelectorAll("[data-stale-at]").forEach((e) => {
      const stale = t - +e.getAttribute("data-stale-at") > CONF.staleMs, b = e.querySelector(".badge.stale");
      e.classList.toggle("is-stale", stale);
      if (b) b.hidden = !stale;
    });
    renderStatus();
  }
  function render() {
    if (!STATE) return;
    $("#lock-btn").hidden = !!FIX;
    const r = roundInfo(selRound());
    const part = (fn) => { try { return fn(); } catch (e) { return panel("This part failed to draw", String(e && e.message ? e.message : e)); } };
    const app = $("#app");
    app.replaceChildren();
    append(app, [part(roundTabs), part(() => headerCards(r)), part(stepStrip), part(pipelineBoard), part(machinesPanel), part(() => scorePanel(r)), part(announcements)]);
    applyWidths(app);
    drawCharts(app);
    BOUNDARY = nextBoundary();
    tick();
    $("#foot").textContent = "Decrypted in your browser. Times in CET. The live feed (board, sessions, queues, machines, Discord) refreshes every minute; the lab state on every publish.";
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
    setInterval(tick, 1000);
    refreshSignals();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { refreshState(); refreshSignals(); } });
  }
  // the fixture: no fetch, no key; the same rendering and the same timers for the clock
  function bootFixture() {
    STATE = obj(FIX.state); SIG = FIX.signals && typeof FIX.signals === "object" ? FIX.signals : null;
    RAW = new Uint8Array(1); SIG_SRC = "fixture";
    const n = parseInt(FIX.round, 10);
    if (n > 0) UI.round = n;
    $("#theme-btn").addEventListener("click", toggleTheme);
    window.addEventListener("resize", onResize);
    render();
    setInterval(tick, 1000);
  }
  if (FIX) bootFixture(); else boot();
})();
