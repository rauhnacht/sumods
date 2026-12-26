#!/usr/bin/env python3
"""
Room bookings for SUMods: every reservation on every room, not only the classes in the
course schedule — club events, instructors' extra hours, exams and the like booked through
Student Resources' room system.

Source (public, no sign-in): https://suis.sabanciuniv.edu/prod/SABANCI_ROOMS.main_request
  sabanci_rooms.p_response            rooms of the selected buildings (code, name, category, capacity)
  sabanci_rooms.p_response_2_2_new    one room's bookings over a date range
  sabanci_rooms.r_crn1                one booking's detail: what it is (it also names who asked; that isn't kept)

A booking whose id is a number is a course section (its CRN, already in the schedule);
one that starts with "L" is an event, and its detail page gives the title.

  python scraper/bookings.py                    # this week and next
  python scraper/bookings.py --days 28
  python scraper/bookings.py --room "FASS 1102" # one room, printed

Writes data/bookings.json. Event details are cached by id in that file, so a refresh only
opens the detail pages of bookings it hasn't seen.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scrape import clean, make_session  # noqa: E402

BASE = "https://suis.sabanciuniv.edu/prod/"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "bookings.json"
ISTANBUL = dt.timezone(dt.timedelta(hours=3))
DAY_NAMES = {"monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3, "friday": 4, "saturday": 5, "sunday": 6,
             "pazartesi": 0, "salı": 1, "sali": 1, "çarşamba": 2, "carsamba": 2, "perşembe": 3, "persembe": 3,
             "cuma": 4, "cumartesi": 5, "pazar": 6}


def cells(row_html: str) -> list[str]:
    return [clean(html.unescape(re.sub(r"<[^>]+>", " ", c))) for c in re.findall(r"<td[^>]*>(.*?)</td>", row_html, re.S)]


def su_date(d: dt.date) -> str:
    return d.strftime("%d/%m/%y")


def iso(dmy: str) -> str | None:
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{2,4})$", dmy.strip())
    if not m:
        return None
    y = int(m.group(3))
    return dt.date(y + 2000 if y < 100 else y, int(m.group(2)), int(m.group(1))).isoformat()


def minutes(hm: str) -> int | None:
    m = re.match(r"(\d{1,2})[:.](\d{2})$", hm.strip())
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def parse_rooms(page: str) -> list[dict]:
    """The room list: building, room, description, category, capacity, from each row's links."""
    rooms = {}
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S):
        link = re.search(r"p_response_2_2_new\?[^'\"]*b_code=([^&'\"]+)&(?:amp;)?r_code=([^&'\"]+)", row)
        if not link:
            continue
        c = cells(row)
        b, r = html.unescape(link.group(1)), html.unescape(link.group(2))
        try:
            i = c.index(r)
            desc, cat = c[i + 1], c[i + 2]
        except (ValueError, IndexError):
            i, desc, cat = -1, "", ""
        # the capacity is the number after the room's own cells (a room can be named "1033" too)
        cap = next((int(x) for x in c[i + 1:] if re.fullmatch(r"\d{1,4}", x) and x != r), None)
        rooms[f"{b} {r}"] = {"b": b, "r": r, "desc": desc, "cat": cat, "cap": cap}
    return list(rooms.values())


def parse_room_schedule(page: str) -> list[dict]:
    """One room's bookings. A row holds one or two bookings side by side (the page lays them
    out in two columns), each: start date, end date, start time, end time, day(s), detail link."""
    out = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S):
        tds = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        i = 0
        while i + 4 < len(tds):
            c = [clean(html.unescape(re.sub(r"<[^>]+>", " ", t))) for t in tds[i:i + 5]]
            d0, d1, t0, t1 = iso(c[0]), iso(c[1]), minutes(c[2]), minutes(c[3])
            if not (d0 and d1 and t0 is not None and t1 is not None):
                i += 1
                continue
            days = sorted({DAY_NAMES[w] for w in re.findall(r"[a-zçşığüö]+", c[4].lower()) if w in DAY_NAMES})
            rest = "".join(tds[i + 5:i + 7])
            ref = re.search(r"r_crn=([A-Za-z0-9]+)", rest)
            out.append({"from": d0, "to": d1, "start": t0, "end": t1, "days": days, "id": ref.group(1) if ref else ""})
            i += 7 if "suform" in rest.lower() or ref else 5
    return out


def parse_detail(page: str) -> dict:
    text = clean(html.unescape(re.sub(r"<[^>]+>", " | ", re.sub(r"<(script|style)[^>]*>.*?</\1>", "", page, flags=re.S))))
    parts = [p.strip() for p in text.split("|") if p.strip()]
    found = {}
    for key, label in (("event", "Event No / Name"), ("event", "Event")):
        if key in found:
            continue
        if label in parts:
            k = parts.index(label)
            if k + 1 < len(parts):
                found[key] = parts[k + 1]
    title = found.get("event", "")
    title = re.sub(r"^[A-Za-z]?\d+\s*/\s*", "", title)
    # SUIS stores some Turkish letters as "?" or U+FFFD; that's how the page sends them and they
    # can't be recovered, so they're shown as a neutral dot rather than a question mark.
    return {"title": tidy(title)}      # the page also names who booked it; SUMods doesn't keep that


def tidy(title: str) -> str:
    return re.sub(r"(?<=\w)[?\ufffd]|[?\ufffd](?=\w)", "·", title).replace("\ufffd", "·")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=14, help="days from this Monday (default 14)")
    ap.add_argument("--room", help='only this room, e.g. "FASS 1102", printed instead of written')
    ap.add_argument("--delay", type=float, default=0.25, help="seconds between requests")
    args = ap.parse_args()

    today = dt.datetime.now(ISTANBUL).date()
    start = today - dt.timedelta(days=today.weekday())
    end = start + dt.timedelta(days=args.days - 1)
    s = make_session()

    def get(path: str, **params) -> str:
        time.sleep(args.delay)
        r = s.get(BASE + path, params=params, timeout=40)
        r.raise_for_status()
        return r.text

    r = s.post(BASE + "sabanci_rooms.p_response", timeout=60,
               data={"s_date": su_date(start), "e_date": su_date(end), "buildings": "ALL"})
    r.raise_for_status()
    rooms = parse_rooms(r.text)
    if args.room:
        rooms = [x for x in rooms if f'{x["b"]} {x["r"]}' == args.room]
    if not rooms:
        sys.exit("no rooms came back — has the page changed?")

    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    events = dict(old.get("events", {}))
    bookings = []
    for n, room in enumerate(rooms, 1):
        name = f'{room["b"]} {room["r"]}'
        try:
            rows = parse_room_schedule(get("sabanci_rooms.p_response_2_2_new", s_date=su_date(start), e_date=su_date(end),
                                           b_code=room["b"], r_code=room["r"]))
        except Exception as exc:  # noqa: BLE001 — one room failing shouldn't lose the rest
            print(f"  {name}: {exc}", file=sys.stderr)
            continue
        for b in rows:
            if b["to"] < start.isoformat() or b["from"] > end.isoformat():
                continue
            b["room"] = name
            if b["id"][:1].isalpha() and (b["id"] not in events or not events[b["id"]].get("title")):
                try:
                    events[b["id"]] = parse_detail(get("sabanci_rooms.r_crn1", b_code=room["b"], r_code=room["r"], r_crn=b["id"]))
                except Exception as exc:  # noqa: BLE001
                    print(f"  {name} {b['id']}: {exc}", file=sys.stderr)
            bookings.append(b)
        if n % 25 == 0:
            print(f"{n}/{len(rooms)} rooms, {len(bookings)} bookings")

    if args.room:
        for b in bookings:
            print(b, events.get(b["id"], ""))
        return

    used = {b["id"] for b in bookings}
    data = {
        "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": BASE + "SABANCI_ROOMS.main_request",
        "from": start.isoformat(), "to": end.isoformat(),
        "rooms": {f'{x["b"]} {x["r"]}': {k: x[k] for k in ("desc", "cat", "cap")} for x in rooms},
        "events": {k: {"title": tidy(v.get("title", ""))} for k, v in sorted(events.items()) if k in used},
        "bookings": sorted(bookings, key=lambda b: (b["room"], b["from"], b["start"])),
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    ev = sum(1 for b in bookings if b["id"][:1].isalpha())
    print(f"{len(rooms)} rooms, {len(bookings)} bookings ({ev} events, {len(data['events'])} distinct) "
          f"{start}…{end} → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
