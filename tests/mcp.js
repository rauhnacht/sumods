/* Checks mcp.php, the MCP server behind https://sumods.com/mcp:   node tests/mcp.js
 * Starts PHP's own web server on two free ports: one for the endpoint, one that serves the site for the comparison with
 * app.js. Offline: live seats are switched off and the clock is pinned. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const PORT = 8791, SITE = 8792;
const URL_ = `http://127.0.0.1:${PORT}/mcp`;
const data = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', `${name}.json`), 'utf8'));
let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`.slice(0, 600)}`); };

const post = async (body, headers = {}) => {
  const res = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
};
const V = '2026-07-28', M = 'io.modelcontextprotocol/';
const modern = (method, params = {}, over = {}) => post(
  { jsonrpc: '2.0', id: 'a', method, params: { ...params, _meta: { [`${M}protocolVersion`]: V, [`${M}clientCapabilities`]: {}, [`${M}clientInfo`]: { name: 'test', version: '1' } } } },
  { 'MCP-Protocol-Version': V, 'Mcp-Method': method, ...(params.name ? { 'Mcp-Name': params.name } : {}), ...over },
);
const raw = async (name, args) => (await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body;
const call = async (name, args) => { const b = await raw(name, args); if (!b.result || b.result.isError) throw new Error(`${name} ${JSON.stringify(args)}: ${JSON.stringify(b)}`); return JSON.parse(b.result.content[0].text); };
const fails = async (name, args) => { const b = await raw(name, args); return b.result && b.result.isError ? b.result.content[0].text : `NOT AN ERROR: ${JSON.stringify(b).slice(0, 200)}`; };

let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

async function protocol() {
  let r = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  check('handshake: answers the version the client asked for', r.status === 200 && r.body.id === 0 && r.body.result.protocolVersion === '2025-06-18' && !!r.body.result.capabilities.tools && r.body.result.serverInfo.name === 'sumods', r);
  r = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  check('handshake: offers its newest for an unknown version', r.body.result.protocolVersion === '2025-11-25', r);
  r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  check('a notification gets 202 and no body', r.status === 202 && r.body === null, r);
  r = await post({ jsonrpc: '2.0', id: 2, method: 'ping' }, { 'MCP-Protocol-Version': '2025-11-25' });
  check('ping', JSON.stringify(r.body.result) === '{}', r);
  r = await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25' });
  const names = r.body.result.tools.map((t) => t.name);
  check('eight tools, all read-only, with object schemas', names.length === 8 && r.body.result.tools.every((t) => t.annotations.readOnlyHint === true && t.inputSchema.type === 'object' && !Array.isArray(t.inputSchema.properties) && t.description.length > 30) && !('resultType' in r.body.result), names);
  // ChatGPT asks before every tool without readOnlyHint; assistants choose tools by these texts alone
  check('every tool has all four hints, and every input says what it is', r.body.result.tools.every((t) => ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].every((h) => typeof t.annotations[h] === 'boolean')
    && Object.values(t.inputSchema.properties).every((x) => x.description)), names);
  const older = await post({ jsonrpc: '2.0', id: 9, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'older', version: '1' } } });
  check('an assistant that stops at 2025-11-25 gets that version, without a sign-in', older.status === 200 && older.body.result.protocolVersion === '2025-11-25' && !older.headers.get('www-authenticate'), older);
  r = await post({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
  check('unknown method, older client: -32601', r.body.error.code === -32601 && r.status === 200, r);

  r = await modern('server/discover');
  check('2026-07-28: server/discover', r.status === 200 && r.body.id === 'a' && r.body.result.supportedVersions[0] === V && r.body.result.resultType === 'complete' && r.body.result.cacheScope === 'public' && r.body.result.ttlMs > 0 && r.body.result._meta[`${M}serverInfo`].name === 'sumods', r);
  r = await modern('tools/list');
  check('2026-07-28: tools/list is cacheable', r.body.result.tools.length === 8 && r.body.result.ttlMs > 0 && r.body.result.resultType === 'complete', r.status);
  r = await modern('tools/call', { name: 'get_term_dates', arguments: {} });
  check('2026-07-28: tools/call', r.body.result.resultType === 'complete' && r.body.result.isError === false, r);
  r = await modern('tools/call', { name: 'get_term_dates' }, { 'Mcp-Name': `=?base64?${Buffer.from('get_term_dates').toString('base64')}?=` });
  check('2026-07-28: a base64 Mcp-Name is decoded', r.status === 200, r);
  r = await modern('tools/call', { name: 'get_term_dates' }, { 'Mcp-Name': 'get_course' });
  check('2026-07-28: a wrong Mcp-Name is refused', r.status === 400 && r.body.error.code === -32020 && r.body.id === 'a', r);
  r = await modern('tools/list', {}, { 'Mcp-Method': 'tools/call' });
  check('2026-07-28: a wrong Mcp-Method is refused', r.status === 400 && r.body.error.code === -32020, r);
  r = await modern('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' });
  check('2026-07-28: header and body versions have to match', r.status === 400 && r.body.error.code === -32020, r);
  r = await post({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: { _meta: { [`${M}protocolVersion`]: '2099-01-01', [`${M}clientCapabilities`]: {} } } }, { 'MCP-Protocol-Version': '2099-01-01', 'Mcp-Method': 'tools/list' });
  check('a version from the future gets the supported list', r.status === 400 && r.body.error.code === -32022 && r.body.error.data.supported.includes(V) && r.body.error.data.requested === '2099-01-01', r);
  r = await modern('ping');
  check('2026-07-28: unknown method is 404 with -32601', r.status === 404 && r.body.error.code === -32601, r);

  r = await post('{nope');
  check('broken JSON', r.status === 400 && r.body.error.code === -32700, r);
  r = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
  check('a batch is refused', r.status === 400 && r.body.error.code === -32600, r);
  r = await post(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${'a'.repeat(70000)}"}}`);
  check('a huge request is refused', r.status === 413, r.status);
  r = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'null' });
  check('an Origin that is not a website gets 403', r.status === 403, r.status);
  r = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://claude.ai' });
  check('a website may ask', r.status === 200 && r.headers.get('access-control-allow-origin') === '*', r.status);
  let g = await fetch(URL_, { headers: { Accept: 'text/event-stream' } });
  check('GET without a browser: 405', g.status === 405 && g.headers.get('allow').includes('POST'), g.status);
  g = await fetch(URL_, { headers: { Accept: 'text/html' }, redirect: 'manual' });
  check('a person who opens the address lands on the guide', g.status === 302 && g.headers.get('location').endsWith('/guides/connect-an-assistant/') && fs.existsSync(path.join(ROOT, 'content/guides/connect-an-assistant.md')), g.status);
  const b = await raw('nope', {});
  check('unknown tool: -32602', b.error && b.error.code === -32602, b);
}

async function answers() {
  let r = await call('search_courses', { query: 'cs201' });
  check('search: a code comes first', r.courses[0].code === 'CS 201' && r.term.includes('202601'), r);
  r = await call('search_courses', { query: 'yanıkoğlu', term: 'Spring 2026-2027' });
  check('search: instructor, Turkish letters, term by name', r.found > 0 && r.courses.every((c) => /Yanıkoğlu/.test(c.instructors)) && r.term.includes('202602'), r);
  check('search: the same without Turkish letters', (await call('search_courses', { query: 'YANIKOGLU', term: 'bahar' })).found === r.found);
  r = await call('search_courses', { program: 'cs', requirement: 'core', term: 'next', limit: 50 });
  const core = data('programs/BSCS').entries['202602'].groups.find((g) => g.kind === 'core').courses;
  const spring = data('202602').courses.map((c) => c.code);
  check('search: core electives of CS are the ones on the list that run', r.found === core.filter((c) => spring.includes(c)).length && r.courses.every((c) => core.includes(c.code)), r.found);
  r = await call('get_course', { course: 'cs-412', term: '202601' });
  const sec = Object.values(r.sections).flat();
  const want = data('202601').courses.find((c) => c.code === 'CS 412').components.flatMap((k) => k.sections);
  check('course: every section, with seats, grading and exam', sec.length === want.length && sec.every((s) => s.seats && s.times) && r.final_exam && r.grading && /MATH 203/.test(r.prerequisite), r);
  check('course: one that does not run now says when it last did', await call('get_course', { course: 'CS 435', term: '202602' }).then((x) => x.offered_this_term === !!data('202602').courses.find((c) => c.code === 'CS 435')));
  check('course: an unknown code suggests others', /Similar codes: CS 4/.test(await fails('get_course', { course: 'CS 499' })), await fails('get_course', { course: 'CS 499' }));
  r = await call('read_timetable', { link: 'see https://sumods.com/#share/202601/10271.13602.99999/e=0,520,630,1,Yoga%20%C3%A7ay,Gym' });
  check('read: a share link with an own event, a clash, a missing part and a stray CRN', r.clashes.length === 2 && /Yoga çay/.test(r.clashes[0]) && r.not_in_this_term[0] === '99999' && r.parts_not_chosen[0] === 'CS 412 Recitation' && r.open_in_sumods.endsWith('Gym'), r);
  r = await call('get_exams', { courses: ['MATH 101', 'CS 201'] });
  const real = data('202601-exams').exams.filter((e) => ['MATH 101', 'CS 201'].includes(e.code));
  check('exams: right dates, long room lists cut short', r.exams.every((e) => real.some((x) => x.code === e.course && e.date.startsWith(x.date)) && e.place.length < 160) && new Set(r.exams.map((e) => e.course)).size === 2, r);
  check('exams: a term without a schedule says so', /not published/.test((await call('get_exams', { courses: ['CS 201'], term: '202602' })).note));
  r = await call('get_term_dates', {});
  check('dates: today and the week of classes', r.today === '2026-12-23 Wednesday' && r.week_of_classes_now === 13, r);
  const gone = data('202601').courses.map((c) => c.code).find((c) => !spring.includes(c));
  check('errors tell the assistant what to do', /not a time/.test(await fails('find_free_rooms', { from: 'noon' })) && /Available/.test(await fails('get_course', { course: 'CS 201', term: '199901' }))
    && /not a day/.test(await fails('plan_timetable', { courses: ['CS 201'], free_days: ['Funday'] })) && /could be several/.test(await fails('get_degree_requirements', { program: 'engineering' })) && /Unknown argument/.test(await fails('get_course', { code: 'CS 201' }))
    && /not offered/.test(await fails('plan_timetable', { courses: [gone], term: '202602' })), gone);
  const odd = [['get_course', { course: ['x'] }], ['get_course', {}], ['plan_timetable', { courses: 5 }], ['plan_timetable', { courses: ['CS 201'], busy: 'x', options: 99 }], ['find_free_rooms', { date: '2026-02-31' }], ['find_free_rooms', { building: '../..' }], ['read_timetable', { crns: ['../../x', 1] }],
    ['search_courses', { query: '((((', limit: -4 }], ['search_courses', { query: '../202601' }], ['get_degree_requirements', { program: '../index' }], ['get_term_dates', { term: '../../config' }], ['get_term_dates', { term: '201801' }], ['read_timetable', { link: '#share/202601/1.2/e=9,a,b~,,,,' }]];
  const codes = await Promise.all(odd.map(async ([n, a]) => { const b = await raw(n, a); return b.result ? 'ok' : `${n} ${JSON.stringify(a)} ${JSON.stringify(b.error)}`; }));
  check('odd arguments never break it', codes.every((c) => c === 'ok'), codes.filter((c) => c !== 'ok'));
}

/** Random course sets: the options have to be complete and honest, and clash-free whenever a clash-free choice exists. */
async function timetables() {
  const bad = []; let sets = 0, free = 0;
  const jobs = [];
  for (const term of ['202601', '202602']) {
    const T = data(term);
    const pool = T.courses.filter((c) => c.level === 'UG' && c.components.every((k) => k.sections.every((s) => s.meetings.length)));
    const byCrn = new Map(T.courses.flatMap((c) => c.components.flatMap((k) => k.sections.map((s) => [s.crn, { c, k, s }]))));
    for (let i = 0; i < 60; i += 1) {
      const pick = [...new Set(Array.from({ length: 2 + rnd(4) }, () => pool[rnd(pool.length)]))];
      jobs.push(async () => {
        const r = await call('plan_timetable', { courses: pick.map((c) => c.code), term, options: 2, avoid_full: false });
        const tag = `${term} ${pick.map((c) => c.code)}`;
        // every full choice of sections, stopping at the first without a clash; lettered groups follow their lecture
        const lists = pick.flatMap((c) => c.components.map((k) => ({ c, k })));
        let budget = 200000;
        const search = (n, got) => {
          if (n === lists.length) return true;
          const { c, k } = lists[n];
          const lec = got.find((g) => g.c === c && g.k.type === '');
          const letters = new Set(c.components.filter((x) => x.type === '').flatMap((x) => x.sections.map((s) => s.group.toUpperCase())));
          const letter = (s) => { const m = /^([A-Za-z]+)\d+$/.exec(s.group); return m && letters.has(m[1].toUpperCase()) ? m[1].toUpperCase() : null; };
          let opts = k.sections;
          if (k.type !== '' && lec) { const fit = opts.filter((s) => !letter(s) || letter(s) === lec.s.group.toUpperCase()); if (fit.length) opts = fit; }
          return opts.some((s) => (budget -= 1) > 0 && !got.some((g) => g.s.meetings.some((a) => s.meetings.some((b) => a[0] === b[0] && a[1] < b[2] && b[1] < a[2]))) && search(n + 1, [...got, { c, k, s }]));
        };
        const possible = search(0, []);
        sets += 1; if (possible) free += 1;
        if (!r.options.length) bad.push(`${tag}: no option`);
        if (budget > 0 && possible !== (r.options[0].clashes.length === 0)) bad.push(`${tag}: clash-free ${possible}, answer has ${r.options[0].clashes.length} clashes`);
        for (const o of r.options) {
          const secs = o.sections.map((x) => byCrn.get(x.crn));
          if (secs.length !== lists.length || !lists.every(({ c, k }) => secs.some((x) => x.c === c && x.k === k))) bad.push(`${tag}: parts missing`);
          const pairs = secs.flatMap((a, x) => secs.slice(x + 1).flatMap((b) => a.s.meetings.flatMap((m) => b.s.meetings.filter((n) => m[0] === n[0] && m[1] < n[2] && n[1] < m[2])))).length;
          if (pairs !== o.clashes.length) bad.push(`${tag}: ${pairs} clashes, says ${o.clashes.length}`);
          if (Object.values(o.week).flat().length !== secs.reduce((n, x) => n + x.s.meetings.length, 0)) bad.push(`${tag}: week incomplete`);
          if (o.open_in_sumods !== `https://sumods.com/#share/${term}/${o.sections.map((x) => x.crn).join('.')}`) bad.push(`${tag}: link`);
        }
      });
    }
  }
  for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8).map((j) => j()));
  check(`timetables: ${sets} random course sets, ${free} of them possible without a clash`, bad.length === 0, bad.slice(0, 5));

  const r = await call('plan_timetable', { courses: ['CS 201', 'MATH 203'], free_days: ['cuma'], earliest: '09:40', busy: [{ day: 'Monday', from: '13:00', to: '15:00', what: 'Work' }] });
  const met = (o) => !o.wishes_not_met && !o.week.Friday && Object.values(o.week).flat().every((x) => mins(x) >= 580);
  check('timetables: wishes are kept, or the answer says which were not', r.options.every((o) => met(o) || o.wishes_not_met) && r.options.every((o) => /Work/.test((o.week.Monday || []).join())), r.options.map((o) => [o.wishes_not_met, o.week]));
  const k = await call('plan_timetable', { courses: ['MATH 203'], keep_crns: ['10192'] });
  check('timetables: a section to keep stays', k.options.every((o) => o.sections.some((s) => s.crn === '10192')), k);
}

/** Free rooms against a separate count of what is on, minute by minute. */
async function rooms() {
  const T = data('202601'), bk = data('bookings'), exams = data('202601-exams').exams;
  const canon = (x) => x.trim().replace(/^Altunizade Campus\s+/, 'ALT ').replace(/^Art and Research Center\s+/, 'SUSAM ');
  const names = (x) => (x || '').split(/\s+\/\s+|,\s*/).filter(Boolean).map(canon);
  const day = { '2026-12-23': [2], '2026-12-26': [4, 5], '2026-12-28': [0], '2026-12-31': [3], '2027-01-01': [], '2027-01-09': [] };
  const breaks = data('no-classes'), codeOf = Object.fromEntries(T.courses.flatMap((c) => c.components.flatMap((k) => k.sections.map((s) => [s.crn, c.code]))));
  const bad = []; let free = 0, asked = 0;
  for (const [date, classes] of Object.entries(day)) {
    const dow = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
    const pause = (code) => breaks.some((x) => (code || '').startsWith(x.codes) && date >= x.from && date <= x.to);
    const dated = bk.bookings.filter((b) => /^\d/.test(b.id));
    const held = (room, crn, m) => { const all = date <= bk.to ? dated.filter((b) => canon(b.room) === room) : []; return !all.length || all.some((b) => b.id === String(crn) && b.days.includes(m[0]) && b.start === m[1] && b.from <= date && date <= b.to); };
    const busy = (room, from, to) => T.courses.some((c) => !pause(c.code) && c.components.some((k) => k.sections.some((s) => s.meetings.some((m) => classes.includes(m[0]) && m[1] < to && from < m[2] && names(T.places[m[3]]).includes(room) && held(room, s.crn, m)))))
      || bk.bookings.some((b) => canon(b.room) === room && !(/^\d/.test(b.id) && (date === '2027-01-01' || pause(codeOf[b.id]))) && b.from <= date && date <= b.to && b.days.includes(dow) && b.start < to && from < b.end)
      || exams.some((e) => e.date === date && e.start < to && from < e.end && names(e.place).includes(room));
    for (const [a, b] of [['08:40', '10:30'], ['13:00', '14:00'], ['17:40', '19:30']]) {
      const r = await call('find_free_rooms', { date, from: a, to: b });
      const got = new Set(r.rooms.map((x) => x.room)); asked += 1; free += got.size;
      got.forEach((x) => { if (busy(x, mins(a), mins(b))) bad.push(`${date} ${a}: ${x} is in use`); });
      r.rooms.filter((x) => /^\d/.test(x.free_until)).forEach((x) => { if (busy(x.room, mins(a), mins(x.free_until)) || !busy(x.room, mins(x.free_until), mins(x.free_until) + 1)) bad.push(`${date} ${x.room} free until ${x.free_until}`); });
      if (r.free_rooms <= 60) Object.keys(bk.rooms).filter((x) => /^(FASS|FMAN|SL) /.test(x) && !(/^FASS/.test(x) && ['Laboratory', 'Studio Room', ''].includes(bk.rooms[x].cat)) && !got.has(x) && !busy(x, mins(a), mins(b))).forEach((x) => bad.push(`${date} ${a}: ${x} is free but not listed`));
    }
  }
  check(`rooms: ${asked} questions, ${free} free rooms named`, bad.length === 0 && free > 100, bad.slice(0, 5));
  const sl = await call('find_free_rooms', { building: 'SL', date: '2026-12-29', from: '15:00' }), slBefore = await call('find_free_rooms', { building: 'SL', date: '2026-12-22', from: '15:00' });
  check('rooms: SL is free in a week without preparatory classes, and in use in one with them', sl.rooms.some((r) => r.room === 'SL G038') && /no classes/.test(sl.day_note) && slBefore.free_rooms < sl.free_rooms, [sl.free_rooms, slBefore.free_rooms, sl.day_note]);
  const fassRooms = (await call('find_free_rooms', { building: 'FASS', from: '06:00', to: '06:30' })).rooms.map((r) => r.room);
  check('free rooms: only the classrooms in FASS', fassRooms.includes('FASS 1101') && !fassRooms.includes('FASS G030') && !fassRooms.includes('FASS 1077'), fassRooms);
  const text = JSON.stringify(await Promise.all(Object.keys(day).map((date) => call('find_free_rooms', { date, from: '09:00', to: '10:00' }))));
  check('rooms: never who booked a room, or what for', Object.values(bk.events).every((e) => (!e.by || !text.includes(e.by)) && (!e.title || e.title.length < 8 || bk.rooms[e.title] || !text.includes(e.title))));
}

/** Degree requirements have to be the ones the site shows, corrections included. */
async function degrees(page) {
  const site = await page.evaluate(async () => {
    const out = [];
    for (const p of App.programs) {
      for (const entry of [...new Set([p.entries[0], '202501', '202402', '202301'])].filter((e) => p.entries.includes(e))) {
        const file = await programFile(p.code);
        const e = resolveEntry(file.entries, entry);
        if (!e) continue;
        const r = applyOverrides(e, p.code, entry, await loadOverrides());
        out.push([p.code, entry, r.groups.map((g) => [g.name, (g.courses || []).map((s) => [].concat(s).join(' or ')).join(', '), (g.rules || []).map((x) => x.label).join('|')]), [...new Set(r.notes || [])].sort().join('|')]);
      }
    }
    return out;
  });
  const bad = [];
  await Promise.all(site.map(async ([code, entry, groups, notes]) => {
    const r = await call('get_degree_requirements', { program: code, entry_term: entry });
    if ((r.notes || []).slice().sort().join('|') !== notes) bad.push(`${code} ${entry} notes: ${(r.notes || []).join('|')} / ${notes}`);
    groups.forEach(([name, courses, rules], i) => {
      const g = r.requirements[i];
      if (g.name !== name || (g.courses !== undefined && g.courses !== courses) || (g.courses === undefined && courses && !g.course_count) || (g.rules || []).join('|') !== rules) bad.push(`${code} ${entry} ${name}: ${(g.rules || []).join('|')} / ${rules}`);
    });
  }));
  check(`degrees: ${site.length} programmes and entry terms match the site`, bad.length === 0 && site.length > 80, bad.slice(0, 4));
  const r = await call('get_degree_requirements', { program: 'Computer Science and Engineering', track: 'fast' });
  check('degrees: a recommended plan by track, with its source', /fast/i.test(r.recommended_plan.track) && /^https:\/\/cs\.sabanciuniv\.edu/.test(r.recommended_plan.published_by) && Object.keys(r.recommended_plan.semesters).length >= 8, r.recommended_plan);
}

(async () => {
  const env = { ...process.env, SUMODS_OFFLINE: '1', SUMODS_NOW: '2026-12-23 11:00', PHP_CLI_SERVER_WORKERS: '6' };
  let log = '';
  const servers = [spawn('php', ['-S', `127.0.0.1:${PORT}`, 'mcp.php'], { cwd: ROOT, env }), spawn('php', ['-S', `127.0.0.1:${SITE}`], { cwd: ROOT, env })];
  servers[0].stderr.on('data', (d) => { log += d; });
  const browser = await chromium.launch();
  try {
    for (let i = 0; i < 50; i += 1) { try { await fetch(URL_); await fetch(`http://127.0.0.1:${SITE}/index.html`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${SITE}/index.html`);
    await page.waitForFunction(() => typeof App !== 'undefined' && App.idx && (App.programs || []).length);
    await protocol();
    await answers();
    await timetables();
    await rooms();
    await degrees(page);
    const errors = log.split('\n').filter((l) => /mcp\.php: /.test(l));
    check('no internal errors', errors.length === 0, errors.slice(0, 5));
  } finally {
    await browser.close();
    servers.forEach((s) => s.kill());
  }
  console.log(failures ? `mcp: ${failures} FAILURES` : 'mcp: all checks passed');
  process.exit(failures ? 1 : 0);
})();
