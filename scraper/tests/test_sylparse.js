/* The SU syllabus page reader, on two saved pages (trimmed to the cards it reads). */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { load, readSyllabusPage } = require('../node/sylparse');

const parse = load();
const page = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

const ee307 = readSyllabusPage(page('fixture_syllabus_ee307.html'), parse);
assert.deepStrictEqual(ee307.comps.map((c) => [c.name, c.weight, c.count]),
  [['Final', 40, 1], ['Midterm', 30, 1], ['Quiz', 16, 2], ['Attendance', 10, 1], ['Homework', 4, 4]]);
assert.ok(ee307.pdf, 'EE307 has a PDF attached');
assert.ok(ee307.notes.some((n) => /No make-up exams are given for quizzes/.test(n)), JSON.stringify(ee307.notes));
assert.ok(!ee307.notes.some((n) => /copyright|academic integrity/i.test(n)), 'boilerplate kept out');

const ee321 = readSyllabusPage(page('fixture_syllabus_ee321.html'), parse);
assert.deepStrictEqual(ee321.comps.map((c) => [c.name, c.weight, c.count]),
  [['Final', 25, 1], ['Midterm', 40, 2], ['Assignment', 25, 10], ['Individual Project', 10, 1]]);
assert.ok(!ee321.pdf);
assert.ok(ee321.notes.some((n) => /Laboratory makeup for just one session/.test(n)), JSON.stringify(ee321.notes));

assert.strictEqual(readSyllabusPage('<html><body>Not found</body></html>', parse), null);
console.log('sylparse ok');
assert.deepStrictEqual(ee321.rules.map((r) => [r.type, r.comp, r.min, r.cons]), [['minAvg', 'Final', 20, 'F']]);
console.log('final-minimum rule ok');
