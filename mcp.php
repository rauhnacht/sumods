<?php
/*
 * SUMods for AI assistants: a Model Context Protocol server at https://sumods.com/mcp
 *
 * One file, no database, no dependencies: every tool reads the same data/*.json the site shows. It only reads, keeps no
 * session, writes no log and never returns who booked a room. Runs on the shared hosting the site is deployed to
 * (.htaccess sends /mcp here); PHP 7.2 or newer.
 *
 * Speaks MCP 2026-07-28 (every request stands alone) and the handshake versions before it (2025-03-26 to 2025-11-25).
 * Try it locally:  php -S localhost:8080 mcp.php   then POST to http://localhost:8080/mcp      Tests: node tests/mcp.js
 */

const MCP_VERSION = '1.0.0';
const MODERN = ['2026-07-28'];
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SITE = 'https://sumods.com';
const LIVE_SEATS = 'https://seats.sumods.com';      // same as config.js
const MAX_BODY = 65536;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const META = 'io.modelcontextprotocol/';

class ToolError extends Exception {}                // a message for the assistant to act on
class RpcError extends Exception {
    public $http; public $data;
    function __construct($code, $message, $http = 400, $data = null) { parent::__construct($message, $code); $this->http = $http; $this->data = $data; }
}

/* ------------------------------------------------------------------ data */

function dataFile($name) {
    static $cache = [];
    if (!array_key_exists($name, $cache)) {
        $path = __DIR__ . '/data/' . $name . '.json';
        $cache[$name] = is_file($path) ? json_decode(file_get_contents($path), true) : null;
    }
    return $cache[$name];
}

function now() {
    $fixed = PHP_SAPI === 'cli-server' ? getenv('SUMODS_NOW') : false;      // tests pin the clock
    return new DateTimeImmutable($fixed ?: 'now', new DateTimeZone('Europe/Istanbul'));
}
function today() { return now()->format('Y-m-d'); }
function weekdayOf($date) { return (int) (new DateTimeImmutable($date))->format('N') - 1; }
function addDays($date, $n) { return (new DateTimeImmutable($date))->modify(($n < 0 ? '' : '+') . $n . ' days')->format('Y-m-d'); }
function hhmm($min) { return sprintf('%02d:%02d', intdiv($min, 60), $min % 60); }

function fold($s) {
    return strtolower(strtr((string) $s, ['ı' => 'i', 'İ' => 'i', 'ğ' => 'g', 'Ğ' => 'g', 'ü' => 'u', 'Ü' => 'u', 'ş' => 's', 'Ş' => 's',
        'ö' => 'o', 'Ö' => 'o', 'ç' => 'c', 'Ç' => 'c', 'â' => 'a', 'Â' => 'a', 'î' => 'i', 'Î' => 'i', 'û' => 'u', 'Û' => 'u', 'é' => 'e', 'É' => 'e']));
}

function termName($code) {
    $y = (int) substr($code, 0, 4);
    $part = ['01' => 'Fall', '02' => 'Spring', '03' => 'Summer'][substr($code, 4)] ?? '?';
    return "$part $y-" . ($y + 1);
}
function termCodes() { return array_column(dataFile('terms')['terms'], 'code'); }                   // newest first

/** The term whose classes or exams are on now, else the next one to start. */
function currentTerm() {
    $best = null;
    foreach (termCodes() as $t) {
        $cal = dataFile("$t-calendar");
        if ($cal && ($cal['examsEnd'] ?? $cal['classesEnd']) >= today()) $best = $t;
    }
    return $best ?: termCodes()[0];
}

/** "202602", "Spring 2026-2027", "spring", "current" and "next" all name a term. */
function resolveTerm($in, $default = null) {
    $codes = termCodes();
    $s = fold(trim((string) $in));
    if ($s === '') return $default ?: currentTerm();
    if ($s === 'current') return currentTerm();
    if ($s === 'next') {
        $later = array_filter($codes, function ($t) { return $t > currentTerm(); });
        if ($later) return min($later);
        throw new ToolError('The next term\'s schedule is not published yet. Newest: ' . termName($codes[0]) . " ({$codes[0]}).");
    }
    if (preg_match('/^\d{6}$/', $s) && in_array($s, $codes, true)) return $s;
    if (preg_match('/(fall|guz|spring|bahar|summer|yaz)/', $s, $m)) {
        $part = ['fall' => '01', 'guz' => '01', 'spring' => '02', 'bahar' => '02', 'summer' => '03', 'yaz' => '03'][$m[1]];
        $year = preg_match('/(20\d\d)\s*[-\/]\s*(20)?\d\d/', $s, $y) ? $y[1] : null;
        if (!$year && preg_match('/20\d\d/', $s, $y)) $year = $part === '01' ? $y[0] : (string) ($y[0] - 1);      // "Spring 2027" is 202602
        foreach ($codes as $t) if (substr($t, 4) === $part && (!$year || substr($t, 0, 4) === $year)) return $t;
    }
    throw new ToolError("No schedule for the term \"$in\". Available: " . implode(', ', array_map(function ($t) { return "$t (" . termName($t) . ')'; }, array_slice($codes, 0, 6))) . ' and earlier.');
}

function schedule($term) {
    static $terms = [];
    if (isset($terms[$term])) return $terms[$term];
    $raw = dataFile($term);
    if (!$raw) throw new ToolError("No schedule for $term.");
    $out = ['updated' => $raw['updated'], 'courses' => [], 'crn' => []];
    foreach ($raw['courses'] as $c) {
        foreach ($c['components'] as $ci => $comp) {
            foreach ($comp['sections'] as $si => $s) {
                $s['people'] = array_values(array_filter(array_map(function ($i) use ($raw) { return $raw['people'][$i] ?? null; }, $s['people'] ?? [])));
                $s['meetings'] = array_map(function ($m) use ($raw) { return [$m[0], $m[1], $m[2], $raw['places'][$m[3] ?? -1] ?? null]; }, $s['meetings'] ?? []);
                $c['components'][$ci]['sections'][$si] = $s;
                $out['crn'][$s['crn']] = [$c['code'], $ci, $si];
            }
        }
        $out['courses'][$c['code']] = $c;
    }
    return $terms[$term] = $out;
}

function courseFacts($code, $term = null) {
    $info = $term ? (dataFile("$term-info")['courses'][$code] ?? null) : null;
    return $info ?: (dataFile('info-all')['courses'][$code] ?? []);
}

/** "cs201", "CS-201" and "CS 201" are the same course. */
function normCode($in) {
    return preg_match('/^\s*([A-Za-z]{2,6})[\s_-]*(\d{2,5}[A-Za-z]?)\s*$/', (string) $in, $m) ? strtoupper($m[1]) . ' ' . strtoupper($m[2]) : strtoupper(trim((string) $in));
}

function knownCode($in) {
    $code = normCode($in);
    $all = dataFile('catalog')['courses'];
    if (isset($all[$code]) || isset(dataFile('info-all')['courses'][$code])) return $code;
    list($subject, $num) = explode(' ', $code . ' ');
    $near = array_values(array_filter(array_keys($all), function ($c) use ($subject, $num) { return strpos($c, "$subject ") === 0 && ($num === '' || $c[strlen($subject) + 1] === $num[0]); }));
    throw new ToolError("There is no course \"$in\" at Sabancı University in the terms SUMods has (Fall 2018 on)." . ($near ? ' Similar codes: ' . implode(', ', array_slice($near, 0, 15)) . '.' : ' Use search_courses to find it.'));
}

/* ----------------------------------------------------------------- seats */

function fetchLiveSeats($term, $crns) {
    if (getenv('SUMODS_OFFLINE') || !function_exists('curl_init')) return null;
    $ch = curl_init(LIVE_SEATS . "/?term=$term&crns=" . implode(',', array_slice($crns, 0, 12)));
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 9]);
    $body = curl_exec($ch);
    return $body ? json_decode($body, true) : null;
}

/** [seats by CRN as [capacity, taken, left, …], when they were read]. Live only for the one course somebody asks about. */
function seatsFor($term, $crns, $live = false) {
    $file = dataFile("$term-seats");
    $rows = $file ? array_intersect_key($file['seats'], array_flip($crns)) : [];
    $at = $rows ? ($file['fullPassAt'] ?? $file['updated']) : null;
    if ($live && $file && count($crns) <= 12) {
        $got = fetchLiveSeats($term, $crns);
        $fresh = array_filter($got['seats'] ?? [], 'is_array');
        if ($fresh) { $rows = $fresh + $rows; if (count($fresh) === count($crns)) $at = $got['updated']; }
    }
    return [$rows, $at];
}
function seatText($row) {
    if (!$row) return null;
    return $row[2] > 0 ? "{$row[2]} of {$row[0]} left" : "full ({$row[1]} of {$row[0]})" . (($row[5] ?? 0) > 0 ? ", {$row[5]} waitlist places" : '');
}

/* ------------------------------------------------------------ timetables */

function meetingText($meetings) {
    if (!$meetings) return 'time not announced';
    return implode('; ', array_map(function ($m) { return substr(DAYS[$m[0]], 0, 3) . ' ' . hhmm($m[1]) . '-' . hhmm($m[2]) . ($m[3] ? " {$m[3]}" : ''); }, $meetings));
}
function linkLetter($group) { return preg_match('/^([A-Za-z]+)\d+$/', $group, $m) ? strtoupper($m[1]) : null; }

/** Every way to take one course: a lecture and one section of each other component. Lecture B goes with B1, B2… when groups are lettered. */
function combosOf($course, $fixed, $seats, $skipFull) {
    $comps = $course['components'];
    $lectureGroups = [];
    foreach ($comps as $c) if ($c['type'] === '') foreach ($c['sections'] as $s) $lectureGroups[strtoupper($s['group'])] = true;
    $pool = [];
    foreach ($comps as $i => $c) {
        $list = [];
        foreach ($c['sections'] as $s) {
            $s['comp'] = $i;
            $s['full'] = isset($seats[$s['crn']]) && $seats[$s['crn']][2] <= 0 ? 1 : 0;
            if (in_array($s['crn'], $fixed, true)) { $list = [$s]; break; }
            $list[] = $s;
        }
        if ($skipFull) { $open = array_filter($list, function ($s) { return !$s['full']; }); if ($open) $list = $open; }
        usort($list, function ($a, $b) { return $a['full'] - $b['full'] ?: strcmp($a['group'], $b['group']); });
        $pool[$i] = $list;
    }
    $order = array_keys($comps);
    usort($order, function ($a, $b) use ($comps) { return ($comps[$a]['type'] !== '') - ($comps[$b]['type'] !== '') ?: $a - $b; });
    $combos = [];
    $walk = function ($i, $picked) use (&$walk, &$combos, $order, $pool, $comps, $lectureGroups) {
        if (count($combos) >= 1500) return;
        if ($i === count($order)) {
            $meetings = []; $full = 0; $penalty = 0;
            foreach ($picked as $s) {
                foreach ($s['meetings'] as $m) $meetings[] = $m;
                $full += $s['full'];
                $letter = linkLetter($s['group']);
                if ($comps[$s['comp']]['type'] !== '' && $letter && isset($lectureGroups[$letter]) && $comps[$picked[0]['comp']]['type'] === '' && strtoupper($picked[0]['group']) !== $letter) $penalty += 1;
            }
            $combos[] = ['sections' => $picked, 'meetings' => $meetings, 'full' => $full, 'penalty' => $penalty];
            return;
        }
        $list = $pool[$order[$i]];
        if ($picked && $comps[$picked[0]['comp']]['type'] === '') {
            $group = strtoupper($picked[0]['group']);
            $fits = array_filter($list, function ($s) use ($group, $lectureGroups) { $l = linkLetter($s['group']); return !$l || !isset($lectureGroups[$l]) || $l === $group; });
            if ($fits) $list = $fits;
        }
        $seen = [];
        foreach ($list as $s) {                                                     // same hours: one is enough
            $sig = json_encode(array_map(function ($m) { return array_slice($m, 0, 3); }, $s['meetings']));
            if (isset($seen[$sig])) continue;
            $seen[$sig] = true;
            $walk($i + 1, array_merge($picked, [$s]));
        }
    };
    $walk(0, []);
    return $combos;
}

/** The site's optimiser: best combinations of sections, fewest clashes first, then the student's wishes. */
function optimise($sets, $o, $keep) {
    usort($sets, function ($a, $b) { return count($a) - count($b); });
    foreach ($sets as &$set) usort($set, function ($a, $b) { return $a['full'] - $b['full'] ?: $a['penalty'] - $b['penalty'] ?: count(array_unique(array_column($a['meetings'], 0))) - count(array_unique(array_column($b['meetings'], 0))); });
    unset($set);
    $busy = array_fill(0, 7, []);
    foreach ($o['events'] as $e) $busy[$e[0]][] = [$e[1], $e[2]];
    $results = []; $picks = []; $clashes = 0; $nodes = 0; $cutoff = INF; $until = microtime(true) + 3;
    $dayCost = $o['fewer_days'] ? 1200 : 0;
    $score = function () use (&$busy, &$picks, &$clashes, $o, $dayCost) {
        $n = $clashes * 200000;
        foreach ($picks as $p) $n += $p['full'] * 400000 + $p['penalty'] * 40000;
        foreach ($busy as $d => $list) {
            if (!$list) continue;
            sort($list);
            $n += $dayCost + (in_array($d, $o['free_days'], true) ? 9000 : 0);
            $end = null; $last = 0; $lunch = false;
            foreach ($list as $m) {
                if ($end !== null && $m[0] > $end) $n += max(0, $m[0] - $end - 10);
                $end = max((int) $end, $m[1]);
                if ($m[0] < 840 && $m[1] > 720) $lunch = true;
            }
            if ($o['earliest'] && $list[0][0] < $o['earliest']) $n += 2500;
            if ($o['latest'] && $end > $o['latest']) $n += 2500;
            if ($o['lunch_break'] && $lunch) $n += 1500;
        }
        return $n;
    };
    $dfs = function ($i) use (&$dfs, &$busy, &$picks, &$clashes, &$nodes, &$cutoff, &$results, $sets, $o, $keep, $score, $until, $dayCost) {
        if ($i === count($sets)) {
            $results[] = ['score' => $score(), 'picks' => $picks];
            usort($results, function ($a, $b) { return $a['score'] <=> $b['score']; });
            $results = array_slice($results, 0, $keep);
            if (count($results) === $keep) $cutoff = $results[$keep - 1]['score'];
            return;
        }
        $floor = $clashes * 200000;
        foreach ($busy as $d => $list) if ($list) $floor += $dayCost + (in_array($d, $o['free_days'], true) ? 9000 : 0);
        if ($floor > $cutoff) return;
        foreach ($sets[$i] as $combo) {
            if (++$nodes > 150000 || ($nodes % 256 === 0 && microtime(true) > $until)) return;
            $before = $busy; $was = $clashes;
            foreach ($combo['meetings'] as $m) {
                foreach ($busy[$m[0]] as $b) if ($m[1] < $b[1] && $b[0] < $m[2]) $clashes += 1;
                $busy[$m[0]][] = [$m[1], $m[2]];
            }
            $picks[$i] = $combo;
            $dfs($i + 1);
            unset($picks[$i]);
            $busy = $before; $clashes = $was;
        }
    };
    $dfs(0);
    return $results;
}

/** A set of sections as a week, with its clashes, credits and a link that opens it on the site. */
function describeWeek($term, $crns, $events = []) {
    $s = schedule($term);
    list($seats) = seatsFor($term, $crns);
    $blocks = []; $rows = []; $su = 0; $ects = 0; $seen = [];
    foreach ($crns as $crn) {
        list($code, $ci, $si) = $s['crn'][$crn];
        $comp = $s['courses'][$code]['components'][$ci]; $sec = $comp['sections'][$si];
        $rows[] = array_filter(['crn' => $crn, 'course' => $code, 'title' => isset($seen[$code]) ? null : $s['courses'][$code]['title'], 'part' => $comp['label'], 'group' => $sec['group'] === '0' ? null : $sec['group'],
            'instructors' => implode(', ', $sec['people']), 'seats' => seatText($seats[$crn] ?? null), 'time' => $sec['meetings'] ? null : 'not announced']);
        if (!isset($seen[$code])) { $seen[$code] = true; $su += $s['courses'][$code]['credits'] ?? 0; $ects += courseFacts($code, $term)['ects'] ?? 0; }
        foreach ($sec['meetings'] as $m) $blocks[] = [$m[0], $m[1], $m[2], $m[3], $code . ' ' . $comp['label'] . ($sec['group'] === '0' ? '' : " {$sec['group']}")];
    }
    foreach ($events as $e) $blocks[] = [$e[0], $e[1], $e[2], null, $e[3]];
    sort($blocks);
    $week = []; $clashes = [];
    foreach ($blocks as $i => $b) {
        $week[DAYS[$b[0]]][] = hhmm($b[1]) . '-' . hhmm($b[2]) . " {$b[4]}" . ($b[3] ? " ({$b[3]})" : '');
        for ($j = $i + 1; $j < count($blocks) && $blocks[$j][0] === $b[0] && $blocks[$j][1] < $b[2]; $j++) {
            $clashes[] = DAYS[$b[0]] . ' ' . hhmm($blocks[$j][1]) . '-' . hhmm(min($b[2], $blocks[$j][2])) . ": {$b[4]} and {$blocks[$j][4]}";
        }
    }
    $free = array_values(array_diff(array_slice(DAYS, 0, 5), array_keys($week)));
    return ['clashes' => $clashes, 'free_days' => $free, 'su_credits' => $su, 'ects' => $ects, 'week' => $week ?: new stdClass(), 'sections' => $rows, 'open_in_sumods' => SITE . "/#share/$term/" . implode('.', $crns)];
}

/* ----------------------------------------------------------------- tools */

function toolSearch($a) {
    $term = resolveTerm($a['term'] ?? '');
    $s = schedule($term);
    $limit = max(1, min(50, (int) ($a['limit'] ?? 15)));
    $only = null; $from = null;
    if (!empty($a['program'])) {
        $prog = programme($a['program'], $a['entry_term'] ?? null);
        $want = fold($a['requirement'] ?? '');
        $only = []; $names = [];
        foreach ($prog['groups'] as $g) {
            if ($want !== '' && strpos(fold($g['name']), $want) === false && $g['kind'] !== $want) continue;
            $names[] = $g['name'];
            foreach ($g['courses'] ?? [] as $slot) foreach ((array) $slot as $c) $only[$c] = true;
        }
        if (!$names) throw new ToolError("{$prog['name']} has no requirement called \"{$a['requirement']}\". It has: " . implode(', ', array_column($prog['groups'], 'name')) . '.');
        $from = "{$prog['name']}: " . implode(', ', $names) . ' (entry ' . termName($prog['entry']) . ')';
    }
    $q = fold(trim($a['query'] ?? '')); $code = str_replace(' ', '', fold(normCode($a['query'] ?? '')));
    $words = preg_split('/[^a-z0-9]+/', $q, -1, PREG_SPLIT_NO_EMPTY);
    $subject = strtoupper(trim($a['subject'] ?? '')); $who = fold(trim($a['instructor'] ?? '')); $level = fold($a['level'] ?? '');
    $hits = [];
    foreach ($s['courses'] as $c) {
        if ($only !== null && !isset($only[$c['code']])) continue;
        list($subj, $num) = explode(' ', $c['code']);
        if ($subject && $subj !== $subject) continue;
        $grad = $num[0] >= '5';
        if ($level === 'undergraduate' && ($grad || $num[0] === '0') || $level === 'graduate' && !$grad) continue;
        $people = []; $crns = [];
        foreach ($c['components'] as $i => $comp) foreach ($comp['sections'] as $sec) { foreach ($sec['people'] as $p) $people[$p] = true; if ($i === 0) $crns[] = $sec['crn']; }
        $people = array_keys($people); $names = fold(implode(' | ', $people));
        if ($who && strpos($names, $who) === false) continue;
        $score = 1;
        if ($words) {
            $facts = courseFacts($c['code'], $term); $short = str_replace(' ', '', fold($c['code'])); $title = fold($c['title']); $desc = fold($facts['desc'] ?? '');
            $score = $short === $code ? 1000 : ($code !== '' && strpos($short, $code) === 0 ? 300 : 0);
            $all = 0;
            foreach ($words as $w) {
                $n = strpos($title, $w) !== false ? 40 : (strpos($names, $w) !== false ? 30 : (strpos($desc, $w) !== false ? 8 : 0));
                if ($n) $all += 1;
                $score += $n;
            }
            if ($score < 300 && $all < count($words)) continue;                     // every word has to be somewhere
        }
        list($seats) = seatsFor($term, $crns);
        $left = $seats ? array_sum(array_map(function ($r) { return max(0, $r[2]); }, $seats)) : null;
        if (!empty($a['open_seats_only']) && $left === 0) continue;
        $hits[] = [$score, $c, $people, $left, count($crns)];
    }
    usort($hits, function ($a, $b) { return $b[0] - $a[0] ?: strcmp($a[1]['code'], $b[1]['code']); });
    list(, $at) = seatsFor($term, array_keys($s['crn']));
    return array_filter(['term' => termName($term) . " ($term)", 'from' => $from, 'found' => count($hits), 'shown' => min($limit, count($hits)), 'seats_read' => $at,
        'courses' => array_map(function ($h) use ($term) {
            $f = courseFacts($h[1]['code'], $term);
            return array_filter(['code' => $h[1]['code'], 'title' => $h[1]['title'], 'su_credits' => $h[1]['credits'] ?? null, 'ects' => $f['ects'] ?? null, 'instructors' => implode(', ', array_slice($h[2], 0, 6)),
                $h[1]['components'][0]['label'] === 'Lecture' ? 'lecture_sections' : 'sections' => $h[4], 'seats_left' => $h[3], 'prerequisite' => plainPrereq($f['prereqCodes'] ?? null)], function ($v) { return $v !== null && $v !== ''; });
        }, array_slice($hits, 0, $limit))], function ($v) { return $v !== null; });
}

/** [["MATH 201","MATH 212"],["MATH 203"]] → "(MATH 201 or MATH 212) and MATH 203" */
function plainPrereq($groups) {
    if (!$groups) return null;
    return implode(' and ', array_map(function ($g) use ($groups) { return count($g) > 1 && count($groups) > 1 ? '(' . implode(' or ', $g) . ')' : implode(' or ', $g); }, $groups));
}

function toolCourse($a) {
    $code = knownCode($a['course'] ?? '');
    $term = resolveTerm($a['term'] ?? '');
    $c = schedule($term)['courses'][$code] ?? null;
    $facts = courseFacts($code, $term); $cat = dataFile('catalog')['courses'][$code] ?? ['terms' => []];
    $runs = $cat['terms'] ?? []; $usual = [];
    foreach (['01' => 'Fall', '02' => 'Spring', '03' => 'Summer'] as $part => $name) {
        $seen = array_slice(array_filter(dataFile('catalog')['terms'], function ($t) use ($part, $runs) { return substr($t, 4) === $part && $runs && $t >= min($runs); }), 0, 3);
        if ($seen) $usual[$name] = count(array_intersect($seen, $runs)) . ' of the last ' . count($seen);
    }
    $out = ['code' => $code, 'title' => $c['title'] ?? $cat['title'] ?? null, 'term' => termName($term) . " ($term)", 'offered_this_term' => (bool) $c,
        'su_credits' => $c['credits'] ?? $facts['credits'] ?? null, 'ects' => $facts['ects'] ?? null, 'engineering_ects' => $facts['eng'] ?? null, 'basic_science_ects' => $facts['bs'] ?? null,
        'description' => $facts['desc'] ?? null, 'prerequisite' => $facts['prereq'] ?? 'none listed', 'corequisite' => $facts['coreq'] ?? null, 'offered_in' => $usual,
        'last_offered' => $c || !$runs ? null : termName(max($runs))];
    if ($c) {
        $crns = [];
        foreach ($c['components'] as $comp) foreach ($comp['sections'] as $sec) $crns[] = $sec['crn'];
        list($seats, $at) = seatsFor($term, $crns, true);
        $out['seats_read'] = $at;
        foreach ($c['components'] as $comp) foreach ($comp['sections'] as $sec) {
            $out['sections'][$comp['label']][] = array_filter(['crn' => $sec['crn'], 'group' => $sec['group'] === '0' ? null : $sec['group'], 'times' => meetingText($sec['meetings']), 'instructors' => implode(', ', $sec['people']), 'seats' => seatText($seats[$sec['crn']] ?? null)]);
        }
        $reg = dataFile("$term-regdays")['courses'][$code] ?? null;
        if ($reg) $out['who_can_register'] = array_combine(array_map(function ($d) { return "day $d"; }, array_keys($reg['days'])), array_map(function ($d) { return $d === 'ALL' ? 'everyone' : (is_array($d) ? implode(', ', $d) : $d); }, $reg['days']));
        if (in_array($code, dataFile('special-approval')['courses'] ?? [], true)) $out['special_approval'] = 'Registration needs special approval.';
    }
    // how it is graded: this term's syllabi, else the newest earlier ones
    foreach (array_filter(termCodes(), function ($t) use ($term) { return $t <= $term; }) as $t) {
        $syl = dataFile("$t-syllabi")['courses'][$code] ?? null;
        if (!$syl) continue;
        $same = [];
        foreach ($syl as $group => $y) {
            $parts = array_map(function ($p) { return "{$p['name']} {$p['weight']}%" . (($p['count'] ?? 1) > 1 ? " ({$p['count']})" : ''); }, $y['comps'] ?? []);
            $rules = array_column($y['rules'] ?? [], 'text');
            if ($parts || $rules) $same[json_encode([$parts, $rules])][] = $group;
        }
        if (!$same) continue;
        foreach ($same as $k => $groups) { list($parts, $rules) = json_decode($k, true); $out['grading'][] = array_filter(['groups' => $groups === ['0'] || $groups === [0] ? null : implode(', ', $groups), 'parts' => implode(', ', $parts), 'rules' => $rules]); }
        $out['grading_from'] = termName($t) . ' syllabus';
        break;
    }
    $exams = array_values(array_filter(dataFile("$term-exams")['exams'] ?? [], function ($e) use ($code) { return $e['code'] === $code; }));
    if ($exams) $out['final_exam'] = array_map('examRow', mergeExams($exams));
    $out['page'] = SITE . '/#course/' . str_replace(' ', '', $code) . ($c ? "/$term" : '');
    return array_filter($out, function ($v) { return $v !== null && $v !== []; });
}

function fixedCrns($term, $list) {
    $s = schedule($term); $crns = []; $bad = [];
    foreach (asList($list) as $crn) { if (isset($s['crn'][$crn])) $crns[] = (string) $crn; else $bad[] = $crn; }
    return [array_values(array_unique($crns)), $bad];
}

function toolPlan($a) {
    $term = resolveTerm($a['term'] ?? '');
    $s = schedule($term);
    list($fixed, $bad) = fixedCrns($term, $a['keep_crns'] ?? []);
    if ($bad) throw new ToolError('Not sections of ' . termName($term) . ': CRN ' . implode(', ', $bad) . '.');
    $codes = array_map('normCode', asList($a['courses'] ?? []));
    foreach ($fixed as $crn) $codes[] = $s['crn'][$crn][0];
    $codes = array_values(array_unique($codes));
    if (!$codes) throw new ToolError('Give at least one course code in "courses".');
    if (count($codes) > 12) throw new ToolError('At most 12 courses at once.');
    foreach ($codes as $c) if (!isset($s['courses'][$c])) { knownCode($c); throw new ToolError("$c is not offered in " . termName($term) . '. get_course shows when it usually runs.'); }
    $free = [];
    foreach (asList($a['free_days'] ?? []) as $d) $free[] = dayIndex($d);
    $o = ['free_days' => $free, 'earliest' => clock($a['earliest'] ?? null), 'latest' => clock($a['latest'] ?? null), 'lunch_break' => !empty($a['lunch_break']), 'fewer_days' => !empty($a['fewer_days']), 'events' => busyEvents($a['busy'] ?? [])];
    $skip = !array_key_exists('avoid_full', $a) || $a['avoid_full'];
    list($seats, $at) = seatsFor($term, array_keys($s['crn']));
    $sets = [];
    foreach ($codes as $c) $sets[] = combosOf($s['courses'][$c], $fixed, $skip ? $seats : [], $skip);
    $results = optimise($sets, $o, max(1, min(5, (int) ($a['options'] ?? 3))));
    $options = [];
    foreach ($results as $r) {
        $crns = [];
        foreach ($codes as $c) foreach ($r['picks'] as $p) foreach ($p['sections'] as $sec) if ($s['crn'][$sec['crn']][0] === $c) $crns[] = $sec['crn'];
        $d = describeWeek($term, $crns, $o['events']);
        $missed = [];
        foreach ($free as $f) if (isset(((array) $d['week'])[DAYS[$f]])) $missed[] = DAYS[$f] . ' is not free';
        $times = [];
        foreach ($r['picks'] as $p) foreach ($p['meetings'] as $m) $times[] = $m;
        if ($times && $o['earliest'] && min(array_column($times, 1)) < $o['earliest']) $missed[] = 'some classes start before ' . hhmm($o['earliest']);
        if ($times && $o['latest'] && max(array_column($times, 2)) > $o['latest']) $missed[] = 'some classes end after ' . hhmm($o['latest']);
        if ($missed) $d = ['wishes_not_met' => $missed] + $d;
        $options[] = $d;
    }
    $note = $options && $options[0]['clashes'] ? 'No combination of sections avoids every clash; these clash least.' : null;
    return array_filter(['term' => termName($term) . " ($term)", 'seats_read' => $at, 'note' => $note, 'options' => $options], function ($v) { return $v !== null; });
}

function toolRead($a) {
    $events = []; $list = asList($a['crns'] ?? []); $term = $a['term'] ?? '';
    if (!empty($a['link'])) {
        if (!preg_match('~#share/(\d{6})/([\d.]*)(?:/e=(\S*))?~', $a['link'], $m)) throw new ToolError('That is not a SUMods share link. On the timetable, Share copies one: ' . SITE . '/#share/<term>/<crns>.');
        $term = $m[1]; $list = array_filter(explode('.', $m[2]));
        foreach (array_filter(explode('~', $m[3] ?? '')) as $e) {
            $f = explode(',', $e);
            if (count($f) >= 5 && ctype_digit($f[0]) && $f[0] < 7) $events[] = [(int) $f[0], (int) $f[1], (int) $f[2], rawurldecode($f[4])];
        }
    }
    $term = resolveTerm($term);
    list($crns, $bad) = fixedCrns($term, $list);
    if (!$crns && !$events) throw new ToolError('No sections of ' . termName($term) . ' in that. Give a SUMods share link, or CRNs with their term.');
    $s = schedule($term); $codes = []; $missing = [];
    foreach ($crns as $crn) { list($code, $ci) = $s['crn'][$crn]; $codes[$code][$ci] = true; }
    foreach ($codes as $code => $have) foreach ($s['courses'][$code]['components'] as $i => $comp) if (!isset($have[$i])) $missing[] = "$code {$comp['label']}";
    $out = ['term' => termName($term) . " ($term)"] + describeWeek($term, $crns, $events);
    if ($events) $out['open_in_sumods'] .= '/e=' . $m[3];
    if ($bad) $out['not_in_this_term'] = $bad;
    if ($missing) $out['parts_not_chosen'] = $missing;
    $exams = examsOf($term, array_keys($codes), $crns);
    if ($exams) $out['final_exams'] = $exams;
    return $out;
}

/** The exam rows of some courses, dropping other sections' rows when the CRNs say which section it is; clashes are marked. */
function examsOf($term, $codes, $crns = []) {
    $s = schedule($term); $groups = [];
    foreach ($crns as $crn) { list($code, $ci, $si) = $s['crn'][$crn]; $groups[$code][] = strtoupper($s['courses'][$code]['components'][$ci]['sections'][$si]['group']); }
    $rows = [];
    foreach (dataFile("$term-exams")['exams'] ?? [] as $e) {
        if (!in_array($e['code'], $codes, true)) continue;
        $sec = strtoupper((string) ($e['section'] ?? ''));
        if ($sec !== '' && $sec !== '0' && isset($groups[$e['code']]) && !in_array($sec, $groups[$e['code']], true)) continue;
        $rows[] = $e;
    }
    usort($rows, function ($a, $b) { return strcmp($a['date'], $b['date']) ?: (int) $a['start'] - (int) $b['start']; });
    if (!$crns) $rows = mergeExams($rows);
    return array_map(function ($e) use ($rows, $crns) {
        $r = ['course' => $e['code']] + examRow($e);
        foreach ($crns ? $rows : [] as $o) if ($o['code'] !== $e['code'] && $o['date'] === $e['date'] && $e['start'] !== null && $o['start'] !== null && $o['start'] < $e['end'] && $e['start'] < $o['end']) $r['clashes_with'] = $o['code'];
        return $r;
    }, $rows);
}
/** Sections of a course that sit the same exam in the same rooms are one line. */
function mergeExams($rows) {
    $out = [];
    foreach ($rows as $e) {
        $places = splitRooms($e['place']); sort($places);
        $k = implode('|', [$e['code'], $e['date'], $e['start'], implode(',', $places)]);
        if (isset($out[$k])) $out[$k]['section'] .= ", {$e['section']}"; else $out[$k] = $e;
    }
    return array_values($out);
}
function examRow($e) {
    $places = splitRooms($e['place']);
    if (count($places) > 8) $e['place'] = count($places) . ' rooms, including ' . implode(', ', array_slice($places, 0, 5)) . '. The instructor announces which one is yours';
    return array_filter(['section' => $e['section'] === '0' ? null : $e['section'], 'date' => $e['date'] . ' ' . substr(DAYS[weekdayOf($e['date'])], 0, 3), 'time' => $e['start'] === null ? 'not announced' : hhmm($e['start']) . '-' . hhmm($e['end']), 'place' => $e['place']]);
}

function toolExams($a) {
    $codes = array_map('knownCode', asList($a['courses'] ?? []));
    if (!$codes) throw new ToolError('Give at least one course code in "courses".');
    $term = resolveTerm($a['term'] ?? '');
    $cal = dataFile("$term-calendar"); $file = dataFile("$term-exams");
    $out = ['term' => termName($term) . " ($term)", 'exam_period' => $cal && !empty($cal['examsStart']) ? "{$cal['examsStart']} to {$cal['examsEnd']}" : null];
    if (!$file) return array_filter($out) + ['note' => 'The final exam schedule of this term is not published yet.'];
    $rows = examsOf($term, $codes);
    $none = array_values(array_diff($codes, array_column($rows, 'course')));
    return array_filter($out + ['updated' => $file['updated'], 'exams' => $rows, 'no_exam_listed' => $none]);
}

/* rooms: the same rules as the Rooms page in app.js (which rooms a student can look for, and their aliases) */
function canonRoom($r) { return preg_replace(['/^Altunizade Campus\s+/', '/^Art and Research Center\s+/'], ['ALT ', 'SUSAM '], trim($r)); }
function splitRooms($place) {
    $out = [];
    foreach (preg_split('~\s+/\s+|,\s*~', (string) $place, -1, PREG_SPLIT_NO_EMPTY) as $r) $out[] = canonRoom($r);
    return $out;
}

/** Weeks without classes that the university's data doesn't show, kept by hand in data/no-classes.json. */
function classBreak($code, $date) {
    foreach (dataFile('no-classes') ?? [] as $x) if (strpos($code, $x['codes']) === 0 && $date >= $x['from'] && $date <= $x['to']) return $x['note'];
    return null;
}

/** Which weekday's classes a date runs, by term: null outside classes and on days off, the replaced weekday on make-up Saturdays. */
function classDay($date) {
    foreach (termCodes() as $t) {
        $cal = dataFile("$t-calendar");
        if (!$cal || $date < $cal['classesStart'] || $date > ($cal['examsEnd'] ?? $cal['classesEnd'])) continue;
        if ($date > $cal['classesEnd']) return [$t, [], 'exam period'];
        foreach ($cal['holidays'] as $h) if ($h['date'] === $date) return [$t, [], $h['name']];
        foreach ($cal['makeups'] ?? [] as $m) if ($m['date'] === $date) {
            $days = array_map(function ($x) { return weekdayOf($x['date']); }, $m['source']);
            return [$t, array_unique(array_merge([weekdayOf($date)], $days)), 'make-up day, runs ' . implode(' and ', array_map(function ($d) { return DAYS[$d]; }, array_unique($days))) . ' classes'];
        }
        return [$t, [weekdayOf($date)], null];
    }
    return [null, [], 'no classes on this date'];
}

function toolRooms($a) {
    $date = dateOf($a['date'] ?? 'today');
    $from = clock($a['from'] ?? null); $to = clock($a['to'] ?? null);
    if ($from === null) $from = $date === today() ? (int) now()->format('H') * 60 + (int) now()->format('i') : 520;
    if ($to === null) $to = min(1439, $from + 60);
    if ($to <= $from) throw new ToolError('"to" has to be later than "from".');
    $want = strtoupper(trim($a['building'] ?? ''));
    $want = ['SBS' => 'FMAN', 'SOM' => 'FMAN', 'IC' => 'INFORMATION CENTER'][$want] ?? $want;
    list($term, $days, $why) = classDay($date);
    $bk = dataFile('bookings') ?: ['rooms' => [], 'bookings' => [], 'from' => '9999', 'to' => '0000'];
    $covered = $date >= $bk['from'] && $date <= $bk['to']; $dow = weekdayOf($date);
    $busy = []; $taught = []; $codes = []; $breaks = []; $dated = [];
    // The schedule lists every group of the term, also those that met only in its first weeks (the preparatory year changes groups half-way):
    // where the room's bookings are known, only the classes booked on the date count.
    if ($covered) foreach ($bk['bookings'] as $b) if (ctype_digit((string) $b['id'])) foreach (splitRooms($b['room']) as $r) {
        $dated[$r] = $dated[$r] ?? [];
        if ($date >= $b['from'] && $date <= $b['to']) foreach ($b['days'] as $d) $dated[$r]["{$b['id']} $d {$b['start']}"] = true;
    }
    if ($term) {
        foreach (schedule($term)['courses'] as $c) foreach ($c['components'] as $comp) foreach ($comp['sections'] as $sec) foreach ($sec['meetings'] as $m) foreach (splitRooms($m[3]) as $r) {
            $taught[$r] = true;
            $codes[$sec['crn']] = $c['code'];
            if (!in_array($m[0], $days, true) || (isset($dated[$r]) && !isset($dated[$r]["{$sec['crn']} {$m[0]} {$m[1]}"]))) continue;
            if ($pause = classBreak($c['code'], $date)) { if ($want === '' || strpos($r, "$want ") === 0) $breaks[$pause] = true; continue; }
            $busy[$r][] = [$m[1], $m[2]];
        }
        foreach (dataFile("$term-exams")['exams'] ?? [] as $e) if ($e['date'] === $date && $e['start'] !== null) foreach (splitRooms($e['place']) as $r) $busy[$r][] = [$e['start'], $e['end']];
    }
    $holiday = $term && in_array($date, array_column(dataFile("$term-calendar")['holidays'], 'date'), true);
    foreach ($bk['bookings'] as $b) {
        if ($date < $b['from'] || $date > $b['to'] || !in_array($dow, $b['days'], true)) continue;
        if (ctype_digit((string) $b['id'])) {           // a class: not on a day off
            if ($holiday) continue;
            if (classBreak($codes[$b['id']] ?? '', $date)) continue;
        }
        foreach (splitRooms($b['room']) as $r) $busy[$r][] = [$b['start'], $b['end']];
    }
    foreach ($busy as $r => $list) if (preg_match('~^(\S+) (\w+)/(\w+)$~', $r, $m)) foreach ([$m[2], $m[3]] as $n) $busy["{$m[1]} $n"] = array_merge($busy["{$m[1]} $n"] ?? [], $list);      // FENS G049/G050 are one room and two
    $rooms = [];
    foreach ($bk['rooms'] as $r => $info) $rooms[canonRoom($r)] = $info;
    $rooms += array_fill_keys(array_keys($taught), []);
    $out = []; $min = (int) ($a['min_capacity'] ?? 0);
    foreach ($rooms as $r => $info) {
        $cut = strrpos($r, ' '); $building = $cut ? substr($r, 0, $cut) : $r;
        if (in_array($building, ['KCC', 'OUT', 'SC', 'SUNUM', 'COA'], true) || !$cut || ($building === 'UC' && $r !== 'UC G030') || ($building === 'SUSAM' && !isset($taught[$r]))) continue;
        if ($building === 'FASS' && isset($info['cat']) && !preg_match('/Classroom|Auditorium/', $info['cat'])) continue;
        if ($building === 'FENS' && ($info['cat'] ?? '') === 'Laboratory' && !isset($taught[$r])) continue;
        if ($want !== '' && strtoupper($building) !== $want) continue;
        if ($min && ($info['cap'] ?? 0) < $min) continue;
        $next = null;
        foreach ($busy[$r] ?? [] as $b) {
            if ($b[0] < $to && $from < $b[1]) continue 2;
            if ($b[0] >= $to && ($next === null || $b[0] < $next)) $next = $b[0];
        }
        $out[] = array_filter(['room' => $r, 'capacity' => $info['cap'] ?? null, 'type' => $info['desc'] ?? null, 'free_until' => $next === null ? 'end of the day' : hhmm($next)]);
    }
    usort($out, function ($a, $b) { return strnatcmp($a['room'], $b['room']); });
    return array_filter(['date' => "$date " . DAYS[$dow], 'window' => hhmm($from) . '-' . hhmm($to), 'day_note' => implode(' ', array_filter(array_merge([$why], array_keys($breaks)))) ?: null, 'free_rooms' => count($out), 'rooms' => array_slice($out, 0, 60),
        'note' => ($covered ? 'Counts classes, finals and room bookings. A free room can still be locked or in use.' : 'Room bookings are only complete from ' . $bk['from'] . ' to ' . $bk['to'] . '; outside those dates some are missing here.')
            . ($want === 'SL' && $term && !$breaks ? ' SL rooms count as in use whenever the preparatory year is timetabled; its weeks without classes are not in the university\'s data, so more of them may be empty.' : '')], function ($v) { return $v !== null; });
}

function toolDates($a) {
    $term = resolveTerm($a['term'] ?? '');
    $c = dataFile("$term-calendar");
    if (!$c) throw new ToolError('SUMods has no academic calendar for ' . termName($term) . '. It has: ' . implode(', ', array_map('termName', array_filter(termCodes(), function ($t) { return dataFile("$t-calendar") !== null; }))) . '.');
    $t = today();
    $week = $t >= $c['classesStart'] && $t <= $c['classesEnd'] ? intdiv((int) (new DateTimeImmutable($c['classesStart']))->modify('monday this week')->diff(new DateTimeImmutable($t))->days, 7) + 1 : null;
    return array_filter(['today' => "$t " . DAYS[weekdayOf($t)], 'term' => termName($term) . " ($term)", 'week_of_classes_now' => $week, 'registration' => $c['registrationDays'] ?? null, 'classes' => "{$c['classesStart']} to {$c['classesEnd']}",
        'add_drop' => isset($c['addDropStart']) ? "{$c['addDropStart']} to {$c['addDropEnd']}" : null, 'final_exams' => isset($c['examsStart']) ? "{$c['examsStart']} to {$c['examsEnd']}" : null,
        'days_off' => array_map(function ($h) { return "{$h['date']} {$h['name']}"; }, $c['holidays'] ?? []),
        'half_days' => array_map(function ($h) { return "{$h['date']} {$h['from']}-{$h['to']}"; }, $c['partial'] ?? []),
        'make_up_days' => array_map(function ($m) { return "{$m['date']} makes up for " . implode(', ', array_map(function ($s) { return $s['date'] . ' ' . DAYS[weekdayOf($s['date'])]; }, $m['source'])); }, $c['makeups'] ?? []),
        'source' => $c['source']]);
}

function programme($in, $entry) {
    $list = dataFile('programs/index')['programs']; $q = fold(trim((string) $in)); $hit = null;
    $alias = ['cs' => 'BSCS', 'ee' => 'BSEE', 'ie' => 'BSMS', 'mat' => 'BSMAT', 'me' => 'BSME', 'bio' => 'BSBIO', 'dsa' => 'BSDSA', 'econ' => 'BAECON', 'man' => 'BAMAN', 'psir' => 'BAPSIR', 'psy' => 'BAPSY', 'vacd' => 'BAVACD'];
    $code = strtoupper($alias[$q] ?? $q);
    foreach ($list as $p) if ($p['code'] === $code) $hit = $p;
    if (!$hit) {
        $found = array_values(array_filter($list, function ($p) use ($q) { return $q !== '' && strpos(fold($p['name']), $q) !== false; }));
        $main = array_values(array_filter($found, function ($p) { return !preg_match('/-(DM|MINOR)$/', $p['code']); }));
        $hit = count($main) === 1 ? $main[0] : (count($found) === 1 ? $found[0] : null);
        if (!$hit) throw new ToolError(($found ? "\"$in\" could be several programmes: " : "No programme \"$in\". There are: ") . implode('; ', array_map(function ($p) { return "{$p['code']} ({$p['name']})"; }, $found ?: $list)) . '.');
    }
    $entries = $hit['entries']; rsort($entries);
    $term = $entries[0];
    if ($entry !== null && $entry !== '') {
        $e = preg_match('/^\d{6}$/', $entry) ? $entry : resolveTerm($entry);
        if (!in_array($e, $entries, true)) throw new ToolError("{$hit['name']} has no requirements for students who entered in " . termName($e) . '. SUMods has ' . termName(min($entries)) . ' to ' . termName(max($entries)) . '.');
        $term = $e;
    }
    $file = dataFile("programs/{$hit['code']}"); $e = $file['entries'][$term] ?? null;
    for ($i = 0; $e && isset($e['sameAs']) && $i < 20; $i++) $e = $file['entries'][$e['sameAs']] ?? null;
    if (!$e || empty($e['groups'])) throw new ToolError("SUMods could not read the requirements of {$hit['name']} for " . termName($term) . '.');
    return corrections($e, $hit['code'], $term) + ['code' => $hit['code'], 'name' => $hit['name'], 'entry' => $term];
}

/** The table and the text of a degree page asking for different credits; keep in step with creditMismatch() in app.js. */
function creditMismatch($e) {
    $sum = array_sum(array_column($e['groups'], 'credits')); $out = [];
    foreach ($e['groups'] as $g) {
        if (empty($g['credits']) || !preg_match('/^\s*Minimum (\d+)(?: SU)? credits/i', $g['note'] ?? '', $m) || $m[1] == $g['credits']) continue;
        $out[] = "{$g['name']}: the university's degree page asks for {$g['credits']} SU credits in its table but says {$m[1]} in the text below it. SUMods uses the table"
            . ($sum == ($e['totalCredits'] ?? null) ? ", which adds up to the page's total of $sum" : '') . '. Check with your advisor.';
    }
    return $out;
}

/** data/programs/overrides.json over the scraped page; keep in step with applyOverrides() in app.js. */
function corrections($e, $code, $term) {
    $base = $code === 'BSIE-DM' ? 'BSMS' : preg_replace('/-DM$/', '', $code); $notes = array_merge($e['notes'] ?? [], creditMismatch($e));
    $all = array_filter(dataFile('programs/overrides')['overrides'] ?? [], function ($o) use ($base, $term) {
        $r = $o['entries'] ?? [];
        return ($o['program'] === '*' || in_array($base, (array) $o['program'], true)) && (!isset($r['from']) || $term >= $r['from']) && (!isset($r['to']) || $term <= $r['to']);
    });
    $picks = array_filter($all, function ($o) { return isset($o['pick']); });
    foreach (array_merge($picks, array_diff_key($all, $picks)) as $o) {
        foreach ($e['groups'] as &$g) {
            if (isset($o['groupLike']) ? strpos(fold($g['name']), fold($o['groupLike'])) === false : ($g['name'] !== $o['group'] && $g['kind'] !== $o['group'])) continue;
            $g += ['courses' => [], 'labels' => []]; $applies = true;
            foreach ($o['rules'] ?? [] as $r) $g['labels'][] = $r['label'];
            foreach ($o['add'] ?? [] as $c) if (!in_array($c, slotCodes($g['courses']), true)) $g['courses'][] = $c;
            if (isset($o['groupNote']) && empty($g['note'])) $g['note'] = $o['groupNote'];
            if (isset($o['replace'])) {
                $applies = false;
                foreach ($g['courses'] as $i => $slot) if (in_array($o['replace'], (array) $slot, true)) { $g['courses'][$i] = $o['with']; $applies = true; break; }
            }
            $listed = slotCodes($g['courses']);
            if (isset($o['alt']) || isset($o['must'])) {
                $slot = $o['alt']['course'] ?? $o['must']; $by = isset($o['alt']) ? array_values(array_intersect($o['alt']['orAll'], $listed)) : [];
                $applies = in_array($slot, $listed, true) && (!isset($o['alt']) || $by) && !in_array($slot, $g['pick'] ?? [], true);
                if ($applies) $g['labels'][] = isset($o['alt']) ? "$slot, or " . implode(' + ', $by) : "$slot is required";
            }
            if (isset($o['pick'])) {
                $codes = array_values(array_intersect($o['pick']['courses'], $listed)); $n = $o['pick']['n'] ?? 1;
                $applies = count($codes) >= 2;
                if ($applies) { $g['pick'] = $codes; $g['labels'][] = $o['pick']['label'] ?? "Only $n of " . implode(' / ', $codes) . ' is required — the others are optional'; }
            }
            if (isset($o['note']) && $applies) $notes[] = $o['note'];
            break;
        }
        unset($g);
    }
    $e['notes'] = array_values(array_unique($notes));
    return $e;
}
function slotCodes($slots) { $out = []; foreach ($slots ?: [] as $s) foreach ((array) $s as $c) $out[] = $c; return $out; }

function toolDegree($a) {
    if (empty($a['program'])) throw new ToolError('Which programme? ' . implode('; ', array_map(function ($p) { return "{$p['code']} ({$p['name']})"; }, dataFile('programs/index')['programs'])) . '.');
    $p = programme($a['program'], $a['entry_term'] ?? null);
    $groups = array_map(function ($g) {
        $list = array_map(function ($s) { return implode(' or ', (array) $s); }, $g['courses'] ?? []);
        $n = count($list);
        return array_filter(['name' => $g['name'], 'su_credits' => $g['credits'] ?? null, 'ects' => $g['ects'] ?? null, 'min_courses' => $g['minCourses'] ?? null, 'rules' => $g['labels'] ?? null, 'official_note' => $g['note'] ?? null,
            'courses' => $n && $n <= 120 ? implode(', ', $list) : null, 'course_count' => $n > 120 ? "$n courses count; use search_courses with this programme and requirement to see the ones offered" : null]);
    }, $p['groups']);
    $out = ['programme' => "{$p['name']} ({$p['code']})", 'entry_term' => termName($p['entry']) . " ({$p['entry']})", 'total_su_credits' => $p['totalCredits'] ?? null, 'total_ects' => $p['totalEcts'] ?? null, 'requirements' => $groups, 'notes' => $p['notes']];
    $plan = dataFile('tracks')['programs'][$p['code']] ?? null;
    if ($plan) {
        $name = fold($a['track'] ?? ''); $track = $plan['tracks'][0];
        foreach ($plan['tracks'] as $t) if ($name !== '' && ($t['id'] === $name || strpos(fold($t['name']), $name) !== false)) { $track = $t; break; }
        $sem = [];
        foreach ($track['plan'] as $k => $codes) $sem[strpos((string) $k, '.') ? 'summer after semester ' . (int) $k : "semester $k"] = implode(', ', $codes);
        $out['recommended_plan'] = ['track' => $track['name'], 'other_tracks' => array_values(array_diff(array_column($plan['tracks'], 'name'), [$track['name']])), 'semesters' => $sem, 'published_by' => $plan['source'], 'note' => 'The faculty\'s suggestion, not a rule.'];
    }
    $out['source'] = $p['source'] ?? null;
    return array_filter($out, function ($v) { return $v !== null && $v !== []; });
}

/* ------------------------------------------------------------- arguments */

function asList($v) {
    if (is_string($v) || is_int($v)) $v = preg_split('/\s*[,;]\s*/', trim((string) $v), -1, PREG_SPLIT_NO_EMPTY);
    if (!is_array($v)) return [];
    return array_values(array_filter(array_map(function ($x) { return is_scalar($x) ? trim((string) $x) : ''; }, array_slice($v, 0, 60)), 'strlen'));
}
function dayIndex($d) {
    $tr = ['pazartesi', 'sali', 'carsamba', 'persembe', 'cuma', 'cumartesi', 'pazar']; $s = fold($d);
    foreach (DAYS as $i => $name) if (strlen($s) >= 3 && strpos(strtolower($name), $s) === 0) return $i;
    $i = array_search($s, $tr, true);
    if ($i === false) throw new ToolError("\"$d\" is not a day of the week.");
    return $i;
}
function clock($v) {
    if ($v === null || $v === '') return null;
    if (!preg_match('/^(\d{1,2})(?:[:.](\d{2}))?$/', trim((string) $v), $m) || $m[1] > 23 || ($m[2] ?? 0) > 59) throw new ToolError("\"$v\" is not a time. Use 24-hour HH:MM.");
    return $m[1] * 60 + (int) ($m[2] ?? 0);
}
function dateOf($v) {
    $s = fold(trim((string) $v));
    if ($s === '' || $s === 'today' || $s === 'bugun') return today();
    if ($s === 'tomorrow' || $s === 'yarin') return addDays(today(), 1);
    if (preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $s, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1])) return $s;
    try { $d = dayIndex($s); } catch (ToolError $e) { throw new ToolError("\"$v\" is not a date. Use YYYY-MM-DD, today, tomorrow or a weekday."); }
    return addDays(today(), ($d - weekdayOf(today()) + 7) % 7);
}
function busyEvents($list) {
    $out = [];
    foreach (is_array($list) ? array_slice($list, 0, 30) : [] as $b) {
        if (!is_array($b) || !isset($b['day'], $b['from'], $b['to'])) throw new ToolError('Each "busy" entry needs day, from and to.');
        $e = [dayIndex($b['day']), clock($b['from']), clock($b['to']), isset($b['what']) && is_string($b['what']) && $b['what'] !== '' ? $b['what'] : 'Busy'];
        if ($e[2] <= $e[1]) throw new ToolError('A "busy" entry ends before it starts.');
        $out[] = $e;
    }
    return $out;
}

/* -------------------------------------------------------------- protocol */

function tools() {
    $str = function ($d) { return ['type' => 'string', 'description' => $d]; };
    $flag = function ($d) { return ['type' => 'boolean', 'description' => $d]; };
    $list = function ($d) { return ['type' => 'array', 'items' => ['type' => 'string'], 'description' => $d]; };
    $term = $str('Term code such as 202602 (Spring 2026-2027), a name such as "Spring 2026-2027", "current" or "next". Default: the term running now.');
    $all = [
        ['search_courses', 'Search courses', 'toolSearch', 'Find courses offered in a term by code, title, topic or instructor, or list the ones that meet a requirement of a degree programme (for example the core electives of CS). Use it when the exact course is not known yet, or to compare several. Returns credits, instructors, seats left and prerequisites, not section times.', [
            'query' => $str('Code, words from the title or description, or an instructor. Course titles and descriptions are in English.'), 'term' => $term, 'subject' => $str('Subject code, such as CS or ECON.'), 'instructor' => $str('Part of the instructor\'s name.'),
            'level' => ['type' => 'string', 'enum' => ['undergraduate', 'graduate'], 'description' => 'Default: both.'], 'program' => $str('Only courses on this programme\'s requirement lists: a code such as BSCS, or its name.'),
            'requirement' => $str('With program: core, area, free, required, university, faculty, or part of the requirement\'s name.'), 'entry_term' => $str('With program: the term the student entered, such as 202401. Default: the newest.'),
            'open_seats_only' => $flag('Leave out courses with no seat left.'), 'limit' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 50, 'description' => 'Default 15.']], []],
        ['get_course', 'Course details', 'toolCourse', 'Everything about one course whose code is known. Use it for its times, seats, instructors, prerequisites or grading. Returns the description, prerequisites, credits, every section with times, rooms, instructors and live seat counts, how it is graded, its final exam, and which seasons it usually runs in.', [
            'course' => $str('Course code, such as CS 201.'), 'term' => $term], ['course']],
        ['plan_timetable', 'Build a timetable', 'toolPlan', 'Choose sections for a set of courses so that they do not clash, following the student\'s wishes. Use it to build a new timetable or to see whether some courses fit together. Returns the best options, each as a week with a link that opens it in SUMods.', [
            'courses' => $list('Course codes, such as ["CS 201", "MATH 203"].'), 'term' => $term, 'keep_crns' => $list('Sections the student already decided on, by CRN.'), 'free_days' => $list('Weekdays to keep free, such as ["Friday"].'),
            'earliest' => $str('No class before this time, HH:MM.'), 'latest' => $str('No class after this time, HH:MM.'), 'lunch_break' => $flag('Keep 12:00-14:00 free.'), 'fewer_days' => $flag('Prefer fewer days on campus.'),
            'avoid_full' => $flag('Prefer sections with seats left. Default true.'),
            'busy' => ['type' => 'array', 'description' => 'Other fixed commitments.', 'items' => ['type' => 'object', 'properties' => ['day' => $str('Weekday.'), 'from' => $str('HH:MM'), 'to' => $str('HH:MM'), 'what' => $str('Its name.')], 'required' => ['day', 'from', 'to']]],
            'options' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 5, 'description' => 'Default 3.']], ['courses']],
        ['read_timetable', 'Read a timetable', 'toolRead', 'Read a timetable the student already has, from a SUMods share link or a list of CRNs. Use it when they paste a sumods.com link or CRNs. Returns the week, clashes, credits, seats, and final exams including the ones that overlap.', [
            'link' => $str('A share link, https://sumods.com/#share/...'), 'crns' => $list('CRNs, when there is no link.'), 'term' => $term], []],
        ['find_free_rooms', 'Find a free room', 'toolRooms', 'Find classrooms that are free at a time on the Tuzla campus, for studying or a meeting. Works from the class schedule, final exams and room bookings.', [
            'date' => $str('YYYY-MM-DD, today, tomorrow or a weekday. Default today.'), 'from' => $str('Start, HH:MM in Istanbul time. Default now.'), 'to' => $str('End, HH:MM. Default one hour later.'),
            'building' => $str('FENS, FASS, FMAN (the business school), SL (School of Languages), UC, ALT or SUSAM.'), 'min_capacity' => ['type' => 'integer', 'minimum' => 1, 'description' => 'Seats needed.']], []],
        ['get_exams', 'Final exams', 'toolExams', 'Date, time and place of the final exams of some courses. Use it for exam questions about one or more course codes.', ['courses' => $list('Course codes.'), 'term' => $term], ['courses']],
        ['get_term_dates', 'Term dates', 'toolDates', 'Today\'s date at the university and a term\'s academic calendar. Use it for any question about when something happens in a term: registration, first and last day of classes, add/drop, finals, days off and make-up days.', ['term' => $term], []],
        ['get_degree_requirements', 'Degree requirements', 'toolDegree', 'What a degree programme, double major or minor asks for. Requirements depend on the term the student entered. Returns credits and course lists by requirement, and the faculty\'s recommended semester plan where one is published.', [
            'program' => $str('Code such as BSCS, BSEE, BAECON, BSCS-DM or PHYS-MINOR, or the programme\'s name.'), 'entry_term' => $str('The term the student entered, such as 202401 or "Fall 2024-2025". Default: the newest.'), 'track' => $str('Name of a recommended track, such as "fast".')], ['program']],
    ];
    $out = [];
    foreach ($all as $t) $out[$t[0]] = ['call' => $t[2], 'spec' => ['name' => $t[0], 'title' => $t[1], 'description' => $t[3],
        'inputSchema' => array_filter(['type' => 'object', 'properties' => $t[4], 'required' => $t[5], 'additionalProperties' => false], function ($v) { return $v !== []; }),
        'annotations' => ['title' => $t[1], 'readOnlyHint' => true, 'destructiveHint' => false, 'idempotentHint' => true, 'openWorldHint' => false]]];
    return $out;
}

function serverInfo() { return ['name' => 'sumods', 'title' => 'SUMods', 'version' => MCP_VERSION, 'websiteUrl' => SITE, 'icons' => [['src' => SITE . '/icons/icon-192.png', 'mimeType' => 'image/png', 'sizes' => ['192x192']]]]; }

const INSTRUCTIONS = <<<'TXT'
SUMods is a student-made timetable planner for Sabancı University (Istanbul). These tools read its public data: the BannerWeb class schedule, seats, final exams, syllabi, the academic calendar and degree requirements. It is not an official university service and cannot register anyone for a course.
- Term codes are YYYY01 Fall, YYYY02 Spring, YYYY03 Summer, YYYY being the year the academic year starts. Without a term the tools use the one running now; for a student planning ahead pass "next".
- Credits are SU credits unless a field says ECTS. Times are Istanbul time.
- The server knows nothing about the student. Ask for their programme, entry term and the courses they have passed when the answer depends on them, or for their SUMods share link to read their timetable.
- Give the open_in_sumods link with a timetable so the student can open it.
- Seats and schedules change: say when they were read, and send the student to BannerWeb to register and to their advisor or degree audit for graduation.
TXT;

function callTool($params) {
    $tool = tools()[is_string($params['name'] ?? null) ? $params['name'] : ''] ?? null;
    if (!$tool) throw new RpcError(-32602, 'Unknown tool: ' . (is_string($params['name'] ?? null) ? $params['name'] : ''), 200);
    $args = $params['arguments'] ?? [];
    if (!is_array($args)) throw new RpcError(-32602, 'arguments must be an object', 200);
    try {
        foreach ($args as $k => $v) {
            $schema = $tool['spec']['inputSchema']['properties'][$k] ?? null;
            if (!$schema) throw new ToolError("Unknown argument \"$k\". This tool takes: " . implode(', ', array_keys($tool['spec']['inputSchema']['properties'])) . '.');
            if ($v === null) unset($args[$k]);
            elseif ($schema['type'] === 'string' && !is_scalar($v)) throw new ToolError("\"$k\" has to be text.");
            elseif ($schema['type'] === 'string') { $args[$k] = substr((string) $v, 0, 4000); if (!preg_match('//u', $args[$k])) $args[$k] = ''; }
            elseif ($schema['type'] === 'integer' && !is_numeric($v)) throw new ToolError("\"$k\" has to be a number.");
        }
        $text = toJson($tool['call']($args));
        return ['content' => [['type' => 'text', 'text' => $text]], 'isError' => false];
    } catch (ToolError $e) {
        return ['content' => [['type' => 'text', 'text' => $e->getMessage()]], 'isError' => true];
    }
}

function toJson($v) { return json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PRESERVE_ZERO_FRACTION); }
function header1($name) { $v = $_SERVER['HTTP_' . strtoupper(str_replace('-', '_', $name))] ?? null; return $v === null ? null : trim($v); }
function plainHeader($name) { $v = header1($name); return $v !== null && preg_match('/^=\?base64\?(.*)\?=$/', $v, $m) ? base64_decode($m[1]) : $v; }

/** One JSON-RPC message in, [HTTP status, reply or null] out. */
function handle($raw) {
    $msg = json_decode($raw, true);
    if ($msg === null) throw new RpcError(-32700, 'Parse error');
    if (!is_array($msg) || ($msg['jsonrpc'] ?? null) !== '2.0' || !is_string($msg['method'] ?? null)) throw new RpcError(-32600, 'Send one JSON-RPC 2.0 request per POST');
    if (!array_key_exists('id', $msg)) return [202, null];                          // a notification
    $method = $msg['method']; $params = is_array($msg['params'] ?? null) ? $msg['params'] : [];
    $meta = is_array($params['_meta'] ?? null) ? $params['_meta'] : [];
    $said = $meta[META . 'protocolVersion'] ?? null; $head = header1('MCP-Protocol-Version');
    $unsupported = function ($v) { return new RpcError(-32022, 'Unsupported protocol version', 400, ['supported' => array_merge(MODERN, LEGACY), 'requested' => $v]); };
    $modern = $method !== 'initialize' && ($said !== null || in_array($head, MODERN, true) || $method === 'server/discover');
    if ($modern) {
        if ($said === null) throw new RpcError(-32602, 'Missing _meta ' . META . 'protocolVersion');
        if ($head === null || $head !== $said) throw new RpcError(-32020, 'Header mismatch: MCP-Protocol-Version does not match the request body');
        if (!in_array($said, MODERN, true)) throw $unsupported($said);
        if (!is_array($meta[META . 'clientCapabilities'] ?? null)) throw new RpcError(-32602, 'Missing _meta ' . META . 'clientCapabilities');
        if (header1('Mcp-Method') !== $method) throw new RpcError(-32020, 'Header mismatch: Mcp-Method does not match the request body');
        if ($method === 'tools/call' && plainHeader('Mcp-Name') !== ($params['name'] ?? null)) throw new RpcError(-32020, 'Header mismatch: Mcp-Name does not match the request body');
    } elseif ($method !== 'initialize' && $head !== null && !in_array($head, LEGACY, true)) throw $unsupported($head);

    $cache = $modern ? ['ttlMs' => 3600000, 'cacheScope' => 'public'] : [];
    switch ($method) {
        case 'initialize':
            $want = $params['protocolVersion'] ?? null;
            $result = ['protocolVersion' => in_array($want, LEGACY, true) ? $want : LEGACY[0], 'capabilities' => ['tools' => new stdClass()], 'serverInfo' => serverInfo(), 'instructions' => INSTRUCTIONS];
            break;
        case 'server/discover': $result = ['supportedVersions' => array_merge(MODERN, LEGACY), 'capabilities' => ['tools' => new stdClass()], 'instructions' => INSTRUCTIONS] + $cache; break;
        case 'tools/list': $result = ['tools' => array_column(tools(), 'spec')] + $cache; break;
        case 'tools/call': $result = callTool($params); break;
        case 'ping': if (!$modern) { $result = new stdClass(); break; }                // gone from 2026-07-28
        default: throw new RpcError(-32601, "Method not found: $method", $modern ? 404 : 200);
    }
    if ($modern) $result = ['resultType' => 'complete'] + $result + ['_meta' => [META . 'serverInfo' => serverInfo()]];
    return [200, ['jsonrpc' => '2.0', 'id' => $msg['id'], 'result' => $result]];
}

function reply($status, $body = null) {
    http_response_code($status);
    if ($body === null) return;
    header('Content-Type: application/json');
    echo toJson($body);
}

function main() {
    ini_set('display_errors', '0');
    set_error_handler(function ($no, $text, $file, $line) { if (error_reporting() & $no) throw new ErrorException($text, 0, $no, $file, $line); });
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    // Public data and no cookies, so any website may ask; an Origin that is not a website at all is refused.
    $origin = header1('Origin');
    if ($origin !== null && !preg_match('~^https?://[A-Za-z0-9.\-\[\]:]+$~', $origin)) return reply(403, ['jsonrpc' => '2.0', 'error' => ['code' => -32600, 'message' => 'Invalid Origin']]);
    header('Access-Control-Allow-Origin: *');
    $verb = $_SERVER['REQUEST_METHOD'];
    if ($verb === 'OPTIONS') {
        header('Access-Control-Allow-Methods: POST, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id');
        header('Access-Control-Max-Age: 86400');
        return reply(204);
    }
    if ($verb !== 'POST') {
        if ($verb === 'GET' && strpos(header1('Accept') ?? '', 'text/html') !== false) { header('Location: ' . SITE . '/guides/connect-an-assistant/'); return reply(302); }     // a person opened the address
        header('Allow: POST, OPTIONS');
        return reply(405, ['jsonrpc' => '2.0', 'error' => ['code' => -32600, 'message' => 'This is an MCP endpoint: send POST requests']]);
    }
    $raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1); $id = null;
    try {
        if (strlen($raw) > MAX_BODY) throw new RpcError(-32600, 'Request too large', 413);
        $peek = json_decode($raw, true); $id = is_array($peek) && (is_string($peek['id'] ?? null) || is_int($peek['id'] ?? null)) ? $peek['id'] : null;
        list($status, $body) = handle($raw);
        reply($status, $body);
    } catch (RpcError $e) {
        reply($e->http, ['jsonrpc' => '2.0', 'id' => $id, 'error' => array_filter(['code' => $e->getCode(), 'message' => $e->getMessage(), 'data' => $e->data], function ($v) { return $v !== null; })]);
    } catch (Throwable $e) {
        error_log('mcp.php: ' . $e->getMessage() . ' at line ' . $e->getLine());
        reply(500, ['jsonrpc' => '2.0', 'id' => $id, 'error' => ['code' => -32603, 'message' => 'Internal error']]);
    }
}

main();
