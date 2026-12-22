"""The results file: one JSON with everything needed to compare mixes later or to process them again.

It holds each mix with its specimens (names, dimensions as typed, column mapping, results, exclusions)
and the original test files, compressed. pack() writes it. open_results() reads it back from the JSON
or from the whole zip the tool made.
"""
import base64
import gzip
import io
import json
import math
import zipfile

import core
import specs

FORMAT = "mix-test-analyzer-results"
SCHEMA = 1


def _pick(run, lst):
    """Line a per-replicate list from the page up with the stored replicates."""
    n = len(run["reps"])
    idx = run.get("ok_idx") or list(range(n))
    lst = lst or []
    if len(lst) != n and len(lst) > max(idx, default=-1):
        lst = [lst[i] for i in idx]
    return lst if len(lst) == n else [None] * n


def pack(items, files, version):
    """items: [(run, item)] as in the export request. files: the loaded files, id -> {"name", "src"}."""
    import report
    run0 = items[0][0]
    spec = specs.TESTS[run0["test"]]
    names, data, mixes = {}, [], []

    def keep(fid):
        F = files.get(fid)
        if not F or "src" not in F:
            return None
        if fid not in names:
            names[fid] = len(data)
            data.append({"name": F["name"], "gzip_base64": base64.b64encode(F["src"]).decode("ascii")})
        return names[fid]

    for run, it in items:
        mask, why = report._masks(run, it)
        b = dict(it.get("batch") or {})
        sp = []
        for rep, m, w, typed_in in zip(run["reps"], mask, why, _pick(run, it.get("readings"))):
            res = rep["res"]
            sp.append({"name": rep["label"], "file": rep.get("file"), "data": keep(rep.get("fid")),
                       "log": rep.get("log"), "log_data": keep(rep.get("log_fid")) if rep.get("log_fid") else None,
                       "columns": rep.get("mapping"), "conditioned": rep.get("cond"), "typed_peak": res.get("peak_in"),
                       "dimensions": res.get("dims") or rep.get("dims"), "dimensions_given": rep.get("raw_dims"), "readings": typed_in,
                       "included": m, "reason": "" if m else w, "results": res["outputs"], "warnings": [report._plain(x) for x in res["warnings"]]})
        mixes.append({"id": it.get("uid"), "name": b.pop("mix", None) or "Mix", "details": b, "settings": run["settings"], "dim_mode": it.get("dim_mode"), "specimens": sp})
    out = {"format": FORMAT, "schema": SCHEMA, "tool": f"Mix Test Analyzer v{version}", "test": run0["test"],
           "standard": "AASHTO T 324-23" if run0["test"] == "hwtt" else report._std_plain(spec, run0["settings"]), "mixes": mixes, "files": data}
    return json.dumps(core.clean(out), indent=1, ensure_ascii=False)


def _read(raw):
    try:
        d = json.loads(raw.decode("utf-8-sig") if isinstance(raw, bytes) else raw)
    except (ValueError, UnicodeDecodeError):
        raise ValueError("This is not a results file. Add the _results.json file from a download, or the whole zip.")
    if isinstance(d, dict) and d.get("format") != FORMAT and str(d.get("tool", "")).startswith("Mix Test Analyzer"):
        raise ValueError("This file comes from an older version of the tool and holds no results. Process the test files again.")
    if not isinstance(d, dict) or d.get("format") != FORMAT or d.get("test") not in specs.TESTS or not isinstance(d.get("mixes"), list):
        raise ValueError("This is not a results file. Add the _results.json file from a download, or the whole zip.")
    if d.get("schema", 0) > SCHEMA:
        raise ValueError("This file comes from a newer version of the tool. Refresh the page and try again.")
    return d


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _load(raw):
    """The results file as a dict, from the JSON or from the zip that holds it."""
    if raw[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                js = [n for n in z.namelist() if n.endswith("_results.json")]
                if not js:
                    raise ValueError("This zip has no _results.json file. Downloads made before this feature do not have one. Process the test files again.")
                raw = z.read(js[0])
        except zipfile.BadZipFile:
            raise ValueError("This zip could not be opened.")
    return _read(raw)


def unpack(raw):
    """Everything needed to process a results file again: its test files as (name, bytes) and what was entered."""
    d = _load(raw)
    files = []
    for f in d.get("files") or []:
        try:
            files.append((str(f["name"]), gzip.decompress(base64.b64decode(f["gzip_base64"]))))
        except Exception:
            raise ValueError("The test files inside this results file could not be read. The file may be damaged.")
    mixes = []
    for m in d["mixes"]:
        sp = [{k: s.get(k) for k in ("name", "data", "log_data", "columns", "conditioned", "typed_peak", "dimensions_given", "readings", "included", "reason")}
              for s in m.get("specimens") or []]
        for s in sp:
            if s["typed_peak"] is None and not (isinstance(s["data"], int) and 0 <= s["data"] < len(files)):
                raise ValueError("This results file does not hold the original test files, so it can only be used in Compare.")
        if sp:
            mixes.append({"name": str(m.get("name") or "Mix"), "details": m.get("details") or {}, "settings": m.get("settings") or {}, "dim_mode": m.get("dim_mode"), "specimens": sp})
    if not mixes:
        raise ValueError("This results file holds no specimens.")
    return {"test": d["test"], "files": files, "mixes": mixes}


def open_results(name, raw):
    """Mixes of a results file, without the original test files. Only known outputs are passed on."""
    d = _load(raw)
    spec = specs.TESTS[d["test"]]
    keys = [o["key"] for o in spec["outputs"]]
    mixes = []
    for m in d["mixes"]:
        reps = []
        for s in m.get("specimens") or []:
            r = s.get("results") or {}
            dims = {k: (v if isinstance(v, bool) else _num(v)) for k, v in (s.get("dimensions") or {}).items()}
            reps.append({"label": str(s.get("name") or "Specimen"), "file": s.get("file"), "cond": bool(s.get("conditioned")), "dims": dims,
                         "outputs": {k: _num(r.get(k)) for k in keys}, "warnings": [str(w) for w in s.get("warnings") or []],
                         "included": s.get("included") is not False, "reason": str(s.get("reason") or "")})
        if reps:
            mixes.append({"id": m.get("id"), "name": str(m.get("name") or "Mix"), "details": m.get("details") or {}, "settings": m.get("settings") or {}, "specimens": reps})
    if not mixes:
        raise ValueError("This results file holds no specimens.")
    return {"name": name, "test": d["test"], "mixes": mixes, "has_files": bool(d.get("files"))}


def as_run(test, settings, specimens):
    """A stored-run look-alike for mixes that came from a results file, for the comparison workbook."""
    return {"test": test, "settings": settings or {}, "reps": [
        {"label": s["label"], "file": s.get("file"), "cond": bool(s.get("cond")), "dims": s.get("dims") or {},
         "res": {"outputs": s.get("outputs") or {}, "dims": s.get("dims") or {}, "warnings": s.get("warnings") or []}} for s in specimens]}
