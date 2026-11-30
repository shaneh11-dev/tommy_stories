#!/usr/bin/env python3
"""Copies the site's shared page parts from index.html into
netlify/lib/site-shell.mjs, so pages drawn by functions (Reader Classifieds)
look like the rest of the site: the Google Analytics tag, fonts and
stylesheet, the header with its menu, the footer, and the scripts at the end.

tools/build_stories.py runs this every time it builds, so the classifieds
pages pick up header, footer and stylesheet changes with each story batch.
To run it on its own:  python3 tools/site_shell.py
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "netlify" / "lib" / "site-shell.mjs"


def between(text: str, start: str, end: str) -> str:
    a = text.index(start)
    b = text.index(end, a) + len(end)
    return text[a:b]


def parts() -> dict:
    home = (ROOT / "index.html").read_text(encoding="utf-8")
    analytics = between(home, "  <!-- Google Analytics", "  </script>")
    icon = re.search(r'  <link rel="icon"[^>]*>', home).group(0)
    theme = re.search(r'  <meta name="theme-color"[^>]*>', home).group(0)
    fonts = "\n".join(re.findall(r'  <link rel="preload" href="/assets/fonts/[^>]*>', home))
    css = re.search(r'  <link rel="stylesheet" href="/assets/styles\.css\?v=[0-9a-z]+">', home).group(0)
    header = between(home, '  <a class="skip-link"', "  </header>").replace(' aria-current="page"', "")
    rule = '  <div class="masthead-rule" aria-hidden="true"></div>'
    footer = between(home, '  <footer class="site-footer">', "  </footer>")
    scripts = "\n".join(
        re.findall(r'  <script src="/assets/(?:menu|cta-track)\.js\?v=[0-9a-z]+" defer></script>', home))
    return {
        "head": "\n".join([analytics, icon, theme, fonts, css]),
        "header": header + "\n" + rule,
        "footer": footer,
        "scripts": scripts,
    }


def render() -> str:
    p = parts()
    lines = [
        "// Written by tools/site_shell.py from index.html. Don't edit by hand:",
        "// change index.html, then run python3 tools/site_shell.py (build_stories.py",
        "// runs it too).",
    ]
    for key in ("head", "header", "footer", "scripts"):
        lines.append(f"export const {key.upper()} = {json.dumps(p[key], ensure_ascii=False)};")
    return "\n".join(lines) + "\n"


def write() -> bool:
    """Writes the file if it changed. Returns True when it did."""
    text = render()
    if OUT.exists() and OUT.read_text(encoding="utf-8") == text:
        return False
    OUT.write_text(text, encoding="utf-8")
    return True


if __name__ == "__main__":
    print("netlify/lib/site-shell.mjs " + ("updated" if write() else "already up to date"))
