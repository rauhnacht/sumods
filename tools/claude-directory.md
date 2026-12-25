# SUMods in Claude's directory

Submit at https://claude.ai/directory/manage → **Submit new** → **MCP connector** (any paid plan). Texts to paste, step by step.
Deploy first: the portal opens the documentation and privacy links.

**Connection** — `https://sumods.com/mcp`, or pick the SUMods connector you already added.

**Tools** — they load by themselves; all eight should be under read-only.

**Listing**

- Server name: `SUMods`
- One-liner: `Look up Sabancı University courses, seats, finals and free rooms, and build clash-free timetables. Read-only, no sign-in.`
- Description:

> Public, read-only access to Sabancı University (Istanbul) course data from sumods.com, a student-made timetable planner. No sign-in, no API key.
>
> Tools:
> - search_courses: find courses by code, title, topic or instructor, or list the ones that meet a degree requirement
> - get_course: sections with times, rooms and seats, prerequisites, grading and final exam
> - plan_timetable: clash-free timetables for a set of courses, with free days, hours and other commitments respected
> - read_timetable: check a timetable from a SUMods share link or a list of CRNs
> - find_free_rooms: classrooms free at a given time
> - get_exams: dates, times and places of finals
> - get_term_dates: registration, add/drop, finals and holidays
> - get_degree_requirements: what a major, double major or minor asks for
>
> Good for choosing courses, planning a week, spotting exam clashes and finding a place to study. It never registers anyone or changes anything. Data comes from the university's own pages: schedule, seats, exams, room bookings and degree requirements, plus how courses are graded from their syllabus pages. Not affiliated with Sabancı University.

- Categories: Education (and Productivity)
- Documentation: `https://sumods.com/guides/connect-an-assistant/`
- Privacy policy: `https://sumods.com/privacy/`
- Support: `https://github.com/rauhnacht/sumods/issues`
- Icon: `icons/icon-512.png`
- Slug: `sumods` (can't be changed later)

**Use cases** — reads data only; nothing is needed before connecting.

1. Which core electives of Computer Science are open next term, and which still have seats?
2. Build me a timetable with CS 201, MATH 204 and PHYS 113. Keep Friday free.
3. When are the finals of CS 201 and MATH 203, and do they overlap?
4. Is there a free room in FASS tomorrow between 13:00 and 15:00?

**Company** — your own details; these go to Anthropic, so fill them in yourself.

**Authentication** — no sign-in.

**Data handling** — the server and its data files are our own. The data is collected from the university's pages, without a partnership. Everything is public except the syllabus pages, which need a sign-in: SUMods reads them with the account the university issued for it and keeps only the grading breakdown and rules. Say so under Additional notes. No health data, no sponsored content.

**Test & launch** — confirm only after trying each of the eight tools once in Claude.

After approval, choose **Publish**. The listing is https://claude.ai/directory/sumods (`CLAUDE_ADD` in `app.js`).
