"""Make the pictures of the quick guide (web/guide).

Run this after a change to the look of the page. Start the tool first, then:
    python server.py 8765 &
    python tools/make_guide.py http://localhost:8765/?local=1
Needs: pip install playwright pillow, and Chrome.
"""
import io
import os
import sys

from PIL import Image
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765/?local=1"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "guide")
SIZES = {"wide": (960, 560), "tall": (390, 500)}

# scroll the framed part into view, dim the rest and draw the frame
FRAME = """([sel, above, tall]) => {
  document.querySelectorAll('.gring').forEach((e) => e.remove());
  const t = document.querySelector(sel); if (!t) throw new Error('not found: ' + sel);
  scrollTo(0, t.getBoundingClientRect().top + scrollY - above);
  const r = t.getBoundingClientRect(), p = 6, e = document.createElement('div'); e.className = 'gring';
  const l = Math.max(5, r.left - p), rt = Math.min(innerWidth - 5, r.right + p), tp = Math.max(5, r.top - p), bt = Math.min(innerHeight - 5, r.bottom + p);
  e.style.cssText = `position:fixed;z-index:999;border-radius:12px;pointer-events:none;outline:3px solid #FF5F05;box-shadow:0 0 0 200vmax rgba(12,24,48,.42);left:${l}px;top:${tp}px;width:${rt - l}px;height:${bt - tp}px`;
  document.body.append(e); if (document.activeElement) document.activeElement.blur();
}"""


def shoot(pg, size, n, sel, above=70, broad=False):
    if broad and size == "wide":  # for parts that need a wider page
        pg.set_viewport_size({"width": 1200, "height": 700})
        pg.wait_for_timeout(300)
    pg.evaluate(FRAME, [sel, above if size == "wide" else 16, size == "tall"])
    pg.wait_for_timeout(250)
    im = Image.open(io.BytesIO(pg.screenshot())).convert("RGB")
    if im.width > 1536:
        im = im.resize((1536, 896), Image.LANCZOS)
    im.save(os.path.join(OUT, f"{n}-{size}.webp"), quality=82, method=6)
    pg.evaluate("document.querySelectorAll('.gring').forEach((e) => e.remove())")
    pg.set_viewport_size({"width": SIZES[size][0], "height": SIZES[size][1]})


def confirm(pg):
    while pg.locator('#mapcard [data-act="confirm"]').count():
        pg.click('#mapcard [data-act="confirm"]')
        pg.wait_for_timeout(300)


with sync_playwright() as p:
    os.makedirs(OUT, exist_ok=True)
    b = p.chromium.launch(executable_path=os.environ.get("CHROME"), channel=None if os.environ.get("CHROME") else "chrome", args=["--no-sandbox"])
    for size, (w, h) in SIZES.items():
        c = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1.6 if size == "wide" else 2)
        c.add_init_script("localStorage.setItem('mta.guide', '1')")
        pg = c.new_page()
        pg.goto(URL)
        pg.wait_for_selector(".tzone")
        pg.add_style_tag(content=".topbar,.steps{position:static!important}.toast{display:none!important}*{caret-color:transparent!important}")
        shoot(pg, size, 1, '.tcard[data-k="donut"]', 80)
        pg.click('.tcard[data-k="donut"]')
        pg.click('[data-act="examples"]')
        pg.wait_for_selector("#mixcard")
        pg.wait_for_function("!document.querySelector('#app .busy')")
        pg.wait_for_timeout(1500)
        shoot(pg, size, 2, "#mixcard", 190)
        shoot(pg, size, 3, "#mapcard", 40, broad=True)
        confirm(pg)
        pg.click('.foot [data-go="3"]')
        pg.wait_for_timeout(2500)
        rows = [["62.1", "150.0", "27.5", "5.2"], ["61.8", "150.2", "27.5", "4.9"], ["62.3", "149.9", "27.5", "5.1"], ["62.0", "150.1", "27.5", "5.0"]] * 2
        for tr, vals in zip(range(8), rows):
            for k, v in enumerate(vals):
                pg.locator("#dimcard tbody tr:not(.mixsep)").nth(tr).locator("input:not([data-label])").nth(k).fill(v)
                pg.wait_for_timeout(40)
        pg.keyboard.press("Tab")
        pg.wait_for_timeout(2500)
        shoot(pg, size, 4, "#dimcard", 40)
        pg.locator('[data-act="run"]').last.click()
        pg.wait_for_selector(".tiles")
        pg.wait_for_timeout(600)
        shoot(pg, size, 5, ".tiles", 330, broad=True)
        pg.click('#steps [data-go="5"]')
        pg.wait_for_timeout(400)
        shoot(pg, size, 6, ".compare", 40)
    b.close()
print({f: f"{os.path.getsize(os.path.join(OUT, f)) // 1000} kB" for f in sorted(os.listdir(OUT))})
