/* Mix Test Analyzer: page logic. Four steps: test, upload, process, results.
   All calculations run in the engine (Python, in this tab). */
(function () {
  "use strict";
  const API = window.CTA_API;
  const ART = window.CTA_ART || {};
  const VER = window.CTA_VERSION || "";
  const app = document.getElementById("app");
  const stepsNav = document.getElementById("steps");

  /* ------------------------------------------------------------ state */
  const S = {
    step: 1, specs: null, order: null,
    domain: "service", test: "ifit", soon: {}, temp: "25.0", tempUnit: "C",
    files: [], active: null, confirmed: {}, checks: {}, previewFile: null,
    settings: {}, dimMode: "avg", dims: {}, labels: {}, cond: {}, typed: [], typedNo: 1,  // cond and typed: TSR subsets and typed peak loads
    batch: { project: "", mix: "", date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10), vma: "", nmas: "", binder: "", pg: "" },
    preview: null, previewBusy: false,
    run: null, manual: {}, reasons: {}, outlier: false, curveSel: "all",
    exp: { format: "xlsx", include_excluded: true }, busy: false,
    no: 1, nextNo: 2, exported: false, batches: [],  // batches: earlier batches kept for comparison this session
    wheels: [], hw: {}, showHold: false,  // column step: rows before the test unfolded
    mixes: [], mixOf: {}, mixRuns: {}, mixSel: null, mixNo: 1, oneMix: false, picked: [],  // files sorted into mixes. Each mix has its own run. S.run is the mix on screen.
    keepOut: {}, uid: null, added: [], cmpTest: null, cmpRef: null, cmpKey: null,  // comparison: mixes from results files, the reference mix, the result shown
    showTemp: false, profSel: null,  // HWTT: files grouped into wheels, and upload checks per wheel
  };
  const spec = () => S.specs[S.test];
  const isTSR = (t = S.test) => !!(S.specs && S.specs[t] && S.specs[t].grouped);
  const isHW = (t = S.test) => !!(S.specs && S.specs[t] && S.specs[t].kind === "wheel");
  const fileById = (id) => S.files.find((f) => f.id === id);
  // Standard as plain text. TSR follows the standard picked for the batch.
  const stdName = (sp, st) => (sp.standards ? sp.standards[(st || {}).tsr_std || "t283"] : sp.standard_plain || sp.standard.replace(/<[^>]+>/g, ""));
  // Files, plus typed peak loads for TSR. Each has an id and a name.
  // HWTT: one specimen per wheel. Its id is the id of the file that holds its rut curve.
  const rawSpecimens = () => isHW() ? S.wheels.map((w) => ({ id: w.curve, name: (fileById(w.curve) || {}).name || "", log: w.log, wheel: w.wheel }))
    : S.files.concat(isTSR() ? S.typed : []);
  // In mix order, so every table lists a mix together.
  const specimens = () => {
    const at = {}; S.mixes.forEach((m, i) => (at[m.id] = i));
    return rawSpecimens().map((f, i) => [f, at[S.mixOf[f.id]] == null ? 1e6 : at[S.mixOf[f.id]], i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
  };
  const typedOk = (p) => { const v = parseFloat(String(p.peak).replace(",", ".")); return isFinite(v) && v > 0; };
  const subsetCount = (mix) => { const sp = specimens().filter((f) => (!f.typed || typedOk(f)) && (!mix || S.mixOf[f.id] === mix)); const c = sp.filter((f) => S.cond[f.id]).length; return { dry: sp.length - c, cond: c }; };

  const fewSubsets = () => isTSR() && usedMixes().some((m) => { const c = subsetCount(m.id); return c.dry < spec().min_reps || c.cond < spec().min_reps; });

  /* ------------------------------------------------------------ mixes */
  const MIX_COLORS = ["#13294B", "#FF5F05", "#1B6B3A", "#7A1F1F", "#1F7A8C", "#B8860B", "#6A3D9A", "#8C564B"];
  const mixColor = (i) => MIX_COLORS[i % MIX_COLORS.length];
  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ""));
  const colorOf = (m, i) => (m && isHex(m.color) ? m.color : mixColor(i));  // the color picked in Compare, else one from the list
  const mixName = (m, b = S) => (m && String(m.name).trim()) || `Mix ${Math.max(0, b.mixes.indexOf(m)) + 1}`;
  const usedMixes = (b = S) => { const n = new Set(Object.values(b.mixOf)); return b.mixes.filter((m) => n.has(m.id)); };
  const inMix = (m) => specimens().filter((f) => S.mixOf[f.id] === m.id);
  const curMix = (b = S) => b.mixes.find((m) => m.id === b.mixSel) || usedMixes(b)[0] || b.mixes[0];
  const newMix = (name = "", key = null) => { const m = { id: "m" + S.mixNo++, name, key, vma: "", nmas: "", binder: "", pg: "" }; S.mixes.push(m); return m; };
  // The mix part of a file name: what is left once the specimen part (R1, _2, Left) is taken off. Null when there is none.
  function mixKey(name) {
    const m = /^(.*?)[\s_-]+(?:(?:rep|replicate|specimen|spec|sample|wheel|r|s|d|c)?[\s_-]?\d{1,2}|left|right|l|r)$/i.exec(stem(name).trim());
    return m && m[1].trim() ? m[1].trim() : null;
  }
  function mixTitle(key) {
    const t = key.replace(/^(?:hwtt|i-?fit|ideal-?ct|ideal-?rt|ht-?idt|donut|slt-?scb|scb|dct|idt|tsr)[\s_-]+/i, "") || key;
    return t.replace(/_/g, " ").replace(/^mix[\s-]*(?=[A-Z0-9]{1,3}$)/i, "Mix ").trim();
  }
  // Put new specimens into mixes. Files the user has already placed stay where they are.
  function sortIntoMixes(again) {
    const all = rawSpecimens(), ids = new Set(all.map((f) => f.id));
    if (again) { S.mixOf = {}; S.oneMix = false; }
    Object.keys(S.mixOf).forEach((k) => { if (!ids.has(k)) delete S.mixOf[k]; });
    const fresh = all.filter((f) => !S.mixOf[f.id]); if (!fresh.length) return;
    const keys = new Map(all.map((f) => [f.id, f.typed ? null : mixKey(f.name)]));
    const sizes = {}; keys.forEach((k) => { if (k) sizes[k.toLowerCase()] = (sizes[k.toLowerCase()] || 0) + 1; });
    // names tell the mixes apart only when they make real groups, not one group per file
    const good = Object.values(sizes).some((n) => n > 1);
    fresh.forEach((f) => {
      const k = good && !S.oneMix ? keys.get(f.id) : null, low = k && k.toLowerCase();
      let m = low && S.mixes.find((x) => x.key === low);
      if (!m && low) { const free = S.mixes.find((x) => !x.key && !x.name && !Object.values(S.mixOf).includes(x.id)); m = free || newMix(); m.key = low; m.name = mixTitle(k); }
      if (!m) m = S.mixes[S.mixes.length - 1] || newMix();
      S.mixOf[f.id] = m.id;
    });
    if (again) S.mixes = S.mixes.filter((m) => Object.values(S.mixOf).includes(m.id));
  }
  function moveTo(ids, mixId) {
    const m = mixId === "new" ? newMix() : S.mixes.find((x) => x.id === mixId); if (!m) return;
    if (!ids.some((id) => S.mixOf[id] !== m.id)) { S.picked = []; render(); return; }
    ids.forEach((id) => (S.mixOf[id] = m.id));
    S.picked = []; S.run = null; render();
    if (mixId === "new") { const n = app.querySelector(`[data-mixname="${m.id}"]`); if (n) n.focus(); }
  }
  // Results are kept per mix. The one on screen lives in S.run, S.manual and so on; the others wait in S.mixRuns.
  const RUN_KEYS = ["uid", "run", "manual", "reasons", "outlier", "curveSel", "profSel"];
  const stash = () => { if (S.run && S.mixSel) { const o = {}; RUN_KEYS.forEach((k) => (o[k] = S[k])); S.mixRuns[S.mixSel] = o; } };
  function showMix(id) {
    stash(); const o = S.mixRuns[id]; if (!o) return;
    S.mixSel = id; RUN_KEYS.forEach((k) => (S[k] = o[k]));
  }
  // Every mix of one batch as a batch of its own, for the comparison and the export.
  function mixViews(b = S) {
    if (!b.run) return [];
    return b.mixes.map((m) => {
      const o = m.id === b.mixSel ? b : b.mixRuns[m.id];
      if (!o || !o.run) return null;
      const v = { ...b, mix: m, current: false }; RUN_KEYS.forEach((k) => (v[k] = o[k]));
      return v;
    }).filter(Boolean);
  }
  const runIds = (b = S) => mixViews(b).map((v) => v.run.run);
  const batchOf = (m, b = S) => ({ ...b.batch, mix: m ? mixName(m, b) : "", vma: m ? m.vma : "", nmas: m ? m.nmas : "", binder: m ? m.binder : "", pg: m ? m.pg : "", ...(m && isHex(m.color) ? { color: m.color } : {}) });
  function mixesCard() {
    const all = specimens(); if (!all.length) return "";
    const logs = {}; if (isHW()) S.wheels.forEach((w) => { if (w.log && w.log !== w.curve) logs[w.curve] = 1; });
    const used = usedMixes(), sel = S.picked.filter((id) => all.some((f) => f.id === id));
    const word = isTSR() ? "specimen" : isHW() ? "wheel" : "file", n = (k) => `${k} ${word}${k === 1 ? "" : "s"}`;
    const names = S.mixes.map((m) => mixName(m).toLowerCase()), twice = names.some((x, i) => names.indexOf(x) !== i);
    const rows = S.mixes.map((m, i) => {
      const fs = inMix(m);
      return `<div class="mixrow" data-mix="${m.id}"><label class="mixname"><i style="background:${colorOf(m, i)}"></i><input type="text" data-mixname="${m.id}" value="${esc(m.name)}" placeholder="Mix ${i + 1}" maxlength="60" aria-label="Name of mix ${i + 1}"></label>
        <div class="mixfiles">${fs.map((f) => `<span class="mchip${sel.includes(f.id) ? " on" : ""}" draggable="true" data-chip="${esc(f.id)}"><button type="button" data-act="pickfile" data-id="${esc(f.id)}" aria-pressed="${sel.includes(f.id)}" title="Drag to another mix, or click to select">${esc(f.typed ? label(f) : stem(f.name))}${logs[f.id] ? " <small>+ log</small>" : ""}</button></span>`).join("") || '<span class="small muted">Empty. Drag files here.</span>'}</div>
        <span class="small muted mixn">${fs.length ? n(fs.length) : `<button class="x" type="button" data-act="rmmix" data-id="${m.id}" title="Remove this empty mix" aria-label="Remove ${esc(mixName(m))}">✕</button>`}</span></div>`;
    }).join("");
    return `<section class="card" id="mixcard"><div class="row"><h3>${mark(twice ? "attn" : "done")}Mixes</h3><span class="chip navy">${n(all.length)} in ${used.length} mix${used.length === 1 ? "" : "es"}</span><span class="spacer"></span>
        <button class="btn small" data-act="addmix">Add a mix</button>${S.mixes.length > 1 ? '<button class="btn small" data-act="onemix">All one mix</button>' : ""}${used.length > 1 || S.oneMix || S.mixes.length > 1 ? '<button class="btn small" data-act="sortmix">Sort by file name</button>' : ""}</div>
      <p class="small muted">Each mix gets its own averages and its own report. Rename a mix here. Drag a ${word} to move it, or click it and pick a mix.</p>
      <div class="mixrows">${rows}<div class="mixrow mixnew" data-mix="new"><span class="small muted">Drop here to start a new mix</span></div></div>
      ${twice ? '<div class="notice">Two mixes have the same name. Rename one so you can tell them apart.</div>' : ""}
      ${sel.length ? `<div class="movebar"><strong>${n(sel.length)} selected. Move to:</strong>${S.mixes.filter((m) => sel.some((id) => S.mixOf[id] !== m.id)).map((m) => `<button class="btn small" data-act="moveto" data-id="${m.id}">${esc(mixName(m))}</button>`).join("")}<button class="btn small" data-act="moveto" data-id="new">New mix</button><button class="linkbtn" data-act="unpick">Cancel</button></div>` : ""}
    </section>`;
  }
  function mixTabs() {
    const v = mixViews(); if (v.length < 2) return "";
    return `<div class="mixtabs" role="tablist" aria-label="Mix">${v.map((x) => { const bad = x.run.replicates.some((r) => r.error || (r.warnings && r.warnings.length)); return `<button role="tab" data-act="showmix" data-id="${x.mix.id}" aria-selected="${x.mix.id === S.mixSel}"><i style="background:${colorOf(x.mix, S.mixes.indexOf(x.mix))}"></i>${esc(mixName(x.mix))}${bad ? '<span class="warn" title="Has warnings">!</span>' : ""}</button>`; }).join("")}</div>`;
  }
  const mixHead = (f, i, list, cols) => (usedMixes().length > 1 && (!i || S.mixOf[list[i - 1].id] !== S.mixOf[f.id]) ? (() => { const m = S.mixes.find((x) => x.id === S.mixOf[f.id]); return `<tr class="mixsep"><td colspan="${cols}"><i style="background:${colorOf(m, S.mixes.indexOf(m))}"></i>${esc(mixName(m))}</td></tr>`; })() : "");
  // Batch details: one line for the batch, one row per mix.
  function detailsCard() {
    const b = S.batch, ms = usedMixes();
    const c = (m, k, l, ph = "") => `<td><input type="text" data-mixinfo="${m.id}" data-k="${k}" value="${esc(m[k])}" placeholder="${ph}" aria-label="${l} of ${esc(mixName(m))}"></td>`;
    return `<section class="card"><h3>Batch details (optional)</h3><p class="small muted">For the record and the report. Not used in calculations.</p>
      <div class="fgrid4">${bf("project", "Project ID")}<label class="f">Test date<input type="date" data-batch="date" value="${esc(b.date)}"></label>
        <label class="f">Test temperature (°${S.tempUnit})<input type="text" inputmode="decimal" id="temp2" value="${esc(S.temp)}"></label></div>
      <div class="tblwrap"><table class="tbl mixinfo"><thead><tr><th>Mix</th><th>Design VMA (%)</th><th>NMAS (mm)</th><th>Binder content (%)</th><th>Binder PG</th></tr></thead><tbody>
        ${ms.map((m) => `<tr><td><label class="mixname"><i style="background:${colorOf(m, S.mixes.indexOf(m))}"></i><input type="text" data-mixname="${m.id}" value="${esc(m.name)}" placeholder="${esc(mixName(m))}" maxlength="60" aria-label="Mix name"></label></td>${c(m, "vma", "Design VMA")}${c(m, "nmas", "NMAS")}${c(m, "binder", "Binder content")}${c(m, "pg", "Binder PG", "e.g. 64-22")}</tr>`).join("")}</tbody></table></div></section>`;
  }

  /* ------------------------------------------------------------ helpers */
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fin = (v) => typeof v === "number" && isFinite(v);
  // small "?" that shows a short note on hover, tap or keyboard focus
  const help = (t) => `<span class="hlp" tabindex="0" role="button" aria-label="${esc(t)}" data-tip="${esc(t)}">?</span>`;
  const HELP = {
    mode: "Raw uses the recorded points as they are. Fitted draws a smooth curve through the record to find the peak and key points more reliably when the data are noisy. The note below says what the fit is used for in this test.",
    zero: "Displacement starts at zero where the load first reaches the start load, so seating slack is not counted.",
    trim: "Data before the load reaches the start value, and after it drops below the end value, are left out. The defaults follow the standard.",
    poisson: "Fixed uses 0.35 for every specimen. From secant stiffness estimates it for each specimen from its stiffness, using Yin et al. (2018).",
    rate: "The measured displacement rate compared with the rate the standard requires. Green is within tolerance.",
  };
  const fmt = (v, dp = 2) => (fin(v) ? (Math.abs(v) >= 1e5 ? v.toExponential(2).replace("e+", "e") : v.toFixed(dp)) : "–");
  const fmtSig = (v, n = 4) => (fin(v) ? Number(v.toPrecision(n)).toString() : "–");
  const stem = (n) => String(n).replace(/\.[^.]+$/, "");
  const toast = (msg, bad, act) => {
    const t = document.getElementById("toast");
    t.textContent = msg;
    if (act) {
      const b = document.createElement("button");
      b.className = "tbtn"; b.type = "button"; b.textContent = act.label;
      b.onclick = () => { clearTimeout(toast._t); t.className = "toast"; act.fn(); };
      t.append(b);
    }
    t.className = "toast show" + (bad ? " bad" : "") + (act ? " act" : "");
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = "toast"), act ? 9000 : bad ? 6000 : 3000);
  };
  const ROLE_LABEL = { time: "Time", load: "Load", load2: "Load 2 (averaged)", lld: "LLD", lld2: "LLD 2 (averaged)", cmod: "CMOD", ignore: "Ignore",
    passes: "Passes", rut: "Rut depth", temp: "Water temperature" };
  const UNITS = {
    time: [["s", "s"], ["ms", "ms"], ["min", "min"]],
    load: [["kn", "kN"], ["n", "N"], ["lbf", "lbf"], ["kip", "kip"]],
    disp: [["mm", "mm"], ["in", "in"], ["um", "µm"]],
    rut: [["mm", "mm"], ["in", "in"]],
    temp: [["c", "°C"], ["f", "°F"]],
  };
  const unitKind = (role) => (role === "time" ? "time" : ["load", "load2"].includes(role) ? "load" : ["lld", "lld2", "cmod"].includes(role) ? "disp"
    : role === "rut" ? "rut" : role === "temp" ? "temp" : null);
  const unitText = (u) => ({ kn: "kN", n: "N", lbf: "lbf", kip: "kip", mm: "mm", in: "in", um: "µm", s: "s", ms: "ms", min: "min", c: "°C", f: "°F" }[u] || u || "");

  /* ------------------------------------------------------------ steps bar */
  const STEPS = ["Test", "Upload", "Process", "Results", "Compare"];
  function canGo(n) {
    if (n === 1) return true;
    if (n === 2) return !!S.test;
    if (n === 3) return (S.files.length > 0 || (isTSR() && S.typed.some(typedOk))) && allConfirmed() && S.typed.every((p) => !isTSR() || typedOk(p))
      && (!isHW() || S.wheels.length > 0);
    if (n === 4) return !!S.run;
    return n === 5;  // open at any time, also with only earlier results
  }
  function stepState(n) {
    if (n === 1) return S.test && String(S.temp).trim() !== "" ? "done" : "todo";
    if (n === 2) {
      if (!specimens().length || (S.seen || 1) < 2) return "todo";
      if (isHW()) return allConfirmed() && canGo(3) && S.wheels.every((w) => S.hw[w.curve] && !S.hw[w.curve].error) ? "done" : "attn";
      const bad = S.files.some((f) => { const c = S.checks[f.id]; return !c || c.error || checkBad(c); });
      const few = fewSubsets();
      return allConfirmed() && canGo(3) && !bad && !few ? "done" : "attn";
    }
    if (n === 3) {
      if (!specimens().length || (S.seen || 1) < 3) return "todo";
      if (!specimens().every((f) => dimsReady(f.id))) return "attn";
      return S.run ? "done" : "todo";
    }
    if (n === 4) {
      if (!S.run) return "todo";
      const { inc } = included();
      const cv = idxCov();
      const ok = enoughReps() && S.run.replicates.every((r) => !r.error && !r.warnings.length) && !(cv != null && cv > COV_FLAG);
      return ok ? "done" : "attn";
    }
    if (n === 5) return cmpViews().length > 1 && (S.step === 5 || S.added.length) ? "done" : "todo";
    return "todo";
  }
  const STATE_TITLE = { done: "Done", attn: "Needs your attention", todo: "Not started" };
  function renderSteps() {
    stepsNav.innerHTML = STEPS.map((t, i) => {
      const n = i + 1, cur = S.step === n, st = stepState(n);
      let sub = "";
      if (n === 1 && st === "done") sub = `: ${esc(spec().name)}, ${esc(S.temp || "–")} °${S.tempUnit}`;
      if (n === 2 && S.files.length) sub = `: ${S.files.length} file${S.files.length === 1 ? "" : "s"}`;
      if (n === 2 && isTSR() && S.typed.length) sub = `: ${specimens().length} specimen${specimens().length === 1 ? "" : "s"}`;
      if (n === 5 && S.added.length) sub = `: ${S.added.length} added`;
      return `<button class="step" data-go="${n}" ${cur ? 'aria-current="step"' : ""} ${canGo(n) ? "" : "disabled"} title="${STATE_TITLE[st]}">
        <span class="n ${st}">${n}</span><span>${t}${sub}</span></button>`;
    }).join("") + (S.files.length ? `<button class="stepclear" data-act="clearfiles" title="Remove all loaded files. You can undo this.">Clear files</button>` : "");
    const cur = stepsNav.querySelector("[aria-current]");
    if (cur && stepsNav.scrollWidth > stepsNav.clientWidth) stepsNav.scrollLeft = cur.offsetLeft - 16;
  }
  const mark = (st) => `<i class="si ${st}" title="${STATE_TITLE[st] || ""}" aria-label="${STATE_TITLE[st] || ""}"></i>`;
  function guide() {
    let txt = "", btn = "";
    if (S.step === 1) { txt = S.files.length ? "Your files are loaded. Select a test to go back to them." : "Set the temperature, then select your test. The upload page opens next."; }
    else if (S.step === 2) {
      const gs = groups(), open = gs.findIndex(([s]) => !S.confirmed[s]);
      const bad = S.files.filter((f) => { const c = S.checks[f.id]; return c && checkBad(c); }).length;
      const sc = subsetCount(), few = fewSubsets();
      if (isHW()) {
        const err = S.wheels.filter((w) => S.hw[w.curve] && S.hw[w.curve].error).length;
        if (!S.files.length) { txt = "Add the files for each wheel, or load the example files to try the tool."; btn = `<button class="btn small" data-act="examples">Load example files</button>`; }
        else if (open >= 0) { txt = `Check the columns of the table file and confirm them.`; btn = `<button class="btn primary small" data-act="gconfirm" data-sig="${esc(gs[open][0])}">Show columns</button>`; }
        else if (err) { txt = `${err} wheel${err === 1 ? "" : "s"} could not be read. Remove ${err === 1 ? "it" : "them"} or fix the columns.`; }
        else { txt = `${S.wheels.length} wheel${S.wheels.length === 1 ? "" : "s"} read. Continue to processing.`; btn = `<button class="btn primary small" data-go="3">Continue to processing</button>`; }
        return `<div class="guide"><span class="pill">Next</span><span class="gt">${txt}</span>${btn}</div>`;
      }
      if (!S.files.length && !(isTSR() && S.typed.length)) { txt = isTSR() ? "Add one file per specimen, or type peak loads below. Then tick Conditioned for each conditioned specimen." : EXAMPLES[S.test] ? "Add one file per replicate, or load the example files to try the tool." : "Add one file per replicate."; btn = EXAMPLES[S.test] ? `<button class="btn small" data-act="examples">Load example files</button>` : ""; }
      else if (open >= 0) { txt = gs.length > 1 ? `Check the columns of Format ${String.fromCharCode(65 + open)} and confirm them.` : "Check the columns and confirm them."; btn = `<button class="btn primary small" data-act="gconfirm" data-sig="${esc(gs[open][0])}">Show columns</button>`; }
      else if (isTSR() && !canGo(3)) { txt = "Type a peak load for each typed specimen, or remove the empty rows."; }
      else if (few) { txt = `${sc.dry} dry and ${sc.cond} conditioned${usedMixes().length > 1 ? " in all" : ""}. Both standards ask for at least ${spec().min_reps} in each subset${usedMixes().length > 1 ? " of every mix" : ""}. Tick Conditioned for each conditioned specimen.`; btn = `<button class="btn small" data-go="3">Continue anyway</button>`; }
      else { txt = bad ? `Columns confirmed. ${bad} file${bad === 1 ? " has" : "s have"} a warning in Loading checks. You can still continue.` : isTSR() ? `${sc.dry} dry and ${sc.cond} conditioned specimens. Columns confirmed. Continue to processing.` : "Columns confirmed and loading checks pass. Continue to processing."; btn = `<button class="btn primary small" data-go="3">Continue to processing</button>`; }
    } else if (S.step === 3) {
      const p = specimens().filter((f) => !dimsReady(f.id)).length;
      if (p) { txt = `Enter the dimensions or accept the defaults for ${p} specimen${p === 1 ? "" : "s"}.`; btn = `<button class="btn soft small" data-act="acceptall">Accept all defaults</button>`; }
      else { txt = "Dimensions are in. Check the fit, then run the analysis."; btn = `<button class="btn primary small" data-act="run">Run analysis</button>`; }
    } else if (S.step === 5) {
      const n = cmpViews().length;
      txt = !n ? "Add the zip or results file from an earlier download." : n === 1 ? "One mix so far. Add earlier results, or process another mix, to compare." : `${n} mixes side by side. Pick the reference mix, then download the comparison.`;
      btn = "";
    } else if (S.step === 4) {
      const sp4 = S.specs[S.run.test], { inc } = included(), nI = inc.filter(Boolean).length;
      const nW = S.run.replicates.filter((r) => r.error || (r.warnings && r.warnings.length)).length;
      const cv = idxCov();
      const mn = mixViews().length > 1 ? `${esc(mixName(curMix()))}: ` : "";
      if (nW) txt = `${mn}${nW} replicate${nW === 1 ? " has" : "s have"} warnings. Read them in the Replicates table, then export.`;
      else if (!enoughReps() && sp4.grouped) txt = `Fewer than ${sp4.min_reps} specimens are included in a subset. ${esc(stdName(sp4, S.run.settings))} asks for at least ${sp4.min_reps} in each. Export, or include more.`;
      else if (nI < sp4.min_reps) txt = `${mn}Only ${nI} replicate${nI === 1 ? " is" : "s are"} included. ${esc(sp4.standard_plain || sp4.standard)} asks for at least ${sp4.min_reps}. Export, or include more.`;
      else if (cv != null && cv > COV_FLAG && S.run.test !== "hwtt") txt = `All checks pass, but the ${esc(S.short[sp4.index] || sp4.index)} COV is ${cv.toFixed(1)}%${sp4.grouped ? " in a subset" : ""}. Look at the curves for an outlier, then export.`;
      else txt = mn ? `${mn}all replicates pass their checks. Look at each mix, then export.` : "All replicates pass their checks. Review the results, then export.";
      btn = `<button class="btn primary small" data-act="export" ${S.busy ? "disabled" : ""}>${S.busy ? "Building files…" : mn ? `Export all ${mixViews().length} mixes (.zip)` : "Export results (.zip)"}</button>`;
      if (S.exported && !S.busy) { txt = "Results exported. Compare the mixes, or process another batch."; btn = `<button class="btn primary small" data-go="5">Compare mixes</button>`; }
    }
    return `<div class="guide"><span class="pill">Next</span><span class="gt">${txt}</span>${btn}</div>`;
  }
  function go(n) {
    if (!canGo(n)) return;
    S.step = n; S.seen = Math.max(S.seen || 1, n); render(); window.scrollTo(0, 0);
    if (n === 3) refreshPreview();
  }
  const footer = () => "";  // the footer is static in index.html
  let pressing = false, waiting = false;
  let frozen = false;  // the walkthrough holds the page still while it prepares the next step
  function render() {
    if (frozen) return;
    if (pressing) { waiting = true; return; }  // a redraw between press and release would lose the click
    waiting = false;
    renderSteps();
    const f = [null, viewTest, viewUpload, viewProcess, viewResults, viewCompare][S.step];
    const held = holdFocus();
    app.innerHTML = guide() + f() + footer();
    held();
    after();
  }
  // A redraw replaces every field. Put the cursor back in the same one, so typing can go on.
  function holdFocus() {
    const el = document.activeElement;
    if (!el || !app.contains(el)) return () => {};
    const same = (x) => x.tagName === el.tagName && x.id === el.id && JSON.stringify(x.dataset) === JSON.stringify(el.dataset);
    if (!el.id && !Object.keys(el.dataset).length) return () => {};
    const nth = [...app.querySelectorAll(el.tagName)].filter(same).indexOf(el);
    let a = null, z = null; try { a = el.selectionStart; z = el.selectionEnd; } catch (e) { /* not a text field */ }
    return () => {
      const n = [...app.querySelectorAll(el.tagName)].filter(same)[nth]; if (!n) return;
      n.focus({ preventScroll: true });
      if (a != null) try { n.setSelectionRange(a, z); } catch (e) { /* not a text field */ }
    };
  }
  // Redraw after a field was changed. Waits until the next field has the cursor and a click in progress has landed.
  function softRender() { waiting = true; setTimeout(() => { if (waiting) render(); }, 0); }
  const released = () => { if (!pressing) return; pressing = false; if (waiting) setTimeout(() => { if (waiting) render(); }, 30); };
  addEventListener("pointerdown", () => { pressing = true; }, true);
  ["pointerup", "pointercancel", "blur"].forEach((k) => addEventListener(k, (e) => { if (k !== "blur" || e.target === window) released(); }, true));
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse" && !e.buttons) released(); }, true);  // released outside the window
  let afterFns = [];
  function after() { const fns = afterFns; afterFns = []; fns.forEach((fn) => fn()); }

  /* ------------------------------------------------------------ step 1: test */
  function viewTest() {
    const order = S.order[S.domain];
    if (!order.includes(S.test)) S.test = order[0];
    const sp = spec();
    const cards = order.map((k) => {
      const t = S.specs[k], cur = k === S.test;
      const outs = [...new Set(t.outputs.filter((o) => o.main).map((o) => o.label))].join(", ");
      return `<article class="tcard" data-act="pick" data-k="${k}" ${cur && (S.seen || 1) > 1 || cur && window.Tour && Tour.active() ? 'aria-current="true"' : ""}>
        ${cur && (S.seen || 1) > 1 ? '<span class="tag">Selected</span>' : ""}
        <div class="art">${ART[k] || ""}</div>
        <h3>${esc(t.name)}</h3>
        <span class="std">${t.standard} · ${esc(t.geometry)}</span>
        <div class="row"><span class="chip navy">${t.control_label} · ${fmtRate(t.rate)} ${t.rate_unit}</span></div>
        <p class="small muted">Outputs: ${t.grouped ? "TSR, with dry and conditioned strengths S<sub>1</sub> and S<sub>2</sub>." : outs + (k === "idealct" ? ", plus N<sub>flex</sub>." : ".")}</p>
        <span class="small" style="color:var(--navy)"><strong>Needs:</strong> ${needsText(t)}</span>
        <span class="small muted oneline" title="${esc(t.temp_note)}">${esc(t.temp_note)}</span>
        <button class="btn${cur && (S.seen || 1) > 1 ? " navy" : ""}" data-act="pick" data-k="${k}" aria-label="Select ${esc(t.name)} and go to upload">Select</button>
      </article>`;
    }).join("") + (S.soon[S.domain] || []).map((x) => `<article class="tcard soon" aria-disabled="true">
        <span class="tag">Coming soon</span>
        <div class="art">${ART[x.key] || ""}</div>
        <h3>${esc(x.name)}</h3>
        <span class="std">${esc(x.standard)}</span>
        <p class="small muted">Not available yet.</p>
      </article>`).join("");
    return `<section class="stack"><h1>Choose your test</h1>
      <p class="lead">Enter the test temperature or pick a range, then select the test you ran. You only process the test you need.</p></section>
      <section class="card tcard-scale">
        <h2>Test temperature</h2>
        ${scaleHTML()}
        <div class="row tempin"><input type="text" inputmode="decimal" class="num" id="temp" value="${esc(S.temp)}" aria-label="Test temperature">
          <div class="seg" role="group" aria-label="Temperature unit"><button data-act="tunit" data-u="C" aria-pressed="${S.tempUnit === "C"}">°C</button><button data-act="tunit" data-u="F" aria-pressed="${S.tempUnit === "F"}">°F</button></div>
          <span class="small muted">Typing a temperature that is clearly low, intermediate or high picks that range. The temperature is recorded in the report.</span></div>
      </section>
      <section class="tests">${cards}</section>`;
  }
  // Temperature ranges: key, label, usual temperature (°C), drawn from/to (°C) on the scale.
  const DOMAINS = [["low", "Low", -12, -40, 5], ["service", "Intermediate", 25, 5, 35], ["high", "High", 50, 35, 70]];
  const SCALE = [-40, 70];  // °C at the left and right ends of the ranges
  const toC = (v, u) => (u === "F" ? (v - 32) * 5 / 9 : v);
  const fromC = (c, u) => (u === "F" ? c * 9 / 5 + 32 : c);
  const tempC = () => { const v = parseFloat(String(S.temp).replace(",", ".")); return isFinite(v) ? toC(v, S.tempUnit) : null; };
  // A typed temperature picks a range only when it is clearly inside one. Between 0 and 10 °C and
  // between 30 and 40 °C the range stays as it is, so the user picks it.
  const clearDomain = (c) => (c == null ? null : c <= 0 ? "low" : c >= 10 && c <= 30 ? "service" : c >= 40 ? "high" : null);
  const minus = (v) => String(v).replace(/^-/, "−");  // typographic minus for display
  const clampC = (c) => Math.min(SCALE[1], Math.max(SCALE[0], c));
  // The three ranges are drawn the same width, so the marker is placed range by range.
  const pctAt = (c) => {
    c = clampC(c);
    const i = DOMAINS.findIndex(([, , , a, b]) => c <= b), [, , , a, b] = DOMAINS[i < 0 ? 2 : i];
    return ((100 / 3) * ((i < 0 ? 2 : i) + (c - a) / (b - a))).toFixed(2);
  };
  const posStyle = (c) => `--l:${pctAt(c)}%`;
  function scaleHTML() {
    const u = S.tempUnit, c = tempC();
    const zones = DOMAINS.map(([d, l, typ, a, b]) => `<button class="tzone z-${d}" role="radio" data-act="domain" data-d="${d}" aria-checked="${S.domain === d}" tabindex="${S.domain === d ? 0 : -1}" >
        <b>${l}</b><span>${minus(fromC(typ, u).toFixed(0))} °${u} typical</span><small>${S.order[d].map((k) => esc(S.specs[k].name)).join(", ")}</small></button>`).join("");
    const hid = c == null ? " hidden" : "", at = posStyle(c == null ? 0 : c);
    return `<div class="tscale">
      <div class="tmark${hid}" id="tmark" style="${at}" aria-hidden="true">${esc(S.temp)} °${u}</div>
      <div class="tzones" role="radiogroup" aria-label="Temperature range">${zones}</div>
      <div class="ttrack" aria-hidden="true"><i class="tdot${hid}" id="tdot" style="${at}"></i></div>
    </div>`;
  }
  function moveMarker() {
    const c = tempC();
    ["#tmark", "#tdot"].forEach((q) => {
      const m = app.querySelector(q); if (!m) return;
      m.classList.toggle("hidden", c == null);
      if (c != null) m.setAttribute("style", posStyle(c));
    });
    const m = app.querySelector("#tmark"); if (m && c != null) m.textContent = `${S.temp} °${S.tempUnit}`;
  }
  function setDomain(d, keepTemp) {
    if (S.domain === d) return;
    S.domain = d; S.test = S.order[d][0];
    // Tapping a range sets its usual temperature, unless the entered one already sits in that range
    // (or within 5 °C of its edge, for tests run near a boundary).
    const c = tempC(), [, , typ, a, b] = DOMAINS.find((x) => x[0] === d);
    if (!keepTemp && (c == null || c < a - 5 || c > b + 5)) S.temp = fromC(typ, S.tempUnit).toFixed(1);
    resetForTest();
  }
  const fmtRate = (r) => (r < 0.01 ? String(r) : String(+r.toFixed(3)));
  function needsText(t) {
    if (t.kind === "wheel") return "rut depth vs. passes for each wheel (machine file or table)";
    if (t.grouped) return "load, or a typed peak load (time and deformation for the rate check)";
    if (t.needs.length === 1) return "load (time and LLD for the rate check)";
    const m = { time: "time", load: "load", lld: "LLD", cmod: "CMOD" };
    let s = t.needs.map((x) => m[x]).join(", ");
    if (t.optional.includes("cmod")) s += " (CMOD optional)";
    if (t.optional.includes("time")) s += ", and time for the rate check";
    return s;
  }

  /* ------------------------------------------------------------ step 2: upload */
  function groups() {
    const g = new Map();
    S.files.forEach((f) => { if (!f.cols) return; if (!g.has(f.signature)) g.set(f.signature, []); g.get(f.signature).push(f); });
    return [...g.entries()];
  }
  function allConfirmed() { return groups().every(([sig]) => S.confirmed[sig]); }
  function missingRoles(f) {
    const roles = Object.values(f.cols).reduce((a, c) => (a[c.role] = 1, a), {});
    return spec().needs.filter((r) => !roles[r]);
  }
  function viewUpload() {
    const sp = spec();
    const gs = groups();
    if (gs.length && !gs.find(([s]) => s === S.active)) S.active = gs[0][0];
    const HW0 = isHW();
    const gHtml = gs.map(([sig, fs], i) => {
      const ok = S.confirmed[sig];
      const m = fs[0].meta;
      const desc = [m.format === "xlsx" ? "Excel sheet" : (m.delimiter || "") + " separated",
        m.units_row ? "units row" : "no units row", fs[0].time_reset ? "time resets" : null, `${fs[0].header.length} columns`].filter(Boolean).join(" · ");
      return `<div class="group" role="button" tabindex="0" data-act="group" data-sig="${esc(sig)}" ${sig === S.active ? 'aria-current="true"' : ""}>
        <div class="row"><strong>Format ${String.fromCharCode(65 + i)}</strong><span class="small muted">${esc(desc)}</span><span class="spacer"></span>
          ${ok ? '<span class="chip ok">✓ Columns confirmed</span>' : '<span class="chip warn">Check columns</span>'}</div>
        ${HW0 ? `<div class="filelist">${fs.map((f) => `<span class="fchip">${esc(f.name)} <small>${f.rows} rows</small>${rmBtn(f)}</span>`).join("")}</div>` : `<span class="small muted">${fs.length} file${fs.length === 1 ? "" : "s"}, ${esc(fs[0].name)}${fs.length > 1 ? " and others" : ""}</span>`}
      </div>`;
    }).join("");
    const errs = S.fileErrors && S.fileErrors.length ? `<div class="notice err"><strong>Some files could not be read.</strong><ul>${S.fileErrors.map((e) => `<li>${esc(e.name)}: ${esc(e.error)}</li>`).join("")}</ul></div>` : "";
    const nReview = gs.filter(([s]) => !S.confirmed[s]).reduce((a, [, fs]) => a + fs.length, 0);
    const prevB = S.batches.length ? S.batches.reduce((a, b) => (b.no > a.no ? b : a)) : null;
    const batchNote = prevB ? `<p class="batchnote">Batch ${S.no}. ${S.batches.length === 1 ? esc(batchName(prevB)) + " is" : S.batches.length + " earlier batches are"} kept for comparison.${!S.files.length ? ` <button class="linkbtn" data-act="lastbatch">Back to ${esc(batchName(prevB))} results</button>` : ""}</p>` : "";
    const HW = isHW();
    return `<section class="stack"><h1>Upload test files</h1>
      <p class="lead">${HW ? "Add the files for each wheel, for one mix or several. Machine result files are read directly. A profile log is matched to its wheel by its data. Any other table needs its columns confirmed once."
        : "Add one file per replicate, for one mix or several. The tool sorts them into mixes and finds time, load, LLD and CMOD in each file. You check them once per file format."}</p>${batchNote}</section>
      <div class="grid-side">
        <section class="card">
          <div class="drop" id="drop"><svg width="40" height="40" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 20h14" stroke="#13294B" stroke-width="2" fill="none" stroke-linecap="round"/></svg>
            <strong>${HW ? "Drop result files, profile logs, CSV or XLSX here" : "Drop CSV, TXT or XLSX files here"}</strong><span class="small muted">Select several at once.${HW ? " One wheel is one replicate." : ""}</span><span class="small muted">Or drop the zip or <span class="mono">_results.json</span> from an earlier download. Files, names and dimensions all come back.</span>
            <div class="row"><label class="btn navy">Browse files<input type="file" id="fileinput" multiple accept=".csv,.txt,.tsv,.dat,.log,.xlsx,.xlsm,.json,.zip" class="hidden"></label>
            ${EXAMPLES[S.test] ? `<button class="btn" data-act="examples">Load example files</button>` : ""}</div>
            <span class="small muted">${!EXAMPLES[S.test] ? "Example files for this test are coming soon." : HW ? "Example files are machine files with the test name, date and time removed: Mix A ran 20,000 passes, Mix B stopped early." : ["scb", "idt"].includes(S.test) ? "Example files are synthetic curves for two mixes." : isTSR() ? "Example files are lab records with names and dates removed: three dry and three conditioned specimens." : "Example files are lab records with names and dates removed. Two mixes, to show how they are sorted."}</span>
          </div>
          ${errs}
          ${HW && S.files.length ? wheelsList() : ""}
          ${gs.length && HW ? `<div class="groups">${gHtml}</div>` : ""}
          ${gs.length && !HW ? `<div class="groups">${gHtml}</div>
          <div class="row small filesfoot"><span class="muted">${S.files.length} file${S.files.length === 1 ? "" : "s"} added. Remove a single file in Loading checks below.</span><span class="spacer"></span><button class="linkbtn rmall" data-act="rmall">Remove all files</button></div>` : ""}
        </section>
        ${HW ? hwNeedsCard() : `<section class="card"><h3>What the tool needs for ${esc(sp.name)}</h3>
          <p class="small"><strong>Needs:</strong> ${needsText(sp)}</p>
          <p class="small muted">${sp.control_label} at ${fmtRate(sp.rate)} ${sp.rate_unit}. Target ${esc(rateTarget(sp))}. ${sp.min_hz ? `Sampling at least ${sp.min_hz} Hz.` : "Sampling is reported. The standards set no minimum."}</p>
          ${sp.tol_note ? `<p class="small muted">${esc(sp.tol_note)}</p>` : ""}${sp.tol_text ? `<p class="small muted">${esc(sp.tol_text)}</p>` : ""}
          ${sp.grouped ? `<p class="small muted">Map the deformation (LVDT) column as LLD for the rate check. Tick Conditioned for each moisture-conditioned specimen. Unticked specimens are the dry subset.</p>` : ""}
          <p class="small muted">Units are read from the header or units row. When a file does not say, the tool works them out from the values and the loading rate, and marks the ones to check.</p>
        </section>`}
      </div>
      ${mixesCard()}
      ${S.active && gs.find(([s]) => s === S.active) ? mappingCard(gs.find(([s]) => s === S.active)) : ""}
      ${S.files.length ? (HW ? hwChecksCard() : checksCard()) : ""}
      ${isTSR() ? typedCard() : ""}
      <div class="foot"><button class="btn" data-go="1">Back</button>
        <span class="spacer"></span>${nReview ? `<span class="small warn">${nReview} file${nReview === 1 ? "" : "s"} need${nReview === 1 ? "s" : ""} the columns confirmed</span>` : ""}${isTSR() && specimens().length ? (() => { const c = subsetCount(); return `<span class="small ${fewSubsets() ? "warn" : "muted"}">Dry ${c.dry} · Conditioned ${c.cond}</span>`; })() : ""}
        <button class="btn primary" data-go="3" ${canGo(3) ? "" : "disabled"}>Continue to processing</button></div>`;
  }
  const checkBad = (c) => [c.rate, c.hz, c.end].some((x) => x && x.ok === false);
  const UNIT_NAME = { in: "inches", mm: "mm", um: "µm", s: "seconds", ms: "ms", min: "minutes" };
  // The rate misses its target by exactly a unit factor: Offer the unit that fits.
  function unitHints(want) {
    return groups().filter(([g]) => want(g)).map(([sig, fs]) => {
      // files with the same header share their units, so every one of them has to agree
      const hs = fs.map((f) => ((S.checks[f.id] || {}).rate || {}).hint), h = hs[0], f = fs[0];
      if (!h || !hs.every((x) => x && x.role === h.role && x.unit === h.unit)) return "";
      const c = f.cols.find((x) => x.role === h.role); if (!c) return "";
      return `<div class="notice"><strong>Check the unit of ${esc(c.name)}.</strong> The loading rate fits the test if it is in ${UNIT_NAME[h.unit]}. <button class="btn soft small" data-act="usehint" data-sig="${esc(sig)}" data-i="${c.index}" data-u="${h.unit}">Set to ${UNIT_NAME[h.unit]}</button></div>`;
    }).join("");
  }
  function rateTarget(sp) {
    if (sp.tol_note || Math.abs(sp.rate_tol / sp.rate - 0.05) < 1e-9) return `${fmtRate(sp.rate)} ${sp.rate_unit} ± 5%`;
    return `${fmtRate(sp.rate)} ± ${+sp.rate_tol.toFixed(4)} ${sp.rate_unit}`;
  }
  // Column step: the first rows of the file as a table, with a role and unit picker on each column.
  const AUTO = (c) => c.unit_source === "guess" || c.unit_source === "rate";
  const SHEET_ROLE = { ...ROLE_LABEL, load2: "Load 2", lld2: "LLD 2", ignore: "Not used", temp: "Water temp." };
  const cellNum = (v) => (v == null ? "" : v === 0 ? "0" : Math.abs(v) < 1e-4 ? v.toExponential(1) : Number(v.toPrecision(4)).toString());
  function sheetFile(fs) { return fs.find((f) => f.id === S.previewFile) || fs[0]; }
  function sheetTable(f) {
    const hw = isHW(), roles = hw ? ["passes", "rut", "temp", "ignore"] : ["load", "load2", "lld", "lld2", "cmod", "time", "ignore"];
    const sh = (!hw && S.checks[f.id] && S.checks[f.id].sheet) || f.sheet || { n: f.rows, first: 1, last: f.rows, start: 1, head: [], before: [] };
    // on a phone the columns in use come first, in reading order
    const cols = innerWidth < 720 ? f.cols.slice().sort((a, b) => roles.indexOf(a.role) - roles.indexOf(b.role) || a.index - b.index) : f.cols;
    const off = (c) => (c.role === "ignore" ? ' class="off"' : "");
    const heads = cols.map((c) => {
      const kind = unitKind(c.role), auto = AUTO(c), nm = kind && (UNITS[kind].find(([v]) => v === c.unit) || ["", c.unit || ""])[1];
      const unit = kind ? `<select class="un${c.unit_source === "guess" ? " chk" : ""}" data-act="unit" data-i="${c.index}" aria-label="Unit of ${esc(c.name)}" title="${auto ? (c.unit_source === "rate" ? "Set automatically. The loading rate fits this unit." : "Set automatically from the values. Check it.") : "Unit"}">
          ${hw ? "" : `<option value="auto" ${auto ? "selected" : ""}>${auto ? esc(nm) + " (auto)" : "Auto"}</option>`}
          ${UNITS[kind].map(([v, l]) => `<option value="${v}" ${(!auto || hw) && c.unit === v ? "selected" : ""}>${l}</option>`).join("")}</select>` : "";
      return `<th scope="col"><span class="pick${c.role === "ignore" ? " no" : ""}"><select class="ro" data-act="role" data-i="${c.index}" aria-label="What ${esc(c.name)} holds">${roles.map((x) => `<option value="${x}" ${c.role === x ? "selected" : ""}>${SHEET_ROLE[x]}</option>`).join("")}</select>${unit}</span></th>`;
    }).join("");
    const line = (row, n, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><th scope="row">${n}</th>${cols.map((c) => `<td${off(c)}>${cellNum(row[c.index])}</td>`).join("")}</tr>`;
    const span = cols.length, nb = sh.first - 1, open = S.showHold;
    let body = `<tr class="nm"><th scope="row">Name</th>${cols.map((c) => `<td${off(c)}>${esc(c.name)}</td>`).join("")}</tr>`;
    if (f.meta && f.meta.units_row) body += `<tr class="us"><th scope="row">Unit</th>${cols.map((c) => `<td${off(c)}>${esc(c.unit_text || "")}</td>`).join("")}</tr>`;
    if (nb > 0) {
      const what = sh.hold ? "Contact hold" : "Before the test";
      body += `<tr class="hold"><th scope="row">1 to ${nb.toLocaleString()}</th><td colspan="${span}"><span>${what}, ${f.all_rows ? "included" : "left out"}</span>
        ${f.all_rows ? "" : `<button class="linkbtn" data-act="showhold" aria-expanded="${!!open}">${open ? "Hide" : "Show"}</button>`}<button class="linkbtn" data-act="allrows" data-v="${f.all_rows ? 0 : 1}">${f.all_rows ? "Leave out" : "Include"}</button></td></tr>`;
      if (open && !f.all_rows) {
        body += sh.before.slice(0, nb).map((row, k) => line(row, k + 1, "pre")).join("");
        if (nb > sh.before.length) body += `<tr class="more"><th></th><td colspan="${span}">${(nb - sh.before.length).toLocaleString()} more rows in this part</td></tr>`;
      }
    }
    body += sh.head.slice(0, (f.all_rows ? sh.n : sh.last) - sh.start + 1).map((row, k) => line(row, (sh.start + k).toLocaleString(), k === 0 && nb > 0 && !f.all_rows ? "go" : "")).join("");
    const end = f.all_rows ? sh.n : sh.last, left = end - sh.start + 1 - sh.head.length;
    if (left > 0) body += `<tr class="more"><th></th><td colspan="${span}">${left.toLocaleString()} more rows, read to row ${end.toLocaleString()}</td></tr>`;
    if (!f.all_rows && sh.last < sh.n) body += `<tr class="hold"><th scope="row">${(sh.last + 1).toLocaleString()} to ${sh.n.toLocaleString()}</th><td colspan="${span}"><span>After the test, left out</span></td></tr>`;
    return `<div class="sheetwrap" tabindex="0" role="region" aria-label="First rows of ${esc(f.name)}"><table class="sheet"><thead><tr><th></th>${heads}</tr></thead><tbody>${body}</tbody></table></div>`;
  }
  function sheetSide(f, fs) {
    const c = S.checks[f.id], sp = spec();
    const tabs = fs.length > 1 ? `<div class="tabs">${fs.map((x) => `<button data-act="pfile" data-id="${x.id}" aria-pressed="${x.id === f.id}">${esc(stem(x.name))}</button>`).join("")}</div>` : "";
    const li = (ok, t) => `<li class="${ok === false ? "bad" : ok ? "ok" : "note"}"><b aria-hidden="true">${ok === false ? "✗" : ok ? "✓" : "!"}</b><span>${t}</span></li>`;
    let items = "", plot = "";
    if (!c) plot = '<div class="noplot"><span class="busy"></span> Reading the columns</div>';
    else if (c.error) { plot = '<div class="noplot">The curve appears once load and displacement are set.</div>'; items = li(false, esc(c.error)); }
    else {
      const x = S.test === "dct" ? "CMOD (mm)" : isTSR() ? "Deformation (mm)" : "LLD (mm)";
      plot = plotSVG({ series: [{ cls: "raw", pts: c.plot, name: "Recorded" }], x, y: "Load (kN)" }, { w: 380, h: 260, band: c.trim });
      items = (c.shape || []).map((q) => li(q.ok, esc(q.text))).join("");
      const rt = c.rate, hz = c.hz;
      if (rt.value != null) items += li(rt.ok, `Loading rate ${fmtSig(rt.value, 3)} ${sp.rate_unit}${rt.ok ? "" : `, target ${esc(rateTarget(sp))}`}`);
      if (hz.value != null && hz.ok != null) items += li(hz.ok, `Sampling ${fmtSig(hz.value, 3)} Hz${hz.ok ? "" : `, needs ${hz.min} Hz`}`);
      if (c.end && c.end.ok === false && (c.shape || []).every((q) => q.ok)) items += li(false, esc(c.end.short));
      const g = f.cols.filter((q) => q.role !== "ignore" && q.unit_source === "guess" && unitKind(q.role));
      if (g.length) items += li(null, `No unit in the file for ${g.map((q) => esc(SHEET_ROLE[q.role])).join(" and ")}. ${g.length === 1 ? "It is" : "They are"} set from the values, so check ${g.length === 1 ? "it" : "them"}.`);
    }
    return `<div class="sheetside"><h4>Does this look like your test?</h4>${tabs}${plot}<ul class="quick">${items}</ul>${unitHints((g) => g === f.signature)}</div>`;
  }
  function mappingCard([sig, fs]) {
    const f = sheetFile(fs), sp = spec(), gs = groups(), many = gs.length > 1;
    const letter = String.fromCharCode(65 + gs.findIndex(([g]) => g === sig));
    const miss = missingRoles(f), done = S.confirmed[sig];
    const notes = [];
    if (isHW()) { notes.push(...f.notes); if (!f.cols.some((c) => c.role === "temp")) notes.push("No temperature column. The water temperature will not be checked."); }
    else {
      notes.push(...f.notes);
      if (!f.cols.some((c) => c.role === "time") && sp.optional.includes("time")) notes.push("No time column. The tool still reads the file, but it cannot check the loading rate or sampling.");
      if (f.cols.some((c) => c.role === "lld2") || f.cols.some((c) => c.role === "load2")) notes.push("Load 2 and LLD 2 are averaged with the first one.");
      if (f.cols.some((c) => c.role === "lld" && /actuator|stroke|position|\bram\b/i.test(c.name))) notes.push("LLD comes from the machine stroke here. It is zeroed at the start load.");
    }
    const tabs = many ? `<div class="fmts" role="tablist" aria-label="File formats">${gs.map(([g, x], k) => `<button role="tab" data-act="group" data-sig="${esc(g)}" aria-selected="${g === sig}">Format ${String.fromCharCode(65 + k)}<small>${x.length} file${x.length === 1 ? "" : "s"}${S.confirmed[g] ? ', <span class="ok">confirmed</span>' : ""}</small></button>`).join("")}</div>` : "";
    return `<section class="card" id="mapcard"><div class="row maphead"><h3>${mark(done ? "done" : "attn")}What is in each column?</h3><span class="spacer"></span>
        ${done ? '<span class="chip ok">✓ Confirmed</span>' : `<button class="btn primary" data-act="confirm" data-sig="${esc(sig)}" ${miss.length ? "disabled" : ""}>${many ? `Confirm Format ${letter}` : "Confirm columns"}</button>`}</div>
      <p class="small muted maplead">These are the first rows of ${fs.length === 1 ? "your file" : `<strong>${esc(f.name)}</strong>`}. Pick another heading to change what a column is, or its unit.${fs.length > 1 ? ` It applies to all ${fs.length} files with these columns.` : ""}</p>
      ${tabs}
      ${miss.length ? `<div class="notice">Pick a column for ${miss.map((r) => SHEET_ROLE[r]).join(" and ")}.</div>` : ""}
      <div class="${isHW() ? "" : "mapgrid"}">${sheetTable(f)}${isHW() ? "" : sheetSide(f, fs)}</div>
      ${notes.length ? `<ul class="small muted" style="margin:0;padding-left:18px">${[...new Set(notes)].map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    </section>`;
  }
  function checksCard() {
    const sp = spec();
    const list = specimens().filter((f) => !f.typed), nc = sp.grouped ? 7 : 6;
    const rows = list.map((f, i) => mixHead(f, i, list, nc) + (() => {
      const c = S.checks[f.id];
      if (!c) return `<tr><td>${esc(stem(f.name))}</td>${sp.grouped ? condCell(f) : ""}<td colspan="4"><span class="busy"></span></td><td class="rm">${rmBtn(f)}</td></tr>`;
      if (c.error) return `<tr><td>${esc(stem(f.name))}</td>${sp.grouped ? condCell(f) : ""}<td colspan="4" class="bad">${esc(c.error)}</td><td class="rm">${rmBtn(f)}</td></tr>`;
      const r = c.rate, hz = c.hz;
      const rt0 = r.value == null ? `<span class="muted">${esc(r.text || "–")}</span>` : `<span class="${r.ok ? "ok" : "bad"}">${r.ok ? "✓" : "✗"} ${fmtSig(r.value, 4)} ${sp.rate_unit}</span>`;
      const hzt = hz.value == null ? `<span class="muted">${r.text === "No time column" ? "Not checked" : "–"}</span>` : hz.ok == null ? `<span class="muted">${fmt(hz.value, 1)} Hz</span>` : `<span class="${hz.ok ? "ok" : "bad"}">${hz.ok ? "✓" : "✗"} ${fmt(hz.value, 1)} Hz</span>`;
      const rt = rt0;
      return `<tr><td>${esc(stem(f.name))}</td>${sp.grouped ? condCell(f) : ""}<td style="white-space:nowrap">${rt}</td><td class="small muted">${esc(rateTarget(sp))}</td><td style="white-space:nowrap">${hzt}</td><td class="small">${esc(c.segment)}${c.missing && c.missing.length ? ` · <span class="warn">missing ${c.missing.join(", ")}</span>` : ""}${c.end && c.end.ok === false ? `<br><span class="bad" title="${esc(c.end.text.replace(/<[^>]+>/g, ""))}">✗ ${esc(c.end.short)}</span>` : ""}</td><td class="rm">${rmBtn(f)}</td></tr>`;
    })()).join("");
    return `<section class="card"><h3>${mark(S.files.every((f) => { const c = S.checks[f.id]; return c && !c.error && !checkBad(c) && c.rate.text !== "No time column"; }) ? "done" : "attn")}Loading checks</h3>
        <div class="tblwrap"><table class="tbl"><thead><tr><th>File</th>${sp.grouped ? "<th>Subset</th>" : ""}<th>${sp.control === "cmod" ? "CMOD" : sp.grouped ? "Deformation" : "LLD"} rate ${help(HELP.rate)}</th><th>Target</th><th>Sampling</th><th>Segment</th><th class="rm"><span class="sr">Remove</span></th></tr></thead><tbody>${rows}</tbody></table></div>
        ${unitHints((g) => g !== S.active)}
        ${sp.grouped ? `<p class="small muted">Tick Conditioned for each moisture-conditioned specimen. Unticked specimens are the dry subset.</p>` : ""}
        <p class="small muted">Rate is a line fit of ${sp.control === "cmod" ? "CMOD" : sp.grouped ? "deformation (the column mapped as LLD)" : "LLD"} vs. time from 25% of peak (rising) to the ${sp.end_load} kN cut-off${S.test === "dct" ? " (D7313 uses the slope of CMOD vs. time over the whole record)" : ""}. Checks warn only. They never block a run.</p>
      </section>`;
  }

  const condCell = (f) => `<td><label class="condchk"><input type="checkbox" data-act="condchk" data-id="${esc(f.id)}" ${S.cond[f.id] ? "checked" : ""}><span>Conditioned</span></label></td>`;
  // TSR: specimens with only a peak load recorded
  function typedCard() {
    const U = [["kn", "kN"], ["n", "N"], ["lbf", "lbf"]];
    const rows = S.typed.map((p) => `<tr><td><input type="text" data-label="${esc(p.id)}" value="${esc(label(p))}" style="width:120px" aria-label="Specimen name"></td>
      <td><input type="text" inputmode="decimal" class="num${typedOk(p) || p.peak === "" ? "" : " bad"}" data-peak="${esc(p.id)}" value="${esc(p.peak)}" placeholder="peak" aria-label="Peak load for ${esc(label(p))}"></td>
      <td><div class="seg" role="group" aria-label="Unit">${U.map(([v, l]) => `<button data-act="punit" data-id="${esc(p.id)}" data-v="${v}" aria-pressed="${p.unit === v}">${l}</button>`).join("")}</div></td>
      ${condCell(p)}<td class="rm"><button class="x" type="button" data-act="rmtyped" data-id="${esc(p.id)}" title="Remove this row" aria-label="Remove ${esc(label(p))}">✕</button></td></tr>`).join("");
    return `<section class="card"><div class="row"><h3>Peak loads typed in</h3><span class="spacer"></span><span class="small muted">Optional. For specimens with only a peak load recorded.</span></div>
      ${S.typed.length ? `<div class="tblwrap"><table class="tbl"><thead><tr><th>Specimen</th><th>Peak load</th><th>Unit</th><th>Subset</th><th class="rm"><span class="sr">Remove</span></th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
      <div class="row"><button class="btn soft small" data-act="addtyped">+ Add a specimen</button><span class="small muted">Typed specimens have no curve, so their loading rate is not checked.</span></div>
    </section>`;
  }

  /* ------------------------------------------------------------ step 3: process */
  function defaultsFor(test) {
    const t = S.specs[test];
    const d = { mode: t.mode, start_load: t.start_load, end_load: t.end_load, seating: t.seating, tare: false, poisson: "fixed", mu: 0.35, mix: "design", window: 0.15, av7: false };
    if (t.grouped) Object.assign(d, { tsr_std: "t283", cond: "ft60", cond_text: "" });
    if (t.kind === "wheel") Object.assign(d, { rut_limit: 12.5, temp_set: "", temp_tol: 1.0 });
    return d;
  }
  function viewProcess() {
    if (isHW()) return viewProcessHW();
    const sp = spec(), st = S.settings;
    const std = stdName(sp, st);
    const dev = [];
    const d = defaultsFor(S.test);
    if (sp.grouped && (st.cond === "other" || (st.tsr_std === "t283" && st.cond === "w60"))) dev.push("conditioning");
    if (st.mode !== d.mode) dev.push("data mode");
    if (+st.start_load !== d.start_load || +st.end_load !== d.end_load) dev.push("trim");
    if (st.seating !== d.seating) dev.push("seating energy");
    if (st.tare) dev.push("load tare");
    const fitTests = ["ifit", "idealct", "donut", "dct"];
    const tsrSet = !sp.grouped ? "" : `<div class="stack" style="gap:6px"><span class="label">Standard</span>
        <div class="seg" role="group" aria-label="Standard">${Object.entries(sp.standards).map(([k, l]) => `<button data-act="tsrstd" data-v="${k}" aria-pressed="${st.tsr_std === k}">${esc(l)}</button>`).join("")}</div>
        <span class="small muted">${st.tsr_std === "t283" ? "TSR = S<sub>2</sub>/S<sub>1</sub>, to two decimals." : "TSR = 100 S<sub>2</sub>/S<sub>1</sub>, in %."} Specimens are tested at 25 °C.</span></div>
      <div class="stack" style="gap:6px"><span class="label">Conditioning (this batch)</span>
        <div class="seg wrap" role="group" aria-label="Conditioning">${Object.entries(S.tsrCond).map(([k, l]) => `<button data-act="condmode" data-v="${k}" aria-pressed="${st.cond === k}">${esc(l)}</button>`).join("")}</div>
        ${st.cond === "other" ? `<input type="text" data-set="cond_text" value="${esc(st.cond_text || "")}" placeholder="Describe the conditioning" aria-label="Conditioning used" maxlength="200">` : ""}
        <span class="small muted">${st.tsr_std === "t283" ? "T 283 includes one freeze-thaw cycle before 24 h at 60 °C. Another option is noted in the report." : "D4867 conditions 24 h at 60 °C. A freeze-thaw cycle is optional (Note 7) and is noted in the report."}</span></div>
      <div class="stack" style="gap:6px"><span class="label">Rate check</span><span class="small">Deformation, ${esc(rateTarget(sp))}. ${esc(sp.tol_text || "")}</span></div>`;
    const settings = `<section class="card"><h3>${mark(dev.length ? "attn" : "done")}Settings</h3>${tsrSet}
      ${fitTests.includes(S.test) ? `<div class="stack" style="gap:6px"><span class="label">Data mode ${help(HELP.mode)}</span>
        <div class="seg" role="group"><button data-act="mode" data-v="fitted" aria-pressed="${st.mode === "fitted"}">Fitted</button><button data-act="mode" data-v="raw" aria-pressed="${st.mode === "raw"}">Raw</button></div>
        <span class="small muted">${sp.fit_note}</span></div>` : `<div class="stack" style="gap:6px"><span class="label">Data mode</span><span class="small">Raw data. ${sp.fit_note}</span></div>`}
      <div class="stack" style="gap:6px"><span class="label">Displacement zero ${help(HELP.zero)}</span><span class="small">At the start load, for every replicate</span></div>
      <div class="stack" style="gap:6px"><span class="label">Trim ${help(HELP.trim)}</span>
        <div class="row"><label class="f">Start at load (kN)<input type="text" inputmode="decimal" class="num" data-set="start_load" value="${st.start_load}"></label>
        <label class="f">End below load (kN)<input type="text" inputmode="decimal" class="num" data-set="end_load" value="${st.end_load}"></label></div></div>
      ${["ifit", "scb"].includes(S.test) ? `<label class="toggle"><input type="checkbox" data-set="seating" ${st.seating ? "checked" : ""}><span>Add seating energy<small>${esc(sp.seating_note)}</small></span></label>` : ""}
      <label class="toggle"><input type="checkbox" data-set="tare" ${st.tare ? "checked" : ""}><span>Tare load<small>Subtract the first load reading from every load. Lowers G<sub>f</sub> by a few percent. Flagged when on.</small></span></label>
      ${S.test === "idealct" ? `<div class="stack" style="gap:6px"><span class="label">Poisson's ratio for N<sub>flex</sub> ${help(HELP.poisson)}</span>
        <div class="seg" role="group"><button data-act="poisson" data-v="fixed" aria-pressed="${st.poisson === "fixed"}">Fixed 0.35</button><button data-act="poisson" data-v="sc" aria-pressed="${st.poisson === "sc"}">From secant stiffness</button></div>
        ${st.poisson === "sc" ? `<div class="seg" role="group"><button data-act="mix" data-v="design" aria-pressed="${st.mix === "design"}">N<sub>design</sub> specimens</button><button data-act="mix" data-v="av7" aria-pressed="${st.mix === "av7"}">7% air voids</button></div>` : ""}
        <span class="small muted">Yin et al. (2018). μ = 0.15 + 0.35/(1 + e<sup>a + b·S<sub>c</sub></sup>), S<sub>c</sub> = P<sub>max</sub>/Δ<sub>Pmax</sub>.</span></div>` : ""}
      ${S.test === "idealrt" ? `<label class="toggle"><input type="checkbox" data-set="av7" ${st.av7 ? "checked" : ""}><span>Also report RT<sub>Index</sub> at 7% air voids<small>For field cores outside 7.0 ± 0.5% air voids (D8360 Note 11): 0.446·e<sup>0.1186·AV</sup>·RT<sub>Index</sub>. Uses the air voids you enter for each specimen.</small></span></label>` : ""}
      ${dev.length ? `<div class="notice">Changed from ${std}: ${dev.join(", ")}. This is flagged in the report.</div>` : ""}
      <button class="linkbtn" data-act="resetset">Reset to ${std} defaults</button>
    </section>`;
    const pv = S.preview;
    const pvl = specimens().filter((f) => !f.typed), pf = pvl.find((f) => f.id === S.previewFile) || pvl[0];
    S.previewFile = pf ? pf.id : null;
    let pvHtml = pf ? '<p class="muted small"><span class="busy"></span> Fitting…</p>' : '<p class="muted small">Typed peaks have no curve to preview.</p>';
    if (pv && pv.error) pvHtml = `<div class="notice err">${esc(pv.error)}</div>`;
    else if (pv && pf && !S.previewBusy) {
      const o = pv.outputs;
      const chips = [];
      if (fin(o.r2_pre)) chips.push(`<span class="chip ${o.r2_pre >= 0.997 ? "ok" : "warn"}">${o.r2_pre >= 0.997 ? "✓" : "!"} Pre-peak R² ${fmt(o.r2_pre, 4)}</span>`);
      if (fin(o.r2_post)) chips.push(`<span class="chip ${o.r2_post >= 0.997 ? "ok" : "warn"}">${o.r2_post >= 0.997 ? "✓" : "!"} Post-peak R² ${fmt(o.r2_post, 4)} (≥ 0.997)</span>`);
      const idx = sp.outputs.find((x) => x.key === sp.index);
      chips.push(`<span class="chip navy">${idx.label} ${fmtOut(idx, o[idx.key])}</span>`);
      pvHtml = plotSVG(pv.plot, { h: 330 }) + legend(pv.plot) + `<div class="row">${chips.join("")}</div>` +
        (pv.warnings.length ? `<div class="notice"><ul>${pv.warnings.map((w) => `<li>${w}</li>`).join("")}</ul></div>` : "") +
        (pv.notes.length ? `<p class="small muted">${pv.notes.join(" ")}</p>` : "") +
        `<p class="small muted">Preview uses this ${sp.grouped ? "specimen" : "replicate"}'s current dimensions${dimsReady(pf.id) ? "" : " (defaults until confirmed)"}.</p>`;
    }
    const preview = `<section class="card"><div class="row"><h3>${mark(pv && pv.outputs && !pv.warnings.length ? "done" : pv && (pv.error || (pv.warnings && pv.warnings.length)) ? "attn" : "todo")}Fit preview</h3><span class="spacer"></span>
      <div class="tabs">${pvl.map((f) => `<button data-act="pv" data-id="${f.id}" aria-pressed="${f.id === S.previewFile}">${esc(label(f))}</button>`).join("")}</div></div>${pvHtml}</section>`;
    const batch = detailsCard();
    const ready = specimens().every((f) => dimsReady(f.id));
    const pending = specimens().filter((f) => !dimsReady(f.id)).length;
    const checks = S.files.map((f) => S.checks[f.id]).filter(Boolean);
    const badChecks = checks.filter(checkBad).length;
    const runCard = `<section class="card navy"><ul class="small checklist">
        <li class="ok">✓ ${S.files.length} file${S.files.length === 1 ? "" : "s"} mapped${sp.grouped && S.typed.length ? `, ${S.typed.length} typed peak${S.typed.length === 1 ? "" : "s"}` : ""}</li>
        ${sp.grouped ? (() => { const c = subsetCount(), few = fewSubsets(); return `<li class="${few ? "warn" : "ok"}">${few ? "!" : "✓"} ${c.dry} dry, ${c.cond} conditioned</li>`; })() : ""}
        ${sp.grouped ? "" : (() => { const low = usedMixes().filter((m) => inMix(m).length < sp.min_reps); return low.length ? `<li class="warn">! ${low.map((m) => esc(mixName(m))).join(", ")}: fewer than ${sp.min_reps} replicates</li>` : ""; })()}
        <li class="${dev.length ? "warn" : "ok"}">${dev.length ? "! Settings differ from " + std : "✓ Settings follow " + std}</li>
        ${badChecks ? `<li class="warn">! ${badChecks} file${badChecks === 1 ? "" : "s"} with a rate or sampling warning</li>` : ""}
        ${pending ? `<li class="warn">! ${pending} specimen${pending === 1 ? "" : "s"} still show grey defaults. Type values or accept the defaults to run.</li>` : '<li class="ok">✓ Dimensions entered</li>'}</ul>
      <button class="btn primary run" data-act="run" ${ready && !S.busy ? "" : "disabled"}>${S.busy ? '<span class="busy"></span> Running' : `Run analysis · ${specimens().length} ${sp.grouped ? "specimen" : "replicate"}${specimens().length === 1 ? "" : "s"}${usedMixes().length > 1 ? ` in ${usedMixes().length} mixes` : ""}`}</button></section>`;
    return `<section class="stack"><h1>Process</h1><p class="lead">${sp.grouped ? "Pick the standard and conditioning, enter the specimen details, then run." : "Check the settings, look at the fit, enter specimen details, then run."} Defaults follow ${std}. Anything you change from the standard is flagged in the report.</p></section>
      <div class="grid-side narrow">${preview}${settings}</div>
      ${batch}${dimsCard()}${runCard}
      <div class="foot"><button class="btn" data-go="2">Back</button></div>`;
  }
  const bf = (k, l, ph) => `<label class="f">${l}<input type="text" data-batch="${k}" value="${esc(S.batch[k])}"${ph ? ` placeholder="${ph}"` : ""}></label>`;
  function rmBtn(f) { return `<button class="x" type="button" data-act="rmfile" data-id="${esc(f.id)}" title="Remove this file" aria-label="Remove ${esc(f.name)}">✕</button>`; }
  function label(f) {
    if (S.labels[f.id] != null) return S.labels[f.id];
    if (f.wheel) return f.wheel === "left" ? "Left" : "Right";
    return stem(f.name);
  }

  /* dimensions: per file, per key: {v: [readings] or number, ok: confirmed} */
  function dimRow(fid) {
    if (!S.dims[fid]) S.dims[fid] = {};
    const row = S.dims[fid];
    spec().dims.forEach((d) => {
      if (d.derived) return;
      if (!row[d.key]) row[d.key] = { vals: Array(d.readings || 1).fill(""), ok: false };
    });
    if (!row.av) row.av = { vals: [""], ok: true };
    if (!row.x) row.x = {};  // TSR: optional saturation, swell, damage; row.cracked
    return row;
  }
  function dimValue(fid, d) {
    const r = dimRow(fid)[d.key];
    if (!r) return null;
    const n = S.dimMode === "ind" ? (d.readings || 1) : 1;
    const xs = r.vals.slice(0, n).map((x) => parseFloat(x)).filter((x) => isFinite(x));
    if (xs.length) return xs.reduce((a, b) => a + b, 0) / xs.length;
    return r.ok && d.default != null ? d.default : null;
  }
  function dimsReady(fid) {
    const row = dimRow(fid);
    return spec().dims.every((d) => d.derived || d.optional || row[d.key].ok || dimValue(fid, d) != null && row[d.key].vals.some((x) => x !== "" && isFinite(parseFloat(x))));
  }
  function dimsFor(fid) {
    const out = {};
    spec().dims.forEach((d) => {
      if (d.derived) {
        const r = dimRow(fid)["lig_override"];
        if (r && isFinite(parseFloat(r))) out[d.key] = parseFloat(r);
        return;
      }
      const v = dimValue(fid, d);
      out[d.key] = v == null ? d.default : v;
    });
    const av = parseFloat(dimRow(fid).av.vals[0]);
    if (isFinite(av)) out.av = av;
    if (isTSR()) {
      const row = dimRow(fid);
      S.tsrExtras.forEach((x) => { if (x.key === "av") return; const v = parseFloat(String(row.x[x.key] || "").replace(",", ".")); if (isFinite(v)) out[x.key] = v; });
      out.cond = !!S.cond[fid]; out.cracked = !!row.cracked;
    }
    return out;
  }
  const inRange = (d, v) => v == null || (v >= d.lo && v <= d.hi) || (d.alt && v >= d.alt[0] && v <= d.alt[1]);
  // TSR entries shown for the picked standard. Swell after partial saturation is a D4867 item.
  const tsrExtras = () => S.tsrExtras.filter((x) => x.key !== "av" && (!x.std || x.std === S.settings.tsr_std));
  const subsetChip = (cond) => `<span class="chip ${cond ? "cond" : "dry"}">${cond ? "Conditioned" : "Dry"}</span>`;
  const EXT_SHORT = { sat_p: "Sat. after partial", sat_c: "Sat. after cond.", swell_p: "Swell after partial", swell_c: "Swell after cond.", damage: "Damage 0 to 5" };
  function dimsCard() {
    const sp = spec();
    const ext = sp.grouped ? tsrExtras() : [];
    const head = (sp.grouped ? "<th>Subset</th>" : "") + sp.dims.map((d) => `<th class="n">${esc(d.label)} (${d.unit})</th>`).join("") + "<th class='n'>Air voids (%)</th>"
      + ext.map((x) => `<th class="n" title="${esc(x.label)}">${esc(EXT_SHORT[x.key] || x.label)}${x.unit ? ` (${x.unit})` : ""}</th>`).join("") + (sp.grouped ? "<th>Cracked aggregate</th>" : "") + "<th>Check</th><th class='rm'><span class='sr'>Remove</span></th>";
    const list = specimens();
    const rows = list.map((f, i) => mixHead(f, i, list, 30) + (() => {
      const row = dimRow(f.id);
      const cells = sp.dims.map((d) => {
        if (d.derived) {
          const D = dimValue(f.id, sp.dims.find((x) => x.key === "D")), a = dimValue(f.id, sp.dims.find((x) => x.key === "a"));
          const Dd = D != null ? D : sp.dims.find((x) => x.key === "D").default, ad = a != null ? a : sp.dims.find((x) => x.key === "a").default;
          const auto = Dd != null && ad != null ? (Dd / 2 - ad).toFixed(2) : "";
          return `<td class="n"><input type="text" inputmode="decimal" class="num" data-lig="${f.id}" value="${esc(row.lig_override || "")}" placeholder="${auto}" title="Fills from r − a unless you measured it"></td>`;
        }
        const r = row[d.key];
        const n = S.dimMode === "ind" ? (d.readings || 1) : 1;
        const ins = Array.from({ length: n }, (_, i) => {
          const v = r.vals[i] || "";
          const pend = !v && !r.ok && !d.optional;
          const val = v || (r.ok && i === 0 && n === 1 && d.default != null ? "" : "");
          return `<input type="text" inputmode="decimal" class="num${pend ? " pending" : ""}" data-dim="${f.id}" data-k="${d.key}" data-i="${i}" value="${esc(val)}" placeholder="${d.default != null ? d.default : ""}" aria-label="${esc(d.label)} ${n > 1 ? "reading " + (i + 1) : ""} for ${esc(label(f))}">`;
        }).join("");
        return `<td class="n"><div class="readings" style="justify-content:flex-end">${ins}</div>${n > 1 ? `<span class="small muted">avg ${fmt(dimValue(f.id, d), 2)}</span>` : ""}</td>`;
      }).join("");
      const ready = dimsReady(f.id);
      const dv = dimsFor(f.id);
      const bad = sp.dims.filter((d) => d.lo != null && !inRange(d, dv[d.key]));
      const chk = isHW() ? `<span class="muted small">Optional</span>` : !ready ? `<button class="btn soft small" data-act="acceptrow" data-id="${f.id}">Accept defaults</button>` :
        bad.length ? `<span class="warn small">! ${bad.map((d) => d.key).join(", ")} outside ${esc(sp.standard_plain || sp.standard.replace(/<[^>]+>/g, ""))}</span>` : `<span class="ok small">✓ Within ${esc(sp.standard_plain || sp.standard.replace(/<[^>]+>/g, ""))}</span>`;
      const extCells = ext.map((x) => x.who === "cond" && !S.cond[f.id] ? `<td class="n muted">–</td>`
        : `<td class="n"><input type="text" inputmode="decimal" class="num" data-ext="${f.id}" data-k="${x.key}" value="${esc(row.x[x.key] || "")}" placeholder="optional" aria-label="${esc(x.label)} for ${esc(label(f))}"></td>`).join("");
      return `<tr><td><input type="text" data-label="${f.id}" value="${esc(label(f))}" style="width:150px" aria-label="Specimen name"><div class="small muted">${esc(f.typed ? "Typed peak" : f.name)}</div></td>${sp.grouped ? `<td>${subsetChip(S.cond[f.id])}</td>` : ""}${cells}
        <td class="n"><input type="text" inputmode="decimal" class="num" data-av="${f.id}" value="${esc(row.av.vals[0])}" placeholder="optional"></td>${extCells}
        ${sp.grouped ? `<td><label class="condchk"><input type="checkbox" data-act="cracked" data-id="${f.id}" ${row.cracked ? "checked" : ""}><span>Seen</span></label></td>` : ""}
        <td>${chk}</td><td class="rm">${isHW() ? `<button class="x" type="button" data-act="rmwheel" data-id="${esc(f.id)}" title="Remove this wheel's files" aria-label="Remove ${esc(label(f))}">✕</button>` : f.typed ? `<button class="x" type="button" data-act="rmtyped" data-id="${esc(f.id)}" title="Remove this row" aria-label="Remove ${esc(label(f))}">✕</button>` : rmBtn(f)}</td></tr>`;
    })()).join("");
    return `<section class="card" id="dimcard"><div class="row"><h3>${mark(specimens().every((f) => dimsReady(f.id)) ? "done" : "attn")}${sp.grouped ? "Specimens" : "Specimen dimensions"}</h3><span class="spacer"></span>
        ${isHW() ? "" : `<div class="seg" role="group"><button data-act="dimmode" data-v="avg" aria-pressed="${S.dimMode === "avg"}">Averaged values</button><button data-act="dimmode" data-v="ind" aria-pressed="${S.dimMode === "ind"}">Individual readings</button></div>`}
        <button class="btn small" data-act="paste">Paste from Excel</button>${specimens().every((f) => dimsReady(f.id)) ? "" : '<button class="btn soft small" data-act="acceptall">Accept all defaults</button>'}</div>
      <div class="tblwrap"><table class="tbl${sp.grouped ? " wide" : ""}"><thead><tr><th>Specimen</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
      ${sp.grouped ? `<p class="small muted">Air voids, saturation, swell and damage are optional. They go into the report. Air voids outside 7.0 ± 0.5% and saturation after partial saturation outside 70 to 80% are flagged, not removed. Visual damage uses the 0 to 5 scale.</p>` : ""}
      <p class="small muted">${isHW() ? "" : "Grey values are nominals. Type a value or accept the default for each specimen. "}${esc(sp.dims_note)}${sp.dims.some((d) => d.derived) ? " Ligament fills from r − a unless you measured it." : ""}${S.dimMode === "ind" ? " Individual readings are averaged." : ""}</p>
    </section>`;
  }

  /* ------------------------------------------------------------ step 4: results */
  function included(b = S) {
    const reps = b.run.replicates;
    const sp = S.specs[b.run.test];
    const inc = reps.map((r) => !r.error && b.manual[r.id] !== false);
    const why = reps.map((r) => (r.error ? "could not be processed" : b.manual[r.id] === false ? (b.reasons[r.id] || "excluded by hand") : ""));
    // TSR drops one outlier in each subset, only where the subset has at least 3 included specimens.
    const groups = sp.grouped ? [false, true] : [null];
    if (b.outlier) groups.forEach((g) => {
      const idx = reps.map((r, i) => (inc[i] && r.outputs && fin(r.outputs[sp.index]) && (g == null || !!r.cond === g) ? i : -1)).filter((i) => i >= 0);
      if (idx.length >= (g == null ? 2 : 3)) {
        const vals = idx.map((i) => reps[i].outputs[sp.index]);
        const m = vals.reduce((a, b) => a + b, 0) / vals.length;
        let far = idx[0], best = -1;
        idx.forEach((i) => { const d = Math.abs(reps[i].outputs[sp.index] - m); if (d > best) { best = d; far = i; } });
        inc[far] = false; why[far] = "outlier rule";
      }
    });
    return { inc, why };
  }
  const COV_FLAG = 25;  // tool choice, not a limit from the standards
  function idxCov() {
    if (!S.run) return null;
    const sp = S.specs[S.run.test], { inc } = included();
    if (sp.grouped) { const t = tsrSum(S); const c = [t.dry.cov, t.cond.cov].filter((v) => v != null); return c.length ? Math.max(...c) : null; }
    const s = stats(S.run.replicates.map((r, i) => (inc[i] && r.outputs ? r.outputs[sp.index] : null)));
    return s.cov;
  }
  function stats(vals) {
    const a = vals.filter(fin);
    const n = a.length;
    if (!n) return { n: 0 };
    const mean = a.reduce((x, y) => x + y, 0) / n;
    const sd = n > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - mean) ** 2, 0) / (n - 1)) : null;
    return { n, mean, sd, cov: sd != null && mean ? (100 * sd) / Math.abs(mean) : null };
  }
  // TSR: S1 (dry) and S2 (conditioned) from the included specimens. Mirrors methods.tsr_summary in the engine.
  function tsrSum(b) {
    const reps = b.run.replicates, { inc } = included(b), out = {};
    [["dry", false], ["cond", true]].forEach(([g, c]) => {
      const sel = reps.filter((r, i) => inc[i] && r.outputs && !!r.cond === c);
      const st = stats(sel.map((r) => r.outputs.ITS));
      const avg = (k) => { const a = sel.map((r) => r.dims && r.dims[k]).filter(fin); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; };
      out[g] = { ...st, av: avg("av"), sat_p: avg("sat_p"), sat_c: avg("sat_c"), swell_p: avg("swell_p"), swell_c: avg("swell_c"), damage: avg("damage"), cracked: sel.filter((r) => r.dims && r.dims.cracked).length };
    });
    const std = b.run.settings.tsr_std || "t283";
    const ratio = out.dry.n && out.cond.n && out.dry.mean > 0 ? out.cond.mean / out.dry.mean : null;
    out.ratio = ratio; out.std = std;
    out.value = ratio == null ? null : std === "t283" ? Math.round(ratio * 100 + 1e-9) / 100 : 100 * ratio;
    out.text = ratio == null ? "–" : std === "t283" ? out.value.toFixed(2) : out.value.toFixed(1) + "%";
    return out;
  }
  function enoughReps(b = S) {
    const sp = S.specs[b.run.test];
    if (sp.grouped) { const t = tsrSum(b); return t.dry.n >= sp.min_reps && t.cond.n >= sp.min_reps; }
    return included(b).inc.filter(Boolean).length >= sp.min_reps;
  }
  function fmtOut(o, v) { return o.sci && fin(v) ? Number(v.toPrecision(3)).toExponential(2).replace("e+", "e") : fmt(v, o.dp); }
  function viewResults() {
    if (S.run.test === "hwtt") return viewResultsHW();
    const run = S.run, sp = S.specs[run.test];
    const reps = run.replicates;
    const { inc, why } = included();
    const nInc = inc.filter(Boolean).length;
    const st = run.settings;
    const std = stdName(sp, st);
    const G = !!sp.grouped, T = G ? tsrSum(S) : null;
    const chips = [`<span class="chip navy">${st.mode === "fitted" ? "Fitted" : "Raw"}${["ifit", "idealct", "donut"].includes(run.test) && st.mode === "fitted" ? ` (${esc(std)})` : ""}</span>`];
    if (["ifit", "scb"].includes(run.test)) chips.push(`<span class="chip">${st.seating ? "Seating energy added" : "No seating energy"}</span>`);
    chips.push(`<span class="chip">Load tare ${st.tare ? "on" : "off"}</span>`, `<span class="chip">Trim ${st.start_load} / ${st.end_load} kN</span>`, `<span class="chip">Zero at start load</span>`);
    if (run.test === "idealct") chips.push(`<span class="chip">μ ${st.poisson === "fixed" ? "fixed 0.35" : "from S<sub>c</sub>, " + (st.mix === "design" ? "N<sub>design</sub>" : "7% AV")}</span>`);
    const allChecks = reps.every((r) => r.checks && !checkBad(r.checks));
    const unchecked = reps.some((r) => r.checks && (r.checks.rate.ok == null || (sp.min_hz && r.checks.hz.ok == null)));
    const fx = (v, dp = 1) => (fin(v) ? v.toFixed(dp) : null);
    const extra = (g) => [fx(g.av) && `air voids ${fx(g.av)}%`, fx(g.sat_p) && `saturation ${fx(g.sat_p)}%`].filter(Boolean).join(" · ");
    const tiles = G ? `<div class="tile lead1"><span class="label">Tensile strength ratio</span>
        <span class="v">${T.text}</span>
        <span class="s">${T.std === "t283" ? "S<sub>2</sub>/S<sub>1</sub>, two decimals (T 283)" : "100 S<sub>2</sub>/S<sub>1</sub> (D4867)"}</span></div>
      ${[["dry", "Dry strength S<sub>1</sub>"], ["cond", "Conditioned strength S<sub>2</sub>"]].map(([g, l]) => `<div class="tile ${g}"><span class="label">${l}</span>
        <span class="v">${fmt(T[g].mean, 0)}<span class="u">kPa</span></span>
        <span class="s">COV ${T[g].cov == null ? "–" : T[g].cov.toFixed(1) + "%"} · n = ${T[g].n}${extra(T[g]) ? " · " + extra(T[g]) : ""}</span></div>`).join("")}`
      : sp.outputs.filter((o) => o.main).map((o, k) => {
      const s = stats(reps.map((r, i) => (inc[i] && r.outputs ? r.outputs[o.key] : null)));
      const sAll = stats(reps.map((r) => (r.outputs ? r.outputs[o.key] : null)));
      return `<div class="tile${k === 0 ? " lead1" : ""}"><span class="label">${o.label}</span>
        <span class="v">${fmtOut(o, s.mean)}<span class="u">${o.unit}</span></span>
        <span class="s">SD ${s.sd == null ? "–" : fmtOut(o, s.sd)} · COV ${s.cov == null ? "–" : s.cov.toFixed(1) + "%"} · n = ${s.n}${nInc < reps.length ? ` of ${reps.length}` : ""}</span>
        ${nInc < reps.length && sAll.n ? `<span class="s">All ${sAll.n}: ${fmtOut(o, sAll.mean)}, COV ${sAll.cov == null ? "–" : sAll.cov.toFixed(1) + "%"}</span>` : ""}</div>`;
    }).join("");
    const moreItem = (o) => {
      const s = stats(reps.map((r, i) => (inc[i] && r.outputs ? r.outputs[o.key] : null)));
      return `<div><dt>${o.label}</dt><dd>${fmtOut(o, s.mean)} ${o.unit}${s.cov != null ? ` <span class="muted small">· COV ${s.cov.toFixed(1)}%</span>` : ""}</dd></div>`;
    };
    const more = G ? "" : sp.outputs.filter((o) => !o.main && !o.other).map(moreItem).join("");
    const others = sp.outputs.filter((o) => o.other).map(moreItem).join("");
    const keys = sp.table;
    const olab = Object.fromEntries(sp.outputs.map((o) => [o.key, o]));
    const dimKeys = sp.dims.filter((d) => ["t", "B", "lig", "D"].includes(d.key)).slice(0, 2);
    // TSR: optional entries that were filled for at least one specimen
    const gx = G ? [["av", "AV %"], ["sat_p", "Sat. %"], ["damage", "Damage"]].filter(([k]) => reps.some((r) => r.dims && fin(r.dims[k]))) : [];
    const order = G ? reps.map((r, i) => i).sort((a, b) => (!!reps[a].cond - !!reps[b].cond) || a - b) : reps.map((r, i) => i);
    const rows = order.map((i) => {
      const r = reps[i];
      if (r.error) return `<tr class="off"><td><input type="checkbox" disabled></td><td>${esc(r.label)}</td>${G ? `<td>${subsetChip(r.cond)}</td>` : ""}<td colspan="${dimKeys.length + keys.length + gx.length + 2}" class="bad">${esc(r.error)}</td></tr>`;
      const c = r.checks;
      const ck = [["Rate", c.rate.ok], ["Hz", c.hz.ok], ["Dims", c.dims.ok], ["Fit", c.fit.ok], ["End", c.end && c.end.ok]].filter(([, v]) => v !== null && v !== undefined)
        .map(([n, v]) => `<span class="${v ? "ok" : "bad"}">${v ? "✓" : "✗"} ${n}</span>`).join(" ") + (r.typed ? ' <span class="muted">Typed peak, not checked</span>' : "");
      return `<tr class="${inc[i] ? "" : "off"}"><td><input type="checkbox" data-act="inc" data-id="${r.id}" ${S.manual[r.id] === false ? "" : "checked"} aria-label="Include ${esc(r.label)}"></td>
        <td style="white-space:nowrap"><strong>${esc(r.label)}</strong>${r.typed ? ' <span class="small muted">typed</span>' : ""}</td>${G ? `<td>${subsetChip(r.cond)}</td>` : ""}${dimKeys.map((d) => `<td class="n">${fmt(r.dims[d.key], 1)}</td>`).join("")}
        ${keys.map((k) => `<td class="n">${fmtOut(olab[k], r.outputs[k])}</td>`).join("")}${gx.map(([k]) => `<td class="n">${fin(r.dims[k]) ? +r.dims[k].toFixed(1) : ""}</td>`).join("")}
        <td class="small">${ck}${r.warnings.length ? ` <span class="warn" title="${esc(r.warnings.map((w) => w.replace(/<[^>]+>/g, "")).join("\n"))}">! ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}</span>` : ""}</td>
        <td class="small">${inc[i] ? "Included" : `<span class="warn">Excluded · ${esc(why[i])}</span>`}</td></tr>`;
    }).join("");
    const warnList = reps.filter((r) => r.warnings && r.warnings.length).map((r) => `<li><strong>${esc(r.label)}:</strong> ${r.warnings.join(" ")}</li>`).join("");
    const cur = S.curveSel;
    const curveIds = ["all", ...reps.filter((r) => !r.error && r.plot.series.length).map((r) => r.id)];
    let curve;
    if (cur === "all") {
      const series = reps.filter((r) => !r.error && r.plot.series.length).map((r, k) => {
        const i = reps.indexOf(r);
        const s = r.plot.series.find((q) => q.cls === "fit" && q.pts.length && q.pts[0][0] < 0.05 * q.pts[q.pts.length - 1][0]) || r.plot.series[0];
        return { cls: inc[i] ? (G ? (r.cond ? "c1" : "c0") : "c" + (k % 6)) : "excl", pts: s.pts, name: r.label + (G ? (r.cond ? " (conditioned)" : " (dry)") : "") + (inc[i] ? "" : " (excluded)") };
      });
      const first = reps.find((r) => !r.error);
      curve = plotSVG({ series, x: first ? first.plot.x : "", y: "Load (kN)" }, { h: 340, lines: true }) + legend({ series })
        + (G && reps.some((r) => r.typed) ? '<p class="small muted">Typed peaks have no curve.</p>' : "");
    } else {
      const r = reps.find((x) => x.id === cur);
      curve = plotSVG(r.plot, { h: 340 }) + legend(r.plot);
    }
    const idx = olab[sp.index];
    const bars = G ? compareSVG([["dry", "Dry", "#13294B"], ["cond", "Conditioned", "#FF5F05"]].map(([g, l, c]) => ({
        label: l, color: c, st: T[g], pts: reps.map((r, i) => ({ v: r.outputs && !!r.cond === (g === "cond") ? r.outputs[sp.index] : null, inc: inc[i] })).filter((p) => fin(p.v)) })), idx)
      : barSVG(reps.map((r, i) => ({ label: r.label, v: r.outputs ? r.outputs[sp.index] : null, inc: inc[i] })), idx);
    const base = [S.batch.project || "Project", sp.name, mixName(curMix())].map((s) => String(s).trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join("").replace(/[^A-Za-z0-9._-]+/g, "-")).join("_");
    return `<section class="stack"><h1>Results</h1>${mixTabs()}
      <p class="lead">${S.batches.length ? `Batch ${S.no} · ` : ""}${esc(sp.name)} · ${esc(std)} · ${esc(S.temp)} °${S.tempUnit}${G ? " · " + esc(st.cond_label || "") : ""}${S.batch.project ? " · " + esc(S.batch.project) : ""} · ${esc(mixName(curMix()))}</p>
      <div class="row">${chips.join("")}</div>
      <p class="small ${allChecks ? "ok" : "warn"}">${G ? `${reps.length} specimens (${reps.filter((r) => !r.cond).length} dry, ${reps.filter((r) => r.cond).length} conditioned)` : `${reps.length} replicate${reps.length === 1 ? "" : "s"}`} · ${!allChecks ? "some checks warn" : unchecked ? "no check fails, some were not run" : "all checks pass"} · ${reps.length - nInc} excluded</p></section>
      <section class="tiles">${tiles}</section>
      ${(() => { const cv = idxCov(); return cv != null && cv > COV_FLAG && nInc >= 3 ? `<div class="notice">The ${esc(S.short[sp.index] || sp.index)} COV of the included set is ${cv.toFixed(1)}%. Check the curves and the "Remove one outlier" option. The tool flags a COV above ${COV_FLAG}%.</div>` : ""; })()}
      ${G ? (T.dry.n < sp.min_reps || T.cond.n < sp.min_reps ? `<div class="notice">${T.dry.n} dry and ${T.cond.n} conditioned specimens are included. ${esc(std)} asks for at least ${sp.min_reps} in each subset.</div>` : "")
        : nInc < sp.min_reps ? `<div class="notice">Only ${nInc} replicate${nInc === 1 ? " is" : "s are"} included. ${std} asks for at least ${sp.min_reps} specimens per result.</div>` : ""}
      ${G && (st.deviations || []).length ? `<div class="notice">Changed from ${esc(std)}: ${(st.deviations || []).map(esc).join(" ")} This is flagged in the report.</div>` : ""}
      ${G ? "" : `<section class="card"><details class="more"><summary>More outputs (included replicates)</summary><dl class="kv">${more}</dl></details>
        ${others ? `<details class="more"><summary>Other indices (not in ${esc(std)})</summary><dl class="kv">${others}</dl>
          <p class="small muted">Proposed in the literature. Papers are on the <a href="references.html#${S.run.test}">References page</a>. The main results above follow the standard.</p></details>` : ""}</section>`}
      <section class="card"><div class="row"><h3>${mark(stepState(4))}Replicates</h3><span class="spacer"></span>
        <label class="toggle"><input type="checkbox" data-act="outlier" ${S.outlier ? "checked" : ""}><span>${G ? "Remove one outlier per subset<small>Drops the strength farthest from its subset mean, where the subset has 3 or more</small>" : `Remove one outlier<small>Drops the ${esc(idx.label.replace(/<[^>]+>/g, ""))} farthest from the mean of the included replicates</small>`}</span></label></div>
        <div class="tblwrap"><table class="tbl"><thead><tr><th>Include</th><th>Specimen</th>${G ? "<th>Subset</th>" : ""}${dimKeys.map((d) => `<th class="n">${esc(d.label.split(" ")[0])} (mm)</th>`).join("")}${keys.map((k) => `<th class="n" title="${esc(olab[k].label.replace(/<[^>]+>/g, ""))}">${esc(S.short[k] || k)}</th>`).join("")}${gx.map(([, l]) => `<th class="n">${l}</th>`).join("")}<th>Checks</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="small muted">Untick any row to exclude it by hand. ${G ? "S<sub>1</sub>, S<sub>2</sub> and TSR" : "Stats"} update right away, and the reason goes into the report. Warnings never remove a ${G ? "specimen" : "replicate"} on their own.</p>
        ${warnList ? `<div class="notice"><strong>Warnings</strong><ul>${warnList}</ul></div>` : ""}
      </section>
      <div class="grid-side narrow">
        <section class="card"><div class="row"><h3>Curves</h3><span class="spacer"></span>
          <div class="tabs">${curveIds.map((id) => `<button data-act="curve" data-id="${id}" aria-pressed="${cur === id}">${id === "all" ? "All" : esc(reps.find((r) => r.id === id).label)}</button>`).join("")}</div></div>${curve}</section>
        ${G ? `<section class="card"><h3>Dry vs. conditioned</h3>${bars}<p class="small muted">Bars: mean S<sub>t</sub> of the included specimens. Whiskers: ± 1 SD. Dots: specimens. Hollow dots were excluded.</p></section>`
          : `<section class="card"><h3>${idx.label} by replicate</h3>${bars}<p class="small muted">Line: mean of the included set. Grey: excluded.</p></section>`}
      </div>
      <section class="card"><h3>Export</h3>
        ${mixViews().length > 1 ? `<p class="small"><strong>All ${mixViews().length} mixes:</strong> one Excel file with a row per mix and a row per specimen, and a folder per mix. Each folder holds that mix's own report, as listed here for ${esc(mixName(curMix()))}.</p>` : ""}
        <ul class="small" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px">
          <li><strong>${S.exp.format === "csv" ? "CSV" : "XLSX"} × ${reps.length}</strong> <span class="mono">${esc(base)}_${esc(String(reps[0].label).replace(/\s*·\s*/g, "-").replace(/\s+/g, ""))}.${S.exp.format}</span>, one per replicate. ${S.exp.format === "csv" ? "Processed data only." : "Summary sheet (inputs, settings, outputs, checks) with a chart · Data sheet (time, zeroed and trimmed, fitted) · Fit sheet."}</li>
          <li><strong>XLSX</strong> <span class="mono">${esc(base)}_summary.xlsx</span>. All replicates in one table, stats for the included set and for all.</li>
          <li><strong>PDF</strong> <span class="mono">${esc(base)}_summary.pdf</span>. Page 1 summary and protocol, one page per replicate, then methods and references.</li>
          <li><strong>JSON</strong> <span class="mono">${mixViews().length > 1 ? "" : esc(base)}_results.json</span>. ${mixViews().length > 1 ? "One for all mixes. " : ""}Keep this one. It holds the results, dimensions, settings and original files. Add it in Compare to bring these mixes back.</li></ul>
        <div class="row"><div class="seg" role="group"><button data-act="efmt" data-v="xlsx" aria-pressed="${S.exp.format === "xlsx"}">Excel with charts</button><button data-act="efmt" data-v="csv" aria-pressed="${S.exp.format === "csv"}">CSV, data only</button></div>
          <label class="toggle"><input type="checkbox" data-act="eexcl" ${S.exp.include_excluded ? "checked" : ""}><span>Include excluded replicates</span></label><span class="spacer"></span>
          ${exportButtons(base)}</div>
        <p class="small muted">The first export loads the Excel and PDF libraries. It can take a few seconds.</p>
      </section>
      <div class="foot"><button class="btn" data-go="3">Back to processing</button><span class="spacer"></span>
        <button class="btn" data-act="newbatch">Process another batch</button><button class="btn navy" data-go="5">Compare mixes</button></div>`;
  }

  /* ------------------------------------------------------------ batches and comparison */
  // Everything that belongs to one batch. Test choice, settings and project carry over to the next batch.
  const BATCH_KEYS = ["no", "domain", "test", "temp", "tempUnit", "settings", "dimMode", "files", "active", "confirmed", "checks", "previewFile",
    "dims", "labels", "batch", "run", "uid", "manual", "reasons", "outlier", "curveSel", "exp", "seen", "exported", "example", "cond", "typed", "wheels", "hw", "showTemp", "profSel", "mixes", "mixOf", "mixRuns", "mixSel", "oneMix", "keepOut"];
  function snapBatch() { const o = {}; BATCH_KEYS.forEach((k) => (o[k] = S[k])); return o; }
  function loadBatch(o) { BATCH_KEYS.forEach((k) => (S[k] = o[k])); S.preview = null; S.fileErrors = []; }
  const batchName = (b) => { if (b.mix) return mixName(b.mix, b); const m = usedMixes(b); return !m.length ? `Batch ${b.no}` : mixName(m[0], b) + (m.length > 1 ? ` and ${m.length - 1} more` : ""); };
  const exportButtons = (base) => { const n = mixViews().length; return `${n > 1 ? `<button class="btn" data-act="export1" ${S.busy ? "disabled" : ""}>Only ${esc(mixName(curMix()))}</button>` : ""}<button class="btn primary" data-act="export" ${S.busy ? "disabled" : ""}>${S.busy ? "Building files…" : n > 1 ? `Download all ${n} mixes (.zip)` : `Download ${esc(base)}.zip`}</button>`; };
  const NO_MIXES = () => ({ mixes: [], mixOf: {}, mixRuns: {}, mixSel: null, oneMix: false, picked: [], keepOut: {} });
  function newBatch() {
    if (!S.run) return;
    const prev = snapBatch();
    S.batches.push(prev);
    S.no = S.nextNo++;
    S.files = []; S.active = null; S.confirmed = {}; S.checks = {}; S.previewFile = null; S.dims = {}; S.labels = {}; S.cond = {}; S.typed = []; S.wheels = []; S.hw = {}; S.profSel = null;
    S.run = null; S.manual = {}; S.reasons = {}; S.outlier = false; S.curveSel = "all"; S.preview = null; S.fileErrors = []; S.exported = false; S.example = null; Object.assign(S, NO_MIXES());
    S.settings = { ...S.settings }; S.exp = { ...S.exp };
    S.batch = { ...S.batch };
    S.step = 2; S.seen = 2; render(); window.scrollTo(0, 0);
    toast(`${batchName(prev)} ${usedMixes(prev).length > 1 ? "are" : "is"} kept for comparison. Add the files for the next batch.`, false, { label: "Undo", fn: backToLast });
  }
  function backToLast() {
    if (!S.batches.length || S.files.length || S.typed.length) return;
    const last = S.batches.reduce((a, b) => (b.no > a.no ? b : a));
    S.batches = S.batches.filter((b) => b !== last);
    S.nextNo = Math.max(S.nextNo - 1, last.no + 1);
    loadBatch(last); S.step = 4; render(); window.scrollTo(0, 0);
  }
  function openBatch(i, mixId) {
    const target = S.batches[i];
    if (!target) return;
    stash(); S.batches[i] = snapBatch();
    loadBatch(target); if (mixId) showMix(mixId); S.step = 4; render(); window.scrollTo(0, 0);
  }
  function removeBatch(i, mixId) {
    const b = S.batches[i]; if (!b) return;
    const views = mixViews(b), gone = views.find((v) => v.mix.id === mixId);
    const before = S.batches.slice(), rest = views.filter((v) => v !== gone);
    if (!gone || !rest.length) S.batches.splice(i, 1);
    else {
      // take one mix out of the batch and keep the others
      const c = { ...b, mixes: b.mixes.filter((m) => m.id !== mixId), mixOf: Object.fromEntries(Object.entries(b.mixOf).filter(([, m]) => m !== mixId)), mixRuns: {} };
      rest.forEach((v) => { const o = {}; RUN_KEYS.forEach((k) => (o[k] = v[k])); c.mixRuns[v.mix.id] = o; });
      c.mixSel = rest[0].mix.id; Object.assign(c, c.mixRuns[c.mixSel]);
      const ids = Object.keys(b.mixOf).filter((k) => b.mixOf[k] === mixId), logs = b.wheels.filter((w) => ids.includes(w.curve)).map((w) => w.log);
      c.files = b.files.filter((f) => !ids.includes(f.id) && !logs.includes(f.id)); c.typed = b.typed.filter((f) => !ids.includes(f.id)); c.wheels = b.wheels.filter((w) => !ids.includes(w.curve));
      S.batches[i] = c;
    }
    render();
    const kept = new Set(S.batches[i] && rest.length && gone ? S.batches[i].files.map((f) => f.id) : []);
    const t = setTimeout(() => API("forget", { ids: b.files.map((f) => f.id).filter((id) => !kept.has(id)), runs: gone && rest.length ? [gone.run.run] : runIds(b) }).catch(() => {}), 9500);
    toast(`Removed ${gone ? batchName(gone) : batchName(b)} from this session`, false, { label: "Undo", fn: () => { clearTimeout(t); S.batches = before; render(); } });
  }
  function batchStats(b, key) {
    const { inc } = included(b);
    return stats(b.run.replicates.map((r, i) => (inc[i] && r.outputs ? r.outputs[key] : null)));
  }
  // All mixes that can be compared: this session's, then those from results files.
  function cmpAll() {
    const live = [...S.batches.flatMap((b, i) => mixViews(b).map((v) => ({ ...v, idx: i }))), ...mixViews().map((v) => ({ ...v, idx: -1 }))].sort((a, b) => a.no - b.no);
    return live.concat(S.added);
  }
  // One test at a time.
  const cmpTests = () => [...new Set(cmpAll().map((v) => v.run.test))];
  const cmpTest = () => { const t = cmpTests(); return t.includes(S.cmpTest) ? S.cmpTest : S.run && t.includes(S.run.test) ? S.run.test : t[0]; };
  const cmpViews = () => { const t = cmpTest(); return cmpAll().filter((v) => v.run.test === t); };
  const cmpRef = (vs) => vs.find((v) => v.uid === S.cmpRef) || vs[0];
  // TSR mixes compare S1, S2 and TSR. TSR is a ratio (T 283) or a percent (D4867).
  function cmpOutputs(sp, vs) {
    if (!sp.grouped) return sp.outputs.filter((o) => o.main);
    const pct = vs.some((v) => v.run.settings.tsr_std && v.run.settings.tsr_std !== "t283");
    return [{ key: "TSR", label: "TSR", unit: "", dp: pct ? 1 : 2 }, { key: "S1", label: "S1, dry", unit: "kPa", dp: 0 }, { key: "S2", label: "S2, conditioned", unit: "kPa", dp: 0 }];
  }
  function cmpStat(v, key) {
    const sp = S.specs[v.run.test];
    if (!sp.grouped) return batchStats(v, key);
    const t = tsrSum(v);
    return key === "TSR" ? { mean: t.value, sd: null, cov: null, text: t.text } : t[key === "S1" ? "dry" : "cond"];
  }
  function cmpPoints(v, key) {
    const sp = S.specs[v.run.test], { inc } = included(v);
    if (sp.grouped && key === "TSR") return [];
    return v.run.replicates.map((q, i) => ({ v: q.outputs && (!sp.grouped || !!q.cond === (key === "S2")) ? q.outputs[sp.grouped ? "ITS" : key] : null, inc: inc[i] })).filter((q) => fin(q.v));
  }
  const cmpMode = (v) => (S.specs[v.run.test].kind === "wheel" || !["ifit", "idealct", "donut", "dct"].includes(v.run.test) ? "" : v.run.settings.mode === "raw" ? "Raw" : "Fitted");
  const plain = (h) => String(h).replace(/<[^>]+>/g, "");
  function dropResults() {
    return `<div class="drop cmpdrop" id="cmpdrop"><h3>Add earlier results</h3>
        <p class="small muted">Drop the zip from an earlier download, or the <span class="mono">_results.json</span> file inside it.</p>
        <label class="btn navy">Browse files<input type="file" id="cmpinput" accept=".json,.zip" multiple hidden></label></div>
      ${S.cmpErrors && S.cmpErrors.length ? `<div class="notice err"><ul>${S.cmpErrors.map((e) => `<li><strong>${esc(e.name)}:</strong> ${esc(e.error)}</li>`).join("")}</ul></div>` : ""}`;
  }
  function viewCompare() {
    const vs = cmpViews(), tests = cmpTests();
    const head = `<section class="stack"><h1>Compare</h1><p class="lead">See mixes side by side, from this session and from earlier downloads.</p></section>`;
    const foot = `<div class="foot">${S.run ? '<button class="btn" data-go="4">Back to results</button>' : ""}<span class="spacer"></span>${S.run ? '<button class="btn" data-act="newbatch">Process another batch</button>' : S.batches.length || S.files.length ? "" : '<button class="btn" data-go="1">Process test files</button>'}</div>`;
    const drop = `<section class="card">${dropResults()}</section>`;
    if (!vs.length) return `${head}${drop}<p class="small muted">Mixes you process in this session are listed here too.</p>${foot}`;
    const test = cmpTest(), sp = S.specs[test], outs = cmpOutputs(sp, vs), ref = cmpRef(vs);
    const o = outs.find((x) => x.key === S.cmpKey) || outs.find((x) => x.key === sp.index) || outs[0];
    const twoStd = sp.grouped && new Set(vs.map((v) => v.run.settings.tsr_std || "t283")).size > 1;
    const r0 = cmpStat(ref, o.key).mean;
    const names = vs.map((v) => mixName(v.mix, v).toLowerCase()), twice = names.some((n, i) => names.indexOf(n) !== i);
    const rows = vs.map((v, k) => {
      const nI = included(v).inc.filter(Boolean).length, nAll = v.run.replicates.length, m = cmpStat(v, o.key).mean;
      const cells = outs.map((x) => { const st = cmpStat(v, x.key); return `<td class="n${x === o ? " sel" : ""}">${st.text || fmtOut(x, st.mean)}<span class="cov">${st.cov == null ? "" : "COV " + st.cov.toFixed(1) + "%"}</span></td>`; }).join("");
      const d = v === ref ? '<span class="muted">Reference</span>' : twoStd && o.key === "TSR" || !fin(m) || !fin(r0) || !r0 ? "–" : `${m >= r0 ? "+" : "−"}${Math.abs(100 * (m / r0 - 1)).toFixed(1)}%`;
      const from = v.ext ? `From ${esc(v.src)}` : `This session${S.batches.length ? `, batch ${v.no}` : ""}`;
      const act = v.ext ? `<button class="x" type="button" data-act="rmadded" data-uid="${esc(v.uid)}" title="Remove this mix from the comparison" aria-label="Remove ${esc(mixName(v.mix, v))}">✕</button>`
        : v.idx < 0 ? `<button class="linkbtn" data-act="showmix" data-id="${v.mix.id}">Open</button>`
        : `<button class="linkbtn" data-act="openbatch" data-i="${v.idx}" data-mix="${v.mix.id}">Open</button> <button class="x" type="button" data-act="rmbatch" data-i="${v.idx}" data-mix="${v.mix.id}" title="Remove this mix from the session" aria-label="Remove ${esc(mixName(v.mix, v))}">✕</button>`;
      return `<tr class="${v === ref ? "cur" : ""}"><td class="cmpname"><div class="mixname"><input type="color" class="swatch" data-cmpcolor="${esc(v.uid)}" value="${colorOf(v.mix, k)}" list="mixcolors" title="Pick a color" aria-label="Color of ${esc(mixName(v.mix, v))}"><input type="text" data-cmpname="${esc(v.uid)}" value="${esc(v.mix.name)}" placeholder="${esc(mixName(v.mix, v))}" maxlength="60" aria-label="Mix name"></div>
        <div class="small muted">${[from, cmpMode(v), v.temp !== "" && v.temp != null ? `${esc(v.temp)} °${esc(v.tempUnit)}` : "", v.batch.project ? esc(v.batch.project) : ""].filter(Boolean).join(" · ")}</div></td>
        <td class="n">${nI}${nI < nAll ? ` of ${nAll}` : ""}</td>${cells}<td class="n">${d}</td><td class="act">${act}</td></tr>`;
    }).join("");
    const diff = [];
    if (new Set(vs.map((v) => `${parseFloat(v.temp)}${v.tempUnit}`)).size > 1) diff.push("test temperature");
    if (new Set(vs.map(cmpMode)).size > 1) diff.push("data mode (raw or fitted)");
    if (twoStd) diff.push("standard (TSR is a ratio in T 283 and a percent in D4867)");
    if (sp.grouped && new Set(vs.map((v) => v.run.settings.cond_label)).size > 1) diff.push("conditioning");
    const chart = rowsSVG(vs.map((v, k) => { const st = cmpStat(v, o.key); return { label: mixName(v.mix, v), fill: colorOf(v.mix, k), dark: true, cur: v === ref, m: st.mean, sd: st.sd, pts: cmpPoints(v, o.key) }; }), o, `${plain(o.label)} by mix`);
    return `${head}
      ${tests.length > 1 ? `<div class="mixtabs" role="tablist" aria-label="Test">${tests.map((t) => `<button role="tab" data-act="cmptest" data-t="${t}" aria-selected="${t === test}">${esc(S.specs[t].name)}</button>`).join("")}</div>` : ""}
      <section class="card compare"><div class="row"><h3>${esc(sp.name)}: ${vs.length} mix${vs.length === 1 ? "" : "es"}</h3><span class="spacer"></span>
          <label class="pickl">Reference<select data-act="cmpref">${vs.map((v) => `<option value="${esc(v.uid)}" ${v === ref ? "selected" : ""}>${esc(mixName(v.mix, v))}${twice && v.ext ? ` (${esc(v.src)})` : ""}</option>`).join("")}</select></label>
          <button class="btn primary" data-act="cmpexport" ${S.busy || vs.length < 2 ? "disabled" : ""}>${S.busy ? "Building file…" : "Download comparison (.xlsx)"}</button></div>
        ${diff.length ? `<div class="notice">These mixes differ in ${diff.join(" and ")}. Keep that in mind when you compare them.</div>` : ""}
        ${twice ? '<div class="notice">Some mixes have the same name. Rename them here so you can tell them apart.</div>' : ""}
        <div class="tblwrap"><table class="tbl cmp"><thead><tr><th>Mix</th><th class="n">n</th>${outs.map((x) => `<th class="n">${esc(S.short[x.key] || x.key)}</th>`).join("")}<th class="n">${esc((S.short[o.key] || o.key).split(" ")[0])} vs. reference</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="small muted">Means of the included specimens. Click a color dot to change it. Names can be changed here too.</p><datalist id="mixcolors">${MIX_COLORS.map((c) => `<option value="${c}"></option>`).join("")}</datalist></section>
      <div class="grid-side narrow">
        <section class="card"><div class="row"><h3>One result, all mixes</h3><span class="spacer"></span><label class="pickl">Result<select data-act="cmpkey">${outs.map((x) => `<option value="${esc(x.key)}" ${x === o ? "selected" : ""}>${esc(plain(x.label))}${x.unit ? ` (${esc(plain(x.unit))})` : ""}</option>`).join("")}</select></label></div>
          <div class="cmpchart">${chart}</div><p class="small muted">${sp.grouped && o.key === "TSR" ? "Bars: TSR of each mix, from its included specimens." : "Bars: mean. Whiskers: ± 1 SD. Dots: specimens. Hollow dots were excluded."}</p></section>
        ${drop}
      </div>${foot}`;
  }
  async function addResults(list) {
    const arr = [...list]; if (!arr.length) return;
    S.busy = true; S.cmpErrors = []; toast(`Reading ${arr.length} file${arr.length === 1 ? "" : "s"}…`);
    try {
      const r = await API("open_results", { files: await Promise.all(arr.map(async (f) => ({ name: f.name, b64: await toB64(f) }))) });
      const have = new Set(cmpAll().map((v) => v.uid)); let n = 0, dup = 0, last = null;
      r.files.forEach((f) => {
        if (f.error) { S.cmpErrors.push(f); return; }
        last = f.test;
        f.mixes.forEach((m, k) => {
          const uid = String(m.id || `${f.name}#${k}`);
          if (have.has(uid)) { dup++; return; }
          have.add(uid); n++;
          const d = m.details, mix = { id: "x" + uid, name: m.name, color: isHex(d.color) ? d.color : null }, manual = {}, reasons = {};
          const replicates = m.specimens.map((q, i) => { const id = `${uid}.${i}`; if (!q.included) { manual[id] = false; reasons[id] = q.reason; } return { id, label: q.label, file: q.file, cond: q.cond, dims: q.dims, outputs: q.outputs, warnings: q.warnings, notes: [] }; });
          S.added.push({ ext: true, uid, src: f.name, no: 1e6, test: f.test, temp: d.temp == null ? "" : String(d.temp), tempUnit: d.temp_unit === "F" ? "F" : "C", batch: { project: String(d.project || ""), date: d.date }, details: d,
            mix, mixes: [mix], mixOf: {}, mixRuns: {}, mixSel: mix.id, run: { test: f.test, settings: m.settings, replicates }, manual, reasons, outlier: false });
        });
      });
      if (n && last) S.cmpTest = last;
      toast(n ? `Added ${n} mix${n === 1 ? "" : "es"}${dup ? `. ${dup} already listed` : ""}` : dup ? "These mixes are already listed." : "No results were added.", !n && !dup);
    } catch (e) { toast(e.message, true); }
    S.busy = false; render();
  }
  async function exportCompare() {
    const vs = cmpViews(), ref = cmpRef(vs);
    S.busy = true; render();
    try {
      const r = await API("compare_export", { test: cmpTest(), reference: vs.indexOf(ref), mixes: vs.map((v) => {
        const { inc, why } = included(v);
        const b = v.ext ? { ...v.details, mix: mixName(v.mix, v), color: colorOf(v.mix, vs.indexOf(v)) } : { ...batchOf(v.mix, v), color: colorOf(v.mix, vs.indexOf(v)), temp: v.temp, temp_unit: v.tempUnit };
        const it = { included: inc, reasons: why, batch: b, source: v.ext ? v.src : "This session" };
        return v.ext ? { ...it, settings: v.run.settings, specimens: v.run.replicates } : { ...it, run: v.run.run };
      }) });
      saveFile(r, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch (e) { toast(e.message, true); }
    S.busy = false; render();
  }
  // A darker tone of a color, for the dots on its bar.
  const shade = (c) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(c.slice(i, i + 2), 16) * 0.6).toString(16).padStart(2, "0")).join("");
  // One row per item, for more items than fit side by side. The names stay readable at any count.
  function rowsSVG(items, o, aria) {
    const W = 420, rh = items.length > 24 ? 18 : 24, L = 128, R = 46, T = 6, B = 22, H = T + B + rh * items.length;
    let max = 0;
    items.forEach((it) => { [it.m + (it.sd || 0), ...it.pts.map((p) => p.v)].forEach((v) => { if (fin(v)) max = Math.max(max, v); }); });
    const xt = niceTicks(max * 1.02, 4), X1 = xt[xt.length - 1] || 1, sx = (v) => L + (v / X1) * (W - L - R);
    const cut = (s) => { s = String(s); if (s.length <= 20) return s; const k = s.lastIndexOf(" · "); const t = k > 0 && s.length - k < 14 ? s.slice(k) : s.slice(-4); return s.slice(0, 19 - t.length).trimEnd() + "…" + t; };
    let g = "";
    xt.forEach((v) => (g += `<line class="grid" x1="${sx(v)}" x2="${sx(v)}" y1="${T}" y2="${H - B}"/><text x="${sx(v)}" y="${H - B + 15}" text-anchor="middle">${+v.toFixed(3)}</text>`));
    items.forEach((it, k) => {
      const y = T + k * rh + rh / 2, h = rh * 0.62, ink = it.dark ? shade(it.fill) : "#13294B";
      g += `<g><title>${esc(it.label)}: ${fmtOut(o, it.m)}</title><text x="${L - 6}" y="${y + 4}" text-anchor="end" style="${it.cur ? "font-weight:700;fill:#13294B" : "fill:#1C1C1A"}">${esc(cut(it.label))}</text>`;
      if (fin(it.m)) {
        g += `<rect x="${L}" y="${y - h / 2}" width="${sx(it.m) - L}" height="${h}" fill="${it.fill}"${it.dark ? ` fill-opacity="0.5" stroke="${it.fill}" stroke-width="1.2"` : ""}/>`;
        if (it.sd != null) { const a = sx(Math.max(0, it.m - it.sd)), b = sx(it.m + it.sd); g += `<path d="M${a} ${y}H${b}M${a} ${y - 4}v8M${b} ${y - 4}v8" stroke="#13294B" stroke-width="1.4" fill="none"/>`; }
      }
      it.pts.forEach((p) => { if (fin(p.v)) g += `<circle cx="${sx(p.v).toFixed(1)}" cy="${y}" r="${it.dark ? 3.2 : 2.6}" fill="${p.inc ? (it.dark ? ink : "#13294B") : "#FFF"}" stroke="${p.inc ? (it.dark ? "#FFF" : "#13294B") : "#9A968C"}" stroke-width="${it.dark ? 0.9 : 1.2}"/>`; });
      g += `<text x="${W - R + 6}" y="${y + 4}" style="fill:#1C1C1A;font-weight:600">${fmtOut(o, it.m)}</text></g>`;
    });
    if (fin(o.line)) g += `<line x1="${sx(o.line)}" x2="${sx(o.line)}" y1="${T}" y2="${H - B}" stroke="#13294B" stroke-width="2"/>`;
    g += `<line class="ax" x1="${L}" x2="${L}" y1="${T}" y2="${H - B}"/>`;
    return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">${g}</svg>`;
  }
  function compareSVG(items, o) {
    if (items.length > 5) return rowsSVG(items.map((it) => ({ label: it.label, m: it.st.mean, sd: it.st.sd, pts: it.pts, cur: it.cur, fill: it.color || (it.cur ? "#FF5F05" : "#F7B48C") })), o, "Mean by batch");
    const W = 420, H = 250, L = 44, B = 46, T = 14, R = 8;
    let max = 0;
    items.forEach((it) => { if (fin(it.st.mean)) max = Math.max(max, it.st.mean + (it.st.sd || 0)); it.pts.forEach((p) => { if (fin(p.v)) max = Math.max(max, p.v); }); });
    const yt = niceTicks(max * 1.08), Y1 = yt[yt.length - 1];
    const sy = (y) => T + (1 - y / Y1) * (H - T - B);
    const bw = (W - L - R) / Math.max(1, items.length);
    let g = "";
    yt.forEach((v) => (g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${L - 6}" y="${sy(v) + 4}" text-anchor="end">${+v.toFixed(3)}</text>`));
    items.forEach((it, k) => {
      const cx = L + k * bw + bw / 2, w = Math.min(bw * 0.56, 70), m = it.st.mean;
      if (fin(m)) {
        g += `<rect x="${cx - w / 2}" y="${sy(m)}" width="${w}" height="${H - B - sy(m)}" fill="${it.color || (it.cur ? "#FF5F05" : "#F7B48C")}"/>`;
        if (it.st.sd != null) {
          const a = sy(m + it.st.sd), b2 = sy(Math.max(0, m - it.st.sd));
          g += `<path d="M${cx} ${a}V${b2}M${cx - 7} ${a}h14M${cx - 7} ${b2}h14" stroke="#13294B" stroke-width="1.6" fill="none"/>`;
        }
        g += `<text x="${cx + w / 2 + 4}" y="${sy(m) + 4}" style="fill:#1C1C1A;font-weight:600">${fmtOut(o, m)}</text>`;
      }
      const n = it.pts.length;
      it.pts.forEach((p, j) => {
        if (!fin(p.v)) return;
        const x = cx + (n > 1 ? (j / (n - 1) - 0.5) * w * 0.6 : 0);
        const dot = it.color ? "#FFF" : "#13294B", ring = it.color ? "#1C1C1A" : "#13294B";
        g += `<circle cx="${x.toFixed(1)}" cy="${sy(p.v).toFixed(1)}" r="3.6" fill="${p.inc ? dot : "#FFF"}" stroke="${p.inc ? ring : "#9A968C"}" stroke-width="1.4"/>`;
      });
      const lab = String(it.label);
      g += `<text x="${cx}" y="${H - B + 16}" text-anchor="middle" style="${it.cur ? "font-weight:700;fill:#13294B" : ""}">${esc(lab.length > 14 ? lab.slice(0, 13) + "…" : lab)}</text>`;
    });
    g += `<line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>`;
    return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mean by batch">${g}</svg>`;
  }

  /* ------------------------------------------------------------ HWTT views */
  const wheelName = (w) => label({ id: w.curve, wheel: w.wheel, name: (fileById(w.curve) || {}).name || "" });
  const fileKind = (f) => (f.kind === "st_txt" ? "result file" : f.kind === "st_log" ? "profile log" : "table");
  function wheelsList() {
    const rows = S.wheels.map((w) => {
      const c = S.hw[w.curve], cf = fileById(w.curve), lf = w.log && w.log !== w.curve ? fileById(w.log) : null;
      const st = !c ? '<span class="busy"></span>' : c.error ? '<span class="chip bad">Not read</span>' : '<span class="chip ok">✓ Read</span>';
      const info = c && !c.error ? `to ${fmt(c.passes_end, 0).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} passes${c.setup && c.setup.temp != null ? ` · set ${c.setup.temp.toFixed(1)} °C` : ""}${c.setup && c.setup.speed ? ` · ${c.setup.speed} passes/min` : ""}` : "";
      const chip = (f) => f ? `<span class="fchip">${esc(f.name)} <small>${fileKind(f)}${f.rows ? " · " + f.rows.toLocaleString() + " rows" : ""}${f.points ? " · " + f.points + " points" : ""}</small>${rmBtn(f)}</span>` : "";
      return `<div class="group"><div class="row"><strong>${esc(wheelName(w))}</strong>${st}${w.log ? '<span class="chip navy">Profile</span>' : ""}<span class="spacer"></span><span class="small muted">${info}</span></div>
        <div class="filelist">${chip(cf)}${lf ? chip(lf) : ""}</div>${c && c.error ? `<p class="small bad">${esc(c.error)}</p>` : ""}</div>`;
    }).join("");
    return `<h3>Wheels</h3><div class="groups">${rows || '<p class="small muted"><span class="busy"></span> Reading…</p>'}</div>
      <div class="row small filesfoot"><span class="muted">${S.files.length} file${S.files.length === 1 ? "" : "s"} added. A profile log joins the wheel whose rut it matches.</span><span class="spacer"></span><button class="linkbtn rmall" data-act="rmall">Remove all files</button></div>`;
  }
  function hwNeedsCard() {
    return `<section class="card"><h3>What the tool needs for HWTT</h3>
      <p class="small"><strong>Needs:</strong> rut depth against passes for each wheel.</p>
      <p class="small muted"><strong>Read directly:</strong> InstroTek SmarTracker result file (.txt) and profile log (.log).</p>
      <p class="small muted"><strong>Any other machine:</strong> a CSV, TXT or XLSX with a pass column and a rut depth column. Water temperature is optional.</p>
      <p class="small muted">The profile log adds the depth at each point along the wheel path. It is optional.</p>
      <p class="small muted">Rut depth recorded as negative is flipped. Inches are converted to mm.</p></section>`;
  }
  const nfmt = (v, dp = 0) => (fin(v) ? v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "–");
  function tempCell(tc) {
    if (!tc || tc.ok == null) return `<span class="muted">${esc((tc && tc.text) || "–")}</span>`;
    const rng = `${tc.min.toFixed(1)} to ${tc.max.toFixed(1)} °C`;
    return tc.ok ? `<span class="muted">${rng}</span>` : `<span class="muted">${rng}</span> <span class="warn small" title="Outside ${tc.set} ± ${tc.tol} °C for about ${nfmt(tc.passes_out)} passes">!</span>`;
  }
  function hwChecksCard() {
    const rows = specimens().map((w) => {
      const c = S.hw[w.id];
      if (!c) return `<tr><td>${esc(label(w))}</td><td colspan="4"><span class="busy"></span></td></tr>`;
      if (c.error) return `<tr><td>${esc(label(w))}</td><td colspan="4" class="bad">${esc(c.error)}</td></tr>`;
      return `<tr><td><strong>${esc(label(w))}</strong></td><td class="n">${nfmt(c.passes_end)}</td><td class="n">${fmt(c.rut_end, 2)}</td><td>${tempCell(c.temp)}</td><td class="small">${esc(c.end.text)}</td></tr>`;
    }).join("");
    const series = specimens().map((w, k) => (S.hw[w.id] && S.hw[w.id].plot ? { pts: S.hw[w.id].plot, color: COLORS[k % 6], name: label(w) } : null)).filter(Boolean);
    return `<section class="card"><h3>${mark(specimens().every((w) => S.hw[w.id] && !S.hw[w.id].error) ? "done" : "attn")}Loading checks</h3>
      <div class="grid2"><div class="tblwrap"><table class="tbl"><thead><tr><th>Wheel</th><th class="n">Passes</th><th class="n">Rut mm</th><th>Water</th><th>End of test</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div>${series.length ? rutSVG({ series }, { h: 300 }) + `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>` : ""}</div></div>
      <p class="small muted">Water is checked against the set point in the result file ± 1 °C. Checks warn only. They never block a run.</p></section>`;
  }
  function hwFitPlot(pl) {
    const series = [{ pts: pl.series[0].pts, color: "#9A968C", dots: true, name: "Recorded" }];
    const fit = pl.series.find((x) => x.cls === "fit");
    if (fit) series.push({ pts: fit.pts, color: "#FF5F05", w: 2.4, name: "Francken fit" });
    const sip = (pl.points || [])[0];
    const xmax = pl.series[0].pts.length ? pl.series[0].pts[pl.series[0].pts.length - 1][0] : 20000;
    const lines = (pl.lines || []).map((l, i) => ({ a: l.a, b: l.b, x0: i === 0 ? 0 : Math.max(0, (sip ? sip.x : xmax) * 0.7), x1: i === 0 ? Math.min(xmax, (sip ? sip.x : xmax) * 1.15) : xmax }));
    return { series, lines, points: sip ? [{ x: sip.x, y: sip.y, name: `SIP ${nfmt(sip.x)}` }] : [], limit: pl.limit, temp: pl.temp };
  }
  function hwLegend(p) {
    const it = p.series.map((s) => `<span><i style="background:${s.color}${s.dots ? ";height:6px;width:6px;border-radius:50%" : ""}"></i>${esc(s.name)}</span>`);
    if (p.lines && p.lines.length) it.push(`<span><i style="background:repeating-linear-gradient(90deg,#13294B 0 5px,transparent 5px 8px)"></i>Creep and stripping tangents</span>`);
    return `<div class="legend">${it.join("")}</div>`;
  }
  function viewProcessHW() {
    const sp = spec(), st = S.settings;
    const fileT = (Object.values(S.hw).find((c) => c && c.setup && c.setup.temp != null) || {}).setup;
    const dev = [];
    if (+st.rut_limit !== 12.5) dev.push("rut limit");
    if (st.temp_set !== "" && st.temp_set != null) dev.push("water set point typed in");
    const settings = `<section class="card"><h3>${mark(dev.length ? "attn" : "done")}Settings</h3>
      <div class="stack" style="gap:6px"><span class="label">Rut depth</span><span class="small">As recorded: the mean of the middle five points (−46 to +46 mm about the centre), as T 324-23 asks.</span></div>
      <div class="row"><label class="f">Rut limit (mm)<input type="text" inputmode="decimal" class="num" data-set="rut_limit" value="${esc(st.rut_limit)}"></label>
        <label class="f">Water set point (°C)<input type="text" inputmode="decimal" class="num" data-set="temp_set" value="${esc(st.temp_set == null ? "" : st.temp_set)}" placeholder="${fileT ? fileT.temp.toFixed(1) : "from file"}"></label></div>
      <span class="small muted">Passes to the limit are read from the record. Leave the set point empty to use the one in the result file. The tool checks the water at ± 1 °C.</span>
      <div class="stack" style="gap:6px"><span class="label">SIP</span><span class="small">The meeting point of the creep and stripping tangents of a Francken fit (NCAT, NRRA 2025). T 324-23 defines SIP only graphically.</span></div>
      ${dev.length ? `<div class="notice">Changed: ${dev.join(", ")}. This is noted in the report.</div>` : ""}
      <button class="linkbtn" data-act="resetset">Reset to defaults</button></section>`;
    const pv = S.preview, list = specimens();
    const pf = list.find((f) => f.id === S.previewFile) || list[0];
    S.previewFile = pf ? pf.id : null;
    let pvHtml = '<p class="muted small"><span class="busy"></span> Fitting…</p>';
    if (pv && pv.error) pvHtml = `<div class="notice err">${esc(pv.error)}</div>`;
    else if (pv && pf && !S.previewBusy && pv.plot) {
      const o = pv.outputs, p = hwFitPlot(pv.plot);
      p.temp = null;  // the water trace is on the Results step, behind a switch
      const chips = [`<span class="chip navy">Rut at 5,000 passes ${fmt(o.RD5k, 2)} mm</span>`,
        fin(o.SIP) ? `<span class="chip navy">SIP ${nfmt(o.SIP)}</span>` : '<span class="chip">No SIP: no inflection in the test</span>'];
      if (fin(o.fr_r2)) chips.push(`<span class="chip">Francken R² ${fmt(o.fr_r2, 4)}</span>`);
      pvHtml = rutSVG(p, { h: 320 }) + hwLegend(p) + `<div class="row">${chips.join("")}</div>` +
        (pv.warnings.length ? `<ul class="small warn" style="margin:0;padding-left:18px">${pv.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "") +
        (pv.notes.length ? `<p class="small muted">${pv.notes.map(esc).join(" ")}</p>` : "");
    }
    const preview = `<section class="card"><div class="row"><h3>${mark(pv && pv.outputs ? "done" : "todo")}Fit preview</h3><span class="spacer"></span>
      <div class="tabs">${list.map((f) => `<button data-act="pv" data-id="${f.id}" aria-pressed="${f.id === S.previewFile}">${esc(label(f))}</button>`).join("")}</div></div>${pvHtml}</section>`;
    const batch = detailsCard();
    const runCard = `<section class="card navy"><ul class="small checklist">
        ${(() => { const low = usedMixes().filter((m) => inMix(m).length < sp.min_reps); return `<li class="${low.length ? "warn" : "ok"}">${low.length ? "!" : "✓"} ${list.length} wheel${list.length === 1 ? "" : "s"}${low.length ? `. T 324 tests two wheels${usedMixes().length > 1 ? `. ${low.map((m) => esc(mixName(m))).join(", ")} has one` : ""}.` : ""}</li>`; })()}
        <li class="${dev.length ? "warn" : "ok"}">${dev.length ? "! Settings changed" : "✓ Settings follow T 324-23"}</li></ul>
      <button class="btn primary run" data-act="run" ${!S.busy && list.length ? "" : "disabled"}>${S.busy ? '<span class="busy"></span> Running' : `Run analysis · ${list.length} wheel${list.length === 1 ? "" : "s"}${usedMixes().length > 1 ? ` in ${usedMixes().length} mixes` : ""}`}</button></section>`;
    return `<section class="stack"><h1>Process</h1><p class="lead">Check the settings and the fit, add specimen details if you have them, then run.</p></section>
      <div class="grid-side narrow">${preview}${settings}</div>
      ${batch}${dimsCard()}${runCard}
      <div class="foot"><button class="btn" data-go="2">Back</button></div>`;
  }
  function viewResultsHW() {
    const run = S.run, sp = S.specs.hwtt, reps = run.replicates, st = run.settings;
    const { inc, why } = included();
    const nInc = inc.filter(Boolean).length;
    const ok = reps.filter((r) => !r.error);
    const short = (l) => String(l).split("·").pop().trim();  // "Mix A · Left" reads as "Left" in the tiles
    const per = (k, dp) => ok.map((r) => `${esc(short(r.label))} ${fin(r.outputs[k]) ? nfmt(r.outputs[k], dp) : "–"}`).join(" · ");
    const tile = (o, k) => {
      const s = stats(reps.map((r, i) => (inc[i] && r.outputs ? r.outputs[o.key] : null)));
      let v = s.n ? nfmt(s.mean, o.dp) : "–", u = o.unit;
      if (!s.n && o.key === "N_limit") { v = "Not reached"; u = ""; }
      if (!s.n && o.key === "SIP") { v = "None"; u = ""; }
      const sub = o.key === "N_limit" && !s.n ? `No wheel reached ${st.rut_limit} mm` : o.key === "SIP" && !s.n ? "No inflection in the test" : per(o.key, o.dp);
      return `<div class="tile${k === 0 ? " lead1" : ""}"><span class="label">${o.key === "N_limit" ? `Passes to ${st.rut_limit} mm` : o.label}</span>
        <span class="v">${v}${u ? `<span class="u">${u.replace("1,000 passes", "1,000")}</span>` : ""}</span><span class="s">${sub}${s.n && s.n < nInc ? ` · mean of ${s.n}` : ""}</span></div>`;
    };
    const tiles = sp.outputs.filter((o) => o.main).map(tile).join("");
    const sel = S.curveSel === "all" || !reps.find((r) => r.id === S.curveSel && !r.error) ? "all" : S.curveSel;
    let curve;
    if (sel === "all") {
      const series = ok.map((r, k) => ({ pts: r.plot.series[0].pts, color: inc[reps.indexOf(r)] ? COLORS[k % 6] : "#9A968C", name: r.label + (inc[reps.indexOf(r)] ? "" : " (excluded)") }));
      const p = { series, limit: st.rut_limit, temp: S.showTemp && ok[0] ? ok[0].plot.temp : null };
      curve = rutSVG(p, { h: 330 }) + hwLegend(p);
    } else {
      const r = reps.find((x) => x.id === sel), p = hwFitPlot(r.plot);
      if (!S.showTemp) p.temp = null;
      curve = rutSVG(p, { h: 330 }) + hwLegend(p);
    }
    const hasT = ok.some((r) => r.plot.temp);
    const rc = run.extra && run.extra.replicates;
    const lr = rc && rc.length ? `<h3>Left vs. right</h3><div class="tblwrap"><table class="tbl"><thead><tr><th>Passes</th>${rc.map((x) => `<th class="n">${x.N / 1000}k</th>`).join("")}</tr></thead><tbody>
        ${ok.slice(0, 2).map((r) => `<tr><td>${esc(r.label)}</td>${rc.map((x) => `<td class="n">${fmt(r.outputs["RD" + x.N / 1000 + "k"], 2)}</td>`).join("")}</tr>`).join("")}
        <tr><td>Difference</td>${rc.map((x) => `<td class="n">${x.diff.toFixed(2)} <span class="${x.ok ? "ok" : "bad"}">${x.ok ? "✓" : "✗"}</span></td>`).join("")}</tr>
        <tr><td class="muted">Allowed</td>${rc.map((x) => `<td class="n muted">${x.allow}</td>`).join("")}</tr></tbody></table></div>
        <p class="small muted">Allowed difference between two wheels of one run (NCAT 2020).</p>` : `<p class="small muted">${ok.length === 2 ? "The wheels have no checkpoint in common." : "Add two wheels to compare them."}</p>`;
    const mach = (r) => { const m = r.machine || {}; const a = [fin(m.sip) ? `SIP ${nfmt(m.sip)}` : null, fin(m.sd) ? `spread SD ${fmt(m.sd, 2)} mm` : null].filter(Boolean); return a.length ? `<br><span class="muted">Reported by the machine: ${a.join(", ")}.</span>` : ""; };
    const ends = ok.map((r) => `<li><strong>${esc(r.label)}:</strong> ${esc(r.checks.end.text)}${fin(r.outputs.N_end) ? `, at ${nfmt(r.outputs.N_end)} passes` : ""}.${mach(r)}</li>`).join("");
    // profile
    const prof = ok.filter((r) => r.profile);
    const ps = prof.find((r) => r.id === S.profSel) || prof[0];
    const profCard = ps ? `<section class="card"><div class="row"><h3>Rut along the wheel path</h3><span class="chip navy">Profile log</span><span class="spacer"></span>
        <div class="tabs">${prof.map((r) => `<button data-act="prof" data-id="${r.id}" aria-pressed="${r.id === ps.id}">${esc(r.label)}</button>`).join("")}</div></div>
        <div class="grid2"><div>${profileSVG(ps.profile)}</div><div class="stack small">
          <p>Deepest point at the end: <strong>${fmt(ps.outputs.P_deep, 2)} mm at ${nfmt(ps.outputs.P_deep_at)} mm</strong>.</p>
          <p>Mean of the middle five at the end: ${fmt(ps.outputs.RD_end, 2)} mm.</p>
          <p class="muted">The rut in the main results is the mean of the middle five points, as T 324-23 asks.</p></div></div></section>` : "";
    // other parameters, per wheel
    const others = sp.outputs.filter((o) => o.other && (!/^P_/.test(o.key) || prof.length) && ok.some((r) => fin(r.outputs[o.key]) || !/^m_/.test(o.key)));
    const more = sp.outputs.filter((o) => !o.main && !o.other);
    const ptab = (os) => `<div class="tblwrap"><table class="tbl"><thead><tr><th>Parameter</th>${ok.map((r) => `<th class="n">${esc(r.label)}</th>`).join("")}<th>Unit</th></tr></thead><tbody>
      ${os.map((o) => `<tr><td>${o.label}</td>${ok.map((r) => `<td class="n">${fin(r.outputs[o.key]) ? nfmt(r.outputs[o.key], o.dp) : "–"}</td>`).join("")}<td class="small muted">${o.unit}</td></tr>`).join("")}</tbody></table></div>`;
    const rows = reps.map((r, i) => {
      if (r.error) return `<tr class="off"><td><input type="checkbox" disabled></td><td>${esc(r.label)}</td><td colspan="6" class="bad">${esc(r.error)}</td></tr>`;
      const tc = r.checks.temp, o = r.outputs;
      const ck = [tc && tc.ok != null ? `<span class="${tc.ok ? "ok" : "warn"}">${tc.ok ? "✓" : "!"} Water</span>` : "", r.checks.end && ["temp", "sd", "other", "early"].includes(r.checks.end.key) ? '<span class="warn">! End</span>' : ""].filter(Boolean).join(" ");
      return `<tr class="${inc[i] ? "" : "off"}"><td><input type="checkbox" data-act="inc" data-id="${r.id}" ${S.manual[r.id] === false ? "" : "checked"} aria-label="Include ${esc(r.label)}"></td>
        <td style="white-space:nowrap"><strong>${esc(r.label)}</strong><div class="small muted">${esc(r.file)}${r.log ? " + log" : ""}</div></td>
        <td class="n">${fmt(o.RD5k, 2)}</td><td class="n">${nfmt(o.N_end)}</td><td class="n">${fmt(o.RD_end, 2)}</td><td class="n">${fin(o.SIP) ? nfmt(o.SIP) : "–"}</td>
        <td class="small">${ck}</td><td class="small">${inc[i] ? "Included" : `<span class="warn">Excluded · ${esc(why[i])}</span>`}</td></tr>`;
    }).join("");
    const warnList = reps.filter((r) => (r.warnings && r.warnings.length) || (r.notes && r.notes.length)).map((r) => `<li><strong>${esc(r.label)}:</strong> ${r.warnings.concat(r.notes).map(esc).join(" ")}</li>`).join("");
    const base = [S.batch.project || "Project", "HWTT", mixName(curMix())].map((s) => String(s).trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join("").replace(/[^A-Za-z0-9._-]+/g, "-")).join("_");
    return `<section class="stack"><h1>Results</h1>${mixTabs()}
      <p class="lead">${S.batches.length ? `Batch ${S.no} · ` : ""}HWTT · AASHTO T 324-23 · ${esc(S.temp)} °${S.tempUnit}${S.batch.project ? " · " + esc(S.batch.project) : ""} · ${esc(mixName(curMix()))}</p>
      <div class="row"><span class="chip navy">Rut: middle five points (T 324-23)</span><span class="chip">Rut limit ${st.rut_limit} mm</span><span class="chip">SIP: Francken tangents (NCAT)</span></div>
      <p class="small muted">${reps.length} wheel${reps.length === 1 ? "" : "s"} · ${reps.length - nInc} excluded</p></section>
      <section class="tiles">${tiles}</section>
      ${nInc < sp.min_reps ? `<div class="notice">Only ${nInc} wheel is included. T 324 tests two.</div>` : ""}
      <div class="grid-side narrow">
        <section class="card"><div class="row"><h3>Rut depth vs. passes</h3><span class="spacer"></span>
          <div class="tabs"><button data-act="curve" data-id="all" aria-pressed="${sel === "all"}">All</button>${ok.map((r) => `<button data-act="curve" data-id="${r.id}" aria-pressed="${sel === r.id}">${esc(r.label)}</button>`).join("")}</div></div>
          ${curve}
          ${hasT ? `<label class="toggle"><input type="checkbox" data-act="showtemp" ${S.showTemp ? "checked" : ""}><span>Show water temperature</span></label>` : ""}</section>
        <section class="card">${lr}<h3>End of test</h3><ul class="small" style="margin:0;padding-left:18px">${ends}</ul></section>
      </div>
      ${profCard}
      <section class="card"><details class="more"><summary>More outputs</summary>${ptab(more)}</details>
        <details class="more"><summary>Other parameters (not in T 324-23)</summary>
          <p class="small muted" style="margin:8px 0">Fitted or derived values proposed in the literature. They help explain the curve. They are not measured values and not part of the standard result.</p>
          ${ptab(others)}
          <p class="small muted">A dash means the method finds no stripping inside the test, or a value is not available. Papers are on the <a href="references.html#hwtt">References page</a>.</p></details></section>
      <section class="card"><h3>${mark(stepState(4))}Replicates</h3>
        <div class="tblwrap"><table class="tbl"><thead><tr><th>Include</th><th>Wheel</th><th class="n">Rut 5k mm</th><th class="n">Passes</th><th class="n">Rut end mm</th><th class="n">SIP</th><th>Checks</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
        <p class="small muted">Untick a wheel to exclude it. The reason goes into the report. Warnings never remove a wheel on their own.</p>
        ${warnList ? `<div class="notice"><strong>Warnings and notes</strong><ul>${warnList}</ul></div>` : ""}</section>
      <section class="card"><h3>Export</h3>
        ${mixViews().length > 1 ? `<p class="small"><strong>All ${mixViews().length} mixes:</strong> one Excel file with a row per mix and a row per specimen, and a folder per mix. Each folder holds that mix's own report, as listed here for ${esc(mixName(curMix()))}.</p>` : ""}
        <ul class="small" style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:6px">
          <li><strong>${S.exp.format === "csv" ? "CSV" : "XLSX"} × ${reps.length}</strong>, one per wheel. ${S.exp.format === "csv" ? "Passes, rut, water and the Francken fit." : "Summary sheet (inputs, settings, results, other parameters) with a chart · Data sheet · Profile sheet when a log was added."}</li>
          <li><strong>XLSX</strong> <span class="mono">${esc(base)}_summary.xlsx</span>. All wheels in one table, stats and the left vs. right check.</li>
          <li><strong>PDF</strong> <span class="mono">${esc(base)}_summary.pdf</span>. Summary, one page per wheel, then methods and references.</li>
          <li><strong>JSON</strong> <span class="mono">${mixViews().length > 1 ? "" : esc(base)}_results.json</span>. ${mixViews().length > 1 ? "One for all mixes. " : ""}Keep this one. It holds the results, dimensions, settings and original files. Add it in Compare to bring these mixes back.</li></ul>
        <div class="row"><div class="seg" role="group"><button data-act="efmt" data-v="xlsx" aria-pressed="${S.exp.format === "xlsx"}">Excel with charts</button><button data-act="efmt" data-v="csv" aria-pressed="${S.exp.format === "csv"}">CSV, data only</button></div>
          <label class="toggle"><input type="checkbox" data-act="eexcl" ${S.exp.include_excluded ? "checked" : ""}><span>Include excluded wheels</span></label><span class="spacer"></span>
          ${exportButtons(base)}</div>
        <p class="small muted">The first export loads the Excel and PDF libraries. It can take a few seconds.</p></section>
      <div class="foot"><button class="btn" data-go="3">Back to processing</button><span class="spacer"></span><button class="btn" data-act="newbatch">Process another batch</button><button class="btn navy" data-go="5">Compare mixes</button></div>`;
  }
  // Rut depth vs. passes, rut growing downward as the machine plots it. Optional water temperature strip below.
  function rutSVG(p, opt = {}) {
    const W = 640, H = opt.h || 300, L = 52, R = 14, T = 12, B = 40;
    let xmax = 0, ymax = 0;
    (p.series || []).forEach((s) => s.pts.forEach(([x, y]) => { if (fin(x) && x > xmax) xmax = x; if (fin(y) && y > ymax) ymax = y; }));
    if (fin(p.limit)) ymax = Math.max(ymax, p.limit);
    const xt = niceTicks(Math.max(xmax, 1000)), yt = niceTicks(ymax * 1.05);
    const X1 = xt[xt.length - 1], Y1 = yt[yt.length - 1];
    const sx = (x) => L + (x / X1) * (W - L - R), sy = (y) => T + (Math.max(0, Math.min(Y1, y)) / Y1) * (H - T - B);
    let g = "";
    xt.forEach((v) => (g += `<line class="grid" x1="${sx(v)}" x2="${sx(v)}" y1="${T}" y2="${H - B}"/><text x="${sx(v)}" y="${H - B + 16}" text-anchor="middle">${nfmt(v)}</text>`));
    yt.forEach((v) => (g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${L - 6}" y="${sy(v) + 4}" text-anchor="end">${+v.toFixed(2)}</text>`));
    if (fin(p.limit)) g += `<line x1="${L}" x2="${W - R}" y1="${sy(p.limit)}" y2="${sy(p.limit)}" stroke="#B03A2E" stroke-width="1" stroke-dasharray="3 3"/><text x="${W - R - 4}" y="${sy(p.limit) - 4}" text-anchor="end" style="fill:#B03A2E">${p.limit} mm limit</text>`;
    g += `<line class="ax" x1="${L}" x2="${W - R}" y1="${T}" y2="${T}"/><line class="ax" x1="${L}" x2="${L}" y1="${T}" y2="${H - B}"/>`;
    g += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">Passes</text><text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">Rut depth (mm)</text>`;
    (p.series || []).forEach((s) => {
      const pts = s.pts.filter(([x, y]) => fin(x) && fin(y));
      if (s.dots) g += `<path d="${pts.map(([x, y]) => `M${sx(x).toFixed(1)} ${sy(y).toFixed(1)}h0.01`).join("")}" stroke="${s.color}" stroke-width="3" stroke-linecap="round" fill="none"/>`;
      else g += `<path d="${pts.map(([x, y], i) => `${i ? "L" : "M"}${sx(x).toFixed(1)} ${sy(y).toFixed(1)}`).join("")}" stroke="${s.color}" stroke-width="${s.w || 2.2}" fill="none"/>`;
    });
    (p.lines || []).forEach((l) => { g += `<path d="M${sx(l.x0).toFixed(1)} ${sy(l.a * l.x0 + l.b).toFixed(1)}L${sx(l.x1).toFixed(1)} ${sy(l.a * l.x1 + l.b).toFixed(1)}" stroke="#13294B" stroke-width="1.5" stroke-dasharray="6 4" fill="none"/>`; });
    (p.points || []).forEach((q) => { g += `<circle cx="${sx(q.x)}" cy="${sy(q.y)}" r="4.5" fill="#FFF" stroke="#13294B" stroke-width="2"/><text x="${sx(q.x) - 8}" y="${sy(q.y) - 10}" text-anchor="end" style="fill:#13294B;font-weight:600">${esc(q.name)}</text>`; });
    let svg = `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Rut depth vs. passes">${g}</svg>`;
    if (p.temp && p.temp.length) {
      const h = 90, tb = 22, ys = p.temp.map((q) => q[1]).filter(fin);
      const lo = Math.floor(Math.min(...ys) - 0.5), hi = Math.ceil(Math.max(...ys) + 0.5);
      const ty = (v) => 8 + ((hi - v) / Math.max(hi - lo, 1)) * (h - 8 - tb);
      let t = `<text transform="translate(14 ${(h - tb) / 2 + 4}) rotate(-90)" text-anchor="middle">Water °C</text>`;
      [lo, hi].forEach((v) => (t += `<text x="${L - 6}" y="${ty(v) + 4}" text-anchor="end">${v}</text>`));
      t += `<path d="${p.temp.filter(([x, y]) => fin(x) && fin(y)).map(([x, y], i) => `${i ? "L" : "M"}${sx(x).toFixed(1)} ${ty(y).toFixed(1)}`).join("")}" stroke="#13294B" stroke-width="1.2" fill="none"/>`;
      t += `<line class="ax" x1="${L}" x2="${L}" y1="8" y2="${h - tb}"/>`;
      svg += `<svg class="plot" viewBox="0 0 ${W} ${h}" role="img" aria-label="Water temperature vs. passes">${t}</svg>`;
    }
    return svg;
  }
  function profileSVG(pf) {
    const W = 640, H = 260, L = 52, R = 14, T = 12, B = 40;
    const pos = pf.pos, P1 = Math.max(...pos), P0 = Math.min(...pos);
    let ymax = 0; pf.rows.forEach((r) => r.z.forEach((v) => { if (fin(v) && v > ymax) ymax = v; }));
    const yt = niceTicks(ymax * 1.05), Y1 = yt[yt.length - 1];
    const sx = (x) => L + ((x - P0) / (P1 - P0)) * (W - L - R), sy = (y) => T + (Math.max(0, y) / Y1) * (H - T - B);
    const mid = pos.filter((_, i) => pf.mid[i]), step = pos.length > 1 ? (pos[1] - pos[0]) / 2 : 0;
    let g = `<rect x="${sx(Math.min(...mid) - step)}" y="${T}" width="${sx(Math.max(...mid) + step) - sx(Math.min(...mid) - step)}" height="${H - T - B}" fill="#F0EEE8"/>`;
    g += `<text x="${sx((Math.min(...mid) + Math.max(...mid)) / 2)}" y="${T + 12}" text-anchor="middle">middle five</text>`;
    yt.forEach((v) => (g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${L - 6}" y="${sy(v) + 4}" text-anchor="end">${+v.toFixed(2)}</text>`));
    pos.forEach((v, i) => { if (i % 2 === 0) g += `<text x="${sx(v)}" y="${H - B + 16}" text-anchor="middle">${+v.toFixed(0)}</text>`; });
    const shades = ["#C9C5BA", "#9A968C", "#6A6862", "#3A3A38", "#13294B", "#13294B"];
    pf.rows.forEach((r, k) => {
      g += `<path d="${r.z.map((v, i) => `${i ? "L" : "M"}${sx(pos[i]).toFixed(1)} ${sy(v).toFixed(1)}`).join("")}" stroke="${shades[Math.min(k, 5)]}" stroke-width="1.8" fill="none"/>`;
      const j = r.z.indexOf(Math.max(...r.z));
      g += `<circle cx="${sx(pos[j])}" cy="${sy(r.z[j])}" r="4" fill="none" stroke="#B03A2E" stroke-width="1.4"/>`;
    });
    g += `<line class="ax" x1="${L}" x2="${W - R}" y1="${T}" y2="${T}"/><text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">Position along the wheel path (mm)</text><text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">Rut depth (mm)</text>`;
    const leg = pf.rows.map((r, k) => `<span><i style="background:${shades[Math.min(k, 5)]}"></i>${nfmt(r.N)}</span>`).join("");
    return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Rut profile along the wheel path">${g}</svg><div class="legend">${leg}<span>passes · red circle: deepest point</span></div>`;
  }

  /* ------------------------------------------------------------ plots */
  const COLORS = ["#13294B", "#FF5F05", "#7A1F1F", "#1B6B3A", "#5B6F95", "#C84113"];
  function niceTicks(max, n = 5) {
    if (!(max > 0)) return [0, 1];
    const raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || raw;
    const out = []; for (let v = 0; v <= max + step * 0.001; v += step) out.push(+v.toFixed(10));
    if (out[out.length - 1] < max) out.push(+(out[out.length - 1] + step).toFixed(10));
    return out;
  }
  function plotSVG(pl, opt = {}) {
    const W = opt.w || 640, H = opt.h || 300, L = 52, R = 14, T = 12, B = 40;
    let xmax = 0, ymax = 0;
    const all = [...(pl.series || [])];
    all.forEach((s) => s.pts.forEach(([x, y]) => { if (fin(x) && x > xmax) xmax = x; if (fin(y) && y > ymax) ymax = y; }));
    (pl.points || []).forEach((p) => { if (fin(p.y) && p.y > ymax) ymax = p.y; });
    const xt = niceTicks(xmax * 1.02), yt = niceTicks(ymax * 1.05);
    const X1 = xt[xt.length - 1], Y1 = yt[yt.length - 1];
    const sx = (x) => L + (x / X1) * (W - L - R), sy = (y) => T + (1 - y / Y1) * (H - T - B);
    const cl = (v, a, b) => Math.max(a, Math.min(b, v));
    let g = "";
    xt.forEach((v) => (g += `<line class="grid" x1="${sx(v)}" x2="${sx(v)}" y1="${T}" y2="${H - B}"/><text x="${sx(v)}" y="${H - B + 16}" text-anchor="middle">${+v.toFixed(4)}</text>`));
    yt.forEach((v) => (g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${L - 6}" y="${sy(v) + 4}" text-anchor="end">${+v.toFixed(4)}</text>`));
    if (opt.band) g += `<rect x="${sx(Math.max(0, opt.band[0]))}" y="${T}" width="${Math.max(0, sx(opt.band[1]) - sx(Math.max(0, opt.band[0])))}" height="${H - T - B}" fill="#E8EDF5" opacity=".6"/>`;
    g += `<line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/><line class="ax" x1="${L}" x2="${L}" y1="${T}" y2="${H - B}"/>`;
    g += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">${pl.x ? pl.x.replace(/<[^>]+>/g, "") : ""}</text>`;
    g += `<text transform="translate(14 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle">${pl.y || ""}</text>`;
    const path = (pts) => pts.filter(([x, y]) => fin(x) && fin(y)).map(([x, y], i) => `${i ? "L" : "M"}${sx(cl(x, 0, X1)).toFixed(1)} ${sy(cl(y, 0, Y1)).toFixed(1)}`).join("");
    (pl.series || []).forEach((s, k) => {
      if (s.cls === "raw" && !opt.lines) {
        g += `<path d="${s.pts.filter(([x, y]) => fin(x) && fin(y)).map(([x, y]) => `M${sx(x).toFixed(1)} ${sy(cl(y, 0, Y1)).toFixed(1)}h0.01`).join("")}" stroke="#9A968C" stroke-width="3.2" stroke-linecap="round" fill="none"/>`;
      } else if (s.cls === "fit") {
        g += `<path d="${path(s.pts)}" stroke="#FF5F05" stroke-width="2.4" fill="none"/>`;
      } else if (s.cls === "excl") {
        g += `<path d="${path(s.pts)}" stroke="#9A968C" stroke-width="1.6" stroke-dasharray="5 4" fill="none"/>`;
      } else {
        const c = COLORS[+String(s.cls).replace("c", "") % 6] || COLORS[k % 6];
        g += `<path d="${path(s.pts)}" stroke="${c}" stroke-width="2.2" fill="none"/>`;
      }
    });
    (pl.lines || []).forEach((ln) => { g += `<path d="${path(ln.pts)}" stroke="#13294B" stroke-width="1.5" stroke-dasharray="6 4" fill="none"/>`; });
    (pl.points || []).forEach((p) => {
      if (!fin(p.x) || !fin(p.y)) return;
      g += `<circle cx="${sx(p.x)}" cy="${sy(p.y)}" r="4.5" fill="#FFF" stroke="#13294B" stroke-width="2"/><text x="${sx(p.x) + 7}" y="${sy(p.y) - 7}" style="fill:#13294B;font-weight:600">${p.name.replace(/<[^>]+>/g, "")}</text>`;
    });
    return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc((pl.y || "") + " vs " + (pl.x || "").replace(/<[^>]+>/g, ""))}">${g}</svg>`;
  }
  function legend(pl) {
    const items = (pl.series || []).map((s, k) => {
      const c = s.cls === "raw" ? "#9A968C" : s.cls === "fit" ? "#FF5F05" : s.cls === "excl" ? "#9A968C" : COLORS[+String(s.cls).replace("c", "") % 6] || COLORS[k % 6];
      return `<span><i style="background:${c}${s.cls === "raw" ? ";height:6px;width:6px;border-radius:50%" : ""}"></i>${s.name}</span>`;
    });
    (pl.lines || []).forEach((l) => items.push(`<span><i style="background:repeating-linear-gradient(90deg,#13294B 0 5px,transparent 5px 8px)"></i>${l.name}</span>`));
    return `<div class="legend">${items.join("")}</div>`;
  }
  function barSVG(items, o) {
    if (items.length > 8) {
      const m = stats(items.filter((i) => i.inc && fin(i.v)).map((i) => i.v)).mean;
      return rowsSVG(items.map((i) => ({ label: i.label, m: i.v, sd: null, pts: [], fill: i.inc ? "#FF5F05" : "#C9C5BA" })), { ...o, line: m }, "Index by replicate");
    }
    const W = 360, H = 230, L = 44, B = 46, T = 10, R = 8;
    const vals = items.map((i) => (fin(i.v) ? i.v : 0));
    const yt = niceTicks(Math.max(...vals, 0) * 1.1);
    const Y1 = yt[yt.length - 1];
    const sy = (y) => T + (1 - y / Y1) * (H - T - B);
    const bw = (W - L - R) / Math.max(1, items.length);
    const inc = items.filter((i) => i.inc && fin(i.v)).map((i) => i.v);
    const s = stats(inc);
    let g = "";
    yt.forEach((v) => (g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${sy(v)}" y2="${sy(v)}"/><text x="${L - 6}" y="${sy(v) + 4}" text-anchor="end">${+v.toFixed(3)}</text>`));
    if (s.n > 1 && s.sd != null) g += `<rect x="${L}" y="${sy(s.mean + s.sd)}" width="${W - L - R}" height="${Math.max(0, sy(s.mean - s.sd) - sy(s.mean + s.sd))}" fill="#E8EDF5" opacity=".8"/>`;
    items.forEach((it, k) => {
      const v = fin(it.v) ? it.v : 0, x = L + k * bw + bw * 0.18;
      g += `<rect x="${x}" y="${sy(v)}" width="${bw * 0.64}" height="${H - B - sy(v)}" fill="${it.inc ? "#FF5F05" : "#C9C5BA"}"/>`;
      g += `<text x="${x + bw * 0.32}" y="${sy(v) - 4}" text-anchor="middle" style="fill:#1C1C1A">${fmtOut(o, it.v)}</text>`;
      g += `<text x="${x + bw * 0.32}" y="${H - B + 16}" text-anchor="middle">${esc(String(it.label).slice(-10))}</text>`;
    });
    if (s.n) g += `<line x1="${L}" x2="${W - R}" y1="${sy(s.mean)}" y2="${sy(s.mean)}" stroke="#13294B" stroke-width="2"/>`;
    g += `<line class="ax" x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}"/>`;
    return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Index by replicate">${g}</svg>`;
  }

  /* ------------------------------------------------------------ actions */
  // Files and results live only in this tab. Ask before a refresh, Back or close throws them away.
  window.addEventListener("beforeunload", (e) => {
    if (!S.files.length && !S.run && !S.batches.length) return;
    e.preventDefault(); e.returnValue = "";
  });
  let session = 0;  // changes when the walkthrough starts or ends, so late answers never land in the wrong session
  async function addFiles(list) {
    const own = session;
    const arr = [...list];
    if (!arr.length) return;
    const back = arr.filter((f) => /\.(json|zip)$/i.test(f.name));
    if (back.length) {
      if (arr.length > 1) { toast("Add one results file on its own. To see several downloads together, use Compare.", true); return; }
      return restoreResults(back[0]);
    }
    S.busy = true; if (!(window.Tour && Tour.active())) toast(`Reading ${arr.length} file${arr.length === 1 ? "" : "s"}…`);
    const payload = await Promise.all(arr.map(async (f) => ({ name: f.name, b64: await toB64(f) })));
    try {
      const r = await API("parse", { files: payload, test: S.test }, { xlsx: arr.some((f) => /\.xls[xm]$/i.test(f.name)) });
      if (own !== session) { API("forget", { ids: r.files.map((f) => f.id).filter(Boolean) }).catch(() => {}); return; }
      S.fileErrors = r.files.filter((f) => f.error);
      r.files.filter((f) => !f.error).forEach((f) => {
        if (!f.cols && !isHW()) { S.fileErrors.push({ name: f.name, error: "This is a Hamburg wheel-tracking file. Pick HWTT in step 1 to process it." }); API("forget", { ids: [f.id] }).catch(() => {}); return; }
        if (f.cols) f.cols.forEach((c) => { if (c.role === "ignore") c.unit = c.unit || null; });
        const twin = f.cols && S.files.find((x) => x.signature === f.signature);
        if (twin) { f.cols.forEach((c, k) => { const q = twin.cols[k]; c.role = q.role; c.unit = q.unit; c.unit_source = q.unit_source; }); f.all_rows = twin.all_rows; }
        S.files.push(f);
      });
      const tab = S.files.find((f) => f.signature);
      if (tab) S.active = S.active || tab.signature;
      sortIntoMixes(); await runChecks();
      if (own !== session) return;
      sortIntoMixes();
    } catch (e) { if (own !== session) return; toast(e.message, true); }
    S.busy = false; render();
  }
  // Bring an earlier download back: its test files, columns, mixes, names, dimensions, settings and exclusions.
  async function restoreResults(file) {
    const own = session;
    S.busy = true; toast(`Opening ${file.name}…`);
    try {
      const b64 = await toB64(file);
      const r = await API("restore", { b64 }, { xlsx: /\.zip$/i.test(file.name) || /\.xls[xm]"/i.test(await file.text()) });
      if (own !== session) { API("forget", { ids: r.files.map((f) => f.id) }).catch(() => {}); return; }
      flushForget();
      const before = { ...S, busy: false, batches: S.batches.slice() }, kept = !!S.run, replaced = !kept && S.files.length > 0;
      if (kept) { stash(); S.batches.push(snapBatch()); S.no = S.nextNo++; }  // processed mixes stay in Compare
      const first = r.mixes[0], d0 = first.details, dom = Object.keys(S.order).find((k) => S.order[k].includes(r.test));
      Object.assign(S, { test: r.test, domain: dom || S.domain, files: r.files, active: null, confirmed: {}, checks: {}, previewFile: null, preview: null, dims: {}, labels: {}, cond: {}, typed: [], wheels: [], hw: {},
        run: null, uid: null, manual: {}, reasons: {}, outlier: false, curveSel: "all", profSel: null, fileErrors: [], exported: false, example: null, keepOut: {}, ...NO_MIXES() });
      const def = defaultsFor(r.test); S.settings = Object.fromEntries(Object.keys(def).map((k) => [k, first.settings[k] == null ? def[k] : first.settings[k]]));
      S.temp = d0.temp == null ? "" : String(d0.temp); S.tempUnit = d0.temp_unit === "F" ? "F" : "C";
      S.batch = { ...S.batch, project: String(d0.project || ""), date: String(d0.date || "") };
      const entered = [];
      r.mixes.forEach((m) => {
        const mx = newMix(m.name, null), d = m.details;
        ["vma", "nmas", "binder", "pg"].forEach((k) => (mx[k] = String(d[k] == null ? "" : d[k]))); if (isHex(d.color)) mx.color = d.color;
        m.specimens.forEach((q) => {
          let id;
          if (q.typed_peak) { id = "t" + S.typedNo++; S.typed.push({ id, name: String(q.name), typed: true, peak: String(q.typed_peak.value == null ? "" : q.typed_peak.value), unit: q.typed_peak.unit || "kn" }); }
          else {
            const f = r.files[q.data], c = q.columns || {}; id = f.id;
            if (f.cols && c.roles) {
              f.cols.forEach((x) => { x.role = "ignore"; });
              Object.entries(c.roles).forEach(([role, i]) => { const x = f.cols.find((y) => y.index === +i); if (x) { x.role = role; x.unit = (c.units || {})[role] || null; x.unit_source = "user"; } });
              f.all_rows = !!c.all_rows; S.confirmed[f.signature] = true;
            }
          }
          S.mixOf[id] = mx.id; S.labels[id] = String(q.name); if (q.conditioned) S.cond[id] = true;
          entered.push([id, q]);
          if (q.included === false && q.reason !== "outlier rule") S.keepOut[id] = String(q.reason || "excluded by hand");
        });
      });
      let ind = false;
      entered.forEach(([id, q]) => {
        if (q.readings) S.dims[id] = q.readings;
        const row = dimRow(id), given = q.dimensions_given || {};
        spec().dims.forEach((x) => {
          if (x.derived) return;
          const w = row[x.key]; w.vals = Array.from({ length: x.readings || 1 }, (_, i) => String((w.vals || [])[i] == null ? "" : w.vals[i]));
          if (!q.readings && given[x.key] != null) { w.vals[0] = String(given[x.key]); w.ok = true; }
          if (w.vals.slice(1).some((v) => v !== "")) ind = true;
        });
        if (!q.readings && given.av != null) row.av.vals[0] = String(given.av);
      });
      S.dimMode = first.dim_mode === "ind" || ind ? "ind" : "avg";
      const tab = S.files.find((f) => f.signature); S.active = tab ? tab.signature : null;
      S.step = 2; S.seen = 3;
      await runChecks();
      if (own !== session) return;
      const n = specimens().length;
      toast(`${n} ${isTSR() ? "specimen" : isHW() ? "wheel" : "file"}${n === 1 ? "" : "s"} in ${usedMixes().length} mix${usedMixes().length === 1 ? "" : "es"} are back${replaced ? ". They replaced the files you had" : ""}.`, false,
        kept || replaced ? { label: "Undo", fn: () => { Object.assign(S, before); render(); } } : undefined);
      S.busy = false; render(); window.scrollTo(0, 0);
    } catch (e) { if (own !== session) return; S.busy = false; render(); toast(e.message, true); }
  }
  let forgetIds = [];
  function flushForget() {
    clearTimeout(flushForget._t);
    if (forgetIds.length) API("forget", { ids: forgetIds }).catch(() => {});
    forgetIds = [];
  }
  function removeFiles(ids) {
    if (!ids.length) return;
    flushForget();
    const snap = { files: S.files.slice(), checks: { ...S.checks }, dims: { ...S.dims }, labels: { ...S.labels }, confirmed: { ...S.confirmed }, cond: { ...S.cond },
      run: S.run, step: S.step, active: S.active, previewFile: S.previewFile, wheels: S.wheels.slice(), hw: { ...S.hw }, mixes: S.mixes.slice(), mixOf: { ...S.mixOf }, mixSel: S.mixSel, oneMix: S.oneMix };
    const gone = S.files.filter((f) => ids.includes(f.id));
    S.files = S.files.filter((f) => !ids.includes(f.id));
    ids.forEach((id) => { delete S.checks[id]; delete S.dims[id]; delete S.labels[id]; delete S.cond[id]; });
    const sigs = new Set(S.files.map((f) => f.signature));
    Object.keys(S.confirmed).forEach((g) => { if (!sigs.has(g)) delete S.confirmed[g]; });
    if (!sigs.has(S.active)) { const tab = S.files.find((f) => f.signature); S.active = tab ? tab.signature : null; }
    if (isHW()) S.wheels = S.wheels.filter((w) => !ids.includes(w.curve) && !ids.includes(w.log));
    ids.forEach((id) => delete S.mixOf[id]);
    { const u = new Set(usedMixes().map((m) => m.id)); S.mixes = S.mixes.filter((m) => u.has(m.id)); }
    S.preview = null;
    S.run = null;  // results no longer match the files
    if (!specimens().length && (S.step === 3 || S.step === 4)) S.step = 2;
    if (!S.run && S.step === 4) S.step = 2;
    forgetIds = ids.slice(); flushForget._t = setTimeout(flushForget, 9500);
    toast(gone.length === 1 ? `Removed ${gone[0].name}` : `Removed ${gone.length} files`, false, { label: "Undo", fn: () => {
      clearTimeout(flushForget._t); forgetIds = [];
      Object.assign(S, snap); S.preview = null; render(); if (S.step === 3) refreshPreview();
    } });
    render(); if (S.step === 3 && S.files.length) refreshPreview();
    if (isHW() && S.files.length) hwRefresh().then(() => { if (!specimens().length && (S.step === 3 || S.step === 4)) S.step = 2; render(); });
  }
  function toB64(file) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).split(",")[1] || "");
      fr.onerror = () => rej(fr.error);
      fr.readAsDataURL(file);
    });
  }
  // Two mixes per test. SCB and IDT sets are synthetic (tools/make_examples.py).
  const EXAMPLES = { hwtt: [["Mix A", 4, "", 64, ["L.txt", "L.log", "R.txt", "R.log"]], ["Mix B", 4, "", 64, ["L.txt", "L.log", "R.txt", "R.log"]]], tsr: [["Mix A", 6, "csv", 25, ["D1", "D2", "D3", "C1", "C2", "C3"]]], ifit: [["Mix A", 4], ["Mix B", 4]], idealct: [["Mix A", 4], ["Mix B", 4]], donut: [["Mix A", 4], ["Mix B", 4]], sltscb: [["Mix A", 4], ["Mix B", 4]], dct: [["Mix A", 3], ["Mix B", 4, "txt"]], scb: [["Mix A", 3, "csv", -24], ["Mix B", 3, "csv", -24]], idt: [["Mix A", 3, "csv", -24], ["Mix B", 3, "csv", -24]] };
  async function loadExamples(count) {
    const own = session, sets = EXAMPLES[S.test].slice(0, count || undefined);
    const want = sets.flatMap(([mix, n, ext = "csv", , ids]) => (ids || Array.from({ length: n }, (_, i) => `R${i + 1}`))  // TSR names: D dry, C conditioned
      .map((x) => ({ mix, x, cond: !!ids && x[0] === "C", name: `${S.test}_${mix.replace(/\s+/g, "")}_${x}` + (/\./.test(x) ? "" : "." + ext) })));
    try {
      const files = await Promise.all(want.map(async ({ name }) => {
        const r = await fetch(`examples/${name}?v=${VER}`);
        if (!r.ok) throw new Error(`Could not load ${name}`);
        return new File([await r.blob()], name);
      }));
      if (own !== session) return;
      Object.assign(S, NO_MIXES());
      S.files = []; S.confirmed = {}; S.checks = {}; S.dims = {}; S.labels = {}; S.cond = {}; S.typed = []; S.wheels = []; S.hw = {}; S.run = null;
      await addFiles(files);
      if (own !== session) return;
      const of = (id) => want.find((w) => w.name === (fileById(id) || {}).name) || {};
      if (isHW()) S.wheels.forEach((w) => { S.labels[w.curve] = `${of(w.curve).mix} · ${w.wheel === "right" ? "Right" : "Left"}`; });
      else S.files.forEach((f) => { const w = of(f.id); S.labels[f.id] = `${w.mix} · ${w.x}`; if (w.cond && isTSR()) S.cond[f.id] = true; });
      if (!S.batch.project) S.batch.project = "Example project";
      const tempC = sets[0][3];
      if (tempC != null) S.temp = (S.tempUnit === "F" ? tempC * 9 / 5 + 32 : tempC).toFixed(1); // the published test temperature
      S.example = { test: S.test };
      render();
    } catch (e) { toast(e.message, true); }
  }
  function mappingOf(f) {
    const roles = {}, units = {};
    f.cols.forEach((c) => { if (c.role !== "ignore") { roles[c.role] = c.index; units[c.role] = c.unit; } });
    return f.all_rows ? { roles, units, all_rows: true } : { roles, units };
  }
  // HWTT: group the files into wheels, then read each wheel's length, end of test and water temperature.
  async function hwRefresh() {
    try {
      const g = await API("hwtt_group", { ids: S.files.map((f) => f.id) });
      S.wheels = g.wheels; sortIntoMixes();
      const r = await API("hwtt_check", { settings: S.settings, files: specimens().map((w) => { const file = fileById(w.id); return { id: w.id, log: w.log, ...(file && file.cols ? mappingOf(file) : {}) }; }) });
      S.hw = {}; r.files.forEach((c) => (S.hw[c.id] = c));
    } catch (e) { S.hw = {}; toast(e.message, true); }
  }
  async function runChecks(ids) {
    if (isHW()) return hwRefresh();
    const fs = S.files.filter((f) => !ids || ids.includes(f.id));
    fs.forEach((f) => delete S.checks[f.id]);
    try {
      const r = await API("check", { test: S.test, settings: S.settings, files: fs.map((f) => ({ id: f.id, ...mappingOf(f) })) });
      r.files.forEach((c) => (S.checks[c.id] = c));
    } catch (e) { fs.forEach((f) => (S.checks[f.id] = { error: e.message })); }
  }
  function setRole(sig, idx, role) {
    S.files.filter((f) => f.signature === sig).forEach((f) => {
      const c = f.cols.find((x) => x.index === idx);
      if (role !== "ignore") f.cols.forEach((x) => { if (x.role === role && x.index !== idx) x.role = "ignore"; });
      c.role = role;
      const k = unitKind(role);
      if (isHW()) { if (k && !UNITS[k].some(([v]) => v === c.unit)) { c.unit = UNITS[k][0][0]; c.unit_source = "guess"; } }
      else { c.unit = k ? c.unit : null; if (c.unit_source !== "user" || !k || !UNITS[k].some(([v]) => v === c.unit)) c.unit_source = null; }
    });
    S.confirmed[sig] = false;
  }
  // Units that the user has not picked: read from the file, else worked out from the values and the loading rate.
  async function autoUnits(sig) {
    const fs = S.files.filter((f) => f.signature === sig); if (!fs.length) return;
    const f = sheetFile(fs), roles = mappingOf(f).roles, fixed = {};
    f.cols.forEach((c) => { if (c.role !== "ignore" && c.unit_source === "user") fixed[c.role] = c.unit; });
    let got = {};
    try { got = (await API("autounits", { test: S.test, id: f.id, roles, fixed })).units; } catch (e) { /* the defaults below apply */ }
    fs.forEach((x) => x.cols.forEach((c) => {
      const k = unitKind(c.role), g = got[c.role];
      if (!k) { c.unit = null; return; }
      if (g) { c.unit = g.unit; c.unit_source = g.source; } else if (!UNITS[k].some(([v]) => v === c.unit)) { c.unit = UNITS[k][0][0]; c.unit_source = "guess"; }
    }));
  }
  function filePayload(f) {
    if (isHW()) {
      const file = fileById(f.id), m = file && file.cols ? mappingOf(file) : {};
      return { id: f.id, log: f.log || null, ...m, dims: dimsFor(f.id), label: label(f) };
    }
    if (f.typed) return { id: f.id, typed: true, peak: String(f.peak).replace(",", "."), peak_unit: f.unit, dims: dimsFor(f.id), label: label(f) };
    return { id: f.id, ...mappingOf(f), dims: dimsFor(f.id), label: label(f) };
  }
  let pvTimer;
  function refreshPreview(delay = 0) {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(async () => {
      const list = isHW() ? specimens() : S.files;
      if (S.step !== 3 || !list.length) return;
      const f = list.find((x) => x.id === S.previewFile) || list[0];
      S.previewFile = f.id; S.previewBusy = true;
      const token = (refreshPreview.t = (refreshPreview.t || 0) + 1);
      try {
        const r = await API("preview", { test: S.test, settings: S.settings, file: filePayload(f) });
        if (token !== refreshPreview.t) return;
        S.preview = r;
      } catch (e) { S.preview = { error: e.message }; }
      S.previewBusy = false;
      if (S.step === 3) softRender();
    }, delay);
  }
  async function doRun() {
    const own = session;
    S.busy = true; render();
    const got = [];
    try {
      const old = runIds();
      for (const m of usedMixes()) got.push([m, await API("run", { test: S.test, settings: S.settings, files: inMix(m).map(filePayload) })]);
      if (own !== session) { API("forget", { runs: got.map(([, r]) => r.run) }).catch(() => {}); return; }
      if (old.length) API("forget", { runs: old }).catch(() => {});
      S.mixRuns = {}; got.forEach(([m, r]) => (S.mixRuns[m.id] = { uid: Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 6), run: r, manual: Object.fromEntries(r.replicates.filter((q) => (S.keepOut || {})[q.id]).map((q) => [q.id, false])), reasons: Object.fromEntries(r.replicates.filter((q) => (S.keepOut || {})[q.id]).map((q) => [q.id, S.keepOut[q.id]])), outlier: false, curveSel: "all", profSel: null }));
      S.run = null; S.exported = false;
      showMix((got.find(([m]) => m.id === S.mixSel) || got[0])[0].id);
      S.busy = false; S.step = 4; S.seen = 4; render(); if (!frozen) window.scrollTo(0, 0);
    } catch (e) { API("forget", { runs: got.map(([, r]) => r.run) }).catch(() => {}); if (own !== session) return; S.busy = false; render(); toast(e.message, true); }
  }
  function saveFile(r, type) {
    const bin = atob(r.b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([u8], { type }));
    const a = document.createElement("a"); a.href = url; a.download = r.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast("Saved " + r.name);
  }
  async function doExport(one) {
    const views = mixViews().filter((v) => (!one || v.mix.id === S.mixSel) && v.run.replicates.some((r) => !r.error));
    if (!views.length) { toast("No specimen could be processed, so there is nothing to export.", true); return; }
    S.busy = true; render();
    try {
      const r = await API("export", {
        options: S.exp,
        mixes: views.map((v) => { const { inc, why } = included(v); return { run: v.run.run, included: inc, reasons: why, uid: v.uid, dim_mode: S.dimMode, readings: v.run.replicates.map((q) => S.dims[q.id] || null), batch: { ...batchOf(v.mix), temp: S.temp, temp_unit: S.tempUnit } }; }),
      });
      saveFile(r, "application/zip"); S.exported = true;
    } catch (e) { toast(e.message, true); }
    S.busy = false; render();
  }
  function pasteDialog() {
    const dlg = document.getElementById("dialog");
    const sp = spec();
    const cols = sp.dims.filter((d) => !d.derived).map((d) => d.label).concat(["Air voids (optional)"]);
    dlg.innerHTML = `<form method="dialog" class="stack"><h3>Paste dimensions</h3>
      <p class="small muted">One row per specimen, in the order shown (${specimens().map((f) => esc(label(f))).join(", ")}). Columns: ${cols.map(esc).join(", ")}. Averaged values only.</p>
      <textarea id="pastebox" placeholder="50.2\t150.1\t15.0"></textarea>
      <div class="row"><span class="spacer"></span><button class="btn" value="cancel">Cancel</button><button class="btn primary" value="ok" id="pasteok">Fill table</button></div></form>`;
    dlg.showModal();
    dlg.onclose = () => {
      if (dlg.returnValue !== "ok") return;
      const lines = document.getElementById("pastebox").value.trim().split(/\r?\n/).filter((l) => l.trim());
      const keys = sp.dims.filter((d) => !d.derived).map((d) => d.key);
      S.dimMode = "avg";
      lines.forEach((ln, i) => {
        const f = specimens()[i]; if (!f) return;
        const cells = ln.split(/\t|;|,(?=\s*\d)/).map((x) => x.trim());
        keys.forEach((k, j) => { if (cells[j] && isFinite(parseFloat(cells[j]))) { const r = dimRow(f.id)[k]; r.vals[0] = cells[j]; r.ok = true; } });
        if (cells[keys.length] && isFinite(parseFloat(cells[keys.length]))) dimRow(f.id).av.vals[0] = cells[keys.length];
      });
      render(); refreshPreview(50);
    };
  }

  /* ------------------------------------------------------------ events */
  app.addEventListener("keydown", (e) => {
    const t = e.target.closest(".tzone");
    if (!t) return;
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (step == null && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = DOMAINS.findIndex((d) => d[0] === S.domain);
    const j = e.key === "Home" ? 0 : e.key === "End" ? DOMAINS.length - 1 : Math.min(DOMAINS.length - 1, Math.max(0, i + step));
    setDomain(DOMAINS[j][0]); render();
    const n = app.querySelector(`.tzone[data-d="${DOMAINS[j][0]}"]`); if (n) n.focus();
  });
  app.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act],[data-go]");
    if (!t || t.disabled) return;
    if (t.dataset.go) return go(+t.dataset.go);
    const a = t.dataset.act;
    if (a === "domain") { setDomain(t.dataset.d); render(); }
    else if (a === "pick") { if (S.test !== t.dataset.k) { S.test = t.dataset.k; resetForTest(); } go(2); }
    else if (a === "tunit") {
      const u = t.dataset.u, v = parseFloat(S.temp);
      if (u !== S.tempUnit && isFinite(v)) S.temp = (u === "F" ? v * 9 / 5 + 32 : (v - 32) * 5 / 9).toFixed(1);
      S.tempUnit = u; render();
    }
    else if (a === "examples") loadExamples();
    else if (a === "group") { S.active = t.dataset.sig; render(); }
    else if (a === "gconfirm") { S.active = t.dataset.sig; render(); const m = app.querySelector('[data-act="confirm"]'); if (m) document.getElementById("mapcard").scrollIntoView({ block: "start" }); }
    else if (a === "rmfile") { e.stopPropagation(); removeFiles([t.dataset.id]); }
    else if (a === "rmwheel") { const w = S.wheels.find((x) => x.curve === t.dataset.id); removeFiles([t.dataset.id, w && w.log].filter((x, i, arr) => x && arr.indexOf(x) === i)); }
    else if (a === "showtemp") { S.showTemp = !S.showTemp; render(); }
    else if (a === "prof") { S.profSel = t.dataset.id; render(); }
    else if (a === "rmall") removeFiles(S.files.map((f) => f.id));
    else if (a === "newbatch") newBatch();
    else if (a === "lastbatch") backToLast();
    else if (a === "openbatch") openBatch(+t.dataset.i, t.dataset.mix);
    else if (a === "rmbatch") removeBatch(+t.dataset.i, t.dataset.mix);
    else if (a === "usehint") {
      const sig = t.dataset.sig, i = +t.dataset.i, fs = S.files.filter((f) => f.signature === sig);
      fs.forEach((f) => { const c = f.cols.find((x) => x.index === i); c.unit = t.dataset.u; c.unit_source = "user"; });
      S.confirmed[sig] = false; S.run = null; render(); runChecks(fs.map((f) => f.id)).then(render);
    }
    else if (a === "confirm") {
      S.confirmed[t.dataset.sig] = true;
      const next = groups().find(([g]) => !S.confirmed[g]);  // go straight to the next format
      if (next) S.active = next[0];
      render();
      if (next) document.getElementById("mapcard").scrollIntoView({ block: "start" });
    }
    else if (a === "showhold") { S.showHold = !S.showHold; render(); }
    else if (a === "allrows") {
      const fs = S.files.filter((f) => f.signature === S.active);
      fs.forEach((f) => { f.all_rows = t.dataset.v === "1"; });
      S.confirmed[S.active] = false; S.run = null; render(); runChecks(fs.map((f) => f.id)).then(render);
    }
    else if (a === "pfile") { S.previewFile = t.dataset.id; render(); }
    else if (a === "mode") { S.settings.mode = t.dataset.v; render(); refreshPreview(); }
    else if (a === "poisson") { S.settings.poisson = t.dataset.v; render(); refreshPreview(); }
    else if (a === "mix") { S.settings.mix = t.dataset.v; render(); refreshPreview(); }
    else if (a === "resetset") { S.settings = defaultsFor(S.test); render(); refreshPreview(); runChecks().then(() => S.step === 2 && render()); }
    else if (a === "pv") { S.previewFile = t.dataset.id; S.preview = null; render(); refreshPreview(); }
    else if (a === "dimmode") { S.dimMode = t.dataset.v; render(); }
    else if (a === "acceptrow") { acceptDefaults(t.dataset.id); render(); refreshPreview(50); }
    else if (a === "acceptall") { specimens().forEach((f) => acceptDefaults(f.id)); render(); refreshPreview(50); }
    else if (a === "paste") pasteDialog();
    else if (a === "run") doRun();
    else if (a === "curve") { S.curveSel = t.dataset.id; render(); }
    else if (a === "efmt") { S.exp.format = t.dataset.v; render(); }
    else if (a === "export") doExport();
    else if (a === "export1") doExport(true);
    else if (a === "cmpexport") exportCompare();
    else if (a === "cmptest") { S.cmpTest = t.dataset.t; render(); }
    else if (a === "rmadded") { const was = S.added.slice(); S.added = S.added.filter((v) => v.uid !== t.dataset.uid); render(); toast("Removed from the comparison", false, { label: "Undo", fn: () => { S.added = was; render(); } }); }
    else if (a === "showmix") { const y = t.closest(".mixtabs") ? scrollY : 0; showMix(t.dataset.id); S.step = 4; render(); scrollTo(0, y); }
    else if (a === "pickfile") { const id = t.dataset.id; S.picked = S.picked.includes(id) ? S.picked.filter((x) => x !== id) : [...S.picked, id]; render(); const n = [...app.querySelectorAll('[data-act="pickfile"]')].find((x) => x.dataset.id === id); if (n) n.focus({ preventScroll: true }); }
    else if (a === "unpick") { S.picked = []; render(); }
    else if (a === "moveto") moveTo(S.picked.slice(), t.dataset.id);
    else if (a === "addmix") { const m = newMix(); render(); const n = app.querySelector(`[data-mixname="${m.id}"]`); if (n) n.focus(); }
    else if (a === "rmmix") { S.mixes = S.mixes.filter((m) => m.id !== t.dataset.id); render(); }
    else if (a === "onemix") { const m = usedMixes()[0] || S.mixes[0]; S.oneMix = true; S.picked = []; m.key = null; S.mixes = [m]; rawSpecimens().forEach((f) => (S.mixOf[f.id] = m.id)); S.run = null; render(); }
    else if (a === "sortmix") { S.picked = []; S.run = null; S.mixes.forEach((m) => { if (!m.key) m.gone = true; }); S.mixes = S.mixes.filter((m) => !m.gone); sortIntoMixes(true); render(); }
    else if (a === "addtyped") { const id = "t" + S.typedNo++; S.typed.push({ id, name: `Typed ${S.typed.length + 1}`, typed: true, peak: "", unit: "kn" }); sortIntoMixes(); render(); const n = app.querySelector(`[data-peak="${id}"]`); if (n) n.focus(); }
    else if (a === "rmtyped") { S.typed = S.typed.filter((p) => p.id !== t.dataset.id); delete S.cond[t.dataset.id]; delete S.dims[t.dataset.id]; delete S.mixOf[t.dataset.id]; S.run = null; if (!specimens().length && S.step > 2) S.step = 2; render(); }
    else if (a === "punit") { const p = S.typed.find((x) => x.id === t.dataset.id); if (p) p.unit = t.dataset.v; render(); }
    else if (a === "tsrstd") { S.settings.tsr_std = t.dataset.v; render(); }
    else if (a === "condmode") { S.settings.cond = t.dataset.v; render(); if (t.dataset.v === "other") { const n = app.querySelector('[data-set="cond_text"]'); if (n) n.focus(); } }
  });
  app.addEventListener("keydown", (e) => {
    const t = e.target.closest('[data-act="group"]');
    if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); t.click(); }
  });
  function acceptDefaults(fid) {
    const row = dimRow(fid);
    spec().dims.forEach((d) => { if (!d.derived) row[d.key].ok = true; });
  }
  function resetForTest() {
    S.settings = defaultsFor(S.test); S.dims = {}; S.preview = null; S.run = null;
    if (S.files.length) runChecks().then(() => S.step === 2 && render());
  }
  app.addEventListener("change", async (e) => {
    const t = e.target;
    const a = t.dataset.act;
    if (a === "role" || a === "unit") {
      const sig = S.active, idx = +t.dataset.i;
      const fs = S.files.filter((f) => f.signature === sig), at = `[data-act="${a}"][data-i="${idx}"]`, x = scrollY;
      if (a === "role") setRole(sig, idx, t.value);
      else fs.forEach((f) => { const c = f.cols.find((x) => x.index === idx); if (t.value === "auto") c.unit_source = null; else { c.unit = t.value; c.unit_source = "user"; } });
      S.confirmed[sig] = false; S.run = null;
      const back = () => { const wrap = app.querySelector(".sheetwrap"), l = wrap ? wrap.scrollLeft : 0; render(); const w2 = app.querySelector(".sheetwrap"); if (w2) w2.scrollLeft = l; const n = app.querySelector("#mapcard " + at); if (n) n.focus({ preventScroll: true }); scrollTo(0, x); };
      if (!isHW()) await autoUnits(sig);
      back(); await runChecks(fs.map((f) => f.id)); back();
    } else if (a === "inc") {
      S.manual[t.dataset.id] = t.checked ? undefined : false;
      if (!t.checked && !S.reasons[t.dataset.id]) S.reasons[t.dataset.id] = "excluded by hand";
      render();
    } else if (a === "condchk") { S.cond[t.dataset.id] = t.checked; render(); if (S.step === 3) refreshPreview(50); }
    else if (a === "cracked") { dimRow(t.dataset.id).cracked = t.checked; }
    else if (a === "outlier") { S.outlier = t.checked; render(); }
    else if (a === "eexcl") { S.exp.include_excluded = t.checked; }
    else if (t.dataset.set === "cond_text") { S.settings.cond_text = t.value; softRender(); }
    else if (t.dataset.set) {
      const k = t.dataset.set;
      if (t.type === "checkbox") S.settings[k] = t.checked;
      else if (k === "temp_set" && t.value.trim() === "") S.settings.temp_set = "";
      else { const v = parseFloat(t.value.replace(",", ".")); if (isFinite(v) && (v > 0 || (v >= 0 && !isHW()))) S.settings[k] = v; else { toast(isHW() ? "Enter a number." : "Enter a load in kN.", true); } }
      softRender(); refreshPreview();
      if (["start_load", "end_load", "tare", "temp_set"].includes(k)) runChecks().then(() => render());
    } else if (a === "cmpref") { S.cmpRef = t.value; render(); }
    else if (a === "cmpkey") { S.cmpKey = t.value; render(); }
    else if (t.dataset.cmpname || t.dataset.cmpcolor) softRender();
    else if (t.id === "cmpinput") { const l = [...t.files]; t.value = ""; await addResults(l); }
    else if (t.id === "fileinput") { await addFiles(t.files); t.value = ""; }
    else if (t.dataset.dim || t.dataset.av || t.dataset.lig || t.dataset.label || t.dataset.ext) { softRender(); refreshPreview(50); }
    else if (t.dataset.peak) { const g = app.querySelector(".guide"); if (g) g.outerHTML = guide(); }  // no full render, so a click on the unit buttons still lands
  });
  let tempTimer = null;
  app.addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "temp" || t.id === "temp2") {
      S.temp = t.value;
      if (t.id === "temp") {
        moveMarker();
        clearTimeout(tempTimer);
        tempTimer = setTimeout(() => {
          const d = clearDomain(tempC());
          if (!d || d === S.domain || S.step !== 1) return;
          const pos = t.selectionStart;
          setDomain(d, true); render();
          const n = app.querySelector("#temp"); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
        }, 450);
      }
      return;
    }
    if (t.dataset.batch) { S.batch[t.dataset.batch] = t.value; return; }
    if (t.dataset.cmpcolor) { const v = cmpAll().find((x) => x.uid === t.dataset.cmpcolor); if (v && isHex(t.value)) v.mix.color = t.value; return; }
    if (t.dataset.cmpname) { const v = cmpAll().find((x) => x.uid === t.dataset.cmpname); if (v) v.mix.name = t.value; return; }
    if (t.dataset.mixname) { const m = S.mixes.find((x) => x.id === t.dataset.mixname); if (m) m.name = t.value; return; }
    if (t.dataset.mixinfo) { const m = S.mixes.find((x) => x.id === t.dataset.mixinfo); if (m) m[t.dataset.k] = t.value; return; }
    if (t.dataset.label) { S.labels[t.dataset.label] = t.value; return; }
    if (t.dataset.av) { dimRow(t.dataset.av).av.vals[0] = t.value; return; }
    if (t.dataset.ext) { dimRow(t.dataset.ext).x[t.dataset.k] = t.value; return; }
    if (t.dataset.set === "cond_text") { S.settings.cond_text = t.value; return; }
    if (t.dataset.peak) {
      const p = S.typed.find((x) => x.id === t.dataset.peak); if (!p) return;
      p.peak = t.value; S.run = null;
      t.classList.toggle("bad", t.value !== "" && !typedOk(p));
      renderSteps();
      const c = app.querySelector('.foot .primary[data-go="3"]'); if (c) c.disabled = !canGo(3);
      return;
    }
    if (t.dataset.lig) { dimRow(t.dataset.lig).lig_override = t.value; return; }
    if (t.dataset.dim) {
      const r = dimRow(t.dataset.dim)[t.dataset.k];
      r.vals[+t.dataset.i] = t.value;
      t.classList.remove("pending");
      const v = parseFloat(t.value);
      t.classList.toggle("bad", t.value !== "" && !(isFinite(v) && v > 0));
      if (t.value !== "") r.ok = true;
      const run = app.querySelector('.run[data-act="run"]');
      if (run && !S.busy) run.disabled = !specimens().every((f) => dimsReady(f.id));
      renderSteps();
    }
  });
  stepsNav.addEventListener("click", (e) => {
    if (e.target.closest('[data-act="clearfiles"]')) { removeFiles(S.files.map((f) => f.id)); return; }
    const t = e.target.closest("[data-go]"); if (t && !t.disabled) go(+t.dataset.go);
  });
  // move files between mixes by dragging
  let dragIds = null;
  const mixTarget = (e) => (dragIds ? e.target.closest(".mixrow") : null);
  const unmark = () => app.querySelectorAll(".mixrow.over").forEach((x) => x.classList.remove("over"));
  app.addEventListener("dragstart", (e) => {
    const c = e.target.closest && e.target.closest(".mchip"); if (!c) return;
    const id = c.dataset.chip; dragIds = S.picked.includes(id) ? S.picked.slice() : [id];
    e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "");
    app.querySelectorAll(".mchip").forEach((x) => x.classList.toggle("moving", dragIds.includes(x.dataset.chip)));
    const box = document.getElementById("mixcard"); if (box) box.classList.add("dragging");
  });
  app.addEventListener("dragover", (e) => { const m = mixTarget(e); if (!dragIds) return; if (!m) { unmark(); return; } e.preventDefault(); if (!m.classList.contains("over")) { unmark(); m.classList.add("over"); } });
  app.addEventListener("drop", (e) => { const m = mixTarget(e); if (!m) return; e.preventDefault(); const ids = dragIds; dragIds = null; moveTo(ids, m.dataset.mix); });
  app.addEventListener("dragend", () => { dragIds = null; unmark(); app.querySelectorAll(".mchip.moving").forEach((x) => x.classList.remove("moving")); const box = document.getElementById("mixcard"); if (box) box.classList.remove("dragging"); });
  // drop files from the computer
  app.addEventListener("dragover", (e) => { const d = !dragIds && e.target.closest("#drop,#cmpdrop"); if (d) { e.preventDefault(); d.classList.add("over"); } });
  app.addEventListener("dragleave", (e) => { const d = e.target.closest("#drop,#cmpdrop"); if (d) d.classList.remove("over"); });
  app.addEventListener("drop", (e) => { const d = e.target.closest("#drop,#cmpdrop"); if (d && e.dataTransfer.files.length) { e.preventDefault(); d.classList.remove("over"); (d.id === "cmpdrop" ? addResults : addFiles)(e.dataTransfer.files); } });

  /* ------------------------------------------------------------ boot */
  /* ------------------------------------------------------------ walkthrough */
  // Runs on a separate, empty session with the I-FIT example files. The user's own work is put back at the end.
  const TOUR_KEY = "mta.guide";
  function startTour() {
    if (!window.Tour || !S.specs || Tour.active()) return;
    if (S.busy) { toast("Wait for the current step to finish, then open the guide."); return; }
    const kept = { ...S }, y = scrollY;
    session++;
    Object.assign(S, {
      step: 1, seen: 1, domain: "service", test: "ifit", temp: "25.0", tempUnit: "C", files: [], active: null, confirmed: {}, checks: {}, previewFile: null,
      settings: defaultsFor("ifit"), dimMode: "avg", dims: {}, labels: {}, cond: {}, typed: [], batch: { project: "", mix: "", date: S.batch.date, vma: "", nmas: "", binder: "", pg: "" },
      preview: null, previewBusy: false, run: null, manual: {}, reasons: {}, outlier: false, curveSel: "all", exp: { format: "xlsx", include_excluded: true },
      no: 1, nextNo: 2, exported: false, batches: [], wheels: [], hw: {}, showTemp: false, showHold: false, profSel: null, fileErrors: [], example: null, uid: null, added: [], ...NO_MIXES(),
    });
    const at = (n) => { S.step = n; S.seen = Math.max(S.seen, n); render(); };
    const confirmAll = (v) => groups().forEach(([sig]) => (S.confirmed[sig] = v));
    Tour.start([
      { title: "Pick your test", text: "Click the test you ran. The upload page opens right away.", next: "Next: Files",
        enter: () => at(1), target: () => app.querySelector('.tcard[aria-current="true"]') },
      { title: "Add your files", text: "One file per specimen. Add several mixes at once and the tool sorts them. This tour uses one mix.", next: "Next: Columns", busy: "Loading four example files.",
        enter: async () => { if (!S.files.length) { await loadExamples(1); if (!S.files.length) throw new Error("The example files did not load. Check your connection and try again."); } confirmAll(false); at(2); },
        target: () => document.getElementById("drop") && document.getElementById("drop").closest(".card") },
      { title: "Check the columns", text: "These are the first rows of the file. If the curve looks like your test, confirm.", next: "Next: Process",
        enter: () => at(2), target: () => document.getElementById("mapcard") },
      { title: "Enter the dimensions", text: "Type them, or accept the defaults. Then run the analysis.", next: "Next: Results",
        enter: () => { confirmAll(true); S.dims = {}; S.run = null; at(3); refreshPreview(50); }, target: () => document.getElementById("dimcard") },
      { title: "Read your results", text: "Averages are on top. Every specimen and the report are below.", next: "Use my files", busy: "Running the analysis. The first run takes a few seconds.",
        enter: async () => { specimens().forEach((f) => acceptDefaults(f.id)); if (!S.run) await doRun(); if (!S.run) throw new Error("The example did not run. Reload the page and try again."); at(4); },
        target: () => app.querySelector(".tiles") },
    ], {
      hold: (on, quiet) => { frozen = on; if (!on && !quiet) render(); },
      onEnd: () => {
        Tour.mark(TOUR_KEY); session++;
        clearTimeout(pvTimer); refreshPreview.t = (refreshPreview.t || 0) + 1;
        const ids = S.files.map((f) => f.id), runs = runIds();
        if (ids.length) API("forget", { ids, runs }).catch(() => {});
        Object.keys(S).forEach((k) => { if (!(k in kept)) delete S[k]; });
        Object.assign(S, kept); document.getElementById("toast").className = "toast";
        render(); scrollTo(0, y); if (S.step === 3) refreshPreview();
      },
    });
  }
  document.getElementById("guidebtn").addEventListener("click", startTour);

  (async function boot() {
    try {
      const r = await API("tests");
      if (VER && r.build !== VER) {
        // the browser kept an older engine or page from its cache: half old, half new gives odd results
        app.innerHTML = `<div class="boot"><h1>Mix Test Analyzer</h1><p class="err">The tool was updated and your browser still has part of the old version.</p><p>Reload the page without the cache: Ctrl+Shift+R (Windows) or Cmd+Shift+R (Mac).</p></div>`;
        return;
      }
      S.specs = r.tests; S.order = r.order; S.soon = r.soon || {}; S.short = r.short || {}; S.tsrExtras = r.tsr_extras || []; S.tsrCond = r.tsr_cond || {};
      S.settings = defaultsFor(S.test);
      render();
      if (window.Tour && (/[?&]guide=1/.test(location.search) || !Tour.seen(TOUR_KEY))) startTour();
    } catch (e) {
      app.innerHTML = `<div class="boot"><h1>Mix Test Analyzer</h1><p class="err">${esc(e.message)}</p><p>Reload the page to try again.</p></div>`;
    }
  })();

  /* ------------------------------------------------------------ help notes */
  const tipEl = document.createElement("div");
  tipEl.className = "tip"; tipEl.setAttribute("role", "tooltip");
  document.body.appendChild(tipEl);
  let tipFor = null;
  function showTip(el) {
    tipFor = el; tipEl.textContent = el.dataset.tip; tipEl.classList.add("on");
    const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    let x = r.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(x, innerWidth - w - 8));
    let y = r.bottom + 8; if (y + h > innerHeight - 8) y = r.top - h - 8;
    tipEl.style.left = x + "px"; tipEl.style.top = y + "px";
  }
  function hideTip() { tipFor = null; tipEl.classList.remove("on"); }
  document.addEventListener("mouseover", (e) => { const h = e.target.closest(".hlp"); if (h) showTip(h); });
  document.addEventListener("mouseout", (e) => { if (e.target.closest(".hlp") && tipFor && !tipFor.contains(e.relatedTarget) && document.activeElement !== tipFor) hideTip(); });
  document.addEventListener("focusin", (e) => { const h = e.target.closest(".hlp"); if (h) showTip(h); });
  document.addEventListener("focusout", (e) => { if (e.target.closest(".hlp")) hideTip(); });
  document.addEventListener("click", (e) => { const h = e.target.closest(".hlp"); if (h) { e.preventDefault(); showTip(h); } else if (tipFor) hideTip(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && tipFor) hideTip(); });
  addEventListener("scroll", hideTip, { passive: true });
})();
