"""Exports: one workbook per replicate, a batch summary workbook, a PDF
report and a settings JSON, packed in one zip."""
import datetime as _dt
import io
import json
import math
import re
import zipfile

import numpy as np

import core
import methods
import specs

VERSION = "0.4"
SHORT = specs.SHORT
NAVY, ORANGE, GREY = "#13294B", "#FF5F05", "#9A968C"
PAL = [NAVY, ORANGE, "#7A1F1F", "#1B6B3A", "#5B6F95", "#C84113"]
MIXPAL = [NAVY, ORANGE, "#1B6B3A", "#7A1F1F", "#1F7A8C", "#B8860B", "#6A3D9A", "#8C564B"]  # one colour per mix, well apart


def _slug(s, fallback):
    s = re.sub(r"\s*·\s*", "-", str(s or "").strip())
    s = "".join(w[:1].upper() + w[1:] for w in s.split())
    s = re.sub(r"[^A-Za-z0-9._-]+", "-", s).strip("-")
    return s[:60] or fallback


def _plain(html):
    s = str(html or "")
    s = re.sub(r"<sub>(.*?)</sub>", r"\1", s)
    s = re.sub(r"<sup>(.*?)</sup>", r"^\1", s)
    s = re.sub(r"<[^>]+>", "", s)
    return s.replace("&nbsp;", " ")


def _short(label, n):
    """Shorten a long label but keep its specimen part: "Dense graded 19… · R1"."""
    label = str(label)
    if len(label) <= n:
        return label
    head, dot, tail = label.rpartition(" · ")
    if dot and len(tail) <= n - 6:
        return head[: n - len(tail) - 4].rstrip() + "… · " + tail
    k = min(5, n // 3)
    return label[: n - k - 1].rstrip() + "…" + label[-k:]


def _mixes(labels):
    """Mix part of each label ("Mix A · R1", "mixA_R1"), or None when the labels do not name a mix each."""
    out = []
    for s in labels:
        m = re.match(r"^(.*?)\s*(?:·\s*\S.*|[\s_\-.]+(?:r|rep|s|spec|specimen|sample|left|right|l)?[\s_\-]?\d*)$", str(s), re.I)
        out.append(m.group(1).strip() if m and m.group(1).strip() else None)
    n = len(set(out))
    return out if all(out) and 1 < n <= len(out) / 2 else None


def _fmt(v, dp):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return "–"
    if abs(v) >= 1e5:
        return f"{v:.3g}"
    return f"{v:.{dp}f}"


def _std_plain(spec, st=None):
    """Standard as plain text. For TSR this is the standard picked for the batch."""
    return (st or {}).get("standard") or spec.get("standard_plain") or _plain(spec["standard"])


def _hz_min(spec):
    return f"min {spec['min_hz']} Hz" if spec.get("min_hz") else "no minimum in the standard, reported only"


# ---------------------------------------------------------------- TSR helpers
EXTRA_LAB = {x["key"]: x for x in specs.TSR_EXTRAS}
DRY_C, COND_C = NAVY, ORANGE


def _extras_for(st):
    """TSR entries shown for this standard. Swell after partial is a D4867 item."""
    return [x for x in specs.TSR_EXTRAS if not x["std"] or x["std"] == st.get("tsr_std")]


def _tsr(run, mask):
    rows = []
    for rep, m in zip(run["reps"], mask):
        d = rep["res"]["dims"]
        rows.append({"St": rep["res"]["outputs"].get("ITS"), "cond": rep.get("cond"), "included": m, "cracked": d.get("cracked"),
                     **{x["key"]: d.get(x["key"]) for x in specs.TSR_EXTRAS}})
    return methods.tsr_summary(rows, run["settings"].get("tsr_std", "t283"))


def _tsr_text(sm):
    v = sm["tsr"]
    if v is None or not math.isfinite(v):
        return "–"
    return f"{v:.2f}" if sm["unit"] == "" else f"{v:.1f}%"


def _group(rep):
    return "Conditioned" if rep.get("cond") else "Dry"


def _stats_table(spec, reps, mask):
    rows = []
    for o in spec["outputs"]:
        vals = [r["res"]["outputs"].get(o["key"]) for r, m in zip(reps, mask) if m]
        rows.append((o, core.stats(vals)))
    return rows


# ---------------------------------------------------------------- workbooks
def _replicate_xlsx(run, rep, batch, included, reason):
    from openpyxl import Workbook
    from openpyxl.chart import Reference, ScatterChart, Series
    from openpyxl.styles import Alignment, Font, PatternFill

    spec = specs.TESTS[run["test"]]
    res = rep["res"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    head = Font(bold=True, color="FFFFFF")
    fill = PatternFill("solid", fgColor=NAVY[1:])
    bold = Font(bold=True)

    def section(r, title):
        ws.cell(r, 1, title).font = head
        ws.cell(r, 1).fill = fill
        ws.cell(r, 2).fill = fill
        ws.cell(r, 3).fill = fill
        return r + 1

    r = 1
    ws.cell(r, 1, f"{spec['name']} · {_std_plain(spec, run['settings'])}").font = Font(bold=True, size=14)
    r += 1
    ws.cell(r, 1, f"Mix Test Analyzer v{VERSION} · akashto.com/mix-test-analyzer")
    r += 2
    r = section(r, "Replicate")
    rows_ = [("Label", rep["label"]), ("File", rep["file"]), ("Status", "Included" if included else f"Excluded · {reason}"),
             ("Test segment", res["segment"])]
    if spec.get("grouped"):
        rows_.insert(1, ("Subset", _group(rep)))
        if res.get("typed"):
            pin = res.get("peak_in") or {}
            rows_.append(("Peak load typed in", f"{pin.get('value')} {({'kn': 'kN', 'n': 'N', 'lbf': 'lbf'}).get(pin.get('unit'), '')}"))
    for k, v in rows_:
        ws.cell(r, 1, k); ws.cell(r, 2, v); r += 1
    r += 1
    r = section(r, "Batch")
    for k, v in _batch_rows(batch):
        ws.cell(r, 1, k); ws.cell(r, 2, v); r += 1
    r += 1
    r = section(r, "Columns used")
    for role, name in rep["mapping"]["columns"].items():
        ws.cell(r, 1, role.upper()); ws.cell(r, 2, name); ws.cell(r, 3, rep["mapping"]["units"].get(role, "")); r += 1
    r += 1
    r = section(r, "Specimen (mm)")
    for d in spec["dims"]:
        ws.cell(r, 1, d["label"]); ws.cell(r, 2, res["dims"].get(d["key"])); r += 1
    if spec.get("grouped"):
        for x in _extras_for(run["settings"]):
            if res["dims"].get(x["key"]) is not None:
                ws.cell(r, 1, x["label"] + (f" ({x['unit']})" if x["unit"] else "")); ws.cell(r, 2, res["dims"][x["key"]]); r += 1
        ws.cell(r, 1, "Cracked or broken aggregate"); ws.cell(r, 2, "Yes" if res["dims"].get("cracked") else "Not recorded"); r += 1
    elif res["dims"].get("av") is not None:
        ws.cell(r, 1, "Air voids (%)"); ws.cell(r, 2, res["dims"]["av"]); r += 1
    r += 1
    r = section(r, "Settings")
    for k, v in _settings_rows(run["test"], run["settings"]):
        ws.cell(r, 1, k); ws.cell(r, 2, v); r += 1
    r += 1
    r = section(r, "Outputs")
    out_row = r
    for o in spec["outputs"]:
        v = res["outputs"].get(o["key"])
        ws.cell(r, 1, _plain(o["label"]))
        c = ws.cell(r, 2, None if v is None or (isinstance(v, float) and not math.isfinite(v)) else float(v))
        c.number_format = "0." + "0" * o["dp"] if o["dp"] else "0"
        ws.cell(r, 3, _plain(o["unit"]))
        if o.get("main"):
            ws.cell(r, 1).font = bold
            c.font = bold
        r += 1
    r += 1
    r = section(r, "Checks")
    ch = res["checks"]
    rt = ch["rate"]
    ws.cell(r, 1, "Loading rate"); ws.cell(r, 2, rt.get("value")); ws.cell(r, 3, _ok(rt.get("ok")) + f" target {specs.target(spec)}"); r += 1
    hz = ch["hz"]
    ws.cell(r, 1, "Sampling (Hz)"); ws.cell(r, 2, hz.get("value")); ws.cell(r, 3, _ok(hz.get("ok")) + " " + _hz_min(spec)); r += 1
    ws.cell(r, 1, "Dimensions"); ws.cell(r, 3, _ok(ch["dims"]["ok"]) + (" " + ch["dims"]["text"] if ch["dims"]["text"] else "")); r += 1
    for w in res["warnings"]:
        ws.cell(r, 1, "Warning"); ws.cell(r, 2, _plain(w)); r += 1
    for n in res["notes"]:
        ws.cell(r, 1, "Note"); ws.cell(r, 2, _plain(n)); r += 1
    ws.column_dimensions["A"].width = 44
    ws.column_dimensions["B"].width = 22
    ws.column_dimensions["C"].width = 34
    for row in ws.iter_rows(min_row=1, max_row=r):
        for c in row:
            c.alignment = Alignment(vertical="top")

    if not res["cols"]:  # typed peak: no record
        ws.column_dimensions["A"].width = 44
        bio = io.BytesIO()
        wb.save(bio)
        return bio.getvalue()

    # data sheet
    wd = wb.create_sheet("Data")
    cols = res["cols"]
    names = list(cols)
    for j, n in enumerate(names, 1):
        wd.cell(1, j, n).font = bold
    arrs = [np.asarray(cols[n], float) for n in names]
    n = len(arrs[0])
    for i in range(n):
        for j, a in enumerate(arrs, 1):
            v = a[i]
            if math.isfinite(v):
                wd.cell(i + 2, j, round(float(v), 7))
    for j in range(1, len(names) + 1):
        wd.column_dimensions[chr(64 + j)].width = 20

    # chart: load vs displacement, with the fit if present
    xcol = 2
    ch_ = ScatterChart()
    ch_.title = f"{rep['label']}"
    ch_.style = 13
    ch_.x_axis.title = names[xcol - 1]
    ch_.y_axis.title = "Load (kN)"
    ch_.height, ch_.width = 9, 16
    xref = Reference(wd, min_col=xcol, min_row=2, max_row=n + 1)
    ycol = names.index("Load (kN)") + 1
    s1 = Series(Reference(wd, min_col=ycol, min_row=1, max_row=n + 1), xref, title_from_data=True)
    s1.marker.symbol = "circle"
    s1.marker.size = 3
    s1.graphicalProperties.line.noFill = True
    s1.marker.graphicalProperties.solidFill = "9A968C"
    s1.marker.graphicalProperties.line.solidFill = "9A968C"
    ch_.series.append(s1)
    for nm in names:
        if "fitted" in nm.lower() and "Load" in nm:
            j = names.index(nm) + 1
            s2 = Series(Reference(wd, min_col=j, min_row=1, max_row=n + 1), xref, title_from_data=True)
            s2.marker.symbol = "none"
            s2.graphicalProperties.line.solidFill = "FF5F05"
            s2.graphicalProperties.line.width = 22000
            s2.smooth = False
            ch_.series.append(s2)
    ch_.x_axis.delete = False
    ch_.y_axis.delete = False
    ws.add_chart(ch_, "E3")

    # fit sheet
    wf = wb.create_sheet("Fit")
    rr = 1
    for k, v in _flatten(res.get("fit") or {}):
        wf.cell(rr, 1, k)
        wf.cell(rr, 2, v if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v))
        rr += 1
    wf.column_dimensions["A"].width = 46
    wf.column_dimensions["B"].width = 28
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


def _replicate_csv(rep):
    cols = rep["res"]["cols"]
    if not cols:
        return b"Peak load typed in. No recorded data.\n"
    names = list(cols)
    arrs = [np.asarray(cols[n], float) for n in names]
    lines = [",".join(names)]
    for i in range(len(arrs[0])):
        lines.append(",".join("" if not math.isfinite(a[i]) else f"{a[i]:.7g}" for a in arrs))
    return ("\n".join(lines) + "\n").encode("utf-8")


def _flatten(d, pre=""):
    if isinstance(d, dict):
        out = []
        for k, v in d.items():
            out += _flatten(v, f"{pre}.{k}" if pre else str(k))
        return out
    if isinstance(d, list):
        if d and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in d):
            return [(pre, ", ".join(f"{x:.6g}" for x in d))]
        out = []
        for i, x in enumerate(d):
            out += _flatten(x, f"{pre}[{i + 1}]")
        return out
    return [(pre, core.clean(d))]


def _ok(v):
    return {True: "✓", False: "✗", None: "–"}[v]


def _batch_rows(batch):
    b = batch or {}
    t = b.get("temp")
    temp = "–" if t in (None, "") else f"{t} °{b.get('temp_unit', 'C')}"
    rows = [("Project ID", b.get("project") or "–"), ("Mix ID", b.get("mix") or "–"), ("Test date", b.get("date") or "–"),
            ("Test temperature", temp)]
    for k, lab in (("vma", "Design VMA (%)"), ("nmas", "NMAS (mm)"), ("binder", "Binder content (%)"), ("pg", "Binder PG")):
        if b.get(k) not in (None, ""):
            rows.append((lab, b[k]))
    return rows


def _settings_rows(test, st):
    spec = specs.TESTS[test]
    rows = [("Standard", _std_plain(spec, st)),
            ("Loading", f"{spec['control_label']}, {specs.target(spec)}")]
    if test == "tsr":
        rows += [("Rate tolerance", "± 2 mm/min, set by the tool"),
                 ("Conditioning", st.get("cond_label", "–")),
                 ("Temp. required", "25 ± 0.5 °C" if st.get("tsr_std", "t283") == "t283" else "25 ± 1 °C"),
                 ("Trim start / end (kN)", f"{st['start_load']:g} / {st['end_load']:g}"),
                 ("Load tare", "On" if st["tare"] else "Off")]
        return rows
    rows += [
            ("Data mode", st["mode"].capitalize()),
            ("Displacement zero", "At the start load"),
            ("Trim start / end (kN)", f"{st['start_load']:g} / {st['end_load']:g}")]
    if test in ("ifit", "scb"):
        rows.append(("Seating energy", "Added" if st["seating"] else "Left out"))
    rows.append(("Load tare", "On" if st["tare"] else "Off"))
    if test == "idealct":
        if st.get("poisson", "fixed") == "fixed":
            rows.append(("Poisson's ratio for Nflex", f"Fixed {float(st.get('mu', 0.35)):g}"))
        else:
            rows.append(("Poisson's ratio for Nflex", "From secant stiffness, " + ("Ndesign" if st.get("mix") == "design" else "7% air voids") + " model"))
    if test in ("scb", "sltscb"):
        rows.append(("Stiffness window", f"{100 * float(st.get('window', 0.15)):g}% of pre-peak points, penalized R²"))
    return rows


def _summary_xlsx(run, batch, mask, reasons):
    from openpyxl import Workbook
    from openpyxl.styles import Font

    spec = specs.TESTS[run["test"]]
    reps = run["reps"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Replicates"
    bold = Font(bold=True)
    outs = spec["outputs"]
    grouped = bool(spec.get("grouped"))
    ext = _extras_for(run["settings"]) if grouped else []
    head = ["Replicate", "File"] + (["Subset"] if grouped else []) + ["Status"] + [d["label"] + " (mm)" for d in spec["dims"]] + \
           [x["label"] + (f" ({x['unit']})" if x["unit"] else "") for x in ext] + (["Cracked aggregate"] if grouped else []) + \
           [_plain(o["label"]) + (f" ({_plain(o['unit'])})" if o["unit"] else "") for o in outs] + ["Rate ok", "Hz ok", "Warnings"]
    for j, h in enumerate(head, 1):
        ws.cell(1, j, h).font = bold
    for i, (rep, m, why) in enumerate(zip(reps, mask, reasons), 2):
        res = rep["res"]
        row = [rep["label"], rep["file"]] + ([_group(rep)] if grouped else []) + ["Included" if m else f"Excluded · {why}"] + \
              [res["dims"].get(d["key"]) for d in spec["dims"]] + \
              [res["dims"].get(x["key"]) for x in ext] + (["Yes" if res["dims"].get("cracked") else ""] if grouped else []) + \
              [_num(res["outputs"].get(o["key"])) for o in outs] + \
              [_ok(res["checks"]["rate"].get("ok")), _ok(res["checks"]["hz"].get("ok")), " | ".join(_plain(w) for w in res["warnings"])]
        for j, v in enumerate(row, 1):
            ws.cell(i, j, v)
    if grouped:
        wt = wb.create_sheet("TSR", 0)
        sm = _tsr(run, mask)
        st_ = run["settings"]
        wt.cell(1, 1, f"TSR · {_std_plain(spec, st_)}").font = Font(bold=True, size=13)
        wt.cell(2, 1, f"Conditioning: {st_.get('cond_label', '–')}")
        lab = "TSR = S2/S1, two decimals (T 283)" if sm["unit"] == "" else "TSR = 100 S2/S1, % (D4867)"
        wt.cell(4, 1, lab).font = bold
        c = wt.cell(4, 2, None if not math.isfinite(sm["tsr"]) else sm["tsr"])
        c.font = Font(bold=True, size=13)
        c.number_format = "0.00" if sm["unit"] == "" else "0.0"
        wt.cell(4, 3, sm["unit"])
        r = 6
        hdr = ["", "Dry (S1)", "Conditioned (S2)"]
        for j, h in enumerate(hdr, 1):
            wt.cell(r, j, h).font = bold
        r += 1
        lines = [("Specimens included", "n", "0"), ("Mean tensile strength (kPa)", "mean", "0"), ("SD (kPa)", "sd", "0"), ("COV (%)", "cov", "0.0")]
        lines += [(f"Average {x['label'].lower()}" + (f" ({x['unit']})" if x["unit"] else ""), x["key"], "0.0") for x in ext]
        lines += [("Specimens with cracked aggregate", "cracked", "0")]
        for name, k, nf in lines:
            wt.cell(r, 1, name)
            for j, g in enumerate(("dry", "cond"), 2):
                v = sm[g].get(k)
                cc = wt.cell(r, j, None if v is None or (isinstance(v, float) and not math.isfinite(v)) else v)
                cc.number_format = nf
            r += 1
        r += 1
        wt.cell(r, 1, "Means use the included specimens only. Unticked specimens are listed on the Replicates sheet.")
        wt.column_dimensions["A"].width = 46
        wt.column_dimensions["B"].width = 18
        wt.column_dimensions["C"].width = 20
    w2 = wb.create_sheet("Stats")
    w2.cell(1, 1, f"{spec['name']} · {_std_plain(spec, run['settings'])}").font = Font(bold=True, size=13)
    r = 3
    sets = (("Included replicates", mask), ("All replicates", [True] * len(reps)))
    if grouped:
        sets = tuple((f"{t}, {g.lower()}", [mm and (bool(rp.get("cond")) == (g == "Conditioned")) for mm, rp in zip(mk, reps)])
                     for t, mk in sets for g in ("Dry", "Conditioned"))
    for title, mk in sets:
        w2.cell(r, 1, title).font = bold
        r += 1
        for j, h in enumerate(["Output", "Unit", "Mean", "SD", "COV (%)", "n", "Min", "Max"], 1):
            w2.cell(r, j, h).font = bold
        r += 1
        for o, s in _stats_table(spec, reps, mk):
            for j, v in enumerate([_plain(o["label"]), _plain(o["unit"]), s["mean"], s["sd"], s["cov"], s["n"], s["min"], s["max"]], 1):
                w2.cell(r, j, v)
            r += 1
        r += 1
    w3 = wb.create_sheet("Batch and settings")
    rr = 1
    for k, v in _batch_rows(batch) + _settings_rows(run["test"], run["settings"]):
        w3.cell(rr, 1, k); w3.cell(rr, 2, v); rr += 1
    for dv in run["settings"].get("deviations", []):
        w3.cell(rr, 1, "Change from the standard"); w3.cell(rr, 2, dv); rr += 1
    for s in (ws, w2, w3):
        s.column_dimensions["A"].width = 40
        s.column_dimensions["B"].width = 24
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


def _num(v):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return None
    return float(v)


# ---------------------------------------------------------------- PDF
def _pdf(run, batch, mask, reasons):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages

    plt.rcParams.update({"figure.max_open_warning": 0, "font.size": 8.5, "font.family": "DejaVu Sans", "axes.edgecolor": "#4A4A47",
                         "axes.labelcolor": "#1C1C1A", "xtick.color": "#4A4A47", "ytick.color": "#4A4A47"})
    spec = specs.TESTS[run["test"]]
    reps = run["reps"]
    n_inc = sum(mask)
    pages = 2 + len(reps)
    grouped = bool(spec.get("grouped"))
    sm = _tsr(run, mask) if grouped else None
    gcol = lambda rep: COND_C if rep.get("cond") else DRY_C
    bio = io.BytesIO()
    W, H = 8.5, 11
    stamp = _dt.date.today().isoformat()

    figs = []  # page numbers are written once the page count is known

    def frame(fig, page, title, sub):
        figs.append(fig)
        fig.text(0.07, 0.955, title, fontsize=15, weight="bold", color=NAVY)
        fig.text(0.07, 0.935, sub, fontsize=9, color="#4A4A47")
        fig.add_artist(plt.Line2D([0.07, 0.93], [0.925, 0.925], color=ORANGE, lw=2))
        fig.text(0.07, 0.03, "Mix Test Analyzer v" + VERSION + " · akashto.com/mix-test-analyzer · Check results against the standard before use.",
                 fontsize=7, color="#6A6862")

    def table(fig, x, y, rows, widths, size=8, bold_first=True, line=0.017):
        for i, row in enumerate(rows):
            xx = x
            for j, (cell, w) in enumerate(zip(row, widths)):
                fig.text(xx, y - i * line, str(cell), fontsize=size,
                         weight="bold" if (bold_first and i == 0) else "normal",
                         color=NAVY if (bold_first and i == 0) else "#1C1C1A")
                xx += w
        return y - len(rows) * line

    with PdfPages(bio) as pdf:
        # page 1: summary
        fig = plt.figure(figsize=(W, H))
        b = batch or {}
        sub = " · ".join(x for x in [b.get("project"), b.get("mix"), f"{len(reps)} replicates · {n_inc} included"] if x)
        if grouped:
            sub = " · ".join(x for x in [b.get("project"), b.get("mix"), f"{len(reps)} specimens · {n_inc} included"] if x)
        frame(fig, 1, f"{spec['name']} summary report", sub + f" · Generated {stamp}")
        y = 0.9
        fig.text(0.07, y, "Batch", weight="bold", color=NAVY, fontsize=10)
        y = table(fig, 0.07, y - 0.02, [(k, v) for k, v in _batch_rows(batch)], [0.16, 0.25], bold_first=False)
        y2 = 0.9
        fig.text(0.52, y2, "Protocol and settings", weight="bold", color=NAVY, fontsize=10)
        table(fig, 0.52, y2 - 0.02, _settings_rows(run["test"], run["settings"]), [0.16, 0.26], bold_first=False, size=7.5)
        y = min(y, 0.74) - 0.02
        if grouped:
            lab = "S2/S1" if sm["unit"] == "" else "100 S2/S1"
            fig.text(0.07, y, "Tensile strength ratio", weight="bold", color=NAVY, fontsize=10)
            fig.text(0.07, y - 0.045, _tsr_text(sm), fontsize=26, weight="bold", color=NAVY)
            fig.text(0.25, y - 0.03, f"TSR = {lab}, included specimens", fontsize=8, color="#4A4A47")
            fig.text(0.25, y - 0.046, "Conditioning: " + str(run["settings"].get("cond_label", "–")), fontsize=8, color="#4A4A47")
            y -= 0.075
            ext = _extras_for(run["settings"])
            rows = [("", "Dry S1", "Conditioned S2")]
            rows.append(("Specimens included", sm["dry"]["n"], sm["cond"]["n"]))
            rows.append(("Mean tensile strength (kPa)", _fmt(sm["dry"]["mean"], 0), _fmt(sm["cond"]["mean"], 0)))
            rows.append(("SD (kPa) · COV", *[f"{_fmt(sm[g]['sd'], 0)} · {_fmt(sm[g]['cov'], 1)}%" for g in ("dry", "cond")]))
            for x in ext:
                if sm["dry"][x["key"] + "_n"] or sm["cond"][x["key"] + "_n"]:
                    rows.append(("Average " + x["label"].lower() + (f" ({x['unit']})" if x["unit"] else ""),
                                 _fmt(sm["dry"][x["key"]], 1), _fmt(sm["cond"][x["key"]], 1)))
            if sm["dry"]["cracked"] or sm["cond"]["cracked"]:
                rows.append(("Cracked or broken aggregate", sm["dry"]["cracked"], sm["cond"]["cracked"]))
            y = table(fig, 0.07, y - 0.022, rows, [0.4, 0.15, 0.18])
        else:
            fig.text(0.07, y, "Results, included replicates", weight="bold", color=NAVY, fontsize=10)
            rows = [("Output", "Mean", "SD", "COV", "n")]
            for o, s in _stats_table(spec, reps, mask):
                if not o.get("main"):
                    continue
                rows.append((_plain(o["label"]) + (f" ({_plain(o['unit'])})" if o["unit"] else ""), _fmt(s["mean"], o["dp"]),
                             _fmt(s["sd"], o["dp"]), "–" if s["cov"] is None else f"{s['cov']:.1f}%", s["n"]))
            y = table(fig, 0.07, y - 0.022, rows, [0.42, 0.13, 0.13, 0.1, 0.06])
        y -= 0.015
        keys = spec["table"]
        olab = {o["key"]: o for o in spec["outputs"]}
        head = ["Specimen"] + (["Subset"] if grouped else []) + [SHORT.get(k, k) for k in keys] + ["Status"]
        cw = min(0.1, (0.86 - 0.17 - (0.12 if grouped else 0) - 0.17) / max(1, len(keys)))
        wcol = [0.17] + ([0.12] if grouped else []) + [cw] * len(keys) + [0.25]
        nst = int((0.86 - sum(wcol[:-1])) / 0.0062)  # characters that fit before the margin
        body = []
        for rep, m, why in zip(reps, mask, reasons):
            o = rep["res"]["outputs"]
            st = "Included" if m else f"Excluded · {why}"
            if rep["res"]["warnings"]:
                st += " · warnings"
            if rep["res"].get("typed"):
                st += " · typed peak"
            body.append([_short(rep["label"], 22)] + ([_group(rep)] if grouped else []) + [_fmt(o.get(k), olab[k]["dp"]) if not (olab[k].get("sci") and o.get(k) is not None) else f"{o.get(k):.3g}" for k in keys] + [st if len(st) <= nst else st[: nst - 1] + "…"])
        LINE, BOTTOM = 0.017, 0.11
        # the changes line sits at the bottom of page 1, so the table stops above it
        fit1 = max(0, int((y - 0.022 - BOTTOM) / LINE) - 1)
        fig.text(0.07, y, "Replicates" + (f" (1 to {min(fit1, len(body))} of {len(body)})" if len(body) > fit1 else ""), weight="bold", color=NAVY, fontsize=10)
        y = table(fig, 0.07, y - 0.022, [head] + body[:fit1], wcol, size=7.5, line=LINE)
        rest = body[fit1:]
        dev = run["settings"].get("deviations", [])
        exc = [f"{r['label']} excluded: {w}." for r, m, w in zip(reps, mask, reasons) if not m]
        msg = ("Changes from the standard: " + (" ".join(dev) if dev else "none.") + " " + " ".join(exc)).strip()
        if grouped:
            for g, name in (("dry", "dry"), ("cond", "conditioned")):
                if sm[g]["n"] < spec["min_reps"]:
                    msg += f" Only {sm[g]['n']} {name} specimens are included. The standard asks for at least {spec['min_reps']} in each subset."
        elif n_inc < spec["min_reps"]:
            msg += f" Only {n_inc} replicates are included. The standard asks for at least {spec['min_reps']}."
        for k, ln in enumerate(_wrap(msg, 130)[:3]):
            fig.text(0.07, 0.075 - k * 0.013, ln, fontsize=7.5, color="#8A2E0A" if (dev or exc) else "#1B6B3A")
        cur = fig
        # rows that do not fit continue on the next pages
        while rest:
            cur = plt.figure(figsize=(W, H))
            frame(cur, 0, f"{spec['name']} summary report", "Replicates, continued")
            n = int((0.9 - 0.022 - 0.06) / LINE)
            first = len(body) - len(rest) + 1
            cur.text(0.07, 0.9, f"Replicates ({first} to {first + min(n, len(rest)) - 1} of {len(body)})", weight="bold", color=NAVY, fontsize=10)
            y = table(cur, 0.07, 0.878, [head] + rest[:n], wcol, size=7.5, line=LINE)
            rest = rest[n:]
        # curves and the index chart: under the table when there is room, else on a page of their own
        room = y - 0.02 - (0.13 if cur is fig else 0.08)
        if room < (0.2 if len(reps) <= 8 else 0.38):
            cur = plt.figure(figsize=(W, H))
            frame(cur, 0, f"{spec['name']} summary report", "Curves and index by replicate")
            top, bot = 0.88, 0.42
        else:
            top, bot = y - 0.03, (0.13 if cur is fig else 0.08)
        many = len(reps) > 8
        # colour by mix when labels carry one ("Mix A · R1"), so many replicates stay readable
        groups_ = _mixes([r["label"] for r in reps])
        by_mix = len(reps) > 6 and bool(groups_) and len(set(groups_)) <= 20 and not grouped
        mixes = list(dict.fromkeys(groups_)) if by_mix else []
        import matplotlib.cm as cm
        tab = [matplotlib.colors.to_hex(c) for c in cm.tab20.colors]
        def colr(i, rep):
            if grouped:
                return gcol(rep)
            if by_mix:
                return MIXPAL[mixes.index(groups_[i])] if len(mixes) <= 8 else tab[mixes.index(groups_[i])]
            return PAL[i % len(PAL)] if len(reps) <= 6 else MIXPAL[i % 8] if len(reps) <= 8 else tab[i % 20]
        nleg = 0 if not many else 3 if grouped else len(mixes) + 1 if by_mix else len(reps) if len(reps) <= 20 else 0
        leg_h = 0.0 if not nleg else 0.012 * math.ceil(nleg / 3) + 0.035
        ph = top - bot - leg_h - 0.03
        ax = cur.add_axes([0.08, bot + leg_h + 0.03, 0.5, ph])
        seen = set()
        for i, (rep, m) in enumerate(zip(reps, mask)):
            pl = rep["res"]["plot"]
            if not pl["series"]:
                continue
            s = next((q for q in pl["series"] if q["cls"] == "fit" and q["pts"][0][0] < 0.05 * max(1e-9, q["pts"][-1][0])), pl["series"][0])
            xs = [p[0] for p in s["pts"]]
            ys = [p[1] for p in s["pts"]]
            if by_mix:
                lab = _short(groups_[i], 30) if (m and groups_[i] not in seen) else None
                if m:
                    seen.add(groups_[i])
            else:
                lab = _short(rep["label"], 30) + (f" ({_group(rep).lower()})" if grouped else "") + ("" if m else " (excluded)")
            ax.plot(xs, ys, lw=(1.1 if many else 1.4) if m else 0.9, ls="-" if m else "--", color=colr(i, rep) if m else GREY, label=lab)
        if by_mix and any(not m for m in mask):
            ax.plot([], [], ls="--", color=GREY, lw=0.9, label="Excluded")
        ax.set_xlabel(_plain(reps[0]["res"]["plot"]["x"]) if reps else "")
        ax.set_ylabel("Load (kN)")
        ax.set_ylim(bottom=0)
        ax.set_xlim(left=0)
        if many:
            hs, ls = ax.get_legend_handles_labels()
            if grouped:
                hs = [plt.Line2D([], [], color=c, ls=q) for c, q in ((DRY_C, "-"), (COND_C, "-"), (GREY, "--"))]
                ls = ["Dry", "Conditioned", "Excluded"]
            if nleg:
                ax.legend(hs, ls, fontsize=6.5, frameon=False, ncol=3, loc="upper left", bbox_to_anchor=(0, -0.04 / ph), borderaxespad=0)
        else:
            ax.legend(fontsize=7, frameon=False)
        ax.set_title("Load curves" + (", coloured by mix" if by_mix else "") + ". Grey dashed: excluded.", fontsize=8, loc="left")
        ax2 = cur.add_axes([0.66, bot + leg_h + 0.03, 0.27, ph])
        ik = spec["index"]
        vals = [rep["res"]["outputs"].get(ik) for rep in reps]
        cols = [colr(i, rp) if m else GREY for i, (m, rp) in enumerate(zip(mask, reps))] if (grouped or by_mix) else [ORANGE if m else GREY for m in mask]
        ax2.bar(range(len(vals)), [v if v is not None and math.isfinite(v) else 0 for v in vals], color=cols)
        inc = [v for v, m in zip(vals, mask) if m and v is not None and math.isfinite(v)]
        if grouped:
            for g, c in (("dry", DRY_C), ("cond", COND_C)):
                if math.isfinite(sm[g]["mean"]):
                    ax2.axhline(sm[g]["mean"], color=c, lw=1, ls="--")
        elif inc:
            ax2.axhline(np.mean(inc), color=NAVY, lw=1)
        if by_mix and len(reps) > 16:  # one tick per mix, in the middle of its bars
            at = [[i for i, g in enumerate(groups_) if g == mx] for mx in mixes]
            ax2.set_xticks([float(np.mean(q)) for q in at])
            ax2.set_xticklabels([_short(mx, 14) for mx in mixes], rotation=90, fontsize=6.5)
        elif len(reps) > 30:
            ax2.set_xticks([])
            ax2.set_xlabel("Replicates, in table order", fontsize=7)
        else:
            ax2.set_xticks(range(len(vals)))
            short = [r["label"].split("·")[-1].strip()[-10:] for r in reps]
            ax2.set_xticklabels(short, rotation=90 if len(reps) > 8 else 45, fontsize=7 if len(reps) <= 12 else 5.5)
        ax2.set_title(f"{SHORT.get(ik, ik)} by replicate. Line: included mean." if not grouped else "St (kPa). Lines: S1, S2", fontsize=8, loc="left")

        # one page per replicate
        for i, (rep, m, why) in enumerate(zip(reps, mask, reasons)):
            res = rep["res"]
            fig = plt.figure(figsize=(W, H))
            frame(fig, i + 2, rep["label"], f"{rep['file']} · " + (_group(rep) + " · " if grouped else "") + ("Included" if m else f"Excluded · {why}") + f" · {res['segment']}")
            pl = res["plot"]
            if not pl["series"]:
                fig.text(0.1, 0.7, "Peak load typed in. There is no recorded curve for this specimen.", fontsize=10, color="#4A4A47")
            ax = fig.add_axes([0.1, 0.52, 0.83, 0.37]) if pl["series"] else None
            for s in pl["series"] if ax else []:
                xs, ys = [p[0] for p in s["pts"]], [p[1] for p in s["pts"]]
                if s["cls"] == "raw":
                    ax.plot(xs, ys, ".", ms=2.4, color=GREY, label=_plain(s["name"]), zorder=3)
                else:
                    ax.plot(xs, ys, "-", lw=1.6, color=ORANGE, label=_plain(s["name"]))
            for ln in pl.get("lines", []) if ax else []:
                ax.plot([p[0] for p in ln["pts"]], [p[1] for p in ln["pts"]], "--", lw=1.1, color=NAVY, label=_plain(ln["name"]))
            for p in pl.get("points", []) if ax else []:
                if p["x"] is None or p["y"] is None:
                    continue
                ax.plot([p["x"]], [p["y"]], "o", ms=4, mfc="white", mec=NAVY)
                ax.annotate(_plain(p["name"]), (p["x"], p["y"]), xytext=(4, 4), textcoords="offset points", fontsize=7, color=NAVY)
            if ax:
                ax.set_xlabel(_plain(pl["x"]))
                ax.set_ylabel(_plain(pl["y"]))
                ax.set_xlim(left=0)
                ax.set_ylim(bottom=0)
                ax.legend(fontsize=7, frameon=False)
            y = 0.47
            fig.text(0.07, y, "Outputs", weight="bold", color=NAVY, fontsize=10)
            rows = [("Output", "Value", "Unit")]
            for o in spec["outputs"]:
                v = res["outputs"].get(o["key"])
                rows.append((_plain(o["label"]), (f"{v:.4g}" if o.get("sci") and v is not None else _fmt(v, o["dp"])), _plain(o["unit"])))
            table(fig, 0.07, y - 0.022, rows, [0.32, 0.1, 0.08], size=7.5, line=0.0165)
            fig.text(0.6, y, "Specimen and checks", weight="bold", color=NAVY, fontsize=10)
            ch = res["checks"]
            rows = [(d["label"], f"{res['dims'].get(d['key']):.2f} mm" if res["dims"].get(d["key"]) is not None else "–") for d in spec["dims"]]
            if grouped:
                rows = [("Subset", _group(rep))] + rows
                for x in _extras_for(run["settings"]):
                    if res["dims"].get(x["key"]) is not None:
                        rows.append((x["label"][:26], f"{res['dims'][x['key']]:g} {x['unit']}".strip()))
                if res["dims"].get("cracked"):
                    rows.append(("Cracked aggregate", "Yes"))
            rt = ch["rate"]
            rows.append(("Loading rate", f"{_ok(rt.get('ok'))} {rt['value']:.4g} {spec['rate_unit']}" if rt.get("value") is not None else "–"))
            hz = ch["hz"]
            rows.append(("Sampling", f"{_ok(hz.get('ok'))} {hz['value']:.1f} Hz" if hz.get("value") is not None else "–"))
            rows.append(("Dimensions", _ok(ch["dims"]["ok"])))
            yy = table(fig, 0.6, y - 0.022, rows, [0.17, 0.16], size=7.5, bold_first=False, line=0.0165)
            yy -= 0.01
            for w in res["warnings"][:6]:
                for k, ln in enumerate(_wrap("! " + _plain(w), 60)[:3]):
                    fig.text(0.6 + (0.008 if k else 0), yy, ln, fontsize=7, color="#8A2E0A")
                    yy -= 0.014
            for nt in res["notes"][:4]:
                for ln in _wrap(_plain(nt), 62)[:3]:
                    fig.text(0.6, yy, ln, fontsize=7, color="#4A4A47")
                    yy -= 0.014
            pass

        # methods page
        fig = plt.figure(figsize=(W, H))
        frame(fig, pages, "Methods and references", f"{spec['name']} · {_std_plain(spec, run['settings'])}")
        y = 0.89
        for para in _method_text(run["test"], run["settings"]):
            for ln in _wrap(para, 105):
                fig.text(0.07, y, ln, fontsize=8)
                y -= 0.016
            y -= 0.008
        y -= 0.01
        fig.text(0.07, y, "References", weight="bold", color=NAVY, fontsize=10)
        y -= 0.022
        for ref in spec["refs"]:
            for ln in _wrap(ref, 105):
                fig.text(0.07, y, ln, fontsize=8)
                y -= 0.016
            y -= 0.006
        for k, fg in enumerate(figs, 1):
            fg.text(0.93, 0.03, f"Page {k} of {len(figs)}", fontsize=7, color="#6A6862", ha="right")
            pdf.savefig(fg)
            plt.close(fg)
    return bio.getvalue()


def _wrap(s, n):
    words, lines, cur = s.split(), [], ""
    for w in words:
        if len(cur) + len(w) + 1 > n:
            lines.append(cur)
            cur = w
        else:
            cur = (cur + " " + w).strip()
    if cur:
        lines.append(cur)
    return lines


def _method_text(test, st):
    spec = specs.TESTS[test]
    common = (f"Loads were converted to kN, displacements to mm and time to s. Displacement was set to zero at the first point at or above "
              f"{st['start_load']:g} kN. The record ends at the first point after the peak below {st['end_load']:g} kN. "
              f"Loading rate is a line fit of the control displacement vs. time from 25% of peak (rising) to the end of the record. "
              f"Sampling rate is 1 / median time step. Checks warn only.")
    if spec.get("tol_note"):
        common += " " + spec["tol_note"]
    t = {
        "ifit": ["Pre-peak: 6th-order polynomial, integrated at u0/1000 steps. Seating energy 0.5 u_r P_r from the initial slope (T 393 X1.3.1.5). "
                 "Post-peak: 4-term Gaussian sum, bounds ±10 on d and e, f lower bound tried at 0.9, 0.7, 0.5, 0.3, 0.1, 0.05, 0.01, 0.005, 0.001 until R² > 0.997. "
                 "Inflection points are roots of the second derivative with a negative slope. The tangent must stay at or below the curve until it drops to 30% of P_i; "
                 "of the candidates that pass, the steepest is used. Post-peak work is integrated at 0.005 mm steps.",
                 "Gf = Wf / ((r − a) t) × 10^6. FI = Gf / |m| × 0.01. Strength P/(2rt) and secant modulus at u0/2 are extra outputs, not part of T 393.",
                 "Other indices, not part of T 393: CRI = Gf / Pmax (Kaseer et al. 2018). BCI = 0.01 Gf L75 (Majidifard et al. 2021), with L75 the LLD where the load falls to 75% of peak after the peak, on the fitted curve in fitted mode and the recorded data in raw mode."],
        "idealct": ["Wf is the trapezoid area of the recorded curve from the start load to 100 N. Gf = Wf / (D t) × 10^6. "
                    "l85, l75, l65 are the first crossings after the peak (on the fitted curve in fitted mode, on the recorded data in raw mode). "
                    "|m75| is a least-squares line through all recorded points between l85 and l65, in N/m. CT index = (t/62)(l75/D)(Gf/|m75|) × 10^6.",
                    "Nflex (Yin et al. 2018): stress σ = 2P/(πtD), strain ε = μ Δ / D in %. T_inf is the area under σ–ε to the inflection point of the post-peak fit "
                    "(same routine as I-FIT). Nflex = T_inf / |s|, with s the σ–ε slope at the inflection point. μ is 0.35 or 0.15 + 0.35/(1 + exp(a + b S_c)), "
                    "S_c = Pmax/Δ_Pmax in kN/m; Ndesign a = −1.78, b = 6.45e-5; 7% air voids a = 0.25, b = 5.21e-5."],
        "donut": ["Wf is the trapezoid area of the recorded data from the contact load to termination. Gf = Wf / ((D − d) t) × 10^6. "
                  "Fitted mode follows draft Appendix A: cubic within ±0.5 mm of the recorded peak gives P100 and l100; a 4-term Gaussian with scaled bounds "
                  "(d within ±1.5 P100, e within l′100 ± L, f lower bound 0.20L down to 0.01L) is accepted at R² ≥ 0.997 with a monotonic drop to P75. "
                  "A rise of up to 0.5% of P100 just after the cubic peak is tolerated. |S75| is the secant from (l100, P100) to (l75, 0.75 P100). DI = Gf / |S75| × 0.001.",
                  "Nominal strength P100/((D − d) t) and secant modulus at l100/2 are extra outputs, not part of the draft."],
        "scb": ["Load vs. average LLD. W is the trapezoid area to u_c. The tail P = c/u² is fitted by least squares to post-peak points below 60% of peak; "
                "W_tail = c/u_c. When the record starts at 0.3 kN or more, triangle OO′A = P_0²/(2S) is added (T 394 Note 2). Gf = (W + W_tail + triangle) / ((r − a) t).",
                "K_IC = Y σ0 √(πa), σ0 = P/(2rt), Y = 4.782 − 1.219(a/r) + 0.063 exp(7.045 a/r). Stiffness S uses the SLT-SCB window method: "
                "a window of 15% of the pre-peak points, best R²_raw − 0.05 l_m², l_m = P_avg/P_max − 0.5."],
        "sltscb": ["G_f-pre = trapezoid area to the peak / ((r − a) t). Loading stiffness S: a window of 15% of the pre-peak points is moved along the ascending branch; "
                   "the window with the highest R²_penalized = R²_raw − 0.05 l_m² is used, with l_m = P_avg/P_max − 0.5. LCI = G_f-pre / S."],
        "dct": ["Gf = area under load vs. CMOD to 100 N / (B (W − a)), by the quadrangle rule. Raw mode (the default) uses the measured CMOD. "
                "Fitted mode replaces CMOD with a least-squares line of CMOD vs. time over the record (D7313 8.1), CMOD_fit = slope × time, and needs a time column. "
                "The CMOD rate check uses the slope of that line.",
                "Other index, not part of D7313: FST = Gf / Sf (Zhu et al. 2017), with fracture strength Sf = 2 Pmax (3W − a) / (B a²), a the ligament length and W the distance from the load line to the back edge (Apeagyei et al. 2006). FST is reported in 10^-6 m."],
        "idt": ["S_t = 2 P_f / (π b D), with P_f the peak load (T 322, 12.3). Creep compliance is not computed."],
        "htidt": ["S_t,HT = 2000 P_max / (π t D), kPa, with P_max in N and t, D in mm (D8666, Eq 1). The record ends where the load drops below 100 N."],
        "tsr": ["S_t = 2000 P / (π t D), kPa, with P the peak load in N, t the thickness just before the test and D the diameter, both in mm "
                "(T 283 and D4867, Eq 1). S1 is the mean of the dry subset and S2 the mean of the conditioned subset, included specimens only. "
                + ("TSR = S2/S1, to two decimals (T 283)." if st.get("tsr_std", "t283") == "t283" else "TSR = 100 S2/S1, in % (D4867, Eq 2)."),
                "Conditioning for this batch: " + str(st.get("cond_label", "–")) + ". "
                + ("T 283 includes one freeze-thaw cycle (−18 ± 3 °C, at least 16 h), then 24 ± 1 h at 60 ± 1 °C, then 2 h at 25 ± 0.5 °C for both subsets. "
                   if st.get("tsr_std", "t283") == "t283" else
                   "D4867 conditions in water at 60 ± 1 °C for 24 h. A freeze-thaw cycle is optional (Note 7) and is reported when used (Note 8). "),
                "Saturation after partial saturation is checked against 70 to 80%. Air voids are checked against 7.0 ± 0.5%. These flag only. "
                "A specimen with only a typed peak load has no rate check. The rate check is a line fit of deformation vs. time; the standards give "
                "50 mm/min with no tolerance, and the tool uses ± 2 mm/min."],
        "idealrt": ["τ_f = 0.356 P_max / (t w), Pa, with w = 0.0191 m (D8360, Eq 1). RT_Index = 6.618 × 10⁻⁵ τ_f / 1 Pa (Eq 2)."]
                   + (["RT_Index at 7% air voids = 0.446 e^(0.1186 AV) RT_Index, for field cores (Note 11)."] if st.get("av7") else []),
    }[test]
    return [common] + t


# ---------------------------------------------------------------- zip
def build_zip(run, body, files=None):
    """files: the loaded test files. When given, the results file with the original data is added."""
    if run["test"] == "hwtt":
        import hwtt_report
        return hwtt_report.build_zip(run, body, files)
    spec = specs.TESTS[run["test"]]
    reps = run["reps"]
    batch = body.get("batch") or {}
    idx = run.get("ok_idx") or list(range(len(reps)))
    inc_in, why_in = body.get("included"), body.get("reasons")
    if inc_in is not None and len(inc_in) != len(reps) and len(inc_in) > max(idx, default=-1):
        inc_in = [inc_in[i] for i in idx]
        why_in = [why_in[i] for i in idx] if why_in else None
    mask = [bool(x) for x in (inc_in or [True] * len(reps))]
    reasons = list(why_in or [""] * len(reps))
    opt = body.get("options") or {}
    proj = _slug(batch.get("project"), "Project")
    mix = _slug(batch.get("mix"), "Mix")
    tname = _slug(spec["name"], run["test"])
    base = f"{proj}_{tname}_{mix}"
    zb = io.BytesIO()
    with zipfile.ZipFile(zb, "w", zipfile.ZIP_DEFLATED) as z:
        for rep, m, why in zip(reps, mask, reasons):
            if not m and not opt.get("include_excluded", True):
                continue
            lab = _slug(rep["label"], "replicate")
            if opt.get("format", "xlsx") == "csv":
                z.writestr(f"{base}_{lab}.csv", _replicate_csv(rep))
            else:
                z.writestr(f"{base}_{lab}.xlsx", _replicate_xlsx(run, rep, batch, m, why))
        z.writestr(f"{base}_summary.xlsx", _summary_xlsx(run, batch, mask, reasons))
        z.writestr(f"{base}_summary.pdf", _pdf(run, batch, mask, reasons))
        if files is not None:
            import session
            z.writestr(f"{base}_results.json", session.pack([(run, body)], files, VERSION))
    return zb.getvalue(), base + ".zip"


# ---------------------------------------------------------------- several mixes in one download
MIX_INFO = [("vma", "Design VMA (%)"), ("nmas", "NMAS (mm)"), ("binder", "Binder content (%)"), ("pg", "Binder PG")]


def _masks(run, item):
    """Included flags and reasons for the stored replicates of one run."""
    reps = run["reps"]
    idx = run.get("ok_idx") or list(range(len(reps)))
    inc, why = item.get("included"), item.get("reasons")
    if inc is not None and len(inc) != len(reps) and len(inc) > max(idx, default=-1):
        inc = [inc[i] for i in idx]
        why = [why[i] for i in idx] if why else None
    return [bool(x) for x in (inc or [True] * len(reps))], list(why or [""] * len(reps))


def batch_xlsx(items, compare=None):
    """One workbook for every mix: a row per mix, then a row per specimen. items: [(run, item)].

    compare: position of the reference mix. Adds where each mix comes from and its difference from the reference."""
    from openpyxl import Workbook
    from openpyxl.chart import BarChart, Reference
    from openpyxl.chart.marker import DataPoint
    from openpyxl.styles import Alignment, Font
    from openpyxl.utils import get_column_letter

    run0 = items[0][0]
    spec = specs.TESTS[run0["test"]]
    grouped, wheel = bool(spec.get("grouped")), run0["test"] == "hwtt"
    bold, unit = Font(bold=True), lambda o: f" ({_plain(o['unit'])})" if o["unit"] else ""
    main = [o for o in spec["outputs"] if o.get("main")]
    index = next(o for o in spec["outputs"] if o["key"] == spec["index"])
    wb = Workbook()
    ws = wb.active
    ws.title = "Mixes"
    info = [(k, l) for k, l in MIX_INFO if any((it.get("batch") or {}).get(k) for _, it in items)]
    head = ["Mix", "Included", "Tested"]
    fmts = [None, "0", "0"]
    nf = lambda o: "0" if not o["dp"] else "0." + "0" * o["dp"]
    if grouped:
        pct = run0["settings"].get("tsr_std", "t283") != "t283"
        head += ["TSR (%)" if pct else "TSR", "S1 dry (kPa)", "S1 COV (%)", "S1 n", "S2 conditioned (kPa)", "S2 COV (%)", "S2 n"]
        fmts += ["0.0" if pct else "0.00", "0", "0.0", "0", "0", "0.0", "0"]
    else:
        for o in main:
            head += [_plain(o["label"]) + unit(o), f"{o['key']} SD", f"{o['key']} COV (%)"]
            fmts += [nf(o), nf(o), "0.0"]
    if compare is not None:
        ref = min(max(int(compare), 0), len(items) - 1)
        head += [f"{'TSR' if grouped else index['key']} vs. {(items[ref][1].get('batch') or {}).get('mix') or 'reference'} (%)", "Temperature", "Data mode", "Standard", "Source"]
        fmts += ["+0.0;-0.0;0.0", None, None, None, None]
    head += [l for _, l in info]
    fmts += [None] * len(info)
    ws.append(head)
    wr = wb.create_sheet("Specimens")
    ext = _extras_for(run0["settings"]) if grouped else []
    outs = spec["outputs"]
    wr.append(["Mix", "Wheel" if wheel else "Specimen", "File"] + (["Subset"] if grouped else []) + ["Status", "Reason"]
              + [d["label"] + " (mm)" for d in spec["dims"]] + ["Air voids (%)"]
              + [x["label"] + (f" ({x['unit']})" if x["unit"] else "") for x in ext if x["key"] != "av"]
              + [_plain(o["label"]) + unit(o) for o in outs] + ["Warnings"])
    for run, it in items:
        mask, why = _masks(run, it)
        b = it.get("batch") or {}
        name = str(b.get("mix") or "Mix")
        row = [name, sum(mask), len(mask)]
        if grouped:
            sm = _tsr(run, mask)
            row += [_num(sm["tsr"])]
            for g in ("dry", "cond"):
                row += [_num(sm[g]["mean"]), _num(sm[g]["cov"]), sm[g]["n"]]
        else:
            for o in main:
                s = core.stats([r["res"]["outputs"].get(o["key"]) for r, m in zip(run["reps"], mask) if m])
                row += [_num(s["mean"]), _num(s["sd"]), _num(s["cov"])]
        if compare is not None:
            st = run["settings"]
            row += [None, f"{b.get('temp')} °{b.get('temp_unit', 'C')}" if b.get("temp") else None, {"fitted": "Fitted", "raw": "Raw"}.get(st.get("mode")) if not wheel else None,
                    "AASHTO T 324-23" if wheel else _std_plain(spec, st), it.get("source")]
        ws.append(row + [b.get(k) or None for k, _ in info])
        for rep, m, w in zip(run["reps"], mask, why):
            d = rep["res"].get("dims") or rep.get("dims") or {}
            wr.append([name, rep["label"], rep["file"]] + ([_group(rep)] if grouped else []) + ["Included" if m else "Excluded", "" if m else w]
                      + [_num(d.get(x["key"])) for x in spec["dims"]] + [_num(d.get("av"))]
                      + [_num(d.get(x["key"])) for x in ext if x["key"] != "av"]
                      + [_num(rep["res"]["outputs"].get(o["key"])) for o in outs]
                      + [" | ".join(_plain(w_) for w_ in rep["res"]["warnings"])])
    col = 4 if grouped else head.index(_plain(index["label"]) + unit(index)) + 1
    if compare is not None:
        at = next(k for k, h in enumerate(head, 1) if " vs. " in str(h))
        base = ws.cell(ref + 2, col).value
        same = len({r["settings"].get("tsr_std") for r, _ in items}) == 1  # TSR is a ratio in T 283 and a percent in D4867
        for r_ in range(2, ws.max_row + 1):
            v = ws.cell(r_, col).value
            if same and isinstance(v, (int, float)) and base:
                ws.cell(r_, at).value = 100 * (v / base - 1)
    for row in ws.iter_rows(min_row=2):
        for c, f in zip(row, fmts):
            if f:
                c.number_format = f
    k0 = len(wr[1]) - len(outs)  # first output column, counted from 1
    for row in wr.iter_rows(min_row=2):
        for c, o in zip(row[k0 - 1:], outs):
            c.number_format = nf(o)
    for sh in (ws, wr):
        sh.freeze_panes = "B2" if sh is ws else "C2"
        sh.auto_filter.ref = sh.dimensions
        for c in sh[1]:
            c.font = bold
            c.alignment = Alignment(wrap_text=True, vertical="top")
            sh.column_dimensions[get_column_letter(c.column)].width = 13
        sh.column_dimensions["A"].width = max(14, min(40, 2 + max(len(str(c.value or "")) for c in sh["A"])))
    wr.column_dimensions["B"].width = wr.column_dimensions["C"].width = 22
    if len(items) > 1:
        ch = BarChart()
        ch.type, ch.style, ch.legend = "bar", 10, None
        ch.title = f"{head[col - 1]} by mix"
        ch.add_data(Reference(ws, min_col=col, min_row=2, max_row=1 + len(items)))
        ch.set_categories(Reference(ws, min_col=1, min_row=2, max_row=1 + len(items)))
        ch.series[0].graphicalProperties.solidFill = ORANGE.lstrip("#")
        for k, (_, it) in enumerate(items):  # the color picked for each mix on the page
            c = str((it.get("batch") or {}).get("color") or "")
            if re.fullmatch(r"#[0-9A-Fa-f]{6}", c):
                pt = DataPoint(idx=k)
                pt.graphicalProperties.solidFill = c.lstrip("#")
                ch.series[0].dPt.append(pt)
        ch.x_axis.scaling.orientation = "maxMin"
        ch.x_axis.delete = ch.y_axis.delete = False
        ch.y_axis.scaling.min = 0
        ch.width, ch.height = 18, max(6, 2.5 + 0.8 * len(items))
        ws.add_chart(ch, f"A{len(items) + 4}")
    if compare is not None:  # the mixes can have different settings, listed on the first sheet
        bio = io.BytesIO()
        wb.save(bio)
        return bio.getvalue()
    w3 = wb.create_sheet("Settings")
    if wheel:
        import hwtt_report
        rows = hwtt_report._settings_rows(run0["settings"])
    else:
        rows = _settings_rows(run0["test"], run0["settings"])
    b0 = {k: v for k, v in (items[0][1].get("batch") or {}).items() if k not in ("mix", *[k for k, _ in MIX_INFO])}
    w3.append(["Test", spec["name"]])
    for k, v in [r for r in _batch_rows(b0) if r[1] not in ("–", "", None)] + rows + [("Change from the standard", d) for d in run0["settings"].get("deviations", [])]:
        w3.append([k, v])
    w3.append(["Tool", f"Mix Test Analyzer v{VERSION}"])
    w3.column_dimensions["A"].width, w3.column_dimensions["B"].width = 30, 70
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


def build_mixes_zip(items, options, files=None):
    """A folder per mix with its own report, plus one workbook and one results file for all of them."""
    import session
    b0 = items[0][1].get("batch") or {}
    test = _slug(specs.TESTS[items[0][0]["test"]]["name"], items[0][0]["test"])
    base = f"{_slug(b0.get('project'), 'Project')}_{test}"
    zb, used = io.BytesIO(), set()
    with zipfile.ZipFile(zb, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{base}_all-mixes.xlsx", batch_xlsx(items))
        z.writestr(f"{base}_results.json", session.pack(items, files or {}, VERSION))
        for run, it in items:
            data, _ = build_zip(run, {**it, "options": options})
            name = folder = _slug((it.get("batch") or {}).get("mix"), "Mix")
            k = 2
            while folder.lower() in used:
                folder, k = f"{name}-{k}", k + 1
            used.add(folder.lower())
            with zipfile.ZipFile(io.BytesIO(data)) as q:
                for n in q.namelist():
                    z.writestr(f"{folder}/{n}", q.read(n))
    return zb.getvalue(), f"{base}_{len(items)}-mixes.zip"
