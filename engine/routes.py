"""JSON entry point for the page. The worker calls handle_json(path, body).

Files are read once and kept in memory here, in the browser tab. Nothing
is sent anywhere.
"""
import base64
import gzip
import json
import math
import traceback

import numpy as np

import core
import hwtt
import parse
import session
import specs
import methods
from methods import ANALYZE

FILES = {}   # id -> {"name", "header", "units", "arr", "meta"}
RUNS = {}    # run id -> run payload for export
_seq = [0]


def _id(prefix):
    _seq[0] += 1
    return f"{prefix}{_seq[0]}"


# ------------------------------------------------------------------ helpers
def _record(fid, roles, units, test, all_rows=False):
    f = FILES.get(fid)
    if f is None:
        raise ValueError("This file is no longer loaded. Add it again.")
    arr = f["arr"]
    spec = specs.TESTS[test]

    def col(role):
        i = roles.get(role)
        if i is None or i == "" or i < 0:
            return None
        return arr[:, int(i)].astype(float)

    seg_note = None
    t = col("time")
    start = 0
    if t is not None:
        t = t * parse.TIME_UNITS[units.get("time") or "s"]
    P = col("load")
    if P is None:
        raise ValueError("No load column is mapped.")
    stop = len(P)
    if t is not None:
        start, stop = parse.time_segment(t, P)
        if all_rows and (start or stop < len(P)):
            # keep every row: the clock runs on across each restart
            start, stop = 0, len(P)
            d = np.diff(t)
            step = float(np.median(d[d > 0])) if (d > 0).any() else 0.0
            t = np.concatenate([[t[0]], t[0] + np.cumsum(np.where(d < 0, step, d))])
            seg_note = "All rows, hold included"
        elif start or stop < len(P):
            seg_note = f"Rows {start + 1:,} to {stop:,}" + (", after the contact hold" if start and stop == len(P) else "")
    P = P * parse.LOAD_UNITS[units.get("load") or "kn"]
    P2 = col("load2")
    if P2 is not None:  # two load cells: use their average
        P = 0.5 * (P + P2 * parse.LOAD_UNITS[units.get("load2") or units.get("load") or "kn"])
    u = col("lld")
    if u is not None:
        u = u * parse.DISP_UNITS[units.get("lld") or "mm"]
        u2 = col("lld2")
        if u2 is not None:
            u = 0.5 * (u + u2 * parse.DISP_UNITS[units.get("lld2") or units.get("lld") or "mm"])
    cm = col("cmod")
    if cm is not None:
        cm = cm * parse.DISP_UNITS[units.get("cmod") or "mm"]
    sl = slice(start, stop)
    n = len(P)
    if t is None:
        t = np.arange(n, dtype=float)
        seg_note = "No time column"
    P, u, cm, flipped = _fix_signs(P, u, cm, sl)
    segment = seg_note or "Whole file"
    if flipped:
        segment += " · sign flipped: " + ", ".join("load" if x == "Load" else x for x in flipped)
    rec = {"t": t[sl], "P": P[sl], "u": None if u is None else u[sl], "cmod": None if cm is None else cm[sl],
           "segment": segment, "has_time": roles.get("time") not in (None, "", -1), "flipped": flipped}
    missing = [r for r in spec["needs"] if r != "lld2" and (
        (r == "time" and not rec["has_time"]) or (r == "lld" and rec["u"] is None) or (r == "cmod" and rec["cmod"] is None))]
    if test == "dct" and rec["u"] is None:
        rec["u"] = rec["cmod"]
    if rec["u"] is None and test not in ("idt", "htidt", "tsr"):
        raise ValueError("No LLD column is mapped.")
    rec["missing"] = missing
    return rec


def _flip_text(flipped):
    names = flipped[0] if len(flipped) == 1 else ", ".join(flipped[:-1]) + " and " + flipped[-1]
    return f"{names} sign flipped" if len(flipped) == 1 else f"{names} signs flipped"


def _fix_signs(P, u, cm, sl):
    """Some frames record tension as negative load, or displacement that grows in the negative direction.
    Load is flipped when its largest reading is negative. Each displacement channel is flipped when it
    moves in the negative direction between the start of the test and the load peak. Offsets do not matter."""
    flipped = []
    Ps = P[sl]
    fin = Ps[np.isfinite(Ps)]
    if fin.size and fin.min() < 0 and -fin.min() > max(fin.max(), 0.0):
        P = -P
        flipped.append("Load")
        Ps = P[sl]
    if not np.isfinite(Ps).any():
        return P, u, cm, flipped
    ip = int(np.nanargmax(Ps))

    def fix(x, name):
        if x is None:
            return x
        xs = x[sl]
        k = max(1, min(20, len(xs) // 50))
        d = xs[ip] - np.nanmedian(xs[:k])
        if np.isfinite(d) and d < 0:
            flipped.append(name)
            return -x
        return x
    u = fix(u, "LLD")
    cm = fix(cm, "CMOD")
    return P, u, cm, flipped


def _rate(test, rec, pr, res=None):
    spec = specs.TESTS[test]
    if not rec["has_time"]:
        return {"value": None, "ok": None, "text": "No time column"}
    if test == "dct" and res is not None:
        v = res.get("rate_mm_s")
    else:
        if spec["control"] == "cmod":
            x = pr["extra"].get("cmod") if pr.get("extra") else None
            if x is None:
                return {"value": None, "ok": None, "text": "No CMOD column"}
        else:
            x = pr["u"]
        if x is None or not np.isfinite(x).all():
            return {"value": None, "ok": None, "text": "No LLD column"}
        v, _ = core.rate_check(pr["t"], x, pr["P"], pr["ip"])
    if v is None or not math.isfinite(v):
        return {"value": None, "ok": None, "text": "Could not fit"}
    if spec["rate_unit"] == "mm/min":
        v *= 60
    ok = abs(v - spec["rate"]) <= spec["rate_tol"] + 1e-12
    return {"value": v, "ok": bool(ok), "unit": spec["rate_unit"]}


def _unit_hint(test, value, units):
    """A loading rate that misses the target by exactly a unit factor (25.4 for inches, 1000 for µm or ms)
    points to a wrong unit. Returns {"role", "unit"} or None. value is in the test's own rate unit."""
    spec = specs.TESTS[test]
    if value is None or not math.isfinite(value) or value <= 0 or not spec.get("rate"):
        return None
    role = "cmod" if spec["control"] == "cmod" else "lld"
    tol = max(spec["rate_tol"] / spec["rate"], 0.05)
    cur, tc = units.get(role) or "mm", units.get("time") or "s"
    if abs(value / spec["rate"] - 1) <= tol:
        return None
    for unit in ("in", "mm", "um"):
        if unit != cur and abs(value * parse.DISP_UNITS[unit] / parse.DISP_UNITS[cur] / spec["rate"] - 1) <= tol:
            return {"role": role, "unit": unit}
    for unit in ("s", "ms", "min"):
        if unit != tc and abs(value * parse.TIME_UNITS[tc] / parse.TIME_UNITS[unit] / spec["rate"] - 1) <= tol:
            return {"role": "time", "unit": unit}
    return None


UNIT_WORDS = {"in": "inches", "mm": "mm", "um": "µm", "s": "seconds", "ms": "ms", "min": "minutes"}
# tests whose energy runs to the end of the record, so a record that stops early reads low
FULL_CURVE = {"ifit": "FI", "idealct": "CT<sub>index</sub>", "donut": "DI", "dct": ""}


def _end(test, pr, st):
    """Did the record run down to the end load? T 394 adds a tail and SLT-SCB may stop early, so neither is here."""
    if test not in FULL_CURVE or pr.get("info", {}).get("end_found", True):
        return {"ok": True if test in FULL_CURVE else None}
    last, pk = float(pr["P"][-1]), float(pr["P"].max())
    pct = 100 * last / pk
    if last <= 1.5 * st["end_load"] or pct <= 10:  # the missing tail is about 2% of the energy or less
        return {"ok": True}
    idx = FULL_CURVE[test]
    return {"ok": False, "pct": pct, "short": f"Stops at {pct:.0f}% of peak",
            "text": f"The record stops at {last:.2f} kN, {pct:.0f}% of peak, before the {st['end_load']:g} kN end load. "
                    f"G<sub>f</sub>{' and ' + idx if idx else ''} leave{'' if idx else 's'} out the rest of the curve and read{'' if idx else 's'} low."}


def _hz(test, rec):
    spec = specs.TESTS[test]
    if not rec["has_time"]:
        return {"value": None, "ok": None}
    hz = core.sampling_hz(rec["t"])
    if not spec.get("min_hz"):  # no minimum in the standard: reported only
        return {"value": hz, "ok": None, "min": None}
    return {"value": hz, "ok": bool(hz >= spec["min_hz"] * 0.98), "min": spec["min_hz"]}


def _dims(test, dims):
    spec = specs.TESTS[test]
    bad = []
    for d in spec["dims"]:
        v = dims.get(d["key"])
        if d.get("derived") or v is None:
            continue
        alt = d.get("alt")
        if "lo" in d and not (d["lo"] <= v <= d["hi"]) and not (alt and alt[0] <= v <= alt[1]):
            bad.append(f"{d['label']} {v:g} mm is outside {d['lo']:g} to {d['hi']:g} mm")
    return {"ok": not bad, "text": "; ".join(bad)}


def _clean_dims(test, dims):
    spec = specs.TESTS[test]
    out = {}
    for d in spec["dims"]:
        v = dims.get(d["key"])
        try:
            v = float(v) if v not in (None, "") else None
        except (TypeError, ValueError):
            v = None
        if v is None and d.get("default") is not None:
            v = float(d["default"])
        out[d["key"]] = v
    if "lig" in out and out["lig"] is None and out.get("D") and out.get("a") is not None:
        out["lig"] = out["D"] / 2 - out["a"]
    for k in ("av",) + (TSR_KEYS if test == "tsr" else ()):
        if dims.get(k) not in (None, ""):
            try:
                v = float(dims[k])
                if math.isfinite(v):
                    out[k] = v
            except (TypeError, ValueError):
                pass
    if test == "tsr":
        out["cond"] = bool(dims.get("cond"))
        out["cracked"] = bool(dims.get("cracked"))
    return out


TSR_KEYS = tuple(x["key"] for x in specs.TSR_EXTRAS if x["key"] != "av")
PEAK_UNITS = {"kn": 1.0, "n": 0.001, "lbf": 0.00444822}


def _settings(test, st):
    spec = specs.TESTS[test]
    s = {"mode": spec["mode"], "start_load": spec["start_load"], "end_load": spec["end_load"],
         "seating": spec["seating"], "tare": False, "poisson": "fixed", "mu": 0.35, "mix": "design", "window": 0.15, "av7": False}
    if test == "tsr":
        s.update({"tsr_std": "t283", "cond": "ft60", "cond_text": ""})
    if test == "hwtt":
        s.update({"rut_limit": 12.5, "temp_set": None, "temp_tol": 1.0})
    for k, v in (st or {}).items():
        if v is not None and v != "":
            s[k] = v
    s["start_load"] = float(s["start_load"])
    s["end_load"] = float(s["end_load"])
    s["deviations"] = []
    if test == "hwtt":
        s["rut_limit"] = float(s["rut_limit"])
        s["temp_tol"] = float(s["temp_tol"])
        if abs(s["rut_limit"] - 12.5) > 1e-9:
            s["deviations"].append(f"Rut limit set to {s['rut_limit']:g} mm (12.5 mm is the common limit).")
        if s.get("temp_set") not in (None, ""):
            s["temp_set"] = float(s["temp_set"])
        return s
    if s["mode"] != spec["mode"]:
        s["deviations"].append(f"Data mode set to {s['mode']} (default {spec['mode']}).")
    if abs(s["start_load"] - spec["start_load"]) > 1e-9 or abs(s["end_load"] - spec["end_load"]) > 1e-9:
        s["deviations"].append(f"Trim set to {s['start_load']:g} / {s['end_load']:g} kN (default {spec['start_load']:g} / {spec['end_load']:g}).")
    if bool(s["seating"]) != bool(spec["seating"]) and test in ("ifit", "scb"):
        s["deviations"].append("Seating energy " + ("added." if s["seating"] else "left out."))
    if s["tare"]:
        s["deviations"].append("Load tare on: first load reading subtracted.")
    if test == "tsr":
        if s["tsr_std"] not in spec["standards"]:
            s["tsr_std"] = "t283"
        if s["cond"] not in specs.TSR_COND:
            s["cond"] = "ft60"
        s["standard"] = specs.std_name(test, s)
        text = str(s.get("cond_text") or "").strip()[:200]
        s["cond_text"] = text
        s["cond_label"] = (text or "Other, not described") if s["cond"] == "other" else specs.TSR_COND[s["cond"]]
        if s["cond"] == "other":
            s["deviations"].append(f"Conditioning: {s['cond_label']}.")
        elif s["tsr_std"] == "t283" and s["cond"] == "w60":
            s["deviations"].append("Conditioning: 60 °C for 24 h without the freeze-thaw cycle that T 283 includes.")
    return s


def _typed(test, f, st):
    """A specimen with only a peak load typed in. No curve, so no rate or sampling check."""
    dims = _clean_dims(test, f.get("dims", {}))
    try:
        P = float(f.get("peak")) * PEAK_UNITS.get(f.get("peak_unit") or "kn", 1.0)
    except (TypeError, ValueError):
        raise ValueError("Type a peak load.")
    if not (math.isfinite(P) and P > 0):
        raise ValueError("Type a peak load above zero.")
    S = methods.tsr_strength(P, dims["t"], dims["D"])
    out = {"Pmax": P, "ITS": S, "ITS_psi": S * 0.1450377, "t_peak": float("nan"), "u_peak": float("nan"),
           "rate": float("nan"), "hz": float("nan")}
    warn, notes = methods.tsr_flags(dims, st)
    notes = ["Peak load typed in. No curve, so the loading rate was not checked."] + notes
    checks = {"rate": {"value": None, "ok": None, "text": "Typed peak"}, "hz": {"value": None, "ok": None},
              "dims": _dims(test, dims), "fit": {"ok": None}}
    if not checks["dims"]["ok"]:
        warn.append(checks["dims"]["text"] + ".")
    plot = {"x": "Deformation (mm)", "y": "Load (kN)", "series": [], "points": [], "lines": []}
    return {"outputs": out, "warnings": warn, "notes": notes, "plot": plot, "fit": {}, "cols": {}, "checks": checks,
            "dims": dims, "segment": "No curve", "typed": True, "peak_in": {"value": f.get("peak"), "unit": f.get("peak_unit") or "kn"}}


def _analyze(test, f, st):
    if f.get("typed"):
        return _typed(test, f, st)
    rec = _record(f["id"], f["roles"], f.get("units", {}), test, bool(f.get("all_rows")))
    dims = _clean_dims(test, f.get("dims", {}))
    res = ANALYZE[test](rec, dims, st)
    pr = res["pr"]
    out = res["outputs"]
    rate = _rate(test, rec, pr, res)
    out["rate"] = rate["value"] if rate["value"] is not None else float("nan")
    hz = _hz(test, rec)
    out["hz"] = hz["value"] if hz["value"] is not None else float("nan")
    checks = {"rate": rate, "hz": hz, "dims": _dims(test, dims)}
    fitok = None
    for k in ("r2_post",):
        if k in out and out[k] == out[k]:
            fitok = out[k] >= 0.997
    if "r2_pre" in out and out["r2_pre"] == out["r2_pre"]:
        fitok = (fitok is not False) and out["r2_pre"] >= 0.997
    checks["fit"] = {"ok": fitok}
    checks["end"] = _end(test, pr, st)
    warn = list(res["warnings"])
    if checks["end"]["ok"] is False:
        warn.insert(0, checks["end"]["text"])
    if rec.get("flipped"):
        res["notes"] = [_flip_text(rec["flipped"]) + ": the file records them as negative."] + list(res.get("notes") or [])
    if f.get("all_rows") and rec["segment"].startswith("All rows"):
        res["notes"] = list(res.get("notes") or []) + ["Rows outside the test block, such as the contact hold, were included by choice."]
    if rec["missing"]:
        warn.append("Missing column: " + ", ".join(rec["missing"]) + ".")
    if not rec["has_time"] and "time" not in rec["missing"]:
        # time is optional here: results use load and displacement only
        warn.append("No time column. Loading rate and sampling were not checked.")
        if "t_peak" in out:
            out["t_peak"] = float("nan")
    if rate["ok"] is False:
        sp = specs.TESTS[test]
        warn.append(f"Loading rate {rate['value']:.4g} {sp['rate_unit']} is outside {specs.target(sp)}.")
        hint = _unit_hint(test, rate["value"], f.get("units", {}))
        if hint:
            warn.append(f"The rate fits if {'time' if hint['role'] == 'time' else hint['role'].upper()} is in {UNIT_WORDS[hint['unit']]}. Check the unit in the upload step.")
    if hz["ok"] is False:
        warn.append(f"Sampling {hz['value']:.1f} Hz is below the {hz['min']} Hz minimum.")
    if not checks["dims"]["ok"]:
        warn.append(checks["dims"]["text"] + ".")
    if pr.get("info") and not pr["info"].get("start_found", True):
        warn.append("Load never reached the start trim. The record starts at the first point.")
    res.update({"checks": checks, "warnings": warn, "dims": dims, "segment": rec["segment"], "rec": rec})
    return res


# ------------------------------------------------------------------ routes
def r_tests(body):
    return specs.public()


def _hwtt_file(name, data):
    """A SmarTracker result file or profile log. None for anything else."""
    if name.lower().endswith((".xlsx", ".xlsm", ".xls")):
        return None
    text = hwtt._text(data)
    kind = hwtt.sniff(text)
    if kind == "st_txt":
        return hwtt.read_st_txt(text)
    if kind == "st_log":
        return hwtt.read_st_log(text)
    return None


def _hwtt_info(fid, name, rd):
    N = rd["N"]
    return {"id": fid, "name": name, "kind": rd["kind"], "wheel": rd.get("wheel"), "rows": int(len(N)),
            "device": rd.get("device"), "passes_end": float(np.nanmax(N)), "rut_end": float(rd["rd"][np.nanargmax(N)]),
            "profile": rd["kind"] == "st_log", "points": int(len(rd["pos"])) if rd["kind"] == "st_log" else None,
            "setup": rd.get("setup"), "end": (rd.get("machine") or {}).get("reason")}


HEAD = 10  # rows of the file shown in the column step


def auto_units(test, fid, roles, fixed=None):
    """Units for every mapped column: named in the file, else from the values, then checked with the loading rate.
    fixed holds the units the user chose. Returns {role: {"unit", "source"}}, source being
    user, header, guess (values only) or rate (the known loading rate confirms it)."""
    f = FILES[fid]
    fixed, out = fixed or {}, {}
    for role, i in roles.items():
        if role not in parse.KIND or i in (None, "", -1):
            continue
        i = int(i)
        if fixed.get(role):
            out[role] = {"unit": fixed[role], "source": "user"}
            continue
        u = parse.header_unit(f["header"][i], f["units"][i], role)
        if u:
            out[role] = {"unit": u, "source": "header"}
        elif parse.KIND[role] == "load":
            out[role] = {"unit": parse.load_unit(f["arr"][:, i], test), "source": "guess"}
        else:
            out[role] = {"unit": parse._unit_from_values(role, f["arr"][:, i])[0] or ("s" if role == "time" else "mm"), "source": "guess"}
    _rate_settles(test, fid, roles, out)
    # one system per file: inches go with lbf
    disp = [k for k in ("lld", "lld2", "cmod") if k in out]
    sure = {out[k]["unit"] for k in disp if out[k]["source"] != "guess"}
    if out.get("load", {}).get("source") in ("header", "user") and out["load"]["unit"] in ("lbf", "kip"):
        sure = sure or {"in"}
    if sure == {"in"}:
        for k in disp:
            if out[k]["source"] == "guess":
                out[k]["unit"] = "in"
        for k in ("load", "load2"):
            if out.get(k, {}).get("source") == "guess" and out[k]["unit"] == "n":
                out[k]["unit"] = "lbf"
    return out


def _rate_settles(test, fid, roles, out):
    """The standard fixes the loading rate, so it can confirm or correct guessed displacement and time units."""
    x_role = "cmod" if specs.TESTS[test]["control"] == "cmod" else "lld"
    open_ = [k for k in (x_role, "time") if out.get(k, {}).get("source") == "guess"]
    if not open_ or x_role not in out or "time" not in out:
        return
    units = {k: v["unit"] for k, v in out.items()}
    try:
        rec = _record(fid, roles, units, test)
        x = rec["cmod"] if x_role == "cmod" else rec["u"]
        pr = core.prepare(rec["t"], rec["P"], x, 0.0, 0.0, extra={"cmod": rec["cmod"]} if rec["cmod"] is not None else None)
        rate = _rate(test, rec, pr, {"rate_mm_s": core.linfit(pr["t"], pr["u"])[0]} if test == "dct" else None)
    except Exception:  # the column step reports problems in the file
        return
    hint = _unit_hint(test, rate.get("value"), units)
    if hint and hint["role"] not in open_ or hint is None and not rate.get("ok"):
        return
    if hint:
        out[hint["role"]]["unit"] = hint["unit"]
    for k in open_:
        out[k]["source"] = "rate"
    if x_role == "lld" and out.get("lld2", {}).get("source") == "guess":
        out["lld2"] = dict(out["lld"])


def r_autounits(body):
    return {"units": auto_units(body["test"], body["id"], body["roles"], body.get("fixed"))}


def _rows(fid, roles, all_rows=False):
    """First rows of the test for the column step, plus the rows before it (contact hold) and after it."""
    arr = FILES[fid]["arr"]
    n, t, P = len(arr), roles.get("time"), roles.get("load")
    a, b = 0, n
    if t not in (None, "", -1):
        a, b = parse.time_segment(arr[:, int(t)], arr[:, int(P)] if P not in (None, "", -1) else None)
    hold = False
    if a and P not in (None, "", -1):
        L = np.abs(arr[:, int(P)])
        hold = bool(np.nanmax(L[:a]) < 0.2 * np.nanmax(L[a:b]))
    s = 0 if all_rows else a
    return {"n": n, "first": a + 1, "last": b, "hold": hold, "start": s + 1, "head": arr[s:s + HEAD].tolist(),
            "before": arr[:HEAD].tolist() if a and not all_rows else []}


def _shape(test, rec, pr):
    """Does the record look like a test: load up to a peak and down again, displacement growing?"""
    P, k, n = pr["P"], pr["ip"], len(pr["P"])
    x = pr["u"]
    strength = test in ("idt", "htidt", "tsr", "idealrt")
    out = []
    up = k > 0.01 * n and float(np.nanmin(P[: k + 1])) < 0.6 * P[k]
    down = strength or (k < n - 2 and P[-1] < 0.9 * P[k])
    text = (f"Load peaks at {P[k]:.2f} kN" + ("" if strength else ", then falls")) if up and down else "Load does not rise to a peak and fall. Check the load column."
    out.append({"ok": bool(up and down), "text": text})
    if x is not None and np.isfinite(x).all() and (rec["u"] is not None or rec["cmod"] is not None):
        nm = "CMOD" if test == "dct" else "LLD"
        # averages of 25 slices, so sensor noise in the slow tests does not matter
        m = np.array([float(np.mean(c)) for c in np.array_split(x, min(25, n)) if len(c)])
        ok = bool(np.ptp(m) > 0 and np.mean(np.diff(m) > 0) > 0.8 and m[-1] > m[0] + 0.8 * np.ptp(m))
        out.append({"ok": ok, "text": f"{nm} grows to {float(np.max(x)):.3g} mm" if ok else f"{nm} does not grow steadily. Check the {nm} column."})
    return out


def r_parse(body):
    out = []
    test = body.get("test")
    for f in body.get("files", []):
        name = f.get("name", "file")
        try:
            data = base64.b64decode(f["b64"]) if "b64" in f else f.get("text", "")
            # the file as added, so a download can carry the original data
            src = gzip.compress(data if isinstance(data, bytes) else data.encode("utf-8"), 6, mtime=0)
            rd = _hwtt_file(name, data)
            if rd is not None:
                fid = _id("f")
                FILES[fid] = {"name": name, "hwtt": rd, "src": src}
                out.append(_hwtt_info(fid, name, rd))
                continue
            header, units, arr, meta = parse.read_table(name, data)
            if test == "hwtt":
                cols, roles, notes = hwtt.guess_table(header, units, arr)
            else:
                cols, roles, notes = parse.guess_columns(header, units, arr)
            fid = _id("f")
            FILES[fid] = {"name": name, "header": header, "units": units, "arr": arr, "meta": meta, "src": src}
            if test in specs.TESTS and test != "hwtt":
                for role, u in auto_units(test, fid, roles).items():
                    c = next(c for c in cols if c["index"] == roles[role])
                    c["unit"], c["unit_source"] = u["unit"], u["source"]
            tcol, lcol = roles.get("time"), roles.get("load")
            seg = parse.time_segment(arr[:, tcol], arr[:, lcol] if lcol is not None else None) if tcol is not None else (0, len(arr))
            reset = seg != (0, len(arr))
            if test == "hwtt":
                meta["kind"] = "table"
            out.append({"id": fid, "name": name, "rows": int(arr.shape[0]), "header": header, "cols": cols,
                        "roles": roles, "notes": notes, "signature": parse.signature(header), "meta": meta,
                        "time_reset": reset, "test_rows": [seg[0] + 1, seg[1]], "sheet": _rows(fid, roles)})
        except Exception as e:
            out.append({"name": name, "error": str(e)})
    return {"files": out}


def r_forget(body):
    for fid in body.get("ids", []):
        FILES.pop(fid, None)
    for rid in body.get("runs", []):
        RUNS.pop(rid, None)
    return {"ok": True}


def r_check(body):
    """Loading checks on the upload screen: rate, sampling, plot."""
    test = body["test"]
    st = _settings(test, body.get("settings"))
    out = []
    for f in body.get("files", []):
        try:
            sheet = _rows(f["id"], f["roles"], bool(f.get("all_rows")))
            rec = _record(f["id"], f["roles"], f.get("units", {}), test, bool(f.get("all_rows")))
            x = rec["u"] if rec["u"] is not None else rec["cmod"]
            if test in ("scb", "dct") and rec["cmod"] is not None and test == "dct":
                x = rec["cmod"]
            extra = {"cmod": rec["cmod"]} if rec["cmod"] is not None else None
            if x is None:
                x = np.arange(len(rec["P"]), dtype=float)
            pr = core.prepare(rec["t"], rec["P"], x, st["start_load"], st["end_load"], st["tare"], extra=extra)
            rate = _rate(test, rec, pr)
            if test == "dct" and rec["cmod"] is not None and rec["has_time"]:
                a1, _, _ = core.linfit(pr["t"], pr["u"])
                rate = {"value": a1, "ok": bool(abs(a1 - 0.017) <= 0.017 * 0.05), "unit": "mm/s"}
            full = pr["full"]
            if rate.get("ok") is False:
                rate["hint"] = _unit_hint(test, rate["value"], f.get("units", {}))
            out.append({"id": f["id"], "rate": rate, "end": _end(test, pr, st), "sheet": sheet, "shape": _shape(test, rec, pr), "hz": _hz(test, rec), "segment": rec["segment"],
                        "missing": rec["missing"], "pmax": float(pr["P"].max()),
                        "plot": core.decimate(full["u"], full["P"], 300),
                        "trim": [float(pr["u"][0]), float(pr["u"][-1])]})
        except Exception as e:
            out.append({"id": f.get("id"), "error": str(e)})
    return {"files": out}


def _hwtt_wheel(f):
    cur = _hwtt_reader(f)
    log = FILES[f["log"]]["hwtt"] if f.get("log") and f["log"] in FILES else None
    return cur, log


def r_hwtt_check(body):
    """Upload-step checks for each wheel: length, end of test, water temperature, curve. No fits."""
    st = _settings("hwtt", body.get("settings"))
    out = []
    for f in body.get("files", []):
        try:
            cur, log = _hwtt_wheel(f)
            N, rd, temp, flipped = hwtt._clean_curve(cur["N"], cur["rd"], cur.get("temp"))
            if len(N) < 20:
                raise ValueError("The rut curve has fewer than 20 rows.")
            setup = cur.get("setup") or {}
            set_c = st.get("temp_set") if st.get("temp_set") not in (None, "") else setup.get("temp")
            tc = hwtt.temp_check(N, temp, set_c, st["temp_tol"])
            end = hwtt.end_reason(cur.get("machine"), setup, N[-1], rd[-1])
            out.append({"id": f["id"], "passes_end": float(N[-1]), "rut_end": float(rd[-1]), "rows": int(len(N)), "temp": tc,
                        "end": end, "flipped": flipped, "profile": log is not None, "setup": setup,
                        "plot": hwtt._pts(N, rd, 300)})
        except Exception as e:
            out.append({"id": f.get("id"), "error": str(e)})
    return {"files": out}


def r_preview(body):
    test = body["test"]
    st = _settings(test, body.get("settings"))
    if test == "hwtt":
        f = body["file"]
        cur, log = _hwtt_wheel(f)
        res = hwtt.analyze({"curve": cur, "log": log}, _clean_dims("hwtt", f.get("dims", {})), st)
        return {"plot": res["plot"], "outputs": res["outputs"], "warnings": res["warnings"], "notes": res["notes"],
                "checks": {}, "francken": res["francken"]}
    res = _analyze(test, body["file"], st)
    return {"plot": res["plot"], "outputs": res["outputs"], "warnings": res["warnings"], "notes": res["notes"],
            "checks": res["checks"]}


def r_run(body):
    test = body["test"]
    st = _settings(test, body.get("settings"))
    if test == "hwtt":
        reps, stored, extra = _hwtt_run(body, st)
        rid = _id("run")
        for old in body.get("drop", []):
            RUNS.pop(old, None)
        RUNS[rid] = {"test": test, "settings": st, "reps": stored, "extra": extra,
                     "ok_idx": [i for i, r in enumerate(reps) if "error" not in r]}
        return {"run": rid, "test": test, "settings": st, "replicates": reps, "extra": extra}
    reps = []
    stored = []
    for f in body.get("files", []):
        typed = bool(f.get("typed"))
        label = f.get("label") or FILES.get(f["id"], {}).get("name", f["id"])
        fname = "Typed peak" if typed else FILES.get(f["id"], {}).get("name")
        cond = bool((f.get("dims") or {}).get("cond"))
        try:
            res = _analyze(test, f, st)
            reps.append({"id": f["id"], "label": label, "file": fname, "outputs": res["outputs"], "typed": typed, "cond": cond,
                         "checks": res["checks"], "warnings": res["warnings"], "notes": res["notes"],
                         "plot": res["plot"], "dims": res["dims"], "segment": res["segment"]})
            mapping = {"roles": {}, "units": {}, "columns": {}} if typed else {
                "roles": f["roles"], "units": f.get("units", {}),
                "columns": {r: FILES[f["id"]]["header"][int(i)] for r, i in f["roles"].items() if i not in (None, "", -1)},
                **({"all_rows": True} if f.get("all_rows") else {})}
            stored.append({"label": label, "file": fname, "fid": None if typed else f["id"], "res": res, "mapping": mapping, "typed": typed, "cond": cond,
                           "raw_dims": f.get("dims", {})})
        except Exception as e:
            reps.append({"id": f["id"], "label": label, "file": fname, "typed": typed, "cond": cond, "error": str(e)})
    rid = _id("run")
    # keep earlier batches' runs so they can still be exported; drop the run this one replaces
    for old in body.get("drop", []):
        RUNS.pop(old, None)
    # replicates that could not be processed are not stored; ok_idx lines the page's include list up with the stored ones
    RUNS[rid] = {"test": test, "settings": st, "reps": stored, "ok_idx": [i for i, r in enumerate(reps) if "error" not in r]}
    return {"run": rid, "test": test, "settings": st, "replicates": reps}


# ------------------------------------------------------------------ HWTT
def _hwtt_reader(f):
    """Reader output for one wheel's curve file (SmarTracker file or mapped table)."""
    F = FILES.get(f["id"])
    if F is None:
        raise ValueError("This file is no longer loaded. Add it again.")
    if "hwtt" in F:
        return F["hwtt"]
    return hwtt.from_table(F["arr"], f.get("roles") or {}, f.get("units") or {})


def r_hwtt_group(body):
    """Group loaded HWTT files into wheels. A profile log joins the result file whose rut it matches."""
    ids = body.get("ids", [])
    curves, logs = [], []
    for fid in ids:
        F = FILES.get(fid)
        if F is None:
            continue
        rd = F.get("hwtt")
        (logs if rd is not None and rd["kind"] == "st_log" else curves).append(fid)
    wheels, used = [], set()
    for c in curves:
        F = FILES[c]
        rd = F.get("hwtt")
        w = {"curve": c, "log": None, "wheel": rd.get("wheel") if rd else None}
        if rd is not None:
            best = None
            for g in logs:
                if g in used:
                    continue
                sc = hwtt.pair_score(rd, FILES[g]["hwtt"])
                if sc < 0.05 and (best is None or sc < best[0]):
                    best = (sc, g)
            if best:
                w["log"] = best[1]
                used.add(best[1])
        wheels.append(w)
    for g in logs:  # a log with no result file is a wheel on its own: its RUT column is the curve
        if g not in used:
            wheels.append({"curve": g, "log": g, "wheel": None})
    return {"wheels": wheels}


def _hwtt_run(body, st):
    reps, stored, outs = [], [], []
    for i, f in enumerate(body.get("files", [])):
        label = f.get("label") or f"Wheel {i + 1}"
        fname = FILES.get(f["id"], {}).get("name")
        lname = FILES.get(f.get("log"), {}).get("name") if f.get("log") else None
        try:
            cur = _hwtt_reader(f)
            log = FILES[f["log"]]["hwtt"] if f.get("log") else None
            dims = _clean_dims("hwtt", f.get("dims", {}))
            res = hwtt.analyze({"curve": cur, "log": log}, dims, st)
            checks = {"temp": res["temp"], "end": res["end"], "dims": _dims("hwtt", dims)}
            reps.append({"id": f["id"], "label": label, "file": fname, "log": lname, "outputs": res["outputs"],
                         "checks": checks, "warnings": res["warnings"], "notes": res["notes"], "plot": res["plot"],
                         "profile": res["profile"], "dims": dims, "setup": res["setup"], "device": res["device"],
                         "francken": res["francken"], "yin": res["yin"], "machine": res["machine"]})
            stored.append({"label": label, "file": fname, "fid": f["id"], "log_fid": f.get("log"), "log": lname, "log_data": log, "res": res, "dims": dims, "raw_dims": f.get("dims", {}),
                           "mapping": {"roles": f.get("roles") or {}, "units": f.get("units") or {}}})
            outs.append(res["outputs"])
        except Exception as e:
            reps.append({"id": f["id"], "label": label, "file": fname, "error": str(e)})
    return reps, stored, {"replicates": hwtt.replicate_check(outs) if len(outs) == 2 else None}


def r_export(body):
    import report  # needs openpyxl and matplotlib, loaded on first export
    items = [(RUNS.get(m.get("run")), m) for m in body.get("mixes") or [body]]
    if any(r is None for r, _ in items):
        raise ValueError("Run the analysis again before exporting.")
    if len(items) > 1:
        data, name = report.build_mixes_zip(items, body.get("options"), FILES)
    else:
        data, name = report.build_zip(items[0][0], {**items[0][1], "options": body.get("options")}, FILES)
    return {"name": name, "b64": base64.b64encode(data).decode("ascii")}


def r_open_results(body):
    """Read results files from earlier sessions: the JSON itself or the zip that holds it."""
    out = []
    for f in body.get("files", []):
        try:
            out.append(session.open_results(f.get("name", "file"), base64.b64decode(f["b64"])))
        except Exception as e:
            out.append({"name": f.get("name", "file"), "error": str(e)})
    return {"files": out}


def r_restore(body):
    """Bring a download back for processing: load its original test files and return what was entered."""
    d = session.unpack(base64.b64decode(body["b64"]))
    loaded = r_parse({"test": d["test"], "files": [{"name": n, "b64": base64.b64encode(b).decode("ascii")} for n, b in d["files"]]})["files"]
    bad = next((f for f in loaded if f.get("error")), None)
    if bad:
        r_forget({"ids": [f["id"] for f in loaded if f.get("id")]})
        raise ValueError(f"{bad['name']} in this results file could not be read. {bad['error']}")
    return {"test": d["test"], "files": loaded, "mixes": d["mixes"]}


def r_compare_export(body):
    """One workbook for the mixes in the comparison. They can come from runs in this session or from results files."""
    import report
    items = []
    for m in body["mixes"]:
        run = session.as_run(body["test"], m.get("settings"), m["specimens"]) if m.get("specimens") else RUNS.get(m.get("run"))
        if run is None:
            raise ValueError("Run the analysis again before exporting.")
        items.append((run, m))
    data = report.batch_xlsx(items, compare=body.get("reference") or 0)
    name = f"{report._slug(specs.TESTS[body['test']]['name'], body['test'])}_comparison_{len(items)}-mixes.xlsx"
    return {"name": name, "b64": base64.b64encode(data).decode("ascii")}


ROUTES = {"open_results": r_open_results, "restore": r_restore, "compare_export": r_compare_export, "tests": r_tests, "parse": r_parse, "hwtt_group": r_hwtt_group, "hwtt_check": r_hwtt_check, "forget": r_forget, "check": r_check, "autounits": r_autounits, "preview": r_preview,
          "run": r_run, "export": r_export}


def handle_json(path, body):
    try:
        b = json.loads(body) if body else {}
        fn = ROUTES.get(path.strip("/"))
        if fn is None:
            raise ValueError(f"Unknown route {path}")
        return json.dumps({"ok": True, "data": core.clean(fn(b))})
    except Exception as e:
        tb = traceback.format_exc(limit=3)
        return json.dumps({"ok": False, "error": str(e), "trace": tb})
