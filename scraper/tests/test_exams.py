"""Offline check of the final-exam parser against the live page's layout (trimmed copy, Dec 2026).
Run: python3 scraper/tests/test_exams.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import exams  # noqa: E402

rows = exams.parse_exams((HERE / "fixture_exams_live.html").read_text(encoding="utf-8"), 2027)
by = {(r["code"], r["section"]): r for r in rows}
acc = by[("ACC 201", "A")]
assert (acc["date"], acc["start"], acc["end"]) == ("2027-01-10", 14 * 60 + 40, 17 * 60 + 10), acc
assert acc["place"] == "FMAN G071", "ROOM(S) column is read"
assert acc["instructor"] == "Onuralp Armağan", "PRIMARY INSTRUCTOR column is read"
assert ("EE 48009", "0") in by, "five-digit special-topics numbers are kept"
assert any(", " in r["place"] for r in rows), "a multi-room cell keeps every room"
assert all(r["start"] is not None and r["place"] for r in rows), rows

# the older made-up layout still parses
old = exams.parse_exams((HERE / "fixture_exams.html").read_text(encoding="utf-8"), 2027)
assert {r["code"] for r in old} >= {"CS 201", "EE 311", "MATH 201", "HIST 191", "SPS 101"}, old
print(f"ok: {len(rows)} live rows, {len(old)} legacy rows")
