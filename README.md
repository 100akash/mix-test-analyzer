# Mix Test Analyzer

A tool for processing asphalt mixture performance test files, for cracking, moisture damage and rutting.
Upload the load and displacement files from your test frame.
The tool maps the columns, checks the loading rate, fits the curves and reports the indices.

**Use it online:** https://akashto.com/mix-test-analyzer/

It runs entirely in your browser. Your files are read in the page and never uploaded.

## Tests

| Domain | Test | Standard | Main outputs |
|---|---|---|---|
| Intermediate | I-FIT | AASHTO T 393-21 | Flexibility index, G<sub>f</sub>, post-peak slope |
| Intermediate | IDEAL-CT | ASTM D8225-19 | CT<sub>index</sub>, G<sub>f</sub>, \|m<sub>75</sub>\|, N<sub>flex</sub> |
| Intermediate | DONUT | *Draft* ASTM | DONUT index, G<sub>f</sub>, \|S<sub>75</sub>\| |
| Intermediate | TSR | AASHTO T 283-26 or ASTM D4867-26 | Tensile strength ratio, dry and conditioned strengths S<sub>1</sub> and S<sub>2</sub> |
| Low | SCB | AASHTO T 394-21 | G<sub>f</sub> with power-law tail, K<sub>IC</sub>, stiffness |
| Low | SLT-SCB | *Draft* ASTM | LCI, pre-peak G<sub>f</sub>, loading stiffness |
| Low | DCT | ASTM D7313-20 | G<sub>f</sub> from load vs. measured CMOD (fitted CMOD optional) |
| Low | IDT strength | AASHTO T 322-07 | Tensile strength. Creep compliance is not supported. |
| High | HT-IDT | ASTM D8666-26 | HT-IDT strength S<sub>t,HT</sub> |
| High | IDEAL-RT | ASTM D8360-22 | RT<sub>Index</sub>, shear strength τ<sub>f</sub> (RT<sub>Index</sub> at 7% air voids optional for cores) |
| High | HWTT | AASHTO T 324-23 | Rut depth at 5,000 passes and at the end, passes to the rut limit, SIP with creep and stripping slopes |

Low and intermediate temperature tests address cracking. TSR addresses moisture damage. High temperature tests address rutting. APA (AASHTO T 340) is planned.

HWTT reads the InstroTek SmarTracker result file (.txt) and its profile log (.log) directly, and any table with a pass column and a rut depth column. SIP follows the NCAT method (Yin, Chen and Li 2025): tangents to a Francken fit. Five other parameters from the literature (RRI, CRD, SN, LC<sub>ST</sub> and the deepest point of the profile) are shown apart from the T 324-23 results.

N<sub>flex</sub> follows Yin et al. (2018). The two draft methods may change before they are published.

## How it works

1. **Test.** Pick the temperature domain (low, intermediate or high), record the test temperature, and pick the test.
2. **Upload.** Add one file per replicate (CSV, TXT or XLSX), for one mix or several. The tool sorts them into mixes by file name. Rename a mix, or drag files between mixes. The tool finds time, load, LLD and CMOD columns and their units. It shows the first 10 rows as a table with a picker on each column, next to the curve. Confirm the columns once per file format. Units the file does not name are set automatically from the values and the loading rate. Time is optional for every test. Without it, the tool still processes the file but skips the loading-rate and sampling checks. If a frame records load or displacement as negative, the tool flips the sign and says so in the checks and the report. It checks the loading rate and sampling rate against the standard and plots each curve. You can also add the zip or `_results.json` of an earlier download here. Its files, columns, mixes, names, dimensions and settings all come back, ready to run again.
3. **Process.** Choose raw or fitted data, trims, seating energy and load tare. Look at the fit. Enter the specimen dimensions and the batch details. Then run.
   For HWTT, the files are grouped into wheels. A profile log joins the wheel whose rut it matches. Set the rut limit and, if needed, the water set point. Air voids are optional.
   For TSR, tick Conditioned for each moisture-conditioned specimen, pick the standard and the conditioning for the batch, and add optional air voids, saturation, swell and visual damage. Specimens with only a peak load can be typed in.
4. **Results.** Mean, SD and COV of each output for each mix, with each replicate's values and checks. Remove one outlier or exclude replicates by hand. Export a zip with:
   - one Excel workbook per replicate (summary, processed data with a chart, fit details),
   - a summary workbook,
   - a PDF report (summary page, one page per replicate, methods and references),
   - a results file (`_results.json`) with the results, dimensions, settings and the original test files.

   Several mixes in one download share one results file and one workbook, with a folder per mix.
5. **Compare.** See mixes side by side, one test at a time. Lists the mixes of this session and any you add from earlier downloads (the zip or its `_results.json`). Pick a reference mix and download the comparison as a workbook.

Checks only warn. They never block a run. Anything changed from the standard is flagged in the report.

**Check results against the standard before use.**

## Run it on your own computer

```
pip install numpy scipy openpyxl matplotlib
python server.py
```

Then open http://localhost:8765/?local=1. The page then uses the same engine through the local server.

## Files

| Path | What it is |
|---|---|
| `index.html`, `web/` | The page. `worker.js` runs the engine in the browser with [Pyodide](https://pyodide.org). |
| `engine/` | All calculations in Python: file reading (`parse.py`), shared fits (`core.py`), each test (`methods.py`), HWTT (`hwtt.py`, exports in `hwtt_report.py`), test definitions (`specs.py`), exports (`report.py`) and routes (`routes.py`). |
| `examples/` | Example files, two sets per test (Mix A, Mix B), one set for TSR (three dry, three conditioned). HWTT: SmarTracker result files and profile logs for two runs, with the test name, date and time removed. I-FIT, IDEAL-CT, DONUT, SLT-SCB, DCT, TSR and HWTT: lab records with names, IDs and dates removed. SCB and IDT strength: synthetic curves back-calculated to match published means (see below). |
| `tools/make_examples.py` | Makes the SCB and IDT strength example files. |
| `tests/test_engine.py` | Engine checks: `python -m pytest tests` |
| `vendor/` | openpyxl wheels for the browser (MIT). |
| `server.py` | Optional local server. |

### SCB and IDT strength examples

No public raw curves were found for these tests. The example curves are made to return the published means for two mixes at −24 °C in Marasteanu et al. (2007), [MnDOT report MN/RC 2007-43](https://rosap.ntl.bts.gov/view/dot/38925):

| Set | Mix in the report | SCB (Table 6.4) | IDT strength, 12.5 mm/min (Table 6.6) |
|---|---|---|---|
| Mix A | 58-34:M1:4:GR (PG 58-34, granite) | G<sub>f</sub> 549.0 J/m² (CoV 11.0%), K<sub>IC</sub> 1.0 MPa·m<sup>0.5</sup> (CoV 4.0%) | 7.40 MPa |
| Mix B | 58-34:M1:4:LM (PG 58-34, limestone) | G<sub>f</sub> 327.8 J/m² (CoV 9.4%), K<sub>IC</sub> 0.7 MPa·m<sup>0.5</sup> (CoV 5.8%) | 5.06 MPa |

- SCB peak load comes from K<sub>IC</sub> through the tool's K<sub>IC</sub> equation. The post-peak width is then solved so the tool's G<sub>f</sub> matches.
- IDT peak load comes from the strength for the tool's default 50 × 150 mm specimen. The report used 40 mm thick specimens and gives no CoV for strength, so 5% is assumed.
- Three replicates per set sit at the mean − SD, the mean and the mean + SD. The tool returns the published mean and CoV.
- Curve shapes, CMOD and LLD at peak, ram travel at peak, noise and sampling are assumed. They are not from the report.

## Cite

Bajaj, A. (2026). *Mix Test Analyzer* (Version 0.3). https://akashto.com/mix-test-analyzer/

## Credits

Developed by Akash Bajaj, University of Illinois Urbana-Champaign.

## References

The [References page](https://akashto.com/mix-test-analyzer/references.html) lists the standard and the key papers for each test.


- AASHTO T 393-21. Determining the Fracture Potential of Asphalt Mixtures Using the Illinois Flexibility Index Test (I-FIT).
- ASTM D8225-19. Determination of Cracking Tolerance Index of Asphalt Mixture Using the Indirect Tensile Cracking Test at Intermediate Temperature.
- AASHTO T 394-21. Determining the Fracture Energy of Asphalt Mixtures Using the Semicircular Bend Geometry (SCB).
- ASTM D7313-20. Determining Fracture Energy of Asphalt Mixtures Using the Disk-Shaped Compact Tension Geometry.
- AASHTO T 322-07. Determining the Creep Compliance and Strength of Hot Mix Asphalt (HMA) Using the Indirect Tensile Test Device.
- Yin, F., Garita, J., Taylor, A., and West, R. (2018). Refining the indirect tensile (IDT) Nflex Factor test to evaluate cracking resistance of asphalt mixtures for mix design and quality assurance. *Construction and Building Materials*, 172, 396-405. https://doi.org/10.1016/j.conbuildmat.2018.03.251

This is an independent tool. It is not endorsed by AASHTO, ASTM or any agency.

Fonts: IBM Plex Sans, IBM Plex Mono and Overpass from Google Fonts.

## Versions

The current version is v0.3. See [CHANGELOG.md](CHANGELOG.md). Major updates get a new version.

## License

MIT. See [LICENSE](LICENSE).
