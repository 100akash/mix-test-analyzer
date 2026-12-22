"""Hamburg wheel tracking (AASHTO T 324-23): file readers and analysis.

Each wheel is one replicate. A wheel needs a rut curve: rut depth against passes.
The curve comes from one of these:
  * the SmarTracker result file (.txt with [DATA], [RESULTS] and [GRAPH] blocks),
  * the SmarTracker profile log (.log, a PASS and RUT column plus the depth at each
    point along the wheel path), which also gives the rut profile,
  * any table with a pass column and a rut depth column (CSV, TXT or XLSX).
A profile log added with a result file for the same wheel is paired with it by its data.

Main results follow T 324-23 or are read straight from the record. Fitted parameters
(Francken SIP, Yin et al. 2014, RRI, profile rules) are interpretations and are kept apart.
"""
import math
import re

import numpy as np

CHECK_PASSES = (5000, 10000, 15000, 20000)

# Largest difference between two replicates (left vs right wheel of one run), NCAT 2020, after ASTM C670.
ALLOWABLE = {5000: 2.3, 10000: 3.9, 15000: 4.6, 20000: 4.7}
MID5 = (-46.0, 46.0)  # T 324-23: average the points from -46 to +46 mm about the centre


# ------------------------------------------------------------------ reading
def _text(data):
    if isinstance(data, str):
        return data
    # SmarTracker can save as UTF-16 (Windows "Unicode"); try it before falling back to latin-1
    if data[:2] in (b"\xff\xfe", b"\xfe\xff") or data[:400].count(b"\x00") > 50:
        for enc in ("utf-16", "utf-16-le"):
            try:
                return data.decode(enc).lstrip("\ufeff")
            except UnicodeDecodeError:
                continue
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")


def sniff(text):
    """Return 'st_txt', 'st_log' or None."""
    head = text[:4000]
    if "[GRAPH]" in text and "[RESULTS]" in head and "[DATA]" in head:
        return "st_txt"
    first = head.lstrip().splitlines()[0] if head.strip() else ""
    if re.match(r"\s*PASS\s*\t\s*RUT", first, re.I) and len(re.findall(r"\d+(?:\.\d+)?\s*\[mm\]", first)) >= 3:
        return "st_log"
    return None


def _wheel(s):
    s = (s or "").lower()
    if "left" in s:
        return "left"
    if "right" in s:
        return "right"
    return None


def _num(s):
    try:
        return float(str(s).strip().replace(",", "."))
    except ValueError:
        return None


def read_st_txt(text):
    """SmarTracker result file. Keeps test settings and results, never the test name, date or time."""
    def block(name):
        m = re.search(r"\[" + name + r"\](.*?)(?=\n\[[A-Z]+\]|\Z)", text, re.S)
        return m.group(1) if m else ""
    data, res, straight, graph = block("DATA"), block("RESULTS"), block("GRAPHSTRAIGHT"), block("GRAPH")

    def val(blk, key):
        m = re.search(r"^\s*" + re.escape(key) + r"\s*:\s*([-\d.,]+)", blk, re.M)
        return _num(m.group(1)) if m else None

    setup = {"mode": (re.search(r"^\s*Mode\s*:\s*(\w+)", data, re.M) or [None, None])[1],
             "passes": val(data, "Passes"), "max_rut": val(data, "Expected rut depth"),
             "speed": val(data, "Speed"), "temp": val(data, "Temperature"),
             "precond_min": val(data, "Pre-conditioning")}
    reslines = [ln.strip() for ln in res.strip().splitlines() if ln.strip()]
    reason = next((ln for ln in reslines[1:] if ":" not in ln), "") if reslines else ""
    results = {"status": reslines[0] if reslines else "", "reason": reason.rstrip(". !") if reason else "",
               "passes": val(res, "Passes"), "rut": val(res, "Rut depth"), "sd": val(res, "Std deviation"),
               "sip": val(res, "SIP passes"), "fail": val(res, "FAIL passes")}
    lines = []
    for m in re.finditer(r"Straight\d\s*=\s*\d+;([-\dEe.+]+);([-\dEe.+]+)", straight):
        lines.append((float(m.group(1)), float(m.group(2))))
    rows = graph.strip().splitlines()
    head = rows[0] if rows else ""
    arr = []
    for ln in rows[1:]:
        v = [_num(x) for x in ln.split("\t")]
        if len(v) >= 2 and v[0] is not None and v[1] is not None:
            arr.append([v[0], v[1], v[2] if len(v) > 2 and v[2] is not None else np.nan])
    if len(arr) < 10:
        raise ValueError("The [GRAPH] block has too few rows.")
    arr = np.array(arr, float)
    wheel = _wheel(head) or _wheel(re.search(r"Test type:(.*)", data).group(1) if re.search(r"Test type:(.*)", data) else "")
    return {"kind": "st_txt", "wheel": wheel, "N": arr[:, 0], "rd": arr[:, 1], "temp": arr[:, 2],
            "setup": setup, "machine": results, "lines": lines, "device": "InstroTek SmarTracker"}


def read_st_log(text):
    """SmarTracker profile log: PASS, RUT, the depth at each point along the path, TEMPERATURE."""
    rows = [ln.split("\t") for ln in text.strip().splitlines()]
    head = [h.strip() for h in rows[0]]
    pos_idx = [i for i, h in enumerate(head) if re.match(r"^-?\d+(\.\d+)?\s*\[mm\]$", h)]
    pos = np.array([float(head[i].split("[")[0]) for i in pos_idx])
    ti = next((i for i, h in enumerate(head) if h.upper().startswith("TEMP")), None)
    arr = []
    for r in rows[1:]:
        v = [_num(x) for x in r]
        if len(v) >= len(head) and v[0] is not None:
            arr.append([np.nan if x is None else x for x in v[:len(head)]])
    arr = np.array(arr, float)
    return {"kind": "st_log", "wheel": None, "N": arr[:, 0], "rd": arr[:, 1], "pos": pos, "Z": arr[:, pos_idx],
            "temp": arr[:, ti] if ti is not None else np.full(len(arr), np.nan), "device": "InstroTek SmarTracker"}


HWTT_ROLES = ["passes", "rut", "temp", "ignore"]


def guess_table(header, units, arr):
    """Column guesses for a plain table: passes, rut depth, temperature."""
    cols, roles = [], {}
    for i, h in enumerate(header):
        name = (h + " " + (units[i] if units else "")).lower()
        col = arr[:, i]
        fin = col[np.isfinite(col)]
        sc = {}
        if re.search(r"pass|cycle|\bcount\b|\bn\b", name):
            sc["passes"] = 8
        if re.search(r"rut|depth|deform|impress|lvdt|displac", name):
            sc["rut"] = 7 + ("rut" in name)
        if re.search(r"temp|water|°\s*[cf]\b", name):
            sc = {"temp": 9}
        if "temp" in sc:
            unit = "f" if re.search(r"°\s*f\b|\(f\)|\bdeg\s*f\b|fahrenheit", name) else "c"
        elif "passes" in sc:
            unit = ""
        else:
            unit = "in" if re.search(r"\bin\b|inch", name) else "mm"
        cols.append({"index": i, "name": h, "unit_text": units[i] if units else "", "scores": sc, "unit": unit,
                     "first": [float(x) for x in fin[:3]], "min": float(fin.min()) if len(fin) else None,
                     "max": float(fin.max()) if len(fin) else None})
    if not any("passes" in c["scores"] for c in cols):  # first increasing whole-number column
        for c in cols:
            v = arr[:, c["index"]]
            v = v[np.isfinite(v)]
            if len(v) > 10 and np.all(np.diff(v) > 0) and np.allclose(v, np.round(v)) and not c["scores"]:
                c["scores"]["passes"] = 3
                break
    taken = set()
    for role in ("passes", "rut", "temp"):
        best = sorted([c for c in cols if role in c["scores"] and c["index"] not in taken], key=lambda c: -c["scores"][role])
        if best:
            roles[role] = best[0]["index"]
            taken.add(best[0]["index"])
    for c in cols:
        c["role"] = next((r for r, i in roles.items() if i == c["index"]), "ignore")
    notes = []
    if sum("rut" in c["scores"] for c in cols) > 1:
        notes.append("More than one rut depth column. Pick the one for this wheel. Add the file again for the other wheel.")
    return cols, roles, notes


def from_table(arr, roles, units):
    def col(r):
        i = roles.get(r)
        return None if i in (None, "", -1) else arr[:, int(i)].astype(float)
    N, rd, T = col("passes"), col("rut"), col("temp")
    if N is None or rd is None:
        raise ValueError("Map a pass column and a rut depth column.")
    if (units or {}).get("rut") == "in":
        rd = rd * 25.4
    if T is not None and (units or {}).get("temp") == "f":
        T = (T - 32) / 1.8
    return {"kind": "table", "wheel": None, "N": N, "rd": rd, "temp": T if T is not None else np.full(len(N), np.nan),
            "device": "Table"}


def pair_score(curve, log):
    """Mean absolute difference (mm) between a result file's rut and a log's RUT at the log's passes."""
    N, rd = curve["N"], curve["rd"]
    k = (log["N"] >= N.min()) & (log["N"] <= N.max())
    if k.sum() < 10:
        return float("inf")
    return float(np.nanmean(np.abs(np.interp(log["N"][k], N, rd) - log["rd"][k])))


# ------------------------------------------------------------------ helpers
def _clean_curve(N, rd, temp):
    N, rd = np.asarray(N, float), np.asarray(rd, float)
    temp = np.asarray(temp, float) if temp is not None else np.full(len(N), np.nan)
    ok = np.isfinite(N) & np.isfinite(rd)
    N, rd, temp = N[ok], rd[ok], temp[ok]
    o = np.argsort(N, kind="stable")
    N, rd, temp = N[o], rd[o], temp[o]
    flipped = False
    if np.nanmedian(rd[len(rd) // 2:]) < 0:  # some devices record rut as negative
        rd, flipped = -rd, True
    return N, rd, temp, flipped


def _at(N, rd, n):
    if N[-1] < n - 1e-9:
        return float("nan")
    return float(np.interp(n, N, rd))


def _first_cross(N, rd, level):
    k = np.nonzero(rd >= level)[0]
    if not len(k):
        return float("nan")
    i = int(k[0])
    if i == 0:
        return float(N[0])
    return float(N[i - 1] + (level - rd[i - 1]) * (N[i] - N[i - 1]) / (rd[i] - rd[i - 1]))


def _thin(N, rd, n=1500):
    if len(N) <= n:
        return N, rd
    idx = np.unique(np.linspace(0, len(N) - 1, n).round().astype(int))
    return N[idx], rd[idx]


def _r2(y, f):
    ss = float(np.sum((y - np.mean(y)) ** 2))
    return 1 - float(np.sum((y - f) ** 2)) / ss if ss > 0 else float("nan")


T_FIT = 62.0  # thickness used inside the Yin et al. fits; results other than the strain rate do not depend on it
SD_STOP = 3.5  # SmarTracker default stop on the spread of the middle points (manual)


def end_reason(machine, setup, N_end, rd_end):
    """Why the test ended, in plain words, and a short key. 'inferred' when the file gives no reason."""
    machine, setup = machine or {}, setup or {}
    reason = machine.get("reason") or ""
    low = reason.lower()
    target = setup.get("passes")
    sd = machine.get("sd")
    inferred = False
    if "temp" in low:
        key = "temp"
    elif "deviation" in low or "std" in low:
        key = "sd"
    elif target and N_end >= target - 2:
        key = "passes"
    elif setup.get("max_rut") and rd_end >= setup["max_rut"] - 0.05:
        key = "rut"
    elif reason:
        key = "other"
    elif sd is not None and sd >= SD_STOP - 0.005 and target and N_end < target - 2:
        key, inferred = "sd", True
    elif target and N_end < target - 2:
        key = "early"
    else:
        key = None
    text = {"temp": "Temperature alarm", "sd": f"Spread of the middle points reached the {SD_STOP:g} mm machine stop",
            "passes": "Set passes reached", "rut": "Rut depth limit reached", "other": reason,
            "early": "Stopped before the set passes, reason not recorded"}.get(key, "Not recorded in the file")
    if inferred:
        text += " (inferred: the file gives no reason)"
    return {"key": key, "text": text, "machine_text": reason, "inferred": inferred}


def temp_check(N, temp, set_c, tol):
    T = np.asarray(temp, float)
    fin = np.isfinite(T)
    if not fin.any():
        return {"ok": None, "text": "No temperature column"}
    out = {"mean": float(np.nanmean(T)), "min": float(np.nanmin(T)), "max": float(np.nanmax(T)), "set": set_c, "tol": tol}
    if set_c is None:
        out.update({"ok": None, "text": "No set point"})
        return out
    bad = fin & (np.abs(T - set_c) > tol + 1e-9)
    if not bad.any():
        out.update({"ok": True, "passes_out": 0})
        return out
    # passes spent outside: sum of pass steps at the bad rows
    dN = np.diff(np.r_[N[0], N])
    spans, i, n = [], 0, len(N)
    while i < n:
        if bad[i]:
            j = i
            while j + 1 < n and bad[j + 1]:
                j += 1
            spans.append([float(N[i]), float(N[j])])
            i = j + 1
        else:
            i += 1
    out.update({"ok": False, "passes_out": float(dN[bad].sum()), "spans": spans[:20], "n_spans": len(spans)})
    return out


# ------------------------------------------------------------------ Francken (NCAT, NRRA 2025 Method G)
def _fr(n, a, b, c, d):
    return a * np.power(n, b) + c * (np.exp(d * n) - 1.0)


def francken(N, rd):
    """Fit RD = A N^B + C (exp(D N) - 1). Passes are scaled by 10,000 for the fit.
    Inflection (least slope) gives SN. Creep line: tangent there. Stripping line: tangent at the end.
    SIP: where they meet. No inflection inside the test means no SN and no SIP."""
    from scipy.optimize import brentq, curve_fit
    k = N > 0
    x, y = _thin(N[k] / 1e4, rd[k])
    xe = float(N[-1] / 1e4)
    best = None
    a0 = max(float(np.interp(0.5 * xe, x, y)), 0.1) / max(0.5 * xe, 1e-3) ** 0.4
    for d0 in (0.3, 1.0, 3.0, 8.0):
        try:
            p, _ = curve_fit(_fr, x, y, p0=[a0, 0.4, 0.05, d0], bounds=([0, 0.01, 0, 0], [1e3, 1.0, 1e3, 60.0]), maxfev=20000)
            sse = float(np.sum((y - _fr(x, *p)) ** 2))
            if best is None or sse < best[0]:
                best = (sse, p)
        except Exception:
            continue
    if best is None:
        return {"ok": False, "note": "The Francken model did not fit."}
    a, b, c, d = best[1]
    f = lambda n: _fr(n, a, b, c, d)
    f1 = lambda n: a * b * n ** (b - 1) + c * d * math.exp(d * n)
    f2 = lambda n: a * b * (b - 1) * n ** (b - 2) + c * d * d * math.exp(d * n)
    out = {"ok": True, "A": a, "B": b, "C": c, "D": d / 1e4, "r2": _r2(y, f(x)), "fit_x": x * 1e4, "f": f}
    n0 = max(float(x[0]), 1e-4)
    has = c > 0 and d > 0 and f2(xe) > 0 and f2(n0) < 0
    if not has:
        out.update({"SN": float("nan"), "SIP": float("nan"), "CS": float("nan"), "SS": float("nan"), "ratio": float("nan"),
                    "note": "No inflection inside the test: no stripping by this method."})
        return out
    ni = brentq(f2, n0, xe)
    s1, s2 = f1(ni), f1(xe)
    b1, b2 = f(ni) - s1 * ni, f(xe) - s2 * xe
    sip = (b2 - b1) / (s1 - s2) if s1 != s2 else float("nan")
    out.update({"SN": ni * 1e4, "SIP": sip * 1e4, "CS": s1 / 10.0, "SS": s2 / 10.0, "ratio": s2 / s1 if s1 > 0 else float("nan"),
                "creep": [s1 / 1e4, b1], "strip": [s2 / 1e4, b2]})  # lines in mm per pass
    if not (0 < sip * 1e4 <= N[-1]):
        out["note"] = "The two tangents meet outside the test."
    return out


# ------------------------------------------------------------------ Yin et al. 2014 (with Tseng-Lytton)
def _yin_rd(n, rho, beta, lu):
    return rho * np.power(np.log(lu / n), -1.0 / beta)


def _tl(n, einf, alpha, gamma):
    return einf * np.exp(-np.power(alpha / n, gamma))


def yin2014(N, rd, thick, limit=12.5):
    """LCSN from RD = rho [ln(LCult/LC)]^(-1/beta); Tseng-Lytton viscoplastic strain fitted up to LCSN;
    stripping strain after LCSN fitted to e0 (exp(lambda (LC - LCSN)) - 1); LCST to the rut limit;
    CRD = thickness x viscoplastic strain; delta e_vp = slope of the viscoplastic strain at 10,000 passes."""
    from scipy.optimize import curve_fit
    k = N > 0
    x, y = _thin(N[k], rd[k])
    xe = float(N[-1])
    out = {"ok": False}
    best = None
    for lu0 in (1.5, 3.0, 10.0):
        for b0 in (0.5, 1.0, 2.0):
            try:
                # LCult is fitted as a multiple of the last pass so it stays above it
                g = lambda n, rho, beta, m: _yin_rd(n, rho, beta, xe * m)
                p, _ = curve_fit(g, x, y, p0=[max(y[-1], 0.5), b0, lu0], bounds=([1e-4, 0.05, 1.0001], [1e3, 50.0, 1e4]), maxfev=20000)
                sse = float(np.sum((y - g(x, *p)) ** 2))
                if best is None or sse < best[0]:
                    best = (sse, p)
            except Exception:
                continue
    if best is None:
        out["note"] = "The rut depth model did not fit."
        return out
    rho, beta, m = best[1]
    lu = xe * m
    lcsn = lu * math.exp(-(beta + 1.0) / beta)
    out.update({"ok": True, "rho": rho, "beta": beta, "LCult": lu, "r2_rd": _r2(y, _yin_rd(x, rho, beta, lu)),
                "LCSN": lcsn if lcsn < xe else float("nan"), "LCSN_raw": lcsn})
    strip = lcsn < xe
    eps = y / thick
    kv = x <= (lcsn if strip else xe)
    try:
        e0 = max(float(eps[kv][-1]), 1e-5)
        p, _ = curve_fit(_tl, x[kv], eps[kv], p0=[1.5 * e0, 500.0, 0.5], bounds=([1e-6, 1e-3, 0.01], [10.0, 1e7, 5.0]), maxfev=20000)
    except Exception:
        out["note"] = "The Tseng-Lytton model did not fit."
        return out
    einf, alpha, gamma = p
    out.update({"einf": einf, "alpha": alpha, "gamma": gamma, "r2_vp": _r2(eps[kv], _tl(x[kv], *p))})
    n10 = 10000.0
    out["dEvp"] = float(einf * math.exp(-(alpha / n10) ** gamma) * gamma * alpha ** gamma * n10 ** (-gamma - 1.0))
    out["CRD"] = {n: (thick * float(_tl(n, *p)) if n <= xe + 1e-9 else float("nan")) for n in CHECK_PASSES}
    out["CRD_end"] = thick * float(_tl(xe, *p))
    out["vp"] = lambda n: thick * _tl(n, *p)
    out["LCST"] = float("nan")
    if strip:
        ka = x >= lcsn
        if ka.sum() >= 8 and x[ka][-1] - lcsn >= 500:
            est = eps[ka] - _tl(x[ka], *p)
            dn = x[ka] - lcsn
            try:
                q, _ = curve_fit(lambda t, e0, lam: e0 * (np.exp(lam * t) - 1.0), dn, est,
                                 p0=[max(est[-1], 1e-5) / 2, 1.0 / max(dn[-1], 1.0)], bounds=([1e-9, 1e-8], [10.0, 0.1]), maxfev=20000)
                e0s, lam = q
                out.update({"e0_st": e0s, "lambda": lam, "LCST": math.log(limit / (thick * e0s) + 1.0) / lam})
            except Exception:
                out["note"] = "The stripping strain model did not fit."
    else:
        out["note"] = "LCSN is past the end of the test: no stripping by this method."
    return out


# ------------------------------------------------------------------ TTI area parameters (Walubita et al. 2019)
def tti_area(N, rd, limit=12.5, n_max=20000.0):
    """Rutting area dA (trapezoid rule) up to Nd, the passes to the rut limit or 20,000, whichever comes first.
    RutD = dA / Nd. SF = dA over the triangle 0.5 Nd RD(Nd): 1 linear, above 1 convex, below 1 concave."""
    nd = _first_cross(N, rd, limit)
    nd = min(nd if nd == nd else float(N[-1]), n_max, float(N[-1]))
    k = N <= nd
    x, y = np.r_[N[k], nd], np.r_[rd[k], np.interp(nd, N, rd)]
    area = float(np.sum(0.5 * (y[1:] + y[:-1]) * np.diff(x)))
    rmax = float(y[-1])
    return {"dA": area, "RutD": area / nd if nd > 0 else float("nan"),
            "SF": area / (0.5 * nd * rmax) if nd > 0 and rmax > 0 else float("nan"), "Nd": nd,
            "short": nd < min(n_max, float(N[-1])) - 1e-6 or N[-1] < n_max - 1e-6}


# ------------------------------------------------------------------ profile rules (detailed log only)
def profile(log, mid=MID5):
    pos, Z, N = log["pos"], log["Z"], log["N"]
    c = 0.5 * (pos.min() + pos.max())
    rel = pos - c
    m5 = (rel >= mid[0] - 1e-6) & (rel <= mid[1] + 1e-6)
    last = Z[-1]
    o = np.argsort(last)[::-1]
    sd5 = np.nanstd(Z[:, m5], axis=1, ddof=1)
    deep = pos[np.nanargmax(Z, axis=1)]
    return {"pos": pos, "rel": rel, "mid": m5, "N": N, "Z": Z,
            "mid5": float(np.nanmean(last[m5])), "all": float(np.nanmean(last)), "three": float(np.nanmean(last[o[:3]])),
            "deep": float(last[o[0]]), "deep_at": float(pos[o[0]]), "deep_rel": float(rel[o[0]]),
            "sd5_end": float(sd5[-1]), "sd5_max": float(np.nanmax(sd5)), "sd5": sd5, "deep_track": deep,
            "outside_mid": bool(not m5[o[0]])}


# ------------------------------------------------------------------ one wheel
def analyze(wheel, dims, st):
    """wheel: {'curve': reader output, 'log': reader output or None}."""
    cur = wheel["curve"]
    N, rd, temp, flipped = _clean_curve(cur["N"], cur["rd"], cur.get("temp"))
    if len(N) < 20:
        raise ValueError("The rut curve has fewer than 20 rows.")
    if N[-1] < 1000:
        raise ValueError("The rut curve ends before 1,000 passes.")
    limit = float(st.get("rut_limit") or 12.5)
    thick = dims.get("t")  # optional: only the strain rate needs it
    thick = float(thick) if thick not in (None, "") and float(thick) > 0 else None
    setup = cur.get("setup") or {}
    machine = cur.get("machine") or {}
    set_c = st.get("temp_set")
    if set_c in (None, ""):
        set_c = setup.get("temp")
    set_c = float(set_c) if set_c not in (None, "") else None
    tol = float(st.get("temp_tol") or 1.0)
    out = {"N_end": float(N[-1]), "RD_end": float(rd[-1]), "RD_max": float(np.max(rd)), "N_limit": _first_cross(N, rd, limit)}
    for n in CHECK_PASSES:
        out[f"RD{n // 1000}k"] = _at(N, rd, n)
    ta = tti_area(N, rd, limit)
    out.update({"dA": ta["dA"], "RutD": ta["RutD"], "SF": ta["SF"], "Nd": ta["Nd"]})

    tc = temp_check(N, temp, set_c, tol)
    out["T_mean"] = tc.get("mean", float("nan"))
    end = end_reason(machine, setup, N[-1], rd[-1])
    fr = francken(N, rd)
    for k in ("SIP", "CS", "SS", "SN", "ratio", "r2"):
        out[{"r2": "fr_r2"}.get(k, k)] = fr.get(k, float("nan"))
    yn = yin2014(N, rd, T_FIT, limit)  # LCSN, LCST and CRD do not depend on the thickness
    out["LCSN"] = yn.get("LCSN", float("nan"))
    out["LCST"] = yn.get("LCST", float("nan"))
    # strain rate in the specimen's own thickness: d(rut)/dN / t
    out["dEvp"] = yn["dEvp"] * T_FIT / thick * 1e6 if (yn.get("ok") and thick and "dEvp" in yn) else float("nan")
    out["CRD20k"] = (yn.get("CRD") or {}).get(20000, float("nan")) if yn.get("ok") else float("nan")
    out["CRD_end"] = yn.get("CRD_end", float("nan"))
    out["RRI"] = float(N[-1] * (1.0 - rd[-1] / 25.4))
    out["m_sip"] = machine.get("sip") if machine.get("sip") is not None else float("nan")
    out["m_sd"] = machine.get("sd") if machine.get("sd") is not None else float("nan")
    out["m_rut"] = machine.get("rut") if machine.get("rut") is not None else float("nan")
    pf = profile(wheel["log"]) if wheel.get("log") is not None else None
    if pf:
        out.update({"P_mid5": pf["mid5"], "P_all": pf["all"], "P_three": pf["three"], "P_deep": pf["deep"],
                    "P_deep_at": pf["deep_at"], "P_sd5": pf["sd5_end"]})
    warn, notes = [], []
    if flipped:
        notes.append("Rut depth was recorded as negative. Signs flipped.")
    if tc.get("ok") is False:
        sp = tc["spans"][0]
        warn.append(f"Water outside {set_c:g} ± {tol:g} °C for about {tc['passes_out']:,.0f} passes"
                    f" (from {sp[0]:,.0f} to {sp[1]:,.0f} passes{'' if tc['n_spans'] == 1 else ', and ' + str(tc['n_spans'] - 1) + ' more'})."
                    f" Lowest {tc['min']:.1f} °C, highest {tc['max']:.1f} °C.")
    if end["key"] in ("temp", "sd", "other", "early"):
        warn.append(f"Test ended at {N[-1]:,.0f} passes. {end['text']}.")
    if out["N_end"] < 20000 and end["key"] not in ("rut",) and not (out["N_limit"] == out["N_limit"]):
        notes.append(f"Ended at {out['N_end']:,.0f} passes without reaching {limit:g} mm.")
    if fr.get("note"):
        notes.append("Francken: " + fr["note"])
    if fr.get("ok") and fr.get("SIP") == fr.get("SIP") and tc.get("spans"):
        if any(a - 500 <= fr["SIP"] <= b + 500 for a, b in tc["spans"]):
            warn.append("The SIP lies within 500 passes of a temperature excursion.")
    if yn.get("note"):
        notes.append("Yin et al.: " + yn["note"])
    if pf and pf["outside_mid"]:
        notes.append(f"Deepest point at the end is at {pf['deep_at']:g} mm, outside the middle five.")
    plot = _plot(N, rd, temp, fr, yn, limit)
    return {"outputs": out, "warnings": warn, "notes": notes, "end": end, "temp": tc, "setup": setup, "machine": machine,
            "francken": {k: v for k, v in fr.items() if k not in ("f", "fit_x")}, "yin": {k: v for k, v in yn.items() if k != "vp"},
            "profile": _profile_plot(pf) if pf else None, "plot": plot, "flipped": flipped, "device": cur.get("device"),
            "cols": {"N": N, "rd": rd, "temp": temp}}


def _pts(x, y, n=400):
    idx = np.unique(np.linspace(0, len(x) - 1, min(n, len(x))).round().astype(int))
    return [[round(float(x[i]), 1), round(float(y[i]), 3)] for i in idx if np.isfinite(y[i])]


def _plot(N, rd, temp, fr, yn, limit):
    series = [{"cls": "raw", "name": "Recorded", "pts": _pts(N, rd)}]
    xs = np.linspace(max(N[0], 1.0), N[-1], 160)
    if fr.get("ok"):
        series.append({"cls": "fit", "name": "Francken fit", "pts": _pts(xs, fr["f"](xs / 1e4), 160)})
    lines = []
    if fr.get("creep") and fr.get("SIP") == fr.get("SIP"):
        for nm, (s, b) in (("Creep line", fr["creep"]), ("Stripping line", fr["strip"])):
            lines.append({"name": nm, "a": s, "b": b})
    pts = []
    if fr.get("SIP") == fr.get("SIP") and fr.get("creep"):
        s, b = fr["creep"]
        pts.append({"name": "SIP", "x": fr["SIP"], "y": s * fr["SIP"] + b})
    vp = None
    if yn.get("ok") and yn.get("vp"):
        vp = _pts(xs, yn["vp"](xs), 160)
    return {"x": "Passes", "y": "Rut depth (mm)", "series": series, "lines": lines, "points": pts, "limit": limit,
            "vp": vp, "temp": _pts(N, temp, 300) if np.isfinite(temp).any() else None}


def _profile_plot(pf):
    picks = [n for n in (1000, 5000, 10000, 15000, 20000) if n <= pf["N"][-1]]
    if pf["N"][-1] not in picks:
        picks.append(float(pf["N"][-1]))
    rows = []
    for n in picks:
        i = int(np.argmin(np.abs(pf["N"] - n)))
        rows.append({"N": float(pf["N"][i]), "z": [round(float(v), 3) for v in pf["Z"][i]]})
    return {"pos": pf["pos"].tolist(), "mid": pf["mid"].tolist(), "rows": rows,
            "sd5": _pts(pf["N"], pf["sd5"], 300), "deep_track": _pts(pf["N"], pf["deep_track"], 300)}


# ------------------------------------------------------------------ batch
def replicate_check(outs):
    """Left vs right wheel at each checkpoint against the NCAT allowable difference."""
    if len(outs) != 2:
        return None
    rows = []
    for n in CHECK_PASSES:
        a, b = outs[0].get(f"RD{n // 1000}k"), outs[1].get(f"RD{n // 1000}k")
        if a is None or b is None or not (a == a and b == b):
            continue
        d = abs(a - b)
        rows.append({"N": n, "diff": d, "allow": ALLOWABLE[n], "ok": d <= ALLOWABLE[n]})
    return rows
