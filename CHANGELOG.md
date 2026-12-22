# Changes

Major updates get a new version. Small fixes and tweaks between versions are not listed.

## v0.5 (December 2026)

Work with several mixes at once, and a quick guide.

- Mixes: sort the uploaded files into mixes, by drag and drop. Each mix gets its own run, PDF report and folder in the download, plus one `_all-mixes.xlsx` with every mix.
- Compare: a fifth step that puts the mixes of one test side by side, with a color you can pick for each mix.
- Results file: the download holds a `_results.json`. Drop it, or the whole download, in Upload to get the mixes back.
- Upload: the first 10 rows show as a table, so you pick the columns by looking at them. Units are set automatically and can be changed.
- Upload: warns when a record stops early, reads thousands commas and inch units, and suggests the unit that fits the loading rate.
- Test step: picking a test card opens Upload directly.
- Quick guide in pictures, on the first visit and from the ? button.
- Keyboard: Tab, Enter and the arrow keys move between boxes, like a spreadsheet. The cursor stays in place while results update.
- Reports and charts hold up with many mixes.
- HWTT: reads SmarTracker files saved as UTF-16.

## v0.4 (December 2026)

- Tests: HWTT (AASHTO T 324-23) at high temperature. Reads the InstroTek SmarTracker result file and profile log directly, and any CSV, TXT or XLSX table with passes and rut depth. A profile log is matched to its wheel by its data. Each wheel is one replicate.
- HWTT results: rut depth at 5,000 passes and at the end, passes to the rut limit, SIP with creep and stripping slopes (Francken tangents, NCAT method), the end of the test as the machine recorded it, a water temperature check and a left vs. right check.
- PDF report: the summary page no longer runs the replicate table into the plots. Long tables continue on the next page, and the curves move to their own page when there is no room. With more than six replicates, curves and bars are coloured by mix (from labels like "Mix A · R1").
- HWTT other parameters, kept apart from the T 324-23 results, chosen for field correlation and physical meaning: RRI, CRD at 20,000 passes, SN, LC<sub>ST</sub>, and the deepest point of the rut profile.

## v0.3 (November 2026)

- Tests: TSR, moisture damage, by AASHTO T 283-26 or ASTM D4867-26. Pick the standard and the conditioning for each batch (freeze-thaw then 60 °C, 60 °C only, or other). Tick Conditioned for each conditioned specimen. Peak loads can be typed in for specimens without a file.
- TSR results: S<sub>1</sub>, S<sub>2</sub> and TSR (a ratio to two decimals in T 283, a percent in D4867), optional air voids, saturation, swell, visual damage and cracked aggregate, a deformation-rate check at 50 ± 2 mm/min, and a one-outlier option per subset.
- Fix: on phones, wide tables no longer let the page scroll sideways.

## v0.2 (November 2026)

Renamed from Cracking Test Analyzer to Mix Test Analyzer, since the tool now covers rutting too.

- Tests: HT-IDT (ASTM D8666-26) and IDEAL-RT (ASTM D8360-22) at high temperature. IDEAL-RT can also report RT<sub>Index</sub> at 7% air voids for field cores (D8360 Note 11).
- Test step: the temperature domain is a Low, Intermediate and High slider (thermal cracking, fatigue cracking, rutting). HWTT and APA are shown as coming soon.
- Examples: lab records for SLT-SCB, and synthetic SCB and IDT strength sets back-calculated from published means.
- Upload: a Clear files button in the steps bar. Time is optional for every test.
- New link: akashto.com/mix-test-analyzer. The old link forwards to it.

## v0.1 (November 2026)

First release.

- Tests: I-FIT (AASHTO T 393-21), IDEAL-CT (ASTM D8225-19), DONUT (Draft ASTM), SCB (AASHTO T 394-21), SLT-SCB (Draft ASTM), DCT (ASTM D7313-20) and IDT strength (AASHTO T 322-07).
- Upload: reads CSV, TXT and XLSX files, finds time, load, LLD and CMOD columns and their units, and checks loading and sampling rates.
- Process: raw or fitted data, trims, seating energy, load tare, fit preview and specimen dimensions.
- Results: summary statistics, one-outlier option, manual exclusion, and other indices from the literature (CRI and BCI for I-FIT, N<sub>flex</sub> for IDEAL-CT, FST for DCT).
- Export: one Excel workbook per replicate, a batch summary, a PDF report and a settings file.
- Runs in the browser. Files are not uploaded.
