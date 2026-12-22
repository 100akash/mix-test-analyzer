"""Read test files and guess what each column holds.

Handles plain CSV/TSV/TXT, DAQ exports with metadata lines and a units
row, and XLSX (first sheet). Returns the numeric table plus a guess for
each column's role and unit. The page asks the user to confirm.
"""
import csv
import io
import re

import numpy as np

ROLES = ["time", "load", "load2", "lld", "lld2", "cmod", "ignore"]

LOAD_UNITS = {"kn": 1.0, "n": 1e-3, "lbf": 4.4482216e-3, "lb": 4.4482216e-3, "kip": 4.4482216, "kgf": 9.80665e-3}
DISP_UNITS = {"mm": 1.0, "in": 25.4, "um": 1e-3, "m": 1000.0, "cm": 10.0}
TIME_UNITS = {"s": 1.0, "ms": 1e-3, "min": 60.0}


# "1,234" or "12,345.6": commas that group thousands. "0,123" is never one.
_GROUP = r"[-+]?[1-9]\d{0,2}(?:%s\d{3})+"
_THOU_COMMA = re.compile(_GROUP % "," + r"(?:\.\d*)?(?:[eE][-+]?\d+)?$")
_THOU_DOT = re.compile(_GROUP % r"\." + r"(?:,\d*)?(?:[eE][-+]?\d+)?$")
_DEC_COMMA = re.compile(r"[-+]?\d*,\d+(?:[eE][-+]?\d+)?$")


def _clean_cell(s):
    return str(s).strip().strip('"').strip()


def comma_style(rows, delim):
    """What a comma inside a number means in this file: "decimal" or "thousands".
    Decided once for the whole file, because "1,234" alone can be either."""
    group_only = has_dot = False
    for r in rows:
        for c in r:
            c = _clean_cell(c)
            if "," not in c:
                if "." in c and re.fullmatch(r"[-+]?\d*\.\d+(?:[eE][-+]?\d+)?", c):
                    has_dot = True
                continue
            if "." in c:  # both marks in one number: the last one is the decimal mark
                if _THOU_COMMA.match(c):
                    return "thousands"
                if _THOU_DOT.match(c):
                    return "decimal"
                continue
            if _THOU_COMMA.match(c):
                group_only = True
            elif _DEC_COMMA.match(c):
                return "decimal"
    if group_only:
        return "thousands" if has_dot or delim != "semicolon" else "decimal"
    return "decimal"


def _num(s, commas="decimal"):
    s = _clean_cell(s)
    if s == "":
        return None
    try:
        return float(s)
    except ValueError:
        pass
    if "," not in s:
        return None
    if commas == "thousands":
        s = s.replace(",", "") if _THOU_COMMA.match(s) else s
    elif _THOU_DOT.match(s):
        s = s.replace(".", "").replace(",", ".")
    else:
        s = s.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def decode(data):
    """Bytes to text. UTF-16 only when the file shows it, so Windows files with a ° or µ still open."""
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16", errors="replace")
    head = data[:2000]
    if head.count(b"\x00") > 0.2 * len(head):
        enc = "utf-16-le" if head[1::2].count(b"\x00") >= head[::2].count(b"\x00") else "utf-16-be"
        return data.decode(enc, errors="replace")
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def _rows_from_text(text):
    lines = text.splitlines()
    sample = "\n".join(lines[:200])
    counts = {d: sample.count(d) for d in [",", "\t", ";"]}
    delim = max(counts, key=counts.get)
    # semicolon files often use decimal commas, which inflate the comma count
    lines_nonempty = [ln for ln in lines[:200] if ln.strip()]
    if counts[";"] and sum(";" in ln for ln in lines_nonempty) >= 0.8 * len(lines_nonempty):
        delim = ";"
    elif counts["\t"] and sum("\t" in ln for ln in lines_nonempty) >= 0.8 * len(lines_nonempty):
        delim = "\t"
    if counts[delim] == 0:
        return [ln.split() for ln in lines], "space"
    if delim == ";" and counts[","] > 0:
        pass  # decimal commas, handled by _num
    return list(csv.reader(lines, delimiter=delim)), {",": "comma", "\t": "tab", ";": "semicolon"}[delim]


def _rows_from_xlsx(data):
    import openpyxl  # loaded by the worker for xlsx files
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows = []
    for r in ws.iter_rows(values_only=True):
        rows.append(["" if v is None else str(v) for v in r])
    return rows


def _strip_trailing(rows):
    out = []
    for r in rows:
        r = list(r)
        while r and str(r[-1]).strip() == "":
            r.pop()
        out.append(r)
    return out


def _is_numeric_row(r, commas="decimal"):
    if not r:
        return False
    vals = [_num(x, commas) for x in r]
    good = sum(v is not None for v in vals)
    return good >= max(2, int(0.8 * len(r)))


def read_table(name, data):
    """Return (header list, units list, numeric 2D array, meta dict)."""
    low = name.lower()
    meta = {"name": name}
    if low.endswith(".xls"):
        raise ValueError("Old .xls files are not supported. Save the file as .xlsx or .csv and add it again.")
    if low.endswith(".xlsx") or low.endswith(".xlsm"):
        rows = _rows_from_xlsx(data)
        meta["format"] = "xlsx"
    else:
        text = decode(data) if isinstance(data, bytes) else data
        rows, delim = _rows_from_text(text)
        meta["format"] = "text"
        meta["delimiter"] = delim
    rows = _strip_trailing(rows)
    commas = comma_style(rows, meta.get("delimiter"))

    # first block of at least 5 numeric rows
    start = None
    for i in range(len(rows)):
        if _is_numeric_row(rows[i], commas) and all(_is_numeric_row(rows[j], commas) for j in range(i, min(i + 5, len(rows)))):
            start = i
            break
    if start is None:
        raise ValueError("No block of numeric data was found in this file.")
    width = max(len(rows[j]) for j in range(start, min(start + 50, len(rows))))

    # header and units rows: the nearest non-empty, non-numeric rows above
    above = [k for k in range(start - 1, -1, -1) if any(str(c).strip() for c in rows[k])]
    header, units = None, None
    if above:
        k = above[0]
        cand = rows[k]
        if len(above) > 1 and _looks_units(cand):
            units = cand
            header = rows[above[1]]
            meta["units_row"] = True
        else:
            header = cand
    if header is None:
        header = [f"Column {i + 1}" for i in range(width)]
        meta["no_header"] = True
    header = [str(h).strip().strip('"').strip() for h in header] + [""] * width
    header = [h if h else f"Column {i + 1}" for i, h in enumerate(header[:width])]
    units = ([str(u).strip().strip('"').strip() for u in units] + [""] * width)[:width] if units else [""] * width
    meta["metadata_lines"] = int(max(0, (above[-1] if above else start) - 0)) if above else 0
    meta["header_line"] = int(above[1] if meta.get("units_row") else (above[0] if above else -1)) + 1

    data_rows = []
    for r in rows[start:]:
        vals = [_num(x, commas) for x in (list(r) + [""] * width)[:width]]
        if sum(v is not None for v in vals) < max(2, int(0.8 * width)):
            if data_rows:
                # allow a few junk rows inside data, stop on a footer block
                continue
            continue
        data_rows.append([np.nan if v is None else v for v in vals])
    arr = np.array(data_rows, float)
    # drop all-NaN columns
    keep = [i for i in range(arr.shape[1]) if np.isfinite(arr[:, i]).any()]
    arr = arr[:, keep]
    header = [header[i] for i in keep]
    units = [units[i] for i in keep]
    return header, units, arr, meta


def _looks_units(r):
    txt = " ".join(str(c) for c in r).lower()
    if not txt.strip():
        return False
    toks = [str(c).strip().strip("()[]").rstrip(".").lower() for c in r if str(c).strip()]
    known = set(LOAD_UNITS) | set(DISP_UNITS) | set(TIME_UNITS) | set(UNIT_ALIAS) | {"mm/min", "µm", "μm", "pt", "-", "°c", "°f", "c", "f"}
    return sum(t in known for t in toks) >= max(1, len(toks) // 2)


UNIT_ALIAS = {"sec": "s", "secs": "s", "seconds": "s", "second": "s", "msec": "ms", "inch": "in", "inches": "in",
              "minutes": "min", "minute": "min", "millimeter": "mm", "millimeters": "mm",
              "lbs": "lbf", "lb": "lbf", "pounds": "lbf", "kips": "kip", "kilonewton": "kn", "kilonewtons": "kn",
              "newton": "n", "newtons": "n", "micron": "um", "microns": "um"}


def _unit_from_text(s):
    """Unit named in a header or units cell: "Load (kN)", "in.", "Load, lbf", "lld_mm"."""
    s = s.lower().replace("µ", "u").replace("μ", "u")

    def look(tok):
        tok = tok.strip().rstrip(".")
        tok = UNIT_ALIAS.get(tok, tok)
        for table, kind in ((LOAD_UNITS, "load"), (DISP_UNITS, "disp"), (TIME_UNITS, "time")):
            if tok in table:
                return tok, kind
        return None
    for m in re.finditer(r"[\(\[]\s*([a-z/]+)\.?\s*[\)\]]", s):
        got = look(m.group(1))
        if got:
            return got
    got = look(s)
    if got:
        return got
    # last word of the name, after a comma, space, slash or underscore. A bare "m" is too vague here.
    m = re.search(r"[,_\s/\-]([a-z]+)\.?\s*$", s)
    if m and m.group(1) != "m":
        got = look(m.group(1))
        if got:
            return got
    # words inside the name
    for word, kind in (("kn", "load"), ("lbf", "load"), ("lbs", "load"), ("kip", "load"), ("mm", "disp"), ("inch", "disp")):
        if re.search(r"(?<![a-z])" + word + r"(?![a-z])", s):
            return ({"inch": "in", "lbs": "lbf"}.get(word, word)), kind
    return None, None


def _rises(v):
    """Does a column rise overall? Averages of 25 slices, so sensor noise and a hold at the start do not matter."""
    if len(v) < 25:
        return False
    m = np.array([float(np.mean(q)) for q in np.array_split(v, 25)])
    return bool(np.ptp(m) > 0 and np.mean(np.diff(m) > -0.01 * np.ptp(m)) > 0.9 and m[-1] > m[0] + 0.8 * np.ptp(m))


def guess_columns(header, units, arr):
    """Guess role and unit for every column."""
    cols = []
    for i, h in enumerate(header):
        name = h.lower()
        u, ukind = _unit_from_text(units[i]) if units[i] else (None, None)
        if u is None:
            u, ukind = _unit_from_text(h)
        col = arr[:, i]
        fin = col[np.isfinite(col)]
        info = {"index": i, "name": h, "unit_text": units[i], "first": [float(x) for x in fin[:3]],
                "min": float(fin.min()) if len(fin) else None, "max": float(fin.max()) if len(fin) else None}
        score = {}
        if re.search(r"\b(point|pt|index|count|sample|step|cycle|segment|row|record|no|id|scan)s?\b", name):
            score["ignore"] = 5
        if re.search(r"time|\bsec\b|elapsed", name) or ukind == "time":
            score["time"] = 6
        if re.search(r"load|force", name) or ukind == "load":
            score["load"] = 6 + (1 if "top" in name else 0) + (1 if "load" in name else 0)
        if re.search(r"cmod|crack.?mouth|\bcod\b|clip", name):
            score["cmod"] = 8
        if re.search(r"lld|load.?line", name):
            score["lld"] = 9
        elif re.search(r"lvdt", name):
            score["lld"] = 7
        elif re.search(r"disp|deform|extens|position|stroke|actuator|\bram\b|crosshead", name) or ukind == "disp":
            score["lld"] = 5 - (1 if re.search(r"position|stroke|actuator|ram|crosshead", name) else 0)
        if re.search(r"temp", name):
            score = {"ignore": 9}
        info["scores"] = score
        info["unit"] = u
        info["unit_source"] = "header" if u else None
        cols.append(info)

    # time column fallback: the increasing column with the steadiest steps. A clock is steadier than a sensor.
    # Whole numbers going up by one are a row counter, never time or displacement.
    for c in cols:
        d = np.diff(arr[:, c["index"]][np.isfinite(arr[:, c["index"]])])
        c["counter"] = bool(len(d) > 5 and np.allclose(d, 1.0) and c["first"] and float(c["first"][0]).is_integer())
    if not any("time" in c["scores"] for c in cols):
        best = None
        for c in cols:
            col = arr[:, c["index"]]
            d = np.diff(col[np.isfinite(col)])
            if c["counter"] or c["scores"] or len(d) <= 5 or np.mean(d > 0) <= 0.95:
                continue
            d = d[d > 0]  # a clock may restart between a hold and the test
            uneven = float(np.std(d) / np.mean(d))
            if uneven < 0.2 and (best is None or uneven < best[0]):
                best = (uneven, c)
        # with a single rising column and no named displacement, that column is the displacement
        others = [c for c in cols if best and c is not best[1] and not c["counter"] and not c["scores"]
                  and _rises(arr[:, c["index"]][np.isfinite(arr[:, c["index"]])])]
        if best and (others or any({"lld", "cmod"} & set(c["scores"]) for c in cols)):
            best[1]["scores"]["time"] = 3

    # value-based guesses for columns the names do not explain
    n = arr.shape[0]
    def _fin(i):
        c = arr[:, i]
        return c[np.isfinite(c)]
    named = lambda role: any(role in c["scores"] for c in cols)
    free = [c for c in cols if not c["scores"] and not c["counter"]]
    if not named("load"):
        best = None
        for c in free:
            v = _fin(c["index"])
            if len(v) < 20 or np.ptp(v) <= 0:
                continue
            k = int(np.argmax(v))
            if 0.03 * len(v) < k < 0.97 * len(v) and v[-1] < v[k] - 0.4 * np.ptp(v):
                score = np.ptp(v)
                if best is None or score > best[0]:
                    best = (score, c)
        if best:
            best[1]["scores"]["load"] = 2
            best[1]["by_values"] = True
    if not named("lld"):
        for c in free:
            if c["scores"]:
                continue
            v = _fin(c["index"])
            if len(v) < 20 or np.ptp(v) <= 0:
                continue
            if _rises(v):
                c["scores"]["lld"] = 2
                c["by_values"] = True
                break

    taken = set()
    def pick(role, k=1):
        best = sorted([c for c in cols if role in c["scores"] and c["index"] not in taken], key=lambda c: -c["scores"][role])
        return best[:k]
    roles = {}
    for role in ["time", "load", "cmod", "lld"]:
        got = pick(role, 2 if role == "lld" else 1)
        if got:
            roles[role] = got[0]["index"]
            taken.add(got[0]["index"])
            if role == "lld" and len(got) > 1 and got[1]["scores"]["lld"] >= 5 and re.search(r"lld|lvdt", got[1]["name"].lower()) and re.search(r"lld|lvdt", got[0]["name"].lower()):
                roles["lld2"] = got[1]["index"]
                taken.add(got[1]["index"])
    for c in cols:
        c["role"] = next((r for r, i in roles.items() if i == c["index"]), "ignore")
        # unit guess from magnitude when the header does not say
        if c["unit"] is None and c["role"] != "ignore":
            c["unit"], c["unit_source"] = _unit_from_values(c["role"], arr[:, c["index"]])
    notes = []
    guessed = [c for c in cols if c.get("by_values") and c["role"] != "ignore"]
    if guessed:
        notes.append("Guessed from the values, since the names do not say: " + ", ".join(f"{c['name']} as {c['role'].upper()}" for c in guessed) + ". Check these.")
    loads = [c for c in cols if "load" in c["scores"]]
    if len(loads) > 1:
        notes.append("More than one load column. Pick the load cell you used, or set the other one as Load 2 to average them.")
    lds = [c for c in cols if "lld" in c["scores"]]
    if len(lds) > 1:
        notes.append("More than one displacement column. Pick the one that is LLD.")
    return cols, roles, notes


def _unit_from_values(role, col):
    fin = np.abs(col[np.isfinite(col)])
    if not len(fin):
        return None, "unknown"
    mx = float(np.max(fin))
    if role == "load":
        if mx > 200:
            return "n", "guess"
        return "kn", "guess"
    if role in ("lld", "lld2", "cmod"):
        if mx > 200:
            return "um", "guess"
        return "mm", "guess"
    if role == "time":
        d = np.diff(col[np.isfinite(col)])
        d = d[d > 0]
        if len(d) and np.median(d) >= 5:
            return "ms", "guess"
        return "s", "guess"
    return None, "unknown"


KIND = {"load": "load", "load2": "load", "lld": "disp", "lld2": "disp", "cmod": "disp", "time": "time"}
# Peak loads (kN) wide enough for any mix. Only used to choose between metric and US units when a file names none.
PEAK_KN = {"ifit": (0.5, 12), "idealct": (2, 50), "donut": (2, 50), "scb": (0.5, 15), "sltscb": (0.5, 20), "dct": (0.5, 12),
           "idt": (5, 150), "htidt": (0.5, 20), "idealrt": (1, 40), "tsr": (2, 60)}


def header_unit(name, unit_text, role):
    """Unit named by the file for this role, or None. A unit of the wrong kind does not count."""
    for txt in (unit_text, name):
        u, kind = _unit_from_text(txt) if txt else (None, None)
        if u and kind == KIND.get(role):
            return u
    return None


def load_unit(col, test):
    """Load unit from the size of the peak. Metric first, US units only when metric makes no sense for the test."""
    fin = np.abs(col[np.isfinite(col)])
    if not len(fin):
        return "kn"
    mx, (lo, hi) = float(fin.max()), PEAK_KN.get(test, (0.5, 150))
    for u in ("kn", "n", "lbf", "kip"):
        if lo <= mx * LOAD_UNITS[u] <= hi:
            return u
    return _unit_from_values("load", col)[0]


def time_segment(t, P=None):
    """(first, stop) rows of the test itself, when time restarts inside a file.
    Frames restart the clock between a contact hold, the test and an unloading step. The test is
    the block that holds the largest load. Without a load column it is the last block."""
    t = np.asarray(t, float)
    cuts = [0] + [int(i) + 1 for i in np.where(np.diff(t) < 0)[0]] + [len(t)]
    if len(cuts) == 2:
        return 0, len(t)
    if P is None or not np.isfinite(P).any():
        return cuts[-2], cuts[-1]
    k = int(np.nanargmax(np.abs(np.asarray(P, float))))
    i = max(j for j, c in enumerate(cuts[:-1]) if c <= k)
    return cuts[i], cuts[i + 1]


def signature(header):
    return "|".join(h.lower() for h in header)
