import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_PLAN_TASKS, parsePlan, planRequest } from '../public/plan-parse.js';

const FULL = `# Headings are ignored
- [ ] Add users table !high
  files: src/db.js, migrations/001.sql
  branch: parley/users-table
  Any other indented line is description.
  Second line.
- [ ] Users API (after 1)
- [x] Already done
- Write tests !low (after 1, 3, #12)
  after: 2
1. Numbered items work too
2) and this style
`;

const messages = (parsed) => parsed.errors.map((e) => e.message);

test('exports the task limit', () => {
  assert.equal(MAX_PLAN_TASKS, 25);
});

test('parses the full example', () => {
  const p = parsePlan(FULL);
  assert.equal(p.errors.length, 0);
  assert.equal(p.skipped, 1);
  assert.equal(p.tasks.length, 5);
  const [a, b, c] = p.tasks;
  assert.equal(a.title, 'Add users table');
  assert.equal(a.priority, 'high');
  assert.deepEqual(a.files, ['src/db.js', 'migrations/001.sql']);
  assert.equal(a.branch, 'parley/users-table');
  assert.equal(a.description, 'Any other indented line is description.\nSecond line.');
  assert.equal(a.number, 1);
  assert.equal(a.line, 2);
  assert.deepEqual(b.after, [1]);
  assert.equal(b.priority, 'normal');
  assert.equal(c.number, 4);
  assert.equal(c.priority, 'low');
  assert.deepEqual(c.after, [1, 2]);
  assert.deepEqual(c.blockedBy, [12]);
  assert.equal(p.tasks[3].title, 'Numbered items work too');
  assert.equal(p.tasks[4].title, 'and this style');
});

test('skipped items keep their number and planRequest remaps after', () => {
  const p = parsePlan('- [ ] one\n- [x] two\n- [ ] three (after 1)\n- [ ] four (after 3)');
  assert.equal(p.skipped, 1);
  assert.deepEqual(p.tasks.map((t) => t.number), [1, 3, 4]);
  const req = planRequest(p);
  assert.deepEqual(req.tasks[1].after, [1]);
  assert.deepEqual(req.tasks[2].after, [2]);
  assert.equal(req.tasks[0].after, undefined);
});

test('refs to skipped items are dropped silently', () => {
  const p = parsePlan('- [x] done\n- [ ] next (after 1)');
  assert.equal(p.errors.length, 0);
  assert.deepEqual(p.tasks[0].after, []);
  assert.deepEqual(planRequest(p).tasks, [{ title: 'next' }]);
});

test('planRequest omits defaults and empty fields', () => {
  const p = parsePlan('- plain task\n- [ ] rich !urgent\n  branch: a/b\n  files: x.js\n  desc');
  assert.deepEqual(planRequest(p), {
    tasks: [
      { title: 'plain task' },
      { title: 'rich', description: 'desc', priority: 'urgent', branch: 'a/b', files: ['x.js'] },
    ],
  });
});

test('no-list mode treats each plain line as a title', () => {
  const p = parsePlan('# Plan\n\nWrite docs !high\nShip it (after 1)\n  indented is not a continuation');
  assert.equal(p.errors.length, 0);
  assert.deepEqual(p.tasks.map((t) => t.title), ['Write docs', 'Ship it', 'indented is not a continuation']);
  assert.equal(p.tasks[0].priority, 'high');
  assert.deepEqual(p.tasks[1].after, [1]);
});

test('headings and plain lines are ignored when a list exists', () => {
  const p = parsePlan('# Title\nsome intro\n- real item\ntrailing prose');
  assert.deepEqual(p.tasks.map((t) => t.title), ['real item']);
});

test('empty and whitespace-only input', () => {
  assert.deepEqual(parsePlan(''), { tasks: [], skipped: 0, errors: [] });
  assert.deepEqual(parsePlan('  \n\t\n'), { tasks: [], skipped: 0, errors: [] });
});

test('title that is only tokens is an error', () => {
  const p = parsePlan('- !high (after 1)');
  assert.ok(messages(p).some((m) => /no title/.test(m)));
});

test('priority tokens are case-insensitive and unknown ones are errors', () => {
  assert.equal(parsePlan('- a !HIGH').tasks[0].priority, 'high');
  assert.equal(parsePlan('- a !Urgent').tasks[0].priority, 'urgent');
  const p = parsePlan('- a !asap');
  assert.equal(p.tasks[0].title, 'a');
  assert.match(messages(p)[0], /unknown priority "!asap"/);
});

test('tokens can appear in any order', () => {
  const p = parsePlan('- [ ] first\n- [ ] second (after 1) !low\n- [ ] third !high (after: 1 2)');
  assert.equal(p.tasks[1].title, 'second');
  assert.equal(p.tasks[1].priority, 'low');
  assert.equal(p.tasks[2].title, 'third');
  assert.deepEqual(p.tasks[2].after, [1, 2]);
});

test('refs from title and after: line are merged and deduped', () => {
  const p = parsePlan('- a\n- b\n- c (after 1, 2, 1, #5)\n  after: 2, #5, 1');
  assert.equal(p.errors.length, 0);
  assert.deepEqual(p.tasks[2].after, [1, 2]);
  assert.deepEqual(p.tasks[2].blockedBy, [5]);
});

test('ref errors: self, later, zero, malformed', () => {
  const p = parsePlan('- a (after 1)\n- b (after 5)\n- c (after 0, #0)\n- d (after x)');
  assert.equal(p.errors.length, 5);
  assert.equal(p.errors[0].line, 1);
  assert.equal(p.errors[0].message, 'Item 1 can only wait on earlier items (got 1).');
  assert.equal(p.errors[1].message, 'Item 2 can only wait on earlier items (got 5).');
  assert.ok(messages(p).some((m) => /board task #0/.test(m)));
  assert.ok(messages(p).some((m) => /"x"/.test(m)));
});

test('title longer than 200 characters', () => {
  assert.equal(parsePlan(`- ${'a'.repeat(200)}`).errors.length, 0);
  assert.match(messages(parsePlan(`- ${'a'.repeat(201)}`))[0], /title longer than 200/);
});

test('description longer than 4000 characters', () => {
  assert.equal(parsePlan(`- a\n  ${'d'.repeat(4000)}`).errors.length, 0);
  assert.match(messages(parsePlan(`- a\n  ${'d'.repeat(4001)}`))[0], /description longer than 4000/);
});

test('file limits and bad paths', () => {
  const many = Array.from({ length: 21 }, (_, i) => `f${i}.js`).join(', ');
  assert.match(messages(parsePlan(`- a\n  files: ${many}`))[0], /more than 20 files/);
  for (const bad of ['/etc/passwd', '../x.js', 'a/../b', 'C:/x', `${'a'.repeat(201)}`]) {
    assert.match(messages(parsePlan(`- a\n  files: ${bad}`))[0], /file path/, bad);
  }
  assert.deepEqual(parsePlan('- a\n  files: ./src//a.js, SRC/a.js').tasks[0].files, ['src/a.js']);
});

test('bad branch names', () => {
  for (const bad of ['-x', 'a..b', 'a b', 'x.lock', 'a//b', '.hidden', 'end/', 'a/.b']) {
    assert.match(messages(parsePlan(`- a\n  branch: ${bad}`))[0], /branch/, bad);
  }
  assert.equal(parsePlan('- a\n  branch: feat/ok-1.2_x').errors.length, 0);
});

test('more than 10 total dependencies', () => {
  const refs = Array.from({ length: 11 }, (_, i) => `#${i + 1}`).join(', ');
  assert.match(messages(parsePlan(`- a (after ${refs})`))[0], /more than 10/);
  const ten = Array.from({ length: 10 }, (_, i) => `#${i + 1}`).join(', ');
  assert.equal(parsePlan(`- a (after ${ten})`).errors.length, 0);
});

test('26 tasks give one error on the 26th line', () => {
  const lines = Array.from({ length: 26 }, (_, i) => `- task ${i + 1}`);
  const p = parsePlan(`# plan\n${lines.join('\n')}`);
  assert.equal(p.errors.length, 1);
  assert.equal(p.errors[0].line, 27);
  assert.match(p.errors[0].message, /at most 25/);
  assert.equal(parsePlan(lines.slice(0, 25).join('\n')).errors.length, 0);
});

test('skipped items do not count toward the 25 limit', () => {
  const lines = Array.from({ length: 26 }, (_, i) => `- [${i === 0 ? 'x' : ' '}] task ${i + 1}`);
  assert.equal(parsePlan(lines.join('\n')).errors.length, 0);
});

test('CRLF line endings and trailing whitespace', () => {
  const p = parsePlan('- a !high  \r\n  files: x.js \r\n  note   \r\n- b (after 1)\r\n');
  assert.equal(p.errors.length, 0);
  assert.equal(p.tasks[0].title, 'a');
  assert.deepEqual(p.tasks[0].files, ['x.js']);
  assert.equal(p.tasks[0].description, 'note');
  assert.deepEqual(p.tasks[1].after, [1]);
});

test('tabs count as indentation', () => {
  const p = parsePlan('- a\n\tfiles: x.js\n\tdetail\n\t\tdeeper');
  assert.deepEqual(p.tasks[0].files, ['x.js']);
  assert.equal(p.tasks[0].description, 'detail\n    deeper');
});

test('unicode titles are untouched', () => {
  const titles = ['Fix 🐛 in parser', '日本語のタスク', 'مهمة عربية'];
  const p = parsePlan(titles.map((t) => `- ${t}`).join('\n'));
  assert.deepEqual(p.tasks.map((t) => t.title), titles);
});

test('nested bullets stay in the description', () => {
  const p = parsePlan('- parent\n  - sub one\n    - deeper\n  plain\n- next');
  assert.equal(p.tasks.length, 2);
  assert.equal(p.tasks[0].description, '- sub one\n  - deeper\nplain');
});

test('blank lines inside an item do not end it', () => {
  const p = parsePlan('- a\n\n  files: x.js\n\n  more\n- b');
  assert.deepEqual(p.tasks[0].files, ['x.js']);
  assert.equal(p.tasks[0].description, 'more');
});

test('keys are case-insensitive', () => {
  const p = parsePlan('- a\n- b\n  FILES: x.js\n  Branch: foo\n  After: 1');
  assert.deepEqual(p.tasks[1].files, ['x.js']);
  assert.equal(p.tasks[1].branch, 'foo');
  assert.deepEqual(p.tasks[1].after, [1]);
});

test('numbered markers use written position, not the digits', () => {
  const p = parsePlan('5. first\n9) second (after 1)');
  assert.deepEqual(p.tasks.map((t) => t.number), [1, 2]);
  assert.deepEqual(p.tasks[1].after, [1]);
});

test('bold text and rules are not list items', () => {
  const p = parsePlan('**bold line**\n---\n- item');
  assert.deepEqual(p.tasks.map((t) => t.title), ['item']);
});

test('parsePlan never throws on odd input', () => {
  assert.doesNotThrow(() => parsePlan(null));
  assert.doesNotThrow(() => parsePlan('-\n- [\n- [x]\n- ()\n- (after)'));
});

test('title and description lengths count UTF-16 units like the server', () => {
  assert.equal(parsePlan(`- ${'😀'.repeat(100)}`).errors.length, 0);
  assert.match(messages(parsePlan(`- ${'😀'.repeat(101)}`))[0], /title longer than 200/);
  assert.equal(parsePlan(`- ${'日'.repeat(200)}`).errors.length, 0);
  assert.match(messages(parsePlan(`- a\n  ${'😀'.repeat(2001)}`))[0], /description longer/);
});

test('long whitespace runs parse quickly', () => {
  const ws = ' '.repeat(20000);
  const probes = [
    `- a${ws}x`,
    `- a${ws}(after 1)`,
    `- a\n  ${'\t'.repeat(20000)}x`,
    `- a${ws}\n- b${'\t'.repeat(20000)}!high`,
    `-${ws}a\u2028`,
    `- a (after${ws}`,
    `- ${'(after 1) '.repeat(2000)}`,
  ];
  for (const probe of probes) {
    const start = process.hrtime.bigint();
    parsePlan(probe);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 50, `probe took ${ms}ms`);
  }
});
