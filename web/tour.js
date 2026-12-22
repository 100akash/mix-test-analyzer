/* Walkthrough: dims the page, frames one part of it and says what to do there.
   Shared by the Mix Test Analyzer and Bailey Design Trials.
   Tour.start(steps, { label, onEnd, hold }). hold(true) asks the page to stop redrawing, hold(false) to redraw once. A step is { target, title, text, next, busy, enter }.
   enter() puts the page in the right state and may be async. target() returns the element to frame. */
(function () {
  "use strict";
  let T = null;
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const phone = () => innerWidth < 720;

  function build(label) {
    const block = el("div", "tour-block"), hole = el("div", "tour-hole"), box = el("div", "tour-box");
    box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-labelledby", "tour-t"); box.setAttribute("aria-describedby", "tour-p");
    const top = el("div", "tour-top"), count = el("span"), skip = el("button", "tour-skip", "Skip"); skip.type = "button";
    top.append(count, skip);
    const h = el("h2", "tour-title"); h.id = "tour-t";
    const p = el("p", "tour-text"); p.id = "tour-p"; p.setAttribute("aria-live", "polite");
    const row = el("div", "tour-row"), dots = el("span", "tour-dots"), back = el("button", "tour-btn", "Back"), next = el("button", "tour-btn go");
    dots.setAttribute("aria-hidden", "true"); back.type = next.type = "button";
    row.append(dots, back, next); box.append(top, h, p, row, el("span", "tour-arrow"));
    document.body.append(block, hole, box);
    skip.onclick = () => end(false); back.onclick = () => show(T.i - 1); next.onclick = () => (T.i + 1 < T.steps.length && !T.failed ? show(T.i + 1) : end(!T.failed));
    return { block, hole, box, count, skip, h, p, dots, back, next, arrow: box.lastChild, label };
  }

  function start(steps, opt = {}) {
    if (T) return;
    T = { steps, opt, i: -1, ui: build(opt.label || "Quick tour"), from: document.activeElement, failed: false };
    document.documentElement.classList.add("tour-on");
    // the page redraws itself while a step is open: find the framed part again
    T.watch = new MutationObserver(() => { if (T && !T.loading && T.el && !T.el.isConnected) { T.el = T.steps[T.i].target() || null; aim(); } place(); });
    T.watch.observe(document.getElementById("app"), { childList: true, subtree: true });
    addEventListener("resize", place); addEventListener("scroll", place, { passive: true });
    document.addEventListener("keydown", keys, true);
    show(0);
  }
  function end(done) {
    if (!T) return;
    const t = T; T = null; t.watch.disconnect();
    if (t.loading && t.opt.hold) t.opt.hold(false, true);
    [t.ui.block, t.ui.hole, t.ui.box].forEach((e) => e.remove());
    document.documentElement.classList.remove("tour-on");
    removeEventListener("resize", place); removeEventListener("scroll", place); document.removeEventListener("keydown", keys, true);
    if (t.opt.onEnd) t.opt.onEnd(done);
    if (t.from && t.from.isConnected && t.from !== document.body) t.from.focus({ preventScroll: true });
  }
  function keys(e) {
    if (!T) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(false); return; }
    if (e.key !== "Tab") return;
    const b = [...T.ui.box.querySelectorAll("button:not([hidden]):not([disabled])")], k = b.indexOf(document.activeElement);
    e.preventDefault(); b[(k + (e.shiftKey ? -1 : 1) + b.length) % b.length].focus();
  }

  // The page and the box stay as they are until the next step is ready. Then both change at once.
  async function show(i) {
    const me = T, s = T.steps[i], u = T.ui; if (!s || T.loading) return;
    const hold = (on) => { if (me.opt.hold) me.opt.hold(on); }, opening = T.i < 0;
    T.loading = true; u.next.disabled = u.back.disabled = true;
    if (opening) { u.count.textContent = u.label; u.h.textContent = s.title; u.next.textContent = s.next; u.back.hidden = true; place(); }
    const slow = setTimeout(() => { if (T === me && T.loading) { u.next.textContent = "Loading…"; if (opening) { u.p.textContent = s.busy || "One moment."; place(); } } }, 200);
    let err = null, found = null;
    hold(true);
    try { if (s.enter) await s.enter(); } catch (e) { err = e; }
    clearTimeout(slow);
    if (T !== me) return;
    hold(false);
    if (!err) {
      for (let k = 0; k < 40 && T === me; k++) { found = s.target(); if (found) break; await new Promise((r) => setTimeout(r, 25)); }
      if (T !== me) return;
      if (!found) err = new Error("This part of the page did not open.");
    }
    T.i = i; T.el = found; T.loading = false; T.failed = !!err;
    u.count.textContent = `${u.label}: Step ${i + 1} of ${T.steps.length}`;
    u.h.textContent = s.title; u.next.textContent = err ? "Close" : s.next; u.back.hidden = i === 0 || !!err;
    u.dots.innerHTML = T.steps.map((_, k) => `<i class="${k === i ? "now" : k < i ? "past" : ""}"></i>`).join("");
    u.p.textContent = err ? `The tour stopped here. ${err.message}` : s.text;
    u.next.disabled = u.back.disabled = false;
    aim(); place(); u.next.focus({ preventScroll: true });
  }

  // bars that stick to the top of the page and would cover the framed part
  const header = () => Math.max(0, ...[...document.querySelectorAll(".topbar, .steps, .tabs")].map((e) => (/sticky|fixed/.test(getComputedStyle(e).position) ? (parseFloat(getComputedStyle(e).top) || 0) + e.offsetHeight : 0)));
  function side(r) {
    const w = T.ui.box.offsetWidth + 46;
    if (phone()) return "dock";
    if (innerWidth - r.right > w) return "right";
    if (r.left > w) return "left";
    return r.height + T.ui.box.offsetHeight + header() + 70 < innerHeight ? "below" : "above";
  }
  function aim() {
    if (!T || !T.el) return;
    const r = T.el.getBoundingClientRect(), s = side(r), gap = s === "above" ? Math.max(T.ui.box.offsetHeight + 44, header() + 22) : header() + 22;
    scrollTo(0, Math.max(0, r.top + scrollY - gap));
  }
  function place() {
    if (!T) return;
    const { hole, box, arrow } = T.ui, e = T.el;
    arrow.className = "tour-arrow"; box.style.width = "";
    if (!e || !e.isConnected) {
      hole.style.cssText = "left:50%;top:50%;width:0;height:0"; hole.classList.add("none");
      box.style.left = Math.max(12, (innerWidth - box.offsetWidth) / 2) + "px"; box.style.top = (phone() ? innerHeight - box.offsetHeight - 14 : innerHeight * 0.3) + "px";
      return;
    }
    hole.classList.remove("none");
    const r = e.getBoundingClientRect(), pad = 8, s = side(r), bw = box.offsetWidth, bh = box.offsetHeight;
    const top = r.top - pad, x = Math.max(3, r.left - pad), wide = Math.min(innerWidth - 3, r.right + pad) - x;
    const floor = s === "dock" ? innerHeight - bh - 34 : innerHeight + 40;
    hole.style.cssText = `left:${x}px;top:${top}px;width:${wide}px;height:${Math.max(40, Math.min(r.bottom + pad, floor) - top)}px`;
    let bx, by, a = "";
    if (s === "dock") { bx = 12; by = innerHeight - bh - 14; a = "up"; }
    else if (s === "right") { bx = r.right + 30; by = top + 14; a = "lt"; }
    else if (s === "left") { bx = r.left - bw - 30; by = top + 14; a = "rt"; }
    else if (s === "below") { bx = r.left + 16; by = r.bottom + pad + 20; a = "up"; }
    else { bx = r.left + 16; by = top - bh - 20; a = "dn"; }
    const cy = Math.max(12, Math.min(by, innerHeight - bh - 12));
    box.style.left = Math.max(12, Math.min(bx, innerWidth - bw - 12)) + "px"; box.style.top = cy + "px";
    if (Math.abs(cy - by) < 2) arrow.className = "tour-arrow " + a;
  }

  const store = {
    seen(key) { try { return localStorage.getItem(key) === "1"; } catch (e) { return true; } },  // storage blocked: never open by itself
    mark(key) { try { localStorage.setItem(key, "1"); } catch (e) { /* the button still works */ } },
  };
  window.Tour = { start, end, active: () => !!T, ...store };
})();
