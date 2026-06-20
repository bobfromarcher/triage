#!/usr/bin/env node
'use strict';
/*
 * triage - a prioritization engine for plain-text tasks.
 * Tasks are markdown lines with inline metadata. triage scores them (ICE or
 * RICE), resolves dependencies to find what is actually unblocked, and builds
 * a daily plan that fits the time you have.
 * Zero dependencies. Zero AI.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const C = (c) => (s) => (useColor ? `\x1b[${c}m${s}\x1b[0m` : String(s));
const bold = C('1'), dim = C('2'), red = C('31'), green = C('32'), yellow = C('33'), cyan = C('36'), mag = C('35');

const FILE = process.env.TRIAGE_FILE || path.join(os.homedir(), '.triage', 'tasks.md');

// ---------- parsing (pure) ----------
function parseEst(s) {
  if (!s) return null;
  let min = 0; let matched = false;
  const h = s.match(/(\d+(?:\.\d+)?)\s*h/i);
  const m = s.match(/(\d+)\s*m/i);
  if (h) { min += parseFloat(h[1]) * 60; matched = true; }
  if (m) { min += parseInt(m[1], 10); matched = true; }
  if (!matched && /^\d+$/.test(s)) { min = parseInt(s, 10) * 60; matched = true; } // bare number = hours
  return matched ? Math.round(min) : null;
}

function formatEst(min) {
  if (min == null) return '';
  const h = Math.floor(min / 60); const m = min % 60;
  return (h ? h + 'h' : '') + (m ? m + 'm' : (h ? '' : '0m'));
}

function parseTask(line) {
  const m = line.match(/^\s*-\s*\[([ xX])\]\s*(.*)$/);
  if (!m) return null;
  const done = m[1].toLowerCase() === 'x';
  let text = m[2];
  const t = { done, tags: [], needs: [], ice: null, rice: null, est: null, due: null, id: null, doneDate: null };

  const take = (re, fn) => { const mm = text.match(re); if (mm) { fn(mm); text = text.replace(mm[0], ''); } };
  take(/\bid:([A-Za-z0-9_-]+)/, (mm) => { t.id = mm[1]; });
  take(/\bice:(\d+)\/(\d+)\/(\d+)/, (mm) => { t.ice = [+mm[1], +mm[2], +mm[3]]; });
  take(/\brice:(\d+(?:\.\d+)?)\/(\d+)\/(\d+)\/(\d+(?:\.\d+)?)/, (mm) => { t.rice = [+mm[1], +mm[2], +mm[3], +mm[4]]; });
  take(/\best:(\S+)/, (mm) => { t.est = parseEst(mm[1]); });
  take(/\bdue:(\d{4}-\d{2}-\d{2})/, (mm) => { t.due = mm[1]; });
  take(/\bdone:(\d{4}-\d{2}-\d{2})/, (mm) => { t.doneDate = mm[1]; });
  take(/\bneeds:([A-Za-z0-9_,-]+)/, (mm) => { t.needs = mm[1].split(',').filter(Boolean); });
  // tags last
  text = text.replace(/\B#([A-Za-z0-9_-]+)/g, (_, g) => { t.tags.push(g); return ''; });
  t.text = text.replace(/\s{2,}/g, ' ').trim();
  return t;
}

function serializeTask(t) {
  const parts = [`- [${t.done ? 'x' : ' '}]`, t.text];
  for (const tag of t.tags) parts.push('#' + tag);
  if (t.ice) parts.push('ice:' + t.ice.join('/'));
  if (t.rice) parts.push('rice:' + t.rice.join('/'));
  if (t.est != null) parts.push('est:' + formatEst(t.est));
  if (t.due) parts.push('due:' + t.due);
  if (t.needs && t.needs.length) parts.push('needs:' + t.needs.join(','));
  if (t.id) parts.push('id:' + t.id);
  if (t.done && t.doneDate) parts.push('done:' + t.doneDate);
  return parts.join(' ');
}

// ---------- scoring (pure) ----------
function iceScore(ice) { return ice ? ice[0] * ice[1] * ice[2] : null; }
function riceScore(rice) { return rice ? Math.round((rice[0] * rice[1] * rice[2]) / Math.max(0.1, rice[3])) : null; }
function scoreOf(t) {
  if (t.rice) return riceScore(t.rice);
  if (t.ice) return iceScore(t.ice);
  return 0;
}

function isUnblocked(t, doneIds) {
  return t.needs.every((id) => doneIds.has(id));
}

function rank(tasks) {
  return tasks.slice().sort((a, b) => {
    const s = scoreOf(b) - scoreOf(a);
    if (s) return s;
    if (a.due && b.due) return a.due.localeCompare(b.due);
    if (a.due) return -1;
    if (b.due) return 1;
    return 0;
  });
}

// greedy plan: highest-score unblocked tasks whose est fits the budget
function plan(tasks, budgetMin, doneIds) {
  const pool = rank(tasks.filter((t) => !t.done && isUnblocked(t, doneIds)));
  const chosen = [];
  let used = 0;
  for (const t of pool) {
    const cost = t.est == null ? 0 : t.est;
    if (used + cost <= budgetMin || t.est == null) {
      // include unestimated tasks only if something still fits; cap by budget for estimated
      if (t.est != null && used + cost > budgetMin) continue;
      chosen.push(t);
      used += cost;
    }
    if (used >= budgetMin) break;
  }
  return { chosen, used };
}

// ---------- store ----------
function load() {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').map(parseTask).filter(Boolean);
  } catch { return []; }
}
function save(tasks) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, tasks.map(serializeTask).join('\n') + '\n');
}
function doneSet(tasks) { return new Set(tasks.filter((t) => t.done && t.id).map((t) => t.id)); }
function newId(tasks) {
  const ids = new Set(tasks.map((t) => t.id).filter(Boolean));
  let n = tasks.length + 1;
  while (ids.has('t' + n)) n++;
  return 't' + n;
}
function todayStr() {
  const d = new Date(); const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------- rendering ----------
function scoreTag(t) {
  const s = scoreOf(t);
  if (!s) return dim('  -  ');
  const col = s >= 200 ? green : s >= 80 ? yellow : dim;
  return col(String(s).padStart(4) + ' ');
}
function taskLine(t, blockedBy) {
  const tags = t.tags.map((x) => cyan('#' + x)).join(' ');
  const est = t.est != null ? dim('~' + formatEst(t.est)) : '';
  const due = t.due ? mag('due ' + t.due) : '';
  const blk = blockedBy && blockedBy.length ? red('blocked:' + blockedBy.join(',')) : '';
  const id = dim(t.id || '');
  return `  ${scoreTag(t)} ${bold(t.text.padEnd(34).slice(0, 34))} ${[est, due, tags, blk, id].filter(Boolean).join('  ')}`;
}

// ---------- CLI ----------
const HELP = `
triage - a prioritization engine for plain-text tasks.

Usage:
  triage                       top unblocked tasks, ranked
  triage add "<text>" [meta]   add a task
  triage done <id>             mark a task done
  triage ls [--all] [--tag t]  list open tasks (or all)
  triage blocked               tasks waiting on dependencies
  triage plan --time <budget>  build a plan that fits the time (e.g. 3h, 90m)
  triage stats                 totals and recent throughput
  triage where                 print the task file path

Task metadata (anywhere in the text):
  #tag            project or area
  ice:I/C/E       Impact/Confidence/Ease, each 1-10  (score = I*C*E)
  rice:R/I/C/E    Reach/Impact/Confidence/Effort      (score = R*I*C / E)
  est:2h, est:90m time estimate
  due:YYYY-MM-DD  due date
  needs:id1,id2   depends on other task ids (blocked until they are done)

Examples (quote the whole task so your shell keeps the #tags):
  triage add "Ship login page #frontend ice:8/7/4 est:3h needs:t2"
  triage plan --time 4h
  triage --json

File: ${FILE}  (override with TRIAGE_FILE)
`;

function parseAdd(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--time') flags.time = argv[++i];
    else if (a === '--tag') flags.tag = argv[++i];
    else if (a === '--all') flags.all = true;
    else if (a === '--json') flags.json = true;
    else rest.push(a);
  }
  return { flags, rest };
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const { flags, rest } = parseAdd(args);

  if (cmd === '-h' || cmd === '--help') { process.stdout.write(HELP); return; }
  if (cmd === '-v' || cmd === '--version') { process.stdout.write(require('../package.json').version + '\n'); return; }
  if (cmd === 'where') { process.stdout.write(FILE + '\n'); return; }

  let tasks = load();
  const done = doneSet(tasks);

  if (cmd === 'add') {
    const text = rest.join(' ').trim();
    if (!text) { process.stderr.write(red('triage: provide task text\n')); process.exit(1); }
    const t = parseTask('- [ ] ' + text);
    if (!t.id) t.id = newId(tasks);
    tasks.push(t);
    save(tasks);
    process.stderr.write(green(`added ${t.id}: ${t.text}\n`));
    return;
  }

  if (cmd === 'done') {
    const id = rest[0];
    const t = tasks.find((x) => x.id === id);
    if (!t) { process.stderr.write(red(`triage: no task with id "${id}"\n`)); process.exit(1); }
    t.done = true; t.doneDate = todayStr();
    save(tasks);
    process.stderr.write(green(`done ${id}: ${t.text}\n`));
    return;
  }

  if (cmd === 'blocked') {
    const open = tasks.filter((t) => !t.done);
    const blocked = open.filter((t) => !isUnblocked(t, done));
    if (flags.json) { process.stdout.write(JSON.stringify(blocked, null, 2) + '\n'); return; }
    if (!blocked.length) { process.stdout.write(green('\n  nothing is blocked\n\n')); return; }
    process.stdout.write('\n  ' + bold('Blocked') + '\n');
    for (const t of rank(blocked)) {
      const missing = t.needs.filter((id) => !done.has(id));
      process.stdout.write(taskLine(t, missing) + '\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (cmd === 'plan') {
    const budget = parseEst(flags.time || '');
    if (!budget) { process.stderr.write(red('triage: pass --time, e.g. --time 3h\n')); process.exit(1); }
    const { chosen, used } = plan(tasks, budget, done);
    if (flags.json) { process.stdout.write(JSON.stringify({ budget, used, tasks: chosen }, null, 2) + '\n'); return; }
    process.stdout.write(`\n  ${bold('Plan')} ${dim('for ' + formatEst(budget) + ', ' + formatEst(used) + ' scheduled')}\n`);
    if (!chosen.length) process.stdout.write(dim('  nothing fits or nothing is unblocked\n'));
    for (const t of chosen) process.stdout.write(taskLine(t) + '\n');
    process.stdout.write('\n');
    return;
  }

  if (cmd === 'stats') {
    const open = tasks.filter((t) => !t.done);
    const doneTasks = tasks.filter((t) => t.done);
    const totalEst = open.reduce((a, t) => a + (t.est || 0), 0);
    const cutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const recent = doneTasks.filter((t) => t.doneDate && t.doneDate >= cutoff).length;
    if (flags.json) { process.stdout.write(JSON.stringify({ open: open.length, done: doneTasks.length, blocked: open.filter((t) => !isUnblocked(t, done)).length, totalEstMin: totalEst, doneLast7d: recent }, null, 2) + '\n'); return; }
    process.stdout.write('\n');
    process.stdout.write(`  open ${bold(open.length)}   done ${bold(doneTasks.length)}   blocked ${bold(open.filter((t) => !isUnblocked(t, done)).length)}\n`);
    process.stdout.write(`  open work ${bold(formatEst(totalEst) || '0m')}   finished last 7 days ${bold(recent)}\n\n`);
    return;
  }

  // default + ls
  let open = tasks.filter((t) => (cmd === 'ls' && flags.all) ? true : !t.done);
  if (flags.tag) open = open.filter((t) => t.tags.includes(flags.tag));
  if (cmd === 'ls') {
    if (flags.json) { process.stdout.write(JSON.stringify(open.map((t) => ({ ...t, score: scoreOf(t) })), null, 2) + '\n'); return; }
    process.stdout.write('\n');
    for (const t of rank(open)) process.stdout.write(taskLine(t, t.needs.filter((id) => !done.has(id))) + '\n');
    if (!open.length) process.stdout.write(dim('  no tasks. add one with: triage add "..."\n'));
    process.stdout.write('\n');
    return;
  }

  // default: next actionable, ranked
  const actionable = rank(open.filter((t) => isUnblocked(t, done)));
  if (flags.json) { process.stdout.write(JSON.stringify(actionable.map((t) => ({ ...t, score: scoreOf(t) })), null, 2) + '\n'); return; }
  process.stdout.write(`\n  ${bold(cyan('● triage'))}  ${dim('what to do next')}\n`);
  if (!actionable.length) process.stdout.write(dim('  nothing actionable. try: triage blocked, or add a task\n'));
  for (const t of actionable.slice(0, 10)) process.stdout.write(taskLine(t) + '\n');
  const blockedN = open.length - actionable.length;
  if (blockedN > 0) process.stdout.write(dim(`\n  ${blockedN} more blocked by dependencies (triage blocked)\n`));
  process.stdout.write('\n');
}

if (require.main === module) main();

module.exports = {
  parseTask, serializeTask, parseEst, formatEst, iceScore, riceScore, scoreOf, isUnblocked, rank, plan,
};
