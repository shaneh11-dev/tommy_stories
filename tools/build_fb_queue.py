#!/usr/bin/env python3
"""Builds a day's Facebook posts for the Tommy Stories Page.

A day's plan is social/plan/YYYY-MM-DD.txt: ten story slugs, one per line,
in posting order (8 a.m. to 5 p.m. Eastern, one an hour, Sunday to Friday). Blank lines and
lines starting with # are ignored.

Each story needs, in stories/_src/<slug>.txt:
  car: the year, make and model, e.g. "1977 Chevrolet Impala"
  fb_question: the question that ends the post, written for that story
  a ~~~ line where the Facebook half stops

This writes social/queue/YYYY-MM-DD.json, which the facebook-poster function
reads every hour. Each post mirrors the posts made by hand: the title in
capitals, the story up to ~~~, the question, "Read how it ends (free, no
sign-up)" and the link.

Checks before writing (it writes nothing if any fails):
  - exactly ten stories, each with a built page in stories/<slug>/
  - no make and model twice in one day
  - no story posted in the 7 days before (from earlier queue files)
  - no question used twice in one day

Usage:  python3 tools/build_fb_queue.py 2026-12-07 [more dates...]
        python3 tools/build_fb_queue.py --check 2026-12-07   (checks only)
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_stories import MARKER, SRC, StoryError, read_story  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
PLAN = ROOT / "social" / "plan"
QUEUE = ROOT / "social" / "queue"
FIRST_HOUR = 8          # 8 a.m. Eastern
POSTS_PER_DAY = 10      # 8 a.m. through 5 p.m.
REPEAT_DAYS = 7         # a story can come back after this many days
SITE = "https://tommystories.com"


class QueueError(Exception):
    pass


def make_model(car: str) -> str:
    """'1977 Chevrolet Impala' -> 'chevrolet impala' (the year doesn't count)."""
    words = car.lower().split()
    if words and re.fullmatch(r"\d{4}", words[0]):
        words = words[1:]
    return " ".join(words)


def car_year(car: str) -> int | None:
    m = re.match(r"\s*(\d{4})\b", car)
    return int(m.group(1)) if m else None


def facebook_half(path: Path) -> list[str]:
    raw = path.read_text(encoding="utf-8").replace("\r\n", "\n")
    body = raw.split("\n---\n", 1)[1]
    lines = []
    for line in body.split("\n"):
        text = line.strip()
        if text == MARKER:
            return lines
        if text:
            lines.append(text)
    raise QueueError(f"{path.name}: needs a {MARKER} line where the Facebook half stops")


def message_for(story: dict, settings: dict, half: list[str]) -> str:
    parts = [story["title"].upper(), *half, settings["fb_question"],
             "Read how it ends (free, no sign-up)\n" + f"{SITE}/s/{story['slug']}"]
    return "\n\n".join(parts)


def settings_of(path: Path) -> dict:
    head = path.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n---\n", 1)[0]
    out = {}
    for line in head.split("\n"):
        m = re.match(r"^\s*([a-z_]+)\s*:\s*(.*?)\s*$", line)
        if m and not line.lstrip().startswith("#"):
            out[m.group(1)] = m.group(2)
    return out


def recent_slugs(day: dt.date) -> dict[str, str]:
    """Slugs queued in the REPEAT_DAYS days before `day`, with their date."""
    seen = {}
    for back in range(1, REPEAT_DAYS + 1):
        d = day - dt.timedelta(days=back)
        f = QUEUE / f"{d.isoformat()}.json"
        if f.is_file():
            for post in json.loads(f.read_text(encoding="utf-8"))["posts"]:
                seen.setdefault(post["slug"], d.isoformat())
    return seen


def build_day(day: dt.date) -> dict:
    plan = PLAN / f"{day.isoformat()}.txt"
    if not plan.is_file():
        raise QueueError(f"no plan for {day}: add {plan.relative_to(ROOT)}")
    if day.weekday() == 5:
        raise QueueError(f"{day} is a Saturday; posts run Sunday to Friday")
    slugs = [l.strip() for l in plan.read_text(encoding="utf-8").split("\n")
             if l.strip() and not l.strip().startswith("#")]
    if len(slugs) != POSTS_PER_DAY:
        raise QueueError(f"{plan.name}: needs {POSTS_PER_DAY} stories, has {len(slugs)}")

    recent = recent_slugs(day)
    problems, posts, cars, questions = [], [], {}, {}
    for i, slug in enumerate(slugs):
        path = SRC / f"{slug}.txt"
        if not path.is_file():
            problems.append(f"{slug}: no story file stories/_src/{slug}.txt")
            continue
        if not (ROOT / "stories" / slug / "index.html").is_file():
            problems.append(f"{slug}: page not built yet (run tools/build_stories.py)")
        try:
            story = read_story(path)
            half = facebook_half(path)
        except (StoryError, QueueError) as e:
            problems.append(str(e))
            continue
        s = settings_of(path)
        if not s.get("car"):
            problems.append(f"{slug}: add car: (year, make and model)")
            continue
        if not s.get("fb_question"):
            problems.append(f"{slug}: add fb_question: (the question that ends the post)")
            continue
        mm = make_model(s["car"])
        if mm in cars:
            problems.append(f"{slug}: {s['car']} is the same make and model as {cars[mm]}")
        cars[mm] = slug
        q = s["fb_question"].strip().lower()
        if q in questions:
            problems.append(f"{slug}: same closing question as {questions[q]}")
        questions[q] = slug
        if slug in recent:
            problems.append(f"{slug}: already posted on {recent[slug]} (wait {REPEAT_DAYS} days)")
        if slugs.count(slug) > 1 and slugs.index(slug) != i:
            problems.append(f"{slug}: listed twice")
        posts.append({
            "hour": FIRST_HOUR + i,
            "slug": slug,
            "car": s["car"],
            "year": car_year(s["car"]),
            "message": message_for(story, s, half),
        })
    if problems:
        raise QueueError(f"{day}:\n  " + "\n  ".join(problems))
    return {"date": day.isoformat(), "timezone": "America/New_York", "posts": posts}


def main(argv: list[str]) -> int:
    check = "--check" in argv
    dates = [a for a in argv if a != "--check"]
    if not dates:
        print(__doc__)
        return 2
    failed = False
    for d in dates:
        try:
            day = dt.date.fromisoformat(d)
            queue = build_day(day)
        except (ValueError, QueueError) as e:
            print(f"Problem: {e}")
            failed = True
            continue
        newer = sum(1 for p in queue["posts"] if p["year"] and p["year"] > 1999)
        note = f" ({newer} newer than 1999)" if newer else ""
        if check:
            print(f"{d}: OK, {len(queue['posts'])} posts{note}")
            continue
        QUEUE.mkdir(parents=True, exist_ok=True)
        out = QUEUE / f"{d}.json"
        out.write_text(json.dumps(queue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"{d}: wrote {out.relative_to(ROOT)}, {len(queue['posts'])} posts{note}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
