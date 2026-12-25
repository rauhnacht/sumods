/* The plan to graduation, over every programme, track and focus, from every point of the degree:
 *   python3 -m http.server 8765 &   then   node tests/grad.js [base url]
 * The rules are checked here on their own terms, not with the planner's helpers. */
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://localhost:8765/';

(async () => {
  const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(base);
  await p.waitForFunction(() => typeof App !== 'undefined' && App.idx && (App.programs || []).length);
  const out = await p.evaluate(async () => {
    await Promise.all([ensureUnion(), loadTracks(), loadInfoAll()]);
    const bad = [], stats = [];
    let runs = 0, placed = 0;
    const majors = App.programs.filter((x) => !isMinor(x.code) && !isDM(x.code)).map((x) => x.code);
    const num = (t) => Number(t.slice(0, 4)) * 3 + Number(t.slice(4));
    const verify = (label, program, o, fit, before) => {
      runs += 1;
      const fail = (m) => bad.push(`${label}: ${m}`);
      const when = new Map(before.flatMap((t) => t.courses.filter((c) => !['F', 'W', 'NA', 'U'].includes(c.grade)).map((c) => [c.code, 0])));
      const have = (c) => when.get(c) ?? when.get({ 'CIP 101N': 'CIP 101', 'DSA 210': 'CS 210' }[c]);
      let earned = before.flatMap((t) => t.courses).filter((c) => have(c.code) === 0).reduce((n, c) => n + gradCredits(c.code), 0), seen = [];
      fit.terms.forEach((t) => {
        t.items.forEach((i) => { if (when.has(i.code)) fail(`${i.code} placed twice or already taken`); when.set(i.code, num(t.id)); });
        if (t.su > o.cap) fail(`${t.id} holds ${t.su} SU`);
        const su = t.items.reduce((n, i) => n + gradCredits(i.code), 0) + t.open.length * 3;
        if (su !== t.su) fail(`${t.id} says ${t.su} SU, holds ${su}`);
        t.items.forEach((i) => {
          placed += 1;
          (((courseInfo(i.code) || {}).prereqCodes) || []).forEach((g) => {
            if (g.includes(i.code)) return;
            const later = g.filter((c) => (have(c) ?? -1) >= num(t.id)), ok = g.some((c) => (have(c) ?? 1e9) < num(t.id));
            if (!ok) seen.push([t.id, i.code, g, later]);
          });
          if (i.code === 'ENS 491' && earned < 80) fail(`ENS 491 after ${earned} SU`);
          if (i.code === 'ENS 492' && !((have('ENS 491') ?? 1e9) < num(t.id))) fail('ENS 492 before ENS 491');
          const c = App.union.get(i.code);
          if (c && App.catalog.terms.includes(t.id) && !c.terms.has(t.id)) fail(`${i.code} is not in the published ${t.id} schedule`);
          if (c && !App.catalog.terms.includes(t.id) && t.id.slice(4) !== '03' && [...c.terms].some((x) => x >= '202301') && ![...c.terms].some((x) => x.slice(4) === t.id.slice(4))) fail(`${i.code} never ran in that season (${t.id})`);
        });
        earned += t.su;
      });
      // a prerequisite that is known but not behind the course is an error; one with only retired codes is not
      seen.forEach(([t, code, g]) => { if (g.some((c) => stillRuns(c))) fail(`${code} in ${t} without ${g.join(' or ')}`); });
      if (fit.left.length) fail(`left over: ${fit.left}`);
      // every course the programme names is there, and the credits add up
      const hypo = [...before.flatMap((t) => t.courses.filter((c) => have(c.code) === 0)).map((c) => ({ ...courseFacts(c), grade: 'A' })), ...fit.terms.flatMap((t) => t.items).map((i) => ({ ...courseFacts(i.code), credits: gradCredits(i.code), grade: 'A' }))];
      const codes = new Set(hypo.map((c) => c.code));
      const uni = program.groups.find((g) => g.kind === 'university');
      uni.courses.filter((c) => / 1\d\d|PROJ 201|SPS 303/.test(c)).forEach((c) => { if (!codes.has(c)) fail(`misses ${c}`); });
      const req = program.groups.find((g) => g.kind === 'required');
      const count = req.courses.filter((s) => [].concat(s).some((c) => codes.has(c))).length;
      // MATH 212 stands in for MATH 201 and MATH 202 where the entry term still lists all three
      const stands = codes.has('MATH 212') && ['MATH 201', 'MATH 202'].every((c) => req.courses.includes(c) && !codes.has(c)) ? 1 : 0;
      if (req.minCourses && count + stands < req.minCourses) fail(`${count} of ${req.minCourses} required courses`);
      (req.rules || []).filter((r) => r.anyOf).forEach((r) => { if (!r.anyOf.some((a) => a.every((c) => codes.has(c)))) fail(`rule "${r.label}"`); });
      const total = hypo.reduce((n, c) => n + (gradCredits(c.code) || 0), 0) + fit.terms.reduce((n, t) => n + t.open.length * 3, 0);
      if (total < program.totalCredits - 0.6) fail(`${total} SU of ${program.totalCredits}`);
      if (total > program.totalCredits + 14) fail(`${total} SU for ${program.totalCredits}`);
      return total;
    };
    for (const code of majors) {
      const plan = planState();
      const listed = App.programs.find((x) => x.code === code).entries.slice().sort().reverse();
      for (const entry of [listed[0], listed.find((e) => e <= '202402')].filter(Boolean)) {
        Object.assign(plan, { program: code, program2: null, minors: [], entry, terms: [] });
        // eslint-disable-next-line no-await-in-loop
        await refreshRequirements();
        const program = currentProgram(), data = App.tracks.programs[code] || null;
        for (const track of data ? data.tracks : [null]) {
          for (const focus of [null, ...(data ? data.focus : [])]) {
            for (const start of ['202701', '202602']) {
              const o = { track, focus, data, start, cap: 20 };
              plan.terms = [];
              const fresh = gradPlan(program, o), tag = `${code} ${entry} ${track ? track.id : '-'} ${focus ? focus.name : ''} ${start}`;
              const total = verify(`${tag} from zero`, program, o, fresh, []);
              const regular = fresh.terms.filter((t) => t.id.slice(4) !== '03').length;
              if (start === '202701') stats.push([tag, regular, total]);
              if (regular > (start === '202701' ? 9 : 11)) bad.push(`${tag}: ${regular} semesters from zero`);
              if (focus) continue;                       // the rest of the walk is the same with a focus
              for (const n of [1, 2, 4, 5, 7]) {
                // n terms done as laid out, one course of the last of them failed; the open places stay unfilled
                const done = fresh.terms.slice(0, n).map((t) => ({ id: String(Number(t.id.slice(0, 4)) - 5) + t.id.slice(4), courses: t.items.map((i) => ({ code: i.code, grade: 'B' })) }));
                const lastTerm = done[done.length - 1];
                if (lastTerm.courses.length) lastTerm.courses[0].grade = 'F';
                plan.terms = JSON.parse(JSON.stringify(done));
                [20, 15].forEach((cap) => verify(`${tag} after ${n} terms, ${cap} SU`, program, { ...o, cap }, gradPlan(program, { ...o, cap }), done));
              }
            }
          }
        }
      }
    }
    // a double major and a minor: their named courses are in there too, once each
    for (const [one, two, minor] of [['BSCS', 'BSEE-DM', 'MATH-MINOR'], ['BAECON', 'BAMAN-DM', 'FIN-MINOR'], ['BSMAT', 'BSME-DM', 'PHYS-MINOR']]) {
      Object.assign(planState(), { program: one, entry: '202501', program2: two, entry2: '202501', minors: [{ code: minor, entry: '202501' }], terms: [] });
      // eslint-disable-next-line no-await-in-loop
      await refreshRequirements();
      const data = App.tracks.programs[one] || null, fit = gradPlan(currentProgram(), { data, track: data && data.tracks[0], start: '202701', cap: 20 });
      const codes = fit.terms.flatMap((t) => t.items.map((i) => i.code)), tag = `${one} + ${two} + ${minor}`;
      runs += 1; placed += codes.length;
      if (activePrograms().length !== 2 || minorPrograms().length !== 1) bad.push(`${tag}: programmes not loaded`);
      if (new Set(codes).size !== codes.length) bad.push(`${tag}: a course twice`);
      if (fit.left.length) bad.push(`${tag}: left over ${fit.left}`);
      const dm = activePrograms()[1].groups.find((g) => g.kind === 'required');
      const count = dm.courses.filter((s) => [].concat(s).some((c) => codes.includes(c))).length;
      if (count < (dm.minCourses || 0) - 2) bad.push(`${tag}: ${count} of ${dm.minCourses} required courses of the double major`);
      stats.push([tag, fit.terms.length, count, dm.minCourses]);
    }
    // how well "at least half of the last three years" foresees the next year, for the courses programmes require
    const need = new Set(majors.flatMap((c) => { const e = App.programFiles[c].entries; const r = resolveEntry(e, Object.keys(e).sort().pop()); return r.groups.filter((g) => ['required', 'university'].includes(g.kind)).flatMap((g) => flatCourseCodes(g.courses)); }));
    const real = App.catalog.terms;
    const back = ['202401', '202402', '202501', '202502', '202601', '202602'].map((t) => {
      App.catalog.terms = real.filter((x) => x < `${t.slice(0, 4)}01`);
      let hit = 0, all = 0;
      need.forEach((c) => { const u = App.union.get(c); if (!u) return; const old = [...u.terms].filter((x) => x < `${t.slice(0, 4)}01`); if (!old.length) return; const kept = u.terms; u.terms = new Set(old); if (likelyOffered(c, t)) { all += 1; hit += kept.has(t); } u.terms = kept; });
      App.catalog.terms = real;
      return `${t} ${hit}/${all}`;
    });
    return { bad, runs, placed, stats, back };
  });
  const kinds = {};
  out.bad.forEach((m) => { const k = m.replace(/^.*?: /, '').replace(/[A-Z]+ \d+\w?|\d+/g, '#'); (kinds[k] = kinds[k] || []).push(m); });
  Object.entries(kinds).forEach(([k, l]) => console.log(`FAIL  ${l.length} × ${k}\n      e.g. ${l.slice(0, 3).join('\n           ')}`));
  if (process.env.SHOW) out.stats.forEach((s) => console.log(s.join(' | ')));
  console.log(`offered as foreseen, required courses: ${out.back.join(', ')}`);
  console.log(`${out.bad.length ? 'FAIL' : 'PASS'}  ${out.runs} plans, ${out.placed} courses placed, ${out.bad.length} broken rules; page errors: ${errs.length ? errs : 'none'}`);
  await b.close();
  process.exit(out.bad.length || errs.length ? 1 : 0);
})();
