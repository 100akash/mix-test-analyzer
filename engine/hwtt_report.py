"""HWTT exports: one workbook (or CSV) per wheel, a batch summary workbook, a PDF report and a
settings JSON, packed in one zip. Interpretation parameters are kept apart from the T 324 results."""
import datetime as _dt
import io
import json
import math
import zipfile

import numpy as np

import core
import hwtt
import specs
from report import NAVY, ORANGE, GREY, PAL, MIXPAL, _mixes, VERSION, _batch_rows, _fmt, _num, _plain, _short, _slug, _wrap

SPEC = specs.TESTS["hwtt"]
OUT = {o["key"]: o for o in SPEC["outputs"]}
MAIN = [o for o in SPEC["outputs"] if o.get("main")]
MORE = [o for o in SPEC["outputs"] if not o.get("main") and not o.get("other")]
OTHER = [o for o in SPEC["outputs"] if o.get("other")]
OTHER_NOTE = ("Other parameters are fitted or derived values proposed in the literature. They help explain the curve. "
              "They are not measured values and not part of the T 324-23 result.")


def _lab(o):
    return _plain(o["label"]) + (f" ({_plain(o['unit'])})" if o["unit"] else "")


def _fr_curve(fr, N):
    if not fr or not fr.get("ok"):
        return None
    n = np.asarray(N, float) / 1e4
    return fr["A"] * np.power(np.maximum(n, 1e-9), fr["B"]) + fr["C"] * (np.exp(fr["D"] * np.asarray(N, float)) - 1.0)


def _vp_curve(yn, N):
    if not yn or not yn.get("ok") or "einf" not in yn:
        return None
    N = np.maximum(np.asarray(N, float), 1.0)
    return hwtt.T_FIT * yn["einf"] * np.exp(-np.power(yn["alpha"] / N, yn["gamma"]))


def _settings_rows(st):
    rows = [("Standard", "AASHTO T 324-23"),
            ("Rut depth", "As recorded: mean of the middle five points (−46 to +46 mm), T 324-23"),
            ("Rut limit", f"{st.get('rut_limit', 12.5):g} mm"),
            ("Water set point", "From the result file" if st.get("temp_set") in (None, "") else f"{st['temp_set']:g} °C"),
            ("Temperature check", f"± {st.get('temp_tol', 1.0):g} °C, set by the tool"),
            ("SIP method", "Francken fit, creep tangent at the inflection, stripping tangent at the end (NCAT, NRRA 2025)")]
    return rows


def _end_text(res):
    e = res.get("end") or {}
    return e.get("text") or "–"


def _temp_text(res):
    tc = res.get("temp") or {}
    if tc.get("ok") is None:
        return tc.get("text") or "–"
    if tc["ok"]:
        return f"Within {tc['set']:g} ± {tc['tol']:g} °C"
    return f"Outside {tc['set']:g} ± {tc['tol']:g} °C for about {tc['passes_out']:,.0f} passes (range {tc['min']:.1f} to {tc['max']:.1f} °C)"


# ---------------------------------------------------------------- per wheel
def _wheel_xlsx(run, rep, batch, included, reason):
    from openpyxl import Workbook
    from openpyxl.chart import Reference, ScatterChart, Series
    from openpyxl.styles import Font, PatternFill

    res = rep["res"]
    o = res["outputs"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    head = Font(bold=True, color="FFFFFF")
    fill = PatternFill("solid", fgColor=NAVY[1:])
    bold = Font(bold=True)

    def section(r, title):
        for c in (1, 2, 3):
            ws.cell(r, c).fill = fill
        ws.cell(r, 1, title).font = head
        return r + 1

    r = 1
    ws.cell(r, 1, "HWTT · AASHTO T 324-23").font = Font(bold=True, size=14)
    ws.cell(r + 1, 1, f"Mix Test Analyzer v{VERSION} · akashto.com/mix-test-analyzer")
    r = 4
    r = section(r, "Wheel")
    files = rep["file"] + (f" + {rep['log']}" if rep.get("log") else "")
    for k, v in [("Label", rep["label"]), ("Files", files), ("Status", "Included" if included else f"Excluded · {reason}"),
                 ("Device", res.get("device") or "–"), ("End of test", _end_text(res)), ("Water temperature", _temp_text(res)),
                 ("Air voids (%)", rep["dims"].get("av", "–"))]:
        ws.cell(r, 1, k); ws.cell(r, 2, v); r += 1
    r += 1
    r = section(r, "Batch and settings")
    for k, v in _batch_rows(batch) + _settings_rows(run["settings"]):
        ws.cell(r, 1, k); ws.cell(r, 2, v); r += 1
    for dv in run["settings"].get("deviations", []):
        ws.cell(r, 1, "Change from the standard"); ws.cell(r, 2, dv); r += 1
    r += 1
    r = section(r, "Results (T 324-23 and the record)")
    for oo in MAIN + MORE:
        ws.cell(r, 1, _lab(oo)); ws.cell(r, 2, _num(o.get(oo["key"]))); r += 1
    r += 1
    r = section(r, "Other parameters (not in T 324-23)")
    ws.cell(r, 1, OTHER_NOTE); r += 1
    for oo in OTHER:
        v = _num(o.get(oo["key"]))
        if v is None and oo["key"].startswith(("P_", "m_")):
            continue
        ws.cell(r, 1, _lab(oo)); ws.cell(r, 2, v); r += 1
    fr = res.get("francken") or {}
    if fr.get("ok"):
        ws.cell(r, 1, "Francken fit: RD = A (N/10,000)^B + C (exp(D N) − 1)")
        ws.cell(r, 2, f"A {fr['A']:.5g}, B {fr['B']:.5g}, C {fr['C']:.5g}, D {fr['D']:.5g} per pass"); r += 1
    r += 1
    if res["warnings"] or res["notes"]:
        r = section(r, "Warnings and notes")
        for w in res["warnings"]:
            ws.cell(r, 1, "Warning"); ws.cell(r, 2, _plain(w)); r += 1
        for n in res["notes"]:
            ws.cell(r, 1, "Note"); ws.cell(r, 2, _plain(n)); r += 1
    m = res.get("machine") or {}
    if any(m.get(k) is not None for k in ("rut", "sd", "sip")):
        r += 1
        r = section(r, "Reported by the machine")
        for k, lab in (("passes", "Passes"), ("rut", "Rut depth (mm)"), ("sd", "Spread, SD (mm)"), ("sip", "SIP (passes, its own method)")):
            ws.cell(r, 1, lab); ws.cell(r, 2, m.get(k)); r += 1
    ws.column_dimensions["A"].width = 62
    ws.column_dimensions["B"].width = 34

    # data
    wd = wb.create_sheet("Data")
    N, rd, T = res["cols"]["N"], res["cols"]["rd"], res["cols"]["temp"]
    fit = _fr_curve(fr, N)
    vp = _vp_curve(res.get("yin"), N)
    heads = ["Passes", "Rut depth (mm)", "Water (°C)", "Francken fit (mm)", "Viscoplastic rut, Yin et al. (mm)"]
    for j, h in enumerate(heads, 1):
        wd.cell(1, j, h).font = bold
    for i in range(len(N)):
        wd.cell(i + 2, 1, float(N[i])); wd.cell(i + 2, 2, float(rd[i]))
        wd.cell(i + 2, 3, float(T[i]) if np.isfinite(T[i]) else None)
        wd.cell(i + 2, 4, float(fit[i]) if fit is not None else None)
        wd.cell(i + 2, 5, float(vp[i]) if vp is not None else None)
    for c in "ABCDE":
        wd.column_dimensions[c].width = 18
    ch = ScatterChart()
    ch.title = "Rut depth vs. passes"
    ch.x_axis.title = "Passes"
    ch.y_axis.title = "Rut depth (mm)"
    ch.y_axis.scaling.orientation = "maxMin"
    ch.style = 13
    n = len(N) + 1
    xs = Reference(wd, min_col=1, min_row=2, max_row=n)
    for col, colour in ((2, "9A968C"), (4, ORANGE[1:])):
        s = Series(Reference(wd, min_col=col, min_row=1, max_row=n), xs, title_from_data=True)
        s.marker.symbol = "none"
        s.graphicalProperties.line.solidFill = colour
        s.graphicalProperties.line.width = 20000
        ch.series.append(s)
    ch.width, ch.height = 18, 10
    ws.add_chart(ch, "D4")

    lg = rep.get("log_data")
    if lg is not None:
        wp = wb.create_sheet("Profile")
        wp.cell(1, 1, "Depth at each point along the wheel path (profile log). Middle five: −46 to +46 mm about the centre.").font = bold
        wp.cell(2, 1, "Passes").font = bold
        for j, p in enumerate(lg["pos"], 2):
            wp.cell(2, j, f"{p:g} mm").font = bold
        for i in range(len(lg["N"])):
            wp.cell(i + 3, 1, float(lg["N"][i]))
            for j in range(lg["Z"].shape[1]):
                v = lg["Z"][i, j]
                wp.cell(i + 3, j + 2, float(v) if np.isfinite(v) else None)
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


def _wheel_csv(rep):
    res = rep["res"]
    N, rd, T = res["cols"]["N"], res["cols"]["rd"], res["cols"]["temp"]
    fit = _fr_curve(res.get("francken"), N)
    lines = ["passes,rut_mm,water_C,francken_fit_mm"]
    for i in range(len(N)):
        lines.append(f"{N[i]:g},{rd[i]:.4f},{'' if not np.isfinite(T[i]) else f'{T[i]:.2f}'},{'' if fit is None else f'{fit[i]:.4f}'}")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- batch summary
def _summary_xlsx(run, batch, mask, reasons):
    from openpyxl import Workbook
    from openpyxl.styles import Font

    reps = run["reps"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Wheels"
    bold = Font(bold=True)
    outs = MAIN + MORE + OTHER
    head = ["Wheel", "Files", "Status", "Air voids (%)", "End of test", "Water"] + [_lab(o) for o in outs] + ["Warnings"]
    for j, h in enumerate(head, 1):
        ws.cell(1, j, h).font = bold
    for i, (rep, m, why) in enumerate(zip(reps, mask, reasons), 2):
        res = rep["res"]
        row = [rep["label"], rep["file"] + (f" + {rep['log']}" if rep.get("log") else ""), "Included" if m else f"Excluded · {why}",
               rep["dims"].get("av"), _end_text(res), _temp_text(res)] + \
              [_num(res["outputs"].get(o["key"])) for o in outs] + [" ".join(_plain(w) for w in res["warnings"])]
        for j, v in enumerate(row, 1):
            ws.cell(i, j, v)
    ws.column_dimensions["A"].width = 20
    ws.column_dimensions["B"].width = 34
    w2 = wb.create_sheet("Stats")
    w2.cell(1, 1, "HWTT · AASHTO T 324-23").font = Font(bold=True, size=13)
    r = 3
    for j, h in enumerate(["Output", "Unit", "Mean", "SD", "n", "Min", "Max"], 1):
        w2.cell(r, j, h).font = bold
    r += 1
    for o in MAIN + MORE:
        vals = [res["res"]["outputs"].get(o["key"]) for res, mm in zip(reps, mask) if mm]
        vals = [v for v in vals if v is not None and math.isfinite(v)]
        if not vals:
            continue
        sd = float(np.std(vals, ddof=1)) if len(vals) > 1 else None
        for j, v in enumerate([_plain(o["label"]), _plain(o["unit"]), float(np.mean(vals)), sd, len(vals), min(vals), max(vals)], 1):
            w2.cell(r, j, v)
        r += 1
    rc = (run.get("extra") or {}).get("replicates")
    if rc:
        r += 1
        w2.cell(r, 1, "Left vs. right: rut depth difference (NCAT 2020 allowable difference between two wheels of one run)").font = bold
        r += 1
        for j, h in enumerate(["Passes", "Difference (mm)", "Allowed (mm)", "Within"], 1):
            w2.cell(r, j, h).font = bold
        r += 1
        for row in rc:
            for j, v in enumerate([row["N"], row["diff"], row["allow"], "Yes" if row["ok"] else "No"], 1):
                w2.cell(r, j, v)
            r += 1
    w2.column_dimensions["A"].width = 46
    w3 = wb.create_sheet("Batch and settings")
    rr = 1
    for k, v in _batch_rows(batch) + _settings_rows(run["settings"]):
        w3.cell(rr, 1, k); w3.cell(rr, 2, v); rr += 1
    for dv in run["settings"].get("deviations", []):
        w3.cell(rr, 1, "Change from the standard"); w3.cell(rr, 2, dv); rr += 1
    w3.column_dimensions["A"].width = 30
    w3.column_dimensions["B"].width = 80
    bio = io.BytesIO()
    wb.save(bio)
    return bio.getvalue()


# ---------------------------------------------------------------- PDF
METHODS = [
    "Rut depth is taken as recorded. For the InstroTek SmarTracker this is the mean of the middle five points, −46 to +46 mm about the "
    "centre, as T 324-23 asks. Rut depth recorded as negative is flipped, and inches are converted to mm. Rut at 5,000, 10,000, 15,000 and "
    "20,000 passes is read by linear interpolation. Passes to the rut limit are the first crossing of the limit.",
    "The water temperature is checked against the set point in the result file (or the value entered) ± 1 °C. This is a tool check. "
    "The end of the test is read from the result file. When the file gives no reason and the spread of the middle points reached the "
    "machine's 3.5 mm default, the stop is reported as inferred.",
    "SIP: T 324-23 defines SIP graphically. The tool follows the method NCAT recommended (Yin, Chen and Li 2025): the Francken model "
    "RD = A N^B + C (exp(D N) − 1) is fitted to the whole curve; the creep line is the tangent at the inflection point (least slope); the "
    "stripping line is the tangent at the last pass; SIP is where they meet. With no inflection inside the test there is no SN and no SIP.",
    "Other parameters, not in T 324-23. Yin et al. (2014): RD = ρ [ln(LC_ult/LC)]^(−1/β) gives LC_SN = LC_ult exp(−(β + 1)/β); the "
    "Tseng-Lytton model ε_vp = ε∞ exp(−(α/N)^γ) is fitted up to LC_SN; the stripping strain after LC_SN is fitted to ε0 (exp(λ (N − LC_SN)) − 1); "
    "LC_ST is the passes after LC_SN for stripping alone to reach the rut limit. CRD (Yin et al. 2020) is the viscoplastic rut at 20,000 passes. RRI = N (1 − RD), RD in inches (Wen et al. 2016). "
    "SN is the inflection of the Francken fit (NCAT).",
    "Profile log (when added): the depth at each point along the wheel path. The deepest point and its position show how even the rut is "
    "across the track. Left vs. right: the difference in rut depth at each checkpoint is compared "
    "with the NCAT (2020) allowable difference between two wheels of one run (2.3, 3.9, 4.6 and 4.7 mm at 5,000, 10,000, 15,000 and 20,000 passes).",
]


def _pdf(run, batch, mask, reasons):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages

    plt.rcParams.update({"figure.max_open_warning": 0, "font.size": 8.5, "font.family": "DejaVu Sans", "axes.edgecolor": "#4A4A47",
                         "axes.labelcolor": "#1C1C1A", "xtick.color": "#4A4A47", "ytick.color": "#4A4A47"})
    reps = run["reps"]
    st = run["settings"]
    figs = []  # page numbers are written once the page count is known
    bio = io.BytesIO()
    W, H = 8.5, 11
    stamp = _dt.date.today().isoformat()
    limit = st.get("rut_limit", 12.5)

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
            for cell, w in zip(row, widths):
                fig.text(xx, y - i * line, str(cell), fontsize=size, weight="bold" if (bold_first and i == 0) else "normal",
                         color=NAVY if (bold_first and i == 0) else "#1C1C1A")
                xx += w
        return y - len(rows) * line

    def rut_axes(ax, xmax, ymax):
        ax.set_xlim(0, max(xmax, 1000) * 1.02)
        ax.set_ylim(max(ymax, limit or 0) * 1.06, 0)
        ax.set_xlabel("Passes")
        ax.set_ylabel("Rut depth (mm)")
        ax.grid(color="#ECE9E1", lw=0.6)
        for s in ("top", "right"):
            ax.spines[s].set_visible(False)

    with PdfPages(bio) as pdf:
        fig = plt.figure(figsize=(W, H))
        b = batch or {}
        sub = " · ".join(x for x in [b.get("project"), b.get("mix"), f"{len(reps)} wheels · {sum(mask)} included"] if x)
        frame(fig, 1, "HWTT summary report", sub + f" · Generated {stamp}")
        y = 0.9
        fig.text(0.07, y, "Batch", weight="bold", color=NAVY, fontsize=10)
        table(fig, 0.07, y - 0.02, _batch_rows(batch), [0.16, 0.25], bold_first=False)
        fig.text(0.52, y, "Protocol and settings", weight="bold", color=NAVY, fontsize=10)
        rows = [(k, "\n".join(_wrap(v, 40))) for k, v in _settings_rows(st)]
        yy = y - 0.02
        for k, v in rows:
            fig.text(0.52, yy, k, fontsize=7.5)
            fig.text(0.66, yy, v, fontsize=7.5, va="top")
            yy -= 0.017 * max(1, v.count("\n") + 1)
        y = min(0.72, yy - 0.01)
        if st.get("deviations"):
            fig.text(0.07, y, "Changed from T 324-23: " + " ".join(st["deviations"]), fontsize=8, color="#8A2E0A")
            y -= 0.025
        fig.text(0.07, y, "Results by wheel", weight="bold", color=NAVY, fontsize=10)
        keys = ["RD5k", "RD_end", "N_end", "N_limit", "SIP", "CS", "SS"]
        heads = ["Wheel", "Rut 5k mm", "Rut end mm", "Passes", "To limit", "SIP", "CS", "SS", "Status"]
        trows = [heads]
        for rep, m, why in zip(reps, mask, reasons):
            o = rep["res"]["outputs"]
            trows.append([_short(rep["label"], 19)] + [_fmt(o.get(k), OUT[k]["dp"]) for k in keys] + ["Included" if m else ("Excluded · " + why)[:24]])
        wcol = [0.145, 0.085, 0.095, 0.075, 0.08, 0.08, 0.07, 0.07, 0.16]
        body, LINE = trows[1:], 0.017

        def more(sub):
            """Start another summary page and return its top."""
            f = plt.figure(figsize=(W, H))
            frame(f, 0, "HWTT summary report", sub)
            return f, 0.9
        n = max(1, int((y - 0.022 - 0.09) / LINE) - 1)
        y = table(fig, 0.07, y - 0.022, [heads] + body[:n], wcol)
        done = n
        while done < len(body):
            fig, y = more("Results by wheel, continued")
            n = int((0.9 - 0.022 - 0.09) / LINE) - 1
            y = table(fig, 0.07, y - 0.005, [heads] + body[done:done + n], wcol)
            done += n
        fig.text(0.07, y - 0.004, f"CS and SS in mm/1,000 passes. Rut limit {limit:g} mm. SIP: Francken tangents (NCAT).", fontsize=7, color="#6A6862")
        y -= 0.03
        rc = (run.get("extra") or {}).get("replicates")
        if rc:
            fig.text(0.07, y, "Left vs. right", weight="bold", color=NAVY, fontsize=10)
            rr = [["Passes"] + [f"{r['N']:,}" for r in rc], ["Difference mm"] + [f"{r['diff']:.2f}" for r in rc],
                  ["Allowed mm"] + [f"{r['allow']:g}" for r in rc], ["Within"] + ["Yes" if r["ok"] else "No" for r in rc]]
            y = table(fig, 0.07, y - 0.022, rr, [0.15] + [0.1] * len(rc))
            fig.text(0.07, y - 0.004, "NCAT (2020) allowable difference between two wheels of one run.", fontsize=7, color="#6A6862")
            y -= 0.03
        warn = [(rep["label"], w) for rep in reps for w in rep["res"]["warnings"]]
        if warn:
            if y < 0.3 and len(reps) > 4:
                fig, y = more("Warnings and curves")
            fig.text(0.07, y, "Warnings", weight="bold", color=NAVY, fontsize=10)
            y -= 0.02
            for lab, w in warn[:8]:
                for k, ln in enumerate(_wrap(f"{lab}: {_plain(w)}", 120)):
                    fig.text(0.07, y, ln, fontsize=7.5, color="#8A2E0A")
                    y -= 0.015
            if len(warn) > 8:
                fig.text(0.07, y, f"{len(warn) - 8} more on the wheel pages.", fontsize=7.5, color="#8A2E0A")
                y -= 0.015
            y -= 0.01
        many = len(reps) > 6
        groups_ = _mixes([r["label"] for r in reps]) if many else None
        mixes = list(dict.fromkeys(groups_)) if groups_ else []
        if len(mixes) > 20:
            mixes = []
        tab = [matplotlib.colors.to_hex(c) for c in matplotlib.colormaps["tab20"].colors]
        nleg = (len(mixes) + 1 if mixes else len(reps) if len(reps) <= 20 else 0) if many else 0
        leg_h = 0.012 * math.ceil(nleg / 3) + 0.03 if nleg else 0
        if y - 0.12 - leg_h < (0.3 if many else 0.16) and (many or y < 0.24):
            fig, y = more("Curves")
        bot = 0.08 + leg_h
        ph = max(0.16, y - 0.04 - bot)
        if many:
            bot, ph = y - 0.04 - min(ph, 0.5), min(ph, 0.5)
        ax = fig.add_axes([0.11, bot, 0.82, ph])
        seen = set()
        xmax = 0
        for i, (rep, m) in enumerate(zip(reps, mask)):
            c = rep["res"]["cols"]
            xmax = max(xmax, float(c["N"][-1]))
            if mixes:
                k = mixes.index(groups_[i])
                col = MIXPAL[k] if len(mixes) <= 8 else tab[k]
                lab = _short(groups_[i], 34) if m and groups_[i] not in seen else None
                seen.add(groups_[i] if m else None)
            else:
                col = PAL[i % len(PAL)] if not many else tab[i % 20]
                lab = _short(rep["label"], 34) + ("" if m else " (excluded)")
            ax.plot(c["N"], c["rd"], lw=(1.1 if many else 1.4) if m else 0.9, ls="-" if m else "--", color=col if m else GREY, label=lab)
        if mixes and not all(mask):
            ax.plot([], [], ls="--", color=GREY, lw=0.9, label="Excluded")
        if limit:
            ax.axhline(limit, color="#B03A2E", lw=0.8, ls=":")
        rut_axes(ax, xmax, max(float(np.nanmax(r["res"]["cols"]["rd"])) for r in reps))
        if not many:
            ax.legend(frameon=False, fontsize=7.5, loc="upper right")
        elif nleg:
            ax.legend(frameon=False, fontsize=6.5, ncol=3, loc="upper left", bbox_to_anchor=(0, -0.045 / ph), borderaxespad=0)
        ax.set_title("Rut depth vs. passes" + (", coloured by mix" if mixes else ""), fontsize=9, loc="left")

        for i, (rep, m, why) in enumerate(zip(reps, mask, reasons)):
            res = rep["res"]
            o = res["outputs"]
            fig = plt.figure(figsize=(W, H))
            files = rep["file"] + (f" + {rep['log']}" if rep.get("log") else "")
            sub = f"{files} · " + ("Included" if m else f"Excluded · {why}") + f" · {_end_text(res)}"
            frame(fig, i + 2, rep["label"], sub if len(sub) <= 120 else sub[:117] + "…")
            c = res["cols"]
            has_prof = rep.get("log_data") is not None
            ax = fig.add_axes([0.11, 0.665, 0.82, 0.225])
            ax.plot(c["N"], c["rd"], ".", ms=1.6, color=GREY, label="Recorded")
            fr = res.get("francken") or {}
            xs = np.linspace(max(float(c["N"][0]), 1.0), float(c["N"][-1]), 300)
            fc = _fr_curve(fr, xs)
            if fc is not None:
                ax.plot(xs, fc, color=ORANGE, lw=1.6, label="Francken fit")
            if fr.get("creep") and fr.get("SIP") == fr.get("SIP"):
                sip = fr["SIP"]
                (s1, b1), (s2, b2) = fr["creep"], fr["strip"]
                x1 = np.array([0, min(float(c["N"][-1]), sip * 1.15)])
                x2 = np.array([max(0, sip * 0.7), float(c["N"][-1])])
                ax.plot(x1, s1 * x1 + b1, "--", color=NAVY, lw=1.1, label="Creep and stripping tangents")
                ax.plot(x2, s2 * x2 + b2, "--", color=NAVY, lw=1.1)
                ax.plot([sip], [s1 * sip + b1], "o", mfc="white", mec=NAVY, ms=6)
                ax.annotate(f"SIP {sip:,.0f}", (sip, s1 * sip + b1), xytext=(-8, -12), textcoords="offset points", ha="right", color=NAVY, fontsize=8)
            if limit:
                ax.axhline(limit, color="#B03A2E", lw=0.8, ls=":")
            rut_axes(ax, float(c["N"][-1]), float(np.nanmax(c["rd"])))
            ax.legend(frameon=False, fontsize=7.5, loc="upper right")
            if np.isfinite(c["temp"]).any():
                at = fig.add_axes([0.11, 0.585, 0.82, 0.045], sharex=ax)
                at.plot(c["N"], c["temp"], color=NAVY, lw=0.7)
                tc = res.get("temp") or {}
                if tc.get("set") is not None:
                    at.axhspan(tc["set"] - tc["tol"], tc["set"] + tc["tol"], color="#E3F1E6")
                at.set_ylabel("Water °C", fontsize=7)
                at.tick_params(labelsize=7)
                for s in ("top", "right"):
                    at.spines[s].set_visible(False)
                plt.setp(ax.get_xticklabels(), visible=True)
            yb = 0.535
            if has_prof:
                lg = rep["log_data"]
                ap = fig.add_axes([0.11, 0.375, 0.38, 0.13])
                picks = [n for n in (1000, 5000, 10000, 15000, 20000) if n <= lg["N"][-1]] + [float(lg["N"][-1])]
                shades = ["#C9C5BA", "#9A968C", "#6A6862", "#3A3A38", NAVY, NAVY]
                for k, n in enumerate(dict.fromkeys(picks)):
                    j = int(np.argmin(np.abs(lg["N"] - n)))
                    ap.plot(lg["pos"], lg["Z"][j], color=shades[min(k, 5)], lw=1.1, label=f"{lg['N'][j]:,.0f}")
                cpos = 0.5 * (lg["pos"].min() + lg["pos"].max())
                ap.axvspan(cpos - 46 - 11.5, cpos + 46 + 11.5, color="#F0EEE8")
                ap.invert_yaxis()
                ap.set_xlabel("Position along the wheel path (mm)", fontsize=7)
                ap.set_ylabel("Rut depth (mm)", fontsize=7)
                ap.tick_params(labelsize=7)
                ap.set_title("Profile log. Shaded: middle five.", fontsize=7.5, loc="left")
                ap.legend(frameon=False, fontsize=6, ncol=2, title="Passes", title_fontsize=6)
                for s in ("top", "right"):
                    ap.spines[s].set_visible(False)
            x0 = 0.56 if has_prof else 0.07
            x0 = 0.56
            fig.text(x0, yb, "Results (T 324-23)", weight="bold", color=NAVY, fontsize=9.5)
            rows = [(_lab(oo), _fmt(o.get(oo["key"]), oo["dp"])) for oo in MAIN + MORE]
            yy = table(fig, x0, yb - 0.02, rows, [0.28, 0.1], bold_first=False, size=7.5, line=0.0155)
            ox, oyt = (0.07, 0.315) if has_prof else (0.07, yb)
            fig.text(ox, oyt, "Other parameters (not in T 324-23)", weight="bold", color=NAVY, fontsize=9.5)
            orows = [(_lab(oo)[:86], _fmt(o.get(oo["key"]), oo["dp"])) for oo in OTHER
                     if not (oo["key"].startswith(("P_", "m_")) and o.get(oo["key"]) is None)]
            table(fig, ox, oyt - 0.02, orows, [0.43, 0.05], bold_first=False, size=6.6, line=0.0132)
            notes = [("Warning", w) for w in res["warnings"]] + [("Note", n) for n in res["notes"]]
            mm = res.get("machine") or {}
            if mm.get("sip") is not None or mm.get("sd") is not None:
                notes.append(("Note", "Reported by the machine: SIP " + ("–" if mm.get("sip") is None else f"{mm['sip']:,.0f} passes (its own method)")
                              + ("" if mm.get("sd") is None else f", spread of the middle points SD {mm['sd']:.2f} mm") + "."))
            yn = yy - 0.02
            for kind, t in notes[:8]:
                for ln in _wrap(f"{kind}: {_plain(t)}", 62):
                    if yn < 0.06:
                        break
                    fig.text(0.56, yn, ln, fontsize=6.8, color="#8A2E0A" if kind == "Warning" else "#4A4A47")
                    yn -= 0.0125

        fig = plt.figure(figsize=(W, H))
        frame(fig, 0, "Methods and references", "HWTT · AASHTO T 324-23")
        y = 0.9
        for para in METHODS + [OTHER_NOTE]:
            for ln in _wrap(para, 118):
                fig.text(0.07, y, ln, fontsize=7.8)
                y -= 0.0145
            y -= 0.008
        y -= 0.01
        fig.text(0.07, y, "References", weight="bold", color=NAVY, fontsize=10)
        y -= 0.02
        for ref in SPEC["refs"]:
            for ln in _wrap(ref, 118):
                fig.text(0.07, y, ln, fontsize=7.5)
                y -= 0.014
            y -= 0.006
        for k, fg in enumerate(figs, 1):
            fg.text(0.93, 0.03, f"Page {k} of {len(figs)}", fontsize=7, color="#6A6862", ha="right")
            pdf.savefig(fg)
            plt.close(fg)
    return bio.getvalue()


# ---------------------------------------------------------------- zip
def build_zip(run, body):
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
    base = f"{_slug(batch.get('project'), 'Project')}_HWTT_{_slug(batch.get('mix'), 'Mix')}"
    zb = io.BytesIO()
    with zipfile.ZipFile(zb, "w", zipfile.ZIP_DEFLATED) as z:
        for rep, m, why in zip(reps, mask, reasons):
            if not m and not opt.get("include_excluded", True):
                continue
            lab = _slug(rep["label"], "wheel")
            if opt.get("format", "xlsx") == "csv":
                z.writestr(f"{base}_{lab}.csv", _wheel_csv(rep))
            else:
                z.writestr(f"{base}_{lab}.xlsx", _wheel_xlsx(run, rep, batch, m, why))
        z.writestr(f"{base}_batch-summary.xlsx", _summary_xlsx(run, batch, mask, reasons))
        z.writestr(f"{base}_summary.pdf", _pdf(run, batch, mask, reasons))
        settings = {"tool": f"Mix Test Analyzer v{VERSION}", "test": "hwtt", "standard": "AASHTO T 324-23", "batch": batch,
                    "settings": dict(run["settings"]),
                    "wheels": [{"label": r["label"], "file": r["file"], "profile_log": r.get("log"), "mapping": r.get("mapping"),
                                "dimensions": r["dims"], "included": m, "reason": why} for r, m, why in zip(reps, mask, reasons)]}
        z.writestr(f"{base}_settings.json", json.dumps(core.clean(settings), indent=2, ensure_ascii=False))
    return zb.getvalue(), base + ".zip"
