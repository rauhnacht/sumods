/* The syllabus reader from app.js, for Node: the scraper runs the same rules the Grades tab runs on an
 * uploaded file, so both read a syllabus the same way. The block between the two markers below is pure
 * (no DOM), and app.js stays the only copy of it. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const START = 'const COMP_RE = ';
const END = '/** Weighted points per component';

function load(appPath = path.join(__dirname, '..', '..', 'app.js')) {
  const src = fs.readFileSync(appPath, 'utf8');
  const a = src.indexOf(START), b = src.indexOf(END, a);
  if (a < 0 || b < 0) throw new Error('syllabus reader not found in app.js (markers moved?)');
  const ctx = {
    fold: (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/ı/g, 'i').replace(/İ/g, 'i'),
  };
  vm.createContext(ctx);
  vm.runInContext(`${src.slice(a, b)}\nthis.parseSyllabus = parseSyllabus;`, ctx, { filename: 'app.js (syllabus reader)' });
  return ctx.parseSyllabus;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', ndash: '–', mdash: '—', hellip: '…' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENT[e.toLowerCase()] ?? m;
});

/** HTML to text, a block element per line (the same breaks htmlToLines in app.js makes). */
function htmlText(html) {
  return decode(String(html)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/tr|\/li|\/div|\/h\d|\/table|\/ul|\/ol)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, ''))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** A card of the SU syllabus page by its header ("Assessment", "Policies"): the HTML up to the next card. */
function card(html, title) {
  const re = new RegExp(`<h\\d[^>]*>\\s*(?:<i[^>]*></i>)?\\s*${title}\\s*</h\\d>`, 'i');
  const m = re.exec(html);
  if (!m) return null;
  const rest = html.slice(m.index + m[0].length);
  const next = rest.search(/<!-- List styles -->|<div class="card">\s*<div class="card-header">/);
  return next < 0 ? rest : rest.slice(0, next);
}

/** The SU syllabus page (view.php): the Assessment table as it is, and rules / notes from the policies. */
function readSyllabusPage(html, parseSyllabus) {
  const assess = card(html, 'Assessment');
  if (!assess) return null;
  const comps = [];
  for (const row of assess.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) {
    const name = htmlText(row[1]);
    const weight = Number(htmlText(row[2]).replace('%', '').replace(',', '.'));
    if (!name || !Number.isFinite(weight)) continue;
    const n = parseInt(htmlText(row[3]), 10);
    comps.push({ name, weight, count: Math.min(Math.max(n || 1, 1), 30) });
  }
  const policies = card(html, 'Policies');
  const course = policies ? (/Course Policies:\s*<\/h5>\s*<div>([\s\S]*?)<\/div>\s*(?:<h5|$)/i.exec(policies) || [])[1] || '' : '';
  const intro = htmlText(assess.replace(/<table[\s\S]*?<\/table>/gi, '')).replace(/^The final grade for this course will be based on:\s*/i, '');
  const parsed = parseSyllabus(`${intro}\n${htmlText(course)}`, comps.length ? comps : null);
  return JSON.parse(JSON.stringify({         // plain objects of this realm, not the vm's
    comps: parsed.comps.map((c) => ({ name: c.name, weight: c.weight, count: c.items.length, ...(c.drop ? { drop: c.drop } : {}) })),
    rules: parsed.rules,
    notes: parsed.notes,
    pdf: /attachment\.php\?/.test(html),
  }));
}

module.exports = { load, readSyllabusPage, htmlText };
