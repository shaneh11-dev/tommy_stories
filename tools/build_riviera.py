#!/usr/bin/env python3
"""Photo page for Shane's Buick Riviera eBay listing: tommystories.com/BuickRiviera

Adds photos from a folder, then rebuilds the page:
    python3 tools/build_riviera.py /path/to/new/photos
    python3 tools/build_riviera.py            (just rebuild the page)

Each photo is turned upright, resized to 1400 pixels wide (shown at no more
than 700 in eBay, so it stays sharp on phones), saved as a JPEG with all
camera data removed (including any GPS location), and named after its
original file number: IMG_0292.jpg -> photos/riviera-0292.jpg. Names never
change, so an address already pasted into eBay keeps working when more
photos are added. The page lists them in that number order.
"""
from __future__ import annotations

import html
import re
import sys
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
DIR = ROOT / "BuickRiviera"
PHOTOS = DIR / "photos"
SITE = "https://tommystories.com/BuickRiviera/photos"
WIDTH = 1400


def add(folder: Path) -> int:
    PHOTOS.mkdir(parents=True, exist_ok=True)
    count = 0
    for src in sorted(folder.iterdir()):
        if src.suffix.lower() not in {".jpg", ".jpeg", ".png", ".heic", ".webp"}:
            continue
        m = re.search(r"(\d+)", src.stem)
        if not m:
            print(f"skipped {src.name}: no number in the name")
            continue
        out = PHOTOS / f"riviera-{int(m.group(1)):04d}.jpg"
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            if im.width > WIDTH:
                im = im.resize((WIDTH, round(im.height * WIDTH / im.width)), Image.LANCZOS)
            im.save(out, "JPEG", quality=82, optimize=True, progressive=True)  # no exif passed: all metadata dropped
        count += 1
    return count


def snippet(name: str, n: int) -> str:
    return (f'<img src="{SITE}/{name}" alt="Buick Riviera photo {n}" '
            'style="width:100%;max-width:700px;height:auto;display:block;margin:0 auto 12px;">')


def page() -> str:
    photos = sorted(p.name for p in PHOTOS.glob("riviera-*.jpg"))
    cards, all_lines = [], []
    for i, name in enumerate(photos, 1):
        code = snippet(name, i)
        all_lines.append(code)
        cards.append(f'''    <figure class="photo">
      <a href="photos/{name}" target="_blank" rel="noopener"><img src="photos/{name}" alt="Buick Riviera photo {i}" loading="lazy" width="700"></a>
      <figcaption>
        <span>Photo {i} &middot; {name}</span>
        <button type="button" data-copy="{html.escape(code)}">Copy HTML</button>
      </figcaption>
    </figure>''')
    every = "\n".join(all_lines)
    return f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Buick Riviera photos</title>
  <style>
    :root {{ --ink:#16223A; --blue:#004185; --rule:#D3DCE8; --wash:#F2F5FA; }}
    * {{ box-sizing: border-box; }}
    body {{ margin:0; padding:24px 16px 48px; background:#fff; color:var(--ink); font:17px/1.5 Georgia,'Times New Roman',serif; }}
    main {{ max-width:1100px; margin:0 auto; }}
    h1 {{ color:var(--blue); margin:0 0 8px; }}
    p {{ margin:0 0 12px; max-width:44rem; }}
    textarea {{ width:100%; height:9rem; font:13px/1.4 ui-monospace,Menlo,monospace; padding:10px; border:1px solid var(--rule); border-radius:6px; }}
    button {{ font:inherit; font-size:15px; padding:6px 12px; border:1px solid var(--blue); background:var(--blue); color:#fff; border-radius:4px; cursor:pointer; white-space:nowrap; }}
    button.done {{ background:#2e7d32; border-color:#2e7d32; }}
    .all {{ background:var(--wash); border:1px solid var(--rule); border-radius:8px; padding:16px; margin:16px 0 28px; }}
    .grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(260px,1fr)); gap:16px; }}
    .photo {{ margin:0; border:1px solid var(--rule); border-radius:8px; overflow:hidden; }}
    .photo img {{ display:block; width:100%; height:auto; }}
    figcaption {{ display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; font-size:14px; }}
  </style>
</head>
<body>
<main>
  <h1>Buick Riviera photos</h1>
  <p>{len(photos)} photos for the eBay listing. Each one is 1400 pixels wide and shows at up to 700 pixels in the listing, shrinking to fit on phones.</p>
  <div class="all">
    <p><strong>All photos at once:</strong> copy this and paste it into the HTML view of the eBay description.</p>
    <textarea id="all" readonly>{html.escape(every)}</textarea>
    <p style="margin-top:10px"><button type="button" data-copy-from="all">Copy all {len(photos)}</button></p>
  </div>
  <div class="grid">
{chr(10).join(cards)}
  </div>
</main>
<script>
  document.addEventListener("click", function (e) {{
    var b = e.target.closest("button"); if (!b) return;
    var text = b.dataset.copyFrom ? document.getElementById(b.dataset.copyFrom).value : b.dataset.copy;
    var label = b.textContent;
    function ok() {{ b.textContent = "Copied"; b.classList.add("done"); setTimeout(function () {{ b.textContent = label; b.classList.remove("done"); }}, 1500); }}
    if (navigator.clipboard) {{ navigator.clipboard.writeText(text).then(ok, fallback); }} else {{ fallback(); }}
    function fallback() {{ var t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select(); try {{ document.execCommand("copy"); ok(); }} catch (x) {{}} t.remove(); }}
  }});
</script>
</body>
</html>
'''


if __name__ == "__main__":
    if len(sys.argv) > 1:
        print(f"added {add(Path(sys.argv[1]))} photos")
    (DIR / "index.html").write_text(page(), encoding="utf-8")
    print(f"page lists {len(list(PHOTOS.glob('riviera-*.jpg')))} photos")
