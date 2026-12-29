/* SUMods — Sabancı University timetable planner.
   Plain ES2020, no build step. Data comes from scraper/scrape.py (BannerWeb). */

/* ------------------------------------------------------------------ helpers */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const COLORS = 8;
/** "3 SU | 6 ECTS" — either half is left out when unknown. */
const creditText = (su, ects) => [su !== null && su !== undefined ? `${su} SU` : '', ects ? `${ects} ECTS` : ''].filter(Boolean).join(' | ');
const MAX_TERM_CREDITS = 20;     // the most SU credits a student may register for in a term
const DAY_START = 8 * 60 + 40;
const DAY_END = 19 * 60 + 40;   // always show the evening slots through 19:30

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Times as the user wants to read them (Settings → Time format). Form inputs keep hhmm(). */
function clock(m) {
  if (!store.prefs.clock12) return hhmm(m);
  const h = Math.floor(m / 60), min = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${min} ${h < 12 ? 'am' : 'pm'}`;
}

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/ı/g, 'i').replace(/İ/g, 'i');

const naturalKey = (s) => String(s).split(/(\d+)/).map((p) => (/^\d+$/.test(p) ? p.padStart(6, '0') : p)).join('');

function durText(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

/** The term code whose classes are running today (Istanbul date), independent of code sort
 * order — a future term can already be listed (and sorts higher) before its classes start. */
function activeTermCode(dateStr) {
  const [y, m, d] = (dateStr || istanbulToday()).split('-').map(Number);
  if (m >= 8) return `${y}01`;
  if (m === 1 && d <= 16) return `${y - 1}01`;          // the fall term's finals
  if (m <= 4) return `${y - 1}02`;
  return `${y - 1}03`;
}

/** Prefer the term actually in session; fall back to the newest listed if we have no data
 * for it (its schedule hasn't loaded/been scraped yet) or it isn't in the list at all. */
function defaultTermCode(terms) {
  const active = activeTermCode();
  return terms.some((t) => t.code === active) ? active : terms[0].code;
}

/** Level by course number (Banner's own level list names every level for most courses):
 * 0xx preparatory/language, 1xx–4xx and 48xxx undergraduate, 5xx and up graduate. */
function levelOf(num) {
  const d = String(num || '').charAt(0);
  if (d === '0') return 'PREP';
  return /[1-4]/.test(d) ? 'UG' : /[5-9]/.test(d) ? 'GR' : 'UG';
}

function istanbulToday() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function istanbulNow() {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Istanbul', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const day = DAYS.indexOf(get('weekday'));
    const min = Number(get('hour')) % 24 * 60 + Number(get('minute'));
    return { day, min };
  } catch {
    const d = new Date();
    return { day: (d.getDay() + 6) % 7, min: d.getHours() * 60 + d.getMinutes() };
  }
}

/* ------------------------------------------------------------------- state */

const App = {
  index: null,        // terms.json
  raw: {},            // term code -> parsed term file
  idx: null,          // indexed current term
  swap: null,         // { code, type } while picking another slot
  preview: null,      // shared timetable being previewed
  undo: [],
  catalogLimit: 80,
  room: null,
};

const store = {
  term: null,
  view: 'timetable',
  prefs: { orientation: 'auto', theme: 'auto' },
  tts: {},
};

const STORAGE_KEY = 'sumods.v1';

function loadStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') Object.assign(store, saved, { prefs: { ...store.prefs, ...saved.prefs } });
    else App.firstVisit = true;
  } catch { /* first visit, or storage blocked */ }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* private mode */ }
  }, 120);
}

function tt(term = store.term) {
  if (App.preview && App.preview.term === term) return App.preview.tt;
  if (!store.tts[term]) store.tts[term] = { order: [], courses: {} };
  return store.tts[term];
}
const entry = (code) => tt().courses[code];
const readonlyMode = () => !!App.preview;

/* -------------------------------------------------------------- data loading */

async function fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

const loadIndex = () => (window.SUMODS_DATA ? Promise.resolve(window.SUMODS_DATA.index) : fetchJSON('data/terms.json'));

/** Descriptions, ECTS and syllabus links written by scraper/details.py. Optional. */
async function loadInfo(code) {
  if (window.SUMODS_DATA) return (window.SUMODS_DATA.info || {})[code] || null;
  try {
    return await fetchJSON(`data/${code}-info.json`);
  } catch {
    return null;
  }
}

/** Programme list: scraped requirements (data/programs/index.json) or a hand-made programs.json. */
async function loadPrograms() {
  const embedded = window.SUMODS_DATA;
  if (embedded && embedded.programIndex) return embedded.programIndex.programs || [];
  if (!embedded) {
    try {
      return (await fetchJSON('data/programs/index.json')).programs || [];
    } catch { /* fall through to the hand-made file */ }
  }
  const legacy = embedded ? { programs: embedded.programs || [] } : await fetchJSON('data/programs.json').catch(() => ({ programs: [] }));
  return (legacy.programs || []).map((p) => ({ code: p.id, name: p.name, entries: ['any'], legacy: p }));
}

/** Requirements for one programme and entry term, following "same as" links. */
/** Manually-maintained corrections on top of the scraped requirements — for things a degree
 * page doesn't spell out as machine-readable, like a transitional either/or between two
 * courses. See data/programs/overrides.json. */
async function loadOverrides() {
  if (App.overrides) return App.overrides;
  let raw = window.SUMODS_DATA ? window.SUMODS_DATA.programOverrides : null;
  if (!raw && !window.SUMODS_DATA) raw = await fetchJSON('data/programs/overrides.json').catch(() => null);
  App.overrides = (raw && raw.overrides) || [];
  App.ruleDefs = { pools: (raw && raw.pools) || {}, schools: (raw && raw.schools) || {}, areas: (raw && raw.areas) || {} };
  return App.overrides;
}

/** A degree page can ask for one number in its table and another in the text below it (BSCS core: 27 and 31).
 * We follow the table and say so. Keep in step with creditMismatch() in mcp.php. */
function creditMismatch(entry) {
  const sum = (entry.groups || []).reduce((n, g) => n + (g.credits || 0), 0);
  return (entry.groups || []).flatMap((g) => {
    const m = /^\s*Minimum (\d+)(?: SU)? credits/i.exec(g.note || '');
    if (!m || !g.credits || Number(m[1]) === g.credits) return [];
    return [`${g.name}: the university's degree page asks for ${g.credits} SU credits in its table but says ${m[1]} in the text below it. SUMods uses the table${sum === entry.totalCredits ? `, which adds up to the page's total of ${sum}` : ''}. Check with your advisor.`];
  });
}

function applyOverrides(entry, code, entryTerm, overrides) {
  const mismatch = creditMismatch(entry);
  if (mismatch.length) entry = { ...entry, notes: [...(entry.notes || []), ...mismatch] };
  const base = baseCode(code);
  const forProgram = (o) => o.program === '*' || o.program === base || (Array.isArray(o.program) && o.program.includes(base));
  const inRange = (o) => !o.entries || ((!o.entries.from || entryTerm >= o.entries.from) && (!o.entries.to || entryTerm <= o.entries.to));
  const relevant = overrides.filter((o) => forProgram(o) && inRange(o)).sort((a, b) => Number(!!b.pick) - Number(!!a.pick));   // pick-one sets first: they win over single-course rules
  if (!relevant.length) return entry;
  const groups = (entry.groups || []).map((g) => ({ ...g, courses: g.courses ? g.courses.slice() : g.courses, rules: (g.rules || []).slice() }));
  const notes = [];
  for (const o of relevant) {
    const group = o.groupLike ? groups.find((g) => g.name.toLowerCase().includes(o.groupLike.toLowerCase()))
      : groups.find((g) => g.name === o.group || g.kind === o.group);
    if (!group) continue;
    if (o.rules) group.rules.push(...o.rules);          // e.g. "one HUM 2xx course"
    if (o.add) {                                        // a course the page's list doesn't carry (BAVACD: PROJ 300)
      const listed = flatCourseCodes(group.courses);
      o.add.forEach((code) => { if (!listed.includes(code)) group.courses = [...(group.courses || []), code]; });
    }
    if (o.exclusive) group.exclusive = [...(group.exclusive || []), ...o.exclusive];     // "at most one of these counts"
    if (o.groupNote && !group.note) group.note = o.groupNote;                            // the degree page's own footnote
    let applies = true;
    if (o.replace) {
      const i = group.courses ? group.courses.findIndex((slot) => slotCodes(slot).includes(o.replace)) : -1;
      if (i !== -1) group.courses[i] = o.with; else applies = false;      // a programme/entry that doesn't list it gets no note either
    }
    // "MATH 212, or MATH 201 + MATH 202" / "MATH 212 is required": rules over the programme's own required list. They only
    // apply when the programme actually lists the course, so a programme without MATH 212 gets neither the rule nor the note.
    if (o.alt || o.must) {
      const listed = flatCourseCodes(group.courses);
      const slot = (o.alt || {}).course || o.must;
      const by = o.alt ? o.alt.orAll.filter((c) => listed.includes(c)) : [];
      applies = listed.includes(slot) && (!o.alt || by.length > 0) && !(group.pick && group.pick.codes.includes(slot));   // already "any one of them"
      if (applies) {
        group.rules.push(o.alt
          ? { label: `${slot}, or ${by.join(' + ')}`, anyOf: [[slot], by] }
          : { label: `${slot} is required`, anyOf: [[slot]] });
      }
    }
    // "MATH 201 / 202 / 203 / 212: only 1 of them is required": the courses stay listed, one of them is enough
    if (o.pick) {
      const listed = flatCourseCodes(group.courses);
      const codes = o.pick.courses.filter((c) => listed.includes(c));
      applies = codes.length >= 2;
      if (applies) {
        const n = o.pick.n || 1;
        group.pick = { codes, n };
        group.rules.push({ label: o.pick.label || `Only ${n} of ${codes.join(' / ')} is required — the others are optional`,
          anyOf: codes.map((c) => [c]) });
      }
    }
    if (o.note && applies) notes.push(o.note);
  }
  return { ...entry, groups, notes: [...(entry.notes || []), ...notes] };
}

async function programFile(code) {
  const store = App.programFiles || (App.programFiles = {});
  if (!store[code]) {
    const file = window.SUMODS_DATA ? (window.SUMODS_DATA.programFiles || {})[code]
      : await fetchJSON(`data/programs/${code}.json`).catch(() => null);
    if (file) store[code] = file;
  }
  return store[code] || null;
}

const resolveEntry = (entries, t) => {
  let e = entries[t];
  for (let hop = 0; e && e.sameAs && hop < 20; hop += 1) e = entries[e.sameAs];
  return e && e.groups ? e : null;
};

/** A double major's core / area / free electives are exactly its major's: the university publishes
 * no separate lists for the -DM programme, so those groups take BSMAT's own for the same entry
 * term (the credit targets still come from the double-major page). */
async function fillFromMajor(code, term, entry) {
  if (!isDM(code)) return entry;
  const file = await programFile(baseCode(code));
  if (!file) return entry;
  const entries = file.entries || {};
  const donor = resolveEntry(entries, term) || resolveEntry(entries, Object.keys(entries).sort().reverse().find((t) => resolveEntry(entries, t)));
  if (!donor) return entry;
  const lists = {};
  donor.groups.forEach((g) => { if ((g.courses || []).length && !lists[g.kind]) lists[g.kind] = g; });
  return { ...entry, groups: entry.groups.map((g) => (['core', 'area', 'free'].includes(g.kind) && !(g.courses || []).length && lists[g.kind]
    ? { ...g, courses: lists[g.kind].courses, borrowed: baseCode(code) } : g)) };
}

async function loadRequirements(code, entryTerm) {
  const listed = (App.programs || []).find((p) => p.code === code);
  if (!listed) return null;
  if (listed.legacy) return { ...listed.legacy, code, entry: 'any' };
  const file = await programFile(code);
  if (!file) return null;
  const entries = file.entries || {};
  const resolve = (t) => resolveEntry(entries, t);
  // the chosen entry term, else the newest one that actually holds requirements (a half-written
  // or emptied record shouldn't blank the whole programme)
  const wanted = entryTerm && entries[entryTerm] ? entryTerm : null;
  const term = [wanted, ...Object.keys(entries).sort().reverse()].find((t) => t && resolve(t));
  if (!term) return null;
  const entry = await fillFromMajor(code, term, resolve(term));
  const overrides = await loadOverrides();
  const patched = applyOverrides(entry, code, term, overrides);
  return { code, name: file.name, entry: term, ...patched };
}

/** Details for a course: this term's scrape first, then any term's (data/info-all.json) —
 * prerequisites and ECTS rarely change, so a term that was never scraped still shows them. */
function courseInfo(code) {
  const own = App.info && App.info.courses ? App.info.courses[code] : null;
  const any = App.infoAll && App.infoAll.courses ? App.infoAll.courses[code] : null;
  if (own && any) return { ...any, ...own };
  return own || any || null;
}

async function loadInfoAll() {
  if (App.infoAll !== undefined) return App.infoAll;
  if (window.SUMODS_DATA) { App.infoAll = window.SUMODS_DATA.infoAll || null; return App.infoAll; }
  App.infoAll = await fetchJSON('data/info-all.json').catch(() => null);
  return App.infoAll;
}

/** Term dates and days off from scraper/calendar.py. Optional. */
async function loadSide(code, kind) {
  if (window.SUMODS_DATA) return (window.SUMODS_DATA[kind] || {})[code] || null;
  try {
    return await fetchJSON(`data/${code}-${kind}.json`);
  } catch {
    return null;
  }
}

const LIVE_SEATS = ((window.SUMODS_CONFIG || {}).seatsEndpoint || '').replace(/\/$/, '');

/** [capacity, taken, remaining, …waitlist] for a CRN — live if we asked, else the scraped file. */
function seatInfo(crn) {
  const live = App.liveSeats && App.liveSeats[crn];
  const row = live ? live.row : App.seats && App.seats.seats ? App.seats.seats[crn] : null;
  if (!row) return null;
  return { capacity: row[0], taken: row[1], remaining: row[2], waitRemaining: row[5] ?? null, live: !!live };
}

function seatBadge(crn) {
  const s = seatInfo(crn);
  if (!s) return '';
  const cls = s.remaining <= 0 ? 'full' : s.remaining <= 5 ? 'low' : 'ok';
  const text = s.remaining <= 0 ? `full (${s.capacity})` : `${s.remaining}/${s.capacity} left`;
  return `<span class="seat ${cls}" title="${s.taken} of ${s.capacity} taken${s.waitRemaining ? `, ${s.waitRemaining} waitlist places` : ''}">${esc(text)}</span>`;
}

/* ------------------------------------------------------ seat alerts (notify me) */

const alertState = () => (store.alerts || (store.alerts = { topic: '', items: {} }));
const isWatched = (crn) => !!alertState().items[crn];

async function alertPost(path, payload) {
  const res = await fetch(`${LIVE_SEATS}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
}

async function toggleAlert(crn, label) {
  const a = alertState();
  if (!a.topic) a.topic = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    if (a.items[crn]) {
      await alertPost('/unwatch', { term: a.items[crn].term, crn, topic: a.topic });
      delete a.items[crn];
      toast('Alert removed');
    } else {
      if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
      await alertPost('/watch', { term: App.idx.term, crn, topic: a.topic, label });
      const row = seatInfo(crn);
      a.items[crn] = { term: App.idx.term, label, notified: !!(row && row.remaining > 0) };
      toast('Notification' in window && Notification.permission === 'granted'
        ? `You'll get a notification when ${label} has a free seat`
        : `Alert set — allow notifications in your browser, or use the ntfy link under the seats table`);
    }
    save();
  } catch (err) {
    toast(`Could not change the alert: ${err.message}`);
  }
}

let alertTimer = null;
function startAlertLoop() {
  if (alertTimer || !LIVE_SEATS) return;
  alertTimer = setInterval(async () => {
    const a = alertState();
    const crns = Object.keys(a.items).filter((c) => a.items[c].term === (App.idx && App.idx.term));
    if (!crns.length) return;
    for (let i = 0; i < crns.length; i += 12) await refreshSeats(crns.slice(i, i + 12));
    let changed = false;
    crns.forEach((crn) => {
      const s = seatInfo(crn);
      const it = a.items[crn];
      if (!s || !it) return;
      if (s.remaining > 0 && !it.notified) {
        it.notified = true; changed = true;
        const text = `${it.label}: ${s.remaining} seat${s.remaining === 1 ? '' : 's'} just opened`;
        toast(text, { timeout: 15000 });
        if ('Notification' in window && Notification.permission === 'granted') {
          try { const n = new Notification('SUMods: a seat opened', { body: text, tag: `seat-${crn}` }); n.onclick = () => window.focus(); } catch { /* some browsers need a service worker */ }
        }
      } else if (s.remaining <= 0 && it.notified) { it.notified = false; changed = true; }
    });
    if (changed) save();
  }, 10000);
}

function seatsStamp() {
  const lives = Object.values(App.liveSeats || {});
  const time = lives.length ? lives.map((l) => l.at).sort().pop() : App.seats && App.seats.updated;
  if (!time) return '';
  const t = new Date(time);
  return `${lives.length ? 'live' : 'seats'} as of ${t.toLocaleString('en-GB', { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

async function refreshSeats(crns) {
  if (!LIVE_SEATS || !crns.length) return false;
  try {
    const res = await fetch(`${LIVE_SEATS}/?term=${App.idx.term}&crns=${crns.slice(0, 12).join(',')}`);
    const body = await res.json();
    if (body.pollSeconds) App.seatsPollSeconds = body.pollSeconds;
    Object.entries(body.seats || {}).forEach(([crn, row]) => {
      if (row) App.liveSeats[crn] = { row, at: body.updated };
    });
    return true;
  } catch {
    return false;
  }
}

/** Keeps a course panel's seats live-ticking while it's open, at the cadence the seats
 * worker advertises (App.seatsPollSeconds, default 10s) — stops itself once the dialog
 * closes or moves to a different course. This, not a faster background cron (GitHub Actions
 * can't schedule below 5 minutes), is what makes seats feel close to real time. */
function stopSeatsPolling() {
  if (App.seatsPollTimer) { clearInterval(App.seatsPollTimer); App.seatsPollTimer = null; }
}

async function startSeatsPolling(code, course) {
  stopSeatsPolling();
  if (!LIVE_SEATS) return;
  const crns = course.components.flatMap((comp) => comp.sections.map((s) => s.crn));
  const stillOpen = () => $('#dlg-course').open && $('#course-add').dataset.code === code;
  const tick = async () => {
    if (!stillOpen()) { stopSeatsPolling(); return; }
    const ok = await refreshSeats(crns);
    if (ok && stillOpen()) openCourseDialog(code, { keepPolling: true });
  };
  await tick();   // wait for the first read so we know the server's real cadence before scheduling
  if (!stillOpen()) return;   // the dialog may already be closed by the time this resolves
  App.seatsPollTimer = setInterval(tick, (App.seatsPollSeconds || 10) * 1000);
}

/** The final of one section (CRN), from scraper/exams.py. The published list names sections, not CRNs. Another section's final is
 * never passed off as this one's: sections can sit on different days, and one that isn't on the list has no final there. */
function examFor(sec) {
  if (!App.exams) return null;
  const list = App.exams.byCrn.get(sec.crn);
  if (list) return list;
  const byCode = App.exams.byCode.get(sec.course.code) || [];
  return byCode.find((x) => x.section && x.section.toUpperCase() === sec.group.toUpperCase())
    || byCode.find((x) => !x.section || x.section === '0') || null;      // no section given: the whole course sits it
}

function indexExams(raw) {
  const idx = { byCrn: new Map(), byCode: new Map(), list: raw && raw.exams ? raw.exams : [], updated: raw && raw.updated };
  for (const exam of idx.list) {
    if (exam.crn) idx.byCrn.set(String(exam.crn), exam);
    if (!idx.byCode.has(exam.code)) idx.byCode.set(exam.code, []);
    idx.byCode.get(exam.code).push(exam);
  }
  return idx;
}

/** Exams of the courses in the timetable, in date order, with overlaps flagged. */
function examPlan() {
  const rows = [];
  for (const sec of selectedSections()) {
    if (sec.component.type !== '') continue;
    const exam = examFor(sec);
    if (exam && exam.date) rows.push({ exam, sec });
  }
  rows.sort((a, b) => (a.exam.date + a.exam.start).localeCompare?.(b.exam.date + b.exam.start)
    || a.exam.date.localeCompare(b.exam.date) || (a.exam.start || 0) - (b.exam.start || 0));
  const clashes = new Set();
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const a = rows[i].exam, b = rows[j].exam;
      if (a.date !== b.date) continue;
      const overlap = a.start === null || b.start === null
        || (a.start < (b.end ?? b.start + 120) && b.start < (a.end ?? a.start + 120));
      if (overlap) { clashes.add(i); clashes.add(j); }
    }
  }
  return { rows, clashes };
}

const fmtDate = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso
    : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

/** [[ 'MATH 201', 'MATH 204' ], [ 'CS 201' ]] — groups are required, codes inside are alternatives. */
function requirementGroups(code, key = 'prereqCodes') {
  const info = courseInfo(code);
  const own = String(code).replace(/\s+/g, '');
  const isOwn = (c) => {
    const x = String(c).replace(/\s+/g, '');
    return x === own || (x.startsWith(own) && /^[A-Z]$/.test(x.slice(own.length)));
  };
  return ((info && info[key]) || []).map((group) => group.filter((c) => !isOwn(c))).filter((group) => group.length);
}

/** Courses in this term whose prerequisites name `code`. */
function unlockedBy(code) {
  // Every course on record, not only the ones offered this term: a Spring-only course such as EE 202
  // is still opened by ENS 203 while the Fall timetable is on screen.
  const pool = new Set([...Object.keys((App.info && App.info.courses) || {}), ...Object.keys((App.infoAll && App.infoAll.courses) || {})]);
  const out = [];
  for (const other of pool) {
    if (other === code) continue;
    if ((requirementGroups(other) || []).some((group) => group.includes(code))) out.push(other);
  }
  return out.sort((a, b) => naturalKey(a).localeCompare(naturalKey(b)));
}

/** The chain behind a course, depth-limited and cycle-safe. */
function prereqTree(code, depth = 2, seen = new Set()) {
  if (depth <= 0 || seen.has(code)) return [];
  seen.add(code);
  return requirementGroups(code).map((group) => ({
    alternatives: group.map((req) => ({ code: req, known: App.idx.byCode.has(req), needs: prereqTree(req, depth - 1, seen) })),
  }));
}

function prereqHTML(code) {
  const groups = prereqTree(code);
  const unlocks = unlockedBy(code);
  const coreq = requirementGroups(code, 'coreqCodes');
  if (!groups.length && !unlocks.length && !coreq.length) return '';

  const branch = (node) => `<li><button type="button" class="req${node.known ? '' : ' req-off'}" data-course="${esc(node.code)}">${esc(node.code)}</button>
    ${node.needs.length ? `<ul class="req-list">${node.needs.map(groupHTML).join('')}</ul>` : ''}</li>`;
  const groupHTML = (group) => group.alternatives.length > 1
    ? `<li><span class="req-or">one of</span><ul class="req-list">${group.alternatives.map(branch).join('')}</ul></li>`
    : branch(group.alternatives[0]);

  return `<div class="reqs">
    ${groups.length ? `<h3>Needs first</h3><ul class="req-list">${groups.map(groupHTML).join('')}</ul>` : ''}
    ${coreq.length ? `<h3>Alongside</h3><ul class="req-list">${coreq.map((g) => g.map((c) =>
      `<li><button type="button" class="req" data-course="${esc(c)}">${esc(c)}</button></li>`).join('')).join('')}</ul>` : ''}
    ${unlocks.length ? `<h3>Opens up</h3><p class="req-opens">${unlocks.map((c) =>
      `<button type="button" class="req${App.idx.byCode.has(c) ? '' : ' req-off'}" data-course="${esc(c)}"${App.idx.byCode.has(c) ? '' : ` title="Not offered in ${esc(App.idx.name)}"`}>${esc(c)}</button>`).join(' ')}</p>` : ''}
  </div>`;
}

function syllabusURL(course, comp, group) {
  let num = course.num + (comp && comp.type ? comp.type : '');
  let section = group;
  // syllabi are published per lecture section, so a recitation points at its lecture
  if (comp && comp.type && course.lecture && course.lecture.sections.length) {
    const letter = linkLetter(group);
    num = course.num;
    section = letter && course.lectureGroups.has(letter) ? letter : course.lecture.sections[0].group;
  }
  const stored = courseInfo(course.code);
  if (stored && stored.syllabus && stored.syllabus[section]) return stored.syllabus[section];
  return `https://apps.sabanciuniv.edu/courses/syllabus/view.php?term=${encodeURIComponent(App.idx.term)}`
    + `&sc=${encodeURIComponent(course.subj)}&cn=${encodeURIComponent(num)}`
    + `&section=${encodeURIComponent(section)}&view=su`;
}

function catalogURL(course) {
  const stored = courseInfo(course.code);
  if (stored && stored.url) return stored.url;
  const level = course.num[0] >= '5' ? 'lisansustu' : 'lisans';
  return `https://www.sabanciuniv.edu/en/aday-ogrenciler/${level}/ders-katalogu/course/${course.subj}-${course.num}`;
}

const bannerURL = (crn) => `https://suis.sabanciuniv.edu/prod/bwckschd.p_disp_detail_sched?term_in=${App.idx.term}&crn_in=${crn}`;

async function loadTerm(code) {
  if (App.raw[code]) return App.raw[code];
  const data = window.SUMODS_DATA ? window.SUMODS_DATA.terms[code] : await fetchJSON(`data/${code}.json`);
  if (!data) throw new Error(`No data for ${code}`);
  App.raw[code] = data;
  return data;
}

function indexTerm(raw) {
  const idx = {
    term: raw.term, name: raw.name, updated: raw.updated, source: raw.source,
    places: raw.places || [], people: raw.people || [],
    courses: [], byCode: new Map(), byCrn: new Map(), subjects: new Map(), rooms: new Map(),
  };

  for (const c of raw.courses) {
    const [subj, num] = c.code.split(' ');
    const course = {
      code: c.code, title: c.title, credits: c.credits ?? null, subj, num,
      level: levelOf(num),
      components: [], lectureGroups: new Set(), lecture: null,
    };
    for (const comp of c.components) {
      const component = { type: comp.type, label: comp.label || '', code: c.code + comp.type, sections: [], course };
      for (const s of comp.sections) {
        const meetings = (s.meetings || []).map((m) => ({
          day: m[0], start: m[1], end: m[2], place: m[3] >= 0 ? (idx.places[m[3]] || '') : '',
        }));
        const sec = {
          crn: String(s.crn), group: s.group, course, component, meetings,
          people: (s.people || []).map((i) => idx.people[i]).filter(Boolean),
          tba: !!s.tba || meetings.length === 0,
          sig: meetings.map((m) => `${m.day}:${m.start}-${m.end}`).sort().join(','),
        };
        component.sections.push(sec);
        idx.byCrn.set(sec.crn, sec);
        for (const m of meetings) {
          if (!m.place) continue;
          for (const place of m.place.split(' / ')) {
            if (!idx.rooms.has(place)) idx.rooms.set(place, []);
            idx.rooms.get(place).push({ sec, m });
          }
        }
      }
      if (comp.type === '') {
        course.lecture = component;
        component.sections.forEach((s) => course.lectureGroups.add(s.group.toUpperCase()));
      }
      course.components.push(component);
    }
    course.foldCode = fold(course.code.replace(/\s+/g, ''));
    course.foldTitle = fold(course.title);
    course.foldPeople = fold([...new Set(course.components.flatMap((cp) => cp.sections.flatMap((s) => s.people)))].join(' '));
    course.instructors = [...new Set((course.lecture || course.components[0]).sections.flatMap((s) => s.people))];
    idx.courses.push(course);
    idx.byCode.set(course.code, course);
    idx.subjects.set(subj, (idx.subjects.get(subj) || 0) + 1);
  }
  return idx;
}

/* ------------------------------------------------------- timetable model */

function linkLetter(group) {
  const m = /^([A-Za-z]+)\d+$/.exec(group || '');
  return m ? m[1].toUpperCase() : null;
}

/** Sabancı links a lecture group to its lettered recitation/lab groups: lecture B takes B1, B2… */
function compatible(course, lectureSec, sec) {
  if (!lectureSec || sec.component.type === '') return true;
  const letter = linkLetter(sec.group);
  if (!letter || !course.lectureGroups.has(letter)) return true;
  return lectureSec.group.toUpperCase() === letter;
}

function compatibleSections(course, comp, lectureSec) {
  if (comp.type === '') return comp.sections;
  const list = comp.sections.filter((s) => compatible(course, lectureSec, s));
  return list.length ? list : comp.sections;
}

/** Components whose groups are lettered after the lecture groups (B -> B1, B2…). */
function componentLinks(course, comp) {
  return comp.type !== '' && comp.sections.some((s) => {
    const letter = linkLetter(s.group);
    return letter && course.lectureGroups.has(letter);
  });
}

function comboPenalty(course, sections) {
  const lecture = sections.find((s) => s.component.type === '');
  if (!lecture) return 0;
  let bad = 0;
  for (const s of sections) {
    if (s.component.type === '') continue;
    if (!componentLinks(course, s.component)) continue;
    if (linkLetter(s.group) !== lecture.group.toUpperCase()) bad += 1;
  }
  return bad;
}

function dedupeBySig(sections, preferredCrn) {
  const groups = new Map();
  for (const s of sections) {
    if (!groups.has(s.sig)) groups.set(s.sig, []);
    groups.get(s.sig).push(s);
  }
  return [...groups.values()].map((g) => g.find((s) => s.crn === preferredCrn) || g.find((s) => !isFull(s)) || g[0]);
}

/** Every valid section combination for one course (deduplicated by meeting pattern). */
function courseCombos(course, opts = {}) {
  const current = opts.current || {};
  const limit = opts.limit || 3000;
  const lectureComp = course.lecture;
  const usable = (list) => (opts.avoid ? list.filter((s) => !opts.avoid.has(s.crn)) : list);
  let lectures = [null];
  if (lectureComp) {
    lectures = dedupeBySig(usable(lectureComp.sections), current['']);
    if (opts.keepLecture && current[''] && lectureComp.sections.some((s) => s.crn === current[''])) {
      lectures = [lectureComp.sections.find((s) => s.crn === current[''])];
    }
  }
  const others = course.components.filter((c) => c.type !== '');
  const combos = [];
  for (const lec of lectures) {
    const lists = others.map((comp) => dedupeBySig(usable(compatibleSections(course, comp, lec)), current[comp.type]));
    const walk = (i, picked) => {
      if (combos.length >= limit) return;
      if (i === lists.length) {
        const sections = (lec ? [lec] : []).concat(picked);
        const sel = {};
        sections.forEach((s) => { sel[s.component.type] = s.crn; });
        combos.push({
          sel, sections, meetings: sections.flatMap((s) => s.meetings),
          penalty: comboPenalty(course, sections),
          full: isWaivedFull(course.code) ? 0 : sections.filter((s) => { const seat = seatInfo(s.crn); return seat && seat.remaining <= 0; }).length,
        });
        return;
      }
      for (const s of lists[i]) walk(i + 1, picked.concat(s));
    };
    walk(0, []);
  }
  return combos;
}

function overlapMinutes(a, b) {
  if (a.day !== b.day) return 0;
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function clashMinutes(meetings, occupied) {
  let total = 0;
  for (const m of meetings) for (const o of occupied) total += overlapMinutes(m, o);
  return total;
}

function occupiedMeetings(excludeCode) {
  const out = customMeetings();
  for (const code of tt().order) {
    const e = tt().courses[code];
    if (!e || e.hidden || code === excludeCode) continue;
    const course = App.idx.byCode.get(code);
    if (!course) continue;
    for (const comp of course.components) {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      if (sec) out.push(...sec.meetings);
    }
  }
  return out;
}

/** Pick the combination of sections for one course that clashes least with everything else. */
function bestCombo(course, opts = {}) {
  const combos = courseCombos(course, opts);
  const occupied = opts.occupied || occupiedMeetings(course.code);
  let best = null, bestScore = Infinity;
  combos.forEach((cb, i) => {
    const score = clashMinutes(cb.meetings, occupied) * 100 + cb.penalty * 100000 + cb.full * 1000000 + i;
    if (score < bestScore) { best = cb; bestScore = score; }
  });
  return best || { sel: {} };
}

function nextColor() {
  const used = new Set(Object.values(tt().courses).map((c) => c.color));
  for (let i = 0; i < COLORS; i += 1) if (!used.has(i)) return i;
  return tt().order.length % COLORS;
}

function pushUndo(label) {
  if (readonlyMode()) return;
  App.undo.push({ label, snapshot: JSON.stringify(tt()) });
  if (App.undo.length > 12) App.undo.shift();
}

function undo() {
  const last = App.undo.pop();
  if (!last) return;
  const syncedBefore = { ...(tt().synced || {}) };
  store.tts[store.term] = JSON.parse(last.snapshot);
  tt().synced = syncedBefore;       // so the plan sees exactly what the undo added or removed
  App.swap = null;
  save();
  render();
}

function addCourse(code) {
  const course = App.idx.byCode.get(code);
  if (!course || entry(code)) return;
  pushUndo(`add ${code}`);
  const t = tt();
  t.courses[code] = { color: nextColor(), hidden: false, sel: {} };
  t.order.push(code);
  t.courses[code].sel = bestCombo(course).sel;
  save();
  render();
  toast(`${code} added`, { action: 'Undo', onAction: undo });
}

function removeCourse(code) {
  if (!entry(code)) return;
  pushUndo(`remove ${code}`);
  const t = tt();
  delete t.courses[code];
  t.order = t.order.filter((c) => c !== code);
  if (App.swap && App.swap.code === code) App.swap = null;
  save();
  render();
  toast(`${code} removed`, { action: 'Undo', onAction: undo });
}

function selectSection(code, type, crn, { quiet = false } = {}) {
  const course = App.idx.byCode.get(code);
  const e = entry(code);
  if (!course || !e) return;
  pushUndo(`change ${code}`);
  e.sel[type] = crn;
  const moved = [];
  if (type === '') {
    const lecture = App.idx.byCrn.get(crn);
    for (const comp of course.components) {
      if (comp.type === '') continue;
      const cur = App.idx.byCrn.get(e.sel[comp.type]);
      if (cur && compatible(course, lecture, cur)) continue;
      const options = compatibleSections(course, comp, lecture);
      const occupied = occupiedMeetings(code).concat(lecture ? lecture.meetings : []);
      let pick = options[0], pickScore = Infinity;
      options.forEach((s, i) => {
        const score = clashMinutes(s.meetings, occupied) * 100 + i;
        if (score < pickScore) { pick = s; pickScore = score; }
      });
      if (pick) { e.sel[comp.type] = pick.crn; moved.push(`${comp.code} ${pick.group}`); }
    }
  }
  save();
  render();
  if (!quiet) {
    const sec = App.idx.byCrn.get(crn);
    const extra = moved.length ? ` — ${moved.join(', ')} moved to match` : '';
    toast(`${sec.component.code} ${sec.group}${extra}`, { action: 'Undo', onAction: undo });
  }
}

const isWaivedClash = (code) => !!(tt().courses[code] && tt().courses[code].waiveClash);
const isWaivedFull = (code) => !!(tt().courses[code] && tt().courses[code].waiveFull);

function setWaive(code, key, value) {
  const e = tt().courses[code];
  if (!e) return;
  if (value) e[key] = true; else delete e[key];
  save();
  render();
}

function customEvents() {
  const t = tt();
  if (!t.custom) t.custom = [];
  return t.custom;
}

function customMeetings() {
  return customEvents().filter((ev) => !ev.hidden).map((ev) => ({ day: ev.day, start: ev.start, end: ev.end, place: ev.place || '' }));
}

function planBlocks({ includeHidden = false } = {}) {
  const blocks = [];
  customEvents().forEach((ev) => {
    if (ev.hidden && !includeHidden) return;
    blocks.push({
      id: `c:${ev.id}`, kind: 'custom', day: ev.day, start: ev.start, end: ev.end,
      color: ev.color ?? 7, code: ev.title || 'Event', group: '', where: ev.place || '',
      crn: `custom-${ev.id}`, courseCode: null, type: null, custom: ev, cls: 'custom',
    });
  });
  for (const code of tt().order) {
    const e = tt().courses[code];
    const course = App.idx.byCode.get(code);
    if (!e || !course || (e.hidden && !includeHidden)) continue;
    for (const comp of course.components) {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      if (!sec) continue;
      sec.meetings.forEach((m, i) => {
        blocks.push({
          id: `s:${sec.crn}:${i}`, kind: 'sel', day: m.day, start: m.start, end: m.end,
          color: e.color, code: comp.code, group: sec.group, where: m.place,
          crn: sec.crn, courseCode: code, type: comp.type, sec, kind2: comp.label,
        });
      });
    }
  }
  return blocks;
}

function computeClashes(blocks) {
  const byDay = new Map();
  blocks.forEach((b) => {
    if (!byDay.has(b.day)) byDay.set(b.day, []);
    byDay.get(b.day).push(b);
  });
  const ids = new Set();
  const pairs = [];
  for (const list of byDay.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        if (list[j].start >= list[i].end) break;
        if (list[i].crn === list[j].crn) continue;
        ids.add(list[i].id); ids.add(list[j].id);
        pairs.push([list[i], list[j]]);
      }
    }
  }
  return { ids, pairs };
}

function selectedSections({ includeHidden = false } = {}) {
  const out = [];
  for (const code of tt().order) {
    const e = tt().courses[code];
    const course = App.idx.byCode.get(code);
    if (!e || !course || (e.hidden && !includeHidden)) continue;
    for (const comp of course.components) {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      if (sec) out.push(sec);
    }
  }
  return out;
}

/* --------------------------------------------------------------- grid render */

function axisRange(blocks) {
  let start = DAY_START, end = DAY_END;
  blocks.forEach((b) => { start = Math.min(start, b.start); end = Math.max(end, b.end); });
  start = 40 + 60 * Math.floor((start - 40) / 60);
  end = 40 + 60 * Math.ceil((end - 40) / 60);
  if (store.prefs.fullDay === false && blocks.length) {          // Table settings: stop at the last class
    end = 40 + 60 * Math.ceil((Math.max(...blocks.map((b) => b.end)) - 40) / 60);
    return [start, Math.max(end, start + 6 * 60)];
  }
  return [Math.min(start, DAY_START), Math.max(end, DAY_END)];
}

function laneLayout(blocks, clustered) {
  const sorted = blocks.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const lanes = [];
  const result = [];
  let cluster = [];
  let clusterEnd = -1;

  const flush = () => {
    const total = Math.max(1, cluster.reduce((n, x) => Math.max(n, x.lane + 1), 0));
    cluster.forEach((x) => { x.lanes = total; });
    cluster = [];
    lanes.length = 0;
    clusterEnd = -1;
  };

  for (const b of sorted) {
    if (clustered && cluster.length && b.start >= clusterEnd) flush();
    let lane = lanes.findIndex((end) => end <= b.start);
    if (lane === -1) { lane = lanes.length; lanes.push(0); }
    lanes[lane] = b.end;
    const item = { block: b, lane, lanes: 1 };
    cluster.push(item);
    result.push(item);
    clusterEnd = Math.max(clusterEnd, b.end);
  }
  if (clustered) flush();
  else {
    const total = Math.max(1, result.reduce((n, x) => Math.max(n, x.lane + 1), 0));
    result.forEach((x) => { x.lanes = total; });
  }
  return result;
}

/** Short tags for a section's kind, as on the blocks and in the legend. */
const TYPE_TAG = { Lecture: 'LEC', Recitation: 'REC', Lab: 'LAB', Discussion: 'DIS', Seminar: 'SEM', Studio: 'STU', Project: 'PRJ', Workshop: 'WSH' };
const typeTag = (label) => (label ? TYPE_TAG[label] || label.slice(0, 3).toUpperCase() : '');

/** What a class block can show: [pref, name in Table settings, on by default, its text for a block]. The course code always shows. */
const BLOCK_PARTS = [
  ['showType', 'Type', true, (b) => typeTag(b.kind2)],
  ['showGroup', 'Section', true, (b) => (b.group && b.group !== '0' ? b.group : '')],
  ['showRoom', 'Room', true, (b) => b.where || ''],
  ['showTime', 'Time', false, (b) => `${clock(b.start)}–${clock(b.end)}`],
  ['showInstructor', 'Instructor', false, (b) => (b.sec && b.sec.people ? b.sec.people[0] : '') || ''],
  ['showTitle', 'Course title', false, (b) => (b.sec && b.sec.course ? b.sec.course.title : '') || ''],
  ['showCrn', 'CRN', false, (b) => (b.sec ? b.sec.crn : '')],
];
const showsPart = (key) => store.prefs[key] ?? (BLOCK_PARTS.find((x) => x[0] === key) || [])[2];
/** Lines asked for beyond the usual code and room: rows and columns grow by these so they have somewhere to go. */
const extraLines = () => ['showTime', 'showInstructor', 'showTitle', 'showCrn'].filter(showsPart).length;

/** Appearance → "Colour by class type": a fixed colour per kind, instead of one per course. */
const TYPE_COLOR = { LEC: 0, REC: 1, LAB: 2, DIS: 4, SEM: 5, STU: 6, PRJ: 7, WSH: 3 };
const byType = () => store.prefs.colorBy === 'type';
const blockColor = (b) => (byType() && b.kind2 ? TYPE_COLOR[typeTag(b.kind2)] ?? 6 : b.color);

function blockBody(b, size) {
  const part = b.kind === 'custom' || byType() ? '' : b.type ? 'sub' : 'lec';   // lecture vs recitation/lab shade
  const lab = b.kind !== 'custom' && !byType() && /^lab/i.test(b.kind2 || '') ? 'lab' : '';
  const faded = b.kind2 && b.kind === 'sel' && (store.prefs.fade || []).includes(typeTag(b.kind2)) ? 'faded' : '';
  const cls = ['blk', `c${blockColor(b)}`, part, lab, faded, b.cls || ''].concat(size).filter(Boolean).join(' ');
  const text = Object.fromEntries(BLOCK_PARTS.map(([key, , , get]) => [key, showsPart(key) ? get(b) : '']));
  const line = (key, extra) => (text[key] ? `<span class="b-where${extra ? ` ${extra}` : ''}">${esc(text[key])}</span>` : '');
  const tag = text.showType && b.kind !== 'ghost' ? `<span class="b-type">${esc(text.showType)}</span>` : '';
  const group = text.showGroup ? `<span class="b-grp">${esc(text.showGroup)}</span>` : '';
  const label = `${b.code} ${b.group}, ${DAYS_FULL[b.day]} ${hhmm(b.start)} to ${hhmm(b.end)}${b.where ? `, ${b.where}` : ''}`;
  return { cls, inner: `${size.includes('row') ? `<span class="b-code">${esc(b.code)}</span>${tag}` : `${tag}<span class="b-code">${esc(b.code)}</span>`}${group}${line('showTitle', 'b-title')}${line('showRoom')}${b.kind === 'ghost' ? '' : line('showTime', 'b-time')}${line('showInstructor', 'b-who')}${line('showCrn', 'b-crn')}`, label: `${b.kind2 ? `${b.kind2}: ` : ''}${label}` };
}

/** After drawing: in any block whose lines run past its bottom edge, hide lines from the end
   (CRN, title, instructor, time, then room, then group) until the rest fits, so nothing shows half cut off. */
function fitBlocks(host) {
  const order = ['.b-crn', '.b-title', '.b-who', '.b-time', '.b-where', '.b-grp'];
  host.querySelectorAll('.blk:not(.ghost)').forEach((el) => {
    const bottom = el.getBoundingClientRect().bottom - 2;
    const over = () => [...el.children].some((c) => c.offsetParent !== null && c.getBoundingClientRect().bottom > bottom);
    for (const sel of order) {
      if (!over()) return;
      const parts = [...el.querySelectorAll(sel)].filter((c) => c.offsetParent !== null);
      for (const c of parts.reverse()) { c.classList.add('b-hide'); if (!over()) return; }
    }
  });
}

function renderGrid(host, blocks, opts = {}) {
  const orientation = opts.orientation || 'v';
  const [startMin, endMin] = axisRange(blocks);
  const span = endMin - startMin;
  const hours = Math.round(span / 60);
  const days = [0, 1, 2, 3, 4];
  if (blocks.some((b) => b.day === 5)) days.push(5);
  if (blocks.some((b) => b.day === 6)) days.push(6);
  const now = istanbulNow();
  const showNow = store.prefs.nowLine !== false && opts.nowLine && days.includes(now.day) && now.min >= startMin && now.min <= endMin;
  const byDay = new Map(days.map((d) => [d, []]));
  blocks.forEach((b) => { if (byDay.has(b.day)) byDay.get(b.day).push(b); });

  const width = host.clientWidth || 900;
  const html = [];

  if (orientation === 'h') {
    const hourPx = Math.max(56, (width - 46) / hours);   // 08:40–19:40 fits from ~680px; narrower scrolls
    html.push(`<div class="tt tt-h" style="--hours:${hours};--extra:${extraLines()}">`);
    html.push('<div class="tt-row"><div></div><div class="tt-axis">');
    for (let t = startMin; t <= endMin; t += 60) {
      html.push(`<span class="tt-tick" style="left:${((t - startMin) / span) * 100}%">${clock(t)}</span>`);
    }
    html.push('</div></div>');
    for (const day of days) {
      const items = laneLayout(byDay.get(day), false);
      const lanes = Math.max(1, items.reduce((n, x) => Math.max(n, x.lane + 1), 0));
      html.push(`<div class="tt-row"><div class="tt-dlabel${day === now.day && opts.nowLine ? ' today' : ''}">${DAYS[day]}</div>`);
      html.push(`<div class="tt-track" style="--lanes:${lanes}">`);
      for (const { block: b, lane } of items) {
        const px = ((b.end - b.start) / 60) * hourPx;
        const size = px < 62 ? ['tiny'] : px < 104 ? ['short', 'row'] : [];
        const { cls, inner, label } = blockBody(b, size);
        html.push(`<button type="button" class="${cls}" data-block="${esc(b.id)}" aria-label="${esc(label)}"
          style="left:${((b.start - startMin) / span) * 100}%;width:${((b.end - b.start) / span) * 100}%;
          top:calc(var(--lane-h) * ${lane} + 3px);height:calc(var(--lane-h) - 6px)">${inner}</button>`);
      }
      if (showNow && day === now.day) html.push(`<div class="now-line" style="left:${((now.min - startMin) / span) * 100}%"></div>`);
      html.push('</div></div>');
    }
    html.push('</div>');
  } else {
    const ppm = (width < 520 ? 0.92 : width >= 760 ? 1 : 0.9) * ({ compact: 0.8, large: 1.2 }[store.prefs.tableSize] || 1) + 0.16 * extraLines();
    html.push(`<div class="tt tt-v" style="--days:${days.length};--mins:${span};--ppm:${ppm}">`);
    html.push('<div class="tt-vhead"><div></div>');
    days.forEach((d) => html.push(`<div class="tt-vname${d === now.day && opts.nowLine ? ' today' : ''}">${DAYS[d]}</div>`));
    html.push('</div><div class="tt-vbody"><div class="tt-vaxis">');
    for (let t = startMin; t <= endMin; t += 60) {
      html.push(`<span style="top:${(t - startMin) * ppm}px">${clock(t)}</span>`);
    }
    html.push('</div>');
    for (const day of days) {
      html.push('<div class="tt-vcol">');
      for (const { block: b, lane, lanes } of laneLayout(byDay.get(day), true)) {
        const h = (b.end - b.start) * ppm;
        const colPx = (width - 46) / days.length / lanes;
        const size = [];
        if (h < 46) size.push('short');                  // lines that still don't fit are dropped by fitBlocks
        if (h < 30 || colPx < 52) size.push('tiny');
        else if (colPx < 78) size.push('short');
        if (colPx < 100) size.push('narrow');          // no room for the LEC / REC tag beside the code
        const { cls, inner, label } = blockBody(b, size);
        html.push(`<button type="button" class="${cls}" data-block="${esc(b.id)}" aria-label="${esc(label)}"
          style="top:${(b.start - startMin) * ppm}px;height:${Math.max(16, h - 3)}px;
          left:calc(${(lane / lanes) * 100}% + 3px);width:calc(${(1 / lanes) * 100}% - 6px)">${inner}</button>`);
      }
      if (showNow && day === now.day) html.push(`<div class="now-line" style="top:${(now.min - startMin) * ppm}px"></div>`);
      html.push('</div>');
    }
    html.push('</div></div>');
  }

  host.innerHTML = `<div class="tt-scroll">${html.join('')}</div>`;
  fitBlocks(host);
  if (opts.empty) {
    const wrap = document.createElement('div');
    wrap.className = 'tt-empty';
    wrap.innerHTML = opts.empty;
    host.firstChild.style.position = 'relative';
    host.firstChild.appendChild(wrap);
  }
}

/* ------------------------------------------------------------ timetable view */

function orientation() {
  if (store.prefs.orientation !== 'auto') return store.prefs.orientation;
  return window.innerWidth >= 1000 ? 'h' : 'v';
}

function swapPatterns(code, type) {
  const course = App.idx.byCode.get(code);
  const comp = course.components.find((c) => c.type === type);
  const e = entry(code);
  const lecture = type === '' ? null : App.idx.byCrn.get(e.sel['']);
  const current = App.idx.byCrn.get(e.sel[type]);
  const patterns = new Map();
  for (const s of compatibleSections(course, comp, lecture)) {
    if (s.tba || !s.meetings.length) continue;
    // exclude only the section already picked — a different section at the very same time
    // (a different room/instructor CRN) is still a real alternative worth showing
    if (current && s.crn === current.crn) continue;
    if (!patterns.has(s.sig)) patterns.set(s.sig, []);
    patterns.get(s.sig).push(s);
  }
  return [...patterns.values()];
}

function renderTimetable() {
  const host = $('#grid');
  const blocks = planBlocks();
  const raw = computeClashes(blocks);
  const pairs = raw.pairs.filter(([a, b]) => !(a.courseCode && isWaivedClash(a.courseCode)) && !(b.courseCode && isWaivedClash(b.courseCode)));
  const ids = new Set(pairs.flatMap(([a, b]) => [a.id, b.id]));
  blocks.forEach((b) => { if (ids.has(b.id)) b.cls = `${b.cls || ''} clash`.trim(); });

  let all = blocks;
  const swap = App.swap;
  if (swap) {
    const dim = blocks.map((b) => ({ ...b, cls: `${b.cls || ''} ${b.kind !== 'custom' && b.courseCode === swap.code && b.type === swap.type ? 'active' : 'dim'}` }));
    const ghosts = [];
    const occupied = blocks.filter((b) => !(b.courseCode === swap.code && b.type === swap.type));
    swapPatterns(swap.code, swap.type).forEach((sections, pi) => {
      const rep = sections[0];
      rep.meetings.forEach((m, mi) => {
        const willClash = occupied.some((o) => overlapMinutes(o, m) > 0);
        ghosts.push({
          id: `g:${pi}:${mi}`, kind: 'ghost', day: m.day, start: m.start, end: m.end,
          color: entry(swap.code).color, code: rep.component.code,
          group: sections.length > 1 ? `${sections.length} options` : rep.group,
          where: sections.length > 1 ? '' : m.place,
          cls: `ghost${willClash ? ' will-clash' : ''}`, sections,
        });
      });
    });
    all = dim.concat(ghosts);
    App.blockData = new Map(all.map((b) => [b.id, b]));
  } else {
    App.blockData = new Map(blocks.map((b) => [b.id, b]));
  }

  const emptyHTML = (!blocks.length && !swap)
    ? `<div><p>No courses yet</p><small>Search by code (EE 311), title (signals) or an instructor's name.</small>
       <button class="btn" id="sample-btn" type="button">Load a sample first-year timetable</button></div>`
    : '';
  renderGrid(host, all, { orientation: orientation(), nowLine: store.term === defaultTermCode(App.index.terms), empty: emptyHTML });

  // swap bar
  const hint = $('#hint');
  if (hint) {
    const show = !store.prefs.hintDone && blocks.length && !swap;
    hint.hidden = !show;
  }

  const bar = $('#swapbar');
  if (swap) {
    const comp = App.idx.byCode.get(swap.code).components.find((c) => c.type === swap.type);
    bar.hidden = false;
    bar.innerHTML = `<span>Pick another slot for ${esc(comp.code)}</span><button type="button" id="swap-cancel">Done</button>`;
  } else {
    bar.hidden = true;
    bar.innerHTML = '';
  }

  // TBA strip
  const tba = selectedSections().filter((s) => s.tba);
  $('#tba-strip').innerHTML = tba.length
    ? `<span>No fixed meeting time:</span>${tba.map((s) => `<span class="tba-item">${esc(s.component.code)} ${esc(s.group)}</span>`).join('')}`
    : '';

  renderLegend(blocks);
  renderSummary(pairs);
  renderRegDays();
  renderFinals();
  renderCourseList(raw.pairs);
  renderSideExtras();
}

/** Which day of registration a course opens for the student's programme(s). */
const STANDING_LABELS = { freshman: 'Freshman', sophomore: 'Sophomore', junior: 'Junior', senior: 'Senior' };

function creditsToStanding(credits) {
  if (credits >= 94) return 'senior';
  if (credits >= 64) return 'junior';
  if (credits >= 34) return 'sophomore';
  return 'freshman';
}

/** Freshman/Sophomore/Junior/Senior. Auto from earned credits when a programme + graded
 * courses are on record; otherwise whatever the student picked by hand in the Plan tab. */
function classStanding() {
  const plan = planState();
  if (plan.program) {
    const earned = earnedCredits(allPlanned());
    if (earned > 0) return { value: creditsToStanding(earned), auto: true, earned };
  }
  return { value: plan.manualStanding || null, auto: false, earned: 0 };
}

/** BannerWeb's registration-days list uses short department codes (EE, MAT, CS…), not the
 * programme codes the degree-requirement pages use (BSEE, BSMAT…). */
/** The departments the registration-days pickers offer — the same list for the programme and the double major. */
const REG_PROGRAMS = ['BIO', 'CS', 'DSA', 'ECON', 'EE', 'IE (MS)', 'MAN', 'MAT', 'ME', 'PSIR', 'PSY', 'VACD', 'Undeclared'];
const PROGRAM_SUBJECT = {
  BSCS: 'CS', BSEE: 'EE', BSMAT: 'MAT', BSMS: 'IE (MS)', BSBIO: 'BIO', BSDSA: 'DSA', BSME: 'ME',
  BAECON: 'ECON', BAVACD: 'VACD', BAPSIR: 'PSIR', BAPSY: 'PSY', BAMAN: 'MAN',
};

/** The registration-days programme picker defaults to whatever's chosen in the Plan tab
 * (mapped to BannerWeb's short department codes) so the two don't drift apart; an explicit
 * pick in the registration panel itself overrides that default. */
function myProgramPair() {
  const plan = planState();
  return [plan.program ? subjectOf(plan.program) : plan.regPrimary, plan.program2 ? subjectOf(plan.program2) : plan.regSecond];
}

const myPrograms = () => myProgramPair().filter(Boolean);

/** Picking in the registration panel writes to the Plan (and the Plan's picks show here), so the two
 * never drift apart. A department with no programme file yet (or "Undeclared") is kept as a
 * registration-only choice. The double major can't be "Undeclared" nor the same as the main one. */
function applyRegPrograms(first, second) {
  const plan = planState();
  if (first && first === second) second = '';
  if (!first || first === 'Undeclared') second = '';        // no main programme, no double major
  if (second === 'Undeclared') second = '';
  const known = (code) => code && (App.programs || []).some((p) => p.code === code);
  const p1 = first ? programForSubject(first) : null;
  const p2 = second ? programForSubject(second) : null;
  const before = [plan.program, plan.program2];
  plan.program = known(p1) ? p1 : null;
  plan.regPrimary = plan.program ? null : (first || null);
  plan.program2 = (p2 && dmCode(p2)) || null;
  plan.regSecond = plan.program2 ? null : (second || null);
  if (plan.program !== before[0]) plan.entry = plan.terms[0] ? plan.terms[0].id : null;
  if (plan.program2 !== before[1]) plan.entry2 = plan.terms[0] ? plan.terms[0].id : null;
  save();
  refreshRequirements();
  render();
}

/**
 * Day one is senior-only by university policy, EXCEPT critical (*) courses, which drop that
 * restriction on day one specifically. So a non-critical course's day-one column is not
 * something an ordinary student can act on — they fall through to day two (or three, always
 * open to everyone). Seniors get an independent, unconditional right to register their own
 * programme's required/core courses on day one regardless of this table at all; that part is
 * layered on afterwards in renderRegDays() via seniorDayOneCodes(), not decided here.
 */
/** Special approval: an undergraduate course missing from this term's registration-days list,
 * or one named in data/special-approval.json (listed, but approval-only regardless). */
function needsApproval(code) {
  const course = App.idx && App.idx.byCode.get(code);
  if (!course || course.level !== 'UG') return false;
  if (App.approval && App.approval.includes(code)) return true;
  return !!(App.regdays && App.regdays.courses && !App.regdays.courses[code]);
}

async function loadApproval() {
  if (App.approval) return App.approval;
  const raw = window.SUMODS_DATA ? window.SUMODS_DATA.approval
    : await fetchJSON('data/special-approval.json').catch(() => null);
  App.approval = (raw && raw.courses) || [];
  return App.approval;
}

function registrationDay(code) {
  if (!App.regdays) return null;
  const entry = App.regdays.courses[code];
  if (!entry) return { day: null, entry: null };
  const mine = myPrograms();
  for (const day of ['1', '2', '3']) {
    const value = entry.days[day];
    if (!value) continue;
    if (day === '1' && !entry.critical) continue;   // ordinary students can't use a non-critical day-one slot
    if (value === 'ALL') return { day: Number(day), entry, all: true, why: day === '1' ? 'critical — open to everyone' : 'open to everyone' };
    const matched = mine.find((p) => value.includes(p));
    if (matched) return { day: Number(day), entry, all: false, why: day === '1' ? `critical (${matched})` : `your programme (${matched})` };
  }
  return { day: null, entry };
}

const regDate = (day) => (App.calendar && App.calendar.registrationDays ? App.calendar.registrationDays[day - 1] : null);
const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

/** Registration is over once add/drop (or, without one, the last registration day) has passed. From then
 * on the registration-days table has nothing left to say for the rest of the term. Without a calendar, a
 * published final exam list means the term is well past registration too. */
function registrationOver() {
  const cal = App.calendar;
  const today = istanbulToday();
  if (cal) {
    const ends = [cal.addDropEnd, cal.addDropStart, ...(cal.registrationDays || [])].filter(Boolean).sort();
    const end = ends.length ? ends[ends.length - 1] : cal.classesStart;
    if (end) return today > end;
  }
  return !!(App.exams && App.exams.list.length);
}

/** Finals take the registration card's place once registration is over and the exam list is out. */
const finalsInRegCard = () => registrationOver() && !!(App.exams && App.exams.list.length);

/** The finals table that replaces the registration-days table: date, time and classroom per course,
 * with courses that have no final listed kept at the bottom so nothing silently drops out. */
function renderFinalsCard(host) {
  const { rows, clashes } = examPlan();
  const listed = new Set(rows.map((r) => r.sec.course.code));
  const missing = tt().order.filter((c) => {
    const e = tt().courses[c];
    return e && !e.hidden && App.idx.byCode.has(c) && !listed.has(c);
  });
  if (!rows.length && !missing.length) { host.innerHTML = ''; return; }
  const today = istanbulToday();
  // your section isn't on the list but others of the course are: say which, so it doesn't read as "no final"
  const listedFor = (code) => { const l = (App.exams.byCode.get(code) || []).map((x) => x.section).filter(Boolean); return l.length ? `only section${l.length === 1 ? '' : 's'} ${l.join(', ')} listed` : ''; };
  const time = (x) => (x.start !== null && x.start !== undefined
    ? `${hhmm(x.start)}${x.end !== null && x.end !== undefined ? `–${hhmm(x.end)}` : ''}` : '');
  host.innerHTML = `
    <div class="reg-head"><h3 class="side-head">Finals</h3></div>
    <table class="reg-table finals-table">
      <tr><th>Date</th><th>Course</th><th>Time</th><th>Classroom</th></tr>
      ${rows.map(({ exam, sec }, i) => `<tr class="${clashes.has(i) ? 'clash' : ''}${exam.date < today ? ' past' : ''}">
        <td><span class="day-badge final${exam.date === today ? ' today' : ''}">${esc(shortDate(exam.date))}</span></td>
        <td class="reg-code c${(entry(sec.course.code) || {}).color || 0}">${esc(sec.course.code)}</td>
        <td>${esc(time(exam)) || '<span class="final-tba">TBA</span>'}</td>
        <td class="final-room">${exam.place ? esc(exam.place) : '<span class="final-tba">TBA</span>'}</td>
      </tr>`).join('')}
      ${missing.map((code) => `<tr class="past-none">
        <td><span class="day-badge none">not listed</span></td>
        <td class="reg-code c${(entry(code) || {}).color || 0}">${esc(code)}</td>
        <td colspan="2">${esc(listedFor(code))}</td>
      </tr>`).join('')}
    </table>
    ${!clashes.size ? '' : [...clashes].some((i) => rows[i].exam.start === null || rows[i].exam.start === undefined)
      ? '<p class="course-note clash">Two or more finals fall on the same day and their times aren\'t out yet — check again once they are.</p>'
      : '<p class="course-note clash">Two finals overlap — talk to Student Resources.</p>'}
    ${rows.some((r) => !r.exam.place) ? '<p class="cat-sub">Classrooms marked TBA aren\'t on the published schedule yet; they fill in here once the university adds them.</p>' : ''}
    ${missing.length ? '<p class="cat-sub">“Not listed” means your section has no central final on the schedule. It may have a project, take-home or in-class exam instead — check with the instructor.</p>' : ''}
    ${App.exams.updated ? `<p class="cat-sub">Final exam schedule as of ${esc(shortDate(App.exams.updated.slice(0, 10)))}.</p>` : ''}`;
}

function renderRegDays() {
  const host = $('#regdays');
  if (!host) return;
  if (registrationOver()) {
    if (finalsInRegCard() && tt().order.length) renderFinalsCard(host);
    else host.innerHTML = '';
    return;
  }
  if (!App.regdays) { host.innerHTML = ''; return; }

  const [first, second] = myProgramPair();
  const options = (selected, skip = []) => ['<option value="">—</option>'].concat(REG_PROGRAMS
    .filter((p) => !skip.includes(p)).map((p) =>
      `<option value="${esc(p)}"${p === selected ? ' selected' : ''}>${esc(p)}</option>`)).join('');

  const rows = [];
  for (const code of tt().order) {
    const e = tt().courses[code];
    const course = App.idx.byCode.get(code);
    if (!e || e.hidden || !course) continue;
    const crns = course.components.map((comp) => App.idx.byCrn.get(e.sel[comp.type])).filter(Boolean);
    rows.push({ code, crns, ...registrationDay(code), color: e.color });
  }
  rows.sort((a, b) => (needsApproval(a.code) ? 8 : a.day || 9) - (needsApproval(b.code) ? 8 : b.day || 9) || naturalKey(a.code).localeCompare(naturalKey(b.code)));

  const standing = classStanding();
  const senior = standing.value === 'senior';
  const dayOne = senior ? seniorDayOneCodes() : new Set();
  rows.forEach((row) => {
    if (dayOne.has(row.code) && row.day !== 1) { row.day = 1; row.senior = true; }
  });
  rows.sort((a, b) => (needsApproval(a.code) ? 8 : a.day || 9) - (needsApproval(b.code) ? 8 : b.day || 9) || naturalKey(a.code).localeCompare(naturalKey(b.code)));

  host.innerHTML = `
    <div class="reg-head">
      <h3 class="side-head">Registration days</h3>
      ${rows.length && !readonlyMode() ? '<button type="button" class="btn small" id="reg-backups">CRNs and backups</button>' : ''}
      <label class="reg-pick">Programme
        <select class="select" id="reg-program">${options(first, [second])}</select></label>
      ${first && first !== 'Undeclared' ? `<label class="reg-pick">Double major
        <select class="select" id="reg-major2">${options(second, [first, 'Undeclared'])}</select></label>` : ''}
    </div>
    ${myPrograms().length ? `
      <table class="reg-table">
        <tr><th>Day</th><th>Course</th><th>CRNs</th><th></th></tr>
        ${rows.map((row) => `<tr class="${row.entry && row.entry.restricted ? 'restricted-row' : ''}">
          <td>${needsApproval(row.code) ? '<span class="day-badge approval" title="Register by requesting special approval, not on a registration day">special approval</span>' : row.day ? `<span class="day-badge d${row.day}${regDate(row.day) === istanbulToday() ? ' today' : ''}">Day ${row.day}${regDate(row.day) ? ` · ${esc(shortDate(regDate(row.day)))}` : ''}</span>`
            : '<span class="day-badge none">not listed</span>'}</td>
          <td class="reg-code c${row.color}">${esc(row.code)}${row.entry && row.entry.restricted ? ' <span class="restrict-badge" title="Class restriction applies every day of registration, not just the day shown — check the catalog for which classes/levels are allowed.">⚠ restricted</span>' : ''}</td>
          <td class="reg-crns">${row.crns.map((s) => `<button type="button" class="crn-chip" data-crn="${esc(s.crn)}">${esc(s.crn)}</button>${seatBadge(s.crn)}`).join('')}</td>
          <td class="reg-flags">${[
            row.senior ? 'senior override: required/core' : row.why || '',
            row.entry && row.entry.critical ? 'critical' : '',
          ].filter(Boolean).join(' · ')}</td>
        </tr>`).join('')}
      </table>
      ${rows.some((r) => needsApproval(r.code)) ? '<p class="cat-sub"><b>Special approval</b> courses aren\'t opened on a registration day: undergraduate courses missing from the registration-days list (and a few listed ones such as DSA 201, PROJ 201 and ENS 491) are taken by requesting special approval. A course opened after the list was issued is missing from it too — check the announcements if one looks wrong.</p>' : ''}
      ${rows.some((r) => !r.day && !needsApproval(r.code)) ? '<p class="cat-sub">“Not listed” graduate courses register outside the undergraduate days.</p>' : ''}
      ${rows.some((r) => r.entry && r.entry.restricted) ? '<p class="cat-sub">⚠ Rows marked <b>restricted</b> carry a class restriction for the whole registration period — every day, not just the day shown here. The course catalog says exactly which classes/levels are allowed; the day badge alone isn\'t enough for these.</p>' : ''}
      ${standing.value ? `<p class="cat-sub">${esc(STANDING_LABELS[standing.value])}${standing.auto ? ` (${standing.earned} SU credits)` : ' — set in the Plan tab'}.${senior ? ` On day one you can also take your programme's required and core courses${currentProgram() ? ' — they are moved to day 1 above' : ' (pick your programme in the Plan tab to see which)'}` : ''}</p>`
        : '<p class="cat-sub">Set your class standing in the Plan tab to see if you get day-one senior registration.</p>'}
      ${(() => {
        const todayIndex = App.calendar && App.calendar.registrationDays ? App.calendar.registrationDays.indexOf(istanbulToday()) : -1;
        if (todayIndex < 0) return '';
        const due = rows.filter((r) => r.day === todayIndex + 1);
        return `<p class="reg-today">Today is registration day ${todayIndex + 1}${due.length ? ` — ${due.map((r) => esc(r.code)).join(', ')} open${due.length === 1 ? 's' : ''} for you` : ''}.</p>`;
      })()}
      ${App.regdays.issued ? `<p class="cat-sub">List issued ${esc(App.regdays.issued)}. Courses opened or closed later aren't on it.</p>` : ''}
    ` : '<p class="empty-note">Pick your programme to see which day each course opens for you.</p>'}`;
}

function renderFinals() {
  const host = $('#finals');
  if (!host) return;
  // once the registration card has become the finals table, the list here would only repeat it
  if (!App.exams || !tt().order.length || finalsInRegCard()) { host.innerHTML = ''; return; }
  const { rows, clashes } = examPlan();
  if (!rows.length) {
    host.innerHTML = `<p class="empty-note">No finals listed yet for these courses.</p>`;
    return;
  }
  host.innerHTML = `<h3 class="side-head">Finals</h3>${rows.map(({ exam, sec }, i) => `
    <div class="final-row${clashes.has(i) ? ' clash' : ''}">
      <span class="final-code c${(entry(sec.course.code) || {}).color || 0}">${esc(sec.course.code)}</span>
      <span>${esc(fmtDate(exam.date))}${exam.start !== null && exam.start !== undefined ? `, ${esc(hhmm(exam.start))}` : ''}</span>
      <span class="final-where">${esc(exam.place || '')}</span>
    </div>`).join('')}${clashes.size ? '<p class="course-note clash">Two finals overlap — talk to Student Resources.</p>' : ''}`;
}

/** Under the grid: which kinds of class are on it, so the lighter and striped blocks read at a glance. */
function renderLegend(blocks) {
  const host = $('#tt-legend');
  if (!host) return;
  const kinds = new Map();
  blocks.forEach((b) => {
    if (b.kind === 'custom') kinds.set('Your events', 'custom');
    else if (b.kind2) kinds.set(b.kind2, byType() ? `typed c${blockColor(b)}` : !b.type ? 'lec' : /^lab/i.test(b.kind2) ? 'lab' : 'sub');
  });
  host.innerHTML = kinds.size > 1 || [...kinds.values()].some((v) => v !== 'lec')
    ? [...kinds.entries()].map(([label, cls]) => `<span><i class="lg-sw ${cls}"></i>${esc(cls === 'custom' ? label : `${typeTag(label)} · ${label}`)}</span>`).join('')
    : '';
}

function renderSummary(pairs) {
  const codes = tt().order.filter((c) => !tt().courses[c].hidden && App.idx.byCode.has(c));
  const courses = codes.map((c) => App.idx.byCode.get(c));
  const credits = courses.map((c) => c.credits);
  const stats = [`<span class="stat"><b>${codes.length}</b> course${codes.length === 1 ? '' : 's'}</span>`];
  const ectsAll = codes.map((c) => ectsOf(c));
  const ectsTotal = codes.length && ectsAll.every((v) => typeof v === 'number') ? ectsAll.reduce((a, b) => a + b, 0) : null;
  if (codes.length && credits.every((c) => c !== null)) {
    const total = credits.reduce((a, b) => a + b, 0);
    const label = `<b>${total}</b> SU${ectsTotal !== null ? ` | <b>${ectsTotal}</b> ECTS` : ''}`;
    stats.push(total > MAX_TERM_CREDITS
      ? `<span class="stat over" title="More than the ${MAX_TERM_CREDITS} SU credits allowed in a term">${label}</span>`
      : `<span class="stat">${label}</span>`);
  } else if (ectsTotal !== null) {
    stats.push(`<span class="stat"><b>${ectsTotal}</b> ECTS</span>`);
  }
  const contact = courses.reduce((n, c) => {
    const e = tt().courses[c.code];
    return n + c.components.reduce((m, comp) => {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      return m + (sec ? sec.meetings.reduce((k, x) => k + x.end - x.start + 10, 0) : 0);
    }, 0);
  }, 0);
  if (contact) stats.push(`<span class="stat"><b>${Math.round(contact / 60)}</b> h of class a week</span>`);
  const days = new Set(planBlocks().map((b) => b.day));
  if (days.size) stats.push(`<span class="stat"><b>${days.size}</b> day${days.size === 1 ? '' : 's'} on campus</span>`);
  if (pairs.length) stats.push(`<span class="stat warn">${pairs.length} clash${pairs.length === 1 ? '' : 'es'}</span>`);
  $('#summary').innerHTML = stats.join('');

  $('#side-n').textContent = codes.length || '';
  renderToolbar(codes.length || customEvents().length);
  renderPlanPick();
}

const toolbarOpen = () => store.prefs.toolbarOpen ?? window.innerWidth >= 760;
const panelBelow = () => store.prefs.panel === 'below';

/** The bar above the grid: plan and CRNs always show, the rest folds away behind the last button. */
function renderToolbar(any) {
  const open = toolbarOpen();
  const canShare = location.protocol === 'http:' || location.protocol === 'https:';
  const tool = (id, ic, label, attrs = '', cls = '') => `<button class="tool-btn${cls}"${id ? ` id="${id}"` : ''} type="button" title="${esc(label)}" aria-label="${esc(label)}"${attrs}>${icon(ic)}</button>`;
  const lay = (o, ic, label) => tool('', ic, label, ` data-orientation="${o}" aria-pressed="${orientation() === o}"`);
  const sep = '<span class="tool-sep"></span>';
  $('#crn-slot').innerHTML = `<button class="btn${any ? ' primary' : ''} small" id="act-crn" type="button">${icon('list')}<span>${any ? 'CRNs' : 'Paste CRNs'}</span></button>`;
  $('#actions').hidden = !open;
  $('#actions').innerHTML = [
    any ? tool('act-arrange', 'wand', 'Optimiser') : '',
    tool('act-finder', 'search', 'Course finder'),
    tool('act-event', 'plus', 'Add an event'),
    any ? sep : '',
    any ? tool('act-export', 'calendar', 'Add to calendar') : '',
    any ? tool('act-image', 'image', 'Save as image') : '',
    any && canShare ? tool('act-share', 'link', 'Copy share link') : '',
    any ? tool('act-clear', 'trash', 'Clear this plan', '', ' danger') : '',
    sep,
    lay('h', 'rows', 'Rows: one line per day'),
    lay('v', 'columns', 'Columns: days side by side'),
    tool('act-panel', panelBelow() ? 'panel-side' : 'panel-below', panelBelow() ? 'Put the panel beside the timetable' : 'Put the panel under the timetable', '', ' wide-only'),
    sep,
    tool('act-table', 'sliders', 'Table settings'),
    tool('act-look', 'palette', 'Appearance'),
  ].filter(Boolean).join('');
  const toggle = $('#tb-toggle');
  const label = open ? 'Hide the toolbar' : 'Show the toolbar';
  toggle.innerHTML = icon(open ? 'close' : 'tools');
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('aria-expanded', String(open));
  $('#tt-toolbar').classList.toggle('open', open);
  $('#tt-layout').classList.toggle('below', panelBelow());
}

/** The panel's own events and optimiser sections. */
function renderSideExtras() {
  const events = customEvents();
  $('#side-ev-n').textContent = events.length || '';
  $('#side-events').innerHTML = `${events.length ? `<div class="events-list">${events.map((ev) => `
    <button type="button" class="event-row c${ev.color ?? 7}" data-event="${esc(ev.id)}">
      <span class="final-code">${esc(ev.title)}</span>
      <span>${esc(DAYS[ev.day])} ${esc(hhmm(ev.start))}–${esc(hhmm(ev.end))}</span>
      <span class="final-where">${esc(ev.place || '')}</span>
    </button>`).join('')}</div>` : ''}
    <button type="button" class="side-add" data-new-event>${icon('plus')} Add an event</button>`;
  $('#side-opt').innerHTML = `<p class="cat-sub">Tries every section combination of your courses. Start from one of these, or set your own rules.</p>
    <div class="side-chips">${OPT_PRESETS.map(([key, label]) => `<button type="button" class="chip-btn" data-opt-preset="${key}">${esc(label)}</button>`).join('')}</div>
    <button type="button" class="side-add" data-opt-preset="">${icon('wand')} Open the optimiser</button>`;
}

/* ------------------------------------------------------------- plans (several timetables a term) */
/*
 * The plan in use always lives in store.tts[term], so everything else reads it as before; the others
 * wait in store.plans[term].saved until picked.
 */
function planMeta(term = store.term) {
  if (!store.plans) store.plans = {};
  if (!store.plans[term]) store.plans[term] = { active: 'p1', list: [{ id: 'p1', name: 'Plan 1' }], saved: {} };
  const m = store.plans[term];
  if (!m.list.some((p) => p.id === m.active)) m.list.unshift({ id: m.active, name: 'Plan 1' });
  return m;
}

const emptyTT = () => ({ order: [], courses: {} });

function switchPlan(id) {
  const m = planMeta();
  if (id === m.active || !m.list.some((p) => p.id === id)) return;
  m.saved[m.active] = tt();
  store.tts[store.term] = m.saved[id] || emptyTT();
  delete m.saved[id];
  m.active = id;
  App.swap = null;
  App.undo = [];
  validateSelections();
  save();
  render();
}

function newPlan(copy) {
  const m = planMeta();
  let n = m.list.length + 1;
  while (m.list.some((p) => p.name === `Plan ${n}`)) n += 1;
  const id = `p${Date.now().toString(36)}`;
  const current = m.list.find((p) => p.id === m.active);
  m.list.push({ id, name: copy ? `${current ? current.name : 'Plan'} copy` : `Plan ${n}` });
  m.saved[id] = copy ? JSON.parse(JSON.stringify(tt())) : emptyTT();
  switchPlan(id);
  toast(copy ? 'Plan duplicated — changes here leave the original alone' : 'New plan — the others are in the plan menu');
}

function deletePlan(id) {
  const m = planMeta();
  if (m.list.length < 2) return;
  const gone = m.list.find((p) => p.id === id);
  const at = m.list.indexOf(gone);
  if (id === m.active) switchPlan(m.list[at === 0 ? 1 : at - 1].id);
  const kept = m.saved[id];
  m.list = m.list.filter((p) => p.id !== id);
  delete m.saved[id];
  save();
  render();
  toast(`Deleted ${gone.name}`, { action: 'Undo', onAction: () => { m.list.splice(at, 0, gone); m.saved[id] = kept; save(); render(); } });
}

function renderPlanPick() {
  const host = $('#plan-pick');
  if (!host) return;
  if (App.preview) { host.innerHTML = '<span class="plan-name">Shared timetable</span>'; return; }
  const m = planMeta();
  const cur = m.list.find((p) => p.id === m.active);
  const open = !!App.planMenu;
  const count = (p) => { const t = p.id === m.active ? tt() : m.saved[p.id]; return t ? t.order.length : 0; };
  host.innerHTML = `<button type="button" class="plan-btn" id="plan-btn" aria-haspopup="true" aria-expanded="${open}">
      <span class="plan-name">${esc(cur.name)}</span>${m.list.length > 1 ? `<span class="plan-n">${m.list.length}</span>` : ''}${icon('chevron')}</button>
    ${open ? `<div class="plan-menu" role="menu">
      ${m.list.map((p) => (p.id === m.active
    ? `<div class="plan-item on">${icon('check')}<input class="plan-rename" value="${esc(p.name)}" aria-label="Plan name" maxlength="40"><span class="plan-count">${count(p)}</span></div>`
    : `<button type="button" class="plan-item" role="menuitem" data-plan="${esc(p.id)}"><span class="plan-tick"></span><span class="plan-label">${esc(p.name)}</span><span class="plan-count">${count(p)}</span></button>`)).join('')}
      <div class="plan-sep"></div>
      <button type="button" class="plan-item" role="menuitem" data-plan-act="new">${icon('plus')}<span class="plan-label">New empty plan</span></button>
      <button type="button" class="plan-item" role="menuitem" data-plan-act="copy">${icon('copy')}<span class="plan-label">Duplicate this plan</span></button>
      ${m.list.length > 1 ? `<button type="button" class="plan-item danger" role="menuitem" data-plan-act="delete">${icon('trash')}<span class="plan-label">Delete this plan</span></button>` : ''}
    </div>` : ''}`;
}

function onPlanPick(e) {
  const m = planMeta();
  if (e.target.closest('#plan-btn')) { App.planMenu = !App.planMenu; renderPlanPick(); return; }
  const item = e.target.closest('[data-plan]');
  const act = e.target.closest('[data-plan-act]');
  if (!item && !act) return;
  App.planMenu = false;
  if (item) switchPlan(item.dataset.plan);
  else if (act.dataset.planAct === 'new') newPlan(false);
  else if (act.dataset.planAct === 'copy') newPlan(true);
  else if (act.dataset.planAct === 'delete') deletePlan(m.active);
  renderPlanPick();
}

function sectionOptionLabel(sec) {
  const when = sec.meetings.length
    ? sec.meetings.map((m) => `${DAYS[m.day]} ${hhmm(m.start)}`).join(', ')
    : 'no fixed time';
  const who = sec.people[0] ? `, ${sec.people[0]}` : '';
  const seats = seatInfo(sec.crn);
  const left = seats ? (seats.remaining <= 0 ? ' — full' : ` — ${seats.remaining} left`) : '';
  return `${sec.group}: ${when}${who} (${sec.crn})${left}`;
}

function renderCourseList(rawPairs) {
  const host = $('#course-list');
  const t = tt();
  if (!t.order.length) {
    host.innerHTML = '<p class="empty-note">Courses you add show up here with their sections and CRNs.</p>';
    return;
  }
  const clashText = new Map();
  for (const [a, b] of rawPairs) {
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!x.courseCode) continue;
      const line = `${y.code}${y.group ? ` ${y.group}` : ''} on ${DAYS[x.day]} ${hhmm(Math.max(x.start, y.start))}`;
      if (!clashText.has(x.courseCode)) clashText.set(x.courseCode, new Set());
      clashText.get(x.courseCode).add(line);
    }
  }

  const html = t.order.map((code) => {
    const e = t.courses[code];
    const course = App.idx.byCode.get(code);
    if (!course) return '';
    const rows = course.components.map((comp) => {
      const cur = App.idx.byCrn.get(e.sel[comp.type]);
      const lecture = comp.type === '' ? null : App.idx.byCrn.get(e.sel['']);
      const preferred = compatibleSections(course, comp, lecture);
      const rest = comp.sections.filter((s) => !preferred.includes(s));
      const optionTag = (s) => `<option value="${esc(s.crn)}"${cur && s.crn === cur.crn ? ' selected' : ''}>${esc(sectionOptionLabel(s))}</option>`;
      const opts = preferred.map(optionTag).join('')
        + (rest.length ? `<optgroup label="Other lecture groups — may not be allowed">${rest.map(optionTag).join('')}</optgroup>` : '');
      return `<div class="comp-row"><span class="comp-name">${esc(comp.code)}</span>
        <select class="select sec-select" data-code="${esc(code)}" data-type="${esc(comp.type)}"
          aria-label="${esc(comp.code)} section">${opts}</select></div>`;
    }).join('');
    const who = mainInstructors(course, e);
    const clashes = clashText.get(code);
    const mismatch = linkMismatch(course, e);
    const allFull = course.components.map((comp) => App.idx.byCrn.get(e.sel[comp.type]))
      .filter((s) => s && seatInfo(s.crn) && seatInfo(s.crn).remaining <= 0);
    const fullWaived = isWaivedFull(code);
    const clashWaived = isWaivedClash(code);
    return `<div class="course c${e.color}${e.hidden ? ' hidden-course' : ''}" data-code="${esc(code)}">
      <div class="course-top">
        <button class="swatch" type="button" data-act="palette" aria-label="Change colour"></button>
        <div class="grow">
          <div class="course-code">${esc(course.code)}${course.credits !== null ? ` <span class="course-title">${esc(creditText(course.credits, ectsOf(course.code)))}</span>` : ''}</div>
          <div class="course-title">${esc(course.title)}</div>
        </div>
        <div class="course-btns">
          <button type="button" data-act="info" aria-label="Details for ${esc(code)}" title="Details, syllabus, description">${icon('info')}</button>
          <button type="button" data-act="hide" aria-label="${e.hidden ? 'Show' : 'Hide'} ${esc(code)}" title="${e.hidden ? 'Show' : 'Hide'}">${e.hidden ? icon('eye-off') : icon('eye')}</button>
          <button type="button" data-act="remove" aria-label="Remove ${esc(code)}" title="Remove">${icon('trash')}</button>
        </div>
      </div>
      ${e.paletteOpen ? `<div class="palette">${Array.from({ length: COLORS }, (_, i) =>
        `<button type="button" class="c${i}" data-act="color" data-color="${i}" aria-pressed="${i === e.color}" aria-label="Colour ${i + 1}"></button>`).join('')}</div>` : ''}
      ${rows}
      ${who ? `<div class="course-note">${esc(who)}</div>` : ''}
      ${mismatch ? `<div class="course-note warn">${esc(mismatch)}</div>` : ''}
      ${allFull.length && !fullWaived ? `<div class="course-note clash">${esc(allFull.map((s) => `${s.component.code} ${s.group}`).join(', '))} ${allFull.length === 1 ? 'is' : 'are'} full — pick another section, watch for drops,
        or <button type="button" class="note-action" data-waive-full="${esc(code)}">ignore this</button> if you have an override.</div>` : ''}
      ${allFull.length && fullWaived ? `<div class="course-note muted">Full section ignored — <button type="button" class="note-action" data-unwaive-full="${esc(code)}">show the warning again</button>.</div>` : ''}
      ${clashes && !clashWaived ? `<div class="course-note clash">Clashes with ${esc([...clashes].join('; '))} —
        <button type="button" class="note-action" data-waive-clash="${esc(code)}">waive this</button> if you have permission to keep it.</div>` : ''}
      ${clashes && clashWaived ? `<div class="course-note muted">Time conflict waived — <button type="button" class="note-action" data-unwaive-clash="${esc(code)}">show the warning again</button>.</div>` : ''}
    </div>`;
  }).join('');
  host.innerHTML = html;
}

/** Courses that letter their groups after the lecture (B -> B1, B2): flag a mixed pair. */
function linkMismatch(course, e) {
  const lecture = App.idx.byCrn.get(e.sel['']);
  if (!lecture) return '';
  const off = [];
  for (const comp of course.components) {
    if (comp.type === '' || !componentLinks(course, comp)) continue;
    const sec = App.idx.byCrn.get(e.sel[comp.type]);
    if (!sec) continue;
    const letter = linkLetter(sec.group);
    if (letter && letter !== lecture.group.toUpperCase()) off.push(`${comp.code} ${sec.group}`);
  }
  if (!off.length) return '';
  return `${off.join(', ')} belongs to another lecture group — some courses require the matching one, so check BannerWeb.`;
}

function mainInstructors(course, e) {
  const sec = App.idx.byCrn.get(e.sel['']) || App.idx.byCrn.get(Object.values(e.sel)[0]);
  if (!sec || !sec.people.length) return '';
  return sec.people[0];            // the primary instructor; the rest are assistants
}

function icon(name) {
  const paths = {
    eye: '<path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z"/><circle cx="8" cy="8" r="2.1"/>',
    'eye-off': '<path d="M2 2l12 12"/><path d="M6.3 6.4A2.1 2.1 0 008 10.1c.5 0 1-.2 1.4-.5"/><path d="M1 8s2.6-4.5 7-4.5c1 0 1.9.2 2.7.5M14.2 10A12 12 0 0015 8s-2.6-4.5-7-4.5"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8.2h4.8L11 4.5"/>',
    search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>',
    sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1v1.6M8 13.4V15M15 8h-1.6M2.6 8H1M12.9 3.1l-1.1 1.1M4.2 11.8l-1.1 1.1M12.9 12.9l-1.1-1.1M4.2 4.2L3.1 3.1"/>',
    robot: '<rect x="2.5" y="5.5" width="11" height="8" rx="2"/><path d="M8 5.5V3M8 2.9v.1M5.8 9v.1M10.2 9v.1M6 11.6h4M1 8.5v2M15 8.5v2"/>',
    moon: '<path d="M13 9.5A5.5 5.5 0 116.5 3a4.5 4.5 0 006.5 6.5z"/>',
    grid: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 6h13M6 6v7.5"/>',
    book: '<path d="M2.5 3.5h4a2 2 0 012 2v8a1.6 1.6 0 00-1.4-1H2.5zM13.5 3.5h-4a2 2 0 00-2 2v8a1.6 1.6 0 011.4-1h4.6z"/>',
    door: '<path d="M4 2.5h8v11H4zM9.6 8.2v.1"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    info: '<circle cx="8" cy="8" r="6.3"/><path d="M8 7.2v4M8 4.9v.1"/>',
    list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4v.1M2.5 8v.1M2.5 12v.1"/>',
    wand: '<path d="M2.5 13.5l7-7M9 3l.5 1.5L11 5l-1.5.5L9 7l-.5-1.5L7 5l1.5-.5zM12.5 8.5l.3.9.9.3-.9.3-.3.9-.3-.9-.9-.3.9-.3z"/>',
    calendar: '<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/>',
    image: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.5"/><circle cx="5.6" cy="6.3" r="1.2"/><path d="M14 10.5l-3.3-3.3L4 13.2"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    link: '<path d="M6.8 9.2a2.6 2.6 0 003.7 0l2.3-2.3a2.6 2.6 0 00-3.7-3.7l-.8.8"/><path d="M9.2 6.8a2.6 2.6 0 00-3.7 0L3.2 9.1a2.6 2.6 0 003.7 3.7l.8-.8"/>',
    copy: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M11 5V3.8A1.3 1.3 0 009.7 2.5H3.8a1.3 1.3 0 00-1.3 1.3v5.9A1.3 1.3 0 003.8 11H5"/>',
    chevron: '<path d="M4 6l4 4 4-4"/>',
    check: '<path d="M3 8.5l3 3 7-7"/>',
    rows: '<rect x="2" y="2.8" width="12" height="4.2" rx="1.2"/><rect x="2" y="9" width="12" height="4.2" rx="1.2"/>',
    columns: '<rect x="2.3" y="2.5" width="3" height="11" rx="1"/><rect x="6.5" y="2.5" width="3" height="11" rx="1"/><rect x="10.7" y="2.5" width="3" height="11" rx="1"/>',
    'panel-below': '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 9.5h12"/>',
    'panel-side': '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M10 2.5v11"/>',
    sliders: '<path d="M2 5h6.5M12 5h2M2 11h2M7.5 11H14"/><circle cx="10.2" cy="5" r="1.7"/><circle cx="5.7" cy="11" r="1.7"/>',
    palette: '<path d="M8 2a6 6 0 100 12c1.1 0 1.5-.8 1.2-1.6-.4-1 .2-2 1.3-2h1.6c1.1 0 1.9-.8 1.9-2C14 4.7 11.4 2 8 2z"/><path d="M5 8.4v.1M6 5.4v.1M9.3 4.6v.1M11.5 6.8v.1"/>',
    tools: '<path d="M10.2 2.6a3.5 3.5 0 00-3.9 4.8L2.6 11.1a1.6 1.6 0 002.3 2.3l3.7-3.7a3.5 3.5 0 004.8-3.9l-2 2-2-.6-.6-2z"/>',
    refresh: '<path d="M13 8a5 5 0 11-1.6-3.7M13 2.5v2.8h-2.8"/>',
    star: '<path d="M8 1.9l1.85 3.85 4.2.56-3.08 2.92.76 4.18L8 11.39l-3.73 2.02.76-4.18L1.95 6.31l4.2-.56z"/>',
    phone: '<rect x="4" y="1.5" width="8" height="13" rx="1.8"/><path d="M7 12.3h2"/>',
    chat: '<path d="M2 3.5h12v7.5H7.5L4.5 13.5V11H2z"/>',
    scale: '<path d="M8 2.5v11M5 13.5h6M3 4.5h10M3 4.5L1.3 9h3.4zM13 4.5L11.3 9h3.4z"/>',
    mail: '<rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.5"/><path d="M2.2 4.4L8 8.8l5.8-4.4"/>',
    bus: '<rect x="2.5" y="2.5" width="11" height="9.5" rx="1.8"/><path d="M2.5 7.8h11M8 2.5v5.3M4.5 12v1.6M11.5 12v1.6M5 10v.1M11 10v.1"/>',
    ball: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2v12M3.9 3.6c2.4 2.4 2.4 6.4 0 8.8M12.1 3.6c-2.4 2.4-2.4 6.4 0 8.8"/>',
    out: '<path d="M6.5 3.5H4A1.5 1.5 0 002.5 5v7A1.5 1.5 0 004 13.5h7a1.5 1.5 0 001.5-1.5V9.5M9.5 2.5h4v4M13.3 2.7L7.5 8.5"/>',
    people: '<circle cx="6" cy="5.3" r="2.4"/><path d="M1.8 13c.2-2.5 1.9-4 4.2-4s4 1.5 4.2 4M10.4 3.2a2.4 2.4 0 010 4.3M11.6 9.3c1.5.5 2.4 1.8 2.6 3.7"/>',
    target: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2.5"/>',
    edit: '<path d="M10.5 2.5l3 3-8 8H2.5v-3z"/>',
  };
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
}

/* -------------------------------------------------------------------- search */

function searchCourses(query, limit = 25) {
  const q = fold(query).trim();
  if (!q) return [];
  const compact = q.replace(/\s+/g, '');
  const tokens = q.split(/\s+/);
  const hits = [];
  for (const c of App.idx.courses) {
    let score = 0;
    if (c.foldCode === compact) score = 1000;
    else if (c.foldCode.startsWith(compact)) score = 800 - (c.foldCode.length - compact.length);
    else {
      let ok = true, s = 0;
      for (const t of tokens) {
        if (c.foldCode.includes(t)) { s += 50; continue; }
        const ti = c.foldTitle.indexOf(t);
        if (ti === 0 || (ti > 0 && /\s/.test(c.foldTitle[ti - 1]))) { s += 60; continue; }
        if (ti > 0) { s += 28; continue; }
        if (c.foldPeople.includes(t)) { s += 22; continue; }
        ok = false; break;
      }
      if (ok) score = s;
    }
    if (score > 0) hits.push({ c, score });
  }
  hits.sort((a, b) => b.score - a.score || naturalKey(a.c.code).localeCompare(naturalKey(b.c.code)));
  return hits.slice(0, limit).map((h) => h.c);
}

function renderSearchResults() {
  const box = $('#search-results');
  const q = $('#search').value;
  $('#search').parentElement.classList.toggle('filled', !!q);
  if (!q.trim()) { box.hidden = true; box.innerHTML = ''; return; }
  const results = searchCourses(q);
  App.results = results;
  if (!results.length) {
    box.innerHTML = `<p class="res-empty">Nothing matches “${esc(q)}” in ${esc(App.idx.name)}.</p>`;
  } else {
    const taken = takenCourses();
    box.innerHTML = results.map((c, i) => {
      const added = !!entry(c.code);
      const prev = !added && taken.get(c.code);
      return `<button type="button" class="res${i === (App.resultIndex || 0) ? ' active' : ''}" data-code="${esc(c.code)}">
        <span class="res-code">${esc(c.code)}</span>
        <span class="res-title">${esc(c.title)}</span>
        <span class="res-tag${added ? ' added' : prev ? ' taken' : ''}"${prev ? ` title="${esc(takenNote(prev))}"` : ''}>${added ? 'Added' : prev ? 'Taken' : (c.credits !== null ? esc(creditText(c.credits, ectsOf(c.code))) : 'Add')}</span>
      </button>`;
    }).join('');
  }
  box.hidden = false;
}

function closeSearch() {
  $('#search-results').hidden = true;
  App.resultIndex = 0;
}

function pickResult(code) {
  if (entry(code)) removeCourse(code); else addCourse(code);
  $('#search').value = '';
  $('#search').parentElement.classList.remove('filled');
  closeSearch();
  if (!matchMedia('(pointer: coarse)').matches) $('#search').focus();
}

/* ------------------------------------------------------------- catalog view */

/* Courses, grouped the way Sabancı groups them: [key, label, menu line]. Lists come from the degree pages
   (data/programs), topics from course titles. */
const CAT_GROUPS = [
  ['all', 'All courses', 'Everything offered this term'],
  ['uni', 'University courses', 'The common courses in every degree'],
  ['programme', 'By programme', 'Required, core, area and free electives'],
  ['minors', 'Minors', 'What each minor is made of'],
  ['faculty', 'Faculty courses', 'The FENS, FASS and SBS pools'],
  ['science', 'Engineering & science', 'Courses with engineering or basic science ECTS'],
  ['topics', 'Topics', 'From machine learning to film'],
  ['favs', 'Favourites', 'The ones you starred'],
];
const TOPICS = [
  ['ai', 'AI and machine learning', /machine learning|artificial intelligence|deep learning|neural net|computer vision|natural language proc|data mining|reinforcement/i],
  ['code', 'Programming and software', /programming|software|algorithm|operating system|database|cyber|cryptograph/i],
  ['data', 'Data and statistics', /statistic|data (science|analy|visual)|probability|analytics|stochastic|econometric/i],
  ['money', 'Finance and economics', /financ|econom|accounting|invest|banking|monetary/i],
  ['biz', 'Business and start-ups', /entrepren|marketing|management|strateg|negotiat|leadership|start-?up|supply chain/i],
  ['green', 'Energy and environment', /\benergy\b(?!-)|environment|sustainab|climate|renewable|batter(y|ies)|solar|ecology/i],
  ['health', 'Biology and health', /biolog|genetic|health|medic|cancer|immun|neuro(?!-?fuzzy)|protein/i],
  ['robots', 'Robots, chips and devices', /robot|mechatronic|embedded|circuit|vlsi|semiconductor|sensor|control system|microprocessor/i],
  ['art', 'Art and design', /design studio|graphic|drawing|painting|sculpt|photograph|visual|\bart\b|typograph|animation/i],
  ['film', 'Film, music and books', /film|cinema|music|literature(?! survey)|novel|theat|poetry|\bopera\b|fiction/i],
  ['past', 'History and culture', /histor|ottoman|archaeolog|civiliz|cultural|heritage|anthropolog/i],
  ['mind', 'Mind and behaviour', /psycholog|cognit|behavio|emotion|personality|perception|\bmind\b/i],
  ['state', 'Politics, law and society', /politic|\blaw\b|democra|foreign policy|conflict|gender|migration|sociolog|human rights|international relations/i],
  ['lang', 'Languages', /arabic|persian|turkish language|\benglish\b|german|spanish|french|russian|chinese/i],
];
const isFav = (code) => (store.favs || []).includes(code);
function toggleFav(code) {
  store.favs = isFav(code) ? store.favs.filter((c) => c !== code) : [...(store.favs || []), code];
  save();
}
const favBtn = (code) => `<button type="button" class="fav-btn" data-fav="${esc(code)}" aria-pressed="${isFav(code)}" title="${isFav(code) ? 'Remove from favourites' : 'Add to favourites'}" aria-label="${isFav(code) ? 'Remove' : 'Add'} ${esc(code)} ${isFav(code) ? 'from' : 'to'} favourites">${icon('star')}</button>`;

/** A programme's requirements for browsing: null while its file loads (the page redraws when it's in), false when there's none. */
function browseProgram(code) {
  const cache = App.browse || (App.browse = {});
  if (cache[code] === undefined) {
    cache[code] = null;
    const plan = planState();
    const entryTerm = code === plan.program ? plan.entry : code === plan.program2 ? plan.entry2 : null;
    loadRequirements(code, entryTerm).then((r) => { cache[code] = r || false; if (['courses', 'programmes'].includes(store.view)) render(); });
  }
  return cache[code];
}
const majorPrograms = () => (App.programs || []).filter((p) => !isMinor(p.code) && !isDM(p.code));
const minorList = () => (App.programs || []).filter((p) => isMinor(p.code)).sort((a, b) => minorLabel(a.name).localeCompare(minorLabel(b.name)));
/** The student's own programme when the plan has one: its lists are the ones that apply to them. */
const homeProgram = () => planState().program || (majorPrograms()[0] || {}).code;
const catProgram = () => (majorPrograms().some((p) => p.code === App.catProgram) ? App.catProgram : homeProgram());

/** What the chosen group holds: { codes: Set or null for "everything", subs: [[key, label, codes]], note, loading, ects }. */
function catGroupSet() {
  const group = App.catGroup || 'all';
  const kindSet = (r, kind) => new Set((r.groups || []).filter((g) => g.kind === kind).flatMap((g) => flatCourseCodes(g.courses)));
  const union = (subs) => new Set(subs.flatMap(([, , codes]) => [...codes]));
  const pick = (subs, rest = {}) => ({ subs, codes: (subs.find(([k]) => k === App.catSub) || [null, null, union(subs)])[2], ...rest });
  if (group === 'favs') return { codes: new Set(store.favs || []) };
  if (group === 'topics') {
    const subs = TOPICS.map(([k, label, re]) => [k, label, new Set(App.idx.courses.filter((c) => re.test(c.title || '')).map((c) => c.code))]).filter((x) => x[2].size);
    return pick(subs, { note: 'Picked out by course title, so a topic can miss a course or two.' });
  }
  if (group === 'science') {
    if (!App.infoAll && !App.info) return { loading: true };
    const having = (key) => new Set(App.idx.courses.filter((c) => ((courseInfo(c.code) || {})[key] || 0) > 0).map((c) => c.code));
    return pick([['eng', 'Engineering', having('eng')], ['bs', 'Basic science', having('bs')]],
      { ects: true, note: 'Engineering programmes ask for a number of engineering and basic science ECTS on top of the course lists. These are the courses that carry some.' });
  }
  if (!['uni', 'faculty', 'programme', 'minors'].includes(group)) return { codes: null };
  if (!(App.programs || []).length) return { loading: App.programs === undefined, codes: new Set() };
  if (group === 'minors') {
    const m = minorList().find((x) => x.code === App.catMinor);
    if (!m) return { cards: true, codes: new Set() };
    const r = browseProgram(m.code);
    if (!r) return { loading: r === null, codes: new Set() };
    return pick(r.groups.filter((g) => (g.courses || []).length).map((g, i) => [`g${i}`, g.name.replace(/ Courses$/i, ''), new Set(flatCourseCodes(g.courses))]), { program: r });
  }
  const r = browseProgram(group === 'programme' ? catProgram() : homeProgram());
  if (!r) return { loading: r === null, codes: new Set() };
  const all = [...new Set(r.groups.flatMap((g) => flatCourseCodes(g.courses)))];
  if (group === 'uni') return { codes: kindSet(r, 'university'), note: 'Most are first-year courses everyone takes; for the HUM ones you choose. Your programme\'s own page in Programmes says how many you need.' };
  if (group === 'faculty') {
    const schools = (App.ruleDefs || {}).schools || {};
    const pool = [...kindSet(r, 'faculty')];
    const of = (f) => new Set(pool.filter((c) => (schools[f] || []).includes(c.split(' ')[0])));
    return pick(['FENS', 'FASS', 'SBS'].map((f) => [f, f, of(f)]), { note: 'Every degree asks for a few courses from these pools. The mix depends on your faculty: see Programmes.' });
  }
  const labels = { required: 'Required', core: 'Core electives', area: 'Area electives', free: 'Free electives' };
  return pick(Object.entries(labels).map(([k, label]) => [k, label, kindSet(r, k)]).filter((x) => x[2].size), { program: r, size: all.length });
}

function renderCatalogHead(set) {
  const group = App.catGroup || 'all';
  const here = (codes) => [...codes].filter((c) => App.idx.byCode.has(c)).length;
  const chip = (key, text, n) => `<button type="button" class="chip-btn" data-cat-sub="${esc(key)}" aria-pressed="${(App.catSub || '') === key}">${esc(text)} <small>${n}</small></button>`;
  let picker = '';
  if (group === 'programme') {
    picker = `<select class="select" id="cat-program" aria-label="Programme">${majorPrograms().map((p) => `<option value="${esc(p.code)}"${p.code === catProgram() ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`;
  } else if (group === 'minors' && !set.cards) {
    picker = `<select class="select" id="cat-minor" aria-label="Minor"><option value="">All minors</option>${minorList().map((p) => `<option value="${esc(p.code)}"${p.code === App.catMinor ? ' selected' : ''}>${esc(minorLabel(p.name))}</option>`).join('')}</select>`;
  }
  const p = set.program;
  const line = p ? `${creditText(p.totalCredits ?? null, p.totalEcts) || ''}${p.entry && p.entry !== 'any' ? `${p.totalCredits ? ', ' : ''}for students entering in ${termLabel(p.entry)}` : ''}` : set.note;
  $('#cat-head').innerHTML = group === 'all' ? '' : `
    ${picker ? `<div class="page-head">${picker}${p ? `<button type="button" class="btn quiet small" data-see-program="${esc(p.code)}">Full requirements</button>` : ''}</div>` : ''}
    ${line ? `<p class="cat-sub page-note">${esc(line)}</p>` : ''}
    ${set.subs && set.subs.length > 1 ? `<div class="cat-chips">${group === 'topics' ? '' : chip('', 'All', here(new Set(set.subs.flatMap((x) => [...x[2]]))))}${set.subs.map(([k, t, codes]) => chip(k, t, here(codes))).join('')}</div>` : ''}`;
}

function minorCards() {
  return `<div class="minor-grid">${minorList().map((m) => `<button type="button" class="minor-card" data-cat-minor="${esc(m.code)}"><b>${esc(minorLabel(m.name))}</b>
    ${planState().minors.some((x) => x.code === m.code) ? '<small>In your plan</small>' : ''}</button>`).join('')}</div>`;
}

function renderCatalog() {
  if (App.catGroup === 'topics' && !App.catSub) App.catSub = TOPICS[0][0];
  const set = catGroupSet();
  renderCatalogHead(set);
  App.catGrade = App.catGrade || new Set();
  if (catShows('grading') || App.catGrade.size) loadExtras();
  const group = App.catGroup || 'all';
  $('#cat-group').innerHTML = CAT_GROUPS.filter(([k]) => k !== 'favs').map(([k, l]) => `<option value="${k}"${k === group ? ' selected' : ''}>${esc(l)}</option>`).join('');
  $('#cat-group').hidden = group === 'favs';
  $('.filters.cat-filters').classList.toggle('only-group', !!set.cards);
  $('#cat-active').hidden = !!(set.cards || set.loading);
  if (set.cards || set.loading) { $('#catalog').innerHTML = set.cards ? minorCards() : '<p class="empty-note">Loading…</p>'; $('#cat-count').textContent = ''; return; }
  const q = $('#cat-search').value;
  const subj = $('#cat-subject').value;
  const level = App.catLevel || 'all';
  let list = q.trim() ? searchCourses(q, 400) : App.idx.courses;
  if (set.codes) list = list.filter((c) => set.codes.has(c.code));
  if (subj !== 'all') list = list.filter((c) => c.subj === subj);
  if (level !== 'all') list = list.filter((c) => c.level === ({ ug: 'UG', gr: 'GR', prep: 'PREP' })[level]);
  if ($('#cat-nopre').checked) list = list.filter((c) => courseInfo(c.code) && !requirementGroups(c.code).length);
  if (App.catGrade.size) list = list.filter((c) => gradePasses(c.code, App.catGrade));
  if ($('#cat-nottaken').checked) { const taken = takenCourses(); list = list.filter((c) => !taken.has(c.code)); }
  renderCatActive();
  App.catalogList = list;
  const shown = list.slice(0, App.catalogLimit);
  $('#cat-count').textContent = `${list.length} course${list.length === 1 ? '' : 's'}`;
  const off = set.codes ? [...set.codes].filter((c) => !App.idx.byCode.has(c) && (subj === 'all' || c.split(' ')[0] === subj)
    && (!q.trim() || fold(c).includes(fold(q.trim())))).sort((a, b) => naturalKey(a).localeCompare(naturalKey(b))) : [];
  if (off.length && App.catOff && !App.union) ensureUnion().then(() => { if (store.view === 'courses') renderCatalog(); });
  const facts = (code) => {
    const c = App.idx.byCode.get(code), i = courseInfo(code) || {};
    if (set.ects) return [i.eng ? `${i.eng} engineering` : '', i.bs ? `${i.bs} basic science` : ''].filter(Boolean).join(', ') + ' ECTS';
    return creditText(c ? c.credits : null, ectsOf(code));
  };
  $('#catalog').innerHTML = shown.map((c) => {
    const added = !!entry(c.code);
    const parts = c.components.map((cp) => `${cp.label || cp.code} ×${cp.sections.length}`).join(', ');
    const isOpen = App.catOpen === c.code;
    return `<div class="cat-item${isOpen ? ' open' : ''}" data-code="${esc(c.code)}">
      <div class="cat-top">
        <button class="cat-head" type="button" data-act="toggle" aria-expanded="${isOpen}">
          <span class="grow">
            <span class="cat-code">${esc(c.code)}</span> <span class="cat-title">${esc(c.title)}</span>
            <span class="cat-sub">${esc([catShows('credits') || set.ects ? facts(c.code) : '', catShows('parts') ? parts : '', catShows('people') ? c.instructors.slice(0, 2).join(', ') : ''].filter(Boolean).join(' · '))}</span>
          </span>
        </button>
        ${catShows('compare') ? `<button type="button" class="chip-btn cmp-pick" data-cmp-pick="${esc(c.code)}" aria-pressed="${pickedCourses().includes(c.code)}">Compare</button>` : ''}
        ${favBtn(c.code)}
        <button type="button" class="btn${added ? ' quiet' : ''}" data-act="add">${added ? 'Remove' : 'Add'}</button>
      </div>
      ${catShows('grading') ? listGrading(c.code) : ''}
      <div class="cat-body">${isOpen ? courseDetailHTML(c) : ''}</div>
    </div>`;
  }).join('') + (list.length > shown.length
    ? `<button class="btn" id="cat-more" type="button">Show ${Math.min(200, list.length - shown.length)} more</button>` : '')
    + (!list.length ? `<p class="empty-note">${App.catGroup === 'favs' && !(store.favs || []).length ? 'Nothing starred yet. The star beside any course keeps it here, whichever term you\'re looking at.'
      : off.length ? `None of these are offered in ${esc(App.idx.name)}.` : 'No course matches these filters.'}</p>` : '')
    + (off.length ? `<button type="button" class="btn quiet" id="cat-off" aria-expanded="${!!App.catOff}">${App.catOff ? 'Hide' : 'Show'} ${off.length} on this list not offered in ${esc(App.idx.name)}</button>
      ${App.catOff ? off.map((code) => `<div class="cat-item off"><div class="cat-top"><button type="button" class="cat-head" data-open-course="${esc(code)}"><span class="grow">
        <span class="cat-code">${esc(code)}</span> <span class="cat-title">${esc(((App.union && App.union.get(code)) || {}).title || '')}</span></span></button>${favBtn(code)}</div></div>`).join('') : ''}` : '');
}

/** Escapes text and turns course codes ("ACC 301", "MATH201") into buttons that open that course. */
function linkCodes(text) {
  return String(text).split(/(\b[A-Z]{2,5}\s?\d{3}[A-Z]?\b)/).map((part, i) => {
    if (i % 2 === 0) return esc(part);
    const code = part.replace(/^([A-Z]+)\s?/, '$1 ');
    return `<button type="button" class="req req-inline${App.idx.byCode.has(code) ? '' : ' req-off'}" data-course="${esc(code)}">${esc(part)}</button>`;
  }).join('');
}

function courseDetailHTML(course, { heading = false } = {}) {
  loadExtras();
  const info = courseInfo(course.code) || {};
  const meta = [];
  const creditMeta = creditText(course.credits, info.ects || ectsOf(course.code));
  if (creditMeta) meta.push(creditMeta);
  meta.push(({ GR: 'Graduate', UG: 'Undergraduate', PREP: 'Preparatory / language' })[course.level] || course.level);
  if (info.language) meta.push(info.language);

  const extras = [
    ['Prerequisite', info.prereq],
    ['Corequisite', info.coreq],
    ['Objectives', info.objectives],
    ['Textbook', info.textbook],
    ['Assessment', info.assessment],
  ].filter(([, v]) => v);

  const exams = (App.exams && App.exams.byCode.get(course.code)) || [];
  const examHTML = exams.length ? `<p class="detail-extra"><b>Final</b> ${exams.map((x) =>
    `${x.section && x.section !== '0' ? `${esc(x.section)}: ` : ''}${esc(fmtDate(x.date))}${x.start !== null && x.start !== undefined ? ` ${esc(hhmm(x.start))}` : ''}${x.place ? `, ${esc(x.place)}` : ''}`).join(' · ')}</p>` : '';

  const lectureish = course.lecture || course.components[0];
  const links = [`<a class="btn" href="${esc(catalogURL(course))}" target="_blank" rel="noopener">Course catalog</a>`];
  if (lectureish && lectureish.sections.length) {
    const groups = lectureish.sections.slice(0, 6);
    groups.forEach((s) => links.push(
      `<a class="btn" href="${esc(syllabusURL(course, lectureish, s.group))}" target="_blank" rel="noopener">Syllabus ${esc(s.group)}</a>`));
  }

  return `
    ${heading ? `<div class="detail-head"><span class="cat-code">${esc(course.code)}</span> <span class="cat-title">${esc(course.title)}</span></div>` : ''}
    <p class="detail-meta">${esc(meta.join(' · '))}</p>
    ${info.desc ? `<p class="detail-desc">${esc(info.desc)}</p>`
      : '<p class="detail-desc muted">No description saved for this term yet — the syllabus and catalog pages below have it.</p>'}
    ${offeringHistory(course.code) ? `<p class="detail-extra"><b>Offered</b> ${esc(offeringHistory(course.code))}</p>` : ''}
    ${examHTML}
    ${extras.map(([label, value]) => `<p class="detail-extra"><b>${esc(label)}</b> ${/^(Prerequisite|Corequisite)$/.test(label) ? linkCodes(value) : esc(value)}</p>`).join('')}
    ${gradingHTML(course)}
    ${prereqGraphSVG(course.code)}
    ${workloadHTML(course)}
    <div class="detail-links">${links.join('')}</div>
    ${App.seats || LIVE_SEATS ? `<p class="seat-note">${esc(seatsStamp())}${LIVE_SEATS ? ' <button type="button" class="btn quiet" id="seats-refresh">Refresh seats</button>' : ''}</p>` : ''}
    ${LIVE_SEATS && alertState().topic && Object.keys(alertState().items).length ? `<p class="seat-note muted">Phone alerts: install the ntfy app and subscribe to <a href="https://ntfy.sh/${esc(alertState().topic)}" target="_blank" rel="noopener">ntfy.sh/${esc(alertState().topic)}</a>. Anyone with this link can read your alerts, so keep it private.</p>` : ''}
    ${course.components.map((comp) => `
    <table class="sec-table">
      <caption>${esc(comp.label || 'Sections')} — ${esc(comp.code)}</caption>
      <tr><th>Section</th><th>When</th><th>Where</th><th>Instructor</th><th>CRN</th>${App.seats || LIVE_SEATS ? '<th>Seats</th>' : ''}<th></th>${LIVE_SEATS ? '<th></th>' : ''}</tr>
      ${comp.sections.map((s) => `<tr>
        <td>${esc(s.group)}</td>
        <td>${s.meetings.length ? s.meetings.map((m) => `${DAYS[m.day]} ${hhmm(m.start)}–${hhmm(m.end)}`).join('<br>') : '<span class="muted">TBA</span>'}</td>
        <td class="muted">${s.meetings.map((m) => esc(m.place)).filter(Boolean).join('<br>') || '—'}</td>
        <td class="muted">${s.people.length ? `<span title="${esc(s.people.join(', '))}">${esc(s.people[0])}</span>` : '—'}</td>
        <td><a href="${esc(bannerURL(s.crn))}" target="_blank" rel="noopener">${esc(s.crn)}</a></td>
        ${App.seats || LIVE_SEATS ? `<td>${seatBadge(s.crn) || '<span class="muted">—</span>'}</td>` : ''}
        <td><a href="${esc(syllabusURL(course, comp, s.group))}" target="_blank" rel="noopener">syllabus</a></td>
        ${LIVE_SEATS && !course.offTerm ? `<td><button type="button" class="btn quiet alert-btn${isWatched(s.crn) ? ' on' : ''}" data-alert="${esc(s.crn)}" data-label="${esc(`${course.code} ${s.group}`)}" title="Get a notification when a seat opens">${isWatched(s.crn) ? 'Alert on' : 'Notify me'}</button></td>` : ''}
      </tr>`).join('')}
    </table>`).join('')}
    ${seatHistoryHTML(course)}`;
}

/** ECTS for a course from whatever we have: course info, programme table, transcript. */
function ectsOf(code) {
  const info = courseInfo(code);
  if (info && info.ects) return info.ects;
  const program = currentProgram();
  if (program && program.credits && program.credits[code] && program.credits[code][0]) return program.credits[code][0];   // [ECTS, SU]
  const planned = store.plan && (store.plan.terms || []).flatMap((t) => t.courses).find((c) => c.code === code && c.ects);
  return planned ? planned.ects : null;
}

/**
 * Weekly hours: contact time per component comes straight from the schedule; the total comes
 * from ECTS (1 ECTS = 25–30 hours of work over a ~14-week term), and the rest is self-study.
 */
function workloadOf(course) {
  const parts = course.components.map((comp) => {
    const minutes = comp.sections.map((s) => s.meetings.reduce((n, m) => n + (m.end - m.start + 10), 0)).filter((n) => n > 0);
    if (!minutes.length) return null;
    minutes.sort((a, b) => a - b);
    const typical = minutes[Math.floor(minutes.length / 2)];
    return { label: comp.label || comp.code, hours: Math.round(typical / 60 * 2) / 2 };
  }).filter(Boolean);
  const contact = parts.reduce((n, p) => n + p.hours, 0);
  const ects = ectsOf(course.code);
  const total = ects ? { low: Math.round(ects * 25 / 14), high: Math.round(ects * 30 / 14) } : null;
  return { parts, contact, ects, total, study: total ? { low: Math.max(0, total.low - contact), high: Math.max(0, total.high - contact) } : null };
}

function workloadHTML(course) {
  const w = workloadOf(course);
  if (!w.parts.length) return '';
  const max = Math.max(w.total ? w.total.high : 0, w.contact, 1);
  const palette = ['c0', 'c2', 'c1', 'c4', 'c5'];
  const segments = w.parts.map((p, i) => `<span class="wl-seg ${palette[i % palette.length]}" style="width:${(p.hours / max) * 100}%" title="${esc(p.label)}: ${p.hours} h"></span>`).join('')
    + (w.study ? `<span class="wl-seg study" style="width:${(((w.study.low + w.study.high) / 2) / max) * 100}%" title="Self-study"></span>` : '');
  return `<div class="workload">
    <h3>Weekly workload</h3>
    <div class="wl-bar">${segments}</div>
    <p class="wl-legend">${w.parts.map((p, i) => `<span><i class="${palette[i % palette.length]}"></i>${esc(p.label)} ${p.hours} h</span>`).join('')}
      ${w.study ? `<span><i class="study"></i>self-study ≈ ${w.study.low}–${w.study.high} h</span>` : ''}</p>
    <p class="cat-sub">${w.total ? `≈ ${w.total.low}–${w.total.high} hours a week in total, from ${esc(w.ects)} ECTS (25–30 hours each over the term).`
      : 'Class hours come from the schedule; the self-study estimate appears once the ECTS value is known.'}</p>
  </div>`;
}

/* ------------------------------------------------------ prerequisite graph */

/** Two levels of prerequisites on the left, the course in the middle, what it opens on the right. */
function prereqGraphSVG(code) {
  const groups = requirementGroups(code);
  const opens = unlockedBy(code);
  if (!groups.length && !opens.length) return '';
  const back1 = [];
  groups.forEach((group, gi) => group.forEach((c) => back1.push({ code: c, group: gi, alt: group.length > 1 })));
  const back2 = [];
  const edges = [];
  back1.forEach((node) => {
    requirementGroups(node.code).forEach((group) => group.forEach((c) => {
      if (!back2.some((n) => n.code === c)) back2.push({ code: c });
      edges.push([c, node.code]);
    }));
    edges.push([node.code, code]);
  });
  const GRAPH_MAX = 12;
  const shownOpens = opens.slice(0, GRAPH_MAX);
  shownOpens.forEach((c) => edges.push([code, c]));
  const columns = [back2, back1, [{ code, center: true }], shownOpens.map((c) => ({ code: c }))].filter((col) => col.length);
  const colW = 126, rowH = 34, nodeW = 96, nodeH = 26, pad = 12;
  const height = Math.max(...columns.map((c) => c.length)) * rowH + pad * 2;
  const width = columns.length * colW;
  const pos = new Map();
  columns.forEach((col, ci) => {
    const offset = (height - col.length * rowH) / 2;
    col.forEach((node, ri) => pos.set(`${ci}:${node.code}`, { x: ci * colW + (colW - nodeW) / 2, y: offset + ri * rowH + (rowH - nodeH) / 2, node, ci }));
  });
  const find = (c, preferCol) => [...pos.values()].filter((p) => p.node.code === c).sort((a, b) => Math.abs(a.ci - preferCol) - Math.abs(b.ci - preferCol))[0];
  const paths = edges.map(([from, to]) => {
    const b = find(to, 99);
    const a = b ? find(from, b.ci - 1) : null;
    if (!a || !b || a.ci >= b.ci) return '';
    const x1 = a.x + nodeW, y1 = a.y + nodeH / 2, x2 = b.x, y2 = b.y + nodeH / 2;
    const mx = (x1 + x2) / 2;
    return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" class="pg-edge"/>`;
  }).join('');
  const nodes = [...pos.values()].map(({ x, y, node }) => {
    const known = App.idx.byCode.has(node.code) || (App.union && App.union.has(node.code));
    const offered = App.idx.byCode.has(node.code);
    return `<g class="pg-node${node.center ? ' center' : ''}${known ? '' : ' off'}${known && !offered ? ' offterm' : ''}${node.alt ? ' alt' : ''}" data-course="${esc(node.code)}" tabindex="0" role="button">
      <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="8"/>
      <text x="${x + nodeW / 2}" y="${y + nodeH / 2 + 4}" text-anchor="middle">${esc(node.code)}</text></g>`;
  }).join('');
  const heads = [back2.length ? 'Before that' : null, back1.length ? 'Needs first' : null, 'This course', opens.length ? 'Opens up' : null].filter(Boolean);
  return `<div class="pg-wrap"><svg class="pg" viewBox="0 0 ${width} ${height + 18}" style="max-width:${width}px" role="img" aria-label="Prerequisites of ${esc(code)}">
    ${heads.map((h, i) => `<text x="${i * colW + colW / 2}" y="12" text-anchor="middle" class="pg-head">${h}</text>`).join('')}
    <g transform="translate(0,18)">${paths}${nodes}</g></svg>
    ${back1.some((n) => n.alt) ? '<p class="cat-sub">Outlined boxes are alternatives — one of them is enough.</p>' : ''}
    ${opens.length > GRAPH_MAX ? `<h3 class="side-head">All ${opens.length} courses it opens</h3><p class="req-opens">${opens.map((c) =>
      `<button type="button" class="req${App.idx.byCode.has(c) ? '' : ' req-off'}" data-course="${esc(c)}">${esc(c)}</button>`).join(' ')}</p>` : ''}</div>`;
}

/** A course known from the catalog (offered in some other term) but not in this term's schedule. */
function catalogCourse(code) {
  const u = App.union && App.union.get(code);
  if (!u) return null;
  const [subj, num] = code.split(' ');
  return { code, subj, num, title: u.title || '', credits: u.credits ?? null, level: levelOf(num),
    components: [], lecture: null, offTerm: true };
}

function openCourseDialog(code, { keepPolling = false } = {}) {
  let course = App.idx.byCode.get(code);
  if (!course && !App.union) { ensureUnion().then(() => openCourseDialog(code)); return; }
  if (!course) course = catalogCourse(code);
  if (!course) return;
  if (!App.union) ensureUnion().then(() => { if ($('#dlg-course').open) openCourseDialog(code, { keepPolling: true }); });
  const added = !!entry(code);
  $('#course-dlg-title').textContent = `${course.code} ${course.title}`;
  // seats refresh in the background: lists you opened stay open
  const open = $('#dlg-course').open && $('#course-add').dataset.code === code ? $$('#course-body details').map((d) => d.open) : [];
  $('#course-body').innerHTML = (course.offTerm ? `<p class="course-note muted">Not offered in ${esc(App.idx.name)} — this is its catalog entry.</p>` : '') + courseDetailHTML(course);
  if (open.length) $$('#course-body details').forEach((d, i) => { if (open.length > i) d.open = open[i]; });
  $('#course-add').textContent = course.offTerm ? `Not offered in ${App.idx.name}` : added ? 'Remove from timetable' : 'Add to timetable';
  $('#course-add').disabled = !!course.offTerm;
  $('#course-add').dataset.code = code;
  $('#course-fav').innerHTML = favBtn(course.code);
  if (!$('#dlg-course').open) $('#dlg-course').showModal();
  if (LIVE_SEATS && !keepPolling && !course.offTerm) startSeatsPolling(code, course);
}

/* ------------------------------------------------------------- degree plan */

const SEASON = { '01': 'Fall', '02': 'Spring', '03': 'Summer' };
const GRADE_POINTS = { A: 4, 'A-': 3.7, 'B+': 3.3, B: 3, 'B-': 2.7, 'C+': 2.3, C: 2, 'C-': 1.7, 'D+': 1.3, D: 1, F: 0, NA: 0 };
const GRADE_OPTIONS = ['', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F', 'S', 'U', 'P', 'W', 'NA', 'T', 'I'];
const PASSING = new Set(['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'S', 'T', 'P', 'SL', 'EL']);

const termLabel = (id) => `${SEASON[id.slice(4)] || id.slice(4)} ${id.slice(0, 4)}-${Number(id.slice(0, 4)) + 1}`;

function nextTerm(id) {
  const year = Number(id.slice(0, 4));
  const part = id.slice(4);
  if (part === '01') return `${year}02`;
  return `${year + 1}01`;
}

function planState() {
  const plan = store.plan || (store.plan = { program: null, terms: [] });
  if (!plan.terms) plan.terms = [];
  if (!Array.isArray(plan.minors)) plan.minors = [];     // [{ code: 'PHIL-MINOR', entry: '202601' }]
  if (plan.sem) {                       // migrate the old year/semester grid
    const base = Number((App.index?.terms?.[0]?.code || '202601').slice(0, 4)) - (plan.years || 4) + 1;
    Object.entries(plan.sem).forEach(([key, codes]) => {
      if (!codes || !codes.length) return;
      const year = base + Number(key[0]) - 1;
      const id = `${year}${{ F: '01', S: '02', U: '03' }[key.slice(-1)] || '01'}`;
      const term = plan.terms.find((t) => t.id === id) || { id, courses: [] };
      codes.forEach((code) => { if (!term.courses.some((c) => c.code === code)) term.courses.push({ code }); });
      if (!plan.terms.includes(term)) plan.terms.push(term);
    });
    delete plan.sem;
    delete plan.years;
    delete plan.summers;
  }
  plan.terms.sort((a, b) => a.id.localeCompare(b.id));
  return plan;
}

const planTerm = (id) => planState().terms.find((t) => t.id === id);

/** Every course in the archive (data/catalog.json), for planning and offering history. */
async function loadCatalog() {
  if (App.catalog) return App.catalog;
  let raw = window.SUMODS_DATA ? window.SUMODS_DATA.catalog : null;
  if (!raw && !window.SUMODS_DATA) raw = await fetchJSON('data/catalog.json').catch(() => null);
  App.catalog = raw;
  return raw;
}

async function ensureUnion() {
  if (App.union) return App.union;
  const union = new Map();
  const catalog = await loadCatalog();
  if (catalog) {
    for (const [code, c] of Object.entries(catalog.courses)) {
      union.set(code, { code, title: c.title, credits: c.credits ?? null, terms: new Set(c.terms) });
    }
  } else {
    for (const term of App.index.terms) {
      let raw;
      try {
        // eslint-disable-next-line no-await-in-loop
        raw = await loadTerm(term.code);
      } catch {
        continue;
      }
      for (const course of raw.courses) {
        const existing = union.get(course.code) || { code: course.code, title: course.title, credits: course.credits ?? null, terms: new Set() };
        existing.terms.add(term.code);
        union.set(course.code, existing);
      }
    }
  }
  for (const course of union.values()) {
    course.parts = new Set([...course.terms].map((t) => t.slice(4)));
    course.foldCode = fold(course.code.replace(/\s+/g, ''));
    course.foldTitle = fold(course.title || '');
  }
  App.union = union;
  return union;
}

/** "Every fall since 2018", "Spring 2021, Spring 2024" — from the archive. */
function offeringHistory(code) {
  const course = App.union && App.union.get(code);
  if (!course || !App.catalog) return '';
  const all = App.catalog.terms;
  const ran = [...course.terms].sort();
  const bySeason = { '01': [], '02': [], '03': [] };
  ran.forEach((t) => bySeason[t.slice(4)].push(t));
  const lines = [];
  for (const [part, terms] of Object.entries(bySeason)) {
    if (!terms.length) continue;
    const possible = all.filter((t) => t.slice(4) === part && t >= terms[0]);
    const label = SEASON[part];
    if (terms.length === possible.length && terms.length > 2) lines.push(`every ${label.toLowerCase()} since ${terms[0].slice(0, 4)}`);
    else lines.push(`${label} ${terms.map((t) => t.slice(2, 4)).join(', ')}`.replace(/(\d\d)/g, "'$1"));
  }
  return lines.join('; ');
}

function courseFacts(entryOrCode) {
  const item = typeof entryOrCode === 'string' ? { code: entryOrCode } : entryOrCode;
  const known = (App.union && App.union.get(item.code)) || {};
  return {
    code: item.code,
    title: item.title || known.title || '',
    credits: item.credits ?? known.credits ?? null,
    ects: item.ects ?? null,
    grade: item.grade || '',
    parts: known.parts || new Set(),
  };
}

function searchUnion(query, limit = 8) {
  const q = fold(query).trim();
  if (!q || !App.union) return [];
  const compact = q.replace(/\s+/g, '');
  const hits = [];
  for (const course of App.union.values()) {
    let score = 0;
    if (course.foldCode === compact) score = 100;
    else if (course.foldCode.startsWith(compact)) score = 80;
    else if (course.foldTitle.includes(q)) score = 40;
    if (score) hits.push({ course, score });
  }
  hits.sort((a, b) => b.score - a.score || naturalKey(a.course.code).localeCompare(naturalKey(b.course.code)));
  return hits.slice(0, limit).map((h) => h.course);
}

/** Courses that count as already taken when building the timetable of `term`: passed with a grade
 * in any term, or sitting ungraded in an earlier term of the plan — the term you're in now, when the
 * timetable is for the next one. A failing grade (F, W…) doesn't count, so a retake stays findable.
 * Map code -> { term, grade }; a later entry wins. */
function takenCourses(term = store.term) {
  const out = new Map();
  [...planState().terms].sort((a, b) => a.id.localeCompare(b.id)).forEach((t) => t.courses.forEach((c) => {
    if (c.grade ? FAILING_GRADES.includes(c.grade) : !(t.id < term)) return;
    out.set(c.code, { term: t.id, grade: c.grade || null });
  }));
  return out;
}

const takenNote = (info) => `${info.grade ? `Taken in ${termLabel(info.term)} (${info.grade})` : `Taking it in ${termLabel(info.term)}`}`;

function allPlanned() {
  return planState().terms.flatMap((term) => term.courses.map((c) => ({ ...courseFacts(c), term: term.id })));
}

function gpaOf(courses) {
  let points = 0;
  let credits = 0;
  for (const c of courses) {
    const value = GRADE_POINTS[c.grade];
    if (value === undefined || !c.credits) continue;
    points += value * c.credits;
    credits += c.credits;
  }
  return credits ? { gpa: points / credits, credits } : null;
}

const courseEcts = (c) => c.ects ?? ectsOf(c.code) ?? 0;
const earnedEcts = (courses) => courses
  .filter((c) => PASSING.has(c.grade))
  .reduce((n, c) => n + courseEcts(c), 0);

const earnedCredits = (courses) => courses
  .filter((c) => PASSING.has(c.grade) && c.credits)
  .reduce((n, c) => n + c.credits, 0);

function planIssues(termId, course) {
  const issues = [];
  const groups = requirementGroups(course.code);
  if (groups.length) {
    const before = new Set(planState().terms.filter((t) => t.id < termId).flatMap((t) => t.courses.map((c) => c.code)));
    const missing = groups.filter((group) => !group.some((req) => before.has(req)));
    if (missing.length) issues.push(`needs ${missing.map((g) => g.join(' or ')).join(', ')} first`);
  }
  const facts = courseFacts(course);
  if (facts.parts && facts.parts.size && !facts.parts.has(termId.slice(4))) {
    issues.push(`usually offered in ${[...facts.parts].map((p) => SEASON[p]).join('/')}`);
  }
  return issues;
}

/** All active majors' resolved requirement sets, in Plan order. Most call sites only care
 * about the first (primary) one; use activePrograms() for double-major-aware logic. */
const currentProgram = () => (App.requirements && App.requirements[0]) || null;
const activePrograms = () => App.requirements || [];
const minorPrograms = () => App.minorRequirements || [];
/** 'p1' / 'p2' are the main programme and the double major; 'm0', 'm1'… are the minors, in Plan order. */
const programForSlot = (slot) => (/^m\d+$/.test(slot) ? minorPrograms()[Number(slot.slice(1))] : activePrograms()[slot === 'p1' ? 0 : 1]);

async function refreshRequirements() {
  const plan = planState();
  if (store.prefs.programs && store.prefs.programs.length) {   // the registration panel's own old pick
    const [f, s] = store.prefs.programs;
    delete store.prefs.programs;
    if (!plan.program && !plan.program2 && !plan.regPrimary && !plan.regSecond) { plan.regPrimary = f || null; plan.regSecond = s || null; }
    save();
  }
  if (plan.program2 && !isDM(plan.program2)) {                // an older plan stored BSMAT; the double major is BSMAT-DM
    plan.program2 = dmCode(plan.program2);
    plan.entry2 = null;
    save();
  }
  if (plan.program2 && baseCode(plan.program2) === baseCode(plan.program)) { plan.program2 = null; save(); }
  const slots = [['program', 'entry'], ['program2', 'entry2']].filter(([p]) => plan[p]);
  const results = await Promise.all(slots.map(([p, e]) => loadRequirements(plan[p], plan[e])));
  slots.forEach(([p, e], i) => {
    const req = results[i];
    if (req && !plan[e] && req.entry !== 'any') plan[e] = req.entry;
  });
  App.requirements = results.filter(Boolean);
  // minors are kept apart from the majors: nothing that reads activePrograms() (registration days, day-one
  // courses) should ever treat them as a programme the student is enrolled in
  const minorResults = await Promise.all(plan.minors.map((m) => loadRequirements(m.code, m.entry)));
  plan.minors.forEach((m, i) => { if (minorResults[i] && !m.entry && minorResults[i].entry !== 'any') m.entry = minorResults[i].entry; });
  App.minorRequirements = minorResults.filter(Boolean);
  if (store.view === 'plan') renderPlanner();
  if (store.view === 'timetable') render();
}

/**
 * Assign planned courses to requirement areas in summary order. A course sits in the first
 * area that lists it and still has room; core electives beyond the core minimum spill into
 * area electives, and anything left over counts as a free elective.
 */
/** A "slot" in a group's course list is normally one required code; an array means any ONE
 * of those alternatives satisfies that same slot (see data/programs/overrides.json). */
const slotCodes = (slot) => (Array.isArray(slot) ? slot : [slot]);
const slotLabel = (slot) => (Array.isArray(slot) ? slot.join(' or ') : slot);
const flatCourseCodes = (list) => (list || []).flatMap(slotCodes);
const FAILING_GRADES = ['F', 'NA', 'W', 'U'];

function requirementProgress(program, planned = allPlanned()) {
  const creditMap = program.credits || {};
  const coreCodes = new Set((program.groups || []).filter((g) => g.kind === 'core').flatMap((g) => flatCourseCodes(g.courses)));
  const used = new Set();
  const creditsOf = (course, group) => course.credits ?? (creditMap[course.code] || [])[1] ?? group.creditsEach ?? 3;   // the page lists [ECTS, SU]
  const ectsOf = (course) => course.ects ?? (creditMap[course.code] || [])[0] ?? null;
  const passed = (course) => !(course.grade && FAILING_GRADES.includes(course.grade));

  const accepts = (group, course) => {
    if (flatCourseCodes(group.courses).includes(course.code)) return true;
    if (group.kind === 'area' && coreCodes.has(course.code)) return true;
    if (group.kind === 'free' || group.any) return true;
    if (group.match) {
      try { return new RegExp(`^${group.match}$`).test(course.code); } catch { return false; }
    }
    return false;
  };
  const full = (group, matches) => {
    const credits = matches.reduce((n, m) => n + m.credits, 0);
    const byCredits = group.credits ? credits >= group.credits : null;
    const byCount = group.minCourses || group.choose ? matches.length >= (group.minCourses || group.choose) : null;
    if (byCredits !== null && byCount !== null) return byCredits && byCount;
    if (byCredits !== null) return byCredits;
    if (byCount !== null) return byCount;
    return group.courses && matches.length >= group.courses.length;
  };
  const isSlotList = (group) => (group.courses || []).length
    && (group.kind === 'required' || group.kind === 'university') && !group.credits && !group.minCourses;

  const OVERLAY = new Set(['faculty', 'basicscience', 'engineering']);
  const groups = (program.groups || []).filter((g) => g.kind !== 'total');
  // "IE 405 and OPIM 410 are mutually exclusive": once one of a set is counted, the others count nowhere
  const exclusiveSets = groups.flatMap((g) => g.exclusive || []);
  const blocked = (course) => exclusiveSets.some((set) => set.includes(course.code) && set.some((o) => o !== course.code && used.has(o)));
  const defs = App.ruleDefs || {};
  const subject = (code) => String(code).split(' ')[0];
  const schoolOf = (code) => Object.keys(defs.schools || {}).find((k) => defs.schools[k].includes(subject(code))) || null;
  const areaOf = (code) => {
    if ((defs.pools || {}).FENS && defs.pools.FENS.includes(code)) return 'FENS';
    if ((defs.pools || {}).SBS && defs.pools.SBS.includes(code)) return 'SOM';
    return (defs.areas || {})[subject(code)] || null;
  };
  // which courses a rule talks about: a regex over the code, a list of codes, a faculty pool, or the school of its subject code
  const predicate = (rule) => {
    if (rule.codes) return (c) => rule.codes.includes(c.code);
    if (rule.pool) return (c) => ((defs.pools || {})[rule.pool] || []).includes(c.code);
    if (rule.school) { const list = [].concat(rule.school); return (c) => list.includes(schoolOf(c.code)); }
    let re;
    try { re = new RegExp(rule.match); } catch { return null; }
    return (c) => re.test(c.code);
  };
  const results = new Map();
  // `minCredits`: the rule is about credits, not a course count (EE core: 9 credits from EE 4xx courses);
  // `within: 'group'`: only courses that were assigned to this very group count towards it
  const ruleStatus = (group, assigned) => (group.rules || []).map((rule) => {
    if (rule.anyOf) {
      // "MATH 212, or MATH 201 + MATH 202": met when every course of one alternative is taken (planned: in the plan)
      const have = (list, onlyTaken) => list.every((code) => planned.some((c) => passed(c) && c.code === code && (!onlyTaken || c.grade)));
      return { ...rule, taken: Number(rule.anyOf.some((alt) => have(alt, true))), planned: rule.anyOf.some((alt) => have(alt, false)),
        met: rule.anyOf.some((alt) => have(alt, true)), codes: [...new Set(rule.anyOf.flat())].filter((code) => planned.some((c) => c.code === code)) };
    }
    const pool = rule.within === 'group' && assigned ? assigned : planned;
    if (rule.each) {
      // "at least one course from each of ACC, FIN, MGMT…": the subjects of the list, one course each
      const covered = rule.each.filter((sub) => pool.some((c) => passed(c) && subject(c.code) === sub));
      const takenSubs = rule.each.filter((sub) => pool.some((c) => passed(c) && c.grade && subject(c.code) === sub));
      return { ...rule, label: `${rule.label} — ${takenSubs.length}/${rule.each.length}${takenSubs.length < rule.each.length && covered.length >= takenSubs.length
        ? ` (missing ${rule.each.filter((x) => !takenSubs.includes(x)).join(', ')})` : ''}`,
        taken: takenSubs.length, planned: covered.length > 0, met: takenSubs.length === rule.each.length,
        codes: pool.filter((c) => passed(c) && rule.each.includes(subject(c.code))).map((c) => c.code) };
    }
    if (rule.distinct) {
      // "spread over at least 3 of the 8 areas"
      const rel = pool.filter((c) => passed(c) && areaOf(c.code));
      const all = new Set(rel.map((c) => areaOf(c.code)));
      const got = new Set(rel.filter((c) => c.grade).map((c) => areaOf(c.code)));
      return { ...rule, label: `${rule.label} — ${got.size}/${rule.min}${all.size > got.size ? ` (${all.size} with planned)` : ''}`,
        taken: got.size, planned: all.size > 0, met: got.size >= rule.min, codes: rel.map((c) => c.code) };
    }
    const test = predicate(rule);
    if (!test) return null;
    const hits = pool.filter((c) => passed(c) && test(c));
    const taken = hits.filter((c) => c.grade);
    const weigh = (list) => list.reduce((n, c) => n + (c.credits ?? creditsOf(c, group)), 0);
    if (rule.max !== undefined) {
      // "at most one of these": fine until more than that is in the plan
      return { ...rule, taken: taken.length, planned: hits.length > 0, met: hits.length > 0 && hits.length <= rule.max,
        bad: hits.length > rule.max, codes: hits.map((c) => c.code) };
    }
    if (rule.minCredits) {
      const have = Math.round(weigh(taken) * 10) / 10;
      const planCr = Math.round(weigh(hits) * 10) / 10;
      return { ...rule, label: `${rule.label} — ${have}/${rule.minCredits} cr`, taken: taken.length, planned: planCr > 0,
        met: have >= rule.minCredits, codes: hits.map((c) => c.code) };
    }
    const need = rule.min || 1;
    return { ...rule, label: need > 1 ? `${rule.label} — ${taken.length}/${need}` : rule.label, taken: taken.length, planned: hits.length,
      met: taken.length >= need, codes: hits.map((c) => c.code) };
  }).filter(Boolean);

  // Faculty Courses, Engineering and Basic Science sit on top of the other areas: a course
  // counted as a core elective can also be one of your faculty courses, and its engineering
  // ECTS count too. So they are measured over everything you take, not fed from leftovers.
  const overlay = (group) => {
    if (group.kind === 'faculty') {
      const listed = new Set(flatCourseCodes(group.courses));
      const matches = planned.filter((c) => passed(c) && (listed.size ? listed.has(c.code) : group.any))
        .map((c) => ({ ...c, credits: creditsOf(c, group), ects: ectsOf(c) }));
      return { matches, value: matches.length };
    }
    const key = group.kind === 'engineering' ? 'eng' : 'bs';
    const matches = planned.filter(passed).map((c) => ({ ...c, share: (courseInfo(c.code) || {})[key] || 0 }))
      .filter((c) => c.share > 0).map((c) => ({ ...c, credits: creditsOf(c, group), ects: ectsOf(c) }));
    return { matches, value: matches.reduce((n, m) => n + m.share, 0) };
  };
  const anyTagged = () => {
    const all = { ...((App.infoAll && App.infoAll.courses) || {}), ...((App.info && App.info.courses) || {}) };
    return Object.values(all).some((i) => i && (i.eng || i.bs));
  };

  for (const group of groups) {
    if (OVERLAY.has(group.kind)) continue;
    results.set(group, primary(group));
  }
  for (const group of groups) {
    if (!OVERLAY.has(group.kind)) continue;
    const { matches, value } = overlay(group);
    const doneTaken = (list) => list.filter((m) => m.grade);
    if (group.kind === 'faculty') {
      results.set(group, {
        group, matches, doneCredits: matches.reduce((n, m) => n + m.credits, 0), ects: 0,
        earned: earnedCredits(matches), target: null,
        targetCount: group.minCourses || group.choose || null, missing: [], rules: ruleStatus(group, matches),
        takenCount: doneTaken(matches).length,
      });
    } else {
      const target = group.ects || group.credits || null;
      const earnedShare = doneTaken(matches).reduce((n, m) => n + m.share, 0);
      results.set(group, {
        group: { ...group, untracked: group.untracked && !anyTagged() }, matches, doneCredits: value, ects: 0,
        earned: earnedShare, target, unit: group.ects ? 'ECTS' : 'cr', targetCount: null, missing: [], rules: [],
      });
    }
  }
  return groups.map((g) => results.get(g));

  function primary(group) {
    const matches = [];
    let missing = [];

    if (isSlotList(group)) {
      // one match per listed slot at most, alternatives inside a slot compete for the same slot
      const filledSlots = new Set();
      for (const slot of group.courses) {
        const codes = slotCodes(slot);
        const course = planned.find((c) => !used.has(c.code) && passed(c) && codes.includes(c.code) && !blocked(c));
        if (course) {
          matches.push({ ...course, credits: creditsOf(course, group), ects: ectsOf(course), slot });
          used.add(course.code);
          filledSlots.add(slot);
        }
      }
      missing = group.courses.filter((slot) => !filledSlots.has(slot)).map(slotLabel);
      if (group.pick) {
        // a pick-n set counts as n slots: once n of them are in, the rest are no longer "left"
        const inSet = (slot) => slotCodes(slot).every((c) => group.pick.codes.includes(c));
        const have = group.courses.filter((slot) => inSet(slot) && filledSlots.has(slot)).length;
        missing = group.courses.filter((slot) => !filledSlots.has(slot) && !inSet(slot)).map(slotLabel);
        if (have < group.pick.n) missing.push(`${group.pick.n - have} of ${group.pick.codes.join(' / ')}`);
      }
    } else {
      // credit/count/any/match-driven electives: listed courses first so they aren't crowded
      // out of their own area by overflow from other groups
      const listed = flatCourseCodes(group.courses);
      // a course one of this group's own conditions asks for (BSEE area: "at least 1 of CS 300, CS 401, … EE 48XXX") is placed
      // first, so it can't be pushed out to the free electives by other courses that already fill the group's credits
      const wanted = (course) => (group.rules || []).some((rule) => {
        if (rule.within !== 'group') return false;
        if (rule.each) return rule.each.includes(subject(course.code));
        const test = predicate(rule);
        return !!test && test(course);
      });
      const rank = (c) => (listed.includes(c.code) ? 1 : 0) + (wanted(c) ? 2 : 0);
      const ordered = planned.slice().sort((a, b) => rank(b) - rank(a));
      for (const course of ordered) {
        if (used.has(course.code) || !passed(course) || blocked(course) || !accepts(group, course) || full(group, matches)) continue;
        matches.push({ ...course, credits: creditsOf(course, group), ects: ectsOf(course) });
        used.add(course.code);
      }
    }

    const doneCredits = matches.reduce((n, m) => n + m.credits, 0);
    const ects = matches.reduce((n, m) => n + (m.ects || 0), 0);
    return {
      group,
      matches,
      doneCredits,
      ects,
      earned: earnedCredits(matches),
      target: group.credits || null,
      targetCount: group.minCourses || group.choose
        || (group.courses && !group.credits ? group.courses.length - (group.pick ? group.pick.codes.length - group.pick.n : 0) : null),
      missing,
      rules: ruleStatus(group, matches),
    };
  }
}

/** Required and core courses of the chosen programme — seniors may take these on day one. */
function seniorDayOneCodes() {
  const codes = new Set();
  for (const program of activePrograms()) {
    (program.groups || []).filter((g) => g.kind === 'required' || g.kind === 'core')
      .forEach((g) => flatCourseCodes(g.courses).forEach((c) => codes.add(c)));
  }
  return codes;
}

function termOptions(selected) {
  const plan = planState();
  const years = new Set();
  const thisYear = Number((App.index?.terms?.[0]?.code || `${new Date().getFullYear()}01`).slice(0, 4));
  for (let y = thisYear - 6; y <= thisYear + 3; y += 1) years.add(y);
  plan.terms.forEach((t) => years.add(Number(t.id.slice(0, 4))));
  const ids = [];
  [...years].sort().forEach((y) => ['01', '02', '03'].forEach((p) => ids.push(`${y}${p}`)));
  return ids.map((id) => `<option value="${id}"${id === selected ? ' selected' : ''}
    ${plan.terms.some((t) => t.id === id) ? ' disabled' : ''}>${esc(termLabel(id))}</option>`).join('');
}

function suggestedTermId() {
  const plan = planState();
  if (plan.terms.length) return nextTerm(plan.terms[plan.terms.length - 1].id);
  return App.index?.terms?.[0]?.code || '202601';
}

/** The double-major version of a programme's requirements (BSCS-DM), if it has been scraped. */
const isDM = (code) => /-DM$/.test(code || '');
/** A minor (PHIL-MINOR…). It sits below the main programme and the double major in the Plan, has no registration-day
 * priority of its own, and any number of them can be added. */
const isMinor = (code) => /-MINOR$/.test(code || '');
// A double major's code is the programme's plus -DM (BSCS -> BSCS-DM), except Industrial Engineering:
// BSMS, whose double major is BSIE-DM.
const DM_OF = { BSMS: 'BSIE-DM' };
const DM_BASE = Object.fromEntries(Object.entries(DM_OF).map(([base, dm]) => [dm, base]));
const baseCode = (code) => DM_BASE[code] || String(code || '').replace(/-DM$/, '');
const dmCode = (code) => {
  const dm = DM_OF[baseCode(code)] || `${baseCode(code)}-DM`;
  return (App.programs || []).some((p) => p.code === dm) ? dm : null;
};
const subjectOf = (code) => PROGRAM_SUBJECT[baseCode(code)];
const programForSubject = (subject) => Object.keys(PROGRAM_SUBJECT).find((k) => PROGRAM_SUBJECT[k] === subject);

/** `double`: list only the double-major (-DM) programmes, never the one that matches the main
 * programme. Otherwise list the normal programmes, never the one picked as the double major. */
/** "BUSINESS ANALYTICS MINOR UNDERGRADUATE PROGRAM (ANALY-MINOR)" -> "Business Analytics": the short name only. */
function minorLabel(name) {
  let t = String(name || '').replace(/\(\s*[A-Z0-9-]*-MINOR\s*\)\s*$/i, '').replace(/\(\s*previous name[^)]*\)/i, '')
    .replace(/undergraduate\s+program(me)?/i, '').replace(/\(\s*minor\s*\)/i, '').replace(/\bminor\b/gi, '')
    .replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').replace(/^[-–:\s]+|[-–:\s]+$/g, '');
  if (t && t === t.toUpperCase()) {
    t = t.toLowerCase().replace(/(^|[\s(&-])([a-zçğıöşü])/g, (m, a, b) => a + b.toUpperCase())
      .replace(/(?!^)\b(And|Of|The)\b/g, (w) => w.toLowerCase());
  }
  return t || String(name || '');
}

function programSelectOptions(selectedCode, excludeCode, double = false) {
  return ['<option value="">—</option>'].concat((App.programs || [])
    .filter((p) => !isMinor(p.code) && (double ? isDM(p.code) : !isDM(p.code)) && baseCode(p.code) !== baseCode(excludeCode))
    .map((p) => `<option value="${esc(p.code)}"${p.code === selectedCode ? ' selected' : ''}>${esc(double ? p.name.replace(/\s*\(Double Major\)$/i, '') : p.name)}${p.legacy || double ? '' : ` (${esc(p.code)})`}</option>`)).join('');
}

function entrySelectOptions(programCode, selectedEntry) {
  const listed = (App.programs || []).find((p) => p.code === programCode);
  if (!listed || listed.legacy) return '';
  return listed.entries.map((id) =>
    `<option value="${esc(id)}"${id === selectedEntry ? ' selected' : ''}>Entered ${esc(termLabel(id))}</option>`).join('');
}

/** One major's requirement grid, with each area expandable to show which of the student's
 * own courses filled it (and what it substituted for, when an override made a slot an
 * either/or). `slot` groups the requirement-progress rows under a stable id for the toggle. */
function reqAmounts({ group, target, unit, doneCredits, ects, matches, targetCount, withEarned }) {
  const r = (n) => Math.round(n * 10) / 10;
  const bits = [];
  if (target && unit === 'ECTS') bits.push(`${r(doneCredits)}/${target} ECTS${withEarned || ''}`);
  else {
    const su = target ? `${r(doneCredits)}/${target} SU${withEarned || ''}` : '';
    const e = group.ects ? (ects ? `${ects}/${group.ects} ECTS` : '') : (ects ? `${ects} ECTS` : '');
    const pair = [su, e].filter(Boolean).join(' | ');
    if (pair) bits.push(pair);
  }
  if (targetCount && (group.minCourses || !target)) bits.push(`${matches.length}/${targetCount} courses`);
  return bits.join(', ');
}

function requirementBlockHTML(program, slot) {
  const progress = requirementProgress(program);
  return `
    ${program.example ? '<p class="banner" style="margin-bottom:10px">Example programme data — replace data/programs.json with your own.</p>' : ''}
    ${program.totalCredits ? `<p class="cat-sub">${isMinor(program.code) ? 'The minor needs' : 'Graduation needs'} ${esc(creditText(program.totalCredits, program.totalEcts))}${program.entry && program.entry !== 'any' ? ` for students who entered in ${esc(termLabel(program.entry))}` : ''}.</p>` : ''}
    ${(program.notes || []).map((n) => `<p class="cat-sub">${esc(n)}</p>`).join('')}
    <div class="req-grid">${progress.map(({ group, matches, doneCredits, earned: got, target, targetCount, missing, ects, unit, rules }, i) => {
      const label = reqAmounts({ group, target, unit, doneCredits, ects, matches, targetCount }) || `${matches.length} courses`;
      const ratio = target ? Math.min(1, doneCredits / target) : targetCount ? Math.min(1, matches.length / targetCount) : 1;
      const earnedRatio = target ? Math.min(1, got / target) : 0;
      if (group.untracked) {
        return `<button type="button" class="req-card" data-open-req="${esc(slot)}:${i}">
          <div class="req-top"><b>${esc(group.name)}</b><span>${esc(creditText(target || null, group.ects))}${target || group.ects ? ' needed' : ''}</span></div>
          <p class="req-missing">Which courses count is set per-course (see its syllabus) — not tracked automatically yet.</p>
        </button>`;
      }
      return `<button type="button" class="req-card" data-open-req="${esc(slot)}:${i}">
        <div class="req-top"><b>${esc(group.name)}</b><span>${esc(label)}</span></div>
        <div class="bar"><span style="width:${Math.round(ratio * 100)}%"></span>
          ${earnedRatio ? `<i style="width:${Math.round(earnedRatio * 100)}%"></i>` : ''}</div>
        ${missing.length && missing.length <= 8 ? `<p class="req-missing">Left: ${missing.map((c) => esc(c)).join(', ')}</p>` : ''}
        ${group.note ? `<p class="req-note-line">${esc(group.note)}</p>` : ''}
        ${(rules || []).map((r) => `<p class="req-rule ${r.bad ? 'bad' : r.met ? 'met' : r.planned ? 'planned' : ''}">${r.bad ? '⚠' : r.met ? '✓' : r.planned ? '◐' : '○'} ${esc(r.label)}</p>`).join('')}
      </button>`;
    }).join('')}</div>`;
}

/** taken (graded, passing) / planned (in the plan, no grade yet) / failed (graded, not
 * passing) / open (not in the plan at all) — the four states the requirements popup colours. */
function courseStatus(code) {
  const course = allPlanned().find((c) => c.code === code);
  if (!course) return { state: 'open' };
  if (!course.grade) return { state: 'planned', course };
  if (FAILING_GRADES.includes(course.grade)) return { state: 'failed', course };
  return { state: 'taken', course };
}

function bestSlotStatus(slot) {
  const order = ['taken', 'planned', 'failed', 'open'];
  const states = slotCodes(slot).map(courseStatus);
  for (const s of order) {
    const hit = states.find((x) => x.state === s);
    if (hit) return hit;
  }
  return { state: 'open' };
}

const REQ_STATUS_LABEL = { taken: 'Taken', planned: 'Planned', failed: 'Not counted', open: 'Not taken' };

function openRequirementsDialog(slot, groupIndex) {
  const program = programForSlot(slot);
  if (!program) return;
  App.reqDialog = { slot, groupIndex };
  renderRequirementsDialog();
  $('#dlg-requirements').showModal();
}

function renderRequirementsDialog() {
  if (!App.reqDialog) return;
  const { slot, groupIndex } = App.reqDialog;
  const program = programForSlot(slot);
  if (!program) { $('#dlg-requirements').close(); return; }
  const progress = requirementProgress(program);
  const gi = Math.max(0, Math.min(groupIndex, progress.length - 1));
  App.reqDialog.groupIndex = gi;
  const { group, matches, doneCredits, earned: got, target, targetCount, ects, unit, rules } = progress[gi];

  $('#req-dlg-title').textContent = program.name;
  $('#req-tabs').innerHTML = progress.map((p, i) =>
    `<button type="button" class="req-tab${i === gi ? ' active' : ''}" data-req-tab="${i}">${esc(p.group.name)}</button>`).join('');

  const ratio = target ? Math.min(1, doneCredits / target) : targetCount ? Math.min(1, matches.length / targetCount) : 1;
  const earnedRatio = target ? Math.min(1, got / target)
    : targetCount ? Math.min(1, matches.filter((m) => courseStatus(m.code).state === 'taken').length / targetCount) : 0;
  const amounts = reqAmounts({ group, target, unit, doneCredits, ects, matches, targetCount, withEarned: target ? ` (${Math.round(got * 10) / 10} earned)` : '' });

  const creditsMap = program.credits || {};
  const creditsBadge = (codes) => {
    const pair = codes.map((c) => creditsMap[c]).find((v) => Array.isArray(v));     // [ECTS, SU]
    const su = pair && pair[1] !== undefined ? pair[1] : group.creditsEach;
    return creditText(su === undefined ? null : su, pair ? pair[0] : null);
  };
  const shareKey = group.kind === 'engineering' ? 'eng' : group.kind === 'basicscience' ? 'bs' : null;
  const shareOf = shareKey ? (codes) => `${(courseInfo(codes[0]) || {})[shareKey] || 0} ${shareKey === 'eng' ? 'Eng' : 'BS'} ECTS` : null;
  const poolRow = (labelCode, status, titleText, codes) => `<div class="req-pool-row req-pool-${status.state}">
    <span class="req-pool-dot"></span>
    <span class="req-pool-code">${esc(labelCode)}</span>
    <span class="req-pool-title">${esc(titleText || '')}</span>
    <span class="req-pool-credits">${esc(shareOf ? shareOf(codes) : creditsBadge(codes))}</span>
    <span class="req-pool-status">${esc(REQ_STATUS_LABEL[status.state])}${status.course && status.course.grade ? ` · ${esc(status.course.grade)}` : ''}</span>
  </div>`;

  let rowsHTML;
  if (group.courses && group.courses.length) {
    // a finite, listed requirement: show the whole pool, not just what the student has
    rowsHTML = group.courses.map((slotItem) => {
      const status = bestSlotStatus(slotItem);
      const codes = slotCodes(slotItem);
      const titleSource = status.course || (App.union && App.union.get(codes[0]));
      return poolRow(slotLabel(slotItem), status, titleSource ? (titleSource.title || courseFacts(titleSource).title) : '', codes);
    }).join('');
  } else {
    // area/free-elective style: unbounded pool, so show only what's actually assigned
    rowsHTML = matches.length
      ? matches.map((m) => poolRow(m.code, courseStatus(m.code), courseFacts(m).title, [m.code])).join('')
      : '<p class="empty-note">Nothing assigned here yet — a qualifying course you add to your plan will show up.</p>';
  }

  if (group.untracked) {
    $('#req-dlg-body').innerHTML = `
      <p class="cat-sub">${esc(amounts || (target ? `${target} ${unit === 'ECTS' ? 'ECTS' : 'SU'} needed` : ''))}</p>
      <p class="empty-note">Sabancı doesn't publish a fixed course list for this one — whether a course
        counts is stated on that course's own syllabus. SUMods can't check that automatically yet, so this
        requirement isn't tracked against your plan; the credit target above is the only thing we know.</p>`;
    return;
  }

  $('#req-dlg-body').innerHTML = `
    <p class="cat-sub">${esc(amounts || `${matches.length} courses`)}</p>
    ${group.note ? `<p class="cat-sub req-note">${esc(group.note)}</p>` : ''}
    ${group.borrowed ? `<p class="cat-sub">This list is the ${esc(group.borrowed)} major's — a separate double-major list isn't published, so the same courses are assumed to count.</p>` : ''}
    <div class="bar req-pool-bar"><span style="width:${Math.round(ratio * 100)}%"></span>
      ${earnedRatio ? `<i style="width:${Math.round(earnedRatio * 100)}%"></i>` : ''}</div>
    <div class="req-pool-legend">
      <span><i class="req-pool-dot req-pool-taken"></i>Taken</span>
      <span><i class="req-pool-dot req-pool-planned"></i>Planned</span>
      <span><i class="req-pool-dot req-pool-open"></i>Not taken</span>
    </div>
    ${(rules || []).length ? `<div class="req-rules">${rules.map((r) => `<div class="req-rule ${r.bad ? 'bad' : r.met ? 'met' : r.planned ? 'planned' : ''}">
      ${r.bad ? '⚠' : r.met ? '✓' : r.planned ? '◐' : '○'} ${esc(r.label)}${r.codes.length ? ` — ${esc(r.codes.join(', '))}` : ''}</div>`).join('')}</div>` : ''}
    <div class="req-pool-list">${rowsHTML}</div>`;
}

function renderPlanner() {
  const host = $('#plan-body');
  if (!host) return;
  const plan = planState();
  const programs = activePrograms();
  const planned = allPlanned();
  const overall = gpaOf(planned);
  const earned = earnedCredits(planned);

  const entryOptions1 = entrySelectOptions(plan.program, programs[0] && programs[0].entry);
  const entryOptions2 = entrySelectOptions(plan.program2, programs[1] && programs[1].entry);

  const stats = [
    overall ? `<span class="stat">CGPA <b>${overall.gpa.toFixed(2)}</b></span>` : '',
    earned ? `<span class="stat"><b>${esc(creditText(earned, earnedEcts(planned)))}</b> earned</span>` : '',
    `<span class="stat"><b>${planned.length}</b> course${planned.length === 1 ? '' : 's'} planned</span>`,
  ].filter(Boolean).join('');

  const minors = minorPrograms();
  const majorsHTML = programs.map((program, i) => `
        ${programs.length > 1 || minors.length ? `<h3 class="side-head" style="margin-top:${i ? '18px' : '0'}">${esc(program.name.replace(/\s*\(Double Major\)$/i, ''))}${i === 0 ? ' (primary)' : ' (double major)'}</h3>` : ''}
        ${requirementBlockHTML(program, i === 0 ? 'p1' : 'p2')}`).join('');
  const minorsHTML = minors.map((program, i) => `
        <h3 class="side-head" style="margin-top:${programs.length || i ? '18px' : '0'}">${esc(minorLabel(program.name))} (minor)</h3>
        ${requirementBlockHTML(program, `m${i}`)}`).join('');
  const reqHTML = programs.length || minors.length
    ? majorsHTML + minorsHTML
    : '<p class="empty-note">No programme loaded. Put a curriculum in data/programs.json (tools/import_program.py builds one) to track requirements.</p>';
  // someone with no (or an "Undeclared") main programme gets no double major and no minor to pick
  const declared = !!plan.program || (!!plan.regPrimary && plan.regPrimary !== 'Undeclared');
  const minorChoices = declared ? (App.programs || []).filter((p) => isMinor(p.code) && !plan.minors.some((m) => m.code === p.code)) : [];
  const minorsBar = `${plan.minors.map((m) => {
    const listed = (App.programs || []).find((p) => p.code === m.code);
    const entries = entrySelectOptions(m.code, (minors.find((r) => r.code === m.code) || {}).entry || m.entry);
    return `<span class="minor-chip"><b>${esc(listed ? minorLabel(listed.name) : m.code)}</b>
      ${entries ? `<select class="select" data-minor-entry="${esc(m.code)}" aria-label="Entry term for ${esc(m.code)}">${entries}</select>` : ''}
      <button type="button" class="sem-x" data-minor-remove="${esc(m.code)}" aria-label="Remove ${esc(m.code)}">✕</button></span>`;
  }).join('')}${minorChoices.length ? `<label class="reg-pick"><select class="select" id="plan-minor-add" aria-label="Add minor">
      <option value="">+ Add minor</option>${minorChoices.slice().sort((a, b) => minorLabel(a.name).localeCompare(minorLabel(b.name))).map((p) => `<option value="${esc(p.code)}">${esc(minorLabel(p.name))}</option>`).join('')}</select></label>` : ''}`;

  host.innerHTML = `
    <div class="filters">
      <label class="reg-pick">Programme
        <select class="select" id="plan-program" aria-label="Programme">${programSelectOptions(plan.program, plan.program2)}</select></label>
      ${entryOptions1 ? `<select class="select" id="plan-entry" aria-label="Entry term">${entryOptions1}</select>` : ''}
      ${declared || plan.program2 ? `<label class="reg-pick">Double major
        <select class="select" id="plan-program2" aria-label="Double major">${programSelectOptions(plan.program2, plan.program, true)}</select></label>` : ''}
      ${entryOptions2 ? `<select class="select" id="plan-entry2" aria-label="Second entry term">${entryOptions2}</select>` : ''}
      ${(() => {
        const standing = classStanding();
        if (standing.auto) return `<span class="stat">${esc(STANDING_LABELS[standing.value])} (${standing.earned} SU credits)</span>`;
        return `<label class="reg-pick">Class standing
          <select class="select" id="plan-standing" aria-label="Class standing">
            <option value="">—</option>
            ${Object.entries(STANDING_LABELS).map(([v, label]) =>
              `<option value="${v}"${v === plan.manualStanding ? ' selected' : ''}>${label}</option>`).join('')}
          </select></label>`;
      })()}
      ${minorsBar}
      <button class="btn" type="button" id="plan-import">Import transcript</button>
      ${currentProgram() && currentProgram().suggested ? '<button class="btn" type="button" id="plan-fill">Fill suggested plan</button>' : ''}
      <button class="btn quiet" type="button" id="plan-clear">Clear plan</button>
      ${stats}
    </div>
    ${reqHTML}
    ${gradHTML()}
    <div class="plan-grid">
      ${plan.terms.map((term) => {
        const courses = term.courses.map(courseFacts);
        const termGpa = gpaOf(courses);
        const credits = courses.reduce((n, c) => n + (c.credits || 0), 0);
        const termEcts = courses.reduce((n, c) => n + courseEcts(c), 0);
        return `<div class="sem-card" data-term="${esc(term.id)}">
          <div class="sem-head">
            <b>${esc(termLabel(term.id))}</b>
            <span>${credits ? esc(creditText(credits, termEcts)) : `${courses.length} course${courses.length === 1 ? '' : 's'}`}${termGpa ? ` · ${termGpa.gpa.toFixed(2)}` : ''}
              <button type="button" class="sem-x" data-drop-term="${esc(term.id)}" aria-label="Remove ${esc(termLabel(term.id))}">✕</button></span>
          </div>
          ${courses.map((course) => {
            const issues = planIssues(term.id, course);
            return `<div class="sem-row${issues.length ? ' warn' : ''}">
              <button type="button" class="sem-code" data-open="${esc(course.code)}">${esc(course.code)}</button>
              <span class="sem-title">${esc(course.title)}</span>
              <span class="sem-cr">${esc(creditText(course.credits ?? null, courseEcts(course)) || '—')}</span>
              <select class="grade-select" data-grade="${esc(course.code)}" aria-label="Grade for ${esc(course.code)}">
                ${GRADE_OPTIONS.map((g) => `<option value="${g}"${g === course.grade ? ' selected' : ''}>${g || '–'}</option>`).join('')}
              </select>
              <button type="button" class="sem-x" data-remove="${esc(course.code)}" aria-label="Remove ${esc(course.code)}">✕</button>
              ${issues.length ? `<span class="sem-issue">${esc(issues.join('; '))}</span>` : ''}
            </div>`;
          }).join('')}
          ${(term.open || []).map((x, i) => `<div class="sem-row sem-open"><button type="button" class="link-btn" data-choose="${esc(x.kind)}">${esc(x.label)}</button><small>choose one</small><button type="button" class="sem-x" data-close-open="${i}" aria-label="Remove this place">✕</button></div>`).join('')}
          ${App.addingTo === term.id
            ? `<div class="sem-add"><input type="search" class="sem-input" id="sem-input" placeholder="Course code" autocomplete="off">
               <div class="sem-results" id="sem-results"></div></div>`
            : `<button type="button" class="sem-plus" data-add="${esc(term.id)}">+ Add course</button>`}
        </div>`;
      }).join('')}
      <div class="sem-card add-term">
        <div class="sem-head"><b>Add a term</b></div>
        <select class="select" id="new-term">${termOptions(suggestedTermId())}</select>
        <button class="btn" type="button" id="plan-add-term" style="margin-top:8px;width:100%">Add term</button>
      </div>
    </div>`;

  if (App.addingTo) {
    const input = $('#sem-input');
    if (input) {
      input.focus();
      input.oninput = () => {
        const results = searchUnion(input.value);
        $('#sem-results').innerHTML = results.map((c) =>
          `<button type="button" class="res" data-pick="${esc(c.code)}">
            <span class="res-code">${esc(c.code)}</span><span class="res-title">${esc(c.title || '')}</span>
            <span class="res-tag">${c.credits ?? ''}</span></button>`).join('')
          || `<button type="button" class="res" data-pick="${esc(input.value.trim().toUpperCase())}">
               <span class="res-code">${esc(input.value.trim().toUpperCase())}</span>
               <span class="res-title">add anyway</span></button>`;
      };
      input.onkeydown = (e) => {
        if (e.key === 'Escape') { App.addingTo = null; renderPlanner(); }
        if (e.key === 'Enter') {
          const first = $('#sem-results .res');
          if (first) addToTerm(App.addingTo, first.dataset.pick);
        }
      };
    }
  }
}

function addTerm(id) {
  const plan = planState();
  if (!id || plan.terms.some((t) => t.id === id)) return;
  plan.terms.push({ id, courses: [] });
  plan.terms.sort((a, b) => a.id.localeCompare(b.id));
  save();
  renderPlanner();
}

function addToTerm(id, code, extra = {}) {
  if (!code) return;
  const term = planTerm(id) || (addTerm(id), planTerm(id));
  if (!term) return;
  const existing = term.courses.find((c) => c.code === code);
  if (existing) Object.assign(existing, extra);
  else {
    term.courses.push({ code, ...extra });
    fillOpen(term, code);
  }
  save();
  renderPlanner();
  const input = $('#sem-input');
  if (input) { input.value = ''; input.focus(); $('#sem-results').innerHTML = ''; }
}

/** A course added to a term takes the open place it belongs to ("Core elective"). */
function fillOpen(term, code) {
  if (!(term.open || []).length || !currentProgram()) return;
  const kinds = (currentProgram().groups || []).filter((g) => flatCourseCodes(g.courses).includes(code)).map((g) => g.kind);
  const kind = /^HUM /.test(code) ? 'hum' : kinds.includes('university') || kinds.includes('required') ? null : ['core', 'area'].find((k) => kinds.includes(k)) || 'free';
  const i = term.open.findIndex((x) => x.kind === kind && (kind !== 'hum' || x.label[4] === code[4]));
  if (i !== -1) term.open.splice(i, 1);
}

function removeFromTerm(id, code) {
  const term = planTerm(id);
  if (!term) return;
  term.courses = term.courses.filter((c) => c.code !== code);
  save();
  renderPlanner();
}

function setGrade(id, code, grade) {
  const term = planTerm(id);
  const course = term && term.courses.find((c) => c.code === code);
  if (!course) return;
  if (grade) course.grade = grade; else delete course.grade;
  save();
  renderPlanner();
}

function fillSuggested() {
  const program = currentProgram();
  if (!program || !program.suggested) return;
  const plan = planState();
  let id = plan.terms.length ? plan.terms[0].id : suggestedTermId();
  const keys = Object.keys(program.suggested).sort();
  keys.forEach((key, i) => {
    if (i) id = nextTerm(id);
    program.suggested[key].forEach((code) => addToTerm(id, code));
  });
  toast('Suggested plan filled in');
}

/* -------------------------------------------------- plan to graduation
 * data/tracks.json holds the faculty's recommended semesters. gradPlan() takes one of them as the order and lays out
 * what this student still needs: a course goes into the first term where its prerequisites are behind it, it is
 * normally offered, and there is room. Programmes without a published plan get an order from course levels. */
async function loadTracks() {
  if (App.tracks !== undefined) return App.tracks;
  App.tracks = window.SUMODS_DATA ? window.SUMODS_DATA.tracks || null : await fetchJSON('data/tracks.json').catch(() => null);
  return App.tracks;
}

const isCourseCode = (s) => /^[A-Z]{2,5} \d{3,5}[A-Z]?$/.test(s);
const sameCourse = (code) => ((App.tracks && App.tracks.same) || []).find((l) => l.includes(code)) || [code];
const isInternship = (code) => / 395$/.test(code) || /intern/i.test(courseFacts(code).title);
const gradCredits = (code) => { const i = courseInfo(code), f = courseFacts(code); return (i && i.credits) ?? f.credits ?? (isInternship(code) || /^CIP /.test(code) ? 0 : 3); };
const termAfter = (id) => (id.slice(4) === '02' ? `${id.slice(0, 4)}03` : nextTerm(id));

/** How often a course ran in a season over that season's last three terms since it first appeared: 0 to 1, null when never tried. */
function seasonRate(code, part) {
  const runs = sameCourse(code).map((c) => App.union.get(c)).filter(Boolean).flatMap((c) => [...c.terms]);
  if (!runs.length || !App.catalog) return null;
  const first = runs.slice().sort()[0];
  const seen = App.catalog.terms.filter((t) => t.slice(4) === part && t >= first).sort().slice(-3);
  return seen.length ? seen.filter((t) => runs.includes(t)).length / seen.length : null;
}

/** Whether a course is likely to run in a term: the real schedule when it is out, else at least half of the last three years. */
function likelyOffered(code, term) {
  const known = sameCourse(code).map((c) => App.union.get(c)).filter(Boolean);
  if (!known.length) return true;                                              // not in the archive: nothing to go by
  if (App.catalog && App.catalog.terms.includes(term)) return known.some((c) => c.terms.has(term));
  const part = term.slice(4), rate = (p) => seasonRate(code, p) || 0;
  if (part === '03') return rate('03') >= 0.5;
  if (rate('01') < 0.5 && rate('02') < 0.5) return rate(part) > 0 ? rate(part) >= rate(part === '01' ? '02' : '01') : rate('01') + rate('02') === 0;
  return rate(part) >= 0.5;
}
const lastRun = (code) => sameCourse(code).map((c) => App.union.get(c)).filter(Boolean).flatMap((c) => [...c.terms]).sort().pop() || null;
const stillRuns = (code) => { const last = lastRun(code), now = App.catalog && App.catalog.terms.slice().sort().pop(); return !!last && !!now && Number(now.slice(0, 4)) - Number(last.slice(0, 4)) < 2; };

function gradOptions() {
  const plan = planState();
  const o = plan.grad || (plan.grad = {});
  const cur = currentProgram(), data = cur && App.tracks && App.tracks.programs[baseCode(cur.code)];
  const track = data ? data.tracks.find((t) => t.id === o.track) || data.tracks[0] : null;
  const focus = data ? data.focus.find((f) => f.name === o.focus) || null : null;
  return { open: !!o.open, view: track && o.view !== 'fit' ? 'track' : 'fit', start: o.start && gradStarts().includes(o.start) ? o.start : gradStart(), cap: Number(o.cap) || 20, data, track, focus };
}

/** Terms that can come first: the newest published one and the next few. */
function gradStarts() {
  let id = ((App.index && App.index.terms) || []).map((t) => t.code).filter((t) => t.slice(4) !== '03').sort().pop() || '202601';
  return Array.from({ length: 4 }, (_, i) => { if (i) id = nextTerm(id); return id; });
}
function gradStart() {
  const ids = gradStarts(), plan = planState();
  if (!plan.terms.some((t) => t.courses.some((c) => !c.auto))) return ids.find((t) => t.slice(4) === '01');       // nothing taken yet: semester 1 is a fall
  // a term that already has a grade in it is behind the student, whatever the schedule says
  const done = plan.terms.filter((t) => t.courses.some((c) => c.grade)).map((t) => t.id).pop() || '';
  return ids.find((t) => t > done) || ids[0];
}

/** What a programme still asks for by name: [{ codes: [one of these], group }] and open choices such as one HUM 2xx course. */
function namedNeeds(program, order) {
  const slots = [], open = [];
  (program.groups || []).forEach((g) => {
    const listed = flatCourseCodes(g.courses);
    if (g.kind === 'university') {
      listed.filter((c) => /^[A-Z]+ 1\d\d/.test(c) || c === 'PROJ 201' || c === 'SPS 303').forEach((c) => slots.push({ codes: [c], group: g }));
      (g.rules || []).forEach((r) => { const m = /HUM (\d)xx/.exec(r.label); if (m) open.push({ label: `HUM ${m[1]}xx`, codes: listed.filter((c) => c.startsWith(`HUM ${m[1]}`)), su: 3 }); });
    }
    if (g.kind !== 'required') return;
    let list = (g.courses || []).map((s) => slotCodes(s).slice());
    const join = (codes) => {
      const hit = list.filter((s) => s.some((c) => codes.includes(c)));
      if (hit.length < 2) return;
      list[list.indexOf(hit[0])] = [...new Set(hit.flat())];
      list = list.filter((s) => !hit.slice(1).includes(s) && s !== hit[0]);
    };
    (g.rules || []).filter((r) => r.anyOf).forEach((r) => {
      if (r.anyOf.length > 1 && r.anyOf.every((a) => a.length === 1)) join(r.anyOf.flat());
      const pair = r.anyOf.find((a) => a.length > 1);
      if (pair) {                                                              // MATH 212, or MATH 201 + MATH 202
        const single = r.anyOf.find((a) => a.length === 1), has = (c) => order.taken.has(c);
        const drop = pair.some(has) && !has(single[0]) ? single : pair;
        list = list.filter((s) => !s.every((c) => drop.includes(c)));
      }
    });
    for (const m of String(g.note || '').matchAll(/([A-Z]{2,5} \d{3}) or ([A-Z]{2,5} \d{3})"? is required/g)) join([m[1], m[2]]);
    // the page may list more than its credit target asks for (BAECON: one mathematics course out of a pool)
    const su = (s) => Math.min(...s.map(gradCredits));
    const wanted = (s) => list.some((o) => o !== s && o.some((c) => requirementGroups(c).some((grp) => grp.some((x) => s.includes(x)))));
    const ruled = new Set((g.rules || []).filter((r) => r.anyOf).flatMap((r) => r.anyOf.flat()));
    if (g.credits) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const total = list.reduce((n, s) => n + su(s), 0);
        if (su(list[i]) && total - su(list[i]) >= g.credits && list.length > (g.minCourses || 0) && !wanted(list[i]) && !list[i].some((c) => ruled.has(c)) && !list[i].some((c) => order.taken.has(c))) list.splice(i, 1);
      }
    }
    list.forEach((codes) => slots.push({ codes, group: g }));
  });
  return { slots, open };
}

/** The semester (1 to 8, .5 for the summer after) a course belongs to: the track's, else a guess from its level. */
function semesterOrder(track) {
  const at = new Map();
  const put = (plan) => Object.keys(plan).sort((a, b) => a - b).forEach((k) => plan[k].forEach((c) => { if (!at.has(c)) at.set(c, Number(k)); }));
  if (track) put(track.plan);
  if (App.tracks) put(App.tracks.common);
  const known = (code) => {
    const twin = sameCourse(code).find((c) => at.has(c));
    if (twin) return at.get(twin);
    if (code === 'MATH 212') return at.get('MATH 201') || at.get('MATH 202') || null;
    return null;
  };
  const guess = (code) => {
    if (isInternship(code)) return 6.5;
    if (code === 'PROJ 201') return 3;
    if (code === 'SPS 303') return 6;
    if (code === 'HUM 2xx') return 4;
    if (code === 'HUM 3xx') return 6;
    if (code === 'ENS 492') return 8;
    return { 1: 1, 2: 3, 3: 5, 4: 7 }[code.split(' ')[1][0]] || 7;
  };
  return { known, of: (code) => known(code) ?? guess(code) };
}

/** The fitted plan: { terms: [{ id, semester, items, open, fixed, su }], left, extra notes }. Everything it knows comes from the arguments and planState(). */
function gradPlan(program, options) {
  let best = layTerms(program, options, new Set());
  // a suggested elective is not worth a longer degree: when only such courses fill the last term, leave the place open instead
  const skip = new Set();
  for (let i = 0; i < 6; i += 1) {
    const last = best.terms[best.terms.length - 1];
    if (!last || last.fixed.length || !last.items.length || !last.items.every((x) => x.optional)) break;
    last.items.forEach((x) => skip.add(x.optional));
    const next = layTerms(program, options, new Set(skip));
    if (next.left.length > best.left.length || next.terms.length > best.terms.length) break;
    best = next;
  }
  return best;
}

function layTerms(program, { track = null, focus = null, start, cap = 20, data = null }, skip) {
  const plan = planState();
  const passed = (c) => !(c.grade && FAILING_GRADES.includes(c.grade));
  const before = plan.terms.filter((t) => t.id < start), after = plan.terms.filter((t) => t.id >= start);
  const taken = new Map();
  before.forEach((t) => t.courses.filter(passed).forEach((c) => sameCourse(c.code).forEach((x) => taken.set(x, t.id))));
  const fixed = new Map();                                                     // what the student placed by hand stays where it is
  after.forEach((t) => t.courses.filter((c) => passed(c) && (!c.auto || c.grade)).forEach((c) => sameCourse(c.code).forEach((x) => fixed.set(x, t.id))));
  const has = (code) => taken.has(code) || fixed.has(code);
  const order = semesterOrder(track);
  const extraPrereq = (data && data.prereq) || {}, minCredits = (App.tracks && App.tracks.credits) || {};
  const prereqs = (code) => {
    const own = requirementGroups(code), add = extraPrereq[code] || (code === 'ENS 492' ? [['ENS 491']] : []);
    return [...own, ...add.filter((g) => !own.some((o) => o.some((c) => g.includes(c))))];
  };

  // 1. the courses the programmes ask for by name
  const items = new Map(), opens = [];
  const pickOne = (codes, others) => {
    const good = codes.filter((c) => stillRuns(c) || !lastRun(c));
    const list = good.length ? good : codes;
    return list.find((c) => others.some((o) => o !== c && requirementGroups(o).some((g) => g.includes(c) && !g.some((x) => x !== c && (others.includes(x) || codes.includes(x))))))
      || list.filter((c) => order.known(c)).sort((a, b) => order.known(a) - order.known(b))[0] || list[0];
  };
  const all = [program, ...activePrograms().filter((p) => p !== program), ...minorPrograms()];
  all.forEach((p, i) => {
    const need = namedNeeds(p, { taken });
    const names = need.slots.filter((s) => s.codes.length === 1).map((s) => s.codes[0]);
    need.slots.forEach((s) => {
      if (s.codes.some(has) || s.codes.some((c) => items.has(c))) return;
      const code = pickOne(s.codes, names);
      items.set(code, { code, su: gradCredits(code), kind: 'required', alts: s.codes.filter((c) => c !== code), why: i ? p.name.replace(/\s*\(.*$/, '') : '' });
    });
    if (!i) need.open.forEach((o) => { if (!o.codes.some(has)) opens.push({ ...o, kind: 'hum', order: order.of(o.label) }); });
  });

  // 2. anything those need first that nothing above covers
  const close = (code, list, seen = new Set()) => {
    if (seen.has(code)) return;
    seen.add(code);
    prereqs(code).forEach((group) => {
      if (group.some((c) => has(c) || items.has(c) || list.has(c))) return;
      const options = group.filter((c) => App.union.get(c));
      const running = options.filter(stillRuns);
      const pick = (running.length ? running : options).sort((a, b) => (order.known(a) ?? 99) - (order.known(b) ?? 99))[0];
      if (!pick) return;                                                       // only old codes: the course page's own text has to do
      list.set(pick, { code: pick, su: gradCredits(pick), kind: 'extra', alts: [], why: `needed for ${code}` });
      close(pick, list, seen);
    });
  };
  [...items.keys()].forEach((code) => { const more = new Map(); close(code, more); more.forEach((v, k) => items.set(k, v)); });

  // 3. electives: the ones the track or the chosen focus names, as long as they fill a gap, then open places
  const course = (code) => ({ ...courseFacts(code), credits: gradCredits(code), grade: 'A', term: 'x' });
  const now = [...new Set([...before, ...after].flatMap((t) => t.courses.filter((c) => passed(c) && (t.id < start || !c.auto || c.grade)).map((c) => JSON.stringify({ ...courseFacts(c), grade: 'A', term: t.id }))))].map((s) => JSON.parse(s));
  const progress = (more) => requirementProgress(program, [...now, ...[...items.keys(), ...more].filter((c) => !now.some((n) => n.code === c)).map(course)]);
  const gaps = (list) => list.filter((r) => ['core', 'area', 'free'].includes(r.group.kind) && r.target)
    .map((r) => ({ group: r.group, left: Math.max(0, r.target - r.doneCredits) }));
  const total = (list) => gaps(list).reduce((n, g) => n + g.left, 0), openGroups = (list) => gaps(list).filter((g) => g.left > 0).length;
  let left = total(progress([])), groups = openGroups(progress([]));
  const listed = new Set((program.groups || []).filter((g) => ['core', 'area'].includes(g.kind)).flatMap((g) => flatCourseCodes(g.courses)));
  const algebra = has('MATH 212') || items.has('MATH 212');                    // it replaces MATH 201 and MATH 202
  const named = [...(focus ? focus.codes : []), ...(track ? Object.values(track.plan).flat().filter((c) => listed.has(c)) : [])]
    .filter((c) => isCourseCode(c) && !(algebra && /^MATH 20[12]$/.test(c)));
  [...new Set(named)].forEach((code) => {
    if (left < 1 || skip.has(code) || has(code) || items.has(code) || !stillRuns(code) || [...items.values()].some((i) => i.alts.includes(code))) return;
    const more = new Map([[code, { code, su: gradCredits(code), kind: 'elective', alts: [], why: '' }]]);
    close(code, more);
    const su = [...more.values()].reduce((n, i) => n + i.su, 0), result2 = progress([...more.keys()]), then = total(result2);
    // worth a place when its credits count, or when it closes a group that had less than a course left
    if (!su || (left - then < su * 0.75 && !(more.size === 1 && then < left && openGroups(result2) < groups))) return;
    more.forEach((v, k) => items.set(k, { ...v, optional: code }));
    left = then;
    groups = openGroups(result2);
  });
  const result = progress([]);
  gaps(result).forEach(({ group, left: su }) => {
    const part = /\((.+?)( Courses)?\)/i.exec(group.name);                    // BAVACD has two core groups
    const label = `${{ core: 'Core', area: 'Area', free: 'Free' }[group.kind]} elective${part ? `: ${part[1].toLowerCase()}` : ''}`;
    for (let i = 0; i < Math.ceil((su - 0.5) / 3); i += 1) opens.push({ label, kind: group.kind, su: 3, order: 3 });
  });
  const sum = (list) => list.reduce((n, c) => n + (c.credits || 0), 0);
  const planned = () => sum(now) + [...items.values()].reduce((n, i) => n + i.su, 0) + opens.reduce((n, o) => n + o.su, 0);
  while (program.totalCredits && planned() < program.totalCredits - 0.5 && opens.length < 60) opens.push({ label: 'Free elective', kind: 'free', su: 3, order: 3 });

  // 4. where each belongs, and how long a chain hangs on it
  const at = new Map([...items.keys()].map((c) => [c, order.of(c)]));
  for (let round = 0; round < 8; round += 1) {
    items.forEach((_, c) => {
      const needs = prereqs(c).map((g) => g.filter((x) => items.has(x))).filter((g) => g.length);
      if (order.known(c) === null && !isInternship(c)) needs.forEach((g) => { const m = Math.min(...g.map((x) => at.get(x))) + 1; if (at.get(c) < m) at.set(c, m); });
      needs.forEach((g) => g.forEach((x) => { if (order.known(x) === null && at.get(x) >= at.get(c)) at.set(x, Math.max(1, at.get(c) - 1)); }));
    });
  }
  const chain = new Map();
  const height = (c, path = []) => {
    if (chain.has(c)) return chain.get(c);
    if (path.includes(c)) return 0;
    const next = [...items.keys()].filter((o) => o !== c && prereqs(o).some((g) => g.includes(c)));
    const h = next.length ? 1 + Math.max(...next.map((o) => height(o, [...path, c]))) : 0;
    chain.set(c, h);
    return h;
  };

  // 5. term by term
  const first = new Set(before.filter((t) => t.id.slice(4) !== '03' && t.courses.some((c) => /^[A-Z]+ \d{3}/.test(c.code))).map((t) => t.id)).size + 1;
  const where = new Map([...taken].map(([c]) => [c, '000000']));
  const wait = new Set(items.keys()), queue = opens.filter((o) => o.kind !== 'hum'), hums = opens.filter((o) => o.kind === 'hum').sort((a, b) => a.label.localeCompare(b.label));
  const terms = [];
  let earned = sum(now.filter((c) => c.term < start)), semester = first, id = start, humDone = opens.every((o) => o.label !== 'HUM 2xx');
  const fixedIn = (t) => ((after.find((x) => x.id === t) || {}).courses || []).filter((c) => passed(c) && (!c.auto || c.grade));
  const met = (code, t) => prereqs(code).every((g) => {
    const known = g.filter((c) => where.has(c) || items.has(c) || fixed.has(c));
    return !known.length || g.some((c) => (where.has(c) && where.get(c) < t) || (fixed.has(c) && fixed.get(c) < t));
  });
  const together = (code, t, picked) => requirementGroups(code, 'coreqCodes').every((g) => {
    const known = g.filter((c) => items.has(c) || has(c));
    return !known.length || g.some((c) => where.has(c) || (fixed.has(c) && fixed.get(c) <= t) || picked.has(c));
  });
  const regularLeft = () => [...wait].some((c) => !isInternship(c)) || queue.length || hums.length;
  const lastFixed = after.filter((t) => t.courses.some((c) => !c.auto)).map((t) => t.id).pop() || '';

  for (let guard = 0; guard < 45 && (wait.size || queue.length || hums.length || id <= lastFixed); guard += 1, id = termAfter(id)) {
    const summer = id.slice(4) === '03', here = fixedIn(id), s = summer ? semester - 0.5 : semester;
    const box = { id, semester: s, items: [], open: [], fixed: here.map((c) => c.code), su: sum(here.map((c) => ({ credits: gradCredits(c.code) }))) };
    const picked = new Set();
    const limit = summer ? Math.max(box.su, 8) : cap;
    const take = (c) => { const it = items.get(c); box.items.push(it); box.su += it.su; picked.add(c); wait.delete(c); };
    const fits = (c) => {
      if (box.su + items.get(c).su > limit) return false;
      if (isInternship(c)) {
        // done over a summer; only someone with no summer left before their last term takes it alongside classes
        if (summer ? !(s >= 6 || earned >= 64) : regularLeft() || !likelyOffered(c, id) || terms.some((t) => t.id.slice(4) === '03' && t.semester >= 6)) return false;
        return met(c, id);
      }
      if (summer && !(at.get(c) % 1 && at.get(c) <= s && likelyOffered(c, id))) return false;
      return (minCredits[c] === undefined || earned >= minCredits[c]) && (summer || likelyOffered(c, id)) && met(c, id);
    };
    const draw = (max, until) => {
      for (;;) {
        const ready = [...wait].filter((c) => at.get(c) <= until && fits(c) && box.su + items.get(c).su <= max)
          .sort((a, b) => Math.max(at.get(a), first) - Math.max(at.get(b), first) || height(b) - height(a) || !!items.get(a).optional - !!items.get(b).optional || at.get(a) - at.get(b) || naturalKey(a).localeCompare(naturalKey(b)));
        const c = ready.find((x) => together(x, id, new Set([...picked, x, ...ready]))) || null;
        if (!c) return;
        take(c);
      }
    };
    draw(limit, summer ? s : Math.max(s, s >= 8 ? 99 : 0));
    if (!summer) {
      if (hums.length && hums[0].order <= s && box.su + 3 <= limit && (hums[0].label !== 'HUM 3xx' || humDone)) box.open.push(hums.shift());
      box.su += box.open.reduce((n, o) => n + o.su, 0);
      const remaining = box.su + [...wait].reduce((n, c) => n + items.get(c).su, 0) + [...queue, ...hums].reduce((n, o) => n + o.su, 0);
      const target = Math.min(limit, Math.max(15, Math.ceil(remaining / Math.max(1, 9 - s))));
      if (s >= 3) while (queue.length && box.su + 3 <= Math.min(limit, target + 1)) { const o = queue.shift(); box.open.push(o); box.su += o.su; }
      if (box.su < 12) draw(Math.min(limit, target), s + 2);                   // a light term: bring the next ones forward
      if (box.open.some((o) => o.label === 'HUM 2xx')) humDone = true;
    }
    box.items.forEach((i) => sameCourse(i.code).forEach((c) => where.set(c, id)));
    here.forEach((c) => sameCourse(c.code).forEach((x) => where.set(x, id)));
    earned += box.su;
    if (box.items.length || box.open.length || box.fixed.length || (!summer && (wait.size || queue.length))) terms.push(box);
    if (!summer) semester += 1;
    // internship is all that is left and this was a spring: one summer more; after that nothing can change
    if (guard > 30) break;
  }
  while (terms.length && !terms[terms.length - 1].items.length && !terms[terms.length - 1].open.length && !terms[terms.length - 1].fixed.length) terms.pop();

  const unmet = result.flatMap((r) => (r.rules || []).filter((x) => !x.met && x.max === undefined && x.match !== '.' && !/^(One HUM|MATH 212|Only \d)/.test(x.label)).map((x) => `${r.group.name}: ${x.label.replace(/ — .*$/, '')}`));
  result.filter((r) => ['engineering', 'basicscience'].includes(r.group.kind) && r.target && r.doneCredits < r.target)
    .forEach((r) => unmet.push(`${r.group.name}: ${Math.round((r.target - r.doneCredits) * 10) / 10} more ECTS`));
  if (opens.some((o) => o.kind !== 'hum') === false) unmet.length = 0;
  const others = all.slice(1).map((p) => ({ name: p.name, left: total(requirementProgress(p, [...now, ...[...items.keys()].map(course)])) })).filter((p) => p.left > 0);
  return { terms, left: [...wait], unmet, others, taken, fixed, first, rare: [...items.keys()].filter((c) => lastRun(c) && !stillRuns(c)) };
}

const seasonTag = (code) => {
  const f = seasonRate(code, '01') || 0, s = seasonRate(code, '02') || 0;
  return f >= 0.5 && s < 0.5 ? 'usually Fall' : s >= 0.5 && f < 0.5 ? 'usually Spring' : '';
};

function gradHTML() {
  const program = currentProgram();
  if (!program || !App.union || !App.tracks || App.infoAll === undefined) return '';
  const o = gradOptions(), name = esc(program.name.replace(/\s*\(.*$/, ''));
  const intro = o.data ? `The faculty's recommended semesters for ${name}, and an estimate of how they fit the courses you have left.` : `An estimate of the terms you have left, from your requirements, prerequisites and when each course is usually offered.`;
  const head = `<div class="grad-head"><div><h3>Plan to graduation</h3><p class="cat-sub">${intro}</p></div>
    <button type="button" class="btn${o.open ? ' quiet' : ''}" data-grad="open" aria-expanded="${o.open}">${o.open ? 'Hide' : 'Show'}</button></div>`;
  if (!o.open) return `<section class="card grad">${head}</section>`;
  const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const fit = o.view === 'fit' ? gradPlan(program, o) : null;
  const bar = `<div class="grad-bar">${o.data ? `<div class="seg"><button type="button" data-grad="track" aria-pressed="${!fit}">As published</button><button type="button" data-grad="fit" aria-pressed="${!!fit}">Fitted to you</button></div>` : ''}
    ${o.data && o.data.tracks.length > 1 ? `<label>Track <select class="select" data-grad-set="track">${o.data.tracks.map((t) => opt(t.id, t.name, o.track.id)).join('')}</select></label>` : ''}
    ${o.data && o.data.focus.length ? `<label>Electives from <select class="select" data-grad-set="focus">${opt('', 'Any area', o.focus ? o.focus.name : '')}${o.data.focus.map((f) => opt(f.name, f.name, o.focus ? o.focus.name : '')).join('')}</select></label>` : ''}
    ${fit ? `<label>From <select class="select" data-grad-set="start">${gradStarts().map((t) => opt(t, termLabel(t), o.start)).join('')}</select></label>
    <label>Up to <select class="select" data-grad-set="cap">${[15, 17, 18, 20, 22].map((n) => opt(String(n), `${n} SU a term`, String(o.cap))).join('')}</select></label>` : ''}</div>`;
  return `<section class="card grad">${head}${bar}${fit ? gradFitHTML(program, o, fit) : gradTrackHTML(program, o)}</section>`;
}

const gradRow = (code, { cls = '', tag = '', mark = '' } = {}) => `<div class="grad-row${cls}">${mark}<button type="button" class="sem-code" data-open="${esc(code)}" title="${esc(isInternship(code) ? '' : seasonTag(code))}">${esc(code)}</button><span class="sem-title">${esc(courseFacts(code).title)}</span><span class="sem-cr">${gradCredits(code)}</span>${tag ? `<small>${esc(tag)}</small>` : ''}</div>`;
const semesterName = (s) => (s % 1 ? `Summer after semester ${Math.floor(s)}` : `Semester ${s}`);

function gradTrackHTML(program, o) {
  const taken = new Set(planState().terms.flatMap((t) => t.courses.filter((c) => c.grade && !FAILING_GRADES.includes(c.grade)).flatMap((c) => sameCourse(c.code))));
  const planned = new Set(planState().terms.flatMap((t) => t.courses.filter((c) => !c.grade).flatMap((c) => sameCourse(c.code))));
  const plan = o.track.plan, codes = Object.values(plan).flat().filter(isCourseCode);
  const cards = Object.keys(plan).sort((a, b) => a - b).map((k) => {
    const rows = plan[k].map((c) => (isCourseCode(c) ? gradRow(c, { cls: taken.has(c) ? ' done' : planned.has(c) ? ' planned' : '', mark: `<i aria-label="${taken.has(c) ? 'Taken' : planned.has(c) ? 'In your plan' : 'Not taken'}">${taken.has(c) ? '✓' : planned.has(c) ? '◐' : ''}</i>` })
      : `<div class="grad-row open"><i></i><span>${esc(c)}</span>${(o.data.pools || {})[c] ? `<small>${esc(o.data.pools[c].join(', '))}</small>` : ''}</div>`)).join('');
    return `<div class="sem-card"><div class="sem-head"><b>${semesterName(Number(k))}</b></div>${rows}</div>`;
  }).join('');
  // the published plan is one sheet for everyone; the student's own list depends on the entry term
  const need = namedNeeds(program, { taken: new Set() });
  const missing = need.slots.filter((s) => !s.codes.some((c) => sameCourse(c).some((x) => codes.includes(x)))).map((s) => s.codes.join(' or '));
  need.open.filter((h) => !Object.values(plan).flat().includes(h.label)).forEach((h) => missing.push(`one ${h.label} course`));
  const listed = new Set((program.groups || []).filter((g) => ['university', 'required', 'core', 'area'].includes(g.kind)).flatMap((g) => flatCourseCodes(g.courses)).flatMap(sameCourse));
  const loose = codes.filter((c) => !listed.has(c));
  const focus = o.focus ? `<h4 class="grad-sub">${esc(o.focus.name)}: suggested electives</h4><div class="cat-chips">${o.focus.codes.map((c) => `<button type="button" class="chip-btn${taken.has(c) ? ' on' : ''}" data-open="${esc(c)}" title="${esc(courseFacts(c).title)}">${esc(c)} <small>${esc(!lastRun(c) ? 'not in our archive' : !stillRuns(c) ? `last given ${termLabel(lastRun(c))}` : seasonTag(c))}</small></button>`).join('')}</div>` : '';
  return `<div class="plan-grid">${cards}</div>${focus}
    ${missing.length || loose.length ? `<p class="cat-sub"><b>Your own requirements differ.</b> ${missing.length ? `Required for you but not on this plan: ${esc([...new Set(missing)].join(', '))}. ` : ''}${loose.length ? `On this plan but not on your list: ${esc([...new Set(loose)].join(', '))}.` : ''} "Fitted to you" follows your list.</p>` : ''}
    <p class="cat-sub"><a href="${esc(o.data.source)}" target="_blank" rel="noopener">The faculty's page</a>, read on ${esc(fmtDate(App.tracks.checked))}. The faculty calls its plans suggestions; your degree audit decides.</p>
    <div class="grad-foot"><button type="button" class="btn primary" data-grad="fit">Fit this to my terms</button></div>`;
}

function gradFitHTML(program, o, fit) {
  const some = planState().terms.some((t) => t.courses.some((c) => !c.auto));
  const last = fit.terms.length ? fit.terms[fit.terms.length - 1].id : null;
  const cards = fit.terms.map((t) => `<div class="sem-card"><div class="sem-head"><b>${esc(termLabel(t.id))}</b><span>${t.su ? `${t.su} SU` : ''}</span></div>
      ${t.fixed.map((c) => gradRow(c, { cls: ' planned', tag: 'already in your plan' })).join('')}
      ${t.items.map((i) => gradRow(i.code, { tag: [i.why, i.alts.length ? `or ${i.alts.join(', ')}` : ''].filter(Boolean).join(' · ') })).join('')}
      ${t.open.map((x) => `<div class="grad-row open"><span>${esc(x.label)}</span><span class="sem-cr">${x.su}</span></div>`).join('')}
      ${t.items.length + t.open.length + t.fixed.length ? '' : '<p class="req-missing">Nothing can go here: what is left waits for a prerequisite or its season.</p>'}</div>`).join('');
  const notes = [
    fit.left.length ? `Could not be placed: ${fit.left.join(', ')}. Ask your advisor.` : '',
    fit.rare.length ? `Not given in the last two years: ${fit.rare.map((c) => `${c} (${termLabel(lastRun(c))})`).join(', ')}.` : '',
    fit.unmet.length ? `Choose your electives so that they also cover: ${fit.unmet.join('; ')}.` : '',
    fit.others.length ? `Electives of ${fit.others.map((p) => `${p.name.replace(/\s*\(.*$/, '')} (${Math.round(p.left)} SU)`).join(', ')} are not laid out.` : '',
  ].filter(Boolean).map((n) => `<p class="cat-sub">${esc(n)}</p>`).join('');
  const adds = fit.terms.some((t) => t.items.length || t.open.length);
  return `<p class="grad-lead">${last && adds ? `Estimated last term: <b>${esc(termLabel(last))}</b>.` : 'Nothing left to place: your plan already covers your requirements.'} ${some ? `Counts everything in your plan before ${esc(termLabel(o.start))} as taken.` : 'Your plan is empty, so this starts from semester 1. <button type="button" class="link-btn" id="plan-import">Import your transcript</button> to start from where you are.'}</p>
    <div class="plan-grid">${cards}</div>${notes}
    <p class="cat-sub"><b>This is an estimate, not an official plan.</b> ${o.data ? '' : `We found no published course plan for ${esc(program.name.replace(/\s*\(.*$/, ''))}, so the order follows course levels. `}It uses the real schedule for published terms and the last three years for later ones, and it doesn't check class times. For required courses the season guess held 93% of the time over the last three years. Check each term's schedule and talk to your advisor.</p>
    ${adds ? '<div class="grad-foot"><button type="button" class="btn primary" data-grad="apply">Add these to my plan</button></div>' : ''}`;
}

/** Puts the fitted terms into the plan. Courses it added earlier and that have no grade yet are replaced; the student's own stay. */
function applyGrad() {
  const plan = planState(), before = JSON.stringify(plan.terms), o = gradOptions();
  const fit = gradPlan(currentProgram(), o);
  plan.terms.forEach((t) => { if (t.id >= o.start) { t.courses = t.courses.filter((c) => !c.auto || c.grade); delete t.open; } });
  fit.terms.forEach((t) => {
    let term = plan.terms.find((x) => x.id === t.id);
    if (!term) { term = { id: t.id, courses: [] }; plan.terms.push(term); }
    t.items.forEach((i) => term.courses.push({ code: i.code, auto: true }));
    if (t.open.length) term.open = t.open.map((x) => ({ label: x.label, kind: x.kind }));
  });
  plan.terms = plan.terms.filter((t) => t.courses.length || (t.open || []).length || t.id < o.start);
  plan.terms.sort((a, b) => a.id.localeCompare(b.id));
  plan.grad.open = false;
  save();
  renderPlanner();
  toast(`${fit.terms.length} terms added to your plan`, { action: 'Undo', timeout: 12000, onAction: () => { planState().terms = JSON.parse(before); planState().grad.open = true; save(); renderPlanner(); } });
}

/** An open place in a term ("Core elective"): where to look for a course that fills it. */
function chooseOpen(kind) {
  if (kind === 'hum') { App.catGroup = 'uni'; App.catSub = ''; } else { App.catGroup = 'programme'; App.catProgram = baseCode(planState().program); App.catSub = kind; }
  setView('courses');
  window.scrollTo(0, 0);
}

/* ------------------------------------------------------- transcript import */

/** Text of a BannerWeb "Academic Records Summary", whether it came from HTML or PDF. */
function parseTranscript(text) {
  const flat = ` ${String(text).replace(/\s+/g, ' ')} `;
  const termRe = /\b(Fall|Spring|Summer|Güz|Bahar|Yaz)\s*(\d{4})\s*-\s*(\d{4})\b/g;
  // PDF text extraction glues columns together ("MATH 101Calculus I", "Science of Nature IUG"),
  // so every gap here is optional and the course number refuses a letter that starts a word.
  const rowRe = /\b([A-Z]{2,6})\s?(\d{3}[A-Z]?(?![a-z]))\s*(.+?)\s*(UG|FDY|MA|DR|SP)\s+(A-|A|B\+|B-|B|C\+|C-|C|D\+|D|F|S|U|SL|EL|P|W|NA|I|T)?\s*(\d+\.\d{2})\s*(\d+\.\d{2})/g;
  const season = { fall: '01', güz: '01', guz: '01', spring: '02', bahar: '02', summer: '03', yaz: '03' };

  const marks = [];
  let m;
  while ((m = termRe.exec(flat)) !== null) {
    marks.push({ at: m.index, id: `${m[2]}${season[m[1].toLowerCase()] || '01'}` });
  }
  if (!marks.length) return { terms: [], courses: 0 };

  const terms = new Map();
  marks.forEach((mark, i) => {
    const chunk = flat.slice(mark.at, i + 1 < marks.length ? marks[i + 1].at : flat.length);
    rowRe.lastIndex = 0;
    let row;
    while ((row = rowRe.exec(chunk)) !== null) {
      const [, subject, number, title, , grade, credit, ects] = row;
      const code = `${subject} ${number}`;
      if (!terms.has(mark.id)) terms.set(mark.id, new Map());
      terms.get(mark.id).set(code, {
        code,
        title: clean(title),
        credits: Number(credit),
        ects: Number(ects),
        grade: grade || '',
      });
    }
  });

  const programs = [...flat.matchAll(/Program\s*:\s*([^(]+?)\s*\(/g)].map((x) => clean(x[1]))
    .filter((name) => !/^Programs of/i.test(name));
  // a double major shows two distinct programme names across the transcript's terms; the
  // most recently listed of each is what the student is actually pursuing now
  const distinct = [...new Set(programs)];
  const out = [...terms.entries()]
    .map(([id, courses]) => ({ id, courses: [...courses.values()] }))
    .filter((t) => t.courses.length)
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    terms: out, courses: out.reduce((n, t) => n + t.courses.length, 0),
    program: programs[programs.length - 1] || null,
    program2: distinct.length > 1 ? distinct.filter((p) => p !== programs[programs.length - 1]).pop() || null : null,
  };
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style').forEach((node) => node.remove());
  const walker = doc.createTreeWalker(doc.body || doc, NodeFilter.SHOW_TEXT);
  const parts = [];
  let node = walker.nextNode();
  while (node) {
    parts.push(node.nodeValue);
    node = walker.nextNode();
  }
  return parts.join(' ');
}

const PDFJS_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!loadPdfJs.promise) {
    loadPdfJs.promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_SRC;
      script.onload = () => {
        const lib = window.pdfjsLib || window['pdfjs-dist/build/pdf'];
        if (!lib) { reject(new Error('pdf.js did not load')); return; }
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        resolve(lib);
      };
      script.onerror = () => reject(new Error('pdf.js could not be fetched'));
      document.head.appendChild(script);
    });
  }
  return loadPdfJs.promise;
}

async function pdfToText(file) {
  const lib = await loadPdfJs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const page = await pdf.getPage(i);
    // eslint-disable-next-line no-await-in-loop
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str).join(' '));
  }
  return pages.join(' ');
}

function openImportDialog() {
  App.transcript = null;
  $('#import-body').innerHTML = `
    <p>Take your Academic Records Summary from BannerWeb — save the page as HTML, or print it to PDF —
       and open it here. The file is read inside this browser tab; nothing is uploaded anywhere, and your
       name and student number are not read out of it.</p>
    <input type="file" id="import-file" accept=".html,.htm,.pdf,text/html,application/pdf">
    <div id="import-preview"></div>`;
  $('#import-apply').disabled = true;
  $('#dlg-import').showModal();
}

async function handleTranscriptFile(file) {
  const preview = $('#import-preview');
  preview.innerHTML = '<p class="cat-sub">Reading…</p>';
  try {
    const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
    const text = isPdf ? await pdfToText(file) : htmlToText(await file.text());
    const parsed = parseTranscript(text);
    App.transcript = parsed;
    if (!parsed.terms.length) {
      preview.innerHTML = '<p class="course-note clash">No course rows recognised in that file. If it came from somewhere other than the Academic Records Summary, try that page instead.</p>';
      $('#import-apply').disabled = true;
      return;
    }
    preview.innerHTML = `
      <p class="cat-sub">${parsed.courses} courses across ${parsed.terms.length} term${parsed.terms.length === 1 ? '' : 's'}:</p>
      <div class="import-list">${parsed.terms.map((t) => `<div class="import-row">
        <b>${esc(termLabel(t.id))}</b>
        <span>${t.courses.map((c) => esc(c.code)).join(', ')}</span></div>`).join('')}</div>
      <label class="opt"><input type="checkbox" id="import-grades" checked><span>Bring the grades in too</span></label>
      <label class="opt"><input type="checkbox" id="import-replace"><span>Replace what's in my plan</span></label>`;
    $('#import-apply').disabled = false;
  } catch (err) {
    preview.innerHTML = `<p class="course-note clash">${esc(err.message || 'Could not read that file')}</p>`;
    $('#import-apply').disabled = true;
  }
}

function applyTranscript() {
  const parsed = App.transcript;
  if (!parsed) return;
  const withGrades = $('#import-grades') ? $('#import-grades').checked : true;
  const replace = $('#import-replace') ? $('#import-replace').checked : false;
  const plan = planState();
  if (replace) plan.terms = [];
  for (const term of parsed.terms) {
    for (const course of term.courses) {
      addToTerm(term.id, course.code, {
        title: course.title,
        credits: course.credits,
        ects: course.ects,
        ...(withGrades && course.grade ? { grade: course.grade } : {}),
      });
    }
  }
  // pick the programme(s) and entry term(s) the transcript points to, if nothing is chosen yet
  const matchProgram = (name) => App.programs && App.programs.filter((p) => !isDM(p.code) && !isMinor(p.code)).find((p) => {
    const wanted = fold(name);
    return fold(p.name).includes(wanted) || wanted.includes(fold(p.name));
  });
  if (parsed.program && !plan.program) {
    const match = matchProgram(parsed.program);
    if (match) { plan.program = match.code; plan.entry = parsed.terms[0] ? parsed.terms[0].id : null; }
  }
  if (parsed.program2 && !plan.program2) {
    const match2 = matchProgram(parsed.program2);
    const dm = match2 && match2.code !== plan.program ? dmCode(match2.code) : null;
    if (dm) { plan.program2 = dm; plan.entry2 = parsed.terms[0] ? parsed.terms[0].id : null; }
  }
  save();
  refreshRequirements();
  const progNote = plan.program2 ? ` — ${(App.programs.find((p) => p.code === plan.program) || {}).name} + ${(App.programs.find((p) => p.code === plan.program2) || {}).name} detected`
    : plan.program ? ` — ${(App.programs.find((p) => p.code === plan.program) || {}).name} detected` : '';
  toast(`${parsed.courses} courses imported${progNote}`);
}

/* ------------------------------------------------------------ weather (MGM, scraper/weather.py) */

const WX_CLOUD = '<path d="M7 16.5a4 4 0 01-.6-7.95A5.5 5.5 0 0117 7.7a4.7 4.7 0 01.4 8.8z"/>';
const WX_ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
  partly: '<circle cx="8" cy="8" r="2.7"/><path d="M8 2.2v1.3M2.2 8h1.3M3.9 3.9l.9.9M12.1 3.9l-.9.9"/><path d="M9.5 20.5a3.6 3.6 0 01-.5-7.2 4.8 4.8 0 019.2 1.3 3.1 3.1 0 01-.7 5.9z"/>',
  cloud: WX_CLOUD,
  rain: `${WX_CLOUD}<path d="M8 19l-1 2.6M12.5 19l-1 2.6M17 19l-1 2.6"/>`,
  storm: `${WX_CLOUD}<path d="M12.7 17.2l-2.3 3.2h3.1l-2 3.2"/>`,
  snow: `${WX_CLOUD}<path d="M8 20v.01M12 21.8v.01M16 20v.01M10 23v.01M14 23v.01"/>`,
  fog: '<path d="M4 8h16M3 12h18M5 16h14M8 20h8"/>',
  wind: '<path d="M3 9h10.5a2.6 2.6 0 10-2.6-2.6M3 13h14.5a2.6 2.6 0 11-2.6 2.6M3 17h7"/>',
};
const wxIcon = (name) => `<svg class="wx-ico" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${WX_ICONS[name] || WX_ICONS.cloud}</svg>`;

async function loadWeather() {
  if (App.weather !== undefined) return App.weather;
  if (window.SUMODS_DATA) { App.weather = window.SUMODS_DATA.weather || null; return App.weather; }
  App.weather = await fetchJSON('data/weather.json').catch(() => null);
  return App.weather;
}

/** The forecast for one date (YYYY-MM-DD), unless the file is more than three days old. */
function weatherFor(iso) {
  const w = App.weather;
  if (!w || !Array.isArray(w.days)) return null;
  if (w.updated && Date.now() - Date.parse(w.updated) > 3 * 86400e3) return null;
  return w.days.find((d) => d.date === iso) || null;
}

const wxChip = (iso) => {
  const w = weatherFor(iso);
  if (!w) return '';
  const t = (n) => (n === null || n === undefined ? '' : `${n}°`);
  return `<span class="day-wx" title="${esc(w.text || '')}">${wxIcon(w.code)}${t(w.max) ? `<b>${t(w.max)}</b>` : ''}${t(w.min) ? `<small>${t(w.min)}</small>` : ''}</span>`;
};

/* -------------------------------------------------------------------- today */

const addDaysISO = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const weekdayOf = (iso) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;      // Monday = 0, like DAYS
const dayLabel = (iso, weekday = true) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${weekday ? `${DAYS[weekdayOf(iso)]} ` : ''}${d.getUTCDate()} ${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}`;
};

/* ------------------------------------------------ outfit ideas and celebrations (Today tab) */

const FIT_ICONS = {
  umbrella: '<path d="M3 12a9 9 0 0118 0z"/><path d="M12 12v6.5a2 2 0 01-4 0M12 3v1"/>',
  shades: '<path d="M2 9h20"/><path d="M4 9l1 6a2.5 2.5 0 005 0l.5-3.5h3L14 15a2.5 2.5 0 005 0l1-6"/>',
  tee: '<path d="M8 4L3 7l2 4 3-1v10h8V10l3 1 2-4-5-3a4 4 0 01-8 0z"/>',
  coat: '<path d="M9 3L5 6v15h5V12M15 3l4 3v15h-5V12M9 3l3 4 3-4M12 7v14"/>',
  boot: '<path d="M8 3h6v8l5 3.5V19H7a1 1 0 01-1-1V3z"/>',
  dress: '<path d="M9 3h6l-1 6 5 12H5l5-12z"/>',
  party: '<path d="M4 20l4-12 8 8z"/><path d="M13 5v2M18 9h2M17 4l-1 1.5M20 14l-1.5.5M11 11l2 2"/>',
};
const fitIcon = (name) => `<svg class="fit-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FIT_ICONS[name]}</svg>`;

const FITS = {
  snow:  { icons: ['coat', 'boot'], text: ['Puffer coat, scarf and waterproof boots', 'Thick knit under a long wool coat, boots on', 'Layers, beanie and warm lined boots'] },
  rain:  { icons: ['umbrella', 'boot'], text: ['Trench coat, umbrella and boots', 'Waterproof jacket over jeans, sneakers you don\'t love', 'Long raincoat, a dress with tights and an umbrella'] },
  cold:  { icons: ['coat'], text: ['Long wool coat, turtleneck and scarf', 'Puffer jacket, knit dress and boots', 'Layered knits, a warm coat and a beanie'] },
  cool:  { icons: ['coat', 'dress'], text: ['Leather jacket, jeans and boots', 'Cardigan over a midi skirt with tights', 'Trench coat, sweater and straight trousers', 'Blazer, hoodie and sneakers'] },
  mild:  { icons: ['tee', 'dress'], text: ['Light cardigan, tee and wide-leg jeans', 'Shirt dress with a denim jacket', 'Knit vest, shirt and loafers', 'Hoodie, skirt and sneakers'] },
  warm:  { icons: ['tee', 'dress'], text: ['Linen shirt and light trousers', 'Sundress and white sneakers', 'Tee, denim shorts and sandals', 'Flowy skirt with a crop top'] },
  hot:   { icons: ['shades', 'dress'], text: ['Breezy sundress, sunglasses and sunscreen', 'Linen shorts and a tank top, sandals on', 'Light cotton set, hat and a water bottle'] },
};

/** A short outfit idea for the forecast of one date: the same one every time that date is drawn, a different one on other days. */
function outfitFor(iso) {
  const w = weatherFor(iso);
  if (!w || w.max === null || w.max === undefined) return null;
  const wet = w.code === 'rain' || w.code === 'storm';
  const season = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 0][Number(iso.slice(5, 7)) - 1];       // 0 winter, 1 spring, 2 summer, 3 autumn
  const t = w.max;
  let key = w.code === 'snow' ? 'snow' : wet && t < 24 ? 'rain' : t < 9 ? 'cold' : t < 16 ? 'cool' : t < 23 ? 'mild' : t < 30 ? 'warm' : 'hot';
  if (season === 2 && key === 'cool') key = 'mild';
  const set = FITS[key];
  let h = 7;
  for (const ch of iso) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  let icons = set.icons.slice();
  if (w.code === 'wind' && icons.length < 2) icons.push('coat');
  if (wet && key !== 'rain') icons = ['umbrella', ...icons].slice(0, 2);
  if (!wet && (w.code === 'sun' || w.code === 'partly') && t >= 20 && !icons.includes('shades')) icons = [...icons.slice(0, 1), 'shades'];
  return { icons, text: set.text[h % set.text.length] };
}

const fitLine = (iso) => {
  const f = outfitFor(iso);
  return f ? `<p class="day-fit">${f.icons.map(fitIcon).join('')}<span>${esc(f.text)}</span></p>` : '';
};

/** "Ramazan Bayramı Tatili" -> "Ramazan Bayramı kutlu olsun!" — only for the bayrams. */
const holidayGreeting = (name) => (/bayram/i.test(name || '') ? `${String(name).replace(/\s*Tatili\s*$/i, '')} kutlu olsun!` : '');

/** What a given date holds: the weekly classes (not on a holiday or outside the term's class dates), your own events,
 * and any finals that fall on it. */
const hmToMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const inWindow = (b, w) => b.start >= hmToMin(w.from || '00:00') && b.start < hmToMin(w.to || '24:00');
const windowText = (w) => (w.from && w.to ? ` ${w.from}–${w.to}` : w.from ? ` from ${w.from}` : w.to ? ` until ${w.to}` : '');

function dayPlan(iso, all, finals) {
  const cal = App.calendar;
  const holiday = ((cal && cal.holidays) || []).find((h) => h.date === iso) || null;
  const partial = ((cal && cal.partial) || []).filter((p) => p.date === iso);          // only some hours off (28 Oct afternoon, 10 Nov morning)
  const makeups = ((cal && cal.makeups) || []).filter((m) => m.date === iso);            // a Saturday that replaces other days' classes
  const inTerm = !cal || !cal.classesStart || !cal.classesEnd || (iso >= cal.classesStart && iso <= cal.classesEnd);
  const wd = weekdayOf(iso);
  const own = all.filter((b) => b.day === wd && (b.kind === 'custom' || inTerm)).map((b) => {
    if (b.kind === 'custom') return b;
    if (holiday) return { ...b, off: true };
    const p = partial.find((x) => inWindow(b, x));
    return p ? { ...b, off: true, offNote: p.name } : b;
  });
  const extra = [];
  for (const m of makeups) {
    for (const src of m.source || []) {
      all.filter((b) => b.kind !== 'custom' && b.day === weekdayOf(src.date) && inWindow(b, src))
        .forEach((b) => extra.push({ ...b, makeup: src.date }));
    }
  }
  const blocks = [...own, ...extra].sort((a, b) => a.start - b.start);
  const exams = finals.filter(({ exam }) => exam.date === iso);
  return { iso, wd, holiday, partial, makeups, inTerm, blocks, exams,
    empty: !blocks.length && !holiday && !exams.length && !makeups.length && !partial.length };
}

function renderToday() {
  const host = $('#today-body');
  if (!host) return;
  if (App.weather === undefined) loadWeather().then(() => { if (store.view === 'today') renderToday(); });
  const now = istanbulNow();
  const todayISO = istanbulToday();
  const all = planBlocks();
  const finals = App.exams ? examPlan().rows : [];
  const count = App.todayDays || 7;
  const plans = Array.from({ length: count }, (_, i) => dayPlan(addDaysISO(todayISO, i), all, finals));

  const status = (b) => {
    if (now.min >= b.end) return { label: 'done', cls: 'past' };
    if (now.min >= b.start) return { label: `ends ${hhmm(b.end)}`, cls: 'live' };
    const wait = b.start - now.min;
    return { label: wait < 90 ? `in ${durText(wait)}` : `at ${hhmm(b.start)}`, cls: '' };
  };
  const classRow = (b, live) => {
    const s = b.off ? { label: 'holiday', cls: 'off' } : live ? status(b) : { label: '', cls: '' };
    // attendance is marked here, on the day itself; earlier days are in Grades → Past attendance
    const att = live && !b.off && b.kind === 'sel' && b.courseCode
      ? attButtons(b.courseCode, `${todayISO}|${b.crn}|${b.start}`, gradeState(b.courseCode).att[`${todayISO}|${b.crn}|${b.start}`]) : '';
    const tag = b.makeup ? `<span class="today-tag">make-up for ${esc(dayLabel(b.makeup))}</span>` : '';
    return `<div class="today-row ${s.cls}${att ? ' has-att' : ''}">
      <span class="today-time">${esc(hhmm(b.start))}<small>${esc(hhmm(b.end))}</small></span>
      <span class="today-main">
        <span class="today-code c${b.color}">${esc(b.code)}${b.group && b.group !== '0' ? ` ${esc(b.group)}` : ''}</span>
        ${b.where ? `<span class="today-where">${esc(b.where)}</span>` : ''}${tag}
      </span>
      <span class="today-status">${esc(s.label)}</span>${att}
    </div>`;
  };
  const examRow = ({ exam, sec }) => `<div class="today-row exam">
    <span class="today-time">${exam.start !== null && exam.start !== undefined ? esc(hhmm(exam.start)) : '—'}<small>exam</small></span>
    <span class="today-main"><span class="today-code c${(entry(sec.course.code) || {}).color || 0}">${esc(sec.course.code)}</span>
      <span class="today-where">${esc(exam.place || (exam.start === null || exam.start === undefined ? 'time in BannerWeb' : ''))}</span></span>
    <span class="today-status"></span></div>`;

  const cards = [];
  for (let i = 0; i < plans.length; i += 1) {
    const d = plans[i];
    const title = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : DAYS_FULL[d.wd];
    // Saturday + Sunday with nothing on either: one quiet "Weekend" card
    const next = plans[i + 1];
    if (d.wd === 5 && next && next.wd === 6 && d.empty && next.empty) {
      cards.push(`<section class="day-card quiet"><header class="day-head"><h3>Weekend</h3><span class="day-party" title="It's the weekend">${fitIcon('party')}</span><span class="day-date">${esc(dayLabel(d.iso))} – ${esc(dayLabel(next.iso))}</span>
        <span class="day-wxs">${wxChip(d.iso)}${wxChip(next.iso)}</span></header>${fitLine(d.iso)}</section>`);
      i += 1;
      continue;
    }
    const cal = App.calendar;
    let body;
    if (d.holiday) {
      const hi = holidayGreeting(d.holiday.name);
      body = `<p class="day-note holiday">${fitIcon('party')} Holiday · ${esc(d.holiday.name)}${hi ? ` — ${esc(hi)}` : ''}</p>`;
    } else if (d.makeups.length || d.partial.length) {
      const notes = [];
      d.partial.forEach((p) => notes.push(`<p class="day-note holiday">${fitIcon('party')} ${esc(p.name)} — classes${esc(windowText(p))} are off</p>`));
      d.makeups.forEach((m) => notes.push(`<p class="day-note makeup">Make-up day: runs ${(m.source || []).map((x) => `${esc(dayLabel(x.date))}${esc(windowText(x))}`).join(' and ')} classes${d.blocks.some((b) => b.makeup) ? '' : ' (none of yours)'}</p>`));
      body = notes.join('');
    } else if (d.empty) {
      body = `<p class="day-note">${d.inTerm || !cal ? 'No classes' : `No classes — ${esc(cal.name || 'this term')} runs ${esc(fmtDate(cal.classesStart))} – ${esc(fmtDate(cal.classesEnd))}`}</p>`;
    } else {
      body = '';
    }
    cards.push(`<section class="day-card${i === 0 ? ' is-today' : ''}${d.empty || (d.holiday && !d.blocks.length) ? ' quiet' : ''}${d.holiday ? ' is-holiday' : ''}">
      <header class="day-head"><h3>${esc(title)}</h3>${d.wd >= 5 ? `<span class="day-party" title="It's the weekend">${fitIcon('party')}</span>` : ''}<span class="day-date">${esc(dayLabel(d.iso, i < 2))}</span>${wxChip(d.iso) ? `<span class="day-wxs">${wxChip(d.iso)}</span>` : ''}</header>
      ${fitLine(d.iso)}
      ${d.blocks.map((b) => classRow(b, i === 0)).join('')}${d.exams.map(examRow).join('')}${body}
    </section>`);
  }

  host.innerHTML = `
    <nav class="quick-links" aria-label="Quick links">
      <a class="btn" href="https://suis.sabanciuniv.edu/prod/twbkwbis.P_WWWLogin" target="_blank" rel="noopener">BannerWeb</a>
      <a class="btn" href="https://mysu.sabanciuniv.edu" target="_blank" rel="noopener">MySU</a>
      <a class="btn" href="https://sucourse.sabanciuniv.edu" target="_blank" rel="noopener">SUCourse</a>
      <button type="button" class="btn quiet" data-view="links">All links</button>
    </nav>
    ${tt().order.length || customEvents().length ? '' : '<p class="empty-note">Add courses in the Timetable tab and your classes show up here, day by day.</p>'}
    ${cards.join('')}
    ${count < 28 ? '<button type="button" class="btn quiet" id="today-more">Show the next 7 days</button>' : ''}`;
}

/* --------------------------------------------------------------- rooms view */

/* The Rooms tab lists teaching rooms on the Tuzla and Altunizade campuses. The booking system also has
   Karaköy, outdoor areas, the sports centre, labs-only buildings and University Center tables; those
   are left out. The course schedule writes Altunizade rooms as "Altunizade Campus 104" where the
   booking system writes "ALT 104": both become ALT, so each room shows once (likewise SUSAM). */
const ROOM_HIDDEN_BUILDINGS = new Set(['KCC', 'OUT', 'SC', 'SUNUM', 'COA']);
const ROOM_KEEP = { UC: () => new Set(['UC G030']) };   // only G030 is a classroom; the rest are study tables
// SUSAM (the schedule's "Art and Research Center"): only the rooms courses are taught in
ROOM_KEEP.SUSAM = () => new Set([...roomIndex().keys()].filter((r) => r.startsWith('SUSAM ')));
const ROOM_ALIAS = [[/^Altunizade Campus\s+/, 'ALT '], [/^Art and Research Center\s+/, 'SUSAM ']];

function canonRoom(place) {
  let name = (place || '').trim();
  for (const [re, to] of ROOM_ALIAS) name = name.replace(re, to);
  return name;
}

function roomShown(room) {
  const b = buildingOf(room);
  if (ROOM_HIDDEN_BUILDINGS.has(b)) return false;
  if (ROOM_KEEP[b]) return ROOM_KEEP[b]().has(room);
  const info = App.bookings && App.bookings.rooms ? App.bookings.rooms[room] : null;
  // FASS: classrooms only (and G062, the auditorium classes are taught in), no psychology or computer labs, studios or gallery
  if (b === 'FASS') return !info || /Classroom|Auditorium/.test(info.cat);
  // FENS is full of research labs: only the ones with a class this term are rooms a student looks for
  return b !== 'FENS' || !info || info.cat !== 'Laboratory' || roomIndex().has(room);
}

/** Room name → its classes from the schedule; a shared place ("ALT 202 / FMAN G013") counts for both rooms. */
function roomIndex() {
  if (App.roomIdx && App.roomIdx.src === App.idx) return App.roomIdx.map;
  const map = new Map();
  for (const [place, list] of App.idx.rooms) {
    if (!place) continue;
    for (const part of place.split(/\s+\/\s+/)) {
      const name = canonRoom(part);
      if (!name) continue;
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(...list);
    }
  }
  App.roomIdx = { src: App.idx, map };
  return map;
}

function roomList() {
  const names = new Set(roomIndex().keys());
  if (App.bookings) Object.keys(App.bookings.rooms || {}).forEach((r) => names.add(canonRoom(r)));
  return [...names].filter(roomShown).sort((a, b) => naturalKey(a).localeCompare(naturalKey(b)));
}

/* Room bookings (scraper/bookings.py → data/bookings.json): everything booked on a room through the
   university's room system for this week and next. Course sections are already in the schedule; the
   rest — club events, office and review hours, extra exams — are "events", without who booked them. */
async function loadBookings() {
  if (App.bookings !== undefined) return App.bookings;
  if (window.SUMODS_DATA) { App.noClasses = window.SUMODS_DATA.noClasses || []; return (App.bookings = window.SUMODS_DATA.bookings || null); }
  App.noClasses = await fetchJSON('data/no-classes.json').catch(() => []);
  App.bookings = await fetchJSON('data/bookings.json').catch(() => null);
  return App.bookings;
}

/** The Mondays the bookings file covers (ISO dates), this week first. */
function bookingWeeks() {
  const bk = App.bookings;
  if (!bk) return [];
  const weeks = [];
  for (let d = bk.from; d <= bk.to; d = addDaysISO(d, 7)) weeks.push(d);
  const thisMonday = addDaysISO(istanbulToday(), -istanbulNow().day);
  return weeks.filter((w) => addDaysISO(w, 6) >= thisMonday);
}

/** The non-course bookings of a room in the week starting on monday: one entry per day it happens. */
function roomEvents(room, monday) {
  const bk = App.bookings;
  if (!bk) return [];
  const out = [];
  for (const b of bk.bookings) {
    if (canonRoom(b.room) !== room || !/^[A-Z]/i.test(b.id)) continue;
    for (let i = 0; i < 7; i++) {
      const date = addDaysISO(monday, i);
      if (date < b.from || date > b.to || !b.days.includes(i)) continue;
      const info = bk.events[b.id] || {};
      out.push({ ...b, date, day: i, title: info.title || 'Booked' });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}

/** Weeks without classes that the university's data doesn't show, kept by hand in data/no-classes.json. */
const classBreak = (code, iso) => (App.noClasses || []).find((x) => code.startsWith(x.codes) && iso >= x.from && iso <= x.to) || null;

/** Is the week starting on monday one of the selected term's own? Weeks before its first class, or long after it, are not. */
function weekInTerm(monday) {
  const cal = App.calendar;
  return !!(cal && cal.classesStart && addDaysISO(monday, 6) >= cal.classesStart && monday <= addDaysISO(cal.examsEnd || cal.classesEnd, 35));
}

/** The classes and finals held in a room in one real week, one entry per date. The schedule lists every group of the term, also those that
 * met only in its first weeks (the preparatory year changes groups half-way), so the dated bookings decide. mcp.php repeats these rules. */
function roomWeekClasses(room, monday) {
  const cal = App.calendar, out = [], breaks = new Set();
  const dated = ((App.bookings && App.bookings.bookings) || []).filter((b) => canonRoom(b.room) === room && /^\d/.test(b.id));
  const list = roomIndex().get(room) || [];
  for (let i = 0; i < 7; i++) {
    const date = addDaysISO(monday, i);
    if (date < cal.classesStart || (cal.holidays || []).some((h) => h.date === date)) continue;
    const off = (cal.partial || []).filter((x) => x.date === date), made = (cal.makeups || []).filter((x) => x.date === date).flatMap((x) => x.source || []);
    for (const { sec, m } of list) {
      const own = m.day === i && !off.some((x) => inWindow(m, x));
      if (!own && !made.some((src) => weekdayOf(src.date) === m.day && inWindow(m, src))) continue;
      const booked = dated.some((b) => b.id === sec.crn && b.start === m.start && b.days.includes(m.day) && b.from <= date && date <= b.to);
      if (!booked && (dated.length || date > cal.classesEnd)) continue;
      const pause = classBreak(sec.course.code, date);
      if (pause) { breaks.add(pause.note); continue; }
      out.push({ sec, day: i, start: m.start, end: m.end });
    }
    ((App.exams && App.exams.list) || []).filter((e) => e.date === date && e.start != null && e.end != null && String(e.place || '').split(/,\s*|\s+\/\s+/).some((r) => canonRoom(r) === room))
      .forEach((e) => out.push({ exam: e, day: i, start: e.start, end: e.end }));
  }
  return { list: out, breaks: [...breaks] };
}

function buildingOf(place) {
  const parts = place.split(' ');
  return parts.length > 1 ? parts.slice(0, -1).join(' ') : place;
}

function renderRooms() {
  if (App.bookings === undefined) loadBookings().then(() => { if (store.view === 'rooms') renderRooms(); });
  const filter = fold($('#room-search').value.trim());
  const rooms = roomList().filter((r) => !filter || fold(r).includes(filter));
  const byBuilding = new Map();
  rooms.forEach((r) => {
    const b = buildingOf(r);
    if (!byBuilding.has(b)) byBuilding.set(b, []);
    byBuilding.get(b).push(r);
  });
  $('#room-free').innerHTML = `<p class="cat-sub">${rooms.length} room${rooms.length === 1 ? '' : 's'}. Pick one to see its full week.</p>`
    + [...byBuilding.entries()].map(([b, rs]) => `<div class="building">${esc(b)}</div><div class="room-list">${
      rs.map((r) => `<button class="room-btn" type="button" data-room="${esc(r)}" aria-pressed="${App.room === r}">${esc(r.replace(b, '').trim() || r)}</button>`).join('')
    }</div>`).join('');

  const wrap = $('#room-grid-wrap');
  if (!App.room) { wrap.innerHTML = '<p class="empty-note">Pick a room to see its week.</p>'; return; }
  const weeks = bookingWeeks().filter(weekInTerm);
  if (!weeks.includes(App.roomWeek)) App.roomWeek = weeks[0] || null;
  // a real week when the bookings cover one of this term's; otherwise the term's typical week, without dates
  const real = App.roomWeek ? roomWeekClasses(App.room, App.roomWeek) : null;
  const meetings = real ? real.list : (roomIndex().get(App.room) || []).map(({ sec, m }) => ({ sec, day: m.day, start: m.start, end: m.end }));
  const classes = meetings.filter((x) => x.sec).length, finals = meetings.length - classes;
  const tint = (code) => Math.abs([...code.split(' ')[0]].reduce((h, ch) => h * 31 + ch.charCodeAt(0), 7)) % COLORS;
  const blocks = meetings.map(({ sec, exam, day, start, end }, i) => ({
    id: `r:${i}`, kind: 'room', day, start, end, color: tint(sec ? sec.course.code : exam.code),
    code: sec ? sec.component.code : `${exam.code} final`, group: sec ? sec.group : exam.section && exam.section !== '0' ? exam.section : '', where: sec ? sec.people[0] || '' : '',
  }));
  const terms = App.index.terms.map((t) => t.code);
  const nowTerm = App.calendar && App.calendar.classesStart > istanbulToday() ? terms[terms.indexOf(App.idx.term) + 1] : defaultTermCode(App.index.terms);
  const events = App.roomWeek ? roomEvents(App.room, App.roomWeek) : [];
  events.forEach((ev, i) => blocks.push({ id: `rb:${i}`, kind: 'room', day: ev.day, start: ev.start, end: ev.end,
    color: 7, code: ev.title, group: '', where: '', cls: 'booking' }));
  const info = App.bookings && App.bookings.rooms ? App.bookings.rooms[App.room] : null;
  const thisWeek = addDaysISO(istanbulToday(), -istanbulNow().day);
  const facts = info ? [info.desc, info.cap ? `${info.cap} seats` : ''].filter(Boolean).join(' · ') : '';
  const weekLabel = (w) => { const end = addDaysISO(w, 6); return `${dayLabel(w, false)} – ${dayLabel(end, false)}`; };
  wrap.innerHTML = `<h3 class="building">${esc(App.room)} — ${classes} class${classes === 1 ? '' : 'es'} ${real ? 'that week' : 'a week'}${finals ? `, ${finals} final${finals === 1 ? '' : 's'}` : ''}${events.length ? `, ${events.length} other booking${events.length === 1 ? '' : 's'}` : ''}</h3>
    ${facts ? `<p class="cat-sub">${esc(facts)}</p>` : ''}
    ${!real && nowTerm && nowTerm !== App.idx.term ? `<p class="cat-sub">A usual week in ${esc(App.idx.name)}, not this week. <button type="button" class="linkish" data-room-term="${nowTerm}">See this week (${esc(termLabel(nowTerm))})</button></p>` : ''}
    ${real ? real.breaks.map((x) => `<p class="cat-sub">${esc(x)}</p>`).join('') : ''}
    ${weeks.length ? `<div class="room-weeks seg" role="group" aria-label="Week">${weeks.map((w, k) => `<button type="button" class="chip-btn" data-room-week="${w}" aria-pressed="${w === App.roomWeek}">${w === thisWeek ? 'This week' : w === addDaysISO(thisWeek, 7) ? 'Next week' : esc(weekLabel(w))}</button>`).join('')}</div>` : ''}
    <div class="card grid-card" id="room-grid"></div>
    ${events.length ? `<div class="card room-bookings"><h4>Other bookings · ${esc(weekLabel(App.roomWeek))}</h4>
      <table><tbody>${events.map((ev) => `<tr><td class="nw"><b>${esc(dayLabel(ev.date))}</b></td><td class="nw">${esc(hhmm(ev.start))}–${esc(hhmm(ev.end))}</td>
        <td>${esc(ev.title)}${ev.from !== ev.to ? ' <span class="gr-muted">· weekly</span>' : ''}</td></tr>`).join('')}</tbody></table>
      <p class="gr-muted small-note">From the university's room booking system, updated ${esc(dayLabel(App.bookings.updated.slice(0, 10)))}. Some Turkish letters come through as “·” there.</p></div>`
      : App.bookings && real ? '<p class="gr-muted small-note">No other bookings on this room that week.</p>' : ''}`;
  renderGrid($('#room-grid'), blocks, { orientation: orientation(), nowLine: App.roomWeek === thisWeek });
}

/* ------------------------------------------------------------------ plan B */

/** Sections the student moved off because they were full (tt().tried): not offered again unless they ask. */
function triedCrns() {
  const mine = new Set(selectedSections({ includeHidden: true }).map((s) => s.crn));
  return (tt().tried || []).filter((crn) => !mine.has(crn)).map((crn) => App.idx.byCrn.get(crn)).filter(Boolean);
}

const isFull = (sec) => { const s = seatInfo(sec.crn); return !!s && s.remaining <= 0; };

/**
 * What to enter instead of `sec` when it's full, best first: [{ sels: { code: sel }, changed: [sections], full, same, newDays }].
 * Other sections of the same course come first, with the lecture or recitation that has to change along with them. Only when none of
 * them has a seat do the other courses move too.
 */
function backupsFor(sec) {
  const { course, component } = sec, code = course.code, current = entry(code).sel;
  const avoid = new Set([sec.crn, ...triedCrns().map((s) => s.crn)]);
  const busy = isWaivedClash(code) ? [] : finderBusy(new Set([code]));
  const rest = course.components.filter((c) => c !== component).sort((a, b) => (b.type === '') - (a.type === ''));
  const days = new Set([...finderBusy(new Set([code])), ...Object.values(current).flatMap((crn) => (App.idx.byCrn.get(crn) || { meetings: [] }).meetings)].map((m) => m.day));

  // the course's other components around `s`: what's picked now if it can stay, else the first that fits
  const complete = (s, seatsOnly) => {
    const walk = (i, picked) => {
      if (i === rest.length) return picked;
      const comp = rest[i], lecture = picked.find((x) => x.component.type === '');
      const list = comp.type === '' ? comp.sections.filter((l) => compatible(course, l, s)) : compatibleSections(course, comp, lecture);
      const sorted = list.filter((x) => !avoid.has(x.crn) && !(seatsOnly && x.crn !== current[comp.type] && isFull(x)))
        .sort((a, b) => (b.crn === current[comp.type]) - (a.crn === current[comp.type]) || isFull(a) - isFull(b));
      for (const x of sorted) {
        // a clash that's already in the timetable isn't the backup's fault
        if ((x.crn !== current[comp.type] && overlapsAny(x.meetings, busy)) || picked.some((p) => overlapsAny(x.meetings, p.meetings))) continue;
        const done = walk(i + 1, picked.concat(x));
        if (done) return done;
      }
      return null;
    };
    return walk(0, [s]);
  };
  const option = (sels, changed) => ({ sels, changed, full: changed.some(isFull), same: changed.length === 1 && changed[0].sig === sec.sig,
    newDays: [...new Set(changed.flatMap((s) => s.meetings.map((m) => m.day)))].filter((d) => !days.has(d)).sort() });

  const lecture = component.type === '' ? null : App.idx.byCrn.get(current['']);
  const pool = component.type === '' || !lecture ? component.sections
    : [...new Set([...compatibleSections(course, component, lecture), ...component.sections])];
  const list = pool.filter((s) => !avoid.has(s.crn) && !overlapsAny(s.meetings, busy)).map((s) => {
    const picked = complete(s, true) || complete(s, false);
    if (!picked) return null;
    const sel = Object.fromEntries(picked.map((x) => [x.component.type, x.crn]));
    return option({ [code]: sel }, picked.filter((x) => x.crn !== current[x.component.type]));
  }).filter(Boolean);
  const start = (s) => (s.meetings[0] ? s.meetings[0].day * 1440 + s.meetings[0].start : 0);
  const left = (b) => (seatInfo(b.changed[0].crn) || { remaining: 0 }).remaining;
  list.sort((a, b) => a.full - b.full || a.changed.length - b.changed.length || b.same - a.same || a.newDays.length - b.newDays.length
    || Math.abs(start(a.changed[0]) - start(sec)) - Math.abs(start(b.changed[0]) - start(sec)) || left(b) - left(a));
  if (list.some((b) => !b.full) || isWaivedClash(code)) return list;

  const fit = fitCourse(code, { seatsOnly: true, avoid });
  if (!fit) return list;
  const sels = { [code]: fit.sel };
  (fit.moved || []).forEach((c) => { sels[c] = fit.picks[c]; });
  const changed = Object.entries(sels).flatMap(([c, sel]) => Object.entries(sel).filter(([type, crn]) => crn !== tt().courses[c].sel[type]).map(([, crn]) => App.idx.byCrn.get(crn)));
  return [option(sels, changed), ...list];
}

const whenText = (sec) => (sec.meetings.length ? sec.meetings.map((m) => `${DAYS[m.day]} ${clock(m.start)}–${clock(m.end)}`).join(', ') : 'time not announced');

/** The section `s` takes the place of, in the timetable as it is now. */
const replacedBy = (s) => App.idx.byCrn.get((entry(s.course.code) || { sel: {} }).sel[s.component.type]);

function planBHTML(r, open) {
  const list = App.planB.get(r.crn), same = r.sec.component.sections.length;
  if (!list.length) return `<p class="crn-b none">No backup: ${same === 1 ? 'it\'s the only section' : 'no other section fits your week'}.</p>`;
  const best = list[0], mine = (s) => s.course === r.sec.course;
  const name = (s) => (mine(s) ? `${typeTag(s.component.label) || 'LEC'} ${s.group}` : `${s.component.code} ${s.group}`);
  const when = best.same ? 'same time' : best.changed.length === 1 ? whenText(best.changed[0]) : '';
  const lead = best.full ? 'the sections that fit are full too'
    : `<b>${best.changed.map((s) => esc(s.crn)).join(' + ')}</b> ${esc(best.changed.map(name).join(' + '))}${when ? `, ${esc(when)}` : ''}`;
  const why = (b) => [b.same ? 'Same time' : '', b.newDays.length ? `Adds ${b.newDays.map((d) => DAYS_FULL[d]).join(' and ')} to your week` : '',
    b.changed.length > 1 ? `Replaces ${b.changed.map((s) => (replacedBy(s) || {}).crn).filter(Boolean).join(' and ')}: drop any you already have` : ''].filter(Boolean).join('. ');
  return `<details class="crn-b" data-b="${esc(r.crn)}"${open || isFull(r.sec) ? ' open' : ''}>
    <summary>${isFull(r.sec) && !best.full ? 'It\'s full. Enter' : 'If full:'} ${lead}${list.length > 1 ? ` <span class="n">+${list.length - 1} more</span>` : ''}</summary>
    <ul>${list.slice(0, 5).map((b, i) => `<li><div>${b.changed.map((s) => `<button type="button" class="crn-alt" data-crn="${esc(s.crn)}"><b>${esc(s.crn)}</b> ${esc(s.component.code)} ${esc(s.group)} · ${esc(whenText(s))} <span class="nw">${seatBadge(s.crn)}<span class="crn-copy">copy</span></span></button>`).join('')}
      ${why(b) ? `<small>${esc(why(b))}.</small>` : ''}</div><button type="button" class="btn small" data-b-use="${i}">Switch to it</button></li>`).join('')}</ul>
    ${list.length > 5 ? `<small>${list.length - 5} more in the course's section picker.</small>` : ''}</details>`;
}

/** The section was full: put backup number `i` in the timetable. */
function useBackup(crn, i) {
  const b = (App.planB.get(crn) || [])[i], from = App.idx.byCrn.get(crn);
  if (!b) return;
  pushUndo(`switch ${from.component.code} ${from.group}`);
  Object.entries(b.sels).forEach(([code, sel]) => { entry(code).sel = { ...sel }; });
  tt().tried = [...new Set([...(tt().tried || []), crn])];
  save();
  render();
  App.crnNote = { from, now: b.changed };
  renderCrns();
  $('#crn-body').scrollTop = 0;
}

/** The CRN list as text, for a phone's notes app: each section with its first backups. */
const planBText = () => crnRows().map((r) => {
  const open = (App.planB.get(r.crn) || []).filter((b) => !b.full).slice(0, 2).map((b) => b.changed.map((s) => `${s.crn} (${s.component.code} ${s.group})`).join(' + '));
  return `${r.label}: ${r.crn}${App.planB.has(r.crn) ? `\n   if full: ${open.join(', or ') || 'no backup, enter it first'}` : ''}`;
}).join('\n');

/** While the list is open, keeps the seats of what's on it fresh, if the live service answers. */
async function watchCrnSeats() {
  clearTimeout(App.crnTimer);
  const isOpen = () => $('#dlg-crn').open;
  if (!LIVE_SEATS || !isOpen() || registrationOver()) return;
  const crns = [...new Set(crnRows().flatMap((r) => [r.crn, ...(App.planB.get(r.crn) || []).slice(0, 2).flatMap((b) => b.changed.map((s) => s.crn))]))].slice(0, 36);
  const state = () => crns.map((c) => (seatInfo(c) || {}).remaining).join();
  const before = state();
  for (let i = 0; i < crns.length; i += 12) if (!await refreshSeats(crns.slice(i, i + 12))) return;
  if (!isOpen()) return;
  if (state() !== before && !$('#crn-paste').value) renderCrns();
  App.crnTimer = setTimeout(watchCrnSeats, Math.max(10, App.seatsPollSeconds || 10) * 1000);
}

/* --------------------------------------------------------------- CRN dialog */

function crnRows() {
  const rows = [];
  for (const code of tt().order) {
    const e = tt().courses[code];
    const course = App.idx.byCode.get(code);
    if (!e || e.hidden || !course) continue;
    const reg = registrationDay(code);
    for (const comp of course.components) {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      const last = sec && comp === (course.lecture || course.components[0]) ? lastFill(code) : null;
      if (sec) rows.push({ sec, crn: sec.crn, label: `${comp.code} ${sec.group}`, fill: last && last.early ? `${last.text} in ${termLabel(last.term)}` : '', day: needsApproval(code) ? 'approval' : reg && reg.day });
    }
  }
  return rows;
}

function openCrnDialog() {
  App.crnNote = null;
  renderCrns();
  $('#dlg-crn').showModal();
  watchCrnSeats();
  loadExtras().then(() => { if ($('#dlg-crn').open && !$('#crn-paste').value) renderCrns(); });      // for the "filled early" tags
}

function renderCrns() {
  const rows = crnRows();
  const open = new Set($$('#crn-body [data-b][open]').map((d) => d.dataset.b));
  const withB = rows.length > 0 && !registrationOver() && !readonlyMode();
  App.planB = new Map(withB ? rows.filter((r) => r.day !== 'approval').map((r) => [r.crn, backupsFor(r.sec)]) : []);
  const first = rows.filter((r) => App.planB.has(r.crn) && !App.planB.get(r.crn).some((b) => !b.full));
  const tried = withB ? triedCrns() : [];
  $('#crn-body').innerHTML = `
    <p>Tap a CRN to copy it — BannerWeb's add/drop worksheet takes them one box at a time.${withB ? ' Under each is what to enter if it\'s full.' : ''}</p>
    ${App.crnNote ? `<div class="crn-note" role="status">${esc(`${App.crnNote.from.component.code} ${App.crnNote.from.group}`)} is out of your timetable. Enter now: <button type="button" class="linkish" id="crn-undo">Undo</button>
      ${App.crnNote.now.map((s) => `<button type="button" class="crn-alt" data-crn="${esc(s.crn)}"><b>${esc(s.crn)}</b> ${esc(s.component.code)} ${esc(s.group)}<span class="crn-copy">copy</span></button>`).join('')}</div>` : ''}
    ${first.length ? `<p class="crn-first"><b>Enter first:</b> ${first.map((r) => esc(r.label)).join(', ')}. ${first.length === 1 ? 'It has' : 'They have'} no backup with seats.</p>` : ''}
    <div class="crn-list">${(() => {
      if (!rows.length) return '<p class="empty-note">No courses in this timetable yet.</p>';
      const grouped = App.regdays && myPrograms().length;
      const buckets = grouped ? [1, 2, 3, 'approval', null] : [undefined];
      return buckets.map((day) => {
        const list = grouped ? rows.filter((r) => (r.day || null) === day) : rows;
        if (!list.length) return '';
        const heading = !grouped ? '' : `<h3 class="side-head">${day === 'approval' ? 'Special approval — request, don\'t register' : day ? `Day ${day}` : 'Not on the registration list'}</h3>`;
        return heading + list.map((r) => `<button class="crn-row" type="button" data-crn="${esc(r.crn)}">
          <span class="crn-num">${esc(r.crn)}</span><span class="crn-for">${esc(r.label)}${r.fill ? `<small class="crn-early">${esc(r.fill)}</small>` : ''}</span>${seatBadge(r.crn)}<span class="crn-copy">copy</span>
        </button>${App.planB.has(r.crn) ? planBHTML(r, open.has(r.crn)) : ''}`).join('');
      }).join('');
    })()}</div>
    ${tried.length ? `<p class="cat-sub">Not offered as a backup, because you moved off ${tried.length === 1 ? 'it' : 'them'}: ${tried.map((s) => `${esc(s.component.code)} ${esc(s.group)}`).join(', ')}. <button type="button" class="linkish" id="crn-retry">Offer ${tried.length === 1 ? 'it' : 'them'} again</button></p>` : ''}
    ${rows.length ? `<div class="crn-tools"><button class="btn" id="crn-copy-all" type="button">Copy the whole list</button>${withB ? '<button class="btn" id="crn-copy-b" type="button">Copy with backups</button>' : ''}</div>` : ''}
    ${withB && seatsStamp() ? `<p class="cat-sub">Seats ${esc(seatsStamp().replace(/^seats /, ''))}. BannerWeb has the last word.</p>` : ''}
    <p style="margin-top:16px">Or paste CRNs from a friend to load their timetable:</p>
    <textarea class="paste" id="crn-paste" placeholder="10190 10195 10842"></textarea>
    <div class="dlg-foot" style="padding-left:0;padding-right:0">
      <button class="btn primary" id="crn-load" type="button">Load these CRNs</button>
    </div>`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function loadCrns(text, { silent = false } = {}) {
  const crns = (text.match(/\d{5}/g) || []);
  if (!crns.length) { toast('No CRNs found in that text'); return; }
  pushUndo('load CRNs');
  const t = tt();
  let added = 0, missing = 0;
  for (const crn of crns) {
    const sec = App.idx.byCrn.get(crn);
    if (!sec) { missing += 1; continue; }
    const code = sec.course.code;
    if (!t.courses[code]) {
      t.courses[code] = { color: nextColor(), hidden: false, sel: {} };
      t.order.push(code);
      added += 1;
    }
    t.courses[code].sel[sec.component.type] = crn;
  }
  // fill components the list didn't mention
  for (const code of t.order) {
    const course = App.idx.byCode.get(code);
    const e = t.courses[code];
    for (const comp of course.components) {
      if (e.sel[comp.type] && App.idx.byCrn.has(e.sel[comp.type])) continue;
      const lecture = App.idx.byCrn.get(e.sel['']);
      const options = compatibleSections(course, comp, lecture);
      const occupied = occupiedMeetings(code);
      let pick = options[0], best = Infinity;
      options.forEach((s, i) => {
        const score = clashMinutes(s.meetings, occupied) * 100 + i;
        if (score < best) { pick = s; best = score; }
      });
      if (pick) e.sel[comp.type] = pick.crn;
    }
  }
  save();
  render();
  if (!silent) toast(`${added} course${added === 1 ? '' : 's'} loaded${missing ? `, ${missing} CRN${missing === 1 ? '' : 's'} not in ${App.idx.name}` : ''}`,
    { action: 'Undo', onAction: undo });
}

/* ------------------------------------------------------------ the arranger */

function optimise(opts) {
  const codes = tt().order.filter((c) => !tt().courses[c].hidden && App.idx.byCode.has(c));
  if (!codes.length) return { results: [], empty: true };

  const sets = codes.map((code) => {
    const course = App.idx.byCode.get(code);
    const current = tt().courses[code].sel;
    const combos = courseCombos(course, { current, keepLecture: opts.keepLecture, limit: 1500 });
    combos.forEach((cb) => {
      cb.code = code;
      cb.changes = Object.keys(cb.sel).filter((k) => cb.sel[k] !== current[k]).length;
      cb.days = new Set(cb.meetings.map((m) => m.day)).size;
      cb.early = cb.meetings.filter((m) => m.start < (opts.earliest || 0)).length;
    });
    combos.sort((a, b) => a.penalty - b.penalty || a.days - b.days || a.early - b.early || a.changes - b.changes);
    return combos;
  });
  const order = sets.map((s, i) => i).sort((a, b) => sets[a].length - sets[b].length);

  const W = {
    clash: 200000, full: 400000, link: 40000, freeDay: 9000, early: 2500, late: 2500, lunch: 1500, heavy: 2000,
    day: opts.fewerDays ? 1200 : 0, gap: opts.fewerGaps ? 1 : 0, change: 10,
  };
  const dayBusy = [[], [], [], [], [], [], []];
  customMeetings().forEach((m) => dayBusy[m.day].push(m));
  const picks = new Array(sets.length);
  let clashes = 0;
  let nodes = 0;
  const KEEP = 6;
  const LIMIT = 260000;
  const results = [];
  let cutoff = Infinity;

  const add = (cb) => {
    let extra = 0;
    const waived = isWaivedClash(cb.code);
    const pushed = [];
    for (const m of cb.meetings) {
      if (!waived) {
        for (const o of dayBusy[m.day]) if (!o._waived && m.start < o.end && o.start < m.end) extra += 1;
      }
      // only clone when the flag actually differs from the shared meeting object, so remove()
      // below can still find and splice out the exact reference it pushed
      const wrapped = waived ? { ...m, _waived: true } : m;
      dayBusy[m.day].push(wrapped);
      pushed.push(wrapped);
    }
    clashes += extra;
    cb._pushed = pushed;
    return extra;
  };
  const remove = (cb, extra) => {
    for (const m of cb._pushed) {
      const list = dayBusy[m.day];
      const i = list.indexOf(m);
      if (i >= 0) list.splice(i, 1);
    }
    cb._pushed = null;
    clashes -= extra;
  };

  const measure = () => {
    const stats = { clashes, days: 0, earliest: null, latest: null, gap: 0, freeDayMisses: [], early: 0, late: 0, lunch: 0, heavy: 0, maxDay: 0 };
    for (let d = 0; d < 7; d += 1) {
      const list = dayBusy[d].slice().sort((a, b) => a.start - b.start);
      if (!list.length) continue;
      stats.days += 1;
      if (opts.freeDays && opts.freeDays.includes(d)) stats.freeDayMisses.push(d);
      const first = list[0].start;
      const last = list.reduce((x, m) => Math.max(x, m.end), 0);
      stats.earliest = stats.earliest === null ? first : Math.min(stats.earliest, first);
      stats.latest = stats.latest === null ? last : Math.max(stats.latest, last);
      if (opts.earliest && first < opts.earliest) stats.early += 1;
      if (opts.latest && last > opts.latest) stats.late += 1;
      const classMins = list.reduce((n, m) => n + m.end - m.start + 10, 0);   // 50-minute slots count as hours
      stats.maxDay = Math.max(stats.maxDay, classMins);
      if (opts.maxDay && classMins > opts.maxDay) stats.heavy += 1;
      if (opts.lunch) {
        const busyAtLunch = list.some((m) => m.start < opts.lunch[1] && opts.lunch[0] < m.end);
        if (busyAtLunch) stats.lunch += 1;
      }
      let end = null;
      for (const m of list) {
        if (end !== null && m.start > end) stats.gap += Math.max(0, m.start - end - 10);
        end = end === null ? m.end : Math.max(end, m.end);
      }
    }
    return stats;
  };

  const scoreOf = (stats, chosen) => stats.clashes * W.clash
    + chosen.reduce((n, cb) => n + (cb ? cb.full : 0), 0) * W.full
    + chosen.reduce((n, cb) => n + (cb ? cb.penalty : 0), 0) * W.link
    + stats.freeDayMisses.length * W.freeDay
    + stats.early * W.early + stats.late * W.late + stats.lunch * W.lunch + stats.heavy * W.heavy
    + stats.days * W.day + stats.gap * W.gap
    + chosen.reduce((n, cb) => n + (cb ? cb.changes : 0), 0) * W.change;

  const lowerBound = () => clashes * W.clash
    + (opts.freeDays || []).filter((d) => dayBusy[d].length).length * W.freeDay
    + [0, 1, 2, 3, 4, 5, 6].filter((d) => dayBusy[d].length).length * W.day;

  const dfs = (i) => {
    if (nodes > LIMIT) return;
    if (i === order.length) {
      const stats = measure();
      const score = scoreOf(stats, picks);
      const signature = picks.map((cb) => Object.values(cb.sel).join('.')).join('|');
      if (results.some((r) => r.signature === signature)) return;
      results.push({ signature, score, stats, picks: picks.map((cb) => ({ code: cb.code, sel: { ...cb.sel } })) });
      results.sort((a, b) => a.score - b.score);
      results.length = Math.min(results.length, KEEP);
      if (results.length === KEEP) cutoff = results[KEEP - 1].score;
      return;
    }
    if (lowerBound() > cutoff) return;
    for (const cb of sets[order[i]]) {
      nodes += 1;
      if (nodes > LIMIT) return;
      const extra = add(cb);
      picks[order[i]] = cb;
      dfs(i + 1);
      remove(cb, extra);
      picks[order[i]] = null;
    }
  };
  dfs(0);

  return { results, limited: nodes > LIMIT };
}

function applyOption(result, label) {
  pushUndo('optimise');
  result.picks.forEach((pick) => { tt().courses[pick.code].sel = { ...pick.sel }; });
  save();
  render();
  toast(label || 'Timetable updated', { action: 'Undo', onAction: undo });
}

function optionSummary(stats) {
  const bits = [`${stats.days} day${stats.days === 1 ? '' : 's'}`];
  if (stats.earliest !== null) bits.push(`${hhmm(stats.earliest)}–${hhmm(stats.latest)}`);
  bits.push(stats.gap ? `${durText(stats.gap)} gaps` : 'no gaps');
  if (stats.maxDay) bits.push(`busiest day ${Math.round(stats.maxDay / 60)} h`);
  return bits;
}

const OPT_PRESETS = [['friday', 'Fridays off'], ['late', 'No early starts'], ['days', 'Fewer days'], ['lunch', 'Lunch free']];

/** Opens the optimiser; a preset from the panel sets its own rule on a clean form and runs straight away. */
function openOptimiser(preset) {
  if (preset) {
    $('#opt-earliest').value = preset === 'late' ? '640' : '0';
    $('#opt-latest').value = '0';
    $('#opt-maxday').value = '0';
    $('#opt-lunch').checked = preset === 'lunch';
    $('#opt-days').checked = preset === 'days';
    $('#opt-gaps').checked = preset !== 'days';
    $$('#dlg-arrange [data-day]').forEach((b) => b.setAttribute('aria-pressed', String(preset === 'friday' && b.dataset.day === '4')));
    runOptimiser();
  }
  $('#dlg-arrange').showModal();
}

function runOptimiser() {
  const opts = {
    keepLecture: $('#opt-keep').checked,
    fewerGaps: $('#opt-gaps').checked,
    fewerDays: $('#opt-days').checked,
    earliest: Number($('#opt-earliest').value) || 0,
    latest: Number($('#opt-latest').value) || 0,
    lunch: $('#opt-lunch').checked ? [12 * 60 + 40, 13 * 60 + 30] : null,
    maxDay: Number($('#opt-maxday').value) || 0,
    freeDays: $$('#dlg-arrange [data-day][aria-pressed="true"]').map((b) => Number(b.dataset.day)),
  };
  const host = $('#arrange-results');
  host.innerHTML = '<p class="cat-sub">Working through the combinations…</p>';
  setTimeout(() => {
    const { results, empty, limited } = optimise(opts);
    if (empty) { host.innerHTML = '<p class="empty-note">Add courses to your timetable first.</p>'; return; }
    if (!results.length) { host.innerHTML = '<p class="empty-note">No combination found.</p>'; return; }
    App.options = results;
    host.innerHTML = `<h3 class="side-head">${results.length} option${results.length === 1 ? '' : 's'}${limited ? ' (search cut short)' : ''}</h3>`
      + results.map((r, i) => {
        const flags = [];
        if (r.stats.clashes) flags.push(`${r.stats.clashes} clash${r.stats.clashes === 1 ? '' : 'es'}`);
        const fullCount = r.picks.reduce((n, pick) => n + Object.values(pick.sel).filter((crn) => { const s = seatInfo(crn); return s && s.remaining <= 0; }).length, 0);
        if (fullCount) flags.push(`${fullCount} full section${fullCount === 1 ? '' : 's'}`);
        r.stats.freeDayMisses.forEach((d) => flags.push(`${DAYS[d]} not free`));
        if (r.stats.early) flags.push('early start');
        if (r.stats.late) flags.push('late finish');
        if (r.stats.lunch) flags.push('lunch taken');
        if (r.stats.heavy) flags.push(`${r.stats.heavy} long day${r.stats.heavy === 1 ? '' : 's'}`);
        return `<div class="option" data-option="${i}" role="button" tabindex="0">
          <span class="option-rank">${i + 1}</span>
          <span class="option-main">
            <span class="option-stats">${optionSummary(r.stats).map((b) => `<span>${esc(b)}</span>`).join('')}</span>
            ${flags.length ? `<span class="option-flags">${esc(flags.join(', '))}</span>` : '<span class="option-ok">everything you asked for</span>'}
          </span>
          <span class="option-btns"><button type="button" class="option-plan" data-option-plan="${i}" title="Keep this plan as it is and save the option as a new plan">+ Plan</button>
          <span class="option-use">Use</span></span>
        </div>`;
      }).join('');
  }, 20);
}

/* ------------------------------------------------------------- custom events */

function openEventDialog(id) {
  const ev = customEvents().find((x) => x.id === id) || { id: null, title: '', day: 0, start: 17 * 60 + 40, end: 19 * 60 + 30, place: '', color: 7 };
  App.editingEvent = ev.id;
  $('#event-title').value = ev.title;
  $('#event-day').innerHTML = DAYS.slice(0, 6).map((d, i) => `<option value="${i}"${i === ev.day ? ' selected' : ''}>${DAYS_FULL[i]}</option>`).join('');
  $('#event-start').value = hhmm(ev.start);
  $('#event-end').value = hhmm(ev.end);
  $('#event-place').value = ev.place || '';
  $('#event-colors').innerHTML = Array.from({ length: COLORS }, (_, i) =>
    `<button type="button" class="c${i}" data-color="${i}" aria-pressed="${i === (ev.color ?? 7)}" aria-label="Colour ${i + 1}"></button>`).join('');
  $('#event-delete').hidden = !ev.id;
  $('#dlg-event').showModal();
  setTimeout(() => $('#event-title').focus(), 30);
}

function saveEvent() {
  const toMinutes = (v) => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
  const title = $('#event-title').value.trim() || 'Event';
  const start = toMinutes($('#event-start').value || '17:40');
  const end = toMinutes($('#event-end').value || '19:30');
  if (end <= start) { toast('The event has to end after it starts'); return false; }
  const swatch = $('#event-colors [aria-pressed="true"]');
  const color = swatch ? Number(swatch.dataset.color) : 7;
  pushUndo('event');
  const list = customEvents();
  const data = { title, day: Number($('#event-day').value), start, end, place: $('#event-place').value.trim(), color };
  const existing = App.editingEvent && list.find((x) => x.id === App.editingEvent);
  if (existing) Object.assign(existing, data);
  else list.push({ id: `e${Date.now().toString(36)}`, ...data });
  save();
  render();
  return true;
}

/* ------------------------------------------------------------ calendar export */

const ICS_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

function icsStamp(date, minutes) {
  const [y, m, d] = date.split('-').map(Number);
  return `${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}T${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}00`;
}

const icsDay = (date) => date.replace(/-/g, '');

function nextIsoDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** First `day` (0 = Monday) on or after an ISO date. */
function firstDayOnOrAfter(isoDate, day) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((day - ((d.getUTCDay() + 6) % 7) + 7) % 7));
  return d.toISOString().slice(0, 10);
}

function foldLine(line) {
  const out = [];
  let rest = line;
  while (rest.length > 73) {
    out.push(rest.slice(0, 73));
    rest = ` ${rest.slice(73)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

function buildICS({ start, end, classes = true, finals = true, reminders = false }) {
  const stamp = `${new Date().toISOString().replace(/[-:]/g, '').split('.')[0]}Z`;
  const holidays = (App.calendar && App.calendar.holidays) || [];
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SUMods//Sabanci timetable//EN', 'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(`SUMods ${App.idx.name}`)}`, 'X-WR-TIMEZONE:Europe/Istanbul',
    // Türkiye has kept a single +03 offset since 2016, so one standard component is enough
    'BEGIN:VTIMEZONE', 'TZID:Europe/Istanbul', 'BEGIN:STANDARD', 'DTSTART:20160908T000000',
    'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0300', 'TZNAME:+03', 'END:STANDARD', 'END:VTIMEZONE',
  ];
  const weekly = (uid, day, from, to, summary, place, description) => {
    const first = firstDayOnOrAfter(start, day);
    if (first > end) return;
    const skip = holidays.filter((h) => h.date >= start && h.date <= end
      && (new Date(`${h.date}T00:00:00Z`).getUTCDay() + 6) % 7 === day);
    lines.push('BEGIN:VEVENT', `UID:${uid}@sumods`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=Europe/Istanbul:${icsStamp(first, from)}`,
      `DTEND;TZID=Europe/Istanbul:${icsStamp(first, to)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${ICS_DAYS[day]};UNTIL=${icsDay(end)}T235900Z`,
      ...(skip.length ? [foldLine(`EXDATE;TZID=Europe/Istanbul:${skip.map((h) => icsStamp(h.date, from)).join(',')}`)] : []),
      foldLine(`SUMMARY:${icsText(summary)}`),
      ...(place ? [foldLine(`LOCATION:${icsText(place)}`)] : []),
      ...(description ? [foldLine(`DESCRIPTION:${icsText(description)}`)] : []),
      'END:VEVENT');
  };

  if (classes) {
    for (const code of tt().order) {
      const e = tt().courses[code];
      const course = App.idx.byCode.get(code);
      if (!e || e.hidden || !course) continue;
      for (const comp of course.components) {
        const sec = App.idx.byCrn.get(e.sel[comp.type]);
        if (!sec) continue;
        sec.meetings.forEach((m, i) => weekly(`${sec.crn}-${i}-${App.idx.term}`, m.day, m.start, m.end,
          `${comp.code} ${sec.group}`, m.place, `${course.title}\nCRN ${sec.crn}${sec.people.length ? `\n${sec.people.join(', ')}` : ''}`));
      }
    }
    customEvents().filter((ev) => !ev.hidden).forEach((ev) =>
      weekly(`${ev.id}-${App.idx.term}`, ev.day, ev.start, ev.end, ev.title, ev.place, ''));
  }

  if (reminders && App.calendar && App.calendar.registrationDays) {
    const allDay = (uid, date, until, summary, description) => lines.push('BEGIN:VEVENT', `UID:${uid}@sumods`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icsDay(date)}`, `DTEND;VALUE=DATE:${icsDay(nextIsoDay(until))}`,
      foldLine(`SUMMARY:${icsText(summary)}`), ...(description ? [foldLine(`DESCRIPTION:${icsText(description)}`)] : []),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;RELATED=START:PT9H', foldLine(`DESCRIPTION:${icsText(summary)}`), 'END:VALARM',
      'END:VEVENT');
    App.calendar.registrationDays.forEach((date, i) => {
      const due = crnRows().filter((r) => r.day === i + 1);
      allDay(`regday-${i + 1}-${App.idx.term}`, date, date,
        `Registration day ${i + 1}${due.length ? ` — ${due.length} CRN${due.length === 1 ? '' : 's'}` : ''}`,
        due.length ? due.map((r) => `${r.label}: ${r.crn}`).join('\n') : 'None of your courses open today.');
    });
    if (App.calendar.addDropStart) {
      allDay(`adddrop-${App.idx.term}`, App.calendar.addDropStart, App.calendar.addDropEnd || App.calendar.addDropStart, 'Add / drop', '');
    }
  }

  if (finals && App.exams) {
    for (const { exam, sec } of examPlan().rows) {
      const from = exam.start ?? 9 * 60;
      const to = exam.end ?? from + 120;
      lines.push('BEGIN:VEVENT', `UID:final-${sec.crn}-${App.idx.term}@sumods`, `DTSTAMP:${stamp}`,
        `DTSTART;TZID=Europe/Istanbul:${icsStamp(exam.date, from)}`,
        `DTEND;TZID=Europe/Istanbul:${icsStamp(exam.date, to)}`,
        foldLine(`SUMMARY:${icsText(`${sec.course.code} final`)}`),
        ...(exam.place ? [foldLine(`LOCATION:${icsText(exam.place)}`)] : []),
        foldLine(`DESCRIPTION:${icsText(`${sec.course.title}\nCRN ${sec.crn}`)}`),
        'END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/** Store-only zip, because the artifact host won't hand out a bare .ics. */
function zipOne(name, text) {
  const data = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const nameBytes = new TextEncoder().encode(name);
  let table = zipOne.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c >>> 0;
    }
    zipOne.table = table;
  }
  let crc = 0xFFFFFFFF;
  for (const byte of data) crc = table[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  crc = (crc ^ 0xFFFFFFFF) >>> 0;
  const head = new Uint8Array(30 + nameBytes.length);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, 0x04034b50, true); hv.setUint16(4, 20, true); hv.setUint16(12, 0x2821, true);
  hv.setUint32(14, crc, true); hv.setUint32(18, data.length, true); hv.setUint32(22, data.length, true);
  hv.setUint16(26, nameBytes.length, true);
  head.set(nameBytes, 30);
  const dir = new Uint8Array(46 + nameBytes.length);
  const dv = new DataView(dir.buffer);
  dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(14, 0x2821, true);
  dv.setUint32(16, crc, true); dv.setUint32(20, data.length, true); dv.setUint32(24, data.length, true);
  dv.setUint16(28, nameBytes.length, true);
  dir.set(nameBytes, 46);
  const tail = new Uint8Array(22);
  const ev = new DataView(tail.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true);
  ev.setUint32(12, dir.length, true); ev.setUint32(16, head.length + data.length, true);
  const out = new Uint8Array(head.length + data.length + dir.length + tail.length);
  out.set(head, 0); out.set(data, head.length); out.set(dir, head.length + data.length);
  out.set(tail, head.length + data.length + dir.length);
  return out;
}

const MIME = { ics: 'text/calendar;charset=utf-8', svg: 'image/svg+xml;charset=utf-8', png: 'image/png' };

async function saveFile(name, data) {
  const ext = name.split('.').pop();
  if (window.claude && typeof window.claude.use === 'function') {
    try {
      const downloads = await window.claude.use('downloads');
      if (downloads) {
        const zipped = ext === 'ics';   // .ics isn't in the host's allowlist, so a calendar travels zipped
        await downloads.save({ filename: zipped ? `${name.replace(/\.ics$/, '')}.zip` : name, data: zipped ? zipOne(name, data) : data });
        return 'saved';
      }
    } catch (err) {
      if (err && err.code === 'declined') return 'declined';
    }
  }
  try {
    const url = URL.createObjectURL(new Blob([data], { type: MIME[ext] || 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return 'saved';
  } catch {
    return 'failed';
  }
}

function openExportDialog() {
  const cal = App.calendar || {};
  const schedule = (App.raw[store.term] || {}).dates || {};
  const start = cal.classesStart || schedule.start || '';
  const end = cal.classesEnd || schedule.end || '';
  const finals = App.exams ? examPlan().rows.length : 0;
  $('#export-body').innerHTML = `
    <p>One repeating event per class in Europe/Istanbul time. Import the file into Google Calendar,
       Apple Calendar or Outlook.</p>
    <label class="opt"><input type="checkbox" id="exp-classes" checked><span>Weekly classes and your own events</span></label>
    ${cal.registrationDays ? `<label class="opt"><input type="checkbox" id="exp-reminders" checked>
      <span>Registration day reminders at 09:00 — ${cal.registrationDays.map((d) => esc(shortDate(d))).join(', ')}${cal.addDropStart ? ', plus add/drop' : ''} — each listing the CRNs due that day</span></label>` : ''}
    <label class="opt"><input type="checkbox" id="exp-finals" ${finals ? 'checked' : 'disabled'}>
      <span>Final exams${finals ? ` (${finals})` : ' — no exam data for this term yet'}</span></label>
    <div class="date-row">
      <label>Classes start<input type="date" id="exp-start" value="${esc(start)}"></label>
      <label>Classes end<input type="date" id="exp-end" value="${esc(end)}"></label>
    </div>
    ${cal.examsStart ? `<p class="cat-sub">Finals run ${esc(fmtDate(cal.examsStart))} to ${esc(fmtDate(cal.examsEnd))}.</p>` : ''}
    ${cal.classesStart ? `<p class="cat-sub">Dates from the academic calendar${(cal.holidays || []).length
      ? `; ${cal.holidays.length} day${cal.holidays.length === 1 ? '' : 's'} off are skipped` : ''}.</p>`
      : '<p class="cat-sub">No academic calendar stored for this term — set the two dates yourself.</p>'}`;
  $('#dlg-export').showModal();
}

/* ------------------------------------------------------------ image export */

/** The timetable drawn as an SVG — shareable, and the source for the PNG export. */
function timetableSVG() {
  const css = getComputedStyle(document.documentElement);
  const token = (name, fallback) => (css.getPropertyValue(name) || fallback).trim();
  const blocks = planBlocks();
  if (!blocks.length) return null;
  const [startMin, endMin] = axisRange(blocks);
  const span = endMin - startMin;
  const days = [0, 1, 2, 3, 4];
  if (blocks.some((b) => b.day === 5)) days.push(5);
  const pad = 26, labelW = 52, headH = 74, hourW = 104, laneH = 62;
  const byDay = new Map(days.map((d) => [d, []]));
  blocks.forEach((b) => { if (byDay.has(b.day)) byDay.get(b.day).push(b); });
  const rows = days.map((day) => {
    const items = laneLayout(byDay.get(day), false);
    return { day, items, lanes: Math.max(1, items.reduce((n, x) => Math.max(n, x.lane + 1), 0)) };
  });
  const gridW = (span / 60) * hourW;
  const width = pad * 2 + labelW + gridW;
  const height = headH + rows.reduce((h, r) => h + r.lanes * laneH, 0) + pad + 34;
  const ink = token('--ink', '#13213c'), ink3 = token('--ink-3', '#7b869d');
  const rule = token('--rule', '#dde3ec'), surface = token('--surface', '#ffffff'), paper = token('--paper', '#f2f5f9');
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Instrument Sans, system-ui, sans-serif">`,
    `<rect width="${width}" height="${height}" fill="${paper}"/>`,
    `<text x="${pad}" y="${pad + 14}" font-size="18" font-weight="700" fill="${ink}">SUMods — ${esc(App.idx.name)}</text>`];
  for (let t = startMin; t <= endMin; t += 60) {
    const x = pad + labelW + ((t - startMin) / span) * gridW;
    out.push(`<text x="${x}" y="${headH - 12}" font-size="12" fill="${ink3}" text-anchor="middle">${hhmm(t)}</text>`);
    out.push(`<line x1="${x}" y1="${headH}" x2="${x}" y2="${height - pad - 24}" stroke="${rule}"/>`);
  }
  let y = headH;
  for (const row of rows) {
    const h = row.lanes * laneH;
    out.push(`<rect x="${pad + labelW}" y="${y}" width="${gridW}" height="${h}" fill="${surface}" stroke="${rule}"/>`);
    out.push(`<text x="${pad + labelW - 10}" y="${y + 20}" font-size="13" font-weight="600" fill="${ink}" text-anchor="end">${DAYS[row.day]}</text>`);
    for (const { block: b, lane } of row.items) {
      const x = pad + labelW + ((b.start - startMin) / span) * gridW;
      const w = ((b.end - b.start) / span) * gridW;
      const top = y + lane * laneH + 3;
      const c = blockColor(b);
      const shade = (part, fallback) => token(`--p${c}-${part}`, '') || token(`--c${c}-${part}`, fallback);
      const fg = shade('ink', '#123c97');
      out.push(`<rect x="${x + 2}" y="${top}" width="${Math.max(6, w - 4)}" height="${laneH - 6}" rx="7" fill="${shade('bg', '#d9e6ff')}" stroke="${shade('edge', '#a8c4f7')}"/>`);
      out.push(`<text x="${x + 10}" y="${top + 18}" font-size="13" font-weight="700" fill="${fg}">${esc(b.code)}${b.group && b.group !== '0' ? ` ${esc(b.group)}` : ''}</text>`);
      if (b.where && w > 60) out.push(`<text x="${x + 10}" y="${top + 34}" font-size="11.5" fill="${fg}" opacity=".8">${esc(b.where)}</text>`);
    }
    y += h;
  }
  out.push(`<text x="${pad}" y="${height - pad + 6}" font-size="11" fill="${ink3}">${esc(crnRows().map((r) => r.crn).join('  '))}</text>`);
  out.push('</svg>');
  return out.join('');
}

/** The timetable as a phone wallpaper: days as columns, sized for an iPhone 13 screen (390 x 844 pt, exported
 * at 3x = 1170 x 2532 px). The top is left clear for the lock-screen clock, and each class shows its room. */
function timetableColumnsSVG({ W = 390, H = 844, back = 'auto', line = 'room', clock: gap = true, size = 'iphone' } = {}) {
  const css = getComputedStyle(document.documentElement);
  const token = (name, fallback) => (css.getPropertyValue(name) || fallback).trim();
  const blocks = planBlocks();
  if (!blocks.length) return null;
  const [startMin, endMin] = axisRange(blocks);
  const span = endMin - startMin;
  const days = [0, 1, 2, 3, 4];
  if (blocks.some((b) => b.day === 5)) days.push(5);
  const wide = size === 'desktop', big = size === 'tablet';
  const side = wide ? 40 : big ? 24 : 10, axisW = 30;
  const top = wide ? 60 : gap ? Math.round(H * 0.197) : 52, headY = top - 10, bottom = H - (wide ? 40 : gap ? 96 : 30);   // the lock screen's clock above, its buttons below
  const colW = (W - side * 2 - axisW) / days.length;
  const hourH = (bottom - top) / (span / 60);
  const brand = back === 'brand';
  const ink = brand ? '#ffffff' : token('--ink', '#13213c'), ink3 = brand ? 'rgba(255,255,255,.75)' : token('--ink-3', '#7b869d');
  const rule = brand ? 'rgba(255,255,255,.22)' : token('--rule', '#dde3ec'), paper = brand ? token('--brand', '#004c97') : token('--paper', '#f2f5f9');
  const fit = (text, width, size) => {
    const room = Math.max(1, Math.floor(width / (size * 0.62)));
    return text.length <= room ? text : `${text.slice(0, Math.max(1, room - 1))}…`;
  };
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Instrument Sans, system-ui, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="${paper}"/>`];
  for (let t = startMin; t <= endMin; t += 60) {
    const y = top + ((t - startMin) / span) * (bottom - top);
    out.push(`<line x1="${side + axisW - 4}" y1="${y}" x2="${W - side}" y2="${y}" stroke="${rule}" stroke-width=".6"/>`);
    out.push(`<text x="${side + axisW - 7}" y="${y + 3}" font-size="8.5" fill="${ink3}" text-anchor="end">${hhmm(t)}</text>`);
  }
  days.forEach((day, i) => {
    const x0 = side + axisW + i * colW;
    out.push(`<text x="${x0 + colW / 2}" y="${headY}" font-size="11" font-weight="700" fill="${ink}" text-anchor="middle">${DAYS[day]}</text>`);
    const items = laneLayout(blocks.filter((b) => b.day === day), true);
    for (const { block: b, lane, lanes } of items) {
      const w = colW / lanes;
      const x = x0 + lane * w + 1;
      const y = top + ((b.start - startMin) / span) * (bottom - top) + 1;
      const h = Math.max(14, ((b.end - b.start) / span) * (bottom - top) - 2);
      const c = blockColor(b);
      const shade = (part, fallback) => token(`--p${c}-${part}`, '') || token(`--c${c}-${part}`, fallback);
      const fg = shade('ink', '#123c97');
      const tw = w - 8;
      out.push(`<rect x="${x}" y="${y}" width="${w - 2}" height="${h}" rx="5" fill="${shade('bg', '#d9e6ff')}" stroke="${shade('edge', '#a8c4f7')}" stroke-width=".8"/>`);
      const code = `${b.code}${b.group && b.group !== '0' ? ` ${b.group}` : ''}`;
      const under = line === 'time' ? hhmm(b.start) : line === 'none' ? '' : b.where || '';
      const lines = fitLines(code, under, w - 7, h - 4, big ? 15 : wide ? 12 : 9.5);
      lines.items.forEach((ln, i) => {
        out.push(`<text x="${x + 4}" y="${y + 3 + lines.size * (i + 0.9) + i * 1.5}" font-size="${lines.size}" ${ln.bold ? 'font-weight="700" ' : 'opacity=".85" '}fill="${fg}">${esc(ln.text)}</text>`);
      });
    }
  });
  out.push('</svg>');
  return out.join('');
}

/** Text for a small block: the course code (bold) and its room, always both. Tries the two-line form first and
 * breaks into one word per line (EE / 321 / FENS / L035) when the block is narrow; the font shrinks to fit. */
function fitLines(code, room, width, height, max = 9.5) {
  const words = (t) => String(t).split(/\s+/).filter(Boolean);
  const forms = [
    [{ text: code, bold: true }, ...(room ? [{ text: room }] : [])],
    [...words(code).map((text) => ({ text, bold: true })), ...words(room).map((text) => ({ text }))],
  ];
  for (let size = max; size >= 6; size -= 0.5) {
    for (const items of forms) {
      const wide = Math.max(...items.map((ln) => ln.text.length * size * (ln.bold ? 0.68 : 0.6)));
      if (wide <= width && items.length * (size + 1.5) <= height) return { size, items };
    }
  }
  return { size: 6, items: forms[1] };
}

function openImageDialog() {
  if (!planBlocks().length) { toast('Add a course first'); return; }
  $('#image-body').innerHTML = `
    <p>How should the picture be laid out?</p>
    <label class="opt"><input type="radio" name="img-layout" value="columns" checked>
      <span><b>Columns</b> — days side by side, sized for an iPhone 13 screen (1170 × 2532) so it works as a wallpaper. Courses show their room.</span></label>
    <label class="opt"><input type="radio" name="img-layout" value="rows">
      <span><b>Rows</b> — one row per day, wide, for sharing or printing.</span></label>
    <p class="cat-sub">Other phones, a tablet or a desktop, light or dark: <button type="button" class="link-btn" data-view="wallpaper">Wallpaper</button>.</p>`;
  $('#dlg-image').showModal();
}

async function saveTimetableImage(layout = 'rows') {
  const columns = layout === 'columns';
  const svg = columns ? timetableColumnsSVG() : timetableSVG();
  await savePicture(svg, `sumods-${store.term}${columns ? '-phone' : ''}`, columns ? 3 : 2);
}

/** Draws an SVG to a PNG at `scale` and saves it; the SVG itself when the browser can't. */
async function savePicture(svg, name, scale) {
  if (!svg) { toast('Add a course first'); return; }
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.width * scale;
    canvas.height = image.height * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.drawImage(image, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('no image');
    const result = await saveFile(`${name}.png`, new Uint8Array(await blob.arrayBuffer()));
    toast(result === 'saved' ? 'Timetable saved as an image' : result === 'declined' ? 'Download cancelled' : 'Could not save the image here');
  } catch {
    const result = await saveFile(`${name}.svg`, svg);
    toast(result === 'saved' ? 'Timetable saved as an SVG' : 'Could not save the image here');
  }
}

/* ------------------------------------------------------------- grades & attendance */
/*
 * The Grades tab, per term: for each course in the timetable, the syllabus's grading components
 * (Final 40%, Midterm 30%, Quiz 16% × 2 …) with a "got / out of" pair of boxes per assessment, and
 * what that adds up to; and below, every class held so far, marked attended or missed.
 *
 * The syllabus pages need a university login, so the components aren't scraped: the student pastes
 * the syllabus's Assessment table (copied from the SU Members view) and it's parsed here, or types
 * the components in. Everything is kept in store.grades[term][code]:
 *   { comps: [{ name, weight, items: [{ got, max }] }], target, att: { 'date|crn|start': 1 | 0 } }
 */

function gradeState(code, term = store.term) {
  if (!store.grades) store.grades = {};
  if (!store.grades[term]) store.grades[term] = {};
  if (!store.grades[term][code]) store.grades[term][code] = { comps: [], att: {} };
  const g = store.grades[term][code];
  if (!Array.isArray(g.comps)) g.comps = [];
  if (!g.att || typeof g.att !== 'object') g.att = {};
  return g;
}

const numOrNull = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

/** Each assessment weighs weight / count; an assessment counts once both boxes hold a number and
 * "out of" is above zero. graded = share of the course grade already decided, earned = points of it got. */
function gradeTotals(g) {
  let weightSum = 0, graded = 0, earned = 0;
  for (const c of g.comps) {
    weightSum += numOrNull(c.weight) || 0;
    const p = compPoints(c);           // bonus marks allowed up to 150%, so a typo can't run away; lowest dropped if the syllabus says so
    graded += p.graded;
    earned += p.earned;
  }
  const avg = graded > 0 ? (earned / graded) * 100 : null;
  const target = numOrNull(g.target);
  const left = weightSum - graded;
  const need = target !== null && left > 0.0001 ? ((target - earned) / left) * 100 : null;
  return { weightSum, graded, earned, avg, maxPossible: earned + left, left, target, need };
}

/** "Final 40%", "Quiz\t16%\t2", "Midterm %30 1", "Final Exam: 40 %" — one component per line. */
function parseAssessment(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/ /g, ' ').trim();
    if (!line || /percentage|number of assessment|final grade for this course/i.test(line)) continue;
    const m = /^(.{1,60}?)[\s:–-]+(?:%\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*%)(?:\s+(\d{1,2}))?\s*$/.exec(line);
    if (!m) continue;
    const name = m[1].replace(/[\s:–-]+$/, '').trim();
    const weight = Number((m[2] || m[3]).replace(',', '.'));
    if (!name || !(weight > 0) || weight > 100) continue;
    const count = Math.min(Math.max(Number(m[4]) || 1, 1), 30);
    out.push({ name, weight, items: Array.from({ length: count }, () => ({ got: '', max: '100' })) });
  }
  return out;
}

/** Every class of `code` held from the first day of classes up to `until` (holidays skipped, make-up
 * Saturdays added), split by lecture / recitation / lab. Null without the term's academic calendar. */
function classSessions(code, until = istanbulToday()) {
  const cal = App.calendar;
  if (!cal || !cal.classesStart || !cal.classesEnd) return null;
  const blocks = planBlocks().filter((b) => b.kind === 'sel' && b.courseCode === code);
  const last = until < cal.classesEnd ? until : cal.classesEnd;
  const out = [];
  for (let d = cal.classesStart; d <= last; d = addDaysISO(d, 1)) {
    dayPlan(d, blocks, []).blocks.forEach((b) => {
      if (b.off) return;
      out.push({ date: d, key: `${d}|${b.crn}|${b.start}`, code: b.code, start: b.start, end: b.end, type: b.type, where: b.where });
    });
  }
  return out;
}

/** Marks: 1 present, 0 absent, 2 "no attendance taken that day" — which leaves the class out of the count. */
const ATT_PRESENT = 1, ATT_ABSENT = 0, ATT_VOID = 2;

function attendanceStats(sessions, att) {
  let yes = 0, no = 0, voided = 0;
  sessions.forEach((s) => {
    const v = att[s.key];
    if (v === ATT_PRESENT) yes += 1; else if (v === ATT_ABSENT) no += 1; else if (v === ATT_VOID) voided += 1;
  });
  const held = sessions.length - voided;
  return { yes, no, voided, held, unmarked: held - yes - no, pct: yes + no ? (yes / (yes + no)) * 100 : null };
}

/** ✓ present · ✕ absent · – no attendance taken. Tapping the lit one clears it. */
const attButtons = (code, key, mark) => `<span class="att-btns">
  <button type="button" class="att-btn yes${mark === ATT_PRESENT ? ' on' : ''}" data-att="${esc(code)}" data-key="${esc(key)}" data-v="1" title="Present" aria-label="Present">✓</button>
  <button type="button" class="att-btn no${mark === ATT_ABSENT ? ' on' : ''}" data-att="${esc(code)}" data-key="${esc(key)}" data-v="0" title="Absent" aria-label="Absent">✕</button>
  <button type="button" class="att-btn void${mark === ATT_VOID ? ' on' : ''}" data-att="${esc(code)}" data-key="${esc(key)}" data-v="2" title="No attendance taken — leave this class out" aria-label="No attendance taken">–</button></span>`;

/** One tap on an attendance button, from Today or Grades. Only days that have come can be marked. */
function markAttendance(el) {
  const key = el.dataset.key;
  if (!key || key.slice(0, 10) > istanbulToday()) return false;
  const g = gradeState(el.dataset.att);
  const v = Number(el.dataset.v);
  if (g.att[key] === v) delete g.att[key]; else g.att[key] = v;
  save();
  return true;
}

const gradeCodes = () => tt().order.filter((c) => {
  const e = tt().courses[c];
  return e && !e.hidden && App.idx.byCode.has(c);
});
const fmtPct = (n, digits = 1) => (n === null || n === undefined ? '—' : `${(Math.round(n * 10 ** digits) / 10 ** digits).toFixed(digits)}%`);
const fmtPts = (n) => (Math.round(n * 100) / 100).toString();

/** "82.5% (1/2)": the average mark of a component's assessments graded so far. */
function compScoreText(c) {
  const p = compPoints(c);
  if (p.avg === null) return '';
  const graded = (c.items || []).filter((it) => numOrNull(it.got) !== null && numOrNull(it.max) > 0).length;
  return `${fmtPct(p.avg)}${graded < p.total ? ` (${graded}/${p.total})` : ''}${c.drop && p.total > 1 ? ` · best ${p.keep}` : ''}`;
}

function gradeSummaryHTML(code) {
  const g = gradeState(code);
  const t = gradeTotals(g);
  if (!g.comps.length) return '<span class="gr-muted">No grading components yet.</span>';
  const parts = [
    `<span class="gr-big">${t.avg === null ? '—' : fmtPct(t.avg)}</span><span class="gr-muted"> average so far</span>`,
    `<span><b>${fmtPts(t.earned)}</b> / ${fmtPts(t.graded)} pts graded</span>`,
    `<span>best possible <b>${fmtPts(t.maxPossible)}</b></span>`,
  ];
  const warn = Math.abs(t.weightSum - 100) > 0.01
    ? `<span class="gr-warn" title="The components should add up to 100%">weights add up to ${fmtPts(t.weightSum)}%</span>` : '';
  const need = t.target === null ? ''
    : t.need === null ? (t.earned >= t.target ? `<span class="gr-ok">target ${fmtPts(t.target)} reached</span>` : '')
      : t.need > 100 ? `<span class="gr-warn">${fmtPts(t.target)} is out of reach (needs ${fmtPct(t.need, 0)} on the rest)</span>`
        : t.need <= 0 ? `<span class="gr-ok">${fmtPts(t.target)} is already secured</span>`
          : `<span>for ${fmtPts(t.target)} you need <b>${fmtPct(t.need, 0)}</b> on the remaining ${fmtPts(t.left)} pts</span>`;
  const bar = `<div class="gr-bar" title="${fmtPts(t.earned)} earned, ${fmtPts(t.graded - t.earned)} lost, ${fmtPts(t.left)} still open">
    <i class="earned" style="width:${Math.max(0, Math.min(100, t.earned))}%"></i><i class="lost" style="width:${Math.max(0, Math.min(100, t.graded - t.earned))}%"></i></div>`;
  return `<div class="gr-stats">${parts.join('')}${need}${warn}</div>${bar}`;
}

function attSummaryHTML(code, sessions) {
  if (!sessions) return '';
  const s = attendanceStats(sessions, gradeState(code).att);
  if (!s.held) return '<span class="gr-muted">No classes held yet.</span>';
  const rule = (gradeState(code).rules || []).find((r) => r.type === 'attendance');
  const floor = rule && numOrNull(rule.min) !== null ? numOrNull(rule.min) : 70;
  return `<span class="gr-att-pct ${s.pct !== null && s.pct < floor ? 'low' : ''}">${fmtPct(s.pct, 0)}</span>
    <span class="gr-muted">present ${s.yes} of ${s.yes + s.no}${s.unmarked ? ` · ${s.unmarked} not marked` : ''}${s.voided ? ` · ${s.voided} without attendance` : ''} · ${s.held} held so far</span>`;
}

const TYPE_LETTER = (type) => (!type ? 'L' : type === 'R' ? 'R' : type === 'L' ? 'Lab' : type);

function renderGrades() {
  const host = $('#grades-body');
  if (!host || !App.idx) return;
  const codes = gradeCodes();
  if (!codes.length) {
    host.innerHTML = `<p class="empty-note">Add the courses you're taking in ${esc(App.idx.name)} to the timetable, and they show up here to track grades and attendance.</p>`;
    return;
  }
  const today = istanbulToday();
  const sessionsBy = Object.fromEntries(codes.map((c) => [c, classSessions(c, today)]));
  const haveCal = codes.some((c) => sessionsBy[c]);

  let allYes = 0, allNo = 0, allHeld = 0, allVoid = 0;
  codes.forEach((code) => {
    if (!sessionsBy[code]) return;
    const s = attendanceStats(sessionsBy[code], gradeState(code).att);
    allYes += s.yes; allNo += s.no; allHeld += s.held; allVoid += s.voided;
  });

  const head = `
    <div class="gr-top card">
      <div>
        <h2 class="gr-title">Grades &amp; attendance · ${esc(App.idx.name)}</h2>
        <p class="cat-sub">Upload each course's syllabus or type the grading components in, then fill in your marks as they come back. Attendance is marked on the Today tab, next to each class; earlier days are under "Past attendance" at the bottom. Everything stays in this browser.</p>
        <button type="button" class="btn" id="gr-report">Export report (PDF)</button>
      </div>
      ${haveCal ? `<div class="gr-overall"><span class="gr-att-pct ${allYes + allNo && (allYes / (allYes + allNo)) * 100 < 70 ? 'low' : ''}">${allYes + allNo ? fmtPct((allYes / (allYes + allNo)) * 100, 0) : '—'}</span>
        <span class="gr-muted">of your classes attended so far<br>${allYes} present · ${allNo} absent · ${allHeld - allYes - allNo} not marked${allVoid ? ` · ${allVoid} without attendance` : ''}</span></div>` : ''}
    </div>
    ${!haveCal ? '<p class="cat-sub">Attendance needs this term\'s academic calendar (first and last day of classes, holidays), which isn\'t available for this term.</p>' : ''}`;

  const card = (code) => {
    const course = App.idx.byCode.get(code);
    const e = tt().courses[code];
    const g = gradeState(code);
    const lecture = course.components.find((c) => !c.type) || course.components[0];
    const sec = lecture && App.idx.byCrn.get(e.sel[lecture.type]);
    const syl = sec ? syllabusURL(course, lecture, sec.group) : null;
    autoSyllabus(code, sec && sec.group);
    const su = suSyllabus(code, sec && sec.group);
    const sessions = sessionsBy[code];
    const comps = g.comps.map((c, ci) => {
      const items = c.items && c.items.length ? c.items : [{ got: '', max: '100' }];
      return `<div class="gr-comp" data-ci="${ci}">
        <div class="gr-comp-head">
          <input class="gr-in gr-name" data-f="name" value="${esc(c.name)}" aria-label="Component name">
          <label class="gr-w"><input class="gr-in gr-num" data-f="weight" inputmode="decimal" value="${esc(c.weight)}" aria-label="Weight"> %</label>
          <label class="gr-count">× <input class="gr-in gr-num small" data-f="count" type="number" min="1" max="30" value="${items.length}" aria-label="How many"></label>
          ${items.length > 1 ? `<label class="gr-count" title="Drop the lowest marks — the syllabus says only the best ones count">drop lowest <input class="gr-in gr-num small" data-f="drop" type="number" min="0" max="${items.length - 1}" value="${esc(c.drop || 0)}"></label>` : ''}
          <span class="gr-comp-score">${compScoreText(c)}</span>
          <button type="button" class="icon-x" data-gr-del="${ci}" title="Remove ${esc(c.name)}" aria-label="Remove ${esc(c.name)}">✕</button>
        </div>
        <div class="gr-items">${items.map((it, ii) => `<div class="gr-item" data-ii="${ii}">
          <span class="gr-item-label">${items.length > 1 ? `${esc(c.name)} ${ii + 1}` : esc(c.name)}</span>
          <label>got <input class="gr-in gr-num" data-f="got" inputmode="decimal" value="${esc(it.got ?? '')}" placeholder="—"></label>
          <label>out of <input class="gr-in gr-num" data-f="max" inputmode="decimal" value="${esc(it.max ?? '')}" placeholder="100"></label>
        </div>`).join('')}</div>
      </div>`;
    }).join('');
    return `<article class="gr-card card c${e.color}" data-gr="${esc(code)}">
      <header class="gr-head">
        <div><b class="gr-code">${esc(code)}</b> <span class="gr-muted">${esc(course.title)}</span></div>
        <div class="gr-links">${syl ? `<a class="btn quiet" href="${esc(syl)}" target="_blank" rel="noopener">Syllabus</a>` : ''}
          <label class="btn quiet" title="PDF, or the syllabus page saved as HTML — read in this browser, never uploaded">Upload syllabus<input type="file" data-gr-file="${esc(code)}" accept=".pdf,.html,.htm,.txt,application/pdf,text/html,text/plain" hidden></label>
          ${su && !(g.syllabus && g.syllabus.su) ? `<button type="button" class="btn quiet" data-gr-su="${esc(code)}" data-group="${esc(su.group)}" title="The Assessment table and policies from the course's SU syllabus page">Use SU syllabus</button>` : ''}
          <button type="button" class="btn quiet" data-gr-paste="${esc(code)}">Paste grading table</button></div>
      </header>
      <div class="gr-paste" hidden>
        <textarea class="gr-paste-in" rows="5" placeholder="Copy the Assessment table from the syllabus and paste it here, e.g.&#10;Final  40%&#10;Midterm  30%  1&#10;Quiz  16%  2"></textarea>
        <div class="gr-paste-btns"><button type="button" class="btn primary" data-gr-import="${esc(code)}">Use these components</button>
          <span class="cat-sub">${g.comps.length ? 'Replaces the components below; marks for a component with the same name are kept.' : ''}</span></div>
      </div>
      <div class="gr-summary" data-gr-summary>${gradeSummaryHTML(code)}</div>
      <div class="gr-comps">${comps || '<p class="cat-sub">Paste the grading table from the syllabus, or add the components one by one.</p>'}</div>
      <div class="gr-foot">
        <button type="button" class="btn" data-gr-add="${esc(code)}">+ Component</button>
        <label class="gr-target">Target <input class="gr-in gr-num" data-f="target" inputmode="decimal" value="${esc(g.target ?? '')}" placeholder="e.g. 70"> / 100</label>
      </div>
      ${g.syllabus ? `<p class="cat-sub">Read from <b>${esc(g.syllabus.name)}</b> on ${esc(dayLabel(g.syllabus.at))} — check the components and rules against it; syllabi are written freely.${g.syllabus.su && su && su.pdf ? ' The syllabus also has a PDF attached, which may hold more rules: upload it to read those too.' : ''}</p>` : ''}
      ${rulesHTML(code)}
      ${sessions ? `<div class="gr-att"><b>Attendance</b> <span data-att-summary>${attSummaryHTML(code, sessions)}</span></div>` : ''}
    </article>`;
  };
  host.innerHTML = head + codes.map(card).join('') + (haveCal ? pastAttendanceHTML(codes, sessionsBy) : '');
}

/** "Past attendance", at the bottom of Grades: every class held before today, by day, newest first —
 * all courses or one, and optionally only the ones still unmarked. */
function pastAttendanceHTML(codes, sessionsBy) {
  const st = App.grPast || (App.grPast = { open: false, course: '', onlyOpen: false });
  const today = istanbulToday();
  const rows = [];
  codes.forEach((code) => (sessionsBy[code] || []).forEach((x) => {
    if (x.date >= today || (st.course && st.course !== code)) return;
    const mark = gradeState(code).att[x.key];
    if (st.onlyOpen && mark !== undefined) return;
    rows.push({ ...x, course: code, mark });
  }));
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.start - b.start);
  const open = rows.filter((r) => r.mark === undefined).length;
  let lastDate = '';
  return `<section class="card gr-past">
    <button type="button" class="gr-past-toggle" data-past-toggle aria-expanded="${st.open}">
      <b>Past attendance</b><span class="gr-muted">${st.open ? 'hide' : `show earlier days${open ? ` · ${open} not marked` : ''}`}</span></button>
    ${st.open ? `<div class="gr-past-filters">
        <select class="select" data-past-course aria-label="Course"><option value="">All courses</option>${codes.map((c) => `<option${c === st.course ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <label class="gr-check"><input type="checkbox" data-past-open${st.onlyOpen ? ' checked' : ''}> only unmarked</label>
        ${open ? `<button type="button" class="btn quiet" data-att-fill="1">Mark the ${open} unmarked as present</button>` : ''}
      </div>
      ${rows.length ? `<div class="att-list">${rows.map((x) => {
        const head = x.date !== lastDate ? `<div class="att-day">${esc(dayLabel(x.date))}</div>` : '';
        lastDate = x.date;
        return `${head}<div class="att-row${x.mark === undefined ? ' open' : ''}">
          <span class="att-time">${esc(hhmm(x.start))}</span>
          <span class="reg-code c${(entry(x.course) || {}).color || 0}">${esc(x.code)}</span>
          <span class="gr-muted att-where">${esc(x.where || '')}</span>
          ${attButtons(x.course, x.key, x.mark)}
        </div>`;
      }).join('')}</div>` : `<p class="cat-sub">${st.onlyOpen ? 'Everything is marked.' : 'No classes before today yet.'}</p>`}` : ''}
  </section>`;
}

/** Components, rules and notes into a course's card; marks already typed for a component of the same name stay. */
function applySyllabus(code, parsed, meta) {
  const g = gradeState(code);
  if (parsed.comps.length) {
    const old = new Map(g.comps.map((c) => [fold(c.name), c]));
    g.comps = parsed.comps.map((c) => {
      const prev = old.get(fold(c.name));
      return prev && prev.items ? { ...c, items: c.items.map((it, i) => prev.items[i] || it) } : c;
    });
  }
  g.rules = parsed.rules;
  g.notes = parsed.notes;
  g.syllabus = meta;
}

/** The SU syllabus entry for a course in this term (data/<term>-syllabi.json): its lecture section's, else the first. */
function suSyllabus(code, group) {
  const byGroup = App.syllabi && App.syllabi.courses && App.syllabi.courses[code];
  if (!byGroup) return null;
  const key = group && byGroup[group] ? group : Object.keys(byGroup)[0];
  return key ? { group: key, ...byGroup[key] } : null;
}

const suParsed = (entry) => ({
  comps: entry.comps.map((c) => ({ name: c.name, weight: c.weight, ...(c.drop ? { drop: c.drop } : {}),
    items: Array.from({ length: c.count || 1 }, () => ({ got: '', max: '100' })) })),
  rules: (entry.rules || []).map((r) => ({ ...r })),
  notes: [...(entry.notes || [])],
});

/** A course with nothing on its card yet gets its SU syllabus's components straight away. */
function autoSyllabus(code, group) {
  const g = gradeState(code);
  if (g.comps.length || g.syllabus || (g.rules && g.rules.length)) return;
  const entry = suSyllabus(code, group);
  if (!entry || !entry.comps.length) return;
  applySyllabus(code, suParsed(entry), { name: `SU syllabus, section ${entry.group}`, at: App.syllabi.updated || istanbulToday(), su: true });
  save();
}

/** Typing in a box updates the numbers in place, so the cursor stays where it is. */
async function onSyllabusFile(input) {
  const file = input.files && input.files[0];
  const code = input.dataset.grFile;
  if (!file) return;
  toast(`Reading ${file.name}…`);
  try {
    const parsed = parseSyllabus(await syllabusFileText(file));
    input.value = '';
    if (!parsed.comps.length && !parsed.rules.length && !parsed.notes.length) {
      toast('Nothing recognised in that file — paste the grading table instead, or add the components by hand');
      return;
    }
    applySyllabus(code, parsed, { name: file.name, at: istanbulToday() });
    save();
    renderGrades();
    const total = parsed.comps.reduce((n, c) => n + c.weight, 0);
    toast(`${code}: ${parsed.comps.length} grading component${parsed.comps.length === 1 ? '' : 's'}${parsed.comps.length && Math.abs(total - 100) > 0.01 ? ` (adding up to ${fmtPts(total)}%)` : ''}, ${parsed.rules.length} rule${parsed.rules.length === 1 ? '' : 's'}, ${parsed.notes.length} note${parsed.notes.length === 1 ? '' : 's'} — check them against the syllabus`);
  } catch (err) {
    toast(`Couldn't read that file — ${err.message || 'unreadable'}`);
  }
}

function onGradeInput(e) {
  const ds = e.target.dataset || {};
  if (ds.pastCourse !== undefined || ds.pastOpen !== undefined) {
    if (e.type !== 'change') return;
    App.grPast = { ...(App.grPast || {}), open: true,
      ...(ds.pastCourse !== undefined ? { course: e.target.value } : { onlyOpen: e.target.checked }) };
    renderGrades();
    return;
  }
  if ((ds.grFile || ds.ruleAdd !== undefined) && e.type !== 'change') return;
  if (e.type === 'change' && ds.grFile) { onSyllabusFile(e.target); return; }
  if (e.type === 'change' && e.target.dataset && e.target.dataset.ruleAdd !== undefined) {
    const type = e.target.value;
    if (!type) return;
    const g = gradeState(e.target.dataset.ruleAdd);
    const first = (g.comps[0] || {}).name || '';
    g.rules = g.rules || [];
    g.rules.push(type === 'attendance' ? { type, min: 70, cons: '', afterAddDrop: false, bands: [] }
      : type === 'minAvg' ? { type, comp: first, min: 40, cons: 'F' } : { type, comp: first, n: 1, cons: '' });
    save(); renderGrades();
    return;
  }
  const input = e.target.closest('.gr-in');
  const cardEl = e.target.closest('[data-gr]');
  if (!input || !cardEl) return;
  const code = cardEl.dataset.gr;
  const g = gradeState(code);
  if (input.dataset.rf) {
    const rule = (g.rules || [])[Number(input.dataset.ri)];
    if (!rule) return;
    const rf = input.dataset.rf;
    rule[rf] = rf === 'afterAddDrop' ? input.checked : rf === 'min' || rf === 'n' ? numOrNull(input.value) ?? '' : input.value;
    save();
    if (e.type === 'change') renderGrades();
    return;
  }
  const f = input.dataset.f;
  if (f === 'target') g.target = input.value;
  else {
    const compEl0 = e.target.closest('[data-ci]');
    if (!compEl0) return;
    const ci = Number(compEl0.dataset.ci);
    const c = g.comps[ci];
    if (!c) return;
    if (f === 'name') c.name = input.value;
    else if (f === 'weight') c.weight = input.value;
    else if (f === 'drop') {
      if (e.type !== 'change') return;
      c.drop = Math.min(Math.max(Math.round(Number(input.value)) || 0, 0), Math.max((c.items || []).length - 1, 0));
      save();
      renderGrades();
      return;
    }
    else if (f === 'count') {
      if (e.type !== 'change') return;
      const n = Math.min(Math.max(Math.round(Number(input.value)) || 1, 1), 30);
      c.items = c.items || [];
      while (c.items.length < n) c.items.push({ got: '', max: c.items[0] ? c.items[0].max : '100' });
      c.items.length = n;
      save();
      renderGrades();
      return;
    } else {
      const ii = Number(e.target.closest('[data-ii]').dataset.ii);
      c.items = c.items && c.items.length ? c.items : [{ got: '', max: '100' }];
      c.items[ii][f] = input.value;
    }
  }
  save();
  $('[data-gr-summary]', cardEl).innerHTML = gradeSummaryHTML(code);
  const compEl = e.target.closest('[data-ci]');
  if (compEl) $('.gr-comp-score', compEl).textContent = compScoreText(g.comps[Number(compEl.dataset.ci)]);
}

function onGradeClick(e) {
  const b = (sel) => e.target.closest(sel);
  let el;
  if ((el = b('[data-att]'))) {
    if (markAttendance(el)) renderGrades();
  } else if ((el = b('[data-gr-su]'))) {
    const code = el.dataset.grSu;
    const entry = suSyllabus(code, el.dataset.group);
    if (!entry) return;
    applySyllabus(code, suParsed(entry), { name: `SU syllabus, section ${entry.group}`, at: App.syllabi.updated || istanbulToday(), su: true });
    save();
    renderGrades();
    toast(`${code}: components and rules from the SU syllabus — marks already typed in are kept`);
  } else if (b('[data-past-toggle]')) {
    App.grPast = { ...(App.grPast || {}), open: !(App.grPast && App.grPast.open) };
    renderGrades();
  } else if (b('[data-att-fill]')) {
    const st = App.grPast || {};
    const today = istanbulToday();
    gradeCodes().filter((c) => !st.course || st.course === c).forEach((code) => {
      const g = gradeState(code);
      (classSessions(code) || []).forEach((x) => { if (x.date < today && g.att[x.key] === undefined) g.att[x.key] = ATT_PRESENT; });
    });
    save(); renderGrades();
  } else if (b('#gr-report')) {
    printGradeReport();
  } else if ((el = b('[data-gr-add]'))) {
    gradeState(el.dataset.grAdd).comps.push({ name: 'Component', weight: '', items: [{ got: '', max: '100' }] });
    save(); renderGrades();
    const inputs = $$(`[data-gr="${CSS.escape(el.dataset.grAdd)}"] .gr-name`);
    if (inputs.length) { inputs[inputs.length - 1].focus(); inputs[inputs.length - 1].select(); }
  } else if ((el = b('[data-gr-del]'))) {
    const code = el.closest('[data-gr]').dataset.gr;
    const g = gradeState(code);
    const ci = Number(el.dataset.grDel);
    const removed = g.comps[ci];
    if (!removed) return;
    g.comps.splice(ci, 1);
    save(); renderGrades();
    toast(`${removed.name} removed`, { action: 'Undo', onAction: () => { g.comps.splice(ci, 0, removed); save(); renderGrades(); } });
  } else if ((el = b('[data-rule-del]'))) {
    const g = gradeState(el.closest('[data-gr]').dataset.gr);
    (g.rules || []).splice(Number(el.dataset.ruleDel), 1);
    save(); renderGrades();
  } else if ((el = b('[data-note-del]'))) {
    const code = el.closest('[data-gr]').dataset.gr;
    const g = gradeState(code);
    (g.notes || []).splice(Number(el.dataset.noteDel), 1);
    save(); renderGrades();
    const d = $(`[data-gr="${CSS.escape(code)}"] .gr-notes`);
    if (d) d.open = true;
  } else if ((el = b('[data-gr-paste]'))) {
    const box = $('.gr-paste', el.closest('[data-gr]'));
    box.hidden = !box.hidden;
    if (!box.hidden) $('textarea', box).focus();
  } else if ((el = b('[data-gr-import]'))) {
    const code = el.dataset.grImport;
    const text = $('.gr-paste-in', el.closest('[data-gr]')).value;
    const fromTable = compsFromLines(String(text).split(/\r?\n/));
    const comps = fromTable.length ? fromTable.map((c) => ({ name: c.name, weight: c.weight, items: Array.from({ length: c.count }, () => ({ got: '', max: '100' })) }))
      : parseAssessment(text);
    if (!comps.length) { toast('No components found — each line needs a name and a percentage, like "Midterm 30% 1"'); return; }
    const g = gradeState(code);
    const old = new Map(g.comps.map((c) => [fold(c.name), c]));
    g.comps = comps.map((c) => {
      const prev = old.get(fold(c.name));
      if (!prev || !prev.items) return c;
      return { ...c, items: c.items.map((it, i) => prev.items[i] || it) };
    });
    save(); renderGrades();
    const total = comps.reduce((n, c) => n + c.weight, 0);
    toast(`${comps.length} component${comps.length === 1 ? '' : 's'} added to ${code}${Math.abs(total - 100) > 0.01 ? ` — they add up to ${fmtPts(total)}%, check the list` : ''}`);
  }
}


/** The term's grades and attendance as a printable page: summary, then per course the components with
 * every mark, the rules and where they stand, and the attendance day by day. */
function gradeReportHTML() {
  const codes = gradeCodes();
  const today = istanbulToday();
  const MARK = { 1: 'P', 0: 'A', 2: '–' };
  const rowsSummary = codes.map((code) => {
    const g = gradeState(code);
    const t = gradeTotals(g);
    const sessions = classSessions(code, today);
    const a = sessions ? attendanceStats(sessions, g.att) : null;
    return `<tr><td><b>${esc(code)}</b><br><small>${esc(App.idx.byCode.get(code).title)}</small></td>
      <td class="n">${t.avg === null ? '—' : fmtPct(t.avg)}</td><td class="n">${g.comps.length ? `${fmtPts(t.earned)} / ${fmtPts(t.graded)}` : '—'}</td>
      <td class="n">${g.comps.length ? fmtPts(t.maxPossible) : '—'}</td>
      <td class="n">${a && a.pct !== null ? fmtPct(a.pct, 0) : '—'}</td><td class="n">${a ? `${a.yes} / ${a.no} / ${a.voided}` : '—'}</td></tr>`;
  }).join('');
  const courseSection = (code) => {
    const g = gradeState(code);
    const t = gradeTotals(g);
    const comps = g.comps.map((c) => {
      const items = c.items && c.items.length ? c.items : [{}];
      const marks = items.map((it) => (numOrNull(it.got) !== null ? `${it.got}/${it.max || 100}` : '·')).join('  ');
      const p = compPoints(c);
      return `<tr><td>${esc(c.name)}${c.drop && items.length > 1 ? ` <small>(best ${p.keep} of ${items.length})</small>` : ''}</td><td class="n">${esc(c.weight)}%</td>
        <td class="marks">${esc(marks)}</td><td class="n">${p.avg === null ? '—' : fmtPct(p.avg)}</td><td class="n">${fmtPts(p.earned)}</td></tr>`;
    }).join('');
    const rules = (g.rules || []).map((r) => {
      const st = ruleStatus(code, r);
      const what = r.type === 'attendance' ? `Attendance at least ${r.min}%` : r.type === 'minAvg' ? `${r.comp} average at least ${r.min}${r.cons ? ` (else ${r.cons})` : ''}`
        : `At least ${r.n} ${r.comp}${r.cons ? ` (else ${r.cons})` : ''}`;
      return `<li class="${st.state}">${st.state === 'ok' ? '✓' : st.state === 'bad' ? '✗' : st.state === 'warn' ? '!' : '○'} ${esc(what)} — ${esc(st.text)}</li>`;
    }).join('');
    const sessions = classSessions(code, today) || [];
    const att = sessions.map((x) => `<span class="att ${{ 1: 'p', 0: 'a', 2: 'v' }[g.att[x.key]] || 'u'}">${esc(dayLabel(x.date, false))}${x.type ? ` ${esc(x.code.replace(code, '').trim() || x.type)}` : ''} ${MARK[g.att[x.key]] ?? '?'}</span>`).join('');
    return `<section><h2>${esc(code)} <small>${esc(App.idx.byCode.get(code).title)}</small></h2>
      ${g.comps.length ? `<table><tr><th>Component</th><th class="n">Weight</th><th>Marks</th><th class="n">Average</th><th class="n">Points</th></tr>${comps}
        <tr class="total"><td>Total</td><td class="n">${fmtPts(t.weightSum)}%</td><td></td><td class="n">${t.avg === null ? '—' : fmtPct(t.avg)}</td><td class="n">${fmtPts(t.earned)} / ${fmtPts(t.graded)}</td></tr></table>`
        : '<p class="muted">No grading components entered.</p>'}
      ${rules ? `<ul class="rules">${rules}</ul>` : ''}
      ${(g.notes || []).length ? `<details open><summary>From the syllabus</summary><ul class="notes">${g.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}
      ${sessions.length ? `<p class="att-head">Attendance — P present, A absent, – no attendance taken, ? not marked</p><div class="atts">${att}</div>` : ''}
    </section>`;
  };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(App.idx.name)} — grades and attendance</title><style>
    :root { color-scheme: light; } html { background: #fff; }
    body { font: 11pt/1.4 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111; background: #fff; margin: 18mm 14mm; }
    h1 { font-size: 18pt; margin: 0 0 2pt; } h2 { font-size: 13pt; margin: 18pt 0 6pt; border-bottom: 1px solid #ccc; padding-bottom: 3pt; }
    h2 small, td small { font-weight: 400; color: #555; } .muted, .sub { color: #555; }
    table { width: 100%; border-collapse: collapse; font-size: 10pt; } th, td { text-align: left; padding: 3pt 5pt; border-bottom: 1px solid #e3e3e3; vertical-align: top; }
    th { font-size: 9pt; color: #444; } .n { text-align: right; white-space: nowrap; } .marks { font-family: ui-monospace, Menlo, monospace; font-size: 9pt; }
    tr.total td { font-weight: 700; border-top: 1px solid #999; }
    ul.rules { list-style: none; padding: 0; margin: 6pt 0; font-size: 10pt; } ul.rules li.bad { color: #b00020; font-weight: 600; } ul.rules li.ok { color: #0d6e50; }
    ul.notes { font-size: 9pt; color: #444; margin: 4pt 0; } details summary { font-size: 10pt; font-weight: 600; }
    .att-head { font-size: 9pt; color: #555; margin: 8pt 0 3pt; } .atts { display: flex; flex-wrap: wrap; gap: 3pt; }
    .att { font-size: 8pt; border: 1px solid #ddd; border-radius: 3pt; padding: 1pt 4pt; } .att.p { background: #e3f5ed; } .att.a { background: #fde2e4; } .att.v { color: #888; } .att.u { border-style: dashed; }
    section { break-inside: avoid-page; } @page { size: A4; margin: 0; }
  </style></head><body>
    <h1>Grades and attendance</h1>
    <p class="sub">${esc(App.idx.name)} · as of ${esc(fmtDate(today))} · SUMods</p>
    <table><tr><th>Course</th><th class="n">Average so far</th><th class="n">Points</th><th class="n">Best possible</th><th class="n">Attendance</th><th class="n">P / A / –</th></tr>${rowsSummary}</table>
    ${codes.map(courseSection).join('')}
  </body></html>`;
}

/** Prints the report from a hidden frame; "Save as PDF" in the print dialog makes the file. */
function printGradeReport() {
  if (!gradeCodes().length) { toast('Add your courses to the timetable first'); return; }
  const old = $('#gr-report-frame');
  if (old) old.remove();
  const frame = document.createElement('iframe');
  frame.id = 'gr-report-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  frame.srcdoc = gradeReportHTML();
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch {
      const w = window.open('', '_blank');           // a browser that won't print a frame: show it in a tab instead
      if (w) { w.document.write(gradeReportHTML()); w.document.close(); w.print(); }
    }
  };
  document.body.appendChild(frame);
  toast('Choose "Save as PDF" in the print window');
}

/* ------------------------------------------------------------- syllabus reader (Grades tab) */
/*
 * A syllabus is uploaded (PDF, saved HTML page, or text) and read inside the browser. Out of it come:
 *   comps  — the grading table (Final 40% 1, Quiz 1 8% 1 …), two to a line or one per bullet
 *   rules  — the requirements SUMods can check against your marks and attendance:
 *              attendance  minimum rate (with the letter-step penalty bands, if listed)
 *              minAvg      a component's average must stay above X, or F / NA
 *              minCount    at least N of a component submitted / attended
 *            plus "drop the lowest" written onto the component itself
 *   notes  — other sentences worth knowing (no make-ups, missing an exam means F …)
 * Syllabi are written freely, so every rule stays editable and removable on the card.
 */

/** PDF text a line at a time: pieces on one baseline make a line, and pieces that touch are joined
 * without a space (pdf.js splits words at ligatures, "fi nal"). */
async function pdfToLines(file) {
  const lib = await loadPdfJs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const out = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const content = await (await pdf.getPage(i)).getTextContent();
    const rows = [];
    content.items.forEach((it) => {
      if (!it.str || !it.str.trim()) return;
      const y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (!row) rows.push(row = { y, items: [] });
      row.items.push({ x: it.transform[4], w: it.width || 0, s: it.str });
    });
    rows.sort((a, b) => b.y - a.y).forEach((r) => {
      let line = '', end = null;
      r.items.sort((a, b) => a.x - b.x).forEach((t) => {
        line += end !== null && t.x - end > 1 ? ` ${t.s}` : t.s;
        end = t.x + t.w;
      });
      out.push(line.replace(/\s+/g, ' ').trim());
    });
  }
  return out.join('\n');
}

/** A saved syllabus page: block elements become line breaks. */
function htmlToLines(html) {
  const marked = String(html).replace(/<(br|\/p|\/tr|\/li|\/div|\/h\d|\/table|\/section)\b[^>]*>/gi, '\n$&')
    .replace(/<\/(td|th)>/gi, ' $&');
  const doc = new DOMParser().parseFromString(marked, 'text/html');
  doc.querySelectorAll('script,style,noscript').forEach((n) => n.remove());
  return (doc.body ? doc.body.textContent : '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

async function syllabusFileText(file) {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return pdfToLines(file);
  const text = await file.text();
  return /\.html?$/i.test(file.name) || /^\s*</.test(text) ? htmlToLines(text) : text;
}

const COMP_RE = /([A-Za-zÇĞİÖŞÜçğıöşü][A-Za-zÇĞİÖŞÜçğıöşü0-9 .&/()'-]{0,40}?)\s*[:–—-]?\s*(?:%\s*(\d{1,3}(?:[.,]\d+)?)|(\d{1,3}(?:[.,]\d+)?)\s*%)(?:\s+(\d{1,2})(?![\d%.,]))?/g;
const COMP_STOP = /\b(least|up to|rate|than|below|above|penalt|reduction|miss|exceed|of the|total|absence|maximum|minimum|percent|weight|grade is|will be|average)\b/i;
const GRADING_HEAD = /^\W*(grading|assessment|evaluation|grade (?:breakdown|distribution)|course grade|değerlendirme|notlandırma)\b.{0,40}$/i;

function compsFromLines(lines) {
  const grab = (line) => {
    const found = [];
    for (const m of line.matchAll(COMP_RE)) {
      const name = m[1].replace(/^[\s\d.)(-]+/, '').replace(/[\s:–—-]+$/, '').trim();
      const weight = Number((m[2] || m[3]).replace(',', '.'));
      if (!name || name.length < 2 || COMP_STOP.test(name) || !(weight >= 0) || weight > 100) continue;
      found.push({ name, weight, count: Math.min(Math.max(Number(m[4]) || 1, 1), 30) });
    }
    return found;
  };
  const windowFrom = (start, maxLines) => {
    const comps = [];
    let sum = 0;
    for (let i = start; i < Math.min(lines.length, start + maxLines); i += 1) {
      for (const c of grab(lines[i])) {
        comps.push(c);
        sum += c.weight;
      }
      if (Math.abs(sum - 100) < 0.51 && comps.length > 1) return comps;
      if (sum > 100.5) return null;
    }
    return null;
  };
  for (let i = 0; i < lines.length; i += 1) {           // under a "Grading" heading first
    if (!GRADING_HEAD.test(lines[i])) continue;
    const hit = windowFrom(i + 1, 25);
    if (hit) return hit;
  }
  for (let i = 0; i < lines.length; i += 1) {           // otherwise any run of lines adding up to 100%
    if (!grab(lines[i]).length) continue;
    const hit = windowFrom(i, 12);
    if (hit) return hit;
  }
  return [];
}

const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const SYL_BOILERPLATE = /required reading|textbook|copyright|intellectual|academic integrity|plagiar|generative ai|chatgpt|honor code|we,? as sabanc|stakeholders/i;
const SYL_NOTE = /\b(?:F|NA)\b(?: grade)?|\bfail|automatic|mandatory|required(?! reading)|penalt|make\s*-?\s*up|dropped|at least|minimum|not (?:be )?(?:permitted|allowed|accepted)|late submission|oral (?:interview|exam)|zero/i;

/** Sentences, with bullets as boundaries too. */
function sylSentences(text) {
  // a short line with no closing punctuation is a heading (or a page header): it ends what came before
  const marked = String(text).split('\n').map((l) => (l.length < 48 && !/[.,;:]$/.test(l) ? `§${l}§` : l)).join('\n');
  return marked.replace(/\n(?=[●•➢○▪■◦\-–]\s)/g, '\n§').replace(/\n/g, ' ')
    .split(/§|(?<=[.!?])\s+(?=[A-Z(“"])|\s[●•➢○▪■◦]\s/)
    .map((s) => s.replace(/^[\s●•➢○▪■◦–-]+/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 12);
}

/** Which component a phrase like "take-home exam", "THE", "quiz", "lab" means. */
function compFor(comps, word) {
  const w = fold(word).replace(/s$/, '');
  const alias = /^the$/.test(w) || /take.?home/.test(w) ? /take.?home|^the/ : new RegExp(`^${w.replace(/[^a-z]/g, '').slice(0, 4)}`);
  return comps.find((c) => alias.test(fold(c.name)));
}

const consequenceIn = (s) => (/\bNA\b/.test(s) ? 'NA' : /\bF\b|\bfail/i.test(s) ? 'F' : /letter[- ]?grade|step/i.test(s) ? 'penalty' : '');

/** preset: the grading table when it is already known (the SU syllabus page's Assessment table), so
 * only the rules and notes are read from the text. */
function parseSyllabus(text, preset = null) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const comps = (preset || compsFromLines(lines)).map((c) => ({ name: c.name, weight: c.weight, items: Array.from({ length: c.count }, () => ({ got: '', max: '100' })) }));
  const sentences = sylSentences(lines.join('\n'));
  const flat = sentences.join(' ');
  const rules = [];

  // attendance: a minimum rate, written either way round, and the penalty bands if there are any
  let min = null, attSentence = '';
  for (const s of sentences) {
    if (!/attend|absen|lectures|classes/i.test(s)) continue;
    let m = /miss up to (\d{1,3})\s*%/i.exec(s) || /absence rate (?:exceeds|above|over) (\d{1,3})\s*%/i.exec(s);
    if (m) { min = 100 - Number(m[1]); attSentence = s; break; }
    m = /(?:at least|minimum(?: of)?|≥|>=|no less than)\s*%?\s*(\d{1,3})\s*%?\s*(?:of (?:the )?(?:lectures|classes|sessions|recitations)|attendance)/i.exec(s)
      || /attendance(?: rate)?[^.]{0,80}?(?:at least|minimum(?: of)?|≥|>=|no less than)\s*%?\s*(\d{1,3})\s*%?/i.exec(s);
    if (m) { min = Number(m[1]); attSentence = s; break; }
  }
  const bands = [...flat.matchAll(/\[\s*(\d{1,3})\s*%\s*[–-]\s*(\d{1,3})\s*%\s*[)\]]\s*(\d+)\s*letter[- ]?grade/gi)]
    .map((m) => ({ from: Number(m[1]), to: Number(m[2]), steps: Number(m[3]) }));
  if (min !== null && min > 0 && min <= 100) {
    rules.push({ type: 'attendance', min, cons: bands.length ? 'penalty' : consequenceIn(attSentence) || (/\bNA\b/.test(flat) && /attend/i.test(flat) ? '' : ''),
      afterAddDrop: /attendance[^.]{0,160}after (?:the end of )?(?:the )?add[\s/-]*drop/i.test(flat), bands, text: attSentence });
  }

  // drop the lowest
  const drop = /lowest (?:(one|two|three|\d+) )?(quiz|quizzes|homework|assignment|lab|recitation)\w*[^.]{0,30}?(?:will be |is |are )?dropped/i.exec(flat)
    || /(?:only )?the best \(?\s*k\s*-\s*(\d)\s*\)?\s*(quiz)/i.exec(flat);
  if (drop) {
    const comp = compFor(comps, drop[2]);
    if (comp) comp.drop = WORD_NUM[String(drop[1] || '').toLowerCase()] || Number(drop[1]) || 1;
  }

  // a component's average below X means F / NA — the component may carry no weight at all (take-home exams)
  for (const s of sentences) {
    const m = /(take[- ]home exams?|THEs?|homeworks?|assignments?|labs?|lab reports?|projects?|quizz?(?:es)?|recitations?)[^.]{0,40}?(?:average|grade|score|mark)s?\s*(?:is |are )?(?:below|less than|under|lower than)\s*(\d{1,3})(?:\s*(?:out of|\/)\s*100|\s*%)?/i.exec(s);
    if (!m) continue;
    const cons = consequenceIn(s);
    if (!cons) continue;
    let comp = compFor(comps, m[1]);
    if (!comp) {
      const name = /take[- ]home|^THE/i.test(m[1]) ? 'Take-Home Exams' : m[1].replace(/^\w/, (c) => c.toUpperCase());
      const n = /(\d+)\s*(?:[-–]|to|or)\s*(\d+)\s*(?:take[- ]home|THE|homework|assignment|lab|project)/i.exec(flat)
        || /(\d+)\s*(?:take[- ]home|THE|homework|assignment|lab|project)/i.exec(flat);
      comp = { name, weight: 0, items: Array.from({ length: Math.min(Number(n && (n[2] || n[1])) || 1, 30) }, () => ({ got: '', max: '100' })) };
      comps.push(comp);
    }
    rules.push({ type: 'minAvg', comp: comp.name, min: Number(m[2]), cons, text: s });
  }

  // a minimum mark on one exam to pass ("A minimum grade of 20/100 from the final exam to pass")
  for (const s of sentences) {
    const m = /(?:minimum|at least)\s+(?:a\s+)?(?:grade|score|mark)?\s*(?:of\s+)?(\d{1,3})\s*(?:\/\s*100|%|points?)?\s+(?:from|in|on)\s+(?:the\s+)?(final|midterm)(?:\s+exam)?[^.]{0,30}?(?:to pass|in order to pass|or (?:you )?(?:will )?(?:get|receive|fail))/i.exec(s);
    if (!m) continue;
    const comp = compFor(comps, m[2]);
    if (!comp || rules.some((r) => r.type === 'minAvg' && r.comp === comp.name)) continue;
    rules.push({ type: 'minAvg', comp: comp.name, min: Number(m[1]), cons: /\bNA\b/.test(s) ? 'NA' : 'F', text: s });
  }

  // at least N of a component
  for (const s of sentences) {
    const m = /(?:at least|minimum of|must (?:submit|complete|attend))\s+(\d+|one|two|three|four|five|six)\s+(?:of (?:the )?)?(?:(\d+)\s+)?(lab reports?|lab sessions?|homeworks?|assignments?|labs?|recitations?|quizz?(?:es)?|projects?)/i.exec(s);
    if (!m) continue;
    const n = WORD_NUM[m[1].toLowerCase()] || Number(m[1]);
    let comp = compFor(comps, m[3]);
    if (!comp) {                      // a requirement on something the grading table doesn't weigh: track it at 0%
      const name = m[3].replace(/^\w/, (c) => c.toUpperCase()).replace(/(?<!s)$/, 's');
      comp = { name, weight: 0, items: Array.from({ length: Math.min(Math.max(Number(m[2]) || n, n), 30) }, () => ({ got: '', max: '100' })) };
      comps.push(comp);
    }
    rules.push({ type: 'minCount', comp: comp.name, n, cons: consequenceIn(s), text: s });
  }

  const ruled = new Set(rules.map((r) => r.text));
  const notes = [];
  for (const s of sentences) {
    if (notes.length >= 12 || ruled.has(s) || SYL_BOILERPLATE.test(s) || !SYL_NOTE.test(s)) continue;
    const short = s.length > 300 ? `${s.slice(0, 297)}…` : s;
    if (!notes.includes(short)) notes.push(short);
  }
  return { comps, rules, notes };
}

/** Weighted points per component, honouring "drop the lowest N": the best (count − drop) marks count. */
function compPoints(c) {
  const w = numOrNull(c.weight) || 0;
  const items = c.items && c.items.length ? c.items : [{}];
  const keep = Math.max(1, items.length - (Number(c.drop) || 0));
  const done = items.map((it) => ({ got: numOrNull(it.got), max: numOrNull(it.max) }))
    .filter((it) => it.got !== null && it.max > 0).map((it) => Math.min(it.got / it.max, 1.5))
    .sort((a, b) => b - a).slice(0, keep);
  const each = w / keep;
  return { graded: each * done.length, earned: done.reduce((n, r) => n + each * r, 0),
    avg: done.length ? (done.reduce((n, r) => n + r, 0) / done.length) * 100 : null, done: done.length, keep, total: items.length,
    submitted: items.filter((it) => numOrNull(it.got) !== null).length };
}

/** Where a rule stands now: { state: 'ok' | 'bad' | 'warn' | 'pending', text }. */
function ruleStatus(code, rule) {
  const g = gradeState(code);
  if (rule.type === 'attendance') {
    const cal = App.calendar;
    let sessions = classSessions(code);
    if (!sessions) return { state: 'pending', text: 'needs the academic calendar' };
    const after = rule.afterAddDrop && cal && cal.addDropEnd ? cal.addDropEnd : null;
    if (after) sessions = sessions.filter((s) => s.date > after);
    const s = attendanceStats(sessions, g.att);
    const all = (classSessions(code, cal.classesEnd) || []).filter((x) => !after || x.date > after).length;
    const mayMiss = Math.floor(all * (1 - rule.min / 100) + 1e-9) - s.no;
    if (s.pct === null) return { state: 'pending', text: `mark your classes below · you may miss ${Math.max(0, mayMiss)} of ${all}` };
    // the syllabus counts against classes held, so unmarked ones are left out of the rate
    if (s.pct + 1e-9 >= rule.min) {
      return { state: mayMiss <= 1 ? 'warn' : 'ok', text: `${fmtPct(s.pct, 0)} now · ${mayMiss > 0 ? `${mayMiss} more absence${mayMiss === 1 ? '' : 's'} allowed` : 'no more absences allowed'} (of ${all} classes)` };
    }
    const band = (rule.bands || []).find((b) => s.pct >= b.from && s.pct < b.to);
    const cons = band ? `${band.steps} letter-step${band.steps === 1 ? '' : 's'} down` : rule.cons === 'F' ? 'F' : rule.cons === 'NA' ? 'NA' : 'below the minimum';
    return { state: 'bad', text: `${fmtPct(s.pct, 0)} now — ${cons}` };
  }
  const comp = g.comps.find((c) => fold(c.name) === fold(rule.comp));
  if (!comp) return { state: 'pending', text: `no "${rule.comp}" component above` };
  const p = compPoints(comp);
  if (rule.type === 'minAvg') {
    if (p.avg === null) return { state: 'pending', text: 'no marks yet' };
    return p.avg + 1e-9 >= rule.min ? { state: p.avg - rule.min < 10 ? 'warn' : 'ok', text: `average ${fmtPct(p.avg)}` }
      : { state: 'bad', text: `average ${fmtPct(p.avg)} — ${rule.cons || 'below the minimum'}` };
  }
  if (rule.type === 'minCount') {
    const left = p.total - p.submitted;
    if (p.submitted >= rule.n) return { state: 'ok', text: `${p.submitted} done` };
    return { state: p.submitted + left < rule.n ? 'bad' : 'pending', text: `${p.submitted} of ${rule.n} so far` };
  }
  return { state: 'pending', text: '' };
}

const RULE_CONS = [['', 'or else…'], ['F', 'F'], ['NA', 'NA'], ['penalty', 'grade penalty']];

function rulesHTML(code) {
  const g = gradeState(code);
  const rules = g.rules || [];
  const notes = g.notes || [];
  const comps = g.comps.map((c) => c.name);
  const consSel = (r, i) => `<select class="gr-in" data-rf="cons" data-ri="${i}">${RULE_CONS.map(([v, l]) => `<option value="${v}"${(r.cons || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const compSel = (r, i) => `<select class="gr-in" data-rf="comp" data-ri="${i}">${[...new Set([...comps, r.comp].filter(Boolean))].map((n) => `<option${n === r.comp ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const row = (r, i) => {
    const st = ruleStatus(code, r);
    const body = r.type === 'attendance'
      ? `Attendance at least <input class="gr-in gr-num small" data-rf="min" data-ri="${i}" value="${esc(r.min)}">% ${consSel(r, i)}
         <label class="gr-check"><input type="checkbox" class="gr-in" data-rf="afterAddDrop" data-ri="${i}"${r.afterAddDrop ? ' checked' : ''}> counted after add/drop</label>
         ${r.bands && r.bands.length ? `<span class="gr-muted">${r.bands.map((b) => `${b.from}–${b.to}%: −${b.steps}`).join(' · ')}</span>` : ''}`
      : r.type === 'minAvg'
        ? `${compSel(r, i)} average at least <input class="gr-in gr-num small" data-rf="min" data-ri="${i}" value="${esc(r.min)}"> ${consSel(r, i)}`
        : `At least <input class="gr-in gr-num small" data-rf="n" data-ri="${i}" value="${esc(r.n)}"> ${compSel(r, i)} submitted ${consSel(r, i)}`;
    return `<div class="gr-rule ${st.state}">
      <span class="gr-rule-dot" aria-hidden="true">${st.state === 'ok' ? '✓' : st.state === 'bad' ? '!' : st.state === 'warn' ? '⚠' : '○'}</span>
      <div class="gr-rule-body"><div>${body}</div>
        <div class="gr-rule-status">${esc(st.text)}${r.text ? ` <span class="gr-muted" title="${esc(r.text)}">· from the syllabus</span>` : ''}</div></div>
      <button type="button" class="icon-x" data-rule-del="${i}" title="Remove this rule" aria-label="Remove this rule">✕</button>
    </div>`;
  };
  return `<div class="gr-rules">
    <div class="gr-rules-head"><b>Rules</b>
      <select class="gr-in" data-rule-add="${esc(code)}" aria-label="Add a rule"><option value="">+ Rule…</option>
        <option value="attendance">Minimum attendance</option><option value="minAvg">Minimum average of a component</option>
        <option value="minCount">At least N submitted</option></select></div>
    ${rules.length ? rules.map(row).join('') : '<p class="cat-sub">No requirements recorded. Upload the syllabus, or add one — a minimum attendance, a component you must average above, a number of labs you must hand in.</p>'}
    ${notes.length ? `<details class="gr-notes"><summary>Things to watch from the syllabus (${notes.length})</summary>
      <ul>${notes.map((n, i) => `<li>${esc(n)} <button type="button" class="icon-x" data-note-del="${i}" title="Hide this note" aria-label="Hide this note">✕</button></li>`).join('')}</ul></details>` : ''}
  </div>`;
}

/* ------------------------------------------------------------- course finder */

/** Meetings that a new course must not overlap: your own events plus every visible course,
 * except courses whose clashes you've waived (those are allowed to overlap anyway). */
function finderBusy(excludeCodes = new Set()) {
  const busy = customMeetings();
  for (const code of tt().order) {
    const e = tt().courses[code];
    if (!e || e.hidden || excludeCodes.has(code) || isWaivedClash(code)) continue;
    const course = App.idx.byCode.get(code);
    if (!course) continue;
    course.components.forEach((comp) => {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      if (sec) busy.push(...sec.meetings);
    });
  }
  return busy;
}

const overlapsAny = (meetings, busy) => meetings.some((m) => busy.some((o) => o.day === m.day && m.start < o.end && o.start < m.end));

/**
 * Can `code` join the timetable? First with everything left where it is; if that fails and
 * moving is allowed, search section swaps of your current courses (fewest changes first) for
 * an arrangement where everything fits. Returns null, {how:'asis', sel} or
 * {how:'moved', sel, picks, moved}.
 */
function fitCourse(code, { move = true, seatsOnly = false, avoid = null } = {}) {
  const course = App.idx.byCode.get(code);
  if (!course) return null;
  let cand = courseCombos(course, { limit: 400, avoid, current: (entry(code) || {}).sel });
  if (seatsOnly) cand = cand.filter((cb) => !cb.full);
  if (!cand.length) return null;
  const busy = finderBusy(new Set([code]));            // plan B asks about a course that's already in
  const direct = cand.find((cb) => !overlapsAny(cb.meetings, busy));
  if (direct) return { how: 'asis', sel: direct.sel };
  if (!move) return null;

  const mine = tt().order.filter((c) => c !== code && !tt().courses[c].hidden && App.idx.byCode.has(c) && !isWaivedClash(c));
  const fixed = finderBusy(new Set([...mine, code]));             // custom events + waived courses stay put
  const sets = mine.map((c) => {
    const current = tt().courses[c].sel;
    let combos = courseCombos(App.idx.byCode.get(c), { current, limit: 200, avoid });
    if (seatsOnly) combos = combos.filter((cb) => !cb.full || Object.keys(cb.sel).every((k) => cb.sel[k] === current[k]));
    return combos.map((cb) => ({ ...cb, code: c, changes: Object.keys(cb.sel).filter((k) => cb.sel[k] !== current[k]).length }))
      .sort((a, b) => a.changes - b.changes);
  });
  sets.push(cand.map((cb) => ({ ...cb, code, changes: 0 })));
  const order = sets.map((s, i) => i).sort((a, b) => sets[a].length - sets[b].length);
  const dayBusy = [[], [], [], [], [], [], []];
  fixed.forEach((m) => dayBusy[m.day].push(m));
  const picks = [];
  let nodes = 0;
  let best = null;

  const fits = (cb) => cb.meetings.every((m) => dayBusy[m.day].every((o) => !(m.start < o.end && o.start < m.end)));
  const dfs = (depth, changes) => {
    if (nodes++ > 6000 || (best && changes >= best.changes)) return;
    if (depth === order.length) { best = { changes, picks: picks.slice() }; return; }
    for (const cb of sets[order[depth]]) {
      if (!fits(cb)) continue;
      cb.meetings.forEach((m) => dayBusy[m.day].push(m));
      picks[depth] = cb;
      dfs(depth + 1, changes + cb.changes);
      cb.meetings.forEach((m) => dayBusy[m.day].splice(dayBusy[m.day].lastIndexOf(m), 1));
      if (best && best.changes <= 1) return;           // good enough: one swap
    }
  };
  dfs(0, 0);
  if (!best) return null;
  const byCode = Object.fromEntries(best.picks.map((cb) => [cb.code, cb.sel]));
  const moved = mine.filter((c) => Object.keys(byCode[c]).some((k) => byCode[c][k] !== tt().courses[c].sel[k]));
  return { how: 'moved', sel: byCode[code], picks: byCode, moved };
}

function finderRequirementOptions() {
  const out = ['<option value="">Any requirement</option>'];
  activePrograms().forEach((program, pi) => (program.groups || []).forEach((g, gi) => {
    if (g.kind === 'total') return;
    out.push(`<option value="${pi}:${gi}">${esc(program.code || program.name)} · ${esc(g.name)}</option>`);
  }));
  minorPrograms().forEach((program, mi) => (program.groups || []).forEach((g, gi) => {
    if (g.kind === 'total') return;
    out.push(`<option value="m${mi}:${gi}">${esc(program.code || program.name)} · ${esc(g.name)}</option>`);
  }));
  return out.join('');
}

function countsToward(code, pick) {
  if (!pick) return true;
  const [which, gIndex] = pick.split(':');
  const gi = Number(gIndex);
  const group = ((programForSlot(/^m/.test(which) ? which : which === '0' ? 'p1' : 'p2') || {}).groups || [])[gi];
  if (!group) return true;
  if (group.kind === 'engineering' || group.kind === 'basicscience') {
    return ((courseInfo(code) || {})[group.kind === 'engineering' ? 'eng' : 'bs'] || 0) > 0;
  }
  const listed = flatCourseCodes(group.courses);
  if (listed.length) return listed.includes(code);
  if (group.match) { try { return new RegExp(`^${group.match}$`).test(code); } catch { return false; } }
  return group.kind === 'free' || !!group.any;
}

function openFinder() {
  const subjects = [...new Set([...App.idx.byCode.values()].map((c) => c.subj))].sort();
  $('#fd-subj').innerHTML = '<option value="">All subjects</option>' + subjects.map((s) => `<option>${esc(s)}</option>`).join('');
  $('#fd-req').innerHTML = finderRequirementOptions();
  $('#fd-grading').innerHTML = '<option value="">Any grading</option>' + GRADE_FILTERS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('#fd-results').innerHTML = '';
  $('#dlg-finder').showModal();
  runFinder();
}

async function runFinder() {
  const run = (App.finderRun = (App.finderRun || 0) + 1);
  const q = fold($('#fd-q').value.trim());
  const subj = $('#fd-subj').value;
  const level = $('#fd-level').value;
  const req = $('#fd-req').value;
  const grading = $('#fd-grading').value;
  if (grading) await loadExtras();
  if (run !== App.finderRun) return;
  const move = $('#fd-move').checked;
  const seatsOnly = $('#fd-seats').checked;
  const hideTaken = $('#fd-taken').checked;
  const taken = takenCourses();
  let hidden = 0;
  const pool = [...App.idx.byCode.values()].filter((c) => {
    if (entry(c.code) || (subj && c.subj !== subj) || (level && c.level !== level)) return false;
    if (q && !fold(`${c.code} ${c.title}`).includes(q) && !fold(c.code.replace(/\s+/g, '')).includes(q)) return false;
    if (!countsToward(c.code, req)) return false;
    if (grading && !gradePasses(c.code, [grading])) return false;
    if (hideTaken && taken.has(c.code)) { hidden += 1; return false; }
    return true;
  }).sort((a, b) => naturalKey(a.code).localeCompare(naturalKey(b.code)));

  const found = [];
  const status = $('#fd-status');
  for (let i = 0; i < pool.length; i += 1) {
    if (run !== App.finderRun || !$('#dlg-finder').open) return;
    const fit = fitCourse(pool[i].code, { move, seatsOnly });
    if (fit) found.push({ course: pool[i], fit });
    if (i % 15 === 14) {
      status.textContent = `Checking ${i + 1} of ${pool.length}…`;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  if (run !== App.finderRun) return;
  found.sort((a, b) => (a.fit.how === 'asis' ? 0 : 1) - (b.fit.how === 'asis' ? 0 : 1));
  App.finderFound = found;
  const asis = found.filter((f) => f.fit.how === 'asis').length;
  status.textContent = `${found.length} of ${pool.length} course${pool.length === 1 ? '' : 's'} fit — ${asis} as your timetable is, ${found.length - asis} if you move a section.`
    + (hidden ? ` ${hidden} course${hidden === 1 ? '' : 's'} you've already taken ${hidden === 1 ? 'is' : 'are'} hidden.` : '');
  const row = ({ course, fit }, i) => {
    const how = fit.how === 'asis' ? '' : `<span class="fd-badge move">move ${esc(fit.moved.map((c) => {
      const secs = App.idx.byCode.get(c).components.map((comp) => App.idx.byCrn.get(fit.picks[c][comp.type])).filter(Boolean);
      return `${c} → ${secs.map((s) => s.group).join('/')}`;
    }).join(', '))}</span>`;
    const secs = course.components.map((comp) => App.idx.byCrn.get(fit.sel[comp.type])).filter(Boolean);
    const when = secs.flatMap((s) => s.meetings.map((m) => `${DAYS[m.day]} ${hhmm(m.start)}`)).join(', ');
    const prev = taken.get(course.code);
    return `<div class="fd-row${prev ? ' taken' : ''}">
      <div class="fd-main"><b>${esc(course.code)}</b> <span>${esc(course.title)}</span>${prev ? ' <span class="fd-badge taken">Previously taken</span>' : ''}
        <div class="fd-sub">${course.credits != null ? `${esc(creditText(course.credits, ectsOf(course.code)))} · ` : ''}${esc(when || 'no fixed time')} ${how}</div>
        ${prev ? `<div class="fd-warn">⚠ ${esc(takenNote(prev))} — adding it again means retaking it.</div>` : ''}</div>
      <button type="button" class="btn" data-fd-info="${esc(course.code)}">Info</button>
      <button type="button" class="btn primary" data-fd-add="${i}">Add</button>
    </div>`;
  };
  const moved = found.map((f, i) => [f, i]).filter(([f]) => f.fit.how === 'moved');
  const kept = found.map((f, i) => [f, i]).filter(([f]) => f.fit.how === 'asis');
  $('#fd-results').innerHTML = !found.length
    ? '<p class="empty-note">Nothing fits with these filters. Try allowing section moves or widening the filters.</p>'
    : `${kept.length ? `<h3 class="side-head"><span class="fd-badge ok">Fits as is</span> ${kept.length}</h3>${kept.map(([f, i]) => row(f, i)).join('')}` : ''}
       ${moved.length ? `<h3 class="side-head" style="margin-top:10px"><span class="fd-badge move">Fits if you move a section</span> ${moved.length}</h3>${moved.map(([f, i]) => row(f, i)).join('')}` : ''}`;
}

function addFromFinder(i) {
  const hit = App.finderFound && App.finderFound[i];
  if (!hit || entry(hit.course.code)) return;
  const { course, fit } = hit;
  pushUndo(`add ${course.code}`);
  const t = tt();
  if (fit.how === 'moved') fit.moved.forEach((c) => { t.courses[c].sel = { ...fit.picks[c] }; });
  t.courses[course.code] = { color: nextColor(), hidden: false, sel: { ...fit.sel } };
  t.order.push(course.code);
  save();
  render();
  const prev = takenCourses().get(course.code);
  toast(`${course.code} added${fit.how === 'moved' ? ` — moved ${fit.moved.join(', ')}` : ''}${prev ? ` (already taken: ${takenNote(prev)})` : ''}`, { action: 'Undo', onAction: undo });
  runFinder();                                          // the timetable changed, so re-check the rest
}

/* ---------------------------------------------------------------- settings */

function seg(name, options, value) {
  return `<div class="seg" data-setting="${name}">${options.map(([v, label]) =>
    `<button type="button" data-value="${v}" aria-pressed="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
}

/** Settings → Colour: [value, name, swatch]. Sabancı blue is the default. */
const ACCENTS = [['su', 'Sabancı blue', '#004c97'], ['teal', 'Teal', '#00706f'], ['green', 'Green', '#1d7234'],
  ['purple', 'Purple', '#5a3bbf'], ['crimson', 'Crimson', '#b0103b'], ['orange', 'Orange', '#b84a00'], ['graphite', 'Graphite', '#2f3d4f']];

function renderSettings() {
  const p = store.prefs;
  const courses = Object.keys(store.tts || {}).reduce((n, term) => n + ((store.tts[term].order || []).length), 0);
  $('#settings-body').innerHTML = `
    <section class="set-group">
      <h3>Look</h3>
      <div class="set-row"><span>Theme</span>${seg('theme', [['auto', 'System'], ['light', 'Light'], ['dark', 'Dark']], p.theme || 'auto')}</div>
      <div class="set-row"><span>Time format</span>${seg('clock12', [['false', '24-hour'], ['true', '12-hour']], !!p.clock12)}</div>
      <div class="set-actions">
        <button type="button" class="btn" data-open-look="table">${icon('sliders')} Table settings</button>
        <button type="button" class="btn" data-open-look="look">${icon('palette')} Appearance</button>
      </div>
    </section>
    <section class="set-group">
      <h3>Your data</h3>
      <p class="cat-sub">Everything stays in this browser (${courses} course${courses === 1 ? '' : 's'} across your timetables${store.plan ? ', plus your degree plan' : ''}). A backup file moves it to another device or browser.</p>
      <div class="set-actions">
        <button type="button" class="btn" id="set-export">Download backup</button>
        <label class="btn">Restore backup<input type="file" id="set-import" accept="application/json,.json" hidden></label>
      </div>
      <div class="set-actions">
        <button type="button" class="btn quiet danger" id="set-reset-tt">Clear this term's timetable</button>
        <button type="button" class="btn quiet danger" id="set-reset-plan">Clear degree plan</button>
        <button type="button" class="btn quiet danger" id="set-reset-all">Reset everything</button>
      </div>
    </section>
    <p class="cat-sub">SUMods · data from Sabancı's public BannerWeb pages · not affiliated with Sabancı University</p>`;
}

function openSettings() {
  renderSettings();
  $('#dlg-settings').showModal();
}

/* Table settings (what the grid shows) and Appearance (how it looks): both open from the timetable's toolbar,
   preview on real class blocks and apply as you click. */

const switchRow = (key, label, hint, on) => `<label class="set-row"><span>${esc(label)}${hint ? `<small class="set-hint">${esc(hint)}</small>` : ''}</span>
  <input type="checkbox" class="switch" role="switch" data-toggle="${key}"${on ? ' checked' : ''}></label>`;

const SAMPLE_BLOCKS = [['LEC', 'Lecture', '', 'CS 201', 'A', 520, 630], ['REC', 'Recitation', 'R', 'CS 201R', 'A1', 640, 690],
  ['LAB', 'Lab', 'L', 'NS 101L', 'B2', 820, 930], ['DIS', 'Discussion', 'D', 'SPS 101D', 'C4', 940, 990]]
  .map(([, kind2, type, code, group, start, end], i) => ({ id: `x${i}`, kind: 'sel', day: i, start, end, color: [0, 0, 2, 4][i], code, group, type, kind2,
    where: ['FENS G077', 'FENS L045', 'FENS G059', 'FASS 1101'][i],
    sec: { crn: `1023${i}`, people: ['Instructor name'], course: { title: ['Introduction to Computing', 'Introduction to Computing', 'Science of Nature I', 'Humanity and Society I'][i] } } }));

/** One block per class on the grid (a course meeting twice counts once), or drawn samples when it's empty. */
function previewBlocks() {
  const seen = new Set();
  const mine = App.idx ? planBlocks().filter((b) => b.kind === 'sel' && !seen.has(b.crn) && seen.add(b.crn)) : [];
  return mine.length ? mine : SAMPLE_BLOCKS;
}
const previewHTML = (b) => { const { cls, inner } = blockBody(b, []); return `<div class="${cls}">${inner}</div>`; };

function renderTableSettings() {
  const p = store.prefs;
  const all = previewBlocks();
  const at = App.previewAt || 0;
  const shown = [all[at % all.length], all.length > 1 ? all[(at + 1) % all.length] : null].filter(Boolean);
  const keep = $('#table-body').scrollTop;
  $('#table-body').innerHTML = `<div class="look-grid">
      <div class="look-prev">${shown.map(previewHTML).join('')}
        ${all.length > 2 ? `<button type="button" class="btn quiet small" data-preview-next>${icon('refresh')} Other classes</button>` : ''}
        <p class="set-hint" style="max-width:none">On the grid, a block too small for everything drops lines from the bottom up.</p></div>
      <div><h3 class="look-h">Show on each class</h3>
        <div class="tile-grid">${BLOCK_PARTS.map(([key, label, , get]) => `<button type="button" class="tile" data-tile="${key}" aria-pressed="${!!showsPart(key)}">
          <b>${esc(label)}</b><small>${esc(get(shown[0]) || '—')}</small></button>`).join('')}</div></div>
    </div>
    <div class="look-rows" style="margin-top:14px">
      <div class="set-row"><span>Layout<small class="set-hint">Auto: rows on a wide screen, columns on a phone</small></span>${seg('orientation', [['auto', 'Auto'], ['h', 'Rows'], ['v', 'Columns']], p.orientation || 'auto')}</div>
      <div class="set-row"><span>Time format</span>${seg('clock12', [['false', '24-hour'], ['true', '12-hour']], !!p.clock12)}</div>
      ${switchRow('fullDay', 'Always show the whole day', 'Off: the grid stops after your last class', p.fullDay !== false)}
      ${switchRow('nowLine', 'Red "now" line on today', '', p.nowLine !== false)}
      <div class="set-row set-stack"><span>Fade the ones you skip<small class="set-hint">They stay on the grid, just quieter</small></span>
        <div class="set-checks">${[['REC', 'Recitations'], ['LAB', 'Labs'], ['DIS', 'Discussions']].map(([k, label]) => `<label><input type="checkbox" data-fade="${k}"
          ${(p.fade || []).includes(k) ? 'checked' : ''}> ${esc(label)}</label>`).join('')}</div></div>
    </div>`;
  $('#table-body').scrollTop = keep;
}

const PALETTES = [['classic', 'Classic'], ['soft', 'Soft'], ['vivid', 'Vivid'], ['bosphorus', 'Bosphorus'], ['sunset', 'Sunset'], ['graphite', 'Graphite']];
const LOOK_KEYS = ['theme', 'accent', 'radius', 'tableSize', 'contrast', 'palette', 'colorBy'];

function renderLook() {
  const p = store.prefs;
  const keep = $('#look-body').scrollTop;
  const kinds = new Map();
  previewBlocks().concat(SAMPLE_BLOCKS).forEach((b) => { if (!kinds.has(typeTag(b.kind2))) kinds.set(typeTag(b.kind2), b); });
  const row = (title, html) => `<div class="look-block"><h3 class="look-h">${title}</h3>${html}</div>`;
  $('#look-body').innerHTML = `<div class="look-prev row">${[...kinds.values()].slice(0, 4).map(previewHTML).join('')}</div>
    <div class="look-grid"><div>
      ${row('Theme', seg('theme', [['auto', 'System'], ['light', 'Light'], ['dark', 'Dark']], p.theme || 'auto'))}
      ${row('Corners', seg('radius', [['sharp', 'Sharp'], ['normal', 'Soft'], ['round', 'Round']], p.radius || 'normal'))}
      ${row('Density', seg('tableSize', [['compact', 'Compact'], ['normal', 'Comfortable'], ['large', 'Spacious']], p.tableSize || 'normal'))}
      ${row('Contrast', seg('contrast', [['normal', 'Normal'], ['high', 'High']], p.contrast || 'normal'))}
      ${row('Site colour', `<div class="swatches" data-setting="accent">${ACCENTS.map(([v, label, hex]) =>
        `<button type="button" class="accent-sw" data-value="${v}" style="--sw:${hex}" title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${(p.accent || 'su') === v}"></button>`).join('')}</div>`)}
    </div><div>
      ${row('Class colours', `<div class="tile-grid" data-setting="palette">${PALETTES.map(([v, label]) => `<button type="button" class="pal" data-value="${v}" data-pal="${v}" aria-pressed="${(p.palette || 'classic') === v}">
        <span>${[0, 1, 2, 3, 4, 5].map((i) => `<i class="c${i}"></i>`).join('')}</span><b>${label}</b></button>`).join('')}</div>`)}
      ${row('Colour by', seg('colorBy', [['course', 'Course'], ['type', 'Class type']], p.colorBy || 'course'))}
      <div class="set-actions">
        ${tt().order.length > 1 && !byType() ? '<button type="button" class="btn" id="set-reshuffle">Reshuffle course colours</button>' : ''}
        <button type="button" class="btn quiet" id="look-reset">Back to the defaults</button>
      </div>
    </div></div>`;
  $('#look-body').scrollTop = keep;
}

function openLook(which) {
  if ($('#dlg-settings').open) $('#dlg-settings').close();
  if (which === 'table') { renderTableSettings(); $('#dlg-table').showModal(); } else { renderLook(); $('#dlg-look').showModal(); }
}

/** After any change to how things look: redraw the page and whichever settings dialog is open. */
function refreshLook() {
  save();
  render();
  if ($('#dlg-settings').open) renderSettings();
  if ($('#dlg-table').open) renderTableSettings();
  if ($('#dlg-look').open) renderLook();
}

function applySetting(name, value) {
  store.prefs[name] = name === 'clock12' ? value === 'true' : value;
  applyTheme();
  refreshLook();
}

async function exportBackup() {
  const clean = { ...store, prefs: { ...store.prefs } };
  delete clean.prefs.ghToken;   // never leaves the device
  const text = JSON.stringify({ app: 'sumods', version: 1, exported: new Date().toISOString(), store: clean }, null, 1);
  const result = await saveFile(`sumods-backup-${new Date().toISOString().slice(0, 10)}.json`, text);
  toast(result === 'saved' ? 'Backup downloaded' : 'Could not save the backup here');
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    const incoming = data && data.app === 'sumods' ? data.store : data;
    if (!incoming || typeof incoming !== 'object' || !incoming.prefs) throw new Error('not a SUMods backup');
    if (!confirm('Replace your current timetables, plan and settings with this backup?')) return;
    Object.keys(store).forEach((k) => delete store[k]);
    Object.assign(store, incoming);
    save();
    applyTheme();
    await setTerm(store.term && App.index.terms.some((t) => t.code === store.term) ? store.term : defaultTermCode(App.index.terms));
    refreshRequirements();
    renderSettings();
    toast('Backup restored');
  } catch (err) {
    toast(`That file couldn't be restored — ${err.message || 'unreadable'}`);
  }
}

function bindSettings() {
  if (!$('#settings-btn') || !$('#dlg-settings')) return;   // page and script out of step — don't take the rest down
  $('#settings-btn').addEventListener('click', openSettings);
  const dialogs = ['#dlg-settings', '#dlg-table', '#dlg-look'];
  // a redraw replaces the control you just used: put the keyboard back on it
  const refocus = (dlg, sel) => { const el = $(`${dlg} ${sel}`); if (el) el.focus({ preventScroll: true }); };
  dialogs.forEach((dlg) => $(dlg).addEventListener('click', (e) => {
    const option = e.target.closest('[data-setting] [data-value]');
    const tile = e.target.closest('[data-tile]');
    const open = e.target.closest('[data-open-look]');
    if (option) {
      const { setting } = option.closest('[data-setting]').dataset, { value } = option.dataset;
      applySetting(setting, value);
      refocus(dlg, `[data-setting="${setting}"] [data-value="${value}"]`);
    } else if (tile) {
      store.prefs[tile.dataset.tile] = !showsPart(tile.dataset.tile);
      refreshLook();
      refocus(dlg, `[data-tile="${tile.dataset.tile}"]`);
    } else if (e.target.closest('[data-preview-next]')) {
      App.previewAt = (App.previewAt || 0) + 1;
      renderTableSettings();
      refocus(dlg, '[data-preview-next]');
    } else if (open) openLook(open.dataset.openLook);
    else if (e.target.id === 'look-reset') { LOOK_KEYS.forEach((k) => delete store.prefs[k]); store.prefs.theme = 'auto'; applyTheme(); refreshLook(); }
    else if (e.target.id === 'set-reshuffle') {
      pushUndo('colours');
      tt().order.forEach((code, i) => { tt().courses[code].color = (i * 3 + Math.floor(Math.random() * COLORS)) % COLORS; });
      refreshLook();
      toast('Colours reshuffled', { action: 'Undo', onAction: undo });
    }
  }));
  $('#dlg-settings').addEventListener('click', (e) => {
    const id = e.target.id;
    if (id === 'set-export') exportBackup();
    if (id === 'set-reset-tt' && confirm(`Clear every course and event from your ${App.idx.name} timetable?`)) {
      pushUndo('clear');
      tt().order = []; tt().courses = {}; tt().custom = [];
      save(); render(); renderSettings();
      toast('Timetable cleared', { action: 'Undo', onAction: undo });
    }
    if (id === 'set-reset-plan' && confirm('Clear your whole degree plan, including imported grades?')) {
      store.plan = null; save(); refreshRequirements(); renderSettings(); toast('Plan cleared');
    }
    if (id === 'set-reset-all' && confirm('Reset everything — all timetables, your plan and these settings? This can\'t be undone (download a backup first if unsure).')) {
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
      location.hash = '';
      location.reload();
    }
  });
  dialogs.forEach((dlg) => $(dlg).addEventListener('change', (e) => {
    const { toggle, fade } = e.target.dataset;
    if (toggle) { store.prefs[toggle] = e.target.checked; refreshLook(); refocus(dlg, `[data-toggle="${toggle}"]`); }
    if (fade) {
      const set = new Set(store.prefs.fade || []);
      if (e.target.checked) set.add(fade); else set.delete(fade);
      store.prefs.fade = [...set];
      refreshLook();
      refocus(dlg, `[data-fade="${fade}"]`);
    }
  }));
  $('#dlg-settings').addEventListener('change', (e) => {
    if (e.target.id === 'set-import' && e.target.files[0]) importBackup(e.target.files[0]);
  });
}

/* --------------------------------------------------------------- chrome */

function toast(message, { action, onAction, timeout = 6000 } = {}) {
  const host = $('#toast-host');
  host.innerHTML = '';
  const node = document.createElement('div');
  node.className = 'toast';
  node.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action;
    btn.addEventListener('click', () => { host.innerHTML = ''; onAction?.(); });
    node.appendChild(btn);
  }
  host.appendChild(node);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { if (host.firstChild === node) host.innerHTML = ''; }, timeout);
}

function applyClock() { document.documentElement.classList.toggle('clock12', !!store.prefs.clock12); }

function applyTheme() {
  applyClock();
  const mode = store.prefs.theme;
  document.documentElement.setAttribute('data-theme', mode === 'auto' ? '' : mode);
  const root = document.documentElement;
  Object.entries({ radius: 'data-radius', tableSize: 'data-size', contrast: 'data-contrast', palette: 'data-palette' }).forEach(([k, attr]) => {
    if (!store.prefs[k] || store.prefs[k] === 'normal' || store.prefs[k] === 'classic') root.removeAttribute(attr); else root.setAttribute(attr, store.prefs[k]);
  });
  const accent = ACCENTS.some(([v]) => v === store.prefs.accent) ? store.prefs.accent : 'su';
  if (accent === 'su') document.documentElement.removeAttribute('data-accent');
  else document.documentElement.setAttribute('data-accent', accent);
  const meta = document.querySelector('meta[name="theme-color"]');      // the phone's status bar matches the header
  if (meta) meta.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#004c97');
  const btn = $('#theme-btn');
  if (btn) {
    btn.innerHTML = icon(mode === 'dark' ? 'moon' : mode === 'light' ? 'sun' : 'robot');
    btn.title = `Theme: ${mode}`;
    btn.setAttribute('aria-label', `Theme: ${mode}. Change`);
  }
}

/* --------------------------------------------------------------------- tools */

const pageHead = (title, text) => `<div class="page-head"><h2>${esc(title)}</h2></div><p class="cat-sub page-note">${esc(text)}</p>`;

/* CGPA planner: the average as it stands (from the plan's grades, or typed in), what this term and any repeats
   would do to it, and the average the rest of the degree needs for a target. Kept in store.gpa. */

const GPA_GRADES = Object.entries(GRADE_POINTS).filter(([g]) => g !== 'NA');
const round2 = (n) => (Math.round(n * 100 + 1e-7) / 100).toFixed(2);

function gpaState() {
  const g = store.gpa || (store.gpa = {});
  if (!g.term) g.term = {};
  if (!g.repeat) g.repeat = {};
  return g;
}

/** This term's courses that can still get a grade: on the timetable, with credits, not graded in the plan yet. */
function gpaTermCourses() {
  const graded = new Set(allPlanned().filter((c) => c.term === store.term && c.grade).map((c) => c.code));
  return tt().order.map((code) => App.idx.byCode.get(code)).filter((c) => c && c.credits && !graded.has(c.code));
}

const gpaGraded = () => allPlanned().filter((c) => GRADE_POINTS[c.grade] !== undefined && c.credits);

function gpaNumbers() {
  const g = gpaState();
  const plan = gpaOf(gpaGraded());
  const typed = (v, fallback) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? fallback : Number(v));
  const cgpa = Math.min(4, Math.max(0, typed(g.cgpa, plan ? plan.gpa : 0)));
  const credits = Math.max(0, typed(g.credits, plan ? plan.credits : 0));
  let points = cgpa * credits, total = credits, termPoints = 0, termCredits = 0;
  gpaTermCourses().forEach((c) => {
    const v = GRADE_POINTS[g.term[c.code]];
    if (v === undefined) return;
    termPoints += v * c.credits; termCredits += c.credits;
  });
  gpaGraded().forEach((c) => {                              // a repeat swaps the old grade for the new one
    const v = GRADE_POINTS[g.repeat[`${c.term}|${c.code}`]];
    if (v !== undefined) points += (v - GRADE_POINTS[c.grade]) * c.credits;
  });
  points += termPoints; total += termCredits;
  const program = currentProgram();
  const need = program && program.totalCredits ? program.totalCredits : 0;
  const done = Math.max(earnedCredits(allPlanned()), credits) + termCredits;
  const left = Math.max(0, typed(g.left, need ? Math.max(0, need - done) : 0));
  return { plan, cgpa, credits, points, total, left, need, termGpa: termCredits ? termPoints / termCredits : null, termCredits, now: total ? points / total : null };
}

function gpaOutHTML() {
  const n = gpaNumbers();
  const g = gpaState();
  const custom = Number(g.target);
  const targets = [...new Set([2, 2.5, 3, 3.5].concat(custom > 0 && custom <= 4 ? [custom] : []))].sort((a, b) => a - b);
  const nearest = (v) => GPA_GRADES.filter(([, p]) => p >= v - 1e-9).pop();
  const rows = targets.map((t) => {
    const need = n.left ? (t * (n.total + n.left) - n.points) / n.left : null;
    let text = '', cls = '';
    if (need === null) { cls = n.now !== null && n.now >= t - 1e-9 ? 'ok' : 'bad'; text = cls === 'ok' ? 'Reached' : 'Not reached'; }
    else if (need <= 0) { cls = 'ok'; text = 'Safe, whatever comes'; }
    else if (need > 4 + 1e-9) { cls = 'bad'; text = 'Out of reach'; }
    else { const letter = nearest(need); text = `${round2(need)}<small>about ${letter[0]} on average</small>`; }
    return `<tr class="${cls}${t === custom ? ' mine' : ''}"><th>${t.toFixed(2)}</th><td>${text}</td></tr>`;
  }).join('');
  const best = n.total + n.left ? (n.points + 4 * n.left) / (n.total + n.left) : null;
  const delta = n.now !== null && n.credits ? n.now - n.cgpa : 0;
  return `<div class="gpa-big"><span>CGPA after this</span><b>${n.now === null ? '–' : round2(n.now)}</b>
      ${Math.abs(delta) >= 0.005 ? `<em class="${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${round2(Math.abs(delta))}</em>` : ''}
      ${n.termGpa !== null ? `<small>This term alone: ${round2(n.termGpa)} over ${n.termCredits} SU</small>` : '<small>Pick grades to see it move</small>'}</div>
    <h3 class="look-h">Average you need over the ${n.left ? `next ${n.left} SU` : 'rest'}</h3>
    ${n.left ? '' : '<p class="cat-sub">Enter the credits you have left to see what each target takes.</p>'}
    ${!n.left && n.now === null ? '' : `<table class="gpa-table"><thead><tr><th>To finish with</th><td>you need</td></tr></thead><tbody>${rows}</tbody></table>`}
    ${best !== null && n.left ? `<p class="cat-sub">Straight A's from here would end at ${round2(best)}.</p>` : ''}`;
}

function renderGpa() {
  const host = $('#gpa-body');
  if (host.contains(document.activeElement) && document.activeElement.matches('input')) { $('#gpa-out').innerHTML = gpaOutHTML(); return; }
  if (!App.union) ensureUnion().then(() => { if (store.view === 'gpa') renderGpa(); });
  const g = gpaState();
  const n = gpaNumbers();
  const options = (value, blank) => `<option value="">${blank}</option>${GPA_GRADES.map(([k]) => `<option${k === value ? ' selected' : ''}>${k}</option>`).join('')}`;
  const num = (id, label, value, placeholder, attrs) => `<label class="gpa-field"><span>${label}</span><input type="number" class="gpa-in" data-gpa="${id}" value="${value ?? ''}" placeholder="${placeholder}" ${attrs}></label>`;
  const term = gpaTermCourses();
  const graded = gpaGraded().sort((a, b) => GRADE_POINTS[a.grade] - GRADE_POINTS[b.grade] || a.code.localeCompare(b.code));
  const row = (c, key, attr, value, blank) => `<label class="gpa-row"><span class="cat-code">${esc(c.code)}</span><span class="sem-title">${esc(c.title || '')}</span><span class="sem-cr">${c.credits} SU</span>
    ${c.grade ? `<span class="gpa-old">${esc(c.grade)}</span>` : ''}<select class="grade-select" ${attr}="${esc(key)}" aria-label="Grade for ${esc(c.code)}">${options(value, blank)}</select></label>`;
  host.innerHTML = `${pageHead('CGPA planner', 'Try grades and see where your average lands. Nothing here changes your degree plan.')}
    <div class="gpa-layout"><div>
      <section class="card tool-card"><h3 class="look-h">Where you stand</h3>
        <div class="gpa-fields">
          ${num('cgpa', 'CGPA now', g.cgpa, n.plan ? round2(n.plan.gpa) : '0.00', 'min="0" max="4" step="0.01" inputmode="decimal"')}
          ${num('credits', 'Credits in it (SU)', g.credits, n.plan ? n.plan.credits : '0', 'min="0" max="300" step="1" inputmode="decimal"')}
          ${num('left', 'Credits left after this term', g.left, n.need ? gpaNumbers().left : 'e.g. 60', 'min="0" max="300" step="1" inputmode="decimal"')}
          ${num('target', 'Your target', g.target, 'e.g. 3.20', 'min="0" max="4" step="0.01" inputmode="decimal"')}
        </div>
        <p class="cat-sub">${n.plan ? `Empty boxes use your degree plan${n.need ? ` (${n.need} SU to graduate)` : ''}.` : 'Your degree plan has no grades yet: type your numbers, or <button type="button" class="link-btn" data-view="plan">import your transcript</button> there.'}</p></section>
      <section class="card tool-card"><h3 class="look-h">This term: ${esc(App.idx.name)}</h3>
        ${term.length ? term.map((c) => row(c, c.code, 'data-gpa-term', g.term[c.code], '–')).join('') : '<p class="empty-note">No courses on your timetable waiting for a grade.</p>'}</section>
      ${graded.length ? `<details class="card tool-card"${Object.values(g.repeat).some(Boolean) ? ' open' : ''}><summary class="look-h">What if you repeat a course?</summary>
        <p class="cat-sub">Counts the new grade instead of the old one. Lowest grades first.</p>
        ${graded.slice(0, 40).map((c) => row(c, `${c.term}|${c.code}`, 'data-gpa-repeat', g.repeat[`${c.term}|${c.code}`], 'keep')).join('')}</details>` : ''}
    </div>
    <aside class="card tool-card gpa-out" id="gpa-out" aria-live="polite">${gpaOutHTML()}</aside></div>`;
}

/* Programmes: any major or minor's requirements, up to three side by side. */

function compareCodes() {
  const known = (store.prefs.compare || []).filter((c) => (App.programs || []).some((p) => p.code === c));
  return known.length ? known.slice(0, 3) : [homeProgram()].filter(Boolean);
}
const programTitle = (p) => (isMinor(p.code) ? `${minorLabel(p.name)} minor` : p.name);

function renderProgrammes() {
  const host = $('#programmes-body');
  if (!(App.programs || []).length) { host.innerHTML = '<p class="empty-note">Loading…</p>'; return; }
  if (!App.union) ensureUnion().then(() => { if (store.view === 'programmes') renderProgrammes(); });
  const codes = compareCodes();
  const cols = codes.map((code) => ({ code, r: browseProgram(code) }));
  const options = (sel) => {
    const opt = (p) => `<option value="${esc(p.code)}"${p.code === sel ? ' selected' : ''}${codes.includes(p.code) && p.code !== sel ? ' disabled' : ''}>${esc(programTitle(p))}</option>`;
    return `<optgroup label="Majors">${majorPrograms().map(opt).join('')}</optgroup><optgroup label="Double majors">${App.programs.filter((p) => isDM(p.code)).map(opt).join('')}</optgroup><optgroup label="Minors">${minorList().map(opt).join('')}</optgroup>`;
  };
  const ready = cols.filter((c) => c.r);
  const KINDS = [['university', 'University courses'], ['required', 'Required'], ['core', 'Core electives'], ['area', 'Area electives'], ['free', 'Free electives'], ['faculty', 'Faculty courses'], ['engineering', 'Engineering'], ['basicscience', 'Basic science']]
    .filter(([k]) => ready.some((c) => c.r.groups.some((g) => g.kind === k)));
  const chip = (slot) => {
    const st = bestSlotStatus(slot).state;
    return `<button type="button" class="pr-chip ${st}" data-open-course="${esc(slotCodes(slot)[0])}" title="${esc(((App.union && App.union.get(slotCodes(slot)[0])) || {}).title || '')}">${esc(slotLabel(slot))}</button>`;
  };
  const cell = (r, kind) => {
    const gs = r.groups.filter((g) => g.kind === kind);
    if (!gs.length) return '<span class="gr-muted">–</span>';
    return gs.map((g) => {
      const list = g.courses || [];
      const need = [creditText(g.credits ?? null, g.ects), g.minCourses ? `${g.minCourses} courses` : ''].filter(Boolean).join(', ');
      return `<div class="pr-cell">${gs.length > 1 ? `<small>${esc(g.name)}</small>` : ''}<b>${esc(need || `${list.length} courses`)}</b>
        ${list.length ? `<details data-pr="${esc(`${r.code}:${g.name}`)}"${(App.prOpen || new Set(codes.length === 1 && kind === 'required' ? [`${r.code}:${g.name}`] : [])).has(`${r.code}:${g.name}`) ? ' open' : ''}><summary>${list.length} on the list</summary>
          ${g.note ? `<p class="cat-sub">${esc(g.note)}</p>` : ''}<div class="pr-chips">${list.slice(0, 120).map(chip).join('')}${list.length > 120 ? `<button type="button" class="link-btn" data-pr-courses="${esc(r.code)}">all ${list.length} in Courses</button>` : ''}</div></details>` : ['engineering', 'basicscience'].includes(kind) ? '<button type="button" class="link-btn" data-view="courses" data-cat-group="science">Courses that count</button>' : g.note ? `<p class="cat-sub">${esc(g.note)}</p>` : ''}</div>`;
    }).join('');
  };
  let shared = '';
  if (ready.length > 1) {
    const lists = ready.map((c) => {
      const of = (kinds) => new Set(c.r.groups.filter((g) => kinds.includes(g.kind)).flatMap((g) => flatCourseCodes(g.courses)));
      return { name: programTitle(c.r), req: of(['required']), elect: of(['core', 'area']), uni: of(['university']) };
    });
    const inAll = [...lists[0].req].filter((c) => lists.every((l) => l.req.has(c)));
    const lines = [[lists.length === 2 ? 'Required in both' : 'Required in all three', inAll]];
    lists.forEach((a) => lists.forEach((b) => { if (a !== b) lines.push([`Required in ${a.name}, an elective in ${b.name}`, [...a.req].filter((c) => b.elect.has(c) && !b.req.has(c))]); }));
    if (lists.length === 2) lines.push(['An elective in both', [...lists[0].elect].filter((c) => lists[1].elect.has(c) && !lists[0].req.has(c) && !lists[1].req.has(c))]);
    const uni = [...lists[0].uni].filter((c) => lists.every((l) => l.uni.has(c)));
    shared = `<section class="card tool-card"><h3 class="look-h">What they share</h3>
      ${uni.length ? `<p class="cat-sub">The ${uni.length} university courses are common to all of them.</p>` : ''}
      ${lines.filter(([, l]) => l.length).map(([t, l]) => `<div class="pr-share"><b>${esc(t)}</b> <span class="gr-muted">${l.length}</span><div class="pr-chips">${l.sort((a, b) => naturalKey(a).localeCompare(naturalKey(b))).map(chip).join('')}</div></div>`).join('') || '<p class="empty-note">No required or elective course appears in more than one of these lists.</p>'}
      <p class="cat-sub">A course on two lists isn't always allowed to count twice; the double major and minor rules decide that.</p></section>`;
  }
  host.innerHTML = `${pageHead('Programmes', 'What a major or minor asks for, with up to three side by side. Filled chips are courses you have taken or planned.')}
    ${cols.length < 3 ? `<button type="button" class="btn small pr-add" data-pr-add>${icon('plus')} Compare with another</button>` : ''}
    <div class="pr-scroll"><table class="pr-table" style="--cols:${cols.length}">
      <thead><tr><th></th>${cols.map((c, i) => `<th><div class="pr-pick"><select class="select" data-pr-pick="${i}" aria-label="Programme ${i + 1}">${options(c.code)}</select>
        ${cols.length > 1 ? `<button type="button" class="sem-x" data-pr-drop="${i}" aria-label="Remove this column">✕</button>` : ''}</div></th>`).join('')}
</tr></thead>
      <tbody><tr><th>In total</th>${cols.map((c) => `<td>${c.r ? `<b class="pr-total">${esc(creditText(c.r.totalCredits ?? null, c.r.totalEcts) || '–')}</b><small class="gr-muted">${c.r.entry && c.r.entry !== 'any' ? `entering ${esc(termLabel(c.r.entry))}` : ''}</small>` : c.r === null ? 'Loading…' : 'Not available'}</td>`).join('')}</tr>
      ${KINDS.map(([k, label]) => `<tr><th>${label}</th>${cols.map((c) => `<td>${c.r ? cell(c.r, k) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${shared}
    <p class="cat-sub">From the university's degree pages. Check them before you decide anything: ${ready.filter((c) => c.r.source).map((c) => `<a href="${esc(c.r.source)}" target="_blank" rel="noopener">${esc(programTitle(c.r))}</a>`).join(', ')}.</p>`;
}

/* Wallpaper: the week drawn for a phone, tablet or desktop background. Kept in store.prefs.wall. */

const WALL_SIZES = [['iphone', 'iPhone', 390, 844, 3], ['iphonemax', 'iPhone Plus / Max', 430, 932, 3], ['android', 'Android', 360, 800, 3], ['tablet', 'Tablet', 820, 1180, 2], ['desktop', 'Desktop', 960, 540, 2]];
const WALL_BACKS = [['auto', 'Like the site'], ['light', 'Light'], ['dark', 'Dark'], ['brand', 'Site colour']];

function wallOptions() {
  const w = { size: 'iphone', back: 'auto', line: 'room', clock: true, ...(store.prefs.wall || {}) };
  const [, label, W, H, scale] = WALL_SIZES.find(([k]) => k === w.size) || WALL_SIZES[0];
  return { ...w, label, W, H, scale };
}

function wallpaperSVG() {
  const o = wallOptions();
  const root = document.documentElement, was = root.getAttribute('data-theme');
  if (o.back === 'light' || o.back === 'dark') root.setAttribute('data-theme', o.back);     // read that theme's colours, then put the page back
  try { return timetableColumnsSVG(o); } finally { if (was === null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', was); }
}

function renderWallpaper() {
  const host = $('#wallpaper-body');
  const o = wallOptions();
  const svg = wallpaperSVG();
  const pick = (key, options, value) => `<div class="seg wrap" data-wall="${key}">${options.map(([v, label]) => `<button type="button" data-value="${v}" aria-pressed="${String(v) === String(value)}">${esc(label)}</button>`).join('')}</div>`;
  const row = (title, html) => `<div class="look-block"><h3 class="look-h">${title}</h3>${html}</div>`;
  host.innerHTML = `${pageHead('Wallpaper', 'Your week as a background picture, in the colours of your timetable.')}
    <div class="wall-layout"><div class="card tool-card">
      ${row('For', pick('size', WALL_SIZES.map(([k, label]) => [k, label]), o.size))}
      ${row('Background', pick('back', WALL_BACKS, o.back))}
      ${row('Under the course code', pick('line', [['room', 'Room'], ['time', 'Time'], ['none', 'Nothing']], o.line))}
      ${o.size === 'desktop' ? '' : row('Space for the lock screen clock', pick('clock', [['true', 'Leave it'], ['false', 'Fill the screen']], o.clock))}
      <div class="set-actions"><button type="button" class="btn primary" id="wall-save"${svg ? '' : ' disabled'}>Save picture</button>
        <button type="button" class="btn" id="wall-look">${icon('palette')} Class colours</button></div>
      <p class="cat-sub">${o.W * o.scale} × ${o.H * o.scale} pixels. On a phone, save it, then set it from your photos.</p></div>
    <div class="wall-prev ${o.size}">${svg || '<div class="wall-none"><p>Add courses to your timetable first.</p><button type="button" class="btn primary" data-view="timetable">Open the timetable</button></div>'}</div></div>`;
}

/* Ask an AI: connecting an assistant to SUMods (mcp.php), with a sample chat and the steps for each assistant. */

const MCP_URL = 'https://sumods.com/mcp';
// opens Claude's own "Add custom connector" window with the name and address filled in; swap for the directory page once listed
const CLAUDE_ADD = 'https://claude.ai/directory/sumods';          // our page in Claude's directory
const CHATGPT_ADD = 'https://chatgpt.com/plugins';
const ASSISTANTS = {
  // marks from simple-icons (CC0); the names and marks belong to their owners
  claude: { name: 'Claude', mark: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' },
  chatgpt: { name: 'ChatGPT', mark: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' },
};
const aiMark = (id) => `<svg class="ai-mark ${id}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${ASSISTANTS[id].mark}"/></svg>`;

/** The first way to take these courses without a clash and with Fridays free, as grid blocks; null when there is none. */
function sampleWeek(codes) {
  const slots = codes.flatMap((code) => { const course = App.idx.byCode.get(code); return course ? course.components.map((comp) => ({ course, comp })) : []; });
  if (new Set(slots.map((x) => x.course.code)).size < codes.length) return null;
  let tries = 0;
  const place = (i, blocks, lecture) => {
    if (i === slots.length) return blocks;
    const { course, comp } = slots[i];
    for (const sec of comp.type ? compatibleSections(course, comp, lecture) : comp.sections) {
      if (++tries > 4000) return null;
      if (!sec.meetings.length || sec.meetings.some((m) => m.day > 3 || m.end > 18 * 60 + 40 || blocks.some((o) => o.day === m.day && overlapMinutes(o, m) > 0))) continue;
      const got = place(i + 1, blocks.concat(sec.meetings.map((m) => ({ day: m.day, start: m.start, end: m.end, code: course.code, color: codes.indexOf(course.code) }))), comp.type ? lecture : sec);
      if (got) return got;
    }
    return null;
  };
  return place(0, [], null);
}

function weekMini(blocks) {
  const from = Math.min(...blocks.map((b) => b.start)), span = Math.max(...blocks.map((b) => b.end)) - from;
  return `<span class="ai-week">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d, i) => `<span><i>${d}</i><span>${blocks.filter((b) => b.day === i)
    .map((b) => `<u class="k${b.color}" style="top:${(b.start - from) / span * 100}%;height:${(b.end - b.start) / span * 100}%">${esc(b.code)}</u>`).join('')}</span></span>`).join('')}</span>`;
}

/** What the sample chat says: questions and the answers this term's data gives. */
function sampleChat() {
  if (App.askChat && App.askChat.idx === App.idx && App.askChat.exams === App.exams) return App.askChat.list;
  const list = [];
  const c = App.idx.byCode.get('CS 201') || App.idx.courses.find((x) => x.components.some((k) => !k.type && k.sections.some((y) => y.meetings.length)));
  const lec = c && (c.components.find((k) => !k.type) || c.components[0]).sections.filter((x) => x.meetings.length);
  if (lec && lec.length) {
    list.push({ q: `When is ${c.code}?`, tool: 'get_course', a: `<b>${esc(c.title)}</b>, ${lec.length} lecture section${lec.length === 1 ? '' : 's'} in ${esc(App.idx.name)}.`
      + lec.slice(0, 2).map((x) => `<br>${esc(x.group)}: ${esc(x.meetings.map((m) => `${DAYS[m.day]} ${hhmm(m.start)}–${hhmm(m.end)}`).join(', '))}`).join('') });
  }
  const sets = [['CS 201', 'MATH 204', 'PHYS 113', 'HUM 201'], ['CS 201', 'PHYS 113', 'ENS 211', 'HUM 201'], ['CS 201', 'PHYS 113', 'HIST 191'], ['MATH 101', 'NS 101', 'SPS 101']];
  const codes = sets.find((x) => sampleWeek(x));
  if (codes) list.push({ q: `Build my week with ${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}. Keep Friday free.`, tool: 'plan_timetable', a: `This one has no clashes, and Friday is free.${weekMini(sampleWeek(codes))}` });
  const finals = (codes || []).map((code) => (App.exams && App.exams.byCode.get(code) || [])[0]).filter((x) => x && x.date);
  if (codes && finals.length === codes.length) {
    list.push({ q: 'And the finals?', tool: 'get_exams', a: finals.map((x, i) => `${esc(codes[i])}: ${esc(shortDate(x.date))}${x.start === null || x.start === undefined ? '' : `, ${hhmm(x.start)}`}`).join('<br>') });
  }
  App.askChat = { idx: App.idx, exams: App.exams, list };
  return list;
}

const chatUsed = (tool) => `<p class="ai-used">${aiMark('claude')}${aiMark('chatgpt')}<span>Used SUMods: ${tool}</span></p>`;
const chatHTML = (list) => list.map((x) => `<p class="ai-me">${esc(x.q)}</p>${chatUsed(x.tool)}<div class="ai-a">${x.a}</div>`).join('');

/** Name, buttons and the chat that types itself. On the home page and on top of Ask an AI. */
function askCard(home) {
  const chat = sampleChat();
  return `<section class="ai-card card">
    <div class="ai-copy"><h2>Ask Claude or ChatGPT about Sabancı</h2>
      <p>Add SUMods once. Your assistant then looks up courses, seats, finals and free rooms itself, and builds a timetable you can open here.</p>
      <div class="ai-add"><a class="btn big primary" href="${esc(CLAUDE_ADD)}" target="_blank" rel="noopener">${aiMark('claude')} Add to Claude</a>
        <button type="button" class="btn big" data-ai-steps="chatgpt">${aiMark('chatgpt')} Add to ChatGPT</button></div>
      <p class="ai-fine">No sign-in at SUMods, and it can't see your timetable or grades.${home ? ' <button type="button" class="link-btn" data-ai-steps="claude">See the steps</button>' : ''}</p></div>
    ${chat.length ? `<div class="ai-demo"><p class="sr-only">A sample chat. ${chat.map((x) => esc(x.q)).join(' ')} The assistant answers each from SUMods.</p>
      <div class="ai-log" aria-hidden="true"></div>
      <div class="ai-box" aria-hidden="true"><span></span><i>${icon('chevron')}</i></div>
      <button type="button" class="ai-pause" data-ai-pause></button></div>` : ''}</section>`;
}

const calmMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

/** Types the sample chat into the card inside `host`, over and over, until the card goes away. */
async function playChat(host) {
  const demo = host.querySelector('.ai-demo');
  if (!demo) return;
  const log = demo.querySelector('.ai-log'), box = demo.querySelector('.ai-box span'), btn = demo.querySelector('.ai-pause');
  const chat = sampleChat();
  const label = () => { btn.textContent = App.aiPaused ? 'Play' : 'Pause'; btn.setAttribute('aria-label', `${App.aiPaused ? 'Play' : 'Pause'} the animations`); };
  label();
  if (calmMotion()) { btn.hidden = true; log.innerHTML = chatHTML(chat); return; }
  // gone when the page was drawn again or left; both start a new one when they come back
  const alive = () => demo.isConnected && demo.offsetParent;
  const wait = async (ms) => {
    await new Promise((r) => setTimeout(r, ms));
    while (App.aiPaused && alive()) await new Promise((r) => setTimeout(r, 200));
    return alive();
  };
  for (;;) {
    log.innerHTML = '';
    for (const x of chat) {
      if (!await wait(900)) return;
      for (let i = 1; i <= x.q.length; i += 1) { box.textContent = x.q.slice(0, i); if (!await wait(34)) return; }
      if (!await wait(420)) return;
      box.textContent = '';
      log.insertAdjacentHTML('beforeend', `<p class="ai-me">${esc(x.q)}</p>`);
      if (!await wait(450)) return;
      log.insertAdjacentHTML('beforeend', chatUsed(x.tool));
      if (!await wait(800)) return;
      log.insertAdjacentHTML('beforeend', `<div class="ai-a">${x.a}</div>`);
      if (!await wait(2600)) return;
    }
    if (!await wait(3000)) return;
  }
}

/* The steps, each with a drawing of what to press. The drawings are ours: Claude and ChatGPT look different and change now and then,
   so only the words on their buttons are theirs. */
const HAND = '<svg class="ai-hand" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5l9.5 7-4.3.6 2.4 4.6-1.9 1-2.4-4.6L3 13.2z"/></svg>';
const press = (text, cls = '') => `<span class="ai-press ${cls}">${text}${HAND}</span>`;
const field = (label, value, after = '') => `<label>${label}</label><span class="ai-field"><b>${value}</b>${after}</span>`;
const AI_STEPS = {
  claude: { go: ['Add to Claude', CLAUDE_ADD], steps: [
    ['Press Add to Claude', 'It opens the SUMods page in Claude\'s directory. Sign in there first if it asks.',
      () => `<h4>SUMods</h4><p>Courses, seats, finals and free rooms at Sabancı.</p>${press(`${aiMark('claude')} Add to Claude`, 'main')}`],
    ['Press Connect', 'SUMods has no accounts, so there is nothing to sign in to. The page can look a little different from this.',
      () => `<h4>SUMods</h4><p>Look up Sabancı University courses, seats, finals and free rooms, and build clash-free timetables.</p>${press('Connect', 'main')}`],
    ['Turn it on in a chat', 'Open + → Connectors and switch SUMods on. Then ask.',
      () => `<ul class="ai-menu"><li>Add files</li><li class="on">Connectors</li></ul><div class="ai-row">SUMods ${press('<i class="ai-sw"></i>', 'bare')}</div><div class="ai-chatbox"><b>+</b> Which core electives still have seats?</div>`],
  ] },
  chatgpt: { go: ['Open ChatGPT Plugins', CHATGPT_ADD], steps: [
    ['Open Plugins and press +', 'On the web, not in the app. Then choose Add custom MCP server.',
      () => `<h4>Plugins</h4><div class="ai-row">Your plugins <b class="ai-plus">+</b></div>${press('Add custom MCP server')}`],
    ['Paste the address', 'Give it a name, and put the address under Connection.',
      () => `<h4>Add custom MCP server</h4>${field('Name', 'SUMods')}${field('Connection', MCP_URL, HAND)}`],
    ['No authentication, then create it', 'Pick No authentication, read and tick the warning, then choose Create as a plugin.',
      () => `${field('Authentication', 'No authentication')}<p class="ai-tick"><i></i> I understand and want to continue</p>${press('Create as a plugin', 'main')}`],
    ['Install it, then type @', 'Install the plugin. In a new chat, type @ and pick SUMods.',
      () => `<div class="ai-row">SUMods ${press('Install')}</div><div class="ai-chatbox"><b class="ai-at">@SUMods</b> When is my CS 201 final?</div>`],
  ] },
};

const askFor = () => (App.askFor === 'chatgpt' ? 'chatgpt' : 'claude');

function stepsHTML() {
  const id = askFor(), { steps, go } = AI_STEPS[id], at = App.askStep || 0;
  return `<div class="ai-steps-head"><h3>How to connect</h3><div class="seg" role="group" aria-label="Assistant">${Object.keys(ASSISTANTS).map((k) =>
    `<button type="button" data-ai-for="${k}" aria-pressed="${k === id}">${aiMark(k)} ${ASSISTANTS[k].name}</button>`).join('')}</div></div>
    <div class="ai-guide"><div><ol>${steps.map(([t, s], i) => `<li><button type="button" data-ai-step="${i}"${i === at ? ' aria-current="step"' : ''}><b>${esc(t)}</b><span>${esc(s)}</span></button></li>`).join('')}</ol>
      <a class="btn primary" href="${esc(go[1])}" target="_blank" rel="noopener">${aiMark(id)} ${go[0]}</a></div>
      <div class="ai-window" aria-hidden="true"><div class="ai-bar"><i></i><i></i><i></i><span>${aiMark(id)} ${ASSISTANTS[id].name}</span></div><div class="ai-scene">${steps[at][2]()}</div></div></div>
    <p class="ai-fine">${id === 'claude' ? 'On a Team or Enterprise plan an owner adds it first.'
    : 'If you don\'t see Add custom MCP server, your plan doesn\'t have it: OpenAI lists Business, Enterprise and Edu.'}</p>`;
}

function renderSteps(focus) {
  const host = $('#ask-steps');
  if (!host) return;
  host.innerHTML = stepsHTML();
  if (focus) $(focus).focus({ preventScroll: true });
}

function startSteps() {
  clearInterval(App.askTimer);
  if (calmMotion()) return;
  App.askTimer = setInterval(() => {
    const host = $('#ask-steps');
    if (store.view !== 'ask' || !host) { clearInterval(App.askTimer); return; }
    if (App.aiPaused || host.matches(':hover') || host.contains(document.activeElement)) return;
    App.askStep = ((App.askStep || 0) + 1) % AI_STEPS[askFor()].steps.length;
    renderSteps();
  }, 5000);
}

function renderAsk() {
  const host = $('#ask-body');
  host.innerHTML = `${askCard(false)}
    <section class="card ai-steps" id="ask-steps">${stepsHTML()}</section>
    <section class="card tool-card" id="ask-connect"><h3 class="look-h">Another assistant?</h3>
      <p class="cat-sub">Any app that takes a remote MCP server works with this address, without a key.</p>
      <div class="ask-url"><input class="fd-input" id="ask-url" readonly value="${MCP_URL}" aria-label="Address of the SUMods MCP server"><button type="button" class="btn" id="ask-url-copy">${icon('copy')} Copy</button><a class="btn" href="#guide/connect-an-assistant">Read the guide</a></div>
      <p class="cat-sub">It only reads what SUMods already shows. Assistants still make mistakes, so check seats on BannerWeb before you register.</p></section>`;
  playChat(host);
  startSteps();
}

/** The buttons shared by the home page's card and Ask an AI. */
function onAskClick(e) {
  if (e.target.closest('[data-ai-pause]')) {
    App.aiPaused = !App.aiPaused;
    const b = e.target.closest('[data-ai-pause]');
    b.textContent = App.aiPaused ? 'Play' : 'Pause'; b.setAttribute('aria-label', `${b.textContent} the animations`);
  }
  const to = e.target.closest('[data-ai-steps]');
  if (!to) return;
  App.askFor = to.dataset.aiSteps; App.askStep = 0;
  if (store.view !== 'ask') setView('ask'); else renderSteps();
  $('#ask-steps').scrollIntoView({ behavior: calmMotion() ? 'auto' : 'smooth', block: 'center' });
}

/* ------------------------------------------------- how a course is graded */

/* Grading from the syllabi the site has read (data/<term>-syllabi.json). A term without them yet falls back on
   the newest earlier term's for the same course, and says which. */
const GR_KINDS = [
  ['final', 'Final'], ['mid', 'Midterms'], ['work', 'Quizzes and homework'],
  ['proj', 'Projects and papers'], ['pres', 'Participation and attendance'], ['other', 'Other'],
];
function gradeKind(name) {
  if (/project|paper|report|case stud|presentation|team member/i.test(name)) return 'proj';
  if (/final/i.test(name)) return 'final';
  if (/midterm/i.test(name)) return 'mid';
  if (/quiz|homework|assignment|\blabs?\b/i.test(name)) return 'work';
  if (/participation|attendance/i.test(name)) return 'pres';
  return 'other';
}

/** Does this line of a syllabus ask you to come to class? Lines about exams and make-ups talk about "attending" too. */
function asksAttendance(note) {
  if (!/attend|absen/i.test(note)) return false;
  if (/\bnot (mandatory|compulsory|required|obligatory)|optional/i.test(note)) return false;
  if (/attendance (is|are|to|in|for|at|requirement|rate|policy|grade)|mandatory|compulsory|\d+ ?%|absences|failure to attend|attend all/i.test(note)) return !/attend an exam/i.test(note);
  return !/make-?up|medical|exam|office hours|official document|with a computer/i.test(note);
}

/** Earlier terms' syllabi and the seat history: only the course panel, the grading filters and Compare need them. */
function loadExtras() {
  const term = store.term;
  if (App.extras && App.extras.term === term) return App.extras.ready;
  const x = App.extras = { term, old: [] };
  x.ready = (async () => {
    const catalog = await loadCatalog();
    const older = ((catalog && catalog.syllabi) || []).filter((t) => t < term).sort().reverse().slice(0, 3);
    const [old] = await Promise.all([
      Promise.all(older.map(async (t) => ({ term: t, raw: await loadSide(t, 'syllabi') }))),
      App.seatHistory === undefined ? (window.SUMODS_DATA ? Promise.resolve(window.SUMODS_DATA.seatHistory) : fetchJSON('data/seat-history.json').catch(() => null))
        .then((h) => { App.seatHistory = h || null; }) : null,
    ]);
    x.old = old.filter((o) => o.raw);
    if (store.term === term) refreshDetails();
  })();
  return x.ready;
}

/** Redraw what shows a course's details, once something for them has arrived. */
function refreshDetails() {
  if ($('#dlg-course').open) openCourseDialog($('#course-add').dataset.code, { keepPolling: true });
  if (store.view === 'compare') renderCompare();
  if (store.view === 'courses') renderCatalog();
}

/** A course's grading: { term, groups: [{ names, comps, rules, notes }] } with sections graded alike put together, or null. */
function courseGrading(code) {
  const from = [{ term: store.term, raw: App.syllabi }, ...((App.extras && App.extras.term === store.term && App.extras.old) || [])]
    .find((s) => s.raw && s.raw.courses && s.raw.courses[code]);
  if (!from) return null;
  const groups = [];
  for (const [name, g] of Object.entries(from.raw.courses[code])) {
    if (!(g.comps || []).length) continue;
    const key = JSON.stringify(g.comps.map((c) => [c.name, c.weight]));
    const same = groups.find((x) => x.key === key);
    if (same) { same.names.push(name); same.rules.push(...(g.rules || [])); same.notes.push(...(g.notes || [])); }
    else groups.push({ key, names: [name], comps: g.comps, rules: [...(g.rules || [])], notes: [...(g.notes || [])] });
  }
  return groups.length ? { term: from.term, groups } : null;
}

const gradeShares = (comps) => comps.reduce((o, c) => { const k = gradeKind(c.name); o[k] = (o[k] || 0) + c.weight; return o; }, {});
const pct = (n) => `${Math.round(n * 10) / 10}%`;

/** What the filters ask about; where sections differ, a course only passes if every section does. */
function gradingFacts(code) {
  const g = courseGrading(code);
  if (!g) return null;
  const shares = g.groups.map((x) => gradeShares(x.comps));
  const has = (k) => shares.some((s) => s[k]);
  const listed = g.term === store.term && App.exams && App.exams.byCode.has(code);       // the finals list knows better than the syllabus
  const attendance = attendanceOf(g);
  return {
    nofinal: !has('final') && !listed, noexam: !has('final') && !has('mid') && !listed,
    project: shares.every((s) => (s.proj || 0) >= 50), noquiz: !g.groups.some((x) => x.comps.some((c) => /quiz/i.test(c.name))),
    noatt: !attendance.graded && !attendance.rule && !attendance.note,
  };
}
const GRADE_FILTERS = [
  ['nofinal', 'No final exam'], ['noexam', 'No exams at all'], ['project', 'Half or more from projects and papers'],
  ['noatt', 'No attendance requirement'], ['noquiz', 'No quizzes'],
];

function attendanceOf(g) {
  const lines = g.groups.flatMap((x) => x.notes).flatMap((n) => n.split(/(?<=[.!?])\s+|[●•]/)).map((n) => n.trim()).filter(asksAttendance);
  const graded = Math.max(...g.groups.map((x) => x.comps.filter((c) => /attendance/i.test(c.name)).reduce((n, c) => n + c.weight, 0)));
  return { graded, rule: g.groups.flatMap((x) => x.rules).find((r) => r.type === 'attendance'),
    note: lines.find((n) => /mandatory|compulsory|required|must|\d ?%|\bNA\b|fail|zero/i.test(n)) || lines[0] };
}
function attendanceText(g) {
  const a = attendanceOf(g);
  const at = a.note ? a.note.search(/attend|absen/i) : 0;
  if (a.note && a.note.length > 200 && at > 60) a.note = a.note.slice(at);           // the rule sits at the end of a run-on line
  return [a.graded ? `${pct(a.graded)} of the grade` : '', a.rule && a.rule.min ? `at least ${a.rule.min}% required` : '', a.note || ''].filter(Boolean).join('. ');
}

const compText = (c) => `${c.name}${c.count > 1 ? ` (${c.count})` : ''} ${pct(c.weight)}`;
function gradeBar(comps) {
  const s = gradeShares(comps);
  const total = Object.values(s).reduce((a, b) => a + b, 0) || 1;
  return `<div class="gb" role="img" aria-label="${esc(GR_KINDS.filter(([k]) => s[k]).map(([k, l]) => `${l} ${pct(s[k])}`).join(', '))}">${GR_KINDS.filter(([k]) => s[k]).map(([k, l]) =>
    `<span class="gk-${k}" style="flex:${s[k] / total}" title="${esc(`${l}: ${comps.filter((c) => gradeKind(c.name) === k).map(compText).join(', ')}`)}"></span>`).join('')}</div>`;
}
const gradeLegend = (comps) => { const s = gradeShares(comps); return `<p class="gb-legend">${GR_KINDS.filter(([k]) => s[k]).map(([k, l]) => `<span><i class="gk-${k}"></i>${l} <b>${pct(s[k])}</b></span>`).join('')}</p>`; };

const listGrading = (code) => { const g = courseGrading(code); return g ? `<div class="cat-grade">${gradeBar(g.groups[0].comps)}<span class="cat-sub">${esc(g.groups[0].comps.map(compText).join(' · '))}</span></div>` : ''; };

function gradingHTML(course) {
  const g = courseGrading(course.code);
  if (!g) return '';
  const att = attendanceText(g);
  return `<div class="grading">
    <h3>Grading</h3>
    ${g.groups.map((x) => `${g.groups.length > 1 ? `<p class="gb-sec">Section${x.names.length > 1 ? 's' : ''} ${esc(x.names.join(', '))}</p>` : ''}${gradeBar(x.comps)}${gradeLegend(x.comps)}
      <p class="cat-sub">${esc(x.comps.map(compText).join(' · '))}</p>`).join('')}
    ${att ? `<p class="detail-extra"><b>Attendance</b> ${esc(att)}</p>` : ''}
    <p class="cat-sub">${g.term === store.term ? 'From the course\'s syllabus.' : `From the ${esc(termLabel(g.term))} syllabus; it may change.`}
      <button type="button" class="link-btn" data-cmp-open="${esc(course.code)}">Compare with another course</button></p>
  </div>`;
}

/* The course list's Settings: what each row shows is kept (store.prefs.catShow), filters last for the visit. */
const CAT_SHOW = [
  ['credits', 'Credits', true], ['parts', 'Lectures, labs and recitations', true], ['people', 'Instructors', true],
  ['grading', 'Grading', false], ['compare', 'Compare button', false],
];
const catShows = (key) => (store.prefs.catShow || {})[key] ?? CAT_SHOW.find(([k]) => k === key)[2];
const CAT_LEVELS = { ug: 'Undergrad', gr: 'Graduate', prep: 'Prep' };

function setCatSettings(open) {
  $('#cat-settings').hidden = !open;
  $('#cat-set-btn').setAttribute('aria-expanded', String(open));
  if (!open) return;
  loadExtras();
  $('#cat-show').innerHTML = CAT_SHOW.map(([k, l]) => `<label class="cat-check"><input type="checkbox" data-cat-show="${k}"${catShows(k) ? ' checked' : ''}> ${esc(l)}</label>`).join('');
  $('#cat-grade-list').innerHTML = GRADE_FILTERS.map(([k, l]) => `<label class="cat-check"><input type="checkbox" data-grade-f="${k}"${App.catGrade.has(k) ? ' checked' : ''}> ${esc(l)}</label>`).join('');
}

/** What is switched on, under the search box: each filter with its own ✕, and the colours' meaning while grading shows. */
function renderCatActive() {
  const on = [...(CAT_LEVELS[App.catLevel] ? [['level', CAT_LEVELS[App.catLevel]]] : []),
    ...($('#cat-nopre').checked ? [['nopre', 'No prerequisites']] : []), ...($('#cat-nottaken').checked ? [['nottaken', 'Not taken yet']] : []),
    ...GRADE_FILTERS.filter(([k]) => App.catGrade.has(k))];
  const picked = catShows('compare') ? pickedCourses() : [];
  $('#cat-set-btn').classList.toggle('on', on.length > 0);
  const known = App.idx.courses.filter((c) => courseGrading(c.code)).length;
  const older = !App.syllabi && App.extras && App.extras.old && App.extras.old[0];
  $('#cat-grade-note').textContent = known ? `Exams, projects and attendance are known for ${known} of ${App.idx.courses.length} courses, from ${older ? `the ${termLabel(older.term)} syllabi, so they may change` : 'their syllabi'}. The others are left out when you tick one.`
    : 'No syllabus has been read for this term\'s courses yet.';
  const host = $('#cat-active');
  host.hidden = !on.length && !picked.length && !catShows('grading');
  host.innerHTML = `${on.length || picked.length ? `<div class="cat-chips">${on.map(([k, l]) => `<button type="button" class="chip-btn" data-cat-off="${k}" aria-pressed="true" aria-label="Remove filter: ${esc(l)}">${esc(l)} ✕</button>`).join('')}
      ${picked.length ? `<button type="button" class="btn small" data-view="compare">${icon('scale')} Compare ${picked.length}</button>` : ''}</div>` : ''}
    ${catShows('grading') && known ? `<p class="gb-legend">${GR_KINDS.map(([k, l]) => `<span><i class="gk-${k}"></i>${l}</span>`).join('')}</p>` : ''}`;
}

function catFilterOff(key) {
  if (key === 'level') setCatLevel('all');
  else if (key === 'nopre' || key === 'nottaken') $(`#cat-${key}`).checked = false;
  else App.catGrade.delete(key);
  const box = $(`#cat-settings [data-grade-f="${key}"]`);
  if (box) box.checked = false;
  App.catalogLimit = 80;
  renderCatalog();
}

function setCatLevel(level) {
  App.catLevel = level;
  $$('#cat-level button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.level === level)));
}
const gradePasses = (code, wanted) => { const f = gradingFacts(code); return !!f && [...wanted].every((k) => f[k]); };

/* Compare courses: up to three, kept in store.prefs.compareCourses. */
const COMPARE_MAX = 3;
const pickedCourses = () => (store.prefs.compareCourses || []).slice(0, COMPARE_MAX);
function setPicked(codes) { store.prefs.compareCourses = [...new Set(codes)].slice(-COMPARE_MAX); save(); }

function renderCompare() {
  loadExtras();
  const host = $('#compare-body');
  const codes = pickedCourses();
  const cols = codes.map((code) => ({ code, c: App.idx.byCode.get(code) || (App.union && App.union.has(code) ? catalogCourse(code) : null), g: courseGrading(code) }));
  if (cols.some((x) => !x.c) && !App.union) ensureUnion().then(() => { if (store.view === 'compare') renderCompare(); });
  const ideas = [...new Set([...tt().order, ...(store.favs || [])])].filter((c) => !codes.includes(c) && App.idx.byCode.has(c)).slice(0, 14);
  const row = (title, cell) => `<tr><th scope="row">${esc(title)}</th>${cols.map((x) => `<td>${(x.c && cell(x)) || '<span class="gr-muted">–</span>'}</td>`).join('')}</tr>`;
  const kinds = GR_KINDS.filter(([k]) => cols.some((x) => x.g && x.g.groups.some((g) => gradeShares(g.comps)[k])));
  const each = (g, fn) => g.groups.map((x) => `${g.groups.length > 1 ? `<small class="gb-sec">Section${x.names.length > 1 ? 's' : ''} ${esc(x.names.join(', '))}</small>` : ''}${fn(x)}`).join('');
  const table = !cols.length ? '' : `<div class="pr-scroll"><table class="pr-table cmp-table" style="--cols:${cols.length}">
    <thead><tr><td></td>${cols.map((x) => `<th scope="col"><div class="cmp-head"><span><button type="button" class="cmp-code" data-open-course="${esc(x.code)}">${esc(x.code)}</button><small>${esc(x.c ? x.c.title : '')}</small></span>
      <button type="button" class="sem-x" data-cmp-drop="${esc(x.code)}" aria-label="Remove ${esc(x.code)}">✕</button></div></th>`).join('')}</tr></thead>
    <tbody>
      ${row('Grading', (x) => (x.g ? each(x.g, (g) => gradeBar(g.comps)) + (x.g.term === store.term ? '' : `<small class="gr-muted">${esc(termLabel(x.g.term))} syllabus</small>`) : '<span class="gr-muted">No syllabus read yet</span>'))}
      ${kinds.map(([k, label]) => `<tr><th scope="row"><i class="gk gk-${k}"></i>${esc(label)}</th>${cols.map((x) => `<td>${x.g ? each(x.g, (g) => {
        const list = g.comps.filter((c) => gradeKind(c.name) === k);
        const what = list.length > 1 ? list.map(compText).join(', ') : list.map((c) => (c.count > 1 ? `${c.name} (${c.count})` : /^(final|midterm)$/i.test(c.name) ? '' : c.name)).join('');
        return list.length ? `<b class="cmp-n">${pct(gradeShares(g.comps)[k])}</b><small>${esc(what)}</small>` : '<span class="gr-muted">none</span>';
      }) : '<span class="gr-muted">–</span>'}</td>`).join('')}</tr>`).join('')}
      ${row('Attendance', (x) => (x.g ? esc(attendanceText(x.g)) || '<span class="gr-muted">Nothing in the syllabus</span>' : ''))}
      ${row('Final exam', (x) => [...new Set(((App.exams && App.exams.byCode.get(x.code)) || []).map((e) => `${fmtDate(e.date)}${e.start !== null && e.start !== undefined ? ` ${clock(e.start)}` : ''}`))].map(esc).join('<br>'))}
      ${row('Credits', (x) => esc(creditText(x.c.credits, ectsOf(x.code))))}
      ${row('Class hours', (x) => { const w = x.c.components.length ? workloadOf(x.c) : null; return w && w.parts.length ? `${esc(w.contact)} a week<small>${esc(w.parts.map((p) => `${p.label} ${p.hours}`).join(', '))}</small>` : ''; })}
      ${row('Instructors', (x) => esc((x.c.instructors || []).slice(0, 4).join(', ')))}
      ${!codes.some(lastFill) ? '' : row('Seats last time', (x) => { const h = lastFill(x.code); return h ? `${esc(h.text)}<small>${esc(termLabel(h.term))}</small>` : ''; })}
    </tbody></table></div>`;
  host.innerHTML = `${pageHead('Compare courses', 'How each course is graded, side by side, with its attendance rule, final and credits.')}
    ${cols.length < COMPARE_MAX ? `<form class="cmp-add" id="cmp-form"><input class="fd-input" id="cmp-q" list="cmp-list" autocomplete="off" placeholder="Course code, e.g. CS 412" aria-label="Course to compare">
      <button type="submit" class="btn">Add</button></form><datalist id="cmp-list">${App.idx.courses.map((c) => `<option value="${esc(c.code)}">${esc(c.title)}</option>`).join('')}</datalist>
      ${ideas.length ? `<p class="cat-sub">From your timetable and favourites:</p><div class="cat-chips">${ideas.map((c) => `<button type="button" class="chip-btn" data-cmp-add="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}` : ''}
    ${table}`;
}

/* ------------------------------------------- how fast sections filled before */

/* data/seat-history.json, written by scraper/seat_history.py. Times there are UTC to the minute; Istanbul is +3. */
function fillWhen(stamp, rec) {
  const local = new Date(Date.parse(stamp) + 3 * 3600e3).toISOString();
  const date = local.slice(0, 10), time = clock(Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16)));
  const day = (rec.days || []).indexOf(date);
  const short = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (day >= 0) return `day ${day + 1}, ${time}`;
  if (rec.addDrop && date >= rec.addDrop[0] && date <= rec.addDrop[1]) return `add/drop, ${short} ${time}`;
  return short;
}
const fillText = (s, rec) => (s.f ? `Full by ${fillWhen(s.f, rec)}${s.o ? `; seats again by ${fillWhen(s.o, rec)}` : ''}` : 'Didn\'t fill');

function historyTerms(code) {
  const terms = (App.seatHistory && App.seatHistory.terms) || {};
  return Object.keys(terms).filter((t) => terms[t].courses[code]).sort().reverse().map((t) => ({ term: t, rec: terms[t], comps: terms[t].courses[code] }));
}

/** One line on how the lecture sections went in the last term before this one. */
function lastFill(code) {
  const h = historyTerms(code).find((x) => x.term < store.term);
  if (!h) return null;
  const secs = Object.values(h.comps[''] || Object.values(h.comps)[0]);
  const full = secs.filter((s) => s.f).sort((a, b) => a.f.localeCompare(b.f));
  const lastDay = (h.rec.days || []).slice(-1)[0] || '';
  const all = full.length === secs.length;
  const early = all && full.length > 0 && new Date(Date.parse(full[full.length - 1].f) + 3 * 3600e3).toISOString().slice(0, 10) <= lastDay;
  const text = !full.length ? 'Didn\'t fill' : all ? `Full by ${fillWhen(full[full.length - 1].f, h.rec)}` : `${full.length} of ${secs.length} sections filled`;
  return { term: h.term, text, early };
}

function seatHistoryHTML(course) {
  const list = historyTerms(course.code);
  if (!list.length) return '';
  const label = (type) => (course.components.find((c) => (c.type || '') === type) || {}).label || ({ '': 'Lecture', R: 'Recitation', L: 'Lab', D: 'Discussion' })[type] || type;
  const table = (secs, rec) => `<table class="sec-table hist"><tr><th>Section</th><th>During registration</th><th>Taken after add/drop</th></tr>
    ${Object.entries(secs).sort((a, b) => naturalKey(a[0]).localeCompare(naturalKey(b[0]))).map(([g, s]) => `<tr><td>${esc(g)}</td>
      <td${s.f ? ` title="${esc(s.p ? `Still had seats at ${fillWhen(s.p, rec)}` : 'Already full the first time we looked')}"` : ' class="muted"'}>${esc(fillText(s, rec))}</td><td class="muted">${s.t} of ${s.c}</td></tr>`).join('')}</table>`;
  return `<div class="seat-hist"><h3>How fast it filled</h3>${list.map(({ term, rec, comps }, i) => {
    const day = (stamp) => new Date(Date.parse(stamp) + 3 * 3600e3).toISOString().slice(0, 10);
    const late = rec.days && rec.days.length && day(rec.first) > rec.days[0];
    return `<details${i === 0 ? ' open' : ''}><summary>${esc(termLabel(term))}</summary>
      ${Object.keys(comps).sort().map((type) => { const n = Object.keys(comps[type]).length, full = Object.values(comps[type]).filter((s) => s.f).length;
        return n > 6 || type ? `<details class="hist-more"><summary>${esc(label(type))}: ${full} of ${n} section${n === 1 ? '' : 's'} filled</summary>${table(comps[type], rec)}</details>` : table(comps[type], rec); }).join('')}
      <p class="cat-sub">Seats were read ${rec.checks} times from ${esc(fmtDate(day(rec.first)))} to ${esc(fmtDate(day(rec.last)))}, so each time is when we saw it full, not the minute it happened.${late
        ? ` The first registration day wasn't recorded: "full by ${esc(fillWhen(rec.first, rec))}" can mean day 1.` : ''}</p></details>`;
  }).join('')}</div>`;
}

/* --------------------------------------------------------------- friends */

/* Friends' timetables from their share links, kept in this browser only (store.friends):
   [{ id, name, color, off, terms: { '202601': { crns, events } } }]. */
const friendList = () => (Array.isArray(store.friends) ? store.friends : (store.friends = []));
const FREE_FROM = 8 * 60 + 40, FREE_TO = 18 * 60 + 30, FREE_MIN = 50;

function addFriend(text, name) {
  const link = parseShare(text);
  if (!link || (!link.crns.length && !link.events.length)) { toast('That isn\'t a SUMods share link'); return false; }
  const list = friendList();
  const label = (name || '').trim().slice(0, 24) || `Friend ${list.length + 1}`;
  let f = list.find((x) => fold(x.name) === fold(label));
  const known = !!f;
  if (!f) {
    const used = list.map((x) => x.color);
    f = { id: `f${Date.now().toString(36)}`, name: label, color: [1, 2, 4, 3, 5, 6, 7].find((c) => !used.includes(c)) ?? list.length % COLORS, off: false, terms: {} };
    list.push(f);
  }
  f.terms[link.term] = { crns: link.crns, events: link.events };
  f.off = false;
  save();
  toast(link.term === store.term ? `${label}'s timetable ${known ? 'updated' : 'added'}`
    : `${label}'s link is for ${termLabel(link.term)}: switch to that term to see it`);
  return true;
}

/** Everyone to compare this term, you first: { id, name, color, blocks, courses: Map(code -> [section]), gone }. */
function friendPeople() {
  const held = App.preview;
  App.preview = null;                                   // "You" is your own timetable, also while looking at a shared one
  let mine;
  try { mine = planBlocks(); } finally { App.preview = held; }
  const courses = (secs) => secs.reduce((m, s) => m.set(s.course.code, [...(m.get(s.course.code) || []), s]), new Map());
  const me = { id: 'me', name: 'You', color: 0, gone: 0, blocks: mine.map((b) => ({ day: b.day, start: b.start, end: b.end, code: b.code, group: b.group, where: b.where, course: b.courseCode })),
    courses: courses([...new Set(mine.map((b) => b.sec).filter(Boolean))]) };
  const others = friendList().filter((f) => f.terms[store.term]).map((f) => {
    const { crns, events } = f.terms[store.term];
    const secs = crns.map((crn) => App.idx.byCrn.get(crn)).filter(Boolean);
    return { id: f.id, name: f.name, color: f.color, off: f.off, gone: crns.length - secs.length, courses: courses(secs),
      blocks: secs.flatMap((s) => s.meetings.map((m) => ({ day: m.day, start: m.start, end: m.end, code: s.component.code, group: s.group, where: m.place, course: s.course.code })))
        .concat((events || []).map((ev) => ({ day: ev.day, start: ev.start, end: ev.end, code: ev.title, group: '', where: ev.place }))) };
  });
  return [me, ...others];
}

/** Stretches of a day, 50 minutes or more, when nobody has anything. here: everyone is on campus around it. */
function commonFree(people, day) {
  const busy = people.flatMap((p) => p.blocks.filter((b) => b.day === day)).sort((a, b) => a.start - b.start);
  const out = [];
  let at = FREE_FROM;
  for (const b of [...busy, { start: FREE_TO, end: FREE_TO }]) {
    const to = Math.min(b.start, FREE_TO);
    if (to - at >= FREE_MIN) out.push({ start: at, end: to });
    at = Math.max(at, b.end + 10);                      // classes start 10 minutes after the last one ends
  }
  const around = (p, f) => { const d = p.blocks.filter((b) => b.day === day); return d.some((b) => b.end <= f.start) && d.some((b) => b.start >= f.end); };
  return out.map((f) => ({ ...f, here: people.every((p) => around(p, f)) }));
}

function renderFriends() {
  const host = $('#friends-body');
  const typed = [$('#fr-link'), $('#fr-name')].map((el) => (el ? el.value : ''));
  if (App.friendDraft) { typed[0] = App.friendDraft; App.friendDraft = null; App.frAdding = true; }
  const all = friendPeople(), friends = all.slice(1), people = all.filter((p) => !p.off);
  const elsewhere = friendList().filter((f) => !f.terms[store.term]);
  const adding = App.frAdding || !friends.length;
  const chips = `<div class="fr-chips"><span class="fr-chip you"><i class="c0"></i>You</span>${friends.map((p) => `<span class="fr-chip${p.off ? ' off' : ''}"><button type="button" data-fr-toggle="${esc(p.id)}" aria-pressed="${!p.off}" title="${p.off ? 'Show' : 'Leave out'}"><i class="c${p.color}"></i>${esc(p.name)}</button>
    <button type="button" class="sem-x" data-fr-drop="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button></span>`).join('')}
    <button type="button" class="btn small" id="fr-add" aria-expanded="${adding}">${icon('plus')} Add a friend</button></div>`;
  const form = `<section class="card tool-card fr-add"><form id="fr-form"><input class="fd-input" id="fr-link" autocomplete="off" placeholder="Paste their share link" aria-label="Their share link">
      <input class="fd-input" id="fr-name" autocomplete="off" maxlength="24" placeholder="Name" aria-label="Their name"><button type="submit" class="btn primary">Add</button></form>
    <p class="cat-sub">They get the link from the share button on their Timetable. It is a copy, kept in this browser: when their week changes, add the new link under the same name. <button type="button" class="link-btn" id="fr-mine">Copy my own link</button></p></section>`;
  const notes = [
    elsewhere.length ? `${esc(elsewhere.map((f) => f.name).join(', '))}: no link for ${esc(App.idx.name)} yet. ${elsewhere.map((f) => `<button type="button" class="link-btn" data-fr-drop="${esc(f.id)}">Remove ${esc(f.name)}</button>`).join(' ')}` : '',
    ...friends.filter((p) => p.gone).map((p) => `${esc(p.name)}: ${p.gone} section${p.gone === 1 ? '' : 's'} no longer in the schedule.`),
    people.length > 1 && !people[0].blocks.length ? 'Your own timetable is empty this term, so you count as free all week.' : '',
  ].filter(Boolean).map((t) => `<p class="cat-sub">${t}</p>`).join('');
  host.innerHTML = `<div class="page-head"><h2>Friends</h2></div>${friends.length ? chips : '<p class="cat-sub page-note">Add a friend\'s share link to see when you are both free and which classes you share.</p>'}
    ${adding ? form : ''}${notes}${people.length > 1 ? friendWeek(people, host.clientWidth || 360) : ''}`;
  if (adding) [$('#fr-link').value, $('#fr-name').value] = typed;
}

/** One week for everybody: a row per day, a strip per person, and the hours all of them are free written across. */
function friendWeek(people, width) {
  const everything = people.flatMap((p) => p.blocks);
  const days = [0, 1, 2, 3, 4, ...[5, 6].filter((d) => everything.some((b) => b.day === d))];
  const from = Math.min(FREE_FROM, ...everything.map((b) => b.start)), to = 40 + 60 * Math.ceil((Math.max(FREE_TO, ...everything.map((b) => b.end)) - 40) / 60);
  const at = (m) => `${((m - from) / (to - from) * 100).toFixed(2)}%`;
  const box = (b) => `left:${at(b.start)};width:calc(${at(b.end)} - ${at(b.start)})`;
  const hourPx = (width - 90) / ((to - from) / 60);
  const narrow = hourPx < 72;                                       // no room for the times inside the bands: a line above each day
  const px = (b) => (b.end - b.start) / 60 * (narrow ? (width - 34) / ((to - from) / 60) : hourPx);
  const ticks = [];
  for (let t = 40 + 60 * Math.ceil((from - 40) / 60); t < to; t += 60) ticks.push(t);
  const span = (f) => `${clock(f.start)}–${clock(f.end)}`;
  const lane = 26;
  const rows = days.map((d) => {
    const free = commonFree(people, d);
    return `<div class="fr-day" data-day="${d}"><div class="fr-label"><b>${DAYS[d]}</b>${narrow ? `<span class="fr-times">${free.length ? free.map((f) => `<span class="fr-gap${f.here ? ' here' : ''}">${span(f)}</span>`).join(' ') : 'no hour in common'}</span>` : ''}</div>
      <div class="fr-track" style="height:${people.length * lane}px">
        ${free.map((f) => `<span class="fr-free${f.here ? ' here' : ''}" style="${box(f)}" title="Everyone is free ${span(f)}">${narrow ? '' : `<span class="fr-gap${f.here ? ' here' : ''}">${span(f)}</span>`}</span>`).join('')}
        ${people.map((p, i) => p.blocks.filter((b) => b.day === d).map((b) => {
          const title = `${p.name}: ${`${b.code} ${b.group}`.trim()}, ${span(b)}${b.where ? `, ${b.where}` : ''}`;
          const attrs = `class="fr-blk c${p.color}" style="${box(b)};top:${i * lane + 2}px" title="${esc(title)}"`;
          const label = px(b) >= 46 ? esc(b.code) : '';
          return b.course ? `<button type="button" data-open-course="${esc(b.course)}" aria-label="${esc(title)}" ${attrs}>${label}</button>` : `<span ${attrs}>${label}</span>`;
        }).join('')).join('')}
      </div></div>`;
  }).join('');
  const every = narrow ? 2 : 1;
  return `<section class="card fr-week${narrow ? ' narrow' : ''}">
    <div class="fr-day fr-axis" aria-hidden="true"><div class="fr-label"></div><div class="fr-track">${ticks.map((t, k) => (k % every ? '' : `<span style="left:${at(t)}">${clock(t)}</span>`)).join('')}</div></div>
    ${rows}
    <p class="fr-key">Green: everyone is free, 50 minutes or more until ${clock(FREE_TO)}. Solid times fall between classes for all of you.</p>
    ${sharedCourses(people)}</section>`;
}

function sharedCourses(people) {
  const by = new Map();
  people.forEach((p) => p.courses.forEach((secs, code) => by.set(code, [...(by.get(code) || []), { p, secs }])));
  const list = [...by].filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || naturalKey(a[0]).localeCompare(naturalKey(b[0])));
  const how = (l) => {
    const sets = l.map((x) => new Set(x.secs.map((s) => s.crn)));
    const n = [...sets[0]].filter((crn) => sets.every((s) => s.has(crn))).length;
    return n && sets.every((s) => s.size === n) ? 'same sections' : n ? 'some sections together' : 'different sections';
  };
  const who = (l) => l.map(({ p, secs }) => `${p.name} ${secs.map((s) => s.group).join(', ')}`).join('; ');
  return `<div class="fr-shared"><b>Shared courses</b> ${list.length ? list.map(([code, l]) => `<button type="button" class="chip-btn" data-open-course="${esc(code)}" title="${esc(who(l))}">${esc(code)} <small>${how(l)}${people.length > 2 ? ` · ${esc(l.map(({ p }) => p.name).join(', '))}` : ''}</small></button>`).join('') : '<span class="gr-muted">none this term</span>'}</div>`;
}

function bindCompareAndFriends() {
  // the course list's Settings
  $('#cat-set-btn').addEventListener('click', () => setCatSettings($('#cat-settings').hidden));
  $('#cat-set-done').addEventListener('click', () => { setCatSettings(false); $('#cat-set-btn').focus(); });
  $('#cat-settings').addEventListener('change', (e) => {
    const { catShow, gradeF } = e.target.dataset;
    if (catShow) { store.prefs.catShow = { ...(store.prefs.catShow || {}), [catShow]: e.target.checked }; save(); }
    if (gradeF) { if (e.target.checked) App.catGrade.add(gradeF); else App.catGrade.delete(gradeF); }
    App.catalogLimit = 80;
    renderCatalog();
  });
  $('#cat-active').addEventListener('click', (e) => { const f = e.target.closest('[data-cat-off]'); if (f) { catFilterOff(f.dataset.catOff); $('#cat-set-btn').focus({ preventScroll: true }); } });
  document.addEventListener('click', (e) => { if (!$('#cat-settings').hidden && e.target.isConnected && !e.target.closest('#cat-settings, #cat-set-btn')) setCatSettings(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#cat-settings').hidden) { setCatSettings(false); $('#cat-set-btn').focus(); } });
  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-cmp-open]'), pick = e.target.closest('[data-cmp-pick]');
    if (open) {
      const code = open.dataset.cmpOpen;
      if (!pickedCourses().includes(code)) setPicked([...pickedCourses(), code]);
      if (open.closest('dialog')) open.closest('dialog').close();
      setView('compare');
      window.scrollTo(0, 0);
    }
    if (pick) {
      const code = pick.dataset.cmpPick, had = pickedCourses();
      setPicked(had.includes(code) ? had.filter((c) => c !== code) : [...had, code]);
      renderCatalog();
      const again = $(`[data-cmp-pick="${code}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  });
  $('#compare-body').addEventListener('click', (e) => {
    const add = e.target.closest('[data-cmp-add]'), drop = e.target.closest('[data-cmp-drop]');
    if (add) setPicked([...pickedCourses(), add.dataset.cmpAdd]);
    if (drop) setPicked(pickedCourses().filter((c) => c !== drop.dataset.cmpDrop));
    if (add || drop) renderCompare();
  });
  $('#compare-body').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#cmp-q').value.trim();
    if (!q) return;
    const want = fold(q.replace(/\s+/g, ''));
    const hit = App.idx.courses.find((c) => fold(c.code.replace(/\s+/g, '')) === want) || searchCourses(q, 1)[0];
    if (!hit) { toast(`No course matches "${q}" this term`); return; }
    setPicked([...pickedCourses(), hit.code]);
    renderCompare();
    if ($('#cmp-q')) $('#cmp-q').focus({ preventScroll: true });
  });
  // friends
  $('#friends-body').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!addFriend($('#fr-link').value, $('#fr-name').value)) return;
    $('#fr-link').value = ''; $('#fr-name').value = '';
    App.frAdding = false;
    renderFriends();
  });
  $('#friends-body').addEventListener('click', async (e) => {
    if (e.target.closest('#fr-add')) { App.frAdding = !App.frAdding; renderFriends(); $(App.frAdding ? '#fr-link' : '#fr-add').focus(); return; }
    const toggle = e.target.closest('[data-fr-toggle]'), drop = e.target.closest('[data-fr-drop]');
    if (toggle) {
      const f = friendList().find((x) => x.id === toggle.dataset.frToggle);
      f.off = !f.off; save(); renderFriends();
      $(`[data-fr-toggle="${f.id}"]`).focus({ preventScroll: true });
    }
    if (drop) {
      const i = friendList().findIndex((x) => x.id === drop.dataset.frDrop), [f] = friendList().splice(i, 1);
      save(); renderFriends();
      toast(`${f.name} removed`, { action: 'Undo', onAction: () => { friendList().splice(i, 0, f); save(); renderFriends(); } });
    }
    if (e.target.closest('#fr-mine')) {
      const link = App.preview ? '' : shareLink();
      toast(!link ? 'Your timetable is empty: add courses first' : await copyText(link) ? 'Your link is copied' : 'Could not copy: use Share on the Timetable page');
    }
  });
}

/* The Tools page: the main tools as cards with a small drawing of what each does.
   Card: [drawing, icon, name, line, view or !dialog, guide]. The drawings are samples, except the two weeks. */
const TOOL_CARDS = [
  ['Grades and degree', 'Where you stand, what is left and what it takes.', [
    ['gpa', 'target', 'CGPA planner', 'Try grades and repeats, and see the average a target needs.', 'gpa', 'grades-and-attendance'],
    ['audit', 'book', 'Degree plan', 'Import your transcript and see which requirements are done and which are left.', 'plan', 'degree-plan'],
    ['programmes', 'scale', 'Compare programmes', 'Up to three majors or minors side by side, with the courses they share.', 'programmes', 'degree-plan'],
  ]],
  ['Choosing', 'What a course asks of you, and who you\'ll be with.', [
    ['courses', 'list', 'Compare courses', 'Exams, projects, homework and attendance of up to three courses, side by side.', 'compare', 'timetable-in-five-minutes'],
    ['friends', 'people', 'Friends', 'The hours you are all free and the classes you share, from their share links.', 'friends', 'timetable-in-five-minutes'],
  ]],
  ['Timetable', 'Shape the week, then take it with you.', [
    ['optimise', 'wand', 'Optimiser', 'The best section mix for the week you want.', '!arrange', 'timetable-in-five-minutes'],
    ['finder', 'search', 'Course finder', 'Which courses still fit around your classes.', '!finder', 'timetable-in-five-minutes'],
    ['wallpaper', 'phone', 'Wallpaper', 'Your week as a phone, tablet or desktop background.', 'wallpaper'],
    ['ask', 'chat', 'Ask an AI', 'Connect Claude or ChatGPT to SUMods and ask about courses, seats and finals.', 'ask'],
  ]],
];
const toolGo = (to) => (to[0] === '!' ? `data-tool-open="${to.slice(1)}"` : `data-view="${to}"${to === 'courses' ? ' data-cat-group="programme"' : ''}`);

function toolDrawing(kind) {
  const bar = (label, note, pct, c) => `<div class="td-bar"><span><b>${label}</b><i>${note}</i></span><em><u class="c${c}" style="width:${pct}%"></u></em></div>`;
  const week = (list) => `<div class="td-week">${[0, 1, 2, 3, 4].map((d) => `<div>${list.filter((b) => b[0] === d).map(([, top, h, c]) => `<u class="c${c}" style="top:${top}%;height:${h}%"></u>`).join('')}</div>`).join('')}</div>`;
  if (kind === 'gpa') return bar('3.00', 'on track', 88, 1) + bar('3.30', 'needs a B+ average', 62, 0) + bar('3.70', 'needs straight A\'s', 24, 2);
  if (kind === 'audit') return bar('Required', '26 / 40 SU', 65, 0) + bar('Core electives', '18 / 27 SU', 67, 1) + bar('Area electives', '9 / 9 SU', 100, 3);
  if (kind === 'friends') return `<div class="td-weeks">${[[0, [[0, 22], [46, 14], [78, 16]]], [1, [[8, 14], [46, 14]]], [2, [[0, 14], [54, 12], [78, 10]]]].map(([c, l]) => `<div><em></em>${l.map(([x, w]) => `<u class="c${c}" style="left:${x}%;width:${w}%"></u>`).join('')}</div>`).join('')}</div>`;
  if (kind === 'courses') return [[30, 25, 20, 15, 10], [0, 20, 15, 65, 0]].map((w, i) => `<div class="td-bar"><span><b>Course ${'AB'[i]}</b><i>${i ? 'no final, mostly projects' : 'final 30%, midterm 25%'}</i></span><div class="gb">${['final', 'mid', 'work', 'proj', 'pres'].map((k, n) => (w[n] ? `<span class="gk-${k}" style="flex:${w[n]}"></span>` : '')).join('')}</div></div>`).join('');
  if (kind === 'programmes') return `<table class="td-table"><tr><th></th><th>CS</th><th>EE</th><th>IE</th></tr>${['Required', 'Core', 'Area'].map((n, r) => `<tr><td>${n}</td>${[0, 1, 3].map((c, k) => `<td><u class="c${c}" style="width:${[[92, 78, 70], [58, 66, 48], [30, 36, 44]][r][k]}%"></u></td>`).join('')}</tr>`).join('')}</table>`;
  if (kind === 'optimise') return `<div class="td-pair">${week([[0, 4, 18, 0], [1, 40, 26, 1], [2, 74, 20, 3], [3, 8, 22, 4], [4, 60, 18, 0]])}<span class="td-to">${icon('chevron')}</span>${week([[0, 22, 26, 1], [0, 52, 18, 0], [1, 22, 22, 4], [2, 30, 18, 0], [2, 52, 20, 3]])}</div>`;
  if (kind === 'finder') return `<div class="td-find"><span>${icon('search')} Fits Tue and Thu, no prerequisites</span>${[['A course that fits', 3], ['Another one', 4]].map(([t, c]) => `<div><u class="c${c}"></u>${t}<i>fits</i></div>`).join('')}</div>`;
  if (kind === 'ask') return `<div class="td-chat"><p class="me">Is a room free in FASS at 13:00?</p><p>Yes. These stay free until the end of the day…</p></div>`;
  // the wallpaper shows the week you have (or the home page's sample)
  const { blocks } = homeBlocks();
  const seen = blocks.filter((b) => b.day < 5), from = Math.min(...seen.map((b) => b.start)), span = Math.max(...seen.map((b) => b.end)) - from;
  return `<div class="td-phone">${seen.length ? week(seen.map((b) => [b.day, (b.start - from) / span * 100, (b.end - b.start) / span * 100, b.color ?? 0])) : ''}</div>`;
}

function renderTools() {
  $('#tools-body').innerHTML = pageHead('Tools', 'For your grades, your degree and your week. Everything runs in your browser: no login, and nothing you enter is uploaded.')
    + TOOL_CARDS.map(([title, line, cards]) => `<h3 class="tool-h">${esc(title)}</h3><p class="cat-sub tool-line">${esc(line)}</p>
    <div class="tcards n${cards.length}">${cards.map(([kind, ic, name, text, to, guide]) => `<article class="tcard">
      <div class="td td-${kind}" aria-hidden="true">${toolDrawing(kind)}</div>
      <h4>${icon(ic)}<button type="button" ${toolGo(to)}>${esc(name)}</button></h4><p>${esc(text)}</p>
      <footer><span class="tcard-open" aria-hidden="true">Open</span>${guide ? `<a class="tcard-guide" href="#guide/${guide}" aria-label="Guide for ${esc(name)}">${icon('info')} Guide</a>` : ''}</footer></article>`).join('')}</div>`).join('');
}

/* Student links: the university's own sites. [icon, name, line, address] */
const STUDENT_LINKS = [
  ['Every day', [
    ['grid', 'MySU', 'The student portal: announcements, services and forms.', 'https://mysu.sabanciuniv.edu/'],
    ['mail', 'Student e-mail', 'Your Sabancı mailbox, on Gmail.', 'https://mail.google.com/'],
    ['book', 'SUCourse', 'Course pages: materials, assignments and announcements.', 'https://sucourse.sabanciuniv.edu/'],
  ]],
  ['Registration and records', [
    ['calendar', 'BannerWeb', 'Course registration, schedule and grades.', 'https://bannerweb.sabanciuniv.edu/'],
    ['list', 'Transcript', 'Request your official transcript.', 'https://suis.sabanciuniv.edu/prod/sabanci_transcript.p_tr_request_form_w4f'],
    ['check', 'Degree audit', 'What the university counts toward your graduation.', 'https://suis.sabanciuniv.edu/prod/twbkwbis.P_GenMenu?name=sabanci_degree_audit_graduation.mnu'],
  ]],
  ['Library', [
    ['door', 'Library rooms', 'Book a study room in the Information Center.', 'https://sabanciuniv.libcal.com/'],
    ['search', 'Library search', 'Find books, articles and databases.', 'https://icsearch.sabanciuniv.edu/'],
  ]],
  ['Campus', [
    ['bus', 'Shuttle hours', 'Routes and departure times.', 'https://www.sabanciuniv.edu/en/shuttle-hours'],
    ['ball', 'Sports centre', 'Reserve courts and sessions.', 'https://sport.sabanciuniv.edu/'],
  ]],
];
const linkHost = (url) => new URL(url).hostname.replace(/^www\./, '');

function renderLinks() {
  $('#links-body').innerHTML = pageHead('Student links', 'The university sites you open most. They open in a new tab; most ask for your SU login.')
    + STUDENT_LINKS.map(([title, items]) => `<h3 class="tool-h">${esc(title)}</h3><div class="tool-grid">${items.map(([ic, name, line, url]) => `<a class="tool-tile" href="${esc(url)}" target="_blank" rel="noopener">
      <span class="home-ic">${icon(ic)}</span><span><b>${esc(name)}</b><small>${esc(line)}</small><small class="link-host">${esc(linkHost(url))}</small></span>${icon('out')}</a>`).join('')}</div>`).join('')
    + '<p class="gr-muted small-note">SUMods isn\'t affiliated with the university and never sees your login.</p>';
}

function bindTools() {
  bindCompareAndFriends();
  $('#tools-body').addEventListener('click', (e) => {
    const open = e.target.closest('[data-tool-open]');
    if (!open) return;
    const what = open.dataset.toolOpen;
    if (what !== 'finder' && !planBlocks().length) { toast('Add courses to your timetable first'); return; }
    if (what === 'arrange') openOptimiser();
    if (what === 'finder') openFinder();
    if (what === 'export') openExportDialog();
  });
  // CGPA planner
  $('#gpa-body').addEventListener('input', (e) => {
    if (!e.target.dataset.gpa) return;
    const g = gpaState();
    if (e.target.value === '') delete g[e.target.dataset.gpa]; else g[e.target.dataset.gpa] = e.target.value;
    save();
    $('#gpa-out').innerHTML = gpaOutHTML();
  });
  $('#gpa-body').addEventListener('change', (e) => {
    const { gpaTerm, gpaRepeat } = e.target.dataset;
    const key = gpaTerm || gpaRepeat;
    if (!key) return;
    const map = gpaState()[gpaTerm ? 'term' : 'repeat'];
    if (e.target.value) map[key] = e.target.value; else delete map[key];
    save();
    const left = $('#gpa-body [data-gpa="left"]');
    if (gpaNumbers().need) left.placeholder = gpaNumbers().left;
    $('#gpa-out').innerHTML = gpaOutHTML();
  });
  // programmes
  const setCompare = (codes) => { store.prefs.compare = codes; App.prOpen = null; save(); renderProgrammes(); };
  $('#programmes-body').addEventListener('change', (e) => {
    if (e.target.dataset.prPick === undefined) return;
    const codes = compareCodes();
    codes[Number(e.target.dataset.prPick)] = e.target.value;
    setCompare(codes);
  });
  $('#programmes-body').addEventListener('click', (e) => {
    const drop = e.target.closest('[data-pr-drop]'), all = e.target.closest('[data-pr-courses]');
    if (drop) setCompare(compareCodes().filter((_, i) => i !== Number(drop.dataset.prDrop)));
    if (e.target.closest('[data-pr-add]')) {
      const codes = compareCodes();
      const next = majorPrograms().concat(minorList()).find((p) => !codes.includes(p.code));
      if (next) setCompare([...codes, next.code]);
    }
    if (all) { App.catGroup = isMinor(all.dataset.prCourses) ? 'minors' : 'programme'; App.catProgram = baseCode(all.dataset.prCourses); App.catSub = ''; setView('courses'); window.scrollTo(0, 0); }
  });
  $('#programmes-body').addEventListener('toggle', (e) => {                  // remember open lists: background loads redraw the page
    if (!e.target.dataset || !e.target.dataset.pr) return;
    App.prOpen = new Set($$('#programmes-body details[open]').map((d) => d.dataset.pr));
  }, true);
  // wallpaper
  $('#wallpaper-body').addEventListener('click', (e) => {
    const o = e.target.closest('[data-wall] [data-value]');
    if (o) {
      const key = o.closest('[data-wall]').dataset.wall, { value } = o.dataset;
      store.prefs.wall = { ...(store.prefs.wall || {}), [key]: key === 'clock' ? value === 'true' : value };
      save(); renderWallpaper();
      $(`[data-wall="${key}"] [data-value="${value}"]`).focus({ preventScroll: true });
    }
    if (e.target.closest('#wall-look')) openLook('look');
    if (e.target.closest('#wall-save')) { const w = wallOptions(); savePicture(wallpaperSVG(), `sumods-${store.term}-${w.size}`, w.scale); }
  });
  // ask an AI
  $('#ask-body').addEventListener('click', async (e) => {
    onAskClick(e);
    const who = e.target.closest('[data-ai-for]'), step = e.target.closest('[data-ai-step]');
    if (who) { App.askFor = who.dataset.aiFor; App.askStep = 0; renderSteps(`[data-ai-for="${App.askFor}"]`); }
    if (step) { App.askStep = Number(step.dataset.aiStep); renderSteps(`[data-ai-step="${App.askStep}"]`); }
    if (e.target.closest('#ask-url-copy')) toast(await copyText(MCP_URL) ? 'Address copied' : 'Could not copy: select the address and copy it yourself');
  });
}

/* --------------------------------------------------------------------- guides */
/* content/guides/*.md, turned into data/guides.json by build_guides.py (and into static pages at /guides/). */

async function loadGuides() {
  if (App.guides !== undefined) return App.guides;
  if (window.SUMODS_DATA) return (App.guides = (window.SUMODS_DATA.guides || {}).guides || []);
  try { App.guides = (await fetchJSON('data/guides.json')).guides || []; } catch { App.guides = []; }
  return App.guides;
}

const guideCard = (g) => `<a class="guide-card" href="#guide/${esc(g.slug)}" data-guide="${esc(g.slug)}">
  <span class="guide-tag">${esc(g.tag || 'Guide')}</span><b>${esc(g.title)}</b><span>${esc(g.description)}</span>
  <small>${g.minutes} min read</small></a>`;

function renderGuides() {
  const host = $('#guides-body');
  if (!host) return;
  if (App.guides === undefined) { loadGuides().then(() => { if (store.view === 'guides') renderGuides(); }); host.innerHTML = '<p class="cat-sub">Loading…</p>'; return; }
  const g = App.guide && App.guides.find((x) => x.slug === App.guide);
  if (!g) {
    host.innerHTML = `<div class="guides-head"><h2>Guides</h2>
      <p class="cat-sub">Registration, finals, the academic calendar and getting the most out of SUMods.</p></div>
      <div class="guide-grid">${App.guides.map(guideCard).join('') || '<p class="empty-note">No guides yet.</p>'}</div>`;
    return;
  }
  const others = App.guides.filter((x) => x.slug !== g.slug).slice(0, 3);
  host.innerHTML = `<article class="guide">
    <button type="button" class="btn quiet small" data-guide-back>← All guides</button>
    <p class="guide-tag">${esc(g.tag || 'Guide')} · ${g.minutes} min read · updated ${esc(dayLabel(g.updated))}</p>
    <h1>${esc(g.title)}</h1>
    <p class="guide-lede">${esc(g.description)}</p>
    ${g.toc.length > 2 ? `<nav class="guide-toc" aria-label="Contents">${g.toc.map((t) => `<a href="#guide/${esc(g.slug)}" data-guide-jump="${esc(t.id)}">${esc(t.text)}</a>`).join('')}</nav>` : ''}
    <div class="guide-body">${g.html}</div>
    ${others.length ? `<h2 class="home-h2">More guides</h2><div class="guide-grid">${others.map(guideCard).join('')}</div>` : ''}
  </article>`;
}

function openGuide(slug) {
  App.guide = slug || null;
  const want = slug ? `#guide/${slug}` : '';
  if ((location.hash || '') !== want) history.replaceState(null, '', want || location.pathname + location.search);
  if (store.view !== 'guides') setView('guides'); else renderGuides();
  window.scrollTo(0, 0);
}

/* ----------------------------------------------------------------- exams page */

/** Every final of the term, by day: searchable, yours marked (and same-time ones of yours flagged). */
function renderExams() {
  const host = $('#exams-body');
  if (!host || !App.idx) return;
  const st = App.exPage || (App.exPage = { q: '', mine: false });
  if (!App.exams || !App.exams.list.length) {
    host.innerHTML = `<div class="ex-head"><h2>Finals · ${esc(App.idx.name)}</h2></div>
      <p class="empty-note">The final exam schedule for ${esc(App.idx.name)} isn't out yet. It shows up here as soon as the registrar publishes it.</p>`;
    return;
  }
  const minePlan = examPlan();
  const mineExams = new Set(minePlan.rows.map((r) => r.exam));      // your sections' finals, not every section of your courses
  const clashKeys = new Set(minePlan.rows.filter((r, i) => minePlan.clashes.has(i)).map((r) => `${r.exam.code}|${r.exam.date}|${r.exam.start}`));
  const q = fold(st.q.trim());
  const today = istanbulToday();
  const rows = App.exams.list.filter((e) => e.date).map((e) => {
    const course = App.idx.byCode.get(e.code);
    return { ...e, title: course ? course.title : '', mine: mineExams.has(e) };
  }).filter((e) => (!st.mine || e.mine) && (!q || fold(`${e.code} ${e.code.replace(' ', '')} ${e.title} ${e.instructor || ''} ${e.place || ''}`).includes(q)));
  // one row per course and time: sections sitting together are listed once, rooms merged; your own section keeps its own row and rooms
  const merged = new Map();
  rows.forEach((e) => {
    const k = `${e.code}|${e.date}|${e.start}|${e.end}|${e.mine}`;
    const m = merged.get(k);
    if (!m) merged.set(k, { ...e, sections: [e.section], rooms: new Set(String(e.place || '').split(/,\s*/).filter(Boolean)), people: new Set([e.instructor].filter(Boolean)) });
    else { m.sections.push(e.section); String(e.place || '').split(/,\s*/).filter(Boolean).forEach((r) => m.rooms.add(r)); if (e.instructor) m.people.add(e.instructor); }
  });
  const byDay = new Map();
  [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? 9999) - (b.start ?? 9999) || a.code.localeCompare(b.code) || b.mine - a.mine)
    .forEach((e) => { if (!byDay.has(e.date)) byDay.set(e.date, []); byDay.get(e.date).push(e); });
  const allDays = [...new Set(App.exams.list.filter((e) => e.date).map((e) => e.date))].sort();
  const mineDays = new Set([...mineExams].map((e) => e.date));
  const time = (e) => (e.start === null || e.start === undefined ? 'TBA' : `${hhmm(e.start)}${e.end ? `–${hhmm(e.end)}` : ''}`);
  const sectionText = (list) => { const l = [...new Set(list)].filter((x) => x && x !== '0'); return l.length ? ` · ${l.join(', ')}` : ''; };
  const updated = App.exams.updated ? new Date(App.exams.updated).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
  host.innerHTML = `
    <div class="ex-head">
      <div><h2>Finals · ${esc(App.idx.name)}</h2><p class="cat-sub" style="margin:4px 0 0">${App.exams.list.length} exams over ${allDays.length} days${updated ? ` · schedule as of ${esc(updated)}` : ''} · check SUIS before the day</p></div>
      <div class="ex-tools">
        <div class="search-field">${icon('search')}<input id="ex-q" type="search" placeholder="Course, instructor or room" value="${esc(st.q)}" aria-label="Search finals"></div>
        <label><input type="checkbox" id="ex-mine" ${st.mine ? 'checked' : ''}> Only my finals${mineExams.size ? ` (${mineExams.size})` : ''}</label>
      </div>
    </div>
    <div class="ex-strip">${allDays.map((d) => `<button type="button" class="ex-chip${mineDays.has(d) ? ' mine' : ''}${d < today ? ' past' : ''}" data-ex-day="${d}">
      <span>${esc(dayLabel(d).split(' ')[0])}</span><b>${Number(d.slice(8))}</b><span>${esc(new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short' }))}</span></button>`).join('')}</div>
    ${byDay.size ? [...byDay.entries()].map(([d, list]) => `<section class="ex-day" id="ex-${d}">
      <h3 class="ex-dayhead${d === today ? ' today' : ''}"><b>${esc(dayLabel(d))}</b><span class="gr-muted">${list.length} exam${list.length === 1 ? '' : 's'}${d === today ? ' · today' : ''}</span></h3>
      <table class="ex-table"><colgroup><col class="c-time"><col class="c-code"><col class="c-title"><col class="c-room"></colgroup><tbody>${list.map((e) => `<tr class="${e.mine ? 'mine' : ''}${e.mine && clashKeys.has(`${e.code}|${e.date}|${e.start}`) ? ' clash' : ''}">
        <td class="ex-time">${esc(time(e))}</td>
        <td class="ex-code"><button type="button" data-ex-course="${esc(e.code)}">${esc(e.code)}</button>${sectionText(e.sections) ? `<span class="ex-secs gr-muted">${esc(sectionText(e.sections).replace(/^\s*·\s*/, ''))}</span>` : ''}</td>
        <td class="ex-title">${esc(e.title)}${e.people.size ? `<br><span class="gr-muted">${esc([...e.people].join(', '))}</span>` : ''}</td>
        <td class="ex-room">${e.rooms.size ? [...e.rooms].map((r) => `<span class="nw">${esc(r)}</span>`).join(', ') : 'TBA'}</td></tr>`).join('')}</tbody></table></section>`).join('')
    : `<p class="empty-note">No final matches${st.mine ? ' among your sections' : ''}${st.q ? ` "${esc(st.q)}"` : ''}.</p>`}`;
}

/* ------------------------------------------------------------------ home page */

const HOME_SAMPLE = ['MATH 101', 'NS 101', 'SPS 101', 'HIST 191', 'AL 102', 'TLL 101'];

const HOME_FEATURES = [
  ['timetable', 'grid', 'Timetable', 'Add courses, swap sections in a tap, see clashes as they happen — then copy the CRNs for registration.'],
  ['timetable', 'wand', 'Optimiser', 'Pick the days you want free and how early you start; it finds the section mix that fits.'],
  ['today', 'calendar', 'Today', 'Where to be next, with the academic calendar\'s holidays and make-up days — and attendance, one tap a class.'],
  ['plan', 'book', 'Degree plan', 'Your terms in order, credits and requirements ticked off, and what the next course opens up.'],
  ['grades', 'list', 'Grades', 'Each course\'s grading table from its syllabus: type your marks, see your average and what the final needs.'],
  ['courses', 'star', 'Courses by group', 'University courses, your programme\'s electives, every minor and topics from AI to film — with the ones you star kept aside.'],
  ['gpa', 'target', 'CGPA planner', 'Try grades for this term, see where your average lands and what it takes to reach a target.'],
  ['rooms', 'door', 'Rooms', 'Which classrooms are free right now, and what\'s on in any room this week.'],
  ['compare', 'scale', 'Compare courses', 'No final, mostly projects, no attendance rule? See how courses are graded, side by side.'],
  ['friends', 'people', 'Friends', 'Add your friends\' share links and see when you are all free and which classes you share.'],
];

/* The home page's feature tour: drawn weeks (not real sections), one per thing the planner can do for you.
   Blocks are [day, start, minutes, type]; a band is a highlighted stretch: whole days (days), a time across
   the week (from/to) or both. */
const TOUR = (() => {
  const L = 'LEC', R = 'REC', B = 'LAB', D = 'DIS';
  return [
    { t: 'Mornings to yourself', s: 'Nothing before 10:40.', opt: 'No class before', band: { from: '08:40', to: '10:40', label: 'Sleep in' },
      blocks: [[0, '10:40', 110, L], [0, '13:40', 50, R], [1, '11:40', 110, L], [2, '10:40', 110, L], [2, '14:40', 110, B], [3, '11:40', 110, L], [3, '15:40', 50, R], [4, '10:40', 110, L]] },
    { t: 'Fridays off', s: 'A four-day week, every week.', opt: 'Keep a day clear', band: { days: [4], label: 'Free day' },
      blocks: [[0, '08:40', 110, L], [0, '12:40', 50, R], [1, '09:40', 110, L], [1, '13:40', 170, B], [2, '08:40', 110, L], [2, '14:40', 50, D], [3, '09:40', 110, L], [3, '12:40', 50, R]] },
    { t: 'A proper lunch', s: '12:40–13:40 kept clear on every day.', opt: 'Keep lunch free', band: { from: '12:40', to: '13:40', label: 'Lunch' },
      blocks: [[0, '09:40', 170, L], [0, '13:40', 50, R], [1, '10:40', 110, B], [1, '14:40', 110, L], [2, '09:40', 170, L], [3, '10:40', 110, L], [3, '13:40', 170, B], [4, '10:40', 110, L], [4, '13:40', 50, D]] },
    { t: 'Fewer days on campus', s: 'The same courses in three days.', opt: 'Fewer days on campus', band: { days: [1, 3], label: 'Home' },
      blocks: [[0, '08:40', 110, L], [0, '10:40', 110, L], [0, '13:40', 50, R], [0, '14:40', 110, L], [2, '08:40', 110, L], [2, '10:40', 110, B], [2, '13:40', 110, L], [2, '15:40', 50, R], [4, '09:40', 110, L], [4, '11:40', 50, D], [4, '13:40', 110, L]] },
    { t: 'No hours to kill', s: 'Classes back to back, no gaps.', opt: 'Fewer gaps', band: null,
      blocks: [[0, '09:40', 110, L], [0, '11:40', 50, R], [1, '10:40', 110, L], [1, '12:40', 110, B], [2, '09:40', 110, L], [2, '11:40', 50, D], [3, '13:40', 110, L], [3, '15:40', 50, R], [4, '10:40', 110, L], [4, '12:40', 50, R]] },
    { t: 'Home by four', s: 'Done by 15:40 every day.', opt: 'Done by', band: { from: '15:40', to: '19:30', label: 'Evenings free' },
      blocks: [[0, '08:40', 110, L], [0, '11:40', 50, R], [1, '09:40', 110, L], [1, '12:40', 170, B], [2, '08:40', 110, L], [2, '13:40', 50, D], [3, '09:40', 110, L], [3, '12:40', 110, L], [4, '10:40', 110, L]] },
    { t: 'Gentle days', s: 'At most four hours of class a day.', opt: 'At most a day', band: null,
      blocks: [[0, '09:40', 110, L], [0, '12:40', 50, R], [1, '10:40', 110, L], [1, '13:40', 110, B], [2, '09:40', 110, L], [2, '14:40', 50, D], [3, '10:40', 110, L], [3, '13:40', 50, R], [4, '09:40', 110, L], [4, '12:40', 110, L]] },
    { t: 'Clashes, caught', s: 'Overlaps show up in red the moment you add a course.', opt: null, band: null, clash: [6, 7],
      blocks: [[0, '08:40', 110, L], [0, '13:40', 50, R], [1, '10:40', 110, L], [2, '08:40', 110, L], [2, '12:40', 110, B], [3, '10:40', 110, L], [1, '13:40', 110, L], [1, '14:40', 110, L], [4, '09:40', 110, L]] },
  ];
})();
const tourMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };

function tourSlide(sl) {
  const top = tourMin('08:40'), span = tourMin('19:30') - top;
  const pct = (m) => `${((m - top) / span * 100).toFixed(2)}%`;
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const b = sl.band;
  const bandEl = !b ? '' : b.days
    ? b.days.map((d) => `<div class="tour-band day" style="left:calc(${d} * 20%);"><span>${esc(b.label)}</span></div>`).join('')
    : `<div class="tour-band time" style="top:${pct(tourMin(b.from))};height:calc(${pct(tourMin(b.to))} - ${pct(tourMin(b.from))})"><span>${esc(b.label)}</span></div>`;
  const blocks = sl.blocks.map(([d, st, len, type], i) => {
    const m = tourMin(st);
    const ci = sl.clash ? sl.clash.indexOf(i) : -1;     // clashing blocks sit side by side, as on the real grid
    const x = ci < 0 ? `left:calc(${d} * 20% + 3px)` : `left:calc(${d} * 20% + 3px + ${ci} * (10% - 3px));width:calc(10% - 5px)`;
    return `<div class="tour-blk t-${type.toLowerCase()}${ci >= 0 ? ' clash' : ''}" style="${x};top:${pct(m)};height:calc(${pct(m + len)} - ${pct(m)} - 3px)"><b>${type}</b></div>`;
  }).join('');
  const hours = ['08:40', '10:40', '12:40', '14:40', '16:40', '18:40'];
  return `<div class="tour-week">
    <div class="tour-days">${days.map((d) => `<span>${d}</span>`).join('')}</div>
    <div class="tour-body"><div class="tour-hours">${hours.map((h) => `<span style="top:${pct(tourMin(h))}">${h}</span>`).join('')}</div>
      <div class="tour-plot">${hours.map((h) => `<i style="top:${pct(tourMin(h))}"></i>`).join('')}${bandEl}${blocks}</div></div></div>`;
}

function renderTour(i) {
  const host = $('#home-tour');
  if (!host) return;
  App.tourAt = (i + TOUR.length) % TOUR.length;
  const sl = TOUR[App.tourAt];
  $$('#home-body .tour-list button').forEach((b, k) => b.setAttribute('aria-current', String(k === App.tourAt)));
  host.innerHTML = `<div class="tour-head"><div><h3>${esc(sl.t)}</h3><p>${esc(sl.s)}</p></div>
      <div class="tour-nav"><span class="tour-count">${App.tourAt + 1} / ${TOUR.length}</span>
        <button type="button" class="tour-btn" data-tour="-1" aria-label="Previous">${icon('chevron')}</button>
        <button type="button" class="tour-btn next" data-tour="1" aria-label="Next">${icon('chevron')}</button></div></div>
    ${tourSlide(sl)}
    <div class="tour-foot"><div class="tour-dots">${TOUR.map((x, k) => `<button type="button" data-tour-to="${k}" aria-label="${esc(x.t)}" aria-current="${k === App.tourAt}"></button>`).join('')}</div>
      ${sl.opt ? `<button type="button" class="btn quiet small" data-go="timetable" data-open="arrange">Optimiser → “${esc(sl.opt)}”</button>` : `<button type="button" class="btn quiet small" data-go="timetable" data-focus="search">Try it on your timetable →</button>`}</div>`;
}

function startTour() {
  clearInterval(App.tourTimer);
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  App.tourTimer = setInterval(() => {
    const host = $('#home-tour');
    if (store.view !== 'home' || !host) { clearInterval(App.tourTimer); return; }
    if (!host.matches(':hover') && !host.contains(document.activeElement)) renderTour(App.tourAt + 1);
  }, 6000);
}

/** Blocks for the home page's timetable: yours if you have one, else a typical first-year week. */
function homeBlocks() {
  const mine = planBlocks();
  if (mine.length) return { blocks: mine, mine: true };
  const blocks = [];
  HOME_SAMPLE.filter((c) => App.idx.byCode.has(c)).forEach((code, ci) => {
    const course = App.idx.byCode.get(code);
    let lecture = null;
    for (const comp of course.components) {
      // the first section that fits the week so far: a sample week without clashes
      const options = comp.type ? compatibleSections(course, comp, lecture) : comp.sections;
      const sec = options.find((x) => x.meetings.length && x.meetings.every((m) => !blocks.some((o) => o.day === m.day && overlapMinutes(o, m) > 0)));
      if (!sec) continue;
      if (!comp.type) lecture = sec;
      sec.meetings.forEach((m, i) => blocks.push({ id: `h:${sec.crn}:${i}`, kind: 'sel', day: m.day, start: m.start, end: m.end,
        color: ci % 8, code: comp.code, group: sec.group, where: m.place, crn: sec.crn, courseCode: code, type: comp.type, sec, kind2: comp.label }));
      if (comp.type) break;
    }
  });
  return { blocks, mine: false };
}

function renderHome() {
  const host = $('#home-body');
  if (!host || !App.idx) return;
  if (App.guides === undefined) loadGuides().then(() => { if (store.view === 'home') renderHome(); });
  const idx = App.idx;
  const updated = new Date(idx.updated).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const instructors = new Set(idx.courses.flatMap((c) => c.instructors || [])).size;
  const exams = App.exams && App.exams.list ? App.exams.list.length : 0;
  const syl = App.syllabi && App.syllabi.courses ? Object.keys(App.syllabi.courses).length : 0;
  const stats = [
    [idx.courses.length.toLocaleString('en-GB'), 'Courses', `offered in ${idx.name}`],
    [idx.byCrn.size.toLocaleString('en-GB'), 'Sections', 'lectures, recitations and labs to pick from'],
    [idx.subjects.size.toLocaleString('en-GB'), 'Subjects', `taught by ${instructors.toLocaleString('en-GB')} instructors`],
    syl ? [syl.toLocaleString('en-GB'), 'Grading tables', 'read from the syllabi, ready in Grades']
      : exams ? [exams.toLocaleString('en-GB'), 'Finals', 'dates and classrooms published'] : null,
  ].filter(Boolean);
  const { mine } = homeBlocks();
  const n = tt().order.length;
  host.innerHTML = `
    <section class="home-hero">
      <div class="home-copy">
        <button type="button" class="home-pill" data-go="timetable"><i class="dot"></i>Now live: ${esc(idx.name)} · updated ${esc(updated)}${icon('chevron')}</button>
        <h1>Your Sabancı term,<br><span>planned in minutes.</span></h1>
        <p class="home-lead">Build a clash-free timetable from the live BannerWeb schedule, compare plans side by side, and keep your grades, attendance and degree plan in one place.</p>
        <div class="home-cta">
          <button type="button" class="btn primary big" data-go="timetable" data-focus="search">${mine ? `Open my timetable` : 'Build my timetable'}</button>
          <button type="button" class="btn big" data-go="courses">Browse courses</button>
        </div>
        <p class="home-fine">No sign-in. Everything you add stays in this browser.</p>
      </div>
      <div class="home-preview card">
        <div class="home-preview-head"><b>${mine ? esc(planMeta().list.find((p) => p.id === planMeta().active).name) : 'A first-year week'}</b>
          <span class="gr-muted">${mine ? `${n} course${n === 1 ? '' : 's'} · ${esc(idx.name)}` : 'MATH 101, NS 101, SPS 101…'}</span></div>
        <div id="home-grid"></div>
      </div>
    </section>
    ${askCard(true)}
    <h2 class="home-h2">Tell it how you like your week</h2>
    <section class="home-tour-wrap"><div class="tour-intro">
        <p>The optimiser goes through every section combination of your courses and ranks the weeks that fit what you ask for. A few of the things it can do:</p>
        <ul class="tour-list">${TOUR.map((x, k) => `<li><button type="button" data-tour-to="${k}">${esc(x.t)}</button></li>`).join('')}</ul>
      </div><div id="home-tour" class="card" aria-live="polite"></div></section>
    <h2 class="home-h2">What's in ${esc(idx.name)}</h2>
    <section class="home-stats">${stats.map(([v, k, sub], i) => `<div class="home-stat${i === 1 ? ' hi' : ''}"><b>${esc(v)}</b><span>${esc(k)}</span><small>${esc(sub)}</small></div>`).join('')}</section>
    ${App.guides && App.guides.length ? `<div class="home-h2row"><h2 class="home-h2">Guides</h2><button type="button" class="btn quiet small" data-go="guides">All guides →</button></div>
    <section class="guide-grid">${App.guides.slice(0, 3).map(guideCard).join('')}</section>` : ''}
    <h2 class="home-h2">Everything for the term</h2>
    <section class="home-feats">${HOME_FEATURES.map(([view, ic, title, text]) => `<button type="button" class="home-feat" data-go="${view}"${title === 'Optimiser' ? ' data-open="arrange"' : ''}>
      <span class="home-ic">${icon(ic)}</span><b>${esc(title)}</b><span>${esc(text)}</span></button>`).join('')}</section>
    <p class="home-foot">Course data from Sabancı University's public BannerWeb pages · not affiliated with Sabancı University · <a href="https://sumods.com/privacy/">Privacy</a> · <a href="https://sumods.com/terms/">Terms</a>
      <span class="credits">made by egetarik and claude<br>❤️ tuuulin</span></p>`;
  const grid = $('#home-grid');
  renderGrid(grid, homeBlocks().blocks, { orientation: 'v' });
  renderTour(App.tourAt || 0);
  startTour();
  playChat(host);
}

/* The site's sections. Each tab opens its section's first page; the others are sub-tabs under the bar (and in the
   menu a mouse gets by hovering). [view, label, icon, menu line] */
const SECTIONS = [
  { id: 'week', label: 'Timetable', subs: [['timetable', 'Week', 'grid', 'Your classes and sections'], ['today', 'Today', 'calendar', 'Where to be next, day by day'], ['exams', 'Finals', 'check', 'Every final, by day'], ['friends', 'Friends', 'people', 'Shared free hours and classes']] },
  { id: 'courses', label: 'Courses', subs: [['courses', 'Browse', 'search', 'Everything offered this term'], ['compare', 'Compare', 'scale', 'Grading, side by side']] },
  { id: 'degree', label: 'Degree', subs: [['plan', 'Degree plan', 'book', 'Your terms and requirements'], ['grades', 'Grades', 'list', 'This term\'s marks'], ['gpa', 'CGPA planner', 'target', 'What you need for a target'], ['programmes', 'Programmes', 'scale', 'Requirements, side by side']] },
  // inside: pages reached from the Tools cards; they keep Tools lit instead of having a tab of their own
  { id: 'more', label: 'More', subs: [['tools', 'Tools', 'tools', 'Wallpaper, optimiser, Ask an AI…'], ['rooms', 'Rooms', 'door', 'Free classrooms and room weeks'], ['links', 'Student links', 'link', 'MySU, transcript, shuttle…'], ['guides', 'Guides', 'info', 'Registration, grades and the plan']], inside: { wallpaper: 'tools', ask: 'tools' } },
];
const sectionOf = (view) => (SECTIONS.find((s) => s.subs.some(([v]) => v === view) || (s.inside || {})[view]) || { id: view }).id;

function catCount(key) {
  if (!App.idx) return '';
  return { all: App.idx.courses.length, minors: minorList().length || '', topics: TOPICS.length, favs: (store.favs || []).length || '' }[key] ?? '';
}

function menuItems(id) {
  if (id === 'courses') {
    return CAT_GROUPS.map(([key, label, line]) => `<button type="button" role="menuitem" data-view="courses" data-cat-group="${key}" aria-selected="${store.view === 'courses' && (App.catGroup || 'all') === key}">
      <span><b>${esc(label)}${catCount(key) ? ` <i>${catCount(key)}</i>` : ''}</b><small>${esc(line)}</small></span></button>`).join('')
      + `<button type="button" role="menuitem" data-view="compare" aria-selected="${store.view === 'compare'}"><span><b>Compare courses</b><small>Grading, side by side</small></span></button>`;
  }
  const item = ([view, label, ic, line]) => `<button type="button" role="menuitem" data-view="${view}" aria-selected="${store.view === view}"><span class="tp-ic">${icon(ic)}</span><span><b>${esc(label)}</b><small>${esc(line)}</small></span></button>`;
  return SECTIONS.find((s) => s.id === id).subs.map(item).join('');
}

/** Open or close a section's menu: under its tab on wide screens, a sheet above the tab bar on phones. */
function navMenu(from, { focus = false } = {}) {
  const pop = $('#nav-pop');
  if (!pop) return;
  $$('[data-menu]').forEach((b) => b.setAttribute('aria-expanded', String(b === from)));
  pop.hidden = !from;
  if (!from) return;
  const sheet = !!from.closest('.tabbar');
  pop.classList.toggle('sheet', sheet);
  pop.classList.toggle('wide', from.dataset.menu === 'courses');
  pop.innerHTML = menuItems(from.dataset.menu);
  pop.dataset.for = from.dataset.menu;
  const r = from.getBoundingClientRect();
  pop.style.top = sheet ? '' : `${r.bottom + 6}px`;
  pop.style.left = sheet ? '' : `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
  if (focus) (pop.querySelector('[aria-selected="true"]') || pop.querySelector('button, a')).focus();
}

/** The strip of sub-tabs at the top of a section's pages. */
function renderSubnav() {
  const host = $('#subnav');
  const id = sectionOf(store.view);
  const section = SECTIONS.find((s) => s.id === id);
  const favs = App.catGroup === 'favs';
  const subs = id === 'courses' ? [['courses', 'Browse', 'all', !favs], ['courses', 'Favourites', 'favs', favs], ['compare', 'Compare', '', true]]
    : section ? section.subs.map(([view, label]) => [view, label, '', true]) : [];
  host.hidden = subs.length < 2;
  if (host.hidden) { host.innerHTML = ''; return; }
  const here = (section.inside || {})[store.view] || store.view;
  host.innerHTML = subs.map(([view, label, key, on]) => `<button type="button" data-view="${view}"${key ? ` data-cat-group="${key}"` : ''}${on && here === view ? ' aria-current="page"' : ''}>${esc(label)}${key === 'favs' && catCount(key) ? ` <small>${catCount(key)}</small>` : ''}</button>`).join('');
  const cur = host.querySelector('[aria-current]');
  if (cur && host.scrollWidth > host.clientWidth) host.scrollLeft = cur.offsetLeft - (host.clientWidth - cur.offsetWidth) / 2;
}

function setView(view) {
  if (!$(`#view-${view}`)) view = 'timetable';
  store.view = view;
  save();
  if (view === 'plan') Promise.all([ensureUnion(), loadTracks(), loadInfoAll()]).then(() => { if (store.view === 'plan') renderPlanner(); });
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  document.body.classList.toggle('on-home', view === 'home');
  const id = sectionOf(view);
  // the tab bar's own page reads as selected; a page behind More lights up More
  $$('.tabs [data-view]').forEach((b) => b.setAttribute('aria-selected', String(sectionOf(b.dataset.view) === id)));
  const bar = $$('.tabbar [data-view]');
  const exact = bar.find((b) => b.dataset.view === view) || bar.find((b) => sectionOf(b.dataset.view) === id);
  bar.forEach((b) => b.setAttribute('aria-selected', String(b === exact)));
  $('#more-btn').classList.toggle('on', !exact);
  navMenu(null);
  setCatSettings(false);
  renderSubnav();
  if (view !== 'guides' && location.hash.startsWith('#guide/')) history.replaceState(null, '', location.pathname + location.search);
  render();
}

/** Anything with data-view goes to that page; data-cat-group also picks the group on Courses. */
function goTo(btn) {
  const { view, catGroup } = btn.dataset;
  if (catGroup) { App.catGroup = catGroup; App.catSub = ''; App.catMinor = null; App.catalogLimit = 80; App.catOff = false; }
  const dlg = btn.closest('dialog');
  if (dlg) dlg.close();
  if (view === 'guides') openGuide(null); else setView(view);
  window.scrollTo(0, 0);
}

function validateSelections() {
  const t = tt();
  let repicked = 0, dropped = [];
  for (const code of [...t.order]) {
    const course = App.idx.byCode.get(code);
    if (!course) {
      dropped.push(code);
      delete t.courses[code];
      t.order = t.order.filter((c) => c !== code);
      continue;
    }
    const e = t.courses[code];
    for (const comp of course.components) {
      const sec = App.idx.byCrn.get(e.sel[comp.type]);
      if (sec && sec.component.type === comp.type && sec.course.code === code) continue;
      const lecture = App.idx.byCrn.get(e.sel['']);
      const options = compatibleSections(course, comp, lecture);
      if (options[0]) { e.sel[comp.type] = options[0].crn; repicked += 1; }
    }
    for (const type of Object.keys(e.sel)) {
      if (!course.components.some((c) => c.type === type)) delete e.sel[type];
    }
  }
  if (dropped.length || repicked) {
    save();
    toast(`${dropped.length ? `${dropped.join(', ')} is no longer offered. ` : ''}${repicked ? `${repicked} section${repicked === 1 ? '' : 's'} re-picked after a data update.` : ''}`.trim());
  }
}

async function setTerm(code, { silent = false } = {}) {
  store.term = code;
  App.swap = null;
  App.room = null;
  try {
    App.idx = indexTerm(await loadTerm(code));
  } catch (err) {
    showDataError(err);
    return;
  }
  App.info = null;
  App.calendar = null;
  App.exams = null;
  App.regdays = null;
  loadApproval().then(() => { if (store.term === code) render(); });
  Promise.all([loadInfo(code), loadInfoAll()]).then(([info]) => {
    if (store.term !== code) return;
    App.info = info;
    if (info || App.infoAll) render();
  });
  loadSide(code, 'calendar').then((cal) => {
    if (store.term !== code) return;
    App.calendar = cal;
    if (cal) render();   // registration-over vs finals card depends on the calendar's dates
  });
  App.seats = null;
  App.liveSeats = {};
  loadSide(code, 'seats').then((raw) => {
    if (store.term !== code || !raw) return;
    App.seats = raw;
    render();
  });
  loadSide(code, 'regdays').then((raw) => {
    if (store.term !== code || !raw) return;
    App.regdays = raw;
    render();
  });
  App.syllabi = null;
  loadSide(code, 'syllabi').then((raw) => {
    if (store.term !== code || !raw) return;
    App.syllabi = raw;
    if (['grades', 'courses', 'compare'].includes(store.view)) render();
  });
  loadSide(code, 'exams').then((raw) => {
    if (store.term !== code || !raw) return;
    App.exams = indexExams(raw);
    render();
  });
  $('#term-select').value = code;
  validateSelections();
  buildSubjectFilter();
  save();
  if (!silent) render();
}

function buildSubjectFilter() {
  const sel = $('#cat-subject');
  const subjects = [...App.idx.subjects.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  sel.innerHTML = `<option value="all">All subjects</option>` +
    subjects.map(([s, n]) => `<option value="${esc(s)}">${esc(s)} (${n})</option>`).join('');
}

function showDataError(err) {
  $('#grid').innerHTML = `<div style="padding:26px 14px;text-align:center">
    <p style="font-weight:600;margin:0 0 6px">Course data didn't load</p>
    <p class="cat-sub" style="margin:0">Run <code>python scraper/scrape.py</code> to build <code>data/terms.json</code>, then reload.</p>
    <p class="cat-sub">${esc(err && err.message ? err.message : String(err))}</p></div>`;
}

/** The timetable feeds the Plan: a course put in this term's timetable is planned for this term too. It is
 * added once (so deleting it from the Plan sticks while it stays in the timetable) and taken out again
 * only if the timetable drops it and no grade has been entered. Courses planned or taken in another
 * term are left where they are. */
function syncPlanFromTimetable() {
  if (!App.idx || App.preview) return;
  const t = tt();
  const synced = t.synced || (t.synced = {});
  const inTimetable = new Set(t.order.filter((code) => App.idx.byCode.has(code)));
  const plan = planState();
  const termId = store.term;
  let changed = false;
  for (const code of inTimetable) {
    if (synced[code]) continue;
    synced[code] = true;
    changed = true;
    if (plan.terms.some((pt) => pt.courses.some((c) => c.code === code))) continue;
    let planned = plan.terms.find((pt) => pt.id === termId);
    if (!planned) {
      planned = { id: termId, courses: [] };
      plan.terms.push(planned);
      plan.terms.sort((a, b) => a.id.localeCompare(b.id));
    }
    planned.courses.push({ code, src: 'tt' });
  }
  for (const code of Object.keys(synced)) {
    if (inTimetable.has(code)) continue;
    delete synced[code];
    changed = true;
    const planned = plan.terms.find((pt) => pt.id === termId);
    if (planned) planned.courses = planned.courses.filter((c) => !(c.code === code && c.src === 'tt' && !c.grade));
  }
  if (changed) save();
}

function render() {
  if (!App.idx) return;
  syncPlanFromTimetable();
  $('#term-note').textContent = `Updated ${new Date(App.idx.updated).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  $('#source-note').textContent = App.idx.source || '';
  $('#preview-banner').hidden = !App.preview;
  if (store.view === 'home') renderHome();
  if (store.view === 'guides') renderGuides();
  if (store.view === 'exams' && !(document.activeElement && document.activeElement.id === 'ex-q')) renderExams();
  if (store.view === 'plan') renderPlanner();
  if (store.view === 'today') renderToday();
  if (store.view === 'timetable') renderTimetable();
  if (store.view === 'courses') renderCatalog();
  if (store.view === 'rooms') renderRooms();
  if (store.view === 'gpa') renderGpa();
  if (store.view === 'programmes') renderProgrammes();
  if (store.view === 'compare') renderCompare();
  if (store.view === 'friends') renderFriends();
  if (store.view === 'tools') renderTools();
  if (store.view === 'links') renderLinks();
  if (store.view === 'wallpaper') renderWallpaper();
  if (store.view === 'ask') renderAsk();
  // a background data load mustn't wipe a box you're typing in
  if (store.view === 'grades' && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#grades-body .gr-in, #grades-body textarea'))) renderGrades();
}

/* ------------------------------------------------------------ share links */

/** A share link anywhere in a piece of text (a whole pasted message will do). */
function parseShare(text) {
  const m = /#share\/(\d{6})\/([\d.]*)(?:\/e=(\S*))?/.exec(text || '');
  return m ? { kind: 'share', term: m[1], crns: m[2].split('.').filter(Boolean), events: decodeShareEvents(m[3]) } : null;
}

function parseHash() {
  if ((location.hash || '').startsWith('#share/')) { const share = parseShare(location.hash); if (share) return share; }
  const guide = /^#guide\/([a-z0-9-]+)$/.exec(location.hash || '');
  if (guide) return { kind: 'guide', slug: guide[1] };
  const course = /^#course\/([A-Za-z]+\d+[A-Za-z]*)(?:\/(\d{6}))?$/.exec(location.hash || '');
  if (course) return { kind: 'course', slug: course[1].toUpperCase(), term: course[2] };
  return null;
}

/** Custom events travel in the link as day,start,end,color,title,place (each field URI-encoded), joined by "~". */
function encodeShareEvents(events) {
  return events.filter((ev) => !ev.hidden).map((ev) =>
    [ev.day, ev.start, ev.end, ev.color ?? 7, encodeURIComponent(ev.title || 'Event'), encodeURIComponent(ev.place || '')]
      .join(',').replace(/~/g, '%7E')).join('~');
}

function decodeShareEvents(raw) {
  if (!raw) return [];
  const out = [];
  raw.split('~').forEach((part, i) => {
    const f = part.split(',');
    const day = Number(f[0]), start = Number(f[1]), end = Number(f[2]);
    if (!(day >= 0 && day <= 5) || !(start >= 0 && end > start && end <= 24 * 60)) return;
    let title = 'Event', place = '';
    try { title = decodeURIComponent(f[4] || '') || 'Event'; place = decodeURIComponent(f[5] || ''); } catch { /* malformed */ }
    out.push({ id: `sh${i}`, title: title.slice(0, 60), day, start, end, place: place.slice(0, 60), color: Math.min(COLORS - 1, Math.max(0, Number(f[3]) || 0)) });
  });
  return out;
}

function openCourseBySlug(slug) {
  const course = App.idx.courses.find((c) => c.code.replace(/\s+/g, '').toUpperCase() === slug);
  if (!course) { toast(`${slug} isn't offered in ${App.idx.name}`); return; }
  openCourseDialog(course.code);
}

function startPreview(hash) {
  App.preview = { term: hash.term, tt: { order: [], courses: {} } };
  const saved = App.preview.tt;
  for (const crn of hash.crns) {
    const sec = App.idx.byCrn.get(crn);
    if (!sec) continue;
    const code = sec.course.code;
    if (!saved.courses[code]) {
      saved.courses[code] = { color: saved.order.length % COLORS, hidden: false, sel: {} };
      saved.order.push(code);
    }
    saved.courses[code].sel[sec.component.type] = crn;
  }
  if (hash.events && hash.events.length) saved.custom = hash.events;
  const box = $('#preview-events');
  if (box) { box.hidden = !(saved.custom && saved.custom.length); $('#preview-events-n').textContent = String((saved.custom || []).length); $('#preview-events-cb').checked = true; }
}

function endPreview(keep) {
  const preview = App.preview;
  App.preview = null;
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* sandboxed */ }
  if (keep && preview) {
    const wantEvents = !$('#preview-events-cb') || $('#preview-events-cb').checked;
    if (!wantEvents) delete preview.tt.custom;
    else if (preview.tt.custom) preview.tt.custom = preview.tt.custom.map((ev, i) => ({ ...ev, id: `e${Date.now().toString(36)}${i}` }));
    const m = planMeta(preview.term);
    const id = `p${Date.now().toString(36)}`;
    m.list.push({ id, name: 'Shared plan' });
    if (preview.term === store.term) {            // yours stays as it was, in the plan menu
      m.saved[m.active] = store.tts[preview.term] || emptyTT();
      store.tts[preview.term] = preview.tt;
      m.active = id;
    } else {
      m.saved[id] = preview.tt;
    }
    save();
    toast('Shared timetable saved as a new plan — your own is in the plan menu');
  }
  render();
}

function shareLink() {
  const crns = crnRows().map((r) => r.crn);
  const events = customEvents().filter((ev) => !ev.hidden);
  if (!crns.length && !events.length) return '';
  return `${location.origin}${location.pathname}#share/${store.term}/${crns.join('.')}${events.length ? `/e=${encodeShareEvents(events)}` : ''}`;
}

/* ------------------------------------------------------------------ events */

function bindEvents() {
  document.addEventListener('click', (e) => {
    const menu = e.target.closest('.tabbar [data-menu]');
    if (menu) { navMenu($('#nav-pop').hidden ? menu : null); return; }
    const go = e.target.closest('[data-view]');
    if (go) { goTo(go); return; }
    const course = e.target.closest('[data-open-course]');
    if (course) { openCourseDialog(course.dataset.openCourse); return; }
    const program = e.target.closest('[data-see-program]');
    if (program) { store.prefs.compare = [program.dataset.seeProgram]; setView('programmes'); window.scrollTo(0, 0); return; }
    if (!e.target.closest('#nav-pop')) navMenu(null);
  });
  // a mouse gets a section's menu by hovering its tab, a keyboard with the down arrow
  if (window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let timer = null;
    const later = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
    $$('.tabs button').forEach((b) => {
      b.addEventListener('mouseenter', () => later(() => navMenu(b.dataset.menu && SECTIONS.some((x) => x.id === b.dataset.menu && x.subs.length > 1) ? b : null), $('#nav-pop').hidden ? 90 : 0));
      b.addEventListener('mouseleave', () => later(() => navMenu(null), 220));
      b.addEventListener('click', () => clearTimeout(timer));      // a menu still on its way mustn't land on the page you just opened
    });
    $('#nav-pop').addEventListener('mouseenter', () => clearTimeout(timer));
    $('#nav-pop').addEventListener('mouseleave', () => { if (!$('#nav-pop').classList.contains('sheet')) later(() => navMenu(null), 220); });
  }
  document.addEventListener('keydown', (e) => {
    const tab = e.target.closest && e.target.closest('.tabs [data-menu]');
    if (tab && e.key === 'ArrowDown') { e.preventDefault(); navMenu(tab, { focus: true }); return; }
    const pop = $('#nav-pop');
    if (pop.hidden) return;
    if (e.key === 'Escape') { const from = $$('[data-menu]').find((b) => b.getAttribute('aria-expanded') === 'true'); navMenu(null); if (from) from.focus(); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest('#nav-pop')) {
      e.preventDefault();
      const items = [...pop.querySelectorAll('button, a')], at = items.indexOf(document.activeElement);
      items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  window.addEventListener('resize', () => navMenu(null));

  $('#term-select').addEventListener('change', (e) => setTerm(e.target.value));

  bindTools();
  try { bindSettings(); } catch (err) { console.error('settings', err); }
  $('#theme-btn').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    store.prefs.theme = order[(order.indexOf(store.prefs.theme) + 1) % order.length];
    applyTheme();
    save();
    toast(`Theme: ${store.prefs.theme}`, { timeout: 1600 });
  });

  // search
  const search = $('#search');
  search.addEventListener('input', () => { App.resultIndex = 0; renderSearchResults(); });
  search.addEventListener('focus', () => { if (search.value.trim()) renderSearchResults(); });
  search.addEventListener('keydown', (e) => {
    const n = (App.results || []).length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!n) return;
      App.resultIndex = ((App.resultIndex || 0) + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      renderSearchResults();
    } else if (e.key === 'Enter') {
      const c = (App.results || [])[App.resultIndex || 0];
      if (c) pickResult(c.code);
    } else if (e.key === 'Escape') {
      search.value = '';
      closeSearch();
    }
  });
  $('#search-clear').addEventListener('click', () => { search.value = ''; closeSearch(); search.focus(); });
  $('#search-results').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-code]');
    if (btn) pickResult(btn.dataset.code);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) closeSearch();
  });

  // timetable grid
  $('#grid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-block]');
    if (!btn) return;
    const b = App.blockData.get(btn.dataset.block);
    if (!b) return;
    if (b.kind === 'ghost') {
      const sections = b.sections;
      App.swap = null;
      selectSection(sections[0].course.code, sections[0].component.type, sections[0].crn);
      if (sections.length > 1) toast(`${sections[0].component.code} ${sections[0].group} — ${sections.length} sections share this slot, pick another below`, { timeout: 5000 });
      return;
    }
    if (readonlyMode()) return;
    if (b.kind === 'custom') { openEventDialog(b.custom.id); return; }
    if (App.swap && App.swap.code === b.courseCode && App.swap.type === b.type) { App.swap = null; render(); return; }
    if (!swapPatterns(b.courseCode, b.type).length) {
      toast(`${b.code} has no other section to switch to`, { timeout: 2600 });
      return;
    }
    App.swap = { code: b.courseCode, type: b.type };
    store.prefs.hintDone = true;
    save();
    render();
  });
  $('#swapbar').addEventListener('click', (e) => {
    if (e.target.id === 'swap-cancel') { App.swap = null; render(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && App.swap) { App.swap = null; render(); }
  });

  // course list
  $('#course-list').addEventListener('click', (e) => {
    const host = e.target.closest('.course');
    if (!host) return;
    const code = host.dataset.code;
    const waive = e.target.closest('[data-waive-full], [data-unwaive-full], [data-waive-clash], [data-unwaive-clash]');
    if (waive) {
      if (waive.dataset.waiveFull !== undefined) setWaive(code, 'waiveFull', true);
      else if (waive.dataset.unwaiveFull !== undefined) setWaive(code, 'waiveFull', false);
      else if (waive.dataset.waiveClash !== undefined) setWaive(code, 'waiveClash', true);
      else if (waive.dataset.unwaiveClash !== undefined) setWaive(code, 'waiveClash', false);
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'info') openCourseDialog(code);
    else if (act === 'remove') removeCourse(code);
    else if (act === 'hide') { entry(code).hidden = !entry(code).hidden; save(); render(); }
    else if (act === 'palette') { entry(code).paletteOpen = !entry(code).paletteOpen; render(); }
    else if (act === 'color') {
      entry(code).color = Number(e.target.closest('[data-color]').dataset.color);
      entry(code).paletteOpen = false;
      save(); render();
    }
  });
  $('#course-list').addEventListener('change', (e) => {
    const sel = e.target.closest('.sec-select');
    if (sel) { store.prefs.hintDone = true; selectSection(sel.dataset.code, sel.dataset.type, sel.value); }
  });

  // guides: in-app links (#guide/slug) open the reader without leaving the page
  const onGuideClick = (e) => {
    const card = e.target.closest('[data-guide]');
    if (card) { e.preventDefault(); openGuide(card.dataset.guide); return; }
    if (e.target.closest('[data-guide-back]')) { e.preventDefault(); openGuide(null); return; }
    const jump = e.target.closest('[data-guide-jump]');
    if (jump) { e.preventDefault(); const el = document.getElementById(jump.dataset.guideJump); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  };
  $('#guides-body').addEventListener('click', onGuideClick);
  $('#home-body').addEventListener('click', onGuideClick);
  $('#home-body').addEventListener('click', onAskClick);
  $('#home-body').addEventListener('click', (e) => {
    const step = e.target.closest('[data-tour]'), to = e.target.closest('[data-tour-to]');
    if (step) renderTour(App.tourAt + Number(step.dataset.tour));
    else if (to) renderTour(Number(to.dataset.tourTo));
    else return;
    startTour();
  });
  window.addEventListener('hashchange', () => {
    const h = parseHash();
    if (h && h.kind === 'guide') openGuide(h.slug);
  });

  // exams page
  $('#exams-body').addEventListener('input', (e) => {
    if (e.target.id !== 'ex-q') return;
    App.exPage.q = e.target.value;
    clearTimeout(App.exTimer);
    App.exTimer = setTimeout(() => {
      const pos = e.target.selectionStart;
      renderExams();
      const box = $('#ex-q');
      box.focus();
      box.setSelectionRange(pos, pos);
    }, 160);
  });
  $('#exams-body').addEventListener('change', (e) => {
    if (e.target.id === 'ex-mine') { App.exPage.mine = e.target.checked; renderExams(); }
  });
  $('#exams-body').addEventListener('click', (e) => {
    const day = e.target.closest('[data-ex-day]');
    if (day) { const el = document.getElementById(`ex-${day.dataset.exDay}`); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const course = e.target.closest('[data-ex-course]');
    if (course) openCourseDialog(course.dataset.exCourse);
  });

  // home
  const goHome = () => { setView('home'); window.scrollTo(0, 0); };
  $('#brand').addEventListener('click', goHome);
  $('#brand').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); } });
  $('#home-body').addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (!go) return;
    setView(go.dataset.go);
    window.scrollTo(0, 0);
    if (go.dataset.focus === 'search') setTimeout(() => $('#search').focus(), 50);
    if (go.dataset.open === 'arrange') $('#dlg-arrange').showModal();
  });

  // plans
  $('#plan-pick').addEventListener('click', onPlanPick);
  $('#plan-pick').addEventListener('input', (e) => {
    if (!e.target.classList.contains('plan-rename')) return;
    const m = planMeta();
    const cur = m.list.find((p) => p.id === m.active);
    cur.name = e.target.value.trim() || 'Plan';
    $('#plan-btn .plan-name').textContent = cur.name;
    save();
  });
  $('#plan-pick').addEventListener('keydown', (e) => {
    // preventDefault: focus moves to the plan button, and Enter would otherwise "click" it open again
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); App.planMenu = false; renderPlanPick(); $('#plan-btn').focus(); }
  });
  document.addEventListener('click', (e) => {
    // a click inside the menu re-renders it, so its target may already be detached: that's not "outside"
    if (App.planMenu && e.target.isConnected && !e.target.closest('#plan-pick')) { App.planMenu = false; renderPlanPick(); }
  });

  // actions
  $('#tt-toolbar').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    const id = btn?.id;
    if (btn?.dataset.orientation) { store.prefs.orientation = btn.dataset.orientation; save(); render(); $(`#actions [data-orientation="${btn.dataset.orientation}"]`).focus(); }
    if (id === 'tb-toggle') { store.prefs.toolbarOpen = !toolbarOpen(); save(); render(); }
    if (id === 'act-panel') { store.prefs.panel = panelBelow() ? 'side' : 'below'; save(); render(); $('#act-panel').focus(); }
    if (id === 'act-table') openLook('table');
    if (id === 'act-look') openLook('look');
    if (id === 'act-crn') openCrnDialog();
    if (id === 'act-arrange') openOptimiser();
    if (id === 'act-finder') openFinder();
    if (id === 'act-export') openExportDialog();
    if (id === 'act-image') openImageDialog();
    if (id === 'act-event') openEventDialog(null);
    if (id === 'act-clear') {
      pushUndo('clear');
      store.tts[store.term] = { order: [], courses: {} };
      App.swap = null;
      save(); render();
      toast('Plan cleared', { action: 'Undo', onAction: undo });
    }
    if (id === 'act-share') {
      const link = shareLink();
      toast(await copyText(link) ? 'Share link copied' : 'Could not copy — the link is in the CRN window');
    }
  });

  $('#grid').addEventListener('click', (e) => {
    if (e.target.id === 'sample-btn') {
      ['MATH 101', 'NS 101', 'SPS 101', 'HIST 191', 'AL 102', 'TLL 101']
        .filter((c) => App.idx.byCode.has(c)).forEach((c) => {
          if (!entry(c)) {
            const t = tt();
            t.courses[c] = { color: nextColor(), hidden: false, sel: {} };
            t.order.push(c);
            t.courses[c].sel = bestCombo(App.idx.byCode.get(c)).sel;
          }
        });
      save(); render();
      toast('Sample timetable loaded', { action: 'Undo', onAction: undo });
    }
  });

  // dialogs
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  let finderTimer = null;
  const rerunFinder = () => { clearTimeout(finderTimer); finderTimer = setTimeout(runFinder, 250); };
  ['#fd-q'].forEach((s) => $(s).addEventListener('input', rerunFinder));
  ['#fd-subj', '#fd-level', '#fd-req', '#fd-grading', '#fd-move', '#fd-seats', '#fd-taken'].forEach((s) => $(s).addEventListener('change', runFinder));
  $('#fd-results').addEventListener('click', (e) => {
    const add = e.target.closest('[data-fd-add]');
    if (add) { addFromFinder(Number(add.dataset.fdAdd)); return; }
    const info = e.target.closest('[data-fd-info]');
    if (info) openCourseDialog(info.dataset.fdInfo);
  });
  $('#dlg-requirements').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-req-tab]');
    if (tab) { App.reqDialog.groupIndex = Number(tab.dataset.reqTab); renderRequirementsDialog(); }
  });
  $('#dlg-course').addEventListener('close', stopSeatsPolling);
  $('#dlg-crn').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-crn]');
    if (row) {
      const ok = await copyText(row.dataset.crn);
      row.querySelector('.crn-copy').textContent = ok ? 'copied' : 'select it manually';
      return;
    }
    const use = e.target.closest('[data-b-use]');
    if (use) { useBackup(use.closest('[data-b]').dataset.b, Number(use.dataset.bUse)); return; }
    if (e.target.id === 'crn-undo') { undo(); App.crnNote = null; renderCrns(); }
    if (e.target.id === 'crn-retry') { delete tt().tried; save(); renderCrns(); }
    if (e.target.id === 'crn-copy-b') toast(await copyText(planBText()) ? 'List copied, with backups' : 'Could not copy — select the list manually');
    if (e.target.id === 'crn-copy-all') {
      const text = crnRows().map((r) => `${r.label}: ${r.crn}`).join('\n');
      toast(await copyText(text) ? 'CRN list copied' : 'Could not copy — select the list manually');
    }
    if (e.target.id === 'crn-load') {
      loadCrns($('#crn-paste').value);
      $('#dlg-crn').close();
    }
  });

  $('#arrange-results').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.option')) { e.preventDefault(); e.target.click(); }
  });
  $('#dlg-arrange').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-day]');
    if (chip) chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
    if (e.target.id === 'arrange-run') runOptimiser();
    const asPlan = e.target.closest('[data-option-plan]');
    if (asPlan) {
      const i = Number(asPlan.dataset.optionPlan);
      const result = (App.options || [])[i];
      if (!result) return;
      const m = planMeta();
      const base = JSON.parse(JSON.stringify(tt()));
      result.picks.forEach((pick) => { if (base.courses[pick.code]) base.courses[pick.code].sel = { ...pick.sel }; });
      const id = `p${Date.now().toString(36)}${i}`;
      let name = `Option ${i + 1}`;
      for (let k = 2; m.list.some((p) => p.name === name); k += 1) name = `Option ${i + 1} (${k})`;
      m.list.push({ id, name });
      m.saved[id] = base;
      save();
      renderPlanPick();
      asPlan.textContent = 'Saved';
      asPlan.disabled = true;
      toast(`Option ${i + 1} saved as a plan — switch to it from the plan menu`);
      return;
    }
    const option = e.target.closest('[data-option]');
    if (option) {
      const result = (App.options || [])[Number(option.dataset.option)];
      if (result) {
        applyOption(result, `Option ${Number(option.dataset.option) + 1} applied`);
        $('#dlg-arrange').close();
      }
    }
  });

  $('#dlg-image').addEventListener('click', (e) => {
    if (e.target.id !== 'image-run') return;
    const layout = ($('#dlg-image input[name="img-layout"]:checked') || {}).value || 'columns';
    $('#dlg-image').close();
    saveTimetableImage(layout);
  });

  $('#dlg-export').addEventListener('click', async (e) => {
    if (e.target.id !== 'export-run') return;
    const start = $('#exp-start').value;
    const end = $('#exp-end').value;
    if (!start || !end || start >= end) { toast('Set a term start and end date first'); return; }
    const text = buildICS({ start, end, classes: $('#exp-classes').checked, finals: $('#exp-finals').checked,
      reminders: $('#exp-reminders') ? $('#exp-reminders').checked : false });
    $('#dlg-export').close();
    const result = await saveFile(`sumods-${store.term}.ics`, text);
    toast(result === 'saved' ? 'Calendar file ready — import it into your calendar app'
      : result === 'declined' ? 'Download cancelled'
      : 'Could not save the file here — try the deployed site');
  });

  // preview banner
  $('#preview-banner').addEventListener('click', (e) => {
    if (e.target.id === 'preview-keep') endPreview(true);
    if (e.target.id === 'preview-drop') endPreview(false);
    if (e.target.id === 'preview-friend') { App.friendDraft = location.href; endPreview(false); setView('friends'); window.scrollTo(0, 0); $('#fr-name').focus(); }
  });

  $('#dlg-course').addEventListener('click', (e) => {
    const alertBtn = e.target.closest('[data-alert]');
    if (alertBtn) {
      const code = $('#course-add').dataset.code;
      toggleAlert(alertBtn.dataset.alert, alertBtn.dataset.label).then(() => openCourseDialog(code, { keepPolling: true }));
      return;
    }
    if (e.target.id === 'seats-refresh') {
      const code = $('#course-add').dataset.code;
      const course = App.idx.byCode.get(code);
      e.target.textContent = 'Refreshing…';
      refreshSeats(course.components.flatMap((comp) => comp.sections.map((s) => s.crn))).then((ok) => {
        openCourseDialog(code);
        toast(ok ? 'Seats refreshed from BannerWeb' : 'Could not reach the seats service');
      });
      return;
    }
    const req = e.target.closest('.req, .pg-node');
    if (req && (App.idx.byCode.has(req.dataset.course) || (App.union && App.union.has(req.dataset.course)) || courseInfo(req.dataset.course))) { openCourseDialog(req.dataset.course); return; }
    if (req && req.classList.contains('pg-node')) { toast(`${req.dataset.course} isn't in the catalog`); return; }
    if (e.target.id === 'course-add') {
      const code = e.target.dataset.code;
      if (entry(code)) removeCourse(code); else addCourse(code);
      $('#dlg-course').close();
    }
  });

  // catalog
  $('#cat-search').addEventListener('input', () => { App.catalogLimit = 80; renderCatalog(); });
  $('#cat-subject').addEventListener('change', () => { App.catalogLimit = 80; renderCatalog(); });
  $$('#cat-level button').forEach((b) => b.addEventListener('click', () => { setCatLevel(b.dataset.level); App.catalogLimit = 80; renderCatalog(); }));
  $('#cat-group').addEventListener('change', (e) => { App.catGroup = e.target.value; App.catSub = ''; App.catMinor = null; App.catalogLimit = 80; App.catOff = false; renderCatalog(); renderSubnav(); });
  $('#cat-finder').addEventListener('click', () => { setCatSettings(false); openFinder(); });
  $('#cat-head').addEventListener('click', (e) => {
    const sub = e.target.closest('[data-cat-sub]');
    if (!sub) return;
    App.catSub = sub.dataset.catSub; App.catalogLimit = 80; App.catOff = false;
    renderCatalog();
    $(`#cat-head [data-cat-sub="${sub.dataset.catSub}"]`).focus({ preventScroll: true });
  });
  $('#cat-head').addEventListener('change', (e) => {
    if (e.target.id === 'cat-program') App.catProgram = e.target.value;
    if (e.target.id === 'cat-minor') App.catMinor = e.target.value || null;
    App.catSub = ''; App.catalogLimit = 80; App.catOff = false;
    renderCatalog();
  });
  document.addEventListener('click', (e) => {
    const fav = e.target.closest('[data-fav]');
    if (!fav) return;
    toggleFav(fav.dataset.fav);
    if (store.view === 'courses' && App.catGroup === 'favs') renderCatalog();
    $$(`[data-fav="${fav.dataset.fav}"]`).forEach((b) => { b.outerHTML = favBtn(fav.dataset.fav); });
    renderSubnav();
  });
  $('#catalog').addEventListener('click', (e) => {
    if (e.target.closest('[data-fav], [data-cmp-pick]')) return;
    const minorCard = e.target.closest('[data-cat-minor]');
    if (minorCard) { App.catMinor = minorCard.dataset.catMinor; App.catSub = ''; renderCatalog(); window.scrollTo(0, 0); return; }
    if (e.target.id === 'cat-more') { App.catalogLimit += 200; renderCatalog(); return; }
    if (e.target.id === 'cat-off') { App.catOff = !App.catOff; renderCatalog(); return; }
    const link = e.target.closest('.req, .pg-node');
    if (link && link.dataset.course) {   // a prerequisite / "opens up" chip inside an expanded course
      const target = link.dataset.course;
      if (App.idx.byCode.has(target) || (App.union && App.union.has(target)) || courseInfo(target)) openCourseDialog(target);
      else toast(`${target} isn't in the catalog`);
      return;
    }
    const item = e.target.closest('.cat-item');
    if (!item) return;
    if (!e.target.closest('.cat-head, [data-act="add"]')) return;   // only the title row opens/closes; clicks inside the details leave it open
    const code = item.dataset.code;
    if (e.target.closest('[data-act="add"]')) {
      if (entry(code)) removeCourse(code); else addCourse(code);
      return;
    }
    const body = item.querySelector('.cat-body');
    const opening = !item.classList.contains('open');
    $$('#catalog .cat-item.open').forEach((x) => { x.classList.remove('open'); x.querySelector('.cat-body').innerHTML = ''; });   // one at a time
    App.catOpen = opening ? code : null;
    if (opening) {
      body.innerHTML = courseDetailHTML(App.idx.byCode.get(code));
      item.classList.add('open');
    }
  });

  $('#regdays').addEventListener('change', (e) => {
    if (e.target.id !== 'reg-program' && e.target.id !== 'reg-major2') return;
    applyRegPrograms($('#reg-program').value, $('#reg-major2').value);
  });
  $('#regdays').addEventListener('click', async (e) => {
    if (e.target.id === 'reg-backups') { openCrnDialog(); return; }
    const chip = e.target.closest('[data-crn]');
    if (!chip) return;
    const ok = await copyText(chip.dataset.crn);
    toast(ok ? `${chip.dataset.crn} copied` : 'Could not copy — select it manually', { timeout: 2200 });
  });

  $('.pane-side').addEventListener('click', (e) => {
    const row = e.target.closest('[data-event]'), preset = e.target.closest('[data-opt-preset]');
    if (row) openEventDialog(row.dataset.event);
    else if (e.target.closest('[data-new-event]')) openEventDialog(null);
    else if (preset) openOptimiser(preset.dataset.optPreset);
  });
  // the panel's sections stay folded the way you left them
  $$('.side-sec').forEach((d) => {
    d.open = !(store.prefs.folded || []).includes(d.dataset.sec);
    d.addEventListener('toggle', () => {
      const set = new Set(store.prefs.folded || []);
      if (d.open) set.delete(d.dataset.sec); else set.add(d.dataset.sec);
      store.prefs.folded = [...set];
      save();
    });
  });
  $('#dlg-event').addEventListener('click', (e) => {
    const swatch = e.target.closest('#event-colors [data-color]');
    if (swatch) {
      $$('#event-colors [data-color]').forEach((b) => b.setAttribute('aria-pressed', String(b === swatch)));
      return;
    }
    if (e.target.id === 'event-save' && saveEvent()) $('#dlg-event').close();
    if (e.target.id === 'event-delete') {
      pushUndo('event');
      tt().custom = customEvents().filter((x) => x.id !== App.editingEvent);
      save();
      render();
      $('#dlg-event').close();
      toast('Event removed', { action: 'Undo', onAction: undo });
    }
  });

  // planner
  if ($('#grades-body')) {
    $('#grades-body').addEventListener('click', onGradeClick);
    $('#grades-body').addEventListener('input', onGradeInput);
    $('#grades-body').addEventListener('change', onGradeInput);
  }
  $('#today-body').addEventListener('click', (e) => {
    const attBtn = e.target.closest('[data-att]');
    if (attBtn) { if (markAttendance(attBtn)) renderToday(); return; }
    if (e.target.id === 'today-more') { App.todayDays = (App.todayDays || 7) + 7; renderToday(); }
  });
  $('#plan-body').addEventListener('click', (e) => {
    const openReq = e.target.closest('[data-open-req]');
    if (openReq) {
      const [slot, i] = openReq.dataset.openReq.split(':');
      openRequirementsDialog(slot, Number(i));
      return;
    }
    const grad = e.target.closest('[data-grad]');
    if (grad) {
      const o = planState().grad || (planState().grad = {}), what = grad.dataset.grad;
      if (what === 'apply') { applyGrad(); return; }
      if (what === 'open') o.open = !o.open; else o.view = what;
      save(); renderPlanner();
      const same = $(`#plan-body [data-grad="${what}"]`);
      if (same) same.focus({ preventScroll: true });
      return;
    }
    const choose = e.target.closest('[data-choose]');
    if (choose) { chooseOpen(choose.dataset.choose); return; }
    const card = e.target.closest('[data-term]');
    const id = card && card.dataset.term;
    const closeOpen = e.target.closest('[data-close-open]');
    if (closeOpen && id) { planTerm(id).open.splice(Number(closeOpen.dataset.closeOpen), 1); save(); renderPlanner(); return; }
    const addButton = e.target.closest('[data-add]');
    if (addButton) { App.addingTo = addButton.dataset.add; renderPlanner(); return; }
    const pick = e.target.closest('[data-pick]');
    if (pick) { addToTerm(App.addingTo || id, pick.dataset.pick); return; }
    const remove = e.target.closest('[data-remove]');
    if (remove && id) { removeFromTerm(id, remove.dataset.remove); return; }
    const dropMinor = e.target.closest('[data-minor-remove]');
    if (dropMinor) {
      const plan = planState();
      const before = JSON.stringify(plan.minors);
      plan.minors = plan.minors.filter((m) => m.code !== dropMinor.dataset.minorRemove);
      save();
      refreshRequirements();
      toast('Minor removed', { action: 'Undo', onAction: () => { planState().minors = JSON.parse(before); save(); refreshRequirements(); } });
      return;
    }
    const dropTerm = e.target.closest('[data-drop-term]');
    if (dropTerm) {
      const plan = planState();
      const before = JSON.stringify(plan.terms);
      plan.terms = plan.terms.filter((t) => t.id !== dropTerm.dataset.dropTerm);
      save();
      renderPlanner();
      toast(`${termLabel(dropTerm.dataset.dropTerm)} removed`, {
        action: 'Undo', onAction: () => { planState().terms = JSON.parse(before); save(); renderPlanner(); },
      });
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      if (App.idx.byCode.has(open.dataset.open)) openCourseDialog(open.dataset.open);
      else toast(`${open.dataset.open} isn't offered in ${App.idx.name}`);
      return;
    }
    if (e.target.id === 'plan-add-term') { addTerm($('#new-term').value); return; }
    if (e.target.id === 'plan-import') { openImportDialog(); return; }
    if (e.target.id === 'plan-fill') { fillSuggested(); return; }
    if (e.target.id === 'plan-clear') {
      const before = JSON.stringify(planState().terms);
      planState().terms = [];
      save();
      renderPlanner();
      toast('Plan cleared', { action: 'Undo', onAction: () => { planState().terms = JSON.parse(before); save(); renderPlanner(); } });
    }
  });
  $('#plan-body').addEventListener('change', (e) => {
    if (e.target.dataset.gradSet) { (planState().grad || (planState().grad = {}))[e.target.dataset.gradSet] = e.target.value; save(); renderPlanner(); return; }
    if (e.target.id === 'plan-program') {
      planState().program = e.target.value || null;
      planState().entry = planState().terms[0] ? planState().terms[0].id : null;
      planState().regPrimary = null;
      if (planState().program2 && baseCode(planState().program2) === baseCode(planState().program)) {
        planState().program2 = null;                          // BSEE as the main programme rules out BSEE-DM
        planState().entry2 = null;
      }
      save();
      refreshRequirements();
      render();
    }
    if (e.target.id === 'plan-entry') { planState().entry = e.target.value; save(); refreshRequirements(); }
    if (e.target.id === 'plan-program2') {
      planState().program2 = e.target.value || null;
      planState().entry2 = planState().terms[0] ? planState().terms[0].id : null;
      planState().regSecond = null;
      save();
      refreshRequirements();
      render();
    }
    if (e.target.id === 'plan-entry2') { planState().entry2 = e.target.value; save(); refreshRequirements(); }
    if (e.target.id === 'plan-minor-add') {
      const plan = planState();
      const code = e.target.value;
      if (code && !plan.minors.some((m) => m.code === code)) {
        plan.minors.push({ code, entry: plan.entry || (plan.terms[0] ? plan.terms[0].id : null) });
        save();
        refreshRequirements();
      }
      return;
    }
    if (e.target.dataset.minorEntry) {
      const m = planState().minors.find((x) => x.code === e.target.dataset.minorEntry);
      if (m) { m.entry = e.target.value; save(); refreshRequirements(); }
      return;
    }
    if (e.target.id === 'plan-standing') { planState().manualStanding = e.target.value || null; save(); renderPlanner(); }
    const grade = e.target.closest('[data-grade]');
    if (grade) {
      const id = grade.closest('[data-term]').dataset.term;
      setGrade(id, grade.dataset.grade, grade.value);
    }
  });

  $('#dlg-import').addEventListener('change', (e) => {
    if (e.target.id === 'import-file' && e.target.files[0]) handleTranscriptFile(e.target.files[0]);
  });
  $('#dlg-import').addEventListener('click', (e) => {
    if (e.target.id === 'import-apply') { applyTranscript(); $('#dlg-import').close(); }
  });

  // rooms
  $('#room-search').addEventListener('input', () => renderRooms());
  $('#room-grid-wrap').addEventListener('click', (e) => {
    const w = e.target.closest('[data-room-week]');
    if (w) { App.roomWeek = w.dataset.roomWeek; renderRooms(); }
    const t = e.target.closest('[data-room-term]');
    if (t) { const room = App.room; setTerm(t.dataset.roomTerm).then(() => { App.room = room; renderRooms(); }); }
  });

  $('#room-free').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-room]');
    if (!btn) return;
    App.room = App.room === btn.dataset.room ? null : btn.dataset.room;
    renderRooms();
    if (App.room) $('#room-grid-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  let resizeTimer = null;
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    // phones fire resize when the URL bar collapses while scrolling; only a width change matters
    resizeTimer = setTimeout(() => {
      if (window.innerWidth === lastW) return;
      lastW = window.innerWidth;
      if (store.prefs.orientation === 'auto') render();
    }, 180);
  });
}

/* -------------------------------------------------------------------- boot */

/** If the page and script ever come from different deploys, say so instead of failing silently. */
window.addEventListener('error', (e) => {
  if (App.bootErrorShown || !document.body) return;
  App.bootErrorShown = true;
  console.error(e.error || e.message);
  try { toast('Part of SUMods failed to load — refresh with Cmd+Shift+R (Ctrl+F5 on Windows).', { timeout: 12000 }); } catch { /* toast not ready */ }
});

/** Around New Year (15 December – 10 January, Istanbul time) the logo's cat wears a Santa hat now and then. */
function festive() {
  const md = istanbulToday().slice(5);
  return md >= '12-15' || md <= '01-10';
}

/** Coming back to the app from the privacy or terms page (or any other page) lands where you left it. Browsers do this
 * themselves only when they kept the page in memory; otherwise the views fill in after they have tried to scroll. */
function keepPlace() {
  const KEY = 'sumods.place';
  try {
    window.addEventListener('pagehide', () => { try { sessionStorage.setItem(KEY, JSON.stringify({ view: store.view, y: Math.round(window.scrollY) })); } catch { /* private mode */ } });
    const nav = performance.getEntriesByType('navigation')[0];
    const place = nav && nav.type === 'back_forward' ? JSON.parse(sessionStorage.getItem(KEY)) : null;
    if (!place || !place.y) return;
    const events = ['wheel', 'touchstart', 'keydown', 'mousedown'], until = Date.now() + 4000;
    let on = true;
    const stop = () => { on = false; events.forEach((e) => window.removeEventListener(e, stop)); };
    events.forEach((e) => window.addEventListener(e, stop, { passive: true }));      // the reader's own scrolling wins
    const step = () => {
      if (!on) return;
      if (App.idx && store.view !== place.view) { stop(); return; }
      if (App.idx && Math.abs(window.scrollY - place.y) > 1) window.scrollTo(0, place.y);
      if (Date.now() < until) setTimeout(step, 80); else stop();
    };
    step();
  } catch { /* no storage: the top of the page is fine */ }
}

async function boot() {
  document.documentElement.classList.toggle('festive', festive());
  loadStore();
  keepPlace();
  applyTheme();
  bindEvents();
  startAlertLoop();
  try {
    App.index = await loadIndex();
  } catch (err) {
    showDataError(err);
    return;
  }
  loadPrograms().then((programs) => {
    App.programs = programs;
    refreshRequirements();
  });
  const terms = App.index.terms || [];
  if (!terms.length) { showDataError(new Error('terms.json lists no terms')); return; }
  const years = new Map();
  terms.forEach((t) => {
    const year = `${t.code.slice(0, 4)}-${Number(t.code.slice(0, 4)) + 1}`;
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(t);
  });
  $('#term-select').innerHTML = [...years.entries()].map(([year, list]) =>
    `<optgroup label="${esc(year)}">${list.map((t) => `<option value="${esc(t.code)}">${esc(t.name)}</option>`).join('')}</optgroup>`).join('');
  const hash = parseHash();
  let term = hash?.term || store.term;
  if (!terms.some((t) => t.code === term)) term = defaultTermCode(terms);
  await setTerm(term, { silent: true });
  if (!App.idx) return;
  if (hash?.kind === 'share') startPreview(hash);
  // a first visit opens on the home page (the offline bundle goes straight to the planner)
  if (hash?.kind === 'guide') { App.guide = hash.slug; setView('guides'); return; }
  setView(hash ? 'timetable' : App.firstVisit && !window.SUMODS_DATA ? 'home' : (store.view || 'timetable'));
  if (hash?.kind === 'course') openCourseBySlug(hash.slug);
}

setInterval(() => { if (store.view === 'today' && App.idx) renderToday(); }, 60000);

document.addEventListener('DOMContentLoaded', boot);
