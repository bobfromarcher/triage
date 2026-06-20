'use strict';
const assert = require('assert');
const {
  parseTask, serializeTask, parseEst, formatEst, iceScore, riceScore, scoreOf, isUnblocked, rank, plan,
} = require('../bin/triage.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \x1b[32m✓\x1b[0m ' + name); }
  catch (e) { console.error('  \x1b[31m✗\x1b[0m ' + name + '\n    ' + e.message); process.exitCode = 1; }
}

test('parseEst reads hours and minutes', () => {
  assert.strictEqual(parseEst('2h'), 120);
  assert.strictEqual(parseEst('90m'), 90);
  assert.strictEqual(parseEst('1h30m'), 90);
  assert.strictEqual(parseEst('3'), 180);
  assert.strictEqual(parseEst('nonsense'), null);
});

test('formatEst is the inverse for round values', () => {
  assert.strictEqual(formatEst(120), '2h');
  assert.strictEqual(formatEst(90), '1h30m');
  assert.strictEqual(formatEst(45), '45m');
});

test('parseTask extracts all metadata', () => {
  const t = parseTask('- [ ] Ship login page #frontend #auth ice:8/7/4 est:3h due:2026-07-01 needs:t2,t3 id:t9');
  assert.strictEqual(t.done, false);
  assert.strictEqual(t.text, 'Ship login page');
  assert.deepStrictEqual(t.tags, ['frontend', 'auth']);
  assert.deepStrictEqual(t.ice, [8, 7, 4]);
  assert.strictEqual(t.est, 180);
  assert.strictEqual(t.due, '2026-07-01');
  assert.deepStrictEqual(t.needs, ['t2', 't3']);
  assert.strictEqual(t.id, 't9');
});

test('parseTask handles a done task', () => {
  const t = parseTask('- [x] Old thing done:2026-06-01 id:t1');
  assert.strictEqual(t.done, true);
  assert.strictEqual(t.doneDate, '2026-06-01');
});

test('parseTask returns null for non-task lines', () => {
  assert.strictEqual(parseTask('# heading'), null);
  assert.strictEqual(parseTask('just prose'), null);
});

test('serializeTask round-trips', () => {
  const line = '- [ ] Build API #backend ice:6/6/6 est:2h needs:t1 id:t5';
  const t = parseTask(line);
  const t2 = parseTask(serializeTask(t));
  assert.strictEqual(t2.text, 'Build API');
  assert.deepStrictEqual(t2.ice, [6, 6, 6]);
  assert.strictEqual(t2.est, 120);
  assert.deepStrictEqual(t2.needs, ['t1']);
  assert.strictEqual(t2.id, 't5');
});

test('iceScore and riceScore compute correctly', () => {
  assert.strictEqual(iceScore([8, 7, 4]), 224);
  assert.strictEqual(riceScore([100, 3, 8, 4]), 600); // 100*3*8/4
  assert.strictEqual(scoreOf(parseTask('- [ ] x ice:5/5/5')), 125);
  assert.strictEqual(scoreOf(parseTask('- [ ] x')), 0);
});

test('isUnblocked respects dependencies', () => {
  const t = parseTask('- [ ] B needs:t1 id:t2');
  assert.strictEqual(isUnblocked(t, new Set()), false);
  assert.strictEqual(isUnblocked(t, new Set(['t1'])), true);
});

test('rank orders by score, then due date', () => {
  const tasks = [
    parseTask('- [ ] low ice:2/2/2 id:a'),
    parseTask('- [ ] high ice:9/9/9 id:b'),
    parseTask('- [ ] mid ice:5/5/5 id:c'),
  ];
  const r = rank(tasks).map((t) => t.id);
  assert.deepStrictEqual(r, ['b', 'c', 'a']);
});

test('plan fills the budget with the best unblocked tasks', () => {
  const tasks = [
    parseTask('- [ ] big win ice:9/9/9 est:2h id:a'),
    parseTask('- [ ] quick win ice:8/8/8 est:30m id:b'),
    parseTask('- [ ] blocked ice:10/10/10 est:1h needs:z id:c'),
    parseTask('- [ ] too long ice:7/7/7 est:5h id:d'),
  ];
  const { chosen, used } = plan(tasks, 180, new Set()); // 3h budget
  const ids = chosen.map((t) => t.id);
  assert.ok(ids.includes('a') && ids.includes('b'));
  assert.ok(!ids.includes('c'), 'blocked task excluded');
  assert.ok(!ids.includes('d'), 'over-budget task excluded');
  assert.strictEqual(used, 150);
});

test('plan excludes done and blocked tasks', () => {
  const tasks = [
    parseTask('- [x] finished ice:9/9/9 est:1h id:a'),
    parseTask('- [ ] open ice:5/5/5 est:1h id:b'),
  ];
  const { chosen } = plan(tasks, 240, new Set(['a']));
  assert.deepStrictEqual(chosen.map((t) => t.id), ['b']);
});

console.log(`\n  ${passed} passed\n`);
