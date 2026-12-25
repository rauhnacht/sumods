"""Offline check of the seat history kept from registration.  Run: python3 scraper/tests/test_seat_history.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import seat_history as sh  # noqa: E402

CAL = {"registrationDays": ["2027-02-10", "2027-02-11", "2027-02-12"], "addDropStart": "2027-02-25", "addDropEnd": "2027-02-26"}
SCHEDULE = {"courses": [{"code": "CS 201", "components": [
    {"type": "", "sections": [{"crn": "1", "group": "A"}, {"crn": "2", "group": "B"}]},
    {"type": "R", "sections": [{"crn": "3", "group": "A1"}, {"crn": "4", "group": "A2"}]}]}]}
history = {"schema": 1, "terms": {}}


def check(when, rows, crns=None):
    seats = {crn: [cap, taken, cap - taken] for crn, (cap, taken) in rows.items()}
    return sh.update(history, "202602", SCHEDULE, CAL, seats, when, crns)


# the day before registration (Istanbul time) isn't recorded; 21:30 UTC is already the first day there
assert not check("2027-02-09T20:30:00Z", {"1": (50, 0)})
assert check("2027-02-09T21:30:00Z", {"1": (50, 0), "2": (40, 40), "3": (20, 5), "4": (0, 0)})
assert check("2027-02-10T07:15:09Z", {"1": (50, 50), "2": (40, 40), "3": (20, 20), "4": (0, 0)})
assert not check("2027-02-10T07:15:30Z", {"1": (50, 0)}), "the same minute isn't counted twice"
assert check("2027-02-10T07:30:00Z", {"1": (50, 50), "2": (40, 39), "3": (20, 19), "4": (0, 0)}, crns=["1", "2"])
assert check("2027-02-26T20:00:00Z", {"1": (60, 55), "2": (40, 40), "3": (20, 20)})
assert not check("2027-02-27T09:00:00Z", {"1": (60, 10)}), "withdrawals after add/drop aren't recorded"

rec = history["terms"]["202602"]
lec, rec_ = rec["courses"]["CS 201"][""], rec["courses"]["CS 201"]["R"]
assert lec["A"] == {"c": 60, "t": 55, "f": "2027-02-10T07:15Z", "p": "2027-02-09T21:30Z", "o": "2027-02-26T20:00Z"}, lec["A"]
assert lec["B"] == {"c": 40, "t": 40, "f": "2027-02-09T21:30Z", "o": "2027-02-10T07:30Z"}, lec["B"]   # full at the first look: no "p"
assert "o" not in rec_["A1"], "a section the pass didn't read keeps what it had"
assert "A2" not in rec_, "a section without seats set up isn't full"
assert (rec["checks"], rec["first"], rec["last"]) == (4, "2027-02-09T21:30Z", "2027-02-26T20:00Z"), rec
assert rec["addDrop"] == ["2027-02-25", "2027-02-26"]
print("seat history: all checks passed")
