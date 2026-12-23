#!/usr/bin/env node
/* Grading components, rules and notes from the SU syllabus pages, for the Grades tab.
 *
 *   SU_SYL_USER=… SU_SYL_PASS=… node scraper/node/syllabi.js --term 202601 [--term 202602] [--refresh]
 *
 * The members view (view=su) sits behind the university's Microsoft sign-in, so this signs in once
 * in a headless browser with the account the university issued for SUMods, then opens each lecture
 * section's page in turn. Only what the Grades tab needs is kept — the Assessment table and the rules
 * and notes read from the course policies — in data/<term>-syllabi.json; pages and attachments are not
 * stored. Pages are fetched one at a time with a pause between them, and the run stops inside its time
 * budget, saving what it has; the next run carries on from there.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { load, readSyllabusPage } = require('./sylparse');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');
const VIEW = 'https://apps.sabanciuniv.edu/courses/syllabus/view.php';

function args(argv) {
  const out = { terms: [], refresh: false, budget: 50, delay: 1.2, limit: 0, only: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--term') out.terms.push(argv[++i]);
    else if (a === '--refresh') out.refresh = true;
    else if (a === '--budget') out.budget = Number(argv[++i]);
    else if (a === '--delay') out.delay = Number(argv[++i]);
    else if (a === '--limit') out.limit = Number(argv[++i]);      // stop after N pages (a trial run)
    else if (a === '--course') out.only.push(argv[++i].toUpperCase().replace(/\s+/g, ' '));
    else throw new Error(`unknown argument ${a}`);
  }
  if (!out.terms.length) throw new Error('give at least one --term');
  return out;
}

/** The pages to read for a term: one per lecture section (recitations and labs share their lecture's). */
function pagesFor(term) {
  const idx = JSON.parse(fs.readFileSync(path.join(DATA, `${term}.json`), 'utf8'));
  const pages = [];
  for (const course of idx.courses) {
    const [subj, num] = course.code.split(' ');
    if (!subj || !num) continue;
    const comp = course.components.find((c) => !c.type) || course.components[0];
    if (!comp) continue;
    const cn = num + (comp.type || '');
    for (const s of comp.sections) {
      pages.push({ code: course.code, group: s.group,
        url: `${VIEW}?term=${term}&sc=${encodeURIComponent(subj)}&cn=${encodeURIComponent(cn)}&section=${encodeURIComponent(s.group)}&view=su` });
    }
  }
  return pages;
}

const onLogin = (page) => /login\.microsoftonline\.com|login\.live\.com/.test(page.url());

/** Microsoft sign-in: e-mail, then password, then "Stay signed in?". The account has no second factor. */
async function signIn(page) {
  const user = process.env.SU_SYL_USER, pass = process.env.SU_SYL_PASS;
  if (!user || !pass) throw new Error('SU_SYL_USER / SU_SYL_PASS are not set');
  console.log('signing in…');
  await page.waitForSelector('input[name="loginfmt"]', { timeout: 30000 });
  await page.fill('input[name="loginfmt"]', user);
  await page.click('#idSIButton9');
  await page.waitForSelector('input[name="passwd"]:visible, #usernameError', { timeout: 30000 });
  if (await page.$('#usernameError')) throw new Error('sign-in refused the user name');
  await page.fill('input[name="passwd"]', pass);
  await page.click('#idSIButton9');
  for (let i = 0; i < 40 && onLogin(page); i += 1) {
    try {
      if (await page.$('#passwordError')) throw new Error('sign-in refused the password');
      if (await page.$('#idTxtBx_SAOTCC_OTC, #idDiv_SAOTCAS_Title, [data-value="PhoneAppNotification"]')) {
        throw new Error('sign-in asks for a second factor — this account is meant to have none');
      }
      const kmsi = await page.$('#KmsiCheckboxField, #idBtn_Back');
      if (kmsi) { await page.click('#idBtn_Back').catch(() => {}); }   // "Stay signed in?" → No
    } catch (err) {
      // the page moved on while being looked at (the SAML hand-back): look again
      if (!/context was destroyed|navigat|Target closed/i.test(err.message)) throw err;
    }
    await page.waitForTimeout(750);
  }
  await page.waitForURL((u) => !/login\.microsoftonline\.com|login\.live\.com/.test(String(u)), { timeout: 30000 }).catch(() => {});
  if (onLogin(page)) throw new Error(`still on the sign-in page (${await page.title()})`);
  await page.waitForLoadState('networkidle').catch(() => {});
  console.log('signed in');
}

async function open(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (onLogin(page)) {
    await signIn(page);
    if (!page.url().startsWith(VIEW)) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  }
  if (onLogin(page)) throw new Error('signed out again straight after signing in');
  return page.content();
}

async function main() {
  const opt = args(process.argv.slice(2));
  const parse = load();
  const started = Date.now();
  const overBudget = () => Date.now() - started > opt.budget * 60000;
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
  let fetched = 0, failures = 0;
  try {
    for (const term of opt.terms) {
      const file = path.join(DATA, `${term}-syllabi.json`);
      const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      const out = { term, updated: old ? old.updated : null, source: `${VIEW} (members view)`, courses: (old && old.courses) || {}, missing: [] };
      const saveFile = () => {
        out.updated = new Date().toISOString().slice(0, 10);
        // a course per line: small, and a week's changes read as a diff
        const lines = Object.keys(out.courses).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(out.courses[k])}`);
        fs.writeFileSync(file, `{"term": ${JSON.stringify(out.term)}, "updated": ${JSON.stringify(out.updated)}, "source": ${JSON.stringify(out.source)},\n`
          + ` "missing": ${JSON.stringify([...new Set(out.missing)].sort())},\n "courses": {\n${lines.join(',\n')}\n}}\n`);
      };
      let pages = pagesFor(term);
      if (opt.only.length) pages = pages.filter((p) => opt.only.includes(p.code));
      const todo = opt.refresh ? pages : pages.filter((p) => !(out.courses[p.code] && out.courses[p.code][p.group]));
      console.log(`${term}: ${pages.length} lecture sections, ${todo.length} to read`);
      for (const p of todo) {
        if (overBudget() || (opt.limit && fetched >= opt.limit)) { console.log('time budget reached — saving'); break; }
        try {
          const html = await open(page, p.url);
          fetched += 1;
          const got = readSyllabusPage(html, parse);
          if (got && got.comps.length) {
            (out.courses[p.code] = out.courses[p.code] || {})[p.group] = got;
            console.log(`  ${p.code} ${p.group}: ${got.comps.map((c) => `${c.name} ${c.weight}%`).join(', ')}${got.rules.length ? ` · ${got.rules.length} rule(s)` : ''}`);
          } else {
            out.missing.push(`${p.code}|${p.group}`);
            console.log(`  ${p.code} ${p.group}: no assessment table`);
          }
          failures = 0;
        } catch (err) {
          failures += 1;
          console.log(`  ${p.code} ${p.group}: ${err.message.split('\n')[0]}`);
          if (/sign-in|SU_SYL_|signed out/.test(err.message) || failures >= 5) { saveFile(); throw err; }
        }
        if (fetched % 25 === 0) saveFile();
        await page.waitForTimeout(opt.delay * 1000);
      }
      saveFile();
      console.log(`${term}: ${Object.keys(out.courses).length} courses with a grading table`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
