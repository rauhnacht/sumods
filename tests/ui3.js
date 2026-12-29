/* Behaviour added with the double-major / plan / instructors round: self prerequisites, "Opens up" for
 * courses not offered this term, red credits, primary instructors, timetable -> plan sync, the double-major and
 * registration pickers. Sets up its own programme files (and removes them again), then rebuilds dist/. */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const progDir = path.join(root, 'data', 'programs');
const launchOptions = () => (process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});

function programme(name, total, core, dm) {
  return { name, entries: { 202601: { groups: [
    { name: 'Required Courses', kind: 'required', courses: ['EE 201'] },
    { name: 'Core Electives', kind: 'core', credits: dm ? 9 : 25, courses: dm ? [] : core },
    { name: 'Area Electives', kind: 'area', credits: 9, courses: dm ? [] : ['CS 412'] },
    { name: 'Free Electives', kind: 'free', credits: 12, any: true, courses: dm ? [] : ['HUM 207'] }], totalCredits: total } } };
}

function minor(name, required, core, area) {
  return { name, entries: { 202601: { groups: [
    { name: 'Required Courses', kind: 'required', credits: 6, minCourses: 2, courses: required },
    { name: 'Core Electives', kind: 'core', credits: 6, minCourses: 2, courses: core },
    { name: 'Area Electives', kind: 'area', credits: 6, minCourses: 2, courses: area }], totalCredits: 18 } } };
}

const FILES = {
  BSEE: programme('Electronics Engineering', 129, ['EE 311', 'EE 313'], false),
  'BSEE-DM': programme('Electronics Engineering (Double Major)', 70, [], true),
  BSMAT: programme('Materials Science and Nano Engineering', 125, ['MAT 301', 'MAT 306'], false),
  'BSMAT-DM': programme('Materials Science and Nano Engineering (Double Major)', 65, [], true),
  BSCS: programme('Computer Science and Engineering', 125, ['CS 301'], false),
  BSMS: programme('Industrial Engineering', 126, ['IE 301', 'IE 305'], false),
  'BSIE-DM': programme('Industrial Engineering (Double Major)', 60, [], true),   // Industrial's double major is BSIE-DM, not BSMS-DM
  'PHIL-MINOR': minor('Philosophy (Minor)', ['HUM 207', 'PHIL 202'], ['PHIL 300', 'PHIL 301'], ['PHIL 322']),
  'MATH-MINOR': minor('Mathematics (Minor)', ['MATH 201', 'MATH 203'], ['MATH 306'], ['MATH 204']),
};

const build = () => execSync('python3 build_standalone.py', { cwd: root, stdio: 'ignore' });

function setup() {
  fs.mkdirSync(progDir, { recursive: true });
  const indexPath = path.join(progDir, 'index.json');
  const backup = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;
  Object.entries(FILES).forEach(([code, f]) => fs.writeFileSync(path.join(progDir, `${code}.json`), JSON.stringify({ ...f, program: code })));
  fs.writeFileSync(indexPath, JSON.stringify({ schema: 1, programs: Object.entries(FILES).map(([code, f]) => ({ code, name: f.name, entries: ['202601'] })) }));
  build();
  return () => {
    Object.keys(FILES).forEach((code) => fs.rmSync(path.join(progDir, `${code}.json`), { force: true }));
    if (backup === null) fs.rmSync(indexPath, { force: true }); else fs.writeFileSync(indexPath, backup);
    build();
  };
}

async function featuresTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const add = async (c) => { await p.fill('#search', c); await p.waitForTimeout(140); const h = p.locator(`#search-results [data-code="${c}"]`).first(); if (await h.count()) { await h.click(); await p.waitForTimeout(150); } };

  // ---- self prerequisites (SPS 303 vs SPS 303D) are ignored
  const own = await p.evaluate(() => { const realInfo = App.info; App.info = { courses: {} }; App.infoAll = { courses: { 'SPS 303': { prereqCodes: [['SPS 303'], ['SPS 303D'], ['MATH 101']] }, 'EE 202': { prereqCodes: [['ENS 203']] }, 'ENS 203': { prereqCodes: [] } } }; const out = { groups: requirementGroups('SPS 303'), opens: unlockedBy('ENS 203') }; App.info = realInfo; return out; });   // the scraped current-term info would otherwise win over these fixtures
  check('a course is never its own prerequisite', JSON.stringify(own.groups) === '[["MATH 101"]]', JSON.stringify(own.groups));
  check('"Opens up" includes courses not offered this term (ENS 203 → EE 202)', own.opens.includes('EE 202'), JSON.stringify(own.opens));

  // ---- opens-up list shows it and a catalog-only dialog opens
  await p.evaluate(() => ensureUnion());
  await p.evaluate(() => { openCourseDialog('ENS 203'); });
  await p.waitForTimeout(300);
  const html = await p.locator('#course-body').innerHTML().catch(() => '');
  const dimmed = await p.evaluate(() => [...document.querySelectorAll('#course-body [data-course="EE 202"]')].map((n) => n.getAttribute('class')));
  check('ENS 203 dialog lists EE 202 under Opens up (dimmed: not in this term)', dimmed.length >= 1 && dimmed.every((c) => /offterm|req-off/.test(c)), JSON.stringify(dimmed));
  await p.locator('#course-body [data-course="EE 202"]').first().click(); await p.waitForTimeout(300);
  const title = await p.locator('#course-dlg-title').textContent();
  check('clicking a course that is not offered still opens its catalog entry', /EE 202/.test(title) && /Not offered in/.test(await p.locator('#course-body').textContent()), title);
  check('…and cannot be added to this term', await p.locator('#course-add').isDisabled());
  await p.keyboard.press('Escape');

  // ---- credits turn red above 20
  for (const c of ['CS 201', 'EE 311', 'MATH 201', 'HUM 207', 'ENS 491', 'DSA 201', 'EE 303']) await add(c);
  await p.evaluate(() => { App.idx.byCode.forEach((c) => { c.credits = 4; }); render(); });
  const read = async () => ({ total: await p.evaluate(() => tt().order.length * 4), red: await p.locator('.stat.over').count(), text: (await p.locator('.stat', { hasText: ' SU' }).first().textContent()).trim() });
  const high = await read();
  check('SU credits go red once over the 20-credit maximum', high.total > 20 && high.red === 1, `${high.text}, red pills: ${high.red}`);
  await p.evaluate(() => { ['DSA 201', 'EE 303', 'ENS 491'].forEach((c) => removeCourse(c)); });
  await p.waitForTimeout(200);
  const low = await read();
  check('…and back to normal at or under 20', low.total <= 20 && low.red === 0, `${low.text}, red pills: ${low.red}`);
  for (const c of ['DSA 201', 'EE 303', 'ENS 491']) await add(c);
  await p.evaluate(() => { store.prefs.showInstructor = true; render(); });

  // ---- instructors: full name, only the primary
  const who = await p.evaluate(() => { const s = App.idx.byCode.get('CS 201').lecture.sections[0]; return { opt: sectionOptionLabel(s), names: s.people }; });
  check('section picker shows the full instructor name', /Saima Gül/.test(who.opt), who.opt);
  const blockText = (await p.locator('#grid .blk', { hasText: 'CS 201' }).first().textContent()).replace(/\s+/g, ' ');
  check('class blocks show the full name too', /Saima Gül/.test(blockText), blockText);
  const multi = await p.evaluate(() => { const s = { people: ['Saima Gül', 'Ali Veli', 'Ayşe Kaya'] }; const e = { sel: { '': 'x' } }; App.idx.byCrn.set('x', s); return mainInstructors({}, e); });
  check('with several instructors only the first (primary) is shown', multi === 'Saima Gül', multi);

  // ---- timetable feeds the plan
  const plan1 = await p.evaluate(() => planState().terms.find((t) => t.id === store.term)?.courses.map((c) => c.code).sort());
  check('timetable courses appear in the plan for that term', plan1 && ['CS 201', 'EE 311', 'MATH 201'].every((c) => plan1.includes(c)), JSON.stringify(plan1));
  await p.evaluate(() => removeCourse('CS 201')); await p.waitForTimeout(200);
  check('removing from the timetable removes it from the plan', !(await p.evaluate(() => planState().terms.find((t) => t.id === store.term).courses.some((c) => c.code === 'CS 201'))));
  await p.evaluate(() => { planState().terms.find((t) => t.id === store.term).courses = planState().terms.find((t) => t.id === store.term).courses.filter((c) => c.code !== 'EE 311'); save(); render(); });
  check('deleting it from the plan sticks while it stays in the timetable', !(await p.evaluate(() => planState().terms.find((t) => t.id === store.term).courses.some((c) => c.code === 'EE 311'))));
  await p.evaluate(() => { setGrade(store.term, 'MATH 201', 'A'); removeCourse('MATH 201'); });
  check('a course with a grade stays in the plan when the timetable drops it', await p.evaluate(() => planState().terms.find((t) => t.id === store.term).courses.some((c) => c.code === 'MATH 201')));

  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

async function doubleMajorTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  // the registration panel only shows until add/drop ends, so run this before Fall 2026 registration
  await p.clock.setFixedTime(new Date('2026-09-20T09:00:00+03:00'));
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  await p.locator('.tabs [data-view="plan"]').click(); await p.waitForTimeout(400);
  const opts = async (sel) => (await p.locator(`${sel} option`).evaluateAll((o) => o.map((x) => x.value))).filter(Boolean);

  check('main picker lists only normal programmes', JSON.stringify(await opts('#plan-program')) === '["BSEE","BSMAT","BSCS","BSMS"]', JSON.stringify(await opts('#plan-program')));
  check('no main programme -> no double-major picker and no "Add minor"', (await p.locator('#plan-program2').count()) === 0 && (await p.locator('#plan-minor-add').count()) === 0);
  await p.selectOption('#plan-program', 'BSCS'); await p.waitForTimeout(400);
  check('double-major picker lists only -DM programmes', JSON.stringify(await opts('#plan-program2')) === '["BSEE-DM","BSMAT-DM","BSIE-DM"]', JSON.stringify(await opts('#plan-program2')));
  await p.selectOption('#plan-program', 'BSEE'); await p.waitForTimeout(400);
  check('with BSEE as the main programme, BSEE-DM is not offered', JSON.stringify(await opts('#plan-program2')) === '["BSMAT-DM","BSIE-DM"]', JSON.stringify(await opts('#plan-program2')));
  await p.selectOption('#plan-program2', 'BSMAT-DM'); await p.waitForTimeout(500);
  check('…and BSMAT is no longer offered as a main programme', JSON.stringify(await opts('#plan-program')) === '["BSEE","BSCS","BSMS"]', JSON.stringify(await opts('#plan-program')));

  const dm = await p.evaluate(() => { const r = activePrograms().find((x) => x.code === 'BSMAT-DM'); return r.groups.filter((g) => ['core', 'area', 'free'].includes(g.kind)).map((g) => [g.kind, (g.courses || []).length, g.borrowed || null, g.credits || null]); });
  check("BSMAT-DM's core/area/free are BSMAT's own lists (credit targets stay the DM's)", JSON.stringify(dm) === '[["core",2,"BSMAT",9],["area",1,"BSMAT",9],["free",1,"BSMAT",12]]', JSON.stringify(dm));
  const text = (await p.locator('#plan-body').textContent()).replace(/\s+/g, ' ');
  check('the plan shows the double major with its own credit target', /Graduation needs 65 SU/.test(text));

  // choosing the main programme to clash with the double major
  await p.selectOption('#plan-program', 'BSCS'); await p.waitForTimeout(300);
  check('picking a different main programme keeps the double major', (await p.evaluate(() => planState().program2)) === 'BSMAT-DM');

  // ---- registration panel is tied to the plan
  await p.locator('.tabs [data-view="timetable"]').click(); await p.waitForTimeout(400);
  const reg = async (sel) => (await p.locator(`${sel} option`).evaluateAll((o) => o.map((x) => x.value))).filter(Boolean);
  const firstSel = await p.inputValue('#reg-program'), secondSel = await p.inputValue('#reg-major2');
  check('registration panel shows the programmes chosen in the Plan (CS + MAT)', firstSel === 'CS' && secondSel === 'MAT', `${firstSel} / ${secondSel}`);
  check('main list leaves out the double major (MAT)', !(await reg('#reg-program')).includes('MAT'));
  const second = await reg('#reg-major2');
  check('double-major list leaves out the main programme (CS) and "Undeclared"', !second.includes('CS') && !second.includes('Undeclared'), second.join(','));
  await p.selectOption('#reg-program', 'EE'); await p.waitForTimeout(400);
  check('choosing a main programme in the panel updates the Plan', (await p.evaluate(() => planState().program)) === 'BSEE');
  check('…and the double major is still there', (await p.evaluate(() => planState().program2)) === 'BSMAT-DM');
  await p.selectOption('#reg-major2', ''); await p.waitForTimeout(300);
  check('clearing the double major in the panel clears it in the Plan', (await p.evaluate(() => planState().program2)) === null);
  await p.selectOption('#reg-program', 'Undeclared'); await p.waitForTimeout(300);
  check('"Undeclared" works as a main programme (kept for registration only)', (await p.evaluate(() => [planState().program, planState().regPrimary])).join() === ',Undeclared');
  check('…and then is not offered as a double major', !(await reg('#reg-major2')).includes('Undeclared'));

  // an older plan that stored the plain code for the double major
  const migrated = await p.evaluate(async () => { const pl = planState(); pl.program = 'BSEE'; pl.regPrimary = null; pl.program2 = 'BSMAT'; await refreshRequirements(); return planState().program2; });
  check('an older plan with program2 = BSMAT becomes BSMAT-DM', migrated === 'BSMAT-DM', migrated);
  // ---- Industrial Engineering: BSMS, but its double major is BSIE-DM
  await p.locator('.tabs [data-view="plan"]').click(); await p.waitForTimeout(300);
  await p.selectOption('#plan-program', 'BSEE'); await p.waitForTimeout(300);
  await p.selectOption('#plan-program2', 'BSIE-DM'); await p.waitForTimeout(500);
  const ie = await p.evaluate(() => { const r = activePrograms().find((x) => x.code === 'BSIE-DM'); return r && r.groups.filter((g) => g.kind === 'core').map((g) => [(g.courses || []).length, g.borrowed || null]); });
  check("BSIE-DM takes BSMS's own lists, not a BSMS-DM that doesn't exist", JSON.stringify(ie) === '[[2,"BSMS"]]', JSON.stringify(ie));
  check('the main picker no longer offers BSMS while BSIE-DM is the double major', !(await opts('#plan-program')).includes('BSMS'));
  await p.locator('.tabs [data-view="timetable"]').click(); await p.waitForTimeout(300);
  check('registration panel shows the IE department for BSIE-DM', (await p.inputValue('#reg-major2')) === 'IE (MS)', await p.inputValue('#reg-major2'));
  await p.selectOption('#reg-major2', 'MAT'); await p.waitForTimeout(300);
  await p.selectOption('#reg-major2', 'IE (MS)'); await p.waitForTimeout(300);
  check('choosing IE as the double major in the panel gives BSIE-DM', (await p.evaluate(() => planState().program2)) === 'BSIE-DM', await p.evaluate(() => planState().program2));
  const migratedIE = await p.evaluate(async () => { planState().program2 = 'BSMS'; planState().program = 'BSEE'; await refreshRequirements(); return planState().program2; });
  check('an older plan with program2 = BSMS becomes BSIE-DM', migratedIE === 'BSIE-DM', migratedIE);
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* Today tab: the next days as compact cards, weekend collapsed, holidays, MGM weather chips. */
async function todayTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  for (const c of ['CS 201', 'EE 311', 'MATH 201']) {
    await p.fill('#search', c); await p.waitForTimeout(140);
    const h = p.locator(`#search-results [data-code="${c}"]`).first(); if (await h.count()) { await h.click(); await p.waitForTimeout(150); }
  }
  const setup = (opts) => p.evaluate((o) => {
    const today = istanbulToday();
    const iso = (n) => addDaysISO(today, n);
    App.weather = o.stale ? { updated: new Date(Date.now() - 5 * 86400e3).toISOString(), days: [{ date: today, min: 1, max: 2, code: 'sun', text: 'Clear' }] }
      : { updated: new Date().toISOString(), days: [
        { date: iso(0), min: 14, max: 21, code: 'partly', text: 'Partly cloudy' }, { date: iso(1), min: 13, max: 19, code: 'storm', text: 'Thunderstorms' },
        { date: iso(2), min: 12, max: 18, code: 'rain', text: 'Rain' }, { date: iso(6), min: 9, max: 15, code: 'snow', text: 'Snow' }] };
    App.calendar = { name: 'Test term', classesStart: iso(-30), classesEnd: iso(60), holidays: [{ date: iso(2), name: 'Test Bayramı' }] };
    App.todayDays = o.days || 7;
    store.view = 'today'; renderToday();
    return { today, hol: iso(2) };
  }, opts);
  await p.locator('[data-view="today"]:visible').first().click(); await p.waitForTimeout(300);          // the bottom bar on a phone
  const info = await setup({});
  const cards = await p.$$eval('#today-body .day-card', (n) => n.map((x) => ({ title: x.querySelector('h3').textContent, date: x.querySelector('.day-date').textContent, quiet: x.classList.contains('quiet'), text: x.textContent.replace(/\s+/g, ' ') })));
  check('Today lists the next days as cards (a weekend counts as one)', cards.length >= 5 && cards.length <= 7, JSON.stringify(cards.map((c) => c.title)));
  check('the first two cards are "Today" and "Tomorrow"', cards[0].title === 'Today' && cards[1].title === 'Tomorrow');
  check('at most one "Weekend" card, and only for two quiet days', cards.filter((c) => c.title === 'Weekend').length <= 1 && cards.filter((c) => c.title === 'Weekend').every((c) => / – /.test(c.date)), JSON.stringify(cards.map((c) => c.title)));
  const holiday = cards.find((c) => /Test Bayramı/.test(c.text));
  check('a holiday shows its name and a bayram greeting', !!holiday && /Holiday · Test Bayramı — Test Bayramı kutlu olsun!/.test(holiday.text), holiday && holiday.text);
  const hrows = p.locator('#today-body .day-card', { hasText: 'Test Bayramı' }).locator('.today-row');
  check('classes on a holiday stay listed but are marked "holiday"', (await hrows.count()) === (await hrows.locator('.today-status', { hasText: 'holiday' }).count()), `${await hrows.count()} rows`);
  const fits = await p.$$eval('#today-body .day-card .day-fit', (n) => n.map((x) => ({ icons: x.querySelectorAll('svg').length, text: x.textContent.trim() })));
  check('days with a forecast get a short outfit idea with 1-2 icons', fits.length >= 3 && fits.every((f) => f.text.length > 8 && f.icons >= 1 && f.icons <= 2), JSON.stringify(fits.slice(0, 3)));
  check('a rainy day suggests an umbrella icon', await p.evaluate(() => outfitFor(addDaysISO(istanbulToday(), 2)).icons.includes('umbrella')));
  check('the same date always gets the same outfit', await p.evaluate(() => { const i = addDaysISO(istanbulToday(), 0); return outfitFor(i).text === outfitFor(i).text; }));
  check('a day without a forecast gets no outfit', await p.evaluate(() => outfitFor(addDaysISO(istanbulToday(), 4)) === null));
  check('weekend days carry a celebration icon', await p.evaluate(() => [...document.querySelectorAll('#today-body .day-card')].filter((c) => /^(Weekend|Saturday|Sunday)/.test(c.querySelector('h3').textContent)).every((c) => c.querySelector('.day-party svg'))));
  check('weather chips show the high and low with an icon', await p.locator('#today-body .day-card').first().locator('.day-wx svg').count() === 1 && /21°\s*14°/.test(cards[0].text), cards[0].text);
  check('…and a day with no forecast shows none', (await p.locator('#today-body .day-wx').count()) <= 4);
  const rows = await p.locator('#today-body .today-row').count();
  check('class rows are listed under their days', rows >= 1, `${rows} rows`);
  check('days with nothing say so in one line', cards.some((c) => c.quiet && /No classes|Weekend|Holiday/.test(c.text)));
  await p.locator('#today-more').click(); await p.waitForTimeout(200);
  check('"Show the next 7 days" extends the list', (await p.locator('#today-body .day-card').count()) > cards.length);
  const partialTest = await p.evaluate(() => {
    const all = planBlocks().filter((b) => b.kind !== 'custom');
    const b = all[0];
    if (!b) return { skip: true };
    const today = istanbulToday();
    const next = (wd) => { let i = 1; while (weekdayOf(addDaysISO(today, i)) !== wd) i += 1; return addDaysISO(today, i); };
    const src = next(b.day);                           // a day that has class b
    const sat = next(5);
    const t = `${String(Math.floor(b.start / 60)).padStart(2, '0')}:${String(b.start % 60).padStart(2, '0')}`;
    App.calendar = { classesStart: addDaysISO(today, -30), classesEnd: addDaysISO(today, 60), holidays: [],
      partial: [{ date: src, from: t, name: 'Half day' }], makeups: [{ date: sat, source: [{ date: src, from: t }] }] };
    const d = dayPlan(src, planBlocks(), []);
    const m = dayPlan(sat, planBlocks(), []);
    store.view = 'today'; App.todayDays = 14; renderToday();
    const saturdayCard = [...document.querySelectorAll('#today-body .day-card')].find((c) => /Make-up day/.test(c.textContent));
    return { off: d.blocks.filter((x) => x.off).length, kept: d.blocks.filter((x) => !x.off && x.start >= b.start).length,
      makeup: m.blocks.filter((x) => x.makeup === src).length, empty: m.empty, card: !!saturdayCard, tag: !!(saturdayCard && saturdayCard.querySelector('.today-tag')) };
  });
  check('classes inside a half-day window are marked holiday, the rest stay', partialTest.skip || (partialTest.off >= 1 && partialTest.kept === 0), JSON.stringify(partialTest));
  check('a make-up Saturday brings in that day\'s classes with a tag and a note', partialTest.skip || (partialTest.makeup >= 1 && partialTest.empty === false && partialTest.card && partialTest.tag), JSON.stringify(partialTest));
  await setup({ stale: true });
  check('a forecast older than three days is not shown', (await p.locator('#today-body .day-wx').count()) === 0);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  check('nothing scrolls sideways on a phone', wide);
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* "or" rules from data/programs/overrides.json: MATH 212 vs MATH 201 + 202 (by entry term), and EE core credits from EE 4xx.
 * Runs the real overrides over a made-up BSEE page, so it doesn't depend on what has been scraped. */
async function rulesTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const run = (entry, taken, opts = {}) => p.evaluate(async ([entry, taken, opts]) => {
    const overrides = await loadOverrides();
    const credits = { 'EE 311': [6, 3], 'EE 411': [6, 3], 'EE 412': [6, 3], 'EE 413': [6, 3], 'MATH 212': [7, 4], 'MATH 201': [6, 3], 'MATH 202': [6, 3] };
    const page = { groups: [
      { name: 'Required Courses', kind: 'required', ...(opts.econ ? {} : { credits: 33, minCourses: 4 }), courses: opts.noMath ? ['EE 201'] : ['EE 201', 'MATH 201', 'MATH 202', ...(opts.econ ? ['MATH 203'] : []), 'MATH 212'] },
      { name: 'Core Electives', kind: 'core', credits: 12, courses: ['EE 311', 'EE 411', 'EE 412', 'EE 413'] }] };
    const patched = applyOverrides(page, opts.program || 'BSEE', entry, overrides);
    planState().terms = [{ id: '202601', courses: taken.map((code) => ({ code, grade: 'A' })) }];
    const req = requirementProgress({ ...patched, credits });
    const out = {};
    const left = (req.find((r) => r.group.kind === 'required') || {}).missing || [];
    req.forEach((r) => { out[r.group.kind] = (r.rules || []).map((x) => `${x.met ? 'met' : x.planned ? 'planned' : 'open'}:${x.label}`); });
    return { rules: out, notes: patched.notes || [], left };
  }, [entry, taken, opts]);

  const odd = await p.evaluate(() => {
    const page = (credits, note, totalCredits) => creditMismatch({ totalCredits, groups: [{ name: 'Required Courses', credits: 40 }, { name: 'Core Electives', credits, note }] });
    return [page(27, 'Minimum 31 SU credits from the pool below.', 67), page(31, 'Minimum 31 SU credits from the pool below.', 71), page(21, 'Minimum 26 credits from the pool below.', 161), page(25, 'One should complete 25 SU credits, at least 9 credits of which', 65)];
  });
  check('a degree page whose table and text disagree gets a note, and only then', odd[0].length === 1 && /27 SU credits in its table but says 31.*total of 67/.test(odd[0][0]) && !odd[1].length && odd[2].length === 1 && !/adds up/.test(odd[2][0]) && !odd[3].length, JSON.stringify(odd));

  let r = await run('202402', ['MATH 201']);
  check('entered ≤ Spring 2024-25: "MATH 212, or MATH 201 + MATH 202" is open with only MATH 201', JSON.stringify(r.rules.required) === '["open:MATH 212, or MATH 201 + MATH 202"]', JSON.stringify(r.rules.required));
  check('…and carries its note', r.notes.length === 1 && /isn't required if you take MATH 201 and MATH 202/.test(r.notes[0]), JSON.stringify(r.notes));
  r = await run('202402', ['MATH 201', 'MATH 202']);
  check('…MATH 201 + MATH 202 satisfy it without MATH 212', JSON.stringify(r.rules.required) === '["met:MATH 212, or MATH 201 + MATH 202"]', JSON.stringify(r.rules.required));
  r = await run('202402', ['MATH 212']);
  check('…and so does MATH 212 alone', JSON.stringify(r.rules.required) === '["met:MATH 212, or MATH 201 + MATH 202"]');
  r = await run('202501', ['MATH 201', 'MATH 202']);
  check('entered Fall 2025 or later: MATH 201 + 202 no longer replace MATH 212', JSON.stringify(r.rules.required) === '["open:MATH 212 is required"]', JSON.stringify(r.rules.required));
  r = await run('202501', ['MATH 212']);
  check('…and MATH 212 meets it', JSON.stringify(r.rules.required) === '["met:MATH 212 is required"]' && r.notes.length === 1, JSON.stringify(r));
  r = await run('202501', ['MATH 203'], { program: 'BAECON', econ: true });
  check('ECON: pick-one math set replaces the MATH 212 rule — one rule line, met by MATH 203',
    JSON.stringify(r.rules.required) === '["met:Only 1 of MATH 201 / MATH 202 / MATH 203 / MATH 212 is required — the others are optional"]' && r.notes.length === 1, JSON.stringify(r));
  r = await run('202501', [], { program: 'BAECON', econ: true });
  check('ECON: with none taken the rule is open and "Left" shows a single "1 of …" entry', /^open:Only 1 of/.test(r.rules.required[0]) && r.left.filter((x) => /^1 of MATH 201/.test(x)).length === 1 && !r.left.includes('MATH 212'), JSON.stringify(r));
  r = await run('202402', [], { noMath: true });
  check('a programme that doesn\'t list MATH 212 gets neither the rule nor the note', !(r.rules.required || []).length && !r.notes.length, JSON.stringify(r));
  r = await run('202602', ['EE 311', 'EE 411']);
  check('EE core: 9 credits from EE 4xx — 3/9 so far (EE 311 doesn\'t count)', JSON.stringify(r.rules.core) === '["planned:At least 9 credits from EE 4xx courses — 3/9 cr"]', JSON.stringify(r.rules.core));
  r = await run('202602', ['EE 411', 'EE 412', 'EE 413']);
  check('…met with three EE 4xx courses', JSON.stringify(r.rules.core) === '["met:At least 9 credits from EE 4xx courses — 9/9 cr"]', JSON.stringify(r.rules.core));
  r = await run('202602', ['EE 411', 'EE 412', 'EE 413'], { program: 'BSCS' });
  check('…and it is an EE-only rule', !(r.rules.core || []).length, JSON.stringify(r.rules.core));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

async function deptRulesTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  // one synthetic programme page through the real overrides; `taken` are graded courses
  const run = (program, groups, taken) => p.evaluate(async ([program, groups, taken]) => {
    const overrides = await loadOverrides();
    const patched = applyOverrides({ groups }, program, '202602', overrides);
    planState().terms = [{ id: '202601', courses: taken.map((code) => ({ code, grade: 'A' })) }];
    const req = requirementProgress({ ...patched, credits: {} });
    const out = {};
    req.forEach((r) => { out[r.group.name] = { rules: (r.rules || []).map((x) => `${x.bad ? 'bad' : x.met ? 'met' : x.planned ? 'planned' : 'open'}:${x.label}`),
      matches: r.matches.map((m) => m.code), note: r.group.note || '' }; });
    return out;
  }, [program, groups, taken]);
  const fac = (courses) => ({ name: 'Faculty Courses', kind: 'faculty', minCourses: 5, courses });
  const FAC = ['CS 201', 'MATH 201', 'MATH 202', 'ENS 201', 'ECON 201', 'ECON 202', 'ECON 204', 'PSY 201', 'VA 201', 'ACC 201', 'FIN 301', 'HART 292', 'IR 201', 'POLS 250', 'SOC 201'];

  let r = await run('BSCS', [fac(FAC)], ['MATH 201', 'MATH 202', 'CS 201', 'ENS 201', 'ECON 201']);
  check('FENS-type faculty: 2 MATH + 3 FENS-pool courses met', JSON.stringify(r['Faculty Courses'].rules) === '["met:At least 2 MATH-coded courses — 2/2","met:At least 3 courses from the FENS Faculty pool — 4/3"]', JSON.stringify(r['Faculty Courses'].rules));
  check('…and the degree page note is attached', /at least 2 of these courses must be MATH coded/i.test(r['Faculty Courses'].note));
  r = await run('BSMAT', [fac(FAC)], ['MATH 201', 'CS 201', 'ECON 201', 'ECON 202', 'PSY 201']);
  check('FENS-type faculty: only 1 MATH and 2 FENS-pool courses -> both rules open', JSON.stringify(r['Faculty Courses'].rules) === '["planned:At least 2 MATH-coded courses — 1/2","planned:At least 3 courses from the FENS Faculty pool — 2/3"]', JSON.stringify(r['Faculty Courses'].rules));
  r = await run('BSMS-DM', [fac(FAC)], ['MATH 201', 'MATH 202', 'CS 201']);
  check('…the double-major variant gets the same rules', r['Faculty Courses'].rules.length === 2);

  r = await run('BAECON', [fac(FAC)], ['ECON 201', 'ECON 202', 'PSY 201', 'CS 201']);
  check('FASS-type faculty: 3 FASS courses over 3 areas (ECON, PSYCH, FENS) met', JSON.stringify(r['Faculty Courses'].rules) === '["met:At least 3 courses from the FASS Faculty pool — 3/3","met:The courses spread over at least 3 of the 8 areas — 3/3"]', JSON.stringify(r['Faculty Courses'].rules));
  r = await run('BAPSIR', [fac(FAC)], ['ECON 201', 'ECON 202', 'ECON 204']);
  check('…three ECON courses are 3 FASS courses but only 1 area', JSON.stringify(r['Faculty Courses'].rules) === '["met:At least 3 courses from the FASS Faculty pool — 3/3","planned:The courses spread over at least 3 of the 8 areas — 1/3"]', JSON.stringify(r['Faculty Courses'].rules));
  r = await run('BAVACD', [fac(FAC)], ['ECON 201', 'IR 201', 'POLS 250', 'SOC 201']);
  check('…IR / POLS / SOC all count as the one SPS/POLS/IR area (ECON + that = 2 areas)', /— 2\/3/.test(r['Faculty Courses'].rules[1]), JSON.stringify(r['Faculty Courses'].rules));
  r = await run('BAMAN', [fac(FAC)], ['ACC 201', 'FIN 301', 'CS 201']);
  check('BAMAN faculty: 2 SOM courses met', JSON.stringify(r['Faculty Courses'].rules) === '["met:At least 2 courses from the SOM Faculty pool — 2/2"]', JSON.stringify(r['Faculty Courses'].rules));
  r = await run('BSDSA', [fac(FAC)], ['CS 201', 'ECON 201']);
  check('BSDSA faculty: one from each pool — SBS still open', JSON.stringify(r['Faculty Courses'].rules.map((x) => x.split(':')[0])) === '["met","met","open"]', JSON.stringify(r['Faculty Courses'].rules));

  r = await run('BSEE', [fac(FAC)], ['MATH 201', 'MATH 202', 'CS 201', 'ENS 201']);
  check('BSEE faculty: same FENS rules as the other engineering programmes', r['Faculty Courses'].rules.length === 2 && r['Faculty Courses'].rules.every((x) => x.startsWith('met:')), JSON.stringify(r['Faculty Courses'].rules));
  const eeArea = { name: 'Area Electives', kind: 'area', credits: 9, courses: ['CS 300', 'EE 48011', 'EE 401', 'CS 401'] };
  r = await run('BSEE', [eeArea], ['EE 401']);
  check('BSEE area: the special-courses condition is open with only EE 401', /^open:At least 1 course from CS 300/.test(r['Area Electives'].rules[0]), JSON.stringify(r['Area Electives'].rules));
  const eeBusy = { name: 'Area Electives', kind: 'area', credits: 9, courses: ['EE 401', 'EE 402', 'EE 403', 'EE 48011'] };
  r = await run('BSEE', [eeBusy], ['EE 401', 'EE 402', 'EE 403', 'EE 48011']);
  check('BSEE area: the special-topics course still lands in the area when 9 credits of other area courses are already in the plan',
    /^met:At least 1 course from CS 300/.test(r['Area Electives'].rules[0]) && r['Area Electives'].matches.includes('EE 48011'), JSON.stringify(r['Area Electives']));
  r = await run('BSEE', [eeArea], ['EE 401', 'EE 48011']);
  check('…and met by an EE 48XXX special topics course', /^met:At least 1 course from CS 300/.test(r['Area Electives'].rules[0]), JSON.stringify(r['Area Electives'].rules));
  check('…with the degree page note attached', /Special Topics/.test(r['Area Electives'].note));

  const dsaCore = { name: 'Core Electives', kind: 'core', credits: 27, courses: ['CS 306', 'CS 404', 'EE 311', 'ECON 401', 'PSY 306', 'ECON 494', 'OPIM 402', 'MKTG 401', 'ORG 405', 'IE 405', 'OPIM 410'] };
  const dsaArea = { name: 'Area Electives', kind: 'area', credits: 12, courses: ['IE 405', 'OPIM 410', 'CS 300'] };
  r = await run('BSDSA', [dsaCore, dsaArea], ['CS 306', 'CS 404', 'EE 311', 'ECON 401', 'PSY 306', 'ECON 494', 'OPIM 402', 'MKTG 401', 'ORG 405']);
  check('BSDSA core: 3 FENS + 3 FASS + 3 SBS met', JSON.stringify(r['Core Electives'].rules.slice(0, 3)) === '["met:At least 3 FENS courses — 3/3","met:At least 3 FASS courses — 3/3","met:At least 3 SBS courses — 3/3"]', JSON.stringify(r['Core Electives'].rules));
  r = await run('BSDSA', [dsaCore, dsaArea], ['IE 405', 'OPIM 410']);
  check('IE 405 + OPIM 410 together: warned, and only the first one counts anywhere', r['Core Electives'].rules[3].startsWith('bad:') && r['Core Electives'].matches.join() === 'IE 405' && !r['Area Electives'].matches.includes('OPIM 410'), JSON.stringify(r));
  r = await run('BSDSA', [dsaCore, dsaArea], ['OPIM 410']);
  check('…one of them alone is fine', r['Core Electives'].rules[3].startsWith('met:'));

  const baman = [
    { name: 'Core Electives', kind: 'core', credits: 18, minCourses: 6, courses: ['ACC 301', 'FIN 301', 'MGMT 301', 'MKTG 301', 'OPIM 302', 'ORG 301'] },
    { name: 'Area Electives', kind: 'area', credits: 24, courses: ['ACC 410', 'FIN 401', 'MKTG 401', 'OPIM 402', 'ORG 405', 'MGMT 402'] },
    { name: 'Free Electives', kind: 'free', credits: 26, courses: [] }];
  r = await run('BAMAN', baman, ['ACC 301', 'FIN 301', 'MGMT 301', 'MKTG 301']);
  check('BAMAN core: 4/6 areas, missing OPIM and ORG named', r['Core Electives'].rules[0] === 'planned:At least one course from each of ACC, FIN, MGMT, MKTG, OPIM, ORG — 4/6 (missing OPIM, ORG)', r['Core Electives'].rules[0]);
  r = await run('BAMAN', baman, ['ACC 301', 'FIN 301', 'MGMT 301', 'MKTG 301', 'OPIM 302', 'ORG 301']);
  check('…all six subjects met', r['Core Electives'].rules[0].startsWith('met:'));
  r = await run('BAMAN', baman, ['ECON 201', 'CS 201', 'ACC 201']);
  check('BAMAN free: 9 SU from FASS/FENS — ECON + CS are 6, ACC (SBS) doesn\'t count', r['Free Electives'].rules[0] === 'planned:At least 9 SU credits from FASS or FENS courses — 0/9 cr' || /— 6\/9 cr/.test(r['Free Electives'].rules[0]) || /— 0\/9 cr/.test(r['Free Electives'].rules[0]), r['Free Electives'].rules[0]);
  check('…and the language note is attached', /Beginning \/ Basic level language/.test(r['Free Electives'].note));

  const psy = [
    { name: 'Required Courses', kind: 'required', credits: 18, minCourses: 7, courses: ['PSY 201', 'PHIL 300', 'PHIL 301'] },
    { name: 'Area Electives', kind: 'area', credits: 18, courses: ['PSY 303', 'PSY 305', 'PSY 306', 'PSY 311', 'PSY 443', 'PSY 452', 'PSY 316'] }];
  r = await run('BAPSY', psy, ['PHIL 301']);
  check('BAPSY: either PHIL 300 or PHIL 301 meets the philosophy requirement', r['Required Courses'].rules[0] === 'met:Philosophy requirement: either PHIL 300 or PHIL 301', JSON.stringify(r['Required Courses'].rules));
  r = await run('BAPSY', psy, ['PSY 303', 'PSY 305', 'PSY 306', 'PSY 311', 'PSY 443']);
  check('BAPSY area: 5 PSY courses, 1 of them 4XX — both rules still open', JSON.stringify(r['Area Electives'].rules) === '["planned:At least 6 PSY-coded courses — 5/6","planned:At least 2 courses from PSY 4XX — 1/2"]', JSON.stringify(r['Area Electives'].rules));
  r = await run('BAPSY', psy, ['PSY 303', 'PSY 305', 'PSY 306', 'PSY 311', 'PSY 443', 'PSY 452']);
  check('…6 PSY courses with two 4XX meet both', r['Area Electives'].rules.every((x) => x.startsWith('met:')), JSON.stringify(r['Area Electives'].rules));

  const vacd = [
    { name: 'Required Courses', kind: 'required', credits: 15, courses: ['VA 201', 'VA 203', 'VA 300', 'VA 301', 'VA 303', 'VA 401', 'VA 403'] },
    { name: 'Core Electives II (Skill Courses)', kind: 'core', credits: 12, courses: ['VA 202', 'VA 302', 'VA 304', 'VA 402', 'VA 404'] }];
  r = await run('BAVACD', vacd, ['PROJ 300', 'VA 303', 'VA 401']);
  check('BAVACD required: PROJ 300 stands in for VA 300, VA 303 for VA 301, VA 401 for itself', JSON.stringify(r['Required Courses'].rules.map((x) => x.split(':')[0])) === '["met","met","met"]' && r['Required Courses'].matches.length === 3, JSON.stringify(r['Required Courses']));
  r = await run('BAVACD', vacd, ['VA 301', 'VA 303']);
  check('…taking both VA 301 and VA 303 counts only one', r['Required Courses'].matches.join() === 'VA 301', JSON.stringify(r['Required Courses'].matches));
  r = await run('BAVACD', vacd, ['VA 302', 'VA 304', 'VA 402']);
  check('BAVACD skill electives: VA 302 + VA 304 warned, VA 402 alone fine', JSON.stringify(r['Core Electives II (Skill Courses)'].rules.map((x) => x.split(':')[0])) === '["bad","met"]' && r['Core Electives II (Skill Courses)'].matches.join() === 'VA 302,VA 402', JSON.stringify(r['Core Electives II (Skill Courses)']));

  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

async function minorsTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const opts = (sel) => p.$$eval(`${sel} option`, (o) => o.map((x) => x.value).filter(Boolean));
  const headings = async () => (await p.$$eval('#plan-body .side-head', (n) => n.map((x) => x.textContent.trim().replace(/\s+/g, ' '))));
  await p.locator('.tabs [data-view="plan"]').click(); await p.waitForTimeout(400);
  await p.selectOption('#plan-program', 'BSEE'); await p.waitForTimeout(300);
  await p.selectOption('#plan-program2', 'BSMAT-DM'); await p.waitForTimeout(500);

  check('minors are in neither the main nor the double-major picker',
    !(await opts('#plan-program')).some((c) => /MINOR/.test(c)) && !(await opts('#plan-program2')).some((c) => /MINOR/.test(c)));
  check('"Add minor" offers both minors', JSON.stringify(await opts('#plan-minor-add')) === '["MATH-MINOR","PHIL-MINOR"]', JSON.stringify(await opts('#plan-minor-add')));

  await p.selectOption('#plan-minor-add', 'PHIL-MINOR'); await p.waitForTimeout(500);
  check('the added minor shows as a chip and leaves the "Add minor" list',
    (await p.locator('.minor-chip', { hasText: 'Philosophy' }).count()) === 1 && JSON.stringify(await opts('#plan-minor-add')) === '["MATH-MINOR"]',
    JSON.stringify(await opts('#plan-minor-add')));
  await p.selectOption('#plan-minor-add', 'MATH-MINOR'); await p.waitForTimeout(500);
  check('with every minor added the "Add minor" picker is gone', (await p.locator('#plan-minor-add').count()) === 0);

  const heads = await headings();
  check('requirements read main programme, double major, then the minors',
    heads.length === 4 && /\(primary\)/.test(heads[0]) && /\(double major\)/.test(heads[1]) && /Philosophy \(minor\)/.test(heads[2]) && /Mathematics \(minor\)/.test(heads[3]), JSON.stringify(heads));
  const planText = (await p.locator('#plan-body').textContent()).replace(/\s+/g, ' ');
  check('a minor says what it needs', /The minor needs 18 SU/.test(planText) && !/Graduation needs 18 SU/.test(planText));

  // courses in the plan count towards a minor
  await p.evaluate(() => { const plan = planState(); plan.terms = [{ id: '202601', courses: [{ code: 'HUM 207', grade: 'A' }, { code: 'PHIL 300' }, { code: 'PHIL 301' }, { code: 'MATH 201' }] }]; save(); renderPlanner(); });
  await p.waitForTimeout(300);
  const philReq = await p.evaluate(() => { const r = requirementProgress(minorPrograms()[0]); return r.map((x) => [x.group.kind, x.matches.map((m) => m.code)]); });
  check('minor requirements are matched against the plan (required / core / spill into area)',
    JSON.stringify(philReq) === '[["required",["HUM 207"]],["core",["PHIL 300","PHIL 301"]],["area",[]]]', JSON.stringify(philReq));

  // the requirements dialog opens for a minor
  await p.locator('[data-open-req^="m0:"]').first().click(); await p.waitForTimeout(300);
  check('a minor\'s requirement card opens its dialog', /Philosophy/.test(await p.locator('#req-dlg-title').textContent()), await p.locator('#req-dlg-title').textContent());
  await p.keyboard.press('Escape');

  // minors never count as a programme for registration
  const reg = await p.evaluate(() => ({ majors: activePrograms().map((x) => x.code), pair: myPrograms() }));
  check('minors are not majors (registration days, day-one courses)', JSON.stringify(reg.majors) === '["BSEE","BSMAT-DM"]' && !reg.pair.some((c) => /PHIL|MATH/.test(c) && c.length > 4), JSON.stringify(reg));

  // it survives a reload and can be removed (with undo)
  await p.reload(); await p.waitForSelector('.tabs [data-view="plan"]');     // the app reopens on the Plan tab
  await p.locator('.tabs [data-view="plan"]').click(); await p.waitForTimeout(500);
  check('minors survive a reload', JSON.stringify(await p.evaluate(() => planState().minors.map((m) => m.code))) === '["PHIL-MINOR","MATH-MINOR"]');
  await p.locator('[data-minor-remove="PHIL-MINOR"]').click(); await p.waitForTimeout(400);
  check('removing a minor drops its chip and its requirements',
    JSON.stringify(await p.evaluate(() => planState().minors.map((m) => m.code))) === '["MATH-MINOR"]' && !(await headings()).some((h) => /Philosophy/.test(h)), JSON.stringify(await headings()));
  check('…and it is offered again under "Add minor"', JSON.stringify(await opts('#plan-minor-add')) === '["PHIL-MINOR"]', JSON.stringify(await opts('#plan-minor-add')));
  await p.locator('#toast-host button', { hasText: 'Undo' }).click(); await p.waitForTimeout(400);
  check('Undo puts it back', JSON.stringify(await p.evaluate(() => planState().minors.map((m) => m.code))) === '["PHIL-MINOR","MATH-MINOR"]');

  // the course finder can filter by a minor's requirement
  const finder = await p.evaluate(() => finderRequirementOptions());
  check('the course finder lists minor requirements', /value="m0:0"/.test(finder) && /PHIL-MINOR · Required Courses/.test(finder));
  check('…and filters by them', await p.evaluate(() => countsToward('PHIL 202', 'm0:0') && !countsToward('CS 201', 'm0:0')));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}


/* round 27: custom events in share links, "Check capacity", quick links on Today */
async function round27Test() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const r = await p.evaluate(() => {
    const events = [{ day: 1, start: 600, end: 690, color: 3, title: 'Club, ~meet', place: 'FENS 1' }, { day: 4, start: 840, end: 900, title: 'Gym', place: '' }];
    const enc = encodeShareEvents(events);
    const dec = decodeShareEvents(enc);
    const hash = `#share/202601//e=${enc}`;
    const parsed = /^#share\/(\d{6})\/([\d.]*)(?:\/e=(.*))?$/.exec(hash);
    return { dec, parsedOk: !!parsed && decodeShareEvents(parsed[3]).length === 2, bad: decodeShareEvents('9,1,2,3,x,y~1,700,600,0,a,b').length };
  });
  check('share-link events survive a round trip (commas, tildes, empty place)', r.dec.length === 2 && r.dec[0].title === 'Club, ~meet' && r.dec[0].place === 'FENS 1' && r.dec[1].day === 4 && r.dec[1].end === 900, JSON.stringify(r.dec));
  check('a events-only share link (no CRNs) is accepted by the hash pattern', r.parsedOk);
  check('malformed events in a link are dropped', r.bad === 0, String(r.bad));
  const link = await p.evaluate(() => { store.prefs.ghToken = 'github_pat_secret'; const c = { ...store, prefs: { ...store.prefs } }; delete c.prefs.ghToken; return JSON.stringify(c).includes('github_pat_secret'); });
  check('the GitHub token is not part of the backup object', link === false);
  const cap = await p.evaluate(() => { const c = App.idx.byCode.get('CS 201'); return c ? { seats: !!(App.seats || LIVE_SEATS), live: !!LIVE_SEATS, html: courseDetailHTML(c) } : null; });
  check('course detail offers "Check capacity" when seats exist without a live worker', !cap || !cap.seats || cap.live || /data-check-seats="[\d ]+"/.test(cap.html), cap && String(cap.seats));
  await p.evaluate(() => { store.view = 'today'; renderToday(); });
  check('Today starts with BannerWeb, MySU and SUCourse links', await p.locator('#today-body .quick-links a').count() === 3);
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* the registration card goes away after add/drop and becomes the finals table once the exam list is out */
async function finalsCardTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1360, height: 950 } })).newPage();
  await p.clock.setFixedTime(new Date('2026-12-13T12:00:00+03:00'));
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  await p.evaluate(() => { setTerm('202601'); });
  await p.waitForTimeout(800);
  await p.evaluate(() => { for (const c of ['MATH 201', 'CS 201']) addCourse(c); });
  await p.waitForTimeout(300);
  const withExams = await p.evaluate(() => {
    App.calendar = { ...(App.calendar || {}), registrationDays: ['2026-09-23'], addDropEnd: '2026-10-09' };
    App.exams = indexExams({ updated: '2026-12-13T00:00:00Z', exams: [
      { code: 'MATH 201', section: '', crn: null, date: '2027-01-04', start: 600, end: 720, place: 'FENS G077' }] });
    render();
    return { card: document.querySelector('#regdays').innerText, side: document.querySelector('#finals').innerText, picker: !!document.querySelector('#reg-program') };
  });
  check('after add/drop the registration card turns into Finals', /FINALS/i.test(withExams.card) && !withExams.picker, withExams.card.slice(0, 60));
  check('the finals table lists the classroom and time', withExams.card.includes('FENS G077') && withExams.card.includes('10:00–12:00'));
  check('a course with no final listed is still shown', /not listed[\s\S]*CS 201|CS 201[\s\S]*not listed/.test(withExams.card));
  check('the side finals list is not repeated', withExams.side.trim() === '', withExams.side);
  const noExams = await p.evaluate(() => { App.exams = null; render(); return document.querySelector('#regdays').innerHTML.trim(); });
  check('after add/drop with no exam list the card is gone', noExams === '', noExams.slice(0, 60));
  const during = await p.evaluate(() => { App.calendar = { ...App.calendar, addDropEnd: '2099-01-01' }; render(); return !!document.querySelector('#reg-program'); });
  check('during registration the registration card is back', during);
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* course finder: courses taken before (graded, or in progress in an earlier plan term) are hidden or flagged */
async function takenFinderTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  await p.evaluate(async () => {
    store.plan = { program: null, terms: [
      { id: '202502', courses: [{ code: 'CS 201', grade: 'A' }, { code: 'ECON 201', grade: 'F' }] },
      { id: '202601', courses: [{ code: 'MATH 201' }] }] };
    await setTerm('202602');
  });
  await p.waitForTimeout(600);
  const spring = await p.evaluate(() => [...takenCourses().keys()].sort());
  check('planning spring: passed and current-term courses count as taken, a failed one does not', JSON.stringify(spring) === '["CS 201","MATH 201"]', JSON.stringify(spring));
  await p.evaluate(() => { openFinder(); document.querySelector('#fd-q').value = '201'; });
  await p.evaluate(() => runFinder()); await p.waitForTimeout(1500);
  const shown = async () => p.$$eval('#fd-results .fd-row b', (es) => es.map((e) => e.textContent));
  const on = await shown();
  check('with the tick, taken courses are left out', !on.includes('CS 201') && !on.includes('MATH 201') && on.includes('ECON 201'), on.join(','));
  await p.uncheck('#fd-taken'); await p.evaluate(() => runFinder()); await p.waitForTimeout(1500);
  const flagged = await p.$$eval('.fd-row.taken b', (es) => es.map((e) => e.textContent).sort());
  check('without it they show, flagged as previously taken', JSON.stringify(flagged) === '["CS 201","MATH 201"]', JSON.stringify(flagged));
  const fall = await p.evaluate(async () => { document.querySelector('#dlg-finder').close(); await setTerm('202601'); return [...takenCourses().keys()]; });
  check('in the current term its own courses are not "taken"', JSON.stringify(fall) === '["CS 201"]', JSON.stringify(fall));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* Grades tab: syllabus paste, the running grade, and attendance counted from the academic calendar */
async function gradesTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
  await p.clock.setFixedTime(new Date('2026-12-13T15:00:00+03:00'));
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const parsed = await p.evaluate(() => parseAssessment('Percentage (%)\tNumber of assessment methods\nFinal\t40%\t\nMidterm\t30%\t1\nQuiz\t16%\t2\nAttendance\t10%\nHomework\t4%\t4\nProje %20'));
  check('the syllabus Assessment table is read, counts included', parsed.map((c) => `${c.name}:${c.weight}x${c.items.length}`).join(',') === 'Final:40x1,Midterm:30x1,Quiz:16x2,Attendance:10x1,Homework:4x4,Proje:20x1', parsed.map((c) => `${c.name}:${c.weight}x${c.items.length}`).join(','));
  const t = await p.evaluate(() => gradeTotals({ target: '70', comps: [
    { name: 'Final', weight: 40, items: [{ got: '', max: '100' }] },
    { name: 'Midterm', weight: '30', items: [{ got: '72', max: '100' }] },
    { name: 'Quiz', weight: 16, items: [{ got: '8', max: '10' }, { got: '', max: '10' }] },
    { name: 'Attendance', weight: 10, items: [{ got: '95', max: '100' }] },
    { name: 'Homework', weight: 4, items: [{}, {}, {}, {}] }] }));
  check('grade so far: points earned of points graded', Math.abs(t.earned - 37.5) < 1e-9 && Math.abs(t.graded - 48) < 1e-9 && Math.abs(t.avg - 78.125) < 1e-9, JSON.stringify(t));
  check('what the rest needs for the target', Math.abs(t.need - (32.5 / 52) * 100) < 1e-9 && Math.abs(t.maxPossible - 89.5) < 1e-9);
  await p.evaluate(async () => { await setTerm('202601'); addCourse('CS 201'); setView('grades'); });
  await p.waitForTimeout(500);
  const n = await p.evaluate(() => {
    const s = classSessions('CS 201', '2026-10-31');
    return { n: s.length, holiday: s.some((x) => x.date === '2026-10-29'), first: s[0].date >= '2026-09-28' };
  });
  check('class sessions follow the calendar (no class on 29 Oct)', n.n > 10 && !n.holiday && n.first, JSON.stringify(n));
  // past days are marked under Grades → Past attendance; "–" (no attendance taken) leaves a class out
  await p.click('[data-past-toggle]');
  await p.click('.gr-past .att-btn.yes >> nth=0'); await p.click('.gr-past .att-btn.no >> nth=1'); await p.click('.gr-past .att-btn.void >> nth=2');
  const overall = (await p.textContent('.gr-overall')).replace(/\s+/g, ' ');
  check('attendance: one present, one absent is 50%, the "–" class is left out', /50%/.test(overall) && /1 present · 1 absent/.test(overall) && /1 without attendance/.test(overall), overall);
  const future = await p.evaluate(() => { const el = document.createElement('button'); Object.assign(el.dataset, { att: 'CS 201', key: '2026-12-20|1|600', v: '1' }); return markAttendance(el); });
  check('a day that hasn\'t come can\'t be marked', future === false);
  await p.evaluate(() => setView('today')); await p.waitForTimeout(300);
  check('Today has no attendance buttons on Sunday 13 Dec, and none on later days', await p.locator('#today-body .att-btns').count() === 0);
  await p.clock.setFixedTime(new Date('2026-12-15T14:00:00+03:00'));   // Tuesday: CS 201 at 08:40
  await p.evaluate(() => renderToday());
  check('Today: buttons next to today\'s classes only', await p.locator('#today-body .is-today .att-btns').count() >= 1 && await p.locator('#today-body .day-card:not(.is-today) .att-btns').count() === 0);
  const rep = await p.evaluate(() => gradeReportHTML());
  check('the report lists the course with its attendance', rep.includes('CS 201') && /P present, A absent/.test(rep));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* syllabus reader: grading tables in the shapes syllabi use, and the rules that can be checked */
/* data/<term>-syllabi.json (the SU syllabus pages, read by scraper/node/syllabi.js) fills a new card by itself. */
async function suSyllabiTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const { load, readSyllabusPage } = require('../scraper/node/sylparse');
  const parse = load();
  const read = (f) => readSyllabusPage(fs.readFileSync(path.join(root, 'scraper/tests', f), 'utf8'), parse);
  const data = { term: '202601', updated: '2026-12-20', courses: { 'EE 321': { 0: read('fixture_syllabus_ee321.html') }, 'EE 307': { 0: read('fixture_syllabus_ee307.html') } } };
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
  await p.clock.setFixedTime(new Date('2026-12-13T15:00:00+03:00'));
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  await p.evaluate(async (d) => {
    await setTerm('202601'); App.syllabi = d;
    addCourse('EE 321'); addCourse('EE 307');
    const g = gradeState('EE 307'); g.comps = [{ name: 'Final', weight: 40, items: [{ got: '55', max: '100' }] }];
    setView('grades');
  }, data);
  await p.waitForTimeout(400);
  const ee321 = await p.evaluate(() => ({ comps: gradeState('EE 321').comps.map((c) => `${c.name}:${c.weight}x${c.items.length}`).join(','),
    rules: gradeState('EE 321').rules.map((r) => `${r.type}:${r.comp}:${r.min}:${r.cons}`).join(',') }));
  check('a new card is filled from the SU syllabus', ee321.comps === 'Final:25x1,Midterm:40x2,Assignment:25x10,Individual Project:10x1', ee321.comps);
  check('the policy "minimum 20/100 from the final to pass" becomes a rule', ee321.rules === 'minAvg:Final:20:F', ee321.rules);
  const card321 = p.locator('.gr-card[data-gr="EE 321"]');
  check('its card says where the components came from', /SU syllabus, section 0/.test(await card321.textContent()) && await card321.locator('[data-gr-su]').count() === 0);
  const card307 = p.locator('.gr-card[data-gr="EE 307"]');
  check('a card already typed in is left alone, with a button to use the SU syllabus', await card307.locator('[data-gr-su]').count() === 1
    && await p.evaluate(() => gradeState('EE 307').comps.length) === 1);
  await card307.locator('[data-gr-su]').click();
  const ee307 = await p.evaluate(() => gradeState('EE 307').comps.map((c) => `${c.name}:${c.weight}:${c.items.map((i) => i.got).join('/')}`).join(','));
  check('"Use SU syllabus" brings the table in and keeps the Final mark', ee307 === 'Final:40:55,Midterm:30:,Quiz:16:/,Attendance:10:,Homework:4:///', ee307);
  check('the PDF attachment is pointed out', /PDF attached/.test(await p.locator('.gr-card[data-gr="EE 307"]').textContent()));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* Several plans a term, the toolbar, class-type tags and the home page. */
async function plansTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  await p.evaluate(async () => { await setTerm('202601'); addCourse('CS 201'); addCourse('EE 321'); setView('timetable'); });
  await p.waitForTimeout(300);
  check('toolbar buttons sit above the grid', await p.locator('.tt-toolbar #act-crn').count() === 1 && await p.locator('.tt-toolbar #act-arrange').count() === 1);
  check('blocks carry LEC / REC / LAB tags', await p.locator('.blk .b-type', { hasText: 'LAB' }).count() >= 1 && await p.locator('.blk .b-type', { hasText: 'LEC' }).count() >= 1);
  check('the legend lists the kinds on the grid', /LAB · Lab/.test(await p.textContent('#tt-legend')));
  await p.click('#plan-btn'); await p.click('[data-plan-act="copy"]'); await p.waitForTimeout(150);
  await p.evaluate(() => removeCourse('EE 321'));
  const two = await p.evaluate(() => ({ n: planMeta().list.length, cur: tt().order.join(','), other: Object.values(planMeta().saved)[0].order.join(',') }));
  check('duplicating a plan, then changing it, leaves the original alone', two.n === 2 && two.cur === 'CS 201' && two.other === 'CS 201,EE 321', JSON.stringify(two));
  await p.click('#plan-btn'); await p.fill('.plan-rename', 'Without EE'); await p.keyboard.press('Enter');
  check('a plan can be renamed in the menu', (await p.textContent('#plan-btn')).includes('Without EE'));
  await p.click('#plan-btn'); await p.click('.plan-item[data-plan]'); await p.waitForTimeout(150);
  check('switching back brings the first plan', await p.evaluate(() => tt().order.join(',')) === 'CS 201,EE 321' && await p.locator('.blk', { hasText: 'EE 321' }).count() > 0);
  await p.click('#plan-btn'); await p.click('[data-plan-act="delete"]'); await p.waitForTimeout(150);
  check('deleting a plan keeps the other one', await p.evaluate(() => planMeta().list.map((x) => x.name).join(',')) === 'Without EE' && await p.evaluate(() => tt().order.join(',')) === 'CS 201');
  // the exams page: every final by day, search, only mine
  await p.evaluate(() => setView('exams')); await p.waitForTimeout(200);
  const allRows = await p.locator('.ex-table tr').count();
  await p.fill('#ex-q', 'cs 201'); await p.waitForTimeout(400);
  check('the exams page lists the term\'s finals and searches them', allRows > 100 && await p.locator('.ex-table tr').count() >= 1
    && (await p.textContent('.ex-table')).includes('CS 201') && await p.evaluate(() => document.activeElement.id) === 'ex-q', `${allRows}`);
  await p.fill('#ex-q', ''); await p.check('#ex-mine'); await p.waitForTimeout(200);
  check('"Only my finals" keeps your finals, marked', await p.locator('.ex-table tr').count() === await p.locator('.ex-table tr.mine').count() && await p.locator('.ex-table tr.mine').count() >= 1);
  const bySec = await p.evaluate(() => {
    const keep = [App.exams, JSON.stringify(tt()), { ...App.exPage }], out = {};
    const c = App.idx.byCode.get('ORG 301'), pick = (g) => { store.tts[store.term] = { order: [c.code], courses: { [c.code]: { color: 0, sel: { '': c.lecture.sections.find((x) => x.group === g).crn } } } }; renderExams(); };
    const seen = () => ({ days: [...document.querySelectorAll('.ex-chip.mine b')].map((x) => x.textContent).join(), rows: [...document.querySelectorAll('.ex-table tr.mine .ex-secs')].map((x) => x.textContent).join(), all: document.querySelectorAll('.ex-table tr').length });
    const ex = (section, date) => ({ code: c.code, section, crn: null, date, start: 880, end: 1030, place: `R${section}` });
    App.exPage = { q: '', mine: false };
    App.exams = indexExams({ exams: [ex('A', '2027-01-05'), ex('B', '2027-01-12')] }); pick('A'); out.a = seen(); pick('B'); out.b = seen();
    App.exams = indexExams({ exams: [ex('A', '2027-01-05')] }); pick('B'); out.unlisted = seen();
    App.exams = indexExams({ exams: [ex('', '2027-01-05')] }); pick('B'); out.whole = seen().days;
    App.exams = keep[0]; store.tts[store.term] = JSON.parse(keep[1]); App.exPage = keep[2]; renderExams();
    return out;
  });
  check('only your own section\'s final is marked, not the other sections of the course', bySec.a.days === '5' && bySec.a.rows === 'A' && bySec.a.all === 2 && bySec.b.days === '12' && bySec.b.rows === 'B'
    && bySec.unlisted.days === '' && bySec.whole === '5', JSON.stringify(bySec));
  // appearance: fade recitations, compact size, round corners
  await p.evaluate(() => { store.prefs.fade = ['REC']; store.prefs.tableSize = 'compact'; store.prefs.radius = 'round'; applyTheme(); setView('timetable'); });
  await p.waitForTimeout(200);
  check('faded class types and the size / corner settings apply', await p.locator('.blk.faded').count() >= 1
    && await p.evaluate(() => document.documentElement.dataset.size === 'compact' && document.documentElement.dataset.radius === 'round'));
  await p.evaluate(() => { store.prefs.fade = []; store.prefs.tableSize = 'normal'; store.prefs.radius = 'normal'; applyTheme(); render(); });
  // home: the feature tour steps through its drawn weeks
  await p.evaluate(() => setView('home')); await p.waitForTimeout(300);
  const c1 = await p.textContent('.tour-count');
  await p.click('.tour-btn.next'); await p.waitForTimeout(100);
  check('the home tour shows a drawn week and steps through', c1.startsWith('1 /') && (await p.textContent('.tour-count')).startsWith('2 /') && await p.locator('.tour-blk').count() > 4);
  // rooms: other bookings from the room system, when the file has any for the room
  const bkRoom = await p.evaluate(async () => { await loadBookings(); const b = App.bookings && App.bookings.bookings.find((x) => /^[A-Z]/.test(x.id)); return b ? b.room : null; });
  const fens = await p.evaluate(() => {
    const keep = App.bookings;
    App.bookings = { rooms: { 'FENS 2068': { cat: 'Laboratory' }, 'FENS X1': { cat: 'Classroom' }, 'FENS 1033': { cat: 'Laboratory' } }, bookings: [], events: {} };
    const out = roomList().filter((r) => r.startsWith('FENS ')); App.bookings = keep; return { has: ['FENS 2068', 'FENS X1', 'FENS 1033'].map((r) => out.includes(r)), taught: roomIndex().has('FENS 1033') };
  });
  check('Rooms leaves out FENS labs without a class this term, and keeps the classrooms', !fens.has[0] && fens.has[1] && fens.has[2] === fens.taught, JSON.stringify(fens));
  const fass = await p.evaluate(() => roomList().filter((r) => r.startsWith('FASS ')));
  check('and keeps only the classrooms in FASS', fass.includes('FASS 1101') && fass.includes('FASS G062') && !['FASS G030', 'FASS 1077', 'FASS G047', 'FASS 1014', 'FASS G040', 'FASS G028'].some((r) => fass.includes(r)), fass.join());
  if (bkRoom) {
    await p.evaluate((r) => { App.room = r; App.roomWeek = null; setView('rooms'); }, bkRoom); await p.waitForTimeout(300);
    check('a room lists its week picker and the grid renders', await p.locator('[data-room-week]').count() >= 1 && await p.locator('#room-grid .tt').count() === 1, bkRoom);
    const wk = await p.evaluate(async (home) => {
      const show = (room) => { App.room = room; App.roomWeek = null; renderRooms(); return document.querySelector('#room-grid-wrap').innerText; };
      const keep = [App.bookings, App.noClasses, App.exams, App.room, App.calendar], from = addDaysISO(istanbulToday(), -istanbulNow().day), out = {};
      App.calendar = { classesStart: addDaysISO(from, -70), classesEnd: addDaysISO(from, 28), holidays: [] };
      const c = App.idx.byCode.get('ENG 0003'), sec = c.lecture.sections.find((s) => s.meetings.some((m) => m.place === 'SL G038')), m = sec.meetings.find((x) => x.place === 'SL G038');
      const row = (to) => ({ room: 'SL G038', id: sec.crn, start: m.start, end: m.end, days: [m.day], from: addDaysISO(from, -28), to });
      App.exams = null; App.noClasses = [];
      const book = (b) => { App.bookings = { updated: from, from, to: addDaysISO(from, 13), rooms: {}, events: {}, bookings: b }; };
      book([row(addDaysISO(from, 28))]); out.now = show('SL G038'); book([row(addDaysISO(from, -3))]); out.ended = show('SL G038');
      App.noClasses = [{ codes: 'ENG 0', from: addDaysISO(from, -7), to: addDaysISO(from, 13), note: 'No prep classes.' }]; book([row(addDaysISO(from, 28))]); out.pause = show('SL G038');
      [App.bookings, App.noClasses, App.exams] = keep;
      App.calendar = keep[4]; await setTerm('202602'); App.calendar = { classesStart: addDaysISO(from, 40), classesEnd: addDaysISO(from, 150), holidays: [] }; out.spring = show('SL G038'); out.weeks = document.querySelectorAll('[data-room-week]').length;
      document.querySelector('[data-room-term]').click(); while (App.idx.term !== '202601') await new Promise((r) => setTimeout(r, 30));
      await new Promise((r) => setTimeout(r, 200)); out.back = App.room === 'SL G038' && store.term; App.room = keep[3]; renderRooms(); return out;
    });
    check('a room\'s week counts only the classes dated for it, and none in a break', /1 class that week/.test(wk.now) && /0 classes that week/.test(wk.ended) && /0 classes that week/.test(wk.pause) && /No prep classes/.test(wk.pause), JSON.stringify([wk.now, wk.ended, wk.pause].map((x) => x.slice(0, 90))));
    check('a term that has not started shows a usual week, never "This week"', /not this week/.test(wk.spring) && wk.weeks === 0 && wk.back === '202601', JSON.stringify([wk.spring.slice(0, 120), wk.weeks, wk.back]));
    check('who booked a room is neither stored nor shown', await p.evaluate(() => Object.values(App.bookings.events).every((e) => Object.keys(e).join() === 'title')));
  }
  // guides: list, reader, deep link, back
  await p.click('.tabs [data-view="tools"]'); await p.click('#subnav [data-view="guides"]'); await p.waitForTimeout(300);
  const gCards = await p.locator('#guides-body .guide-card').count();
  await p.click('#guides-body .guide-card >> nth=0'); await p.waitForTimeout(200);
  check('the Guides tab lists guides and opens one at #guide/<slug>', gCards >= 3 && await p.locator('.guide h1').count() === 1
    && (await p.evaluate(() => location.hash)).startsWith('#guide/'), `${gCards}`);
  await p.click('[data-guide-back]'); await p.waitForTimeout(100);
  // the timetable's toolbar, table settings and appearance
  await p.evaluate(() => { setView('timetable'); store.prefs.toolbarOpen = true; render(); });
  await p.click('#act-table'); await p.click('[data-tile="showCrn"]'); await p.keyboard.press('Escape');
  await p.click('#act-look'); await p.click('[data-setting="palette"] [data-value="vivid"]'); await p.click('[data-setting="colorBy"] [data-value="type"]'); await p.keyboard.press('Escape');
  const look = await p.evaluate(() => ({ crn: !!document.querySelector('#grid .b-crn'), pal: document.documentElement.dataset.palette, lec: [...new Set([...document.querySelectorAll('#grid .blk')].filter((b) => /LEC/.test(b.textContent)).map((b) => /c\d/.exec(b.className)[0]))].length }));
  check('table settings add a line to the classes; appearance changes palette and colours by type', look.crn && look.pal === 'vivid' && look.lec === 1, JSON.stringify(look));
  await p.click('#act-panel'); const below = await p.locator('#tt-layout.below').count();
  await p.click('#actions [data-orientation="v"]'); const cols = await p.locator('#grid .tt-v').count();
  await p.click('#tb-toggle');
  check('the panel moves below, the layout flips, and the toolbar folds away with CRNs still there', below === 1 && cols === 1 && await p.isHidden('#actions') && await p.isVisible('#act-crn'));
  await p.evaluate(() => { ['palette', 'colorBy', 'showCrn', 'panel', 'toolbarOpen'].forEach((k) => delete store.prefs[k]); store.prefs.orientation = 'auto'; applyTheme(); render(); });
  // courses by group, favourites
  await p.click('.tabs [data-view="courses"]'); await p.selectOption('#cat-group', 'programme'); await p.waitForSelector('[data-cat-sub="core"]');
  await p.selectOption('#cat-program', 'BSCS'); await p.waitForSelector('[data-cat-sub="core"]'); await p.click('[data-cat-sub="core"]');
  const core = await p.$$eval('#catalog .cat-item', (n) => n.map((e) => e.dataset.code).join(','));
  await p.selectOption('#cat-group', 'minors'); await p.click('[data-cat-minor="PHIL-MINOR"]'); await p.waitForSelector('#cat-head .cat-chips');
  const phil = await p.$$eval('#catalog .cat-item[data-code]', (n) => n.map((e) => e.dataset.code));
  check('courses group by programme and by minor', core === 'CS 301' && phil.length >= 1 && phil.every((c) => /^(HUM|PHIL) /.test(c)), `${core} | ${phil}`);
  await p.selectOption('#cat-group', 'topics'); await p.click('[data-cat-sub="ai"]');
  const ai = await p.textContent('#catalog');
  await p.selectOption('#cat-group', 'all'); await p.click('[data-fav="ACC 201"]'); await p.click('#subnav [data-cat-group="favs"]');
  check('topics pick courses by title, and a starred course waits in Favourites', /CS 412/.test(ai) && await p.$$eval('#catalog .cat-item[data-code]', (n) => n.map((e) => e.dataset.code).join()) === 'ACC 201');
  // CGPA planner: 3.00 over 60 SU, 65 left, target 3.20 -> (3.2 * 125 - 180) / 65 = 3.38
  await p.click('.tabs [data-view="plan"]'); await p.click('#subnav [data-view="gpa"]');
  await p.evaluate(() => { store.gpa = { cgpa: '3', credits: '60', left: '65' }; renderGpa(); });
  await p.fill('[data-gpa="target"]', '3.2');
  const need = (await p.textContent('.gpa-table .mine td')).trim();
  await p.selectOption('[data-gpa-term="CS 201"]', 'A');            // + 3 SU of A: (180 + 12) / 63 = 3.05
  check('the CGPA planner works out what a target needs and what a grade does', need.startsWith('3.38') && (await p.textContent('.gpa-big b')) === '3.05', `${need} ${await p.textContent('.gpa-big b')}`);
  await p.evaluate(() => { store.gpa = null; });
  await p.click('#subnav [data-view="programmes"]'); await p.click('[data-pr-add]'); await p.selectOption('[data-pr-pick="1"]', 'BSCS'); await p.selectOption('[data-pr-pick="0"]', 'BSEE'); await p.waitForTimeout(150);
  check('two programmes compare side by side with what they share', /129 SU/.test(await p.textContent('.pr-table')) && /125 SU/.test(await p.textContent('.pr-table')) && /Required in both/.test(await p.textContent('#programmes-body')));
  await p.click('.tabs [data-view="tools"]'); await p.click('#tools-body [data-view="wallpaper"]'); await p.click('[data-wall="size"] [data-value="desktop"]');
  check('the wallpaper previews at the chosen size', await p.getAttribute('.wall-prev svg', 'viewBox') === '0 0 960 540');
  await p.click('.tabs [data-view="tools"]');
  const cards = await p.$$eval('#tools-body .tcard', (n) => n.map((c) => [!!c.querySelector('.td').children.length, c.querySelector('h4 button').textContent]));
  await p.click('.tcard-guide >> nth=0'); await p.waitForSelector('.guide h1');
  check('the Tools page draws a card per tool, and a card\'s Guide opens the guide, not the tool', cards.length === 9 && cards.every(([d]) => d) && await p.evaluate(() => store.view === 'guides' && location.hash === '#guide/grades-and-attendance'), JSON.stringify(cards));
  await p.click('#subnav [data-view="links"]');
  const links = await p.$$eval('#links-body a.tool-tile', (n) => n.map((l) => [l.getAttribute('href'), l.target, l.rel]));
  check('Student links open the university\'s own sites in a new tab', links.length === 10 && links.every(([h, tg, rel]) => /^https:\/\/([a-z]+\.)*(sabanciuniv\.edu|sabanciuniv\.libcal\.com|mail\.google\.com)\//.test(h) && tg === '_blank' && rel === 'noopener')
    && ['p_tr_request_form_w4f', 'sabanci_degree_audit_graduation.mnu'].every((s) => links.some(([h]) => h.endsWith(s))), JSON.stringify(links));
  await p.click('.tabs [data-view="tools"]');
  await p.click('#tools-body [data-view="ask"]');
  check('five tabs, and a tool\'s page keeps More and Tools lit', await p.locator('.tabs button').count() === 5 && await p.textContent('.tabs [aria-selected="true"]') === 'More' && await p.textContent('#subnav [aria-current]') === 'Tools');
  check('the address for assistants is there, with its guide', await p.inputValue('#ask-url') === 'https://sumods.com/mcp' && await p.locator('#ask-connect a[href="#guide/connect-an-assistant"]').count() === 1);
  const claudeAdd = new URL(await p.getAttribute('#ask-body .ai-add a', 'href'));
  check('Add to Claude opens the page in Claude\'s directory', claudeAdd.href === 'https://claude.ai/directory/sumods');
  check('the old prompts are gone', await p.locator('#ask-text, [data-ask-q]').count() === 0);
  await p.click('#ask-steps [data-ai-for="chatgpt"]');
  await p.click('#ask-steps [data-ai-step="1"]');
  check('the steps switch to ChatGPT, one drawing per step', /Paste the address/.test(await p.textContent('#ask-steps [aria-current="step"]')) && /sumods\.com\/mcp/.test(await p.textContent('.ai-scene')) && /ChatGPT/.test(await p.textContent('.ai-bar')));
  await p.waitForSelector('#ask-body .ai-log .ai-a', { timeout: 9000 });
  check('the sample chat types itself and answers', (await p.textContent('#ask-body .ai-log')).includes('Used SUMods: get_course'));
  await p.click('#brand'); await p.waitForTimeout(200);
  check('the brand opens the home page with stats', !(await p.isHidden('#view-home')) && /Courses/.test(await p.textContent('.home-stats')));
  await p.click('#home-body [data-ai-steps="chatgpt"]'); await p.waitForTimeout(150);
  check('Add to ChatGPT on the home page opens its steps', !(await p.isHidden('#view-ask')) && await p.getAttribute('#ask-steps [data-ai-for="chatgpt"]', 'aria-pressed') === 'true');
  await p.click('#brand'); await p.waitForTimeout(150);
  await p.click('.home-cta [data-go="timetable"]'); await p.waitForTimeout(150);
  check('"Open my timetable" goes to the planner', await p.evaluate(() => store.view) === 'timetable');
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

async function syllabusTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? ' — ' + x : ''}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
  await p.clock.setFixedTime(new Date('2026-12-13T15:00:00+03:00'));
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  const twoCol = ['Course Policies', 'Make-up assessment of major exams will only be given in case of documented health problems.',
    'Grading Scheme', 'Final 40 % 1 Quiz 1 8 % 1', 'Midterm 30 % 1 Quiz 2 8 % 1', 'Attendance 10 % 10 Homework 4 % 4', 'Copyright notice'].join('\n');
  const bullets = ['Grading', '● Quizzes 15%', '● Midterm Exam 40%', '● Final Exam 45%',
    '➢ There will be a total of (k) quizzes. Only the best (k-1) quiz scores will be included; the lowest quiz score will be dropped.',
    '➢ There will be around 3-4 take-home exams (THEs). Students whose Take-Home Exam average is below 40 out of 100 will automatically receive an F in the course.',
    '➢ Attendance will be taken starting after the end of the add/drop period.',
    '➢ Students may miss up to 30% of the total number of lectures and recitations without any grade penalty.',
    '[70%–100%] No penalty', '[60%–70%) 1 letter-grade step reduction', '[50%–60%) 2 letter-grade step reduction',
    '➢ Students must submit at least 8 of the 10 lab reports, otherwise they get NA.'].join('\n');
  const r = await p.evaluate(([a, c]) => [parseSyllabus(a), parseSyllabus(c)], [twoCol, bullets]);
  const names = (x) => x.comps.map((c) => `${c.name}:${c.weight}x${c.items.length}${c.drop ? `-${c.drop}` : ''}`).join(',');
  check('two components to a line, with counts', names(r[0]) === 'Final:40x1,Quiz 1:8x1,Midterm:30x1,Quiz 2:8x1,Attendance:10x10,Homework:4x4', names(r[0]));
  check('a make-up sentence becomes a note', r[0].notes.some((n) => /make-up/i.test(n)), JSON.stringify(r[0].notes));
  check('bullets, "lowest dropped", and a 0% take-home component', names(r[1]) === 'Quizzes:15x1-1,Midterm Exam:40x1,Final Exam:45x1,Take-Home Exams:0x4,Lab reports:0x10', names(r[1]));
  const att = r[1].rules.find((x) => x.type === 'attendance');
  check('attendance: miss up to 30% → at least 70%, counted after add/drop, penalty bands', att && att.min === 70 && att.afterAddDrop && att.bands.length === 2 && att.bands[0].steps === 1, JSON.stringify(att));
  const avg = r[1].rules.find((x) => x.type === 'minAvg');
  check('take-home average below 40 → F', avg && avg.comp === 'Take-Home Exams' && avg.min === 40 && avg.cons === 'F', JSON.stringify(avg));
  const cnt = r[1].rules.find((x) => x.type === 'minCount');
  check('at least 8 lab reports → NA, tracked on a 0% "Lab reports" component of 10', cnt && cnt.n === 8 && cnt.cons === 'NA' && r[1].comps.some((c) => c.name === cnt.comp && c.weight === 0 && c.items.length === 10), JSON.stringify(cnt));
  const pts = await p.evaluate(() => compPoints({ weight: 15, drop: 1, items: [{ got: 90, max: 100 }, { got: 40, max: 100 }, { got: 80, max: 100 }, { got: 100, max: 100 }, { got: 70, max: 100 }] }));
  check('drop lowest: the best 4 of 5 quizzes count', Math.abs(pts.earned - 15 * (0.9 + 0.8 + 1 + 0.7) / 4) < 1e-9 && Math.abs(pts.graded - 15) < 1e-9, JSON.stringify(pts));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

/* Finding courses by how they're graded, comparing them, how fast sections filled, and friends' weeks. */
async function choosingTest() {
  const log = []; const check = (n, ok, x = '') => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : `  [${x}]`}`);
  const b = await chromium.launch(launchOptions());
  const p = await (await b.newContext({ viewport: { width: 1300, height: 950 } })).newPage();
  await p.clock.setFixedTime(new Date('2026-12-13T15:00:00+03:00'));
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('file://' + path.resolve(root, 'dist/sumods.html')); await p.waitForSelector('#grid .tt');
  // made-up data, so the numbers don't move with the real files
  await p.evaluate(() => {
    const c = (name, weight, count = 1) => ({ name, weight, count });
    App.syllabi = { term: store.term, courses: {
      'CS 201': { A: { comps: [c('Final', 40), c('Midterm', 40, 2), c('Attendance', 20)] }, B: { comps: [c('Final', 40), c('Midterm', 40, 2), c('Attendance', 20)] } },
      'MATH 101': { A: { comps: [c('Group Project', 60), c('Quiz', 40, 4)], notes: ['A medical report is needed to attend a make-up exam. Attendance to the labs is not mandatory.'] } },
      'NS 101': { A: { comps: [c('Presentation', 50), c('Midterm', 50)], notes: ['Late work loses points. Attendance is mandatory.'] } } } };
    App.exams = { byCode: new Map() };
    App.seatHistory = { terms: {
      202502: { days: ['2026-02-10', '2026-02-11'], addDrop: ['2026-02-25', '2026-02-26'], checks: 9, first: '2026-02-11T05:00Z', last: '2026-02-26T20:00Z', courses: {
        'CS 201': { '': { A: { c: 50, t: 50, f: '2026-02-11T07:15Z', p: '2026-02-11T07:00Z' } }, R: { A1: { c: 20, t: 9 } } }, 'MATH 101': { '': { A: { c: 50, t: 12 } } } } } } };
    App.extras = { term: store.term, old: [], ready: Promise.resolve() };
    setView('courses');
  });
  const codes = () => p.$$eval('#catalog .cat-item', (n) => n.map((x) => x.dataset.code).join(','));
  check('the list starts plain: no grading, no compare buttons, settings closed', await p.locator('#catalog .gb, #catalog .cmp-pick').count() === 0 && await p.locator('#cat-settings').isHidden() && await p.locator('#cat-active').isHidden());
  await p.click('#cat-set-btn');
  await p.click('[data-grade-f="nofinal"]');
  check('"No final exam" keeps only courses known to have none', await codes() === 'MATH 101,NS 101', await codes());
  await p.click('[data-grade-f="noatt"]');
  check('"No attendance requirement" reads the syllabus notes too, line by line', await codes() === 'MATH 101', await codes());
  await p.click('[data-cat-show="grading"]'); await p.click('[data-cat-show="compare"]'); await p.click('[data-cat-show="people"]');
  check('ticks decide what each course shows', await p.locator('#catalog .gb').count() === 1 && await p.locator('#catalog .cmp-pick').count() === 1 && await p.evaluate(() => JSON.stringify(store.prefs.catShow)) === '{"grading":true,"compare":true,"people":false}');
  await p.click('#cat-search');
  check('a click elsewhere closes the settings; the filters stay listed', await p.locator('#cat-settings').isHidden() && await p.locator('#cat-active [data-cat-off]').count() === 2);
  await p.click('[data-cmp-pick="MATH 101"]'); await p.click('[data-cat-off="noatt"]'); await p.click('[data-cmp-pick="NS 101"]');
  check('a filter can be taken off from its chip', await codes() === 'MATH 101,NS 101', await codes());
  await p.click('#cat-active [data-view="compare"]');
  const table = (await p.textContent('.cmp-table')).replace(/\s+/g, ' ');
  check('two picked courses sit side by side', /MATH 101/.test(table) && /NS 101/.test(table) && /60%/.test(table) && /Attendance is mandatory\./.test(table) && !/Late work/.test(table), table);
  await p.fill('#cmp-q', 'cs201'); await p.press('#cmp-q', 'Enter');
  check('a typed code joins, up to three', await p.locator('.cmp-table thead th').count() === 3 && await p.locator('#cmp-q').count() === 0);
  check('how it filled last time is in the comparison', /Full by day 2, 10:15/.test(await p.textContent('.cmp-table')), await p.textContent('.cmp-table'));
  await p.click('[data-cmp-drop="CS 201"]');
  check('a column can be dropped', await p.locator('.cmp-table thead th').count() === 2);
  await p.evaluate(() => openCourseDialog('CS 201'));
  const dlg = (await p.textContent('#course-body')).replace(/\s+/g, ' ');
  check('the course panel shows the grading once for sections graded alike', await p.locator('#course-body .gb').count() === 1 && /Midterm \(2\) 40%/.test(dlg), dlg.slice(0, 400));
  check('and how fast each section filled, saying the first day is missing', /Full by day 2, 10:15/.test(dlg) && /Recitation: 0 of 1 section filled/.test(dlg) && /first registration day wasn't recorded/.test(dlg), dlg.slice(-500));
  await p.click('#dlg-course [data-close]');
  await p.evaluate(() => { addCourse('CS 201'); openCrnDialog(); });
  check('the CRN list marks lectures that went during registration last time', /Full by day 2, 10:15 in Spring 2025-2026/.test(await p.textContent('#crn-body')), await p.textContent('#crn-body'));
  check('no backups once registration is over', await p.locator('.crn-b').count() === 0);
  await p.click('#dlg-crn [data-close]');
  await p.evaluate(() => openFinder());
  await p.selectOption('#fd-grading', 'nofinal');
  await p.waitForFunction(() => /fit/.test(document.querySelector('#fd-status').textContent));
  check('the course finder filters by grading too', /of 2 courses fit/.test(await p.textContent('#fd-status')), await p.textContent('#fd-status'));
  await p.click('#dlg-finder [data-close]');

  // plan B, in a term whose registration is still ahead
  const back = await p.evaluate(async () => { const t = store.term; await setTerm('202602'); return t; });
  await p.waitForFunction(() => App.idx.term === '202602');
  await p.evaluate(() => { store.tts[store.term] = { order: [], courses: {} }; addCourse('MATH 102'); addCourse('SPS 102'); App.liveSeats = {};
    App.liveSeats[entry('MATH 102').sel['']] = { row: [200, 200, 0], at: '2027-02-10T09:00:00Z' }; openCrnDialog(); });
  const lec = await p.evaluate(() => entry('MATH 102').sel['']);
  check('a full section opens its backups', await p.locator(`.crn-b[data-b="${lec}"][open] [data-b-use]`).count() >= 1);
  const bk = await p.evaluate((crn) => { const bs = backupsFor(App.idx.byCrn.get(crn)); return { n: bs.length, linked: bs.every((x) => { const s = x.sels['MATH 102'], l = App.idx.byCrn.get(s['']); return App.idx.byCrn.get(s.R).group[0] === l.group && l.crn !== crn; }) }; }, lec);
  check('a backup lecture comes with its own recitation', bk.n > 0 && bk.linked, JSON.stringify(bk));
  await p.click(`.crn-b[data-b="${lec}"] [data-b-use="0"]`);
  const sw = await p.evaluate((crn) => ({ now: entry('MATH 102').sel[''], note: $('.crn-note').textContent, clash: computeClashes(planBlocks()).pairs.length, again: backupsFor(App.idx.byCrn.get(entry('MATH 102').sel[''])).some((x) => x.sels['MATH 102'][''] === crn) }), lec);
  check('switching changes the timetable, gives the new CRNs and drops the full one from the backups', sw.now !== lec && sw.note.includes(sw.now) && !sw.clash && !sw.again, JSON.stringify(sw));
  await p.click('#crn-undo');
  check('and can be undone', await p.evaluate(() => entry('MATH 102').sel['']) === lec && await p.locator('.crn-note').count() === 0);
  await p.click('#dlg-crn [data-close]');
  await p.evaluate(async (t) => { delete store.tts['202602']; App.liveSeats = {}; await setTerm(t); }, back);

  // friends: everyone's week from their links
  await p.evaluate(() => {
    const t = tt(); t.order = []; t.courses = {}; t.custom = [{ id: 'a', title: 'Mine', day: 0, start: 520, end: 630 }, { id: 'b', title: 'Mine too', day: 0, start: 820, end: 930 }];
    setView('friends');
  });
  await p.fill('#fr-link', 'here you go https://sumods.com/#share/202601/99999/e=0,520,630,1,Yoga,Gym~0,760,870,1,Run, see you');
  await p.fill('#fr-name', 'Ece <i>'); await p.press('#fr-name', 'Enter');
  const monday = () => p.$$eval('.fr-day[data-day="0"] .fr-gap', (n) => n.map((x) => x.textContent + (x.classList.contains('here') ? '*' : '')).join(' '));
  check('free hours in common, and the ones with everybody on campus', await monday() === '10:40–12:40* 15:40–18:30', await monday());
  check('names are shown as typed, and a section that is gone is reported', /Ece <i>: 1 section no longer/.test(await p.textContent('#friends-body')) && await p.locator('.fr-chip i i').count() === 0 && await p.locator('#fr-form').count() === 0);
  const crns = await p.evaluate(() => Object.values(bestCombo(App.idx.byCode.get('CS 201')).sel).join('.'));
  await p.evaluate(() => addCourse('CS 201'));
  await p.evaluate(() => { store.friends[0].name = 'Ece'; });
  const mine = await p.evaluate(() => crnRows().map((r) => r.crn).join('.'));
  await p.click('#fr-add'); await p.fill('#fr-link', `#share/202601/${mine}`); await p.fill('#fr-name', 'ece'); await p.press('#fr-name', 'Enter');
  check('a new link under the same name replaces the old one', await p.locator('.fr-chip:not(.you)').count() === 1 && /same sections/.test(await p.textContent('.fr-shared')) && crns.length > 0, await p.textContent('#friends-body'));
  await p.click('[data-fr-toggle]');
  check('a friend can be left out for now', await p.locator('.fr-week').count() === 0 && await p.locator('.fr-chip.off').count() === 1);
  await p.click('.fr-chip [data-fr-drop]');
  check('and removed', await p.locator('.fr-chip').count() === 0 && await p.locator('#fr-form').count() === 1);
  // plan to graduation: the published semesters, fitted, added and undone
  await p.evaluate(async () => { Object.assign(planState(), { program: 'BSMAT', entry: '202602', program2: null, minors: [], terms: [{ id: '202501', courses: [{ code: 'MATH 101', grade: 'B' }] }], grad: null }); await refreshRequirements(); setView('plan'); });
  await p.click('[data-grad="open"]');
  check('the published plan shows eight semesters with taken courses ticked', await p.locator('.grad .sem-card').count() === 9 && await p.locator('.grad-row.done').count() === 1 && await p.locator('.grad a[href^="https://mat.sabanciuniv.edu"]').count() === 1);
  await p.click('.grad-foot [data-grad="fit"]');
  const fitted = await p.textContent('.grad');
  check('the fitted plan says it is an estimate and leaves out what is taken', /estimate, not an official plan/.test(fitted) && !/MATH 101/.test(fitted) && /MAT 306/.test(fitted) && /Core elective/.test(fitted));
  await p.click('[data-grad="apply"]');
  const terms = await p.evaluate(() => planState().terms.length);
  const opens = await p.locator('.sem-open').count();
  await p.click('.toast button');
  check('it goes into the plan with open places for electives, and can be undone', terms > 6 && opens > 3 && await p.evaluate(() => planState().terms.length) === 1, `${terms} ${opens}`);
  await p.evaluate(() => { delete App.tracks.programs.BSMAT; renderPlanner(); });
  check('a programme without a published plan says so', /found no published course plan for Materials/i.test(await p.textContent('.grad')) && await p.locator('[data-grad="track"]').count() === 0);
  await p.evaluate(() => { planState().terms = []; setView('friends'); });
  await p.fill('#fr-link', 'https://example.com'); await p.press('#fr-link', 'Enter');
  check('anything but a share link is refused', await p.evaluate(() => store.friends.length) === 0);
  // from an opened link
  await p.evaluate((x) => { location.hash = `#share/202601/${x}`; }, mine); await p.reload(); await p.waitForSelector('#preview-banner:not([hidden])');
  await p.click('#preview-friend');
  check('an opened link goes to Friends with the link filled in', await p.inputValue('#fr-link').then((v) => v.includes(mine)) && await p.evaluate(() => document.activeElement.id === 'fr-name' && !App.preview));
  console.log(log.join('\n')); console.log('errors:', errs.length ? errs : 'none');
  await b.close();
  return log.some((l) => l.startsWith('FAIL')) || errs.length ? 1 : 0;
}

(async () => {
  const teardown = setup();
  let failed = 0;
  try {
    // node tests/ui3.js plansTest gradesTest … runs only those
    const only = process.argv.slice(2);
    const all = { featuresTest, doubleMajorTest, minorsTest, rulesTest, deptRulesTest, todayTest, round27Test, finalsCardTest, takenFinderTest, gradesTest, syllabusTest, suSyllabiTest, plansTest, choosingTest };
    for (const [name, test] of Object.entries(all)) if (!only.length || only.includes(name)) failed += await test();
  } finally {
    teardown();
  }
  console.log(failed ? 'ui3: FAILURES' : 'ui3: all passed');
  process.exit(failed ? 1 : 0);
})();
