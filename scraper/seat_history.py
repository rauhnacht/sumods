#!/usr/bin/env python3
"""
How fast each section filled during registration and add/drop, kept from term to term.

scraper/seats.py calls update() after every pass, so data/seat-history.json grows by itself
while registration (data/<term>-calendar.json: registrationDays) and add/drop are on, and is
left alone the rest of the term, when seats only change through withdrawals.

  { "schema": 1, "terms": { "202601": { "days": [...], "addDrop": [from, to], "checks": 13,
      "first": "2026-09-24T05:41Z", "last": "...",
      "courses": { "CS 201": { "": { "A": { "c": 120, "t": 118, "f": "...", "p": "...", "o": "..." } } } } } } }

Per section: c capacity and t taken at the last check; f the check that first found it full; p the
last check before that which still found a seat (absent: it was full the first time we looked);
o the first check after f with a seat again. Sections go by course, component ("" is the
lecture, else R, L, D…) and group, since CRNs change every term.

  python scraper/seat_history.py --term 202601 --import saved/*.json   # rebuild from saved seats files
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
KEEP_TERMS = 6
ISTANBUL = dt.timedelta(hours=3)


def minute(stamp: str) -> str:
    """'2026-09-24T05:41:46Z' -> '2026-09-24T05:41Z' (sorts the same, a third shorter)."""
    return stamp[:16] + "Z"


def tracked(calendar: dict, when: str) -> bool:
    """Is this moment inside the registration-to-add/drop stretch, counted in Istanbul days?"""
    days = calendar.get("registrationDays") or []
    end = calendar.get("addDropEnd") or calendar.get("addDropStart") or (days[-1] if days else None)
    if not days or not end:
        return False
    day = (dt.datetime.fromisoformat(when.replace("Z", "+00:00")) + ISTANBUL).date().isoformat()
    return days[0] <= day <= end


def section_keys(schedule: dict):
    """crn -> (course, component type, group), as the site names them."""
    out = {}
    for course in schedule["courses"]:
        for comp in course["components"]:
            for s in comp["sections"]:
                out[s["crn"]] = (course["code"], comp.get("type") or "", s["group"])
    return out


def update(history: dict, term: str, schedule: dict, calendar: dict, seats: dict, when: str, crns=None) -> bool:
    """Fold one pass into the history. seats: crn -> [capacity, taken, remaining, …]; crns: the ones this pass read."""
    if not tracked(calendar, when):
        return False
    now = minute(when)
    terms = history.setdefault("terms", {})
    rec = terms.setdefault(term, {"first": now, "last": "", "checks": 0, "courses": {}})
    if now <= rec["last"]:
        return False
    rec["days"] = calendar.get("registrationDays") or []
    start = calendar.get("addDropStart")
    rec["addDrop"] = [start, calendar.get("addDropEnd") or start] if start else None
    before, rec["last"] = rec["last"], now
    rec["checks"] += 1
    keys = section_keys(schedule)
    for crn in (crns if crns is not None else seats):
        row, key = seats.get(crn), keys.get(crn)
        if not row or not key or not (row[0] or row[1]):      # a section with no seats set up yet isn't "full"
            continue
        code, kind, group = key
        s = rec["courses"].setdefault(code, {}).setdefault(kind, {}).setdefault(group, {})
        seen = "c" in s
        s["c"], s["t"] = row[0], row[1]
        if row[2] <= 0:
            if "f" not in s:
                s["f"] = now
                if seen and before:
                    s["p"] = before
        elif "f" in s and "o" not in s:
            s["o"] = now
    for old in sorted(terms)[:-KEEP_TERMS]:
        del terms[old]
    history["schema"] = 1
    return True


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"schema": 1, "terms": {}}


def save(path: Path, history: dict) -> None:
    path.write_text(json.dumps(history, ensure_ascii=False, separators=(",", ":"), sort_keys=True), encoding="utf-8")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--term", required=True)
    ap.add_argument("--import", dest="files", nargs="+", required=True, help="saved copies of data/<term>-seats.json")
    ap.add_argument("--data", default=str(DATA))
    args = ap.parse_args(argv)
    data = Path(args.data)
    path = data / "seat-history.json"
    history = load(path)
    history["terms"].pop(args.term, None)
    schedule = json.loads((data / f"{args.term}.json").read_text(encoding="utf-8"))
    calendar = json.loads((data / f"{args.term}-calendar.json").read_text(encoding="utf-8"))
    saved = sorted((json.loads(Path(f).read_text(encoding="utf-8")) for f in args.files), key=lambda d: d["updated"])
    used = sum(update(history, args.term, schedule, calendar, d["seats"], d["updated"]) for d in saved if d["term"] == args.term)
    save(path, history)
    rec = history["terms"].get(args.term, {"courses": {}})
    sections = [s for c in rec["courses"].values() for k in c.values() for s in k.values()]
    print(f"{path}: {used} checks, {len(sections)} sections, {sum('f' in s for s in sections)} filled at some point")
    return 0


if __name__ == "__main__":
    sys.exit(main())
