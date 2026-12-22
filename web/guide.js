/* Quick guide: a pop-up with pictures of the tool, one per step.
   Shared by the Mix Test Analyzer and Bailey Design Trials. The pictures are made ahead of time by
   tools/make_guide.py, so the guide opens at once and never waits for the calculation engine.
   Guide.open(steps, { key, label, done }). A step is { title, text, alt }. Pictures: guide/<n>-wide.webp and guide/<n>-tall.webp */
(function () {
  "use strict";
  const src = document.currentScript.src, base = src.replace(/[^/]*$/, "") + "guide/", ver = (src.match(/\?.*$/) || [""])[0];
  const wide = (n) => `${base}${n}-wide.webp${ver}`, tall = (n) => `${base}${n}-tall.webp${ver}`;
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const button = (cls, txt) => { const b = el("button", cls, txt); b.type = "button"; return b; };
  let dlg = null;

  function preload(count) {
    const phone = matchMedia("(max-width: 719px)").matches;
    for (let n = 1; n <= count; n++) new Image().src = (phone ? tall : wide)(n);
  }

  function open(steps, opt) {
    if (dlg) return;
    let i = 0;
    const d = dlg = el("dialog", "guide-pop"); d.setAttribute("aria-labelledby", "guide-t");
    const top = el("div", "guide-top"), count = el("span"), close = button("guide-x", "Close");
    top.append(count, close);
    const pics = el("div", "guide-pics");
    // every picture is in place from the start, so a step is one clean cut
    const all = steps.map((s, k) => {
      const p = el("picture"), so = el("source"), im = el("img");
      so.media = "(max-width: 719px)"; so.srcset = tall(k + 1); im.alt = s.alt || s.title; im.src = wide(k + 1); im.draggable = false;
      p.append(so, im); pics.append(p); return p;
    });
    const say = el("div", "guide-say"), h = el("h2"), t = el("p"); h.id = "guide-t"; say.setAttribute("aria-live", "polite"); say.append(h, t);
    const row = el("div", "guide-row"), dots = el("span", "guide-dots"), back = button("guide-btn", "Back"), next = button("guide-btn go");
    dots.append(...steps.map((s, k) => { const b = button("", ""); b.setAttribute("aria-label", `Step ${k + 1}: ${s.title}`); b.onclick = () => show(k); return b; }));
    row.append(dots, back, next); d.append(top, pics, say, row);
    function show(n) {
      i = Math.max(0, Math.min(steps.length - 1, n));
      all.forEach((p, k) => (p.hidden = k !== i));
      [...dots.children].forEach((b, k) => { b.className = k === i ? "now" : ""; if (k === i) b.setAttribute("aria-current", "step"); else b.removeAttribute("aria-current"); });
      count.textContent = `${opt.label}: Step ${i + 1} of ${steps.length}`;
      h.textContent = steps[i].title; t.textContent = steps[i].text;
      back.disabled = i === 0; next.textContent = i === steps.length - 1 ? opt.done || "Start" : "Next";
    }
    close.onclick = () => d.close(); back.onclick = () => { show(i - 1); if (back.disabled) next.focus(); };
    next.onclick = () => (i === steps.length - 1 ? d.close() : show(i + 1));
    d.addEventListener("keydown", (e) => { if (e.key === "ArrowRight") show(i + 1); else if (e.key === "ArrowLeft") show(i - 1); });
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });   // the dimmed page around it
    let x0 = null; pics.addEventListener("touchstart", (e) => { x0 = e.changedTouches[0].clientX; }, { passive: true });
    pics.addEventListener("touchend", (e) => { const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 45) show(i + (dx < 0 ? 1 : -1)); }, { passive: true });
    d.addEventListener("close", () => { mark(opt.key); d.remove(); dlg = null; });
    show(0); document.body.append(d); d.showModal(); next.focus();
  }
  function seen(key) { try { return localStorage.getItem(key) === "1"; } catch (e) { return true; } }   // no storage: do not open it on every visit
  function mark(key) { try { localStorage.setItem(key, "1"); } catch (e) { /* private window */ } }
  window.Guide = { open, seen, preload };
})();
