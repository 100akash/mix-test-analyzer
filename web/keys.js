/* Move between boxes with the keyboard, like a spreadsheet. Shared by the Mix Test Analyzer and Bailey Design Trials.
   Up and Down: the box above or below. Enter: the box below, in tables. Left and Right: the next box once the cursor is at the
   edge of the text or all of it is selected. Tab, in tables: the next value box, past names and buttons. The new box is
   selected, so typing replaces its value. */
(function () {
  "use strict";
  const NAMES = "[data-label],[data-mixname],[data-cmpname]";   // row names: Tab goes past them, the arrows do not
  const isBox = (e) => e.tagName === "INPUT" && (e.type === "text" || e.type === "number") && !e.disabled && !e.readOnly;
  const at = (e) => { const r = e.getBoundingClientRect(); return { e, l: r.left, r: r.right, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, h: r.height, w: r.width }; };
  const go = (e) => { e.focus(); if (e.select) e.select(); };

  document.addEventListener("keydown", (ev) => {
    const t = ev.target;
    if (ev.defaultPrevented || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey || !t.tagName || !isBox(t)) return;
    if (ev.shiftKey && ev.key !== "Tab" && ev.key !== "Enter") return;   // Shift and an arrow selects text
    const table = t.closest("table"), scope = table || t.closest(".card");
    if (!scope) return;
    const boxes = [...scope.querySelectorAll("input")].filter((e) => isBox(e) && e.offsetParent);
    let to = null;
    if (ev.key === "Tab") {
      if (!table) return;
      const list = boxes.filter((e) => e === t || !e.matches(NAMES));
      to = list[list.indexOf(t) + (ev.shiftKey ? -1 : 1)];
    } else {
      const me = at(t), all = boxes.filter((e) => e !== t).map(at);
      const dir = { ArrowUp: -1, ArrowDown: 1, Enter: ev.shiftKey ? -1 : 1 }[ev.key];
      if (dir) {
        if (ev.key === "Enter" && !table) return;
        const beyond = all.filter((b) => (b.y - me.y) * dir > me.h / 2);
        const over = beyond.filter((b) => b.l < me.r && b.r > me.l), pick = over.length || !table ? over : beyond;
        pick.sort((a, b) => Math.abs(a.y - me.y) - Math.abs(b.y - me.y) || Math.abs(a.x - me.x) - Math.abs(b.x - me.x));
        to = pick.length && pick[0].e;
        if (ev.key === "ArrowUp" || ev.key === "ArrowDown") ev.preventDefault();
      } else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        const right = ev.key === "ArrowRight";
        let a = 0, z = 0; try { a = t.selectionStart; z = t.selectionEnd; } catch (e) { return; }
        const n = t.value.length, whole = a === 0 && z === n;
        if (!whole && (a !== z || a !== (right ? n : 0))) return;   // still moving inside the text
        const row = all.filter((b) => Math.abs(b.y - me.y) < me.h / 2 && (b.x - me.x) * (right ? 1 : -1) > 0).sort((p, q) => Math.abs(p.x - me.x) - Math.abs(q.x - me.x));
        to = row.length && row[0].e;
        if (!to && right && table) {   // past the last box: the buttons of the row
          const b = [...t.closest("tr").querySelectorAll("button")].filter((e) => !e.disabled && e.offsetParent && at(e).x > me.x)[0];
          if (b) { ev.preventDefault(); b.focus(); return; }
        }
      }
    }
    if (to) { ev.preventDefault(); go(to); }
  });
})();
