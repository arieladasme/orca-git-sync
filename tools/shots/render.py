# Renders images/cover.png and images/screenshot-panel.png from the real panel with demo data.
# Usage (from the repo root): python tools/shots/render.py   Needs Playwright and Chrome.
from pathlib import Path
from playwright.sync_api import sync_playwright
d = Path(__file__).resolve().parent
out = d.parent.parent / "images"
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--allow-file-access-from-files"])
    pg = b.new_page(viewport={"width": 1280, "height": 800}, device_scale_factor=1)
    pg.goto((d / "panels.html").as_uri())
    for fid in "abc":
        pg.frame_locator(f"#{fid}").locator(".active-zone").wait_for()
    fb = pg.frame_locator("#b")
    fb.locator(".dirty-toggle").click()
    fb.locator(".callout-help summary").click()
    pg.wait_for_timeout(200)
    pg.screenshot(path=str(out / "screenshot-panel.png"))
    pg = b.new_page(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
    pg.goto((d / "cover.html").as_uri())
    pg.frame_locator("iframe").locator(".active-zone").wait_for()
    pg.wait_for_timeout(200)
    pg.screenshot(path=str(out / "cover.png"))
    b.close()
