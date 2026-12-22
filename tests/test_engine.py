"""Engine checks on the example files. Run: python -m pytest tests"""
import base64
import glob
import io
import json
import math
import os
import sys
import zipfile

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "engine"))
os.environ.setdefault("MPLBACKEND", "Agg")
import core  # noqa: E402
import methods  # noqa: E402
import routes  # noqa: E402

TESTS = ["ifit", "idealct", "donut", "scb", "sltscb", "dct", "idt"]


def call(path, body):
    r = json.loads(routes.handle_json(path, json.dumps(body)))
    assert r["ok"], r.get("error")
    return r["data"]


def parse(test, mix="*"):
    fs = sorted(glob.glob(os.path.join(ROOT, "examples", f"{test}_{mix}_*.*")))
    assert fs, f"no example files for {test}"
    return call("parse", {"files": [{"name": os.path.basename(f), "b64": base64.b64encode(open(f, "rb").read()).decode()} for f in fs]})["files"]


def payload(F):
    return [{"id": f["id"], "roles": f["roles"], "units": {c["role"]: c["unit"] for c in f["cols"] if c["role"] != "ignore"},
             "dims": {}, "label": f"R{i + 1}"} for i, f in enumerate(F)]


def test_trapz_and_stats():
    x = np.linspace(0, 1, 101)
    assert abs(core.trapz(x, x) - 0.5) < 1e-12
    s = core.stats([1, 2, 3])
    assert s["n"] == 3 and abs(s["mean"] - 2) < 1e-12 and abs(s["sd"] - 1) < 1e-12


def test_parse_guesses_roles_and_units():
    F = parse("ifit")
    a = F[0]
    assert a["time_reset"] and a["meta"]["units_row"]
    assert set(a["roles"]) >= {"time", "load", "lld"}
    dct = parse("dct", "MixB")[0]  # tab-separated text with a units row and an extra temperature column
    assert dct["meta"]["delimiter"] == "tab" and dct["meta"]["units_row"]
    roles = {c["role"] for c in dct["cols"]}
    assert {"time", "load", "cmod"} <= roles
    load = [c for c in dct["cols"] if c["role"] == "load"][0]
    assert load["unit"] == "kn" and load["unit_source"] == "header"


def test_all_tests_run_and_pass_checks():
    for t in TESTS:
        F = parse(t)
        r = call("run", {"test": t, "settings": {}, "files": payload(F)})
        for rep in r["replicates"]:
            assert "error" not in rep, (t, rep.get("error"))
            if t in ("idealct", "dct"):
                continue  # lab examples with known warnings (low sampling, no time column); tested below
            assert rep["checks"]["rate"]["ok"] is True, (t, rep["checks"]["rate"])
            assert rep["checks"]["hz"]["ok"] is True, (t, rep["checks"]["hz"])
            idx = routes.specs.TESTS[t]["index"]
            assert rep["outputs"][idx] is not None and math.isfinite(rep["outputs"][idx]), (t, idx)


def test_idealct_examples_and_missing_time():
    # Mix A: DAQ export sampled at 30 Hz (below the D8225 minimum). Mix B: processed export with no time column.
    want = {"MixA": [120.0, 81.4, 106.0, 116.7], "MixB": [198.6, 201.9, 130.5, 151.4]}
    for mix, ref in want.items():
        F = parse("idealct", mix)
        r = call("run", {"test": "idealct", "settings": {}, "files": payload(F)})
        ct = [x["outputs"]["CT"] for x in r["replicates"]]
        assert all(abs(a - b) < 0.5 for a, b in zip(ct, ref)), (mix, ct)
        for rep in r["replicates"]:
            if mix == "MixA":
                assert rep["checks"]["rate"]["ok"] is True and rep["checks"]["hz"]["ok"] is False
            else:
                assert rep["checks"]["rate"]["ok"] is None and rep["checks"]["hz"]["ok"] is None
                assert any("No time column" in w for w in rep["warnings"])
                assert not any("Missing column" in w for w in rep["warnings"])
    # DCT: time is optional; raw uses the measured CMOD, fitted uses CMOD vs time
    assert "time" not in routes.specs.TESTS["dct"]["needs"] and "time" in routes.specs.TESTS["dct"]["optional"]


def test_dct_examples_and_sign_flip():
    # Mix A records load and CMOD as negative: the tool flips them. Mix B is sampled at 19 Hz.
    want = {"MixA": [392.6, 558.0, 508.6], "MixB": [833.6, 573.6, 853.8, 628.5]}
    for mix, ref in want.items():
        F = parse("dct", mix)
        r = call("run", {"test": "dct", "settings": {}, "files": payload(F)})
        gf = [x["outputs"]["Gf"] for x in r["replicates"]]
        assert all(abs(a - b) < 1.0 for a, b in zip(gf, ref)), (mix, gf)
        for rep in r["replicates"]:
            assert rep["outputs"]["Pmax"] > 2.5
            if mix == "MixA":
                assert "sign flipped" in rep["segment"] and rep["checks"]["rate"]["ok"] is True and rep["checks"]["hz"]["ok"] is True
            else:
                assert "sign flipped" not in rep["segment"] and rep["checks"]["hz"]["ok"] is False


def test_dct_raw_and_fitted_cmod():
    F = parse("dct")
    raw = call("run", {"test": "dct", "settings": {}, "files": payload(F)})
    fit = call("run", {"test": "dct", "settings": {"mode": "fitted"}, "files": payload(F)})
    for a, b in zip(raw["replicates"], fit["replicates"]):
        ga, gb = a["outputs"]["Gf"], b["outputs"]["Gf"]
        assert math.isfinite(ga) and math.isfinite(gb) and ga != gb
        assert abs(ga - gb) / gb < 0.1  # constant CMOD rate: the fit stays close to the measured CMOD
    assert raw["settings"]["mode"] == "raw" and fit["settings"]["mode"] == "fitted"


def test_donut_examples():
    want = {"MixA": [5.94, 6.66, 6.18, 6.50], "MixB": [5.25, 6.40, 5.69, 6.14]}
    for mix, ref in want.items():
        F = parse("donut", mix)
        r = call("run", {"test": "donut", "settings": {}, "files": payload(F)})
        di = [x["outputs"]["DI"] for x in r["replicates"]]
        assert all(abs(a - b) < 0.02 for a, b in zip(di, ref)), (mix, di)


def test_sltscb_examples():
    want = {"MixA": [31.7, 63.0, 41.8, 58.4], "MixB": [21.7, 22.8, 20.7, 20.7]}
    for mix, ref in want.items():
        F = parse("sltscb", mix)
        assert all(f["roles"].get("lld") is not None and f["roles"].get("cmod") is not None for f in F), mix
        r = call("run", {"test": "sltscb", "settings": {}, "files": payload(F)})
        lci = [x["outputs"]["LCI"] for x in r["replicates"]]
        assert all(abs(a - b) < 0.1 for a, b in zip(lci, ref)), (mix, lci)


def test_scb_and_idt_match_published_means():
    # synthetic sets back-calculated from MN/RC 2007-43 (Tables 6.4 and 6.6)
    want = {("scb", "MixA"): ("Gf", 549.0, 11.0), ("scb", "MixB"): ("Gf", 327.8, 9.4),
            ("idt", "MixA"): ("St", 7.40, 5.0), ("idt", "MixB"): ("St", 5.06, 5.0)}
    for (test, mix), (key, mean, cov) in want.items():
        F = parse(test, mix)
        r = call("run", {"test": test, "settings": {}, "files": payload(F)})
        v = np.array([x["outputs"][key] for x in r["replicates"]])
        assert abs(v.mean() - mean) / mean < 0.002, (test, mix, v)
        assert abs(100 * v.std(ddof=1) / v.mean() - cov) < 0.1, (test, mix, v)


def test_ifit_values_on_example():
    # two anonymized lab sets: Mix A (DAQ export with a units row) and Mix B (processed, no units row)
    want = {"MixA": [9.5, 9.7, 11.2, 10.9], "MixB": [6.3, 6.0, 9.0, 5.0]}
    for mix, ref in want.items():
        F = parse("ifit", mix)
        assert len({f["signature"] for f in F}) == 1
        r = call("run", {"test": "ifit", "settings": {}, "files": payload(F)})
        fi = [x["outputs"]["FI"] for x in r["replicates"]]
        assert all(abs(a - b) < 0.3 for a, b in zip(fi, ref)), (mix, fi)
    o = r["replicates"][0]["outputs"]
    assert abs(o["FI"] - o["Gf"] / o["m_abs"] * 0.01) < 1e-9
    assert o["r2_post"] > 0.997


def test_ifit_slope_matches_known_gaussian():
    # a curve made from one known 4-term Gaussian: the fit should find its slope
    p = [3.0, 1.0, 1.2, 1.5, 2.0, 1.4, 0.4, 3.2, 1.6, 0.05, 4.5, 2.0]
    u = np.linspace(1.0, 5.5, 500)
    P = core.gauss4(u, *p)
    fit = core.fit_post_ifit(u, P)
    ref, _ = core.ifit_inflection(np.array(p), u[0], u[-1])
    assert fit["r2"] > 0.999
    assert abs(fit["inf"]["m"] - ref["m"]) / abs(ref["m"]) < 0.02


def test_export_zip():
    F = parse("ifit")
    r = call("run", {"test": "ifit", "settings": {}, "files": payload(F)})
    e = call("export", {"run": r["run"], "batch": {"project": "Example project", "mix": "Mix A"}, "included": [True, False, True],
                        "reasons": ["", "outlier rule", ""], "options": {}})
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(e["b64"])))
    names = z.namelist()
    assert any(n.endswith("_summary.pdf") for n in names)
    assert sum(n.endswith(".xlsx") for n in names) == 4
    assert z.read([n for n in names if n.endswith(".pdf")][0])[:4] == b"%PDF"


def _ifit_text(rows, head, sep=",", fmt=None, enc="utf-8"):
    fmt = fmt or (lambda v, j: f"{v:.5g}")
    body = "\n".join(sep.join(fmt(v, j) for j, v in enumerate(r)) for r in rows)
    return (head + "\n" + body).encode(enc)


def _ifit_rows(stop=None):
    t = np.arange(0, 6.5, 0.02)
    u = t * 50 / 60
    P = np.where(u < 1, 4 * np.sin(np.pi / 2 * np.minimum(u, 1)), 4 * np.exp(-((u - 1) / 1.1) ** 2))
    if stop:
        k = int(np.argmax(P)) + int(np.where(P[int(np.argmax(P)):] < stop * 4)[0][0])
        t, u, P = t[:k], u[:k], P[:k]
    return np.c_[t, u, P]


def _ifit_run(data, name="a.csv"):
    f = call("parse", {"test": "ifit", "files": [{"name": name, "b64": base64.b64encode(data).decode()}]})["files"][0]
    assert not f.get("error"), f
    units = {c["role"]: c["unit"] for c in f["cols"] if c["role"] != "ignore"}
    r = call("run", {"test": "ifit", "settings": {}, "files": [{"id": f["id"], "roles": f["roles"], "units": units, "dims": {}, "label": "x"}]})
    return r["replicates"][0], f


def test_file_formats_give_the_same_answer():
    A = _ifit_rows()
    head = "Time (s),LLD (mm),Load (kN)"
    ref = _ifit_run(_ifit_text(A, head))[0]["outputs"]["FI"]
    N = A * [1, 1, 1000]
    inch = A * [1, 1 / 25.4, 1 / 4.4482216e-3]
    cases = {
        "degree sign, Windows, even": _ifit_text(A, "Test at 25 °C,,\n" + head, enc="cp1252"),
        "degree sign, Windows, odd": _ifit_text(A, "Test at 25 °Cx,,\n" + head, enc="cp1252"),
        "utf-16": _ifit_text(A, head, enc="utf-16"),
        "1,234.5": _ifit_text(N, "Time (s),LLD (mm),Load (N)", fmt=lambda v, j: f'"{v:,.1f}"' if j == 2 else f"{v:.5g}"),
        "1,234": _ifit_text(N, "Time (s),LLD (mm),Load (N)", fmt=lambda v, j: f'"{v:,.0f}"' if j == 2 else f"{v:.5g}"),
        "decimal comma": _ifit_text(A, "Time (s);LLD (mm);Load (kN)", ";", lambda v, j: f"{v:.5f}".replace(".", ",")),
        "inch units row": _ifit_text(inch, "Time,LLD,Load\nsec.,in.,lbs."),
        "inch in the name": _ifit_text(inch, "time_s,LLD_in,Load_lbf"),
        "inch, no unit given": _ifit_text(inch, "Time (s),LLD,Load (lbf)"),
    }
    for k, d in cases.items():
        fi = _ifit_run(d)[0]["outputs"]["FI"]
        assert fi and abs(fi / ref - 1) < 0.02, (k, fi, ref)


def test_wrong_unit_is_suggested():
    r, _ = _ifit_run(_ifit_text(_ifit_rows() * [1, 1 / 25.4, 1], "Time (s),LLD (mm),Load (kN)"))
    assert any("inches" in w for w in r["warnings"]), r["warnings"]


def test_early_stop_is_flagged():
    head = "Time (s),LLD (mm),Load (kN)"
    full, cut = _ifit_run(_ifit_text(_ifit_rows(), head))[0], _ifit_run(_ifit_text(_ifit_rows(0.6), head))[0]
    assert full["checks"]["end"]["ok"] and not full["warnings"]
    assert cut["checks"]["end"]["ok"] is False and "stops at" in cut["warnings"][0]


def test_hold_and_unload_blocks_are_left_out():
    head, A = "Time (s),LLD (mm),Load (kN)", _ifit_rows()
    k = np.arange(0, 1, 0.02)
    hold, unload = np.c_[k, 0 * k, 0 * k + 0.1], np.c_[k, 6 - 2 * k, 0 * k + 0.05]
    ref = _ifit_run(_ifit_text(A, head))[0]["outputs"]["FI"]
    for X in (np.r_[hold, A], np.r_[A, unload], np.r_[hold, A, unload]):
        assert abs(_ifit_run(_ifit_text(X, head))[0]["outputs"]["FI"] - ref) < 1e-6


def _load(test, data, name="a.csv"):
    f = call("parse", {"test": test, "files": [{"name": name, "b64": base64.b64encode(data).decode()}]})["files"][0]
    assert not f.get("error"), f
    return f


def _check(test, f, roles=None, units=None, **kw):
    units = units or {c["role"]: c["unit"] for c in f["cols"] if c["role"] != "ignore"}
    return call("check", {"test": test, "files": [{"id": f["id"], "roles": roles or f["roles"], "units": units, **kw}]})["files"][0]


def test_units_are_found_without_labels():
    A = _ifit_rows()
    us = A * [1, 1 / 25.4, 1 / 4.4482216e-3]
    for X, want in ((A, ("s", "mm", "kn")), (us, ("s", "in", "lbf"))):
        a = call("autounits", {"test": "ifit", "id": _load("ifit", _ifit_text(X, "a,b,c"))["id"], "roles": {"time": 0, "lld": 1, "load": 2}})["units"]
        assert tuple(a[k]["unit"] for k in ("time", "lld", "load")) == want, a
        assert a["lld"]["source"] == "rate" and a["load"]["source"] == "guess"
    # a unit chosen by hand is kept
    a = call("autounits", {"test": "ifit", "id": _load("ifit", _ifit_text(A, "a,b,c"))["id"], "roles": {"time": 0, "lld": 1, "load": 2}, "fixed": {"load": "lbf"}})["units"]
    assert a["load"] == {"unit": "lbf", "source": "user"}


def test_columns_are_found_without_names():
    A = _ifit_rows()
    X = np.c_[np.arange(1, len(A) + 1), A[:, 2], A[:, 1], A[:, 0]]  # row number, load, LLD, time
    f = _load("ifit", _ifit_text(X, "Column 1,Column 2,Column 3,Column 4"))
    assert {k: f["roles"][k] for k in ("time", "load", "lld")} == {"time": 3, "load": 1, "lld": 2}


def test_first_rows_and_hold():
    A, k = _ifit_rows(), np.arange(0, 1, 0.02)
    f = _load("ifit", _ifit_text(np.r_[np.c_[k, 0 * k, 0 * k + 0.1], A], "Time (s),LLD (mm),Load (kN)"))
    sh = _check("ifit", f)["sheet"]
    assert len(sh["head"]) == 10 and sh["start"] == len(k) + 1  # counted from 1
    inc = _check("ifit", f, all_rows=True)
    assert inc["sheet"]["start"] == 1 and "hold included" in inc["segment"]


def test_shape_check_catches_swapped_columns():
    f = _load("ifit", _ifit_text(_ifit_rows(), "Time (s),LLD (mm),Load (kN)"))
    assert all(x["ok"] for x in _check("ifit", f)["shape"])
    bad = _check("ifit", f, {**f["roles"], "load": f["roles"]["lld"], "lld": f["roles"]["load"]})
    assert not all(x["ok"] for x in bad["shape"])
    for t in TESTS:
        for g in parse(t):
            assert all(x["ok"] for x in _check(t, g)["shape"]), g["name"]


def test_errors_are_readable():
    r = json.loads(routes.handle_json("parse", json.dumps({"files": [{"name": "x.xls", "b64": ""}]})))
    assert r["ok"] and "not supported" in r["data"]["files"][0]["error"]
    r = json.loads(routes.handle_json("nope", "{}"))
    assert not r["ok"]


def _rut_file(name, Pm, u0, rate=50.0, hz=50, lld=True, after=5.0):
    """Synthetic high-temperature record: rise to Pm at u0, slow drop, stop `after` s past the peak."""
    v = rate / 60
    t = np.arange(0, u0 / v + after, 1 / hz)
    u = v * t
    x = u / u0
    P = Pm * np.where(x <= 1, x * np.exp(1 - x), np.exp(-0.5 * (x - 1) ** 2 / 0.6))
    head = "Time (s),Load (kN)" + (",LLD (mm)" if lld else "")
    rows = [f"{a:.4f},{b:.5f}" + (f",{c:.4f}" if lld else "") for a, b, c in zip(t, P, u)]
    return {"name": name, "b64": base64.b64encode(("\n".join([head] + rows) + "\n").encode()).decode()}


def test_idealrt_equations():
    F = call("parse", {"files": [_rut_file(f"rt{i}.csv", Pm, 3.8) for i, Pm in enumerate((5.8, 6.0))]})["files"]
    pl = payload(F)
    pl[1]["dims"] = {"t": 62, "D": 150, "av": 8.5}
    r = call("run", {"test": "idealrt", "settings": {"av7": True}, "files": pl})
    a, b = r["replicates"]
    tau = 0.356 * 5800 / (0.062 * 0.0191)
    assert abs(a["outputs"]["Pmax"] - 5.8) < 1e-3
    assert abs(a["outputs"]["tau"] - tau / 1000) < 0.5 and abs(a["outputs"]["RT"] - 6.618e-5 * tau) < 0.05
    assert a["warnings"] and "Air voids" in a["warnings"][0]  # av7 on, no air voids
    assert abs(b["outputs"]["RT7"] - 0.446 * math.exp(0.1186 * 8.5) * b["outputs"]["RT"]) < 1e-6
    assert a["checks"]["rate"]["ok"] and a["checks"]["hz"]["ok"]


def test_htidt_strength_without_lld():
    F = call("parse", {"files": [_rut_file("ht.csv", 2.5, 2.0, rate=50.8, lld=False, after=20)]})["files"]
    r = call("run", {"test": "htidt", "settings": {}, "files": payload(F)})["replicates"][0]
    assert abs(r["outputs"]["St_HT"] - 2000 * 2500 / (math.pi * 62 * 150)) < 1.0
    assert r["checks"]["rate"]["ok"] is None and r["checks"]["hz"]["ok"]
    F = call("parse", {"files": [_rut_file("ht2.csv", 2.5, 2.0, rate=50.8, after=20)]})["files"]
    r = call("run", {"test": "htidt", "settings": {}, "files": payload(F)})["replicates"][0]
    assert r["checks"]["rate"]["ok"] and abs(r["checks"]["rate"]["value"] - 50.8) < 0.5


def test_rutting_exports():
    for test, kw, st in (("idealrt", {}, {"av7": True}), ("htidt", {"rate": 50.8, "lld": False, "after": 20}, {})):
        F = call("parse", {"files": [_rut_file(f"{test}{i}.csv", 2.5 + 0.2 * i, 2.0, **kw) for i in range(3)]})["files"]
        r = call("run", {"test": test, "settings": st, "files": payload(F)})
        e = call("export", {"run": r["run"], "batch": {"project": "P", "mix": "M"}, "included": [True] * 3, "options": {"format": "xlsx"}})
        names = zipfile.ZipFile(io.BytesIO(base64.b64decode(e["b64"]))).namelist()
        assert any(n.endswith(".pdf") for n in names) and sum(n.endswith(".xlsx") for n in names) >= 4, names


def _tsr_payload(F, dims=None):
    out = []
    for f in F:
        tag = f["name"].split("_")[-1].split(".")[0]  # D1..D3 dry, C1..C3 conditioned
        d = {"t": 95.0, "D": 150.0, "cond": tag.startswith("C")}
        d.update((dims or {}).get(tag, {}))
        out.append({"id": f["id"], "roles": f["roles"], "units": {c["role"]: c["unit"] for c in f["cols"] if c["role"] != "ignore"},
                    "dims": d, "label": tag})
    return out


def test_tsr_examples_and_ratio():
    F = parse("tsr", "MixA")
    assert len(F) == 6 and all(f["roles"].get("lld") == 2 for f in F)  # LVDT, not the actuator column
    for std, want in (("t283", 0.92), ("d4867", 92.27)):
        r = call("run", {"test": "tsr", "settings": {"tsr_std": std}, "files": _tsr_payload(F)})
        reps = r["replicates"]
        assert all(x["checks"]["rate"]["ok"] for x in reps)  # LVDT rate about 50 mm/min
        assert all(x["checks"]["hz"]["ok"] is None for x in reps)  # no sampling minimum in either standard
        for x in reps:  # S_t = 2000 P / (pi t D)
            assert abs(x["outputs"]["ITS"] - 2e6 * x["outputs"]["Pmax"] / (math.pi * 95 * 150)) < 1e-6
        rows = [{"St": x["outputs"]["ITS"], "cond": x["cond"], "included": True} for x in reps]
        sm = methods.tsr_summary(rows, std)
        assert sm["dry"]["n"] == 3 and sm["cond"]["n"] == 3
        assert abs(sm["tsr"] - want) < 0.01, sm["tsr"]
    assert methods.tsr_summary([{"St": 1000, "cond": False, "included": True}, {"St": 925, "cond": True, "included": True}])["tsr"] == 0.93


def test_tsr_settings_flags_and_typed_peaks():
    r = call("run", {"test": "tsr", "settings": {"tsr_std": "t283", "cond": "w60"}, "files": [
        {"id": "t1", "typed": True, "peak": "4700", "peak_unit": "lbf", "label": "C4", "dims": {"t": 95, "D": 150, "cond": True, "sat_p": 84, "av": 8.1}},
        {"id": "t2", "typed": True, "peak": "", "label": "bad", "dims": {}}]})
    assert any("freeze-thaw" in d for d in r["settings"]["deviations"])
    a, b = r["replicates"]
    assert abs(a["outputs"]["Pmax"] - 4700 * 0.00444822) < 1e-9 and a["cond"] and a["checks"]["rate"]["ok"] is None
    assert any("80%" in w for w in a["warnings"]) and any("7.0 ± 0.5%" in n for n in a["notes"])
    assert "error" in b
    r = call("run", {"test": "tsr", "settings": {"tsr_std": "d4867", "cond": "ft60"}, "files": []})
    assert r["settings"]["deviations"] == [] and r["settings"]["standard"] == "ASTM D4867-26"


def test_tsr_export():
    F = parse("tsr", "MixA")
    files = _tsr_payload(F, {"C1": {"sat_p": 75, "damage": 1}, "D1": {"av": 7.1}})
    files.append({"id": "t1", "typed": True, "peak": "21.0", "peak_unit": "kn", "label": "C4", "dims": {"cond": True}})
    files.append({"id": "t2", "typed": True, "peak": "x", "label": "bad", "dims": {}})  # fails, so the include list is realigned
    r = call("run", {"test": "tsr", "settings": {}, "files": files})
    inc = [True] * len(r["replicates"])
    inc[0] = False
    ex = call("export", {"run": r["run"], "included": inc, "reasons": ["by hand"] + [""] * 7, "options": {"format": "xlsx"},
                         "batch": {"mix": "Mix A"}})
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(ex["b64"])))
    names = z.namelist()
    assert sum(n.endswith(".xlsx") for n in names) == 8 and any(n.endswith(".pdf") for n in names)
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(z.read(next(n for n in names if n.endswith("_summary.xlsx")))))
    assert wb.sheetnames[0] == "TSR"
    s = json.loads(z.read(next(n for n in names if n.endswith(".json"))))
    assert [x["included"] for x in s["mixes"][0]["specimens"]] == [False] + [True] * 6


# ---------------------------------------------------------------- HWTT
def _hwtt_run(mix, settings=None, swap_names=False):
    fs = sorted(glob.glob(os.path.join(ROOT, "examples", f"hwtt_{mix}_*")))
    files = [{"name": (f"file{i}" + os.path.splitext(f)[1]) if swap_names else os.path.basename(f),
              "b64": base64.b64encode(open(f, "rb").read()).decode()} for i, f in enumerate(fs)]
    P = call("parse", {"test": "hwtt", "files": files})["files"]
    G = call("hwtt_group", {"ids": [p["id"] for p in P]})["wheels"]
    R = call("run", {"test": "hwtt", "settings": settings or {},
                     "files": [{"id": w["curve"], "log": w["log"], "label": w["wheel"], "dims": {}} for w in G]})
    return P, G, R


def test_hwtt_reads_and_pairs_by_data():
    P, G, R = _hwtt_run("MixA", swap_names=True)
    assert sorted(p["kind"] for p in P) == ["st_log", "st_log", "st_txt", "st_txt"]
    assert len(G) == 2 and all(w["log"] for w in G)
    for w in G:  # each log sits with the result file of the same wheel
        assert next(p for p in P if p["id"] == w["curve"])["wheel"] in ("left", "right")


def test_hwtt_results_match_machine():
    _, _, R = _hwtt_run("MixA")
    for r in R["replicates"]:
        o = r["outputs"]
        assert abs(o["RD_end"] - o["m_rut"]) < 0.01  # the curve's last rut is the machine's rut
        assert abs(o["P_mid5"] - o["RD_end"]) < 0.02  # middle five of the profile = recorded rut
        assert o["N_end"] == 20000 and o["N_limit"] is None
        assert r["checks"]["end"]["key"] == "temp" and r["checks"]["temp"]["ok"] is False
    left = next(r for r in R["replicates"] if r["label"] == "left")["outputs"]
    right = next(r for r in R["replicates"] if r["label"] == "right")["outputs"]
    assert 15000 < left["SIP"] < 19000 and right["SIP"] is None
    assert all(x["ok"] for x in R["extra"]["replicates"])


def test_hwtt_early_stop_and_table_input():
    _, _, R = _hwtt_run("MixB")
    for r in R["replicates"]:
        assert r["checks"]["end"]["key"] == "sd" and r["checks"]["end"]["inferred"]
        assert r["outputs"]["N_end"] < 10000 and 4000 < r["outputs"]["SIP"] < 8000
    # the same left wheel as a plain table, rut negative and in inches
    t = open(os.path.join(ROOT, "examples", "hwtt_MixB_L.txt"), encoding="utf-8").read()
    rows = t.split("[GRAPH]")[1].strip().splitlines()[1:]
    csv = "Cycle,Impression (in),Water (C)\n" + "\n".join(f"{l.split()[0]},{-float(l.split()[1]) / 25.4:.6f},{l.split()[2]}" for l in rows if l.strip())
    P = call("parse", {"test": "hwtt", "files": [{"name": "t.csv", "b64": base64.b64encode(csv.encode()).decode()}]})["files"]
    roles = P[0]["roles"]
    assert set(roles) == {"passes", "rut", "temp"}
    R2 = call("run", {"test": "hwtt", "settings": {"temp_set": 64}, "files": [{"id": P[0]["id"], "roles": roles, "units": {"rut": "in"}, "dims": {}}]})
    a = R2["replicates"][0]["outputs"]
    b = next(r for r in R["replicates"] if r["label"] == "left")["outputs"]
    assert abs(a["RD5k"] - b["RD5k"]) < 0.01 and abs(a["SIP"] - b["SIP"]) < 20


def test_hwtt_other_parameters_are_the_agreed_five():
    import specs
    other = [o["key"] for o in specs.TESTS["hwtt"]["outputs"] if o.get("other")]
    assert other == ["SN", "LCST", "CRD20k", "RRI", "P_deep", "P_deep_at"]
    assert specs.TESTS["hwtt"]["dims"] == []


def test_hwtt_export():
    _, _, R = _hwtt_run("MixA")
    E = call("export", {"run": R["run"], "batch": {"project": "P", "mix": "A"}, "options": {"format": "xlsx"}})
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(E["b64"])))
    names = z.namelist()
    assert any(n.endswith("summary.pdf") for n in names) and sum(n.endswith(".xlsx") for n in names) == 3


def test_hwtt_reads_utf16_files():
    import hwtt
    for f in glob.glob(os.path.join(ROOT, "examples", "hwtt_MixA_L.*")):
        t = open(f, encoding="utf-8").read()
        for enc in ("utf-16", "utf-8-sig"):
            assert hwtt.sniff(hwtt._text(t.encode(enc))) in ("st_txt", "st_log")


def test_many_mixes_in_one_batch():
    import hwtt_report  # noqa: F401  shares the helpers below
    import report
    assert report._short("Dense graded 19 mm PG 76-22 with 20% RAP · R3", 22).endswith("· R3")
    assert len(report._short("Dense graded 19 mm PG 76-22 with 20% RAP · R3", 22)) <= 22
    assert report._mixes(["Mix A · R1", "Mix A · R2", "Mix B · R1", "Mix B · R2"]) == ["Mix A"] * 2 + ["Mix B"] * 2
    assert report._mixes(["mixA_R1", "mixA_R2", "mixB_R1", "mixB_R2"]) == ["mixA"] * 2 + ["mixB"] * 2
    assert report._mixes(["R1", "R2", "R3"]) is None and report._mixes(["Mix 1", "Mix 2"]) is None
    F = payload(parse("idt")) * 8  # 48 replicates, 24 mixes
    for i, f in enumerate(F):
        f = F[i] = dict(f)
        f["label"] = f"Mix {i // 2 + 1} · R{i % 2 + 1}"
    r = call("run", {"test": "idt", "settings": {}, "files": F})
    e = call("export", {"run": r["run"], "batch": {"mix": "All"}, "included": [True] * 48, "reasons": [""] * 48, "options": {"format": "csv"}})
    names = zipfile.ZipFile(io.BytesIO(base64.b64decode(e["b64"]))).namelist()
    assert len(names) == len(set(names)) == 51


def test_export_several_mixes():
    from openpyxl import load_workbook
    items = []
    for mix, name in (("MixA", "Mix A"), ("MixB", "Mix A"), ("MixB", "SMA 12.5")):
        r = call("run", {"test": "donut", "settings": {}, "files": payload(parse("donut", mix))})
        items.append({"run": r["run"], "included": [False, True, True, True], "reasons": ["by hand", "", "", ""], "batch": {"project": "P", "mix": name, "pg": "76-22"}})
        last = r
    e = call("export", {"mixes": items, "options": {"format": "csv"}})
    z = zipfile.ZipFile(io.BytesIO(base64.b64decode(e["b64"])))
    names = z.namelist()
    assert {n.split("/")[0] for n in names} == {"P_DONUT_all-mixes.xlsx", "P_DONUT_results.json", "MixA", "MixA-2", "SMA12.5"}  # two mixes may share a name
    assert sum(n.endswith("_summary.pdf") for n in names) == 3
    wb = load_workbook(io.BytesIO(z.read("P_DONUT_all-mixes.xlsx")))
    assert wb.sheetnames == ["Mixes", "Specimens", "Settings"]
    ws = wb["Mixes"]
    assert ws.max_row == 4 and [c.value for c in ws[4]][:3] == ["SMA 12.5", 3, 4]
    want = np.mean([x["outputs"]["DI"] for x in last["replicates"][1:]])
    assert abs(ws.cell(4, 4).value - want) < 1e-9
    assert wb["Specimens"].max_row == 13 and wb["Specimens"]["D2"].value == "Excluded" and wb["Specimens"]["E2"].value == "by hand"
    one = call("export", {"mixes": items[:1], "options": {"format": "csv"}})
    assert one["name"] == "P_DONUT_MixA.zip"


def test_results_file_round_trip():
    import gzip
    from openpyxl import load_workbook
    for test, mixes in (("donut", ("MixA", "MixB")), ("tsr", ("MixA",)), ("hwtt", ("MixA", "MixB"))):
        items, runs, src = [], [], {}
        for k, mix in enumerate(mixes):
            if test == "hwtt":
                r = _hwtt_run(mix)[2]
            else:
                loaded = parse(test, mix)
                r = call("run", {"test": test, "settings": {}, "files": _tsr_payload(loaded) if test == "tsr" else payload(loaded)})
            n = len(r["replicates"])
            items.append({"run": r["run"], "uid": f"u{k}", "included": [i != 1 for i in range(n)], "reasons": ["by hand" if i == 1 else "" for i in range(n)],
                          "readings": [{"t": {"vals": ["62", "61"], "ok": True}}] * n, "batch": {"project": "P", "mix": mix, "temp": "25.0", "temp_unit": "C", "pg": "76-22"}})
            runs.append(r)
        e = call("export", {"mixes": items, "options": {"format": "csv"}})
        raw = base64.b64decode(e["b64"])
        z = zipfile.ZipFile(io.BytesIO(raw))
        js = [n for n in z.namelist() if n.endswith(".json")]
        assert len(js) == 1 and js[0].endswith("_results.json")
        d = json.loads(z.read(js[0]))
        for f in d["files"]:  # the original files, byte for byte
            with open(os.path.join(ROOT, "examples", f["name"]), "rb") as fh:
                assert gzip.decompress(base64.b64decode(f["gzip_base64"])) == fh.read()
        assert all(s["data"] is not None and s["readings"] for m in d["mixes"] for s in m["specimens"])
        both = call("open_results", {"files": [{"name": "a.zip", "b64": e["b64"]}, {"name": "a.json", "b64": base64.b64encode(z.read(js[0])).decode()}]})["files"]
        assert both[0]["mixes"] == both[1]["mixes"] and both[0]["has_files"]
        for m, r in zip(both[0]["mixes"], runs):
            assert [s["included"] for s in m["specimens"]] == [i != 1 for i in range(len(r["replicates"]))] and m["specimens"][1]["reason"] == "by hand"
            for s, q in zip(m["specimens"], r["replicates"]):
                for key, v in s["outputs"].items():
                    assert v == q["outputs"].get(key), (test, key)
        m = both[0]["mixes"][0]
        x = call("compare_export", {"test": test, "reference": 1, "mixes": [
            {**items[0], "source": "This session"},
            {"settings": m["settings"], "specimens": m["specimens"], "included": items[0]["included"], "reasons": items[0]["reasons"], "batch": {**m["details"], "mix": "Old"}, "source": "a.zip"}]})
        rows = list(load_workbook(io.BytesIO(base64.b64decode(x["b64"])))["Mixes"].iter_rows(values_only=True))
        at = next(i for i, h in enumerate(rows[0]) if " vs. Old" in h)
        assert rows[1][1:at] == rows[2][1:at] and rows[1][at] == 0  # the same mix gives the same row either way
    bad = call("open_results", {"files": [{"name": n, "b64": base64.b64encode(t).decode()} for n, t in (("x.json", b"hi"), ("old.json", b'{"tool": "Mix Test Analyzer v0.4"}'), ("y.zip", b"PK\x03\x04"))]})["files"]
    assert all(f["error"] for f in bad) and "older version" in bad[1]["error"]


def test_restore_brings_a_download_back():
    F = parse("tsr", "MixA")
    files = _tsr_payload(F, {"D1": {"av": 7.1}})
    files.append({"id": "t1", "typed": True, "peak": "21.0", "peak_unit": "kn", "label": "C4", "dims": {"t": 95.0, "D": 150.0, "cond": True}})
    r = call("run", {"test": "tsr", "settings": {"tsr_std": "d4867"}, "files": files})
    e = call("export", {"mixes": [{"run": r["run"], "included": [True] * 7, "reasons": [""] * 7, "dim_mode": "ind", "batch": {"mix": "Mix A", "color": "#0072B2"}}], "options": {"format": "csv"}})
    d = call("restore", {"b64": e["b64"]})
    m = d["mixes"][0]
    assert d["test"] == "tsr" and len(d["files"]) == 6 and m["dim_mode"] == "ind" and m["details"]["color"] == "#0072B2"
    again = []
    for s in m["specimens"]:
        if s["typed_peak"]:
            again.append({"id": "t9", "typed": True, "peak": s["typed_peak"]["value"], "peak_unit": s["typed_peak"]["unit"], "label": s["name"], "dims": s["dimensions_given"]})
        else:
            again.append({"id": d["files"][s["data"]]["id"], "roles": s["columns"]["roles"], "units": s["columns"]["units"], "label": s["name"], "dims": s["dimensions_given"]})
    q = call("run", {"test": "tsr", "settings": m["settings"], "files": again})
    assert [x["outputs"] for x in q["replicates"]] == [x["outputs"] for x in r["replicates"]]
    assert [x["cond"] for x in q["replicates"]] == [x["cond"] for x in r["replicates"]]
    # a results file without its test files can only be compared
    j = json.loads(zipfile.ZipFile(io.BytesIO(base64.b64decode(e["b64"]))).read("Project_TSR_MixA_results.json"))
    j["files"] = []
    bad = json.loads(routes.handle_json("restore", json.dumps({"b64": base64.b64encode(json.dumps(j).encode()).decode()})))
    assert not bad["ok"] and "only be used in Compare" in bad["error"]
