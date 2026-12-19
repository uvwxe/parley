// Turns a pasted Markdown checklist into the body for POST /api/rooms/:code/plan.
// Pure functions, no DOM access. Limits mirror src/store.js.

export const MAX_PLAN_TASKS = 25;

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
const MAX_FILES = 20;
const MAX_FILE_PATH = 200;
const MAX_BRANCH = 120;
const MAX_DEPS = 10;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const ITEM_RE = /^( {0,3})(?:[-*+]|\d+[.)])(?:\s+(.*))?$/s;
const HEADING_RE = /^\s*#{1,6}(?:\s|$)/;
const KEY_RE = /^(files|branch|after)\s*:\s*(.*)$/i;
const CONTROL_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const expandTabs = (line) => line.replace(/\t/g, '    ');
const indentOf = (line) => line.length - line.trimStart().length;

// Splits "1, 2, #7" into plan item numbers, board task ids and malformed tokens.
function parseRefs(raw) {
  const out = { after: [], blockedBy: [], bad: [] };
  for (const token of raw.split(/[\s,]+/).filter(Boolean)) {
    if (/^#\d+$/.test(token)) out.blockedBy.push(Number(token.slice(1)));
    else if (/^\d+$/.test(token)) out.after.push(Number(token));
    else out.bad.push(token);
  }
  return out;
}

// Strips trailing "!priority" and "(after ...)" tokens, in any order. Works from the end of the
// title with plain string scans so long whitespace runs cannot cause regex backtracking.
function stripTitleTokens(raw) {
  let title = raw.trim();
  let priority = '';
  const refText = [];
  for (;;) {
    title = title.trimEnd();
    if (title.endsWith(')')) {
      const open = title.lastIndexOf('(');
      const inner = open >= 0 ? title.slice(open + 1, -1).trimStart() : '';
      if (open >= 0 && !inner.includes(')') && /^after\b/i.test(inner)) {
        let rest = inner.slice(5).trimStart();
        if (rest.startsWith(':')) rest = rest.slice(1);
        refText.unshift(rest);
        title = title.slice(0, open);
        continue;
      }
    }
    let start = title.length;
    while (start > 0 && !/\s/.test(title[start - 1])) start -= 1;
    const word = title.slice(start);
    if (/^![A-Za-z]\w*$/.test(word)) {
      if (!priority) priority = word.slice(1);
      title = title.slice(0, start);
      continue;
    }
    return { title, priority, refText: refText.length ? refText.join(' ') : null };
  }
}

function cleanBranch(branch) {
  return (
    branch.length <= MAX_BRANCH &&
    /^[A-Za-z0-9._/-]+$/.test(branch) &&
    !/^[-/.]/.test(branch) &&
    !/[/.]$/.test(branch) &&
    !branch.endsWith('.lock') &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.split('/').some((part) => part.startsWith('.'))
  );
}

// Returns the normalized path, or null when the server would refuse it.
function cleanFilePath(raw) {
  const collapsed = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!collapsed || collapsed.startsWith('/') || /^[A-Za-z]:/.test(collapsed)) return null;
  const segments = collapsed.split('/').filter((s) => s !== '.' && s !== '');
  if (!segments.length || segments.includes('..')) return null;
  const path = segments.join('/');
  if (CONTROL_RE.test(path) || path.length > MAX_FILE_PATH) return null;
  return path;
}

// Splits an item's indented lines into field lines and description text.
function readBody(lines) {
  const fields = { files: [], branch: '', after: [] };
  const desc = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const key = line.trim().match(KEY_RE);
    if (!key) {
      desc.push(line.trimEnd());
      continue;
    }
    const name = key[1].toLowerCase();
    if (name === 'files') fields.files.push(...key[2].split(',').map((f) => f.trim()).filter(Boolean));
    else if (name === 'branch') fields.branch = key[2].trim();
    else fields.after.push(key[2]);
  }
  const common = desc.length ? Math.min(...desc.map(indentOf)) : 0;
  const description = desc.map((l) => l.slice(common)).join('\n').trim();
  return { fields, description };
}

// Groups source lines into raw items: { number, line, skipped, text, body }.
function collectItems(lines) {
  const items = [];
  let current = null;
  let anyList = false;
  lines.forEach((raw, i) => {
    const line = expandTabs(raw);
    if (current && line.trim() && indentOf(line) >= current.indent + 2) {
      current.body.push(line);
      return;
    }
    const m = line.match(ITEM_RE);
    if (m) {
      anyList = true;
      let text = (m[2] || '').trim();
      const box = text.match(/^\[([ xX])\](?:\s+|$)/);
      if (box) text = text.slice(box[0].length).trim();
      current = {
        number: items.length + 1,
        line: i + 1,
        indent: m[1].length,
        skipped: Boolean(box) && box[1] !== ' ',
        text,
        body: [],
      };
      items.push(current);
      return;
    }
    if (!line.trim()) return;
    current = null;
  });
  if (anyList) return items;
  // No list at all: every plain line is a task title.
  return lines
    .map((raw, i) => ({ number: 0, line: i + 1, skipped: false, text: raw.trim(), body: [] }))
    .filter((item) => item.text && !HEADING_RE.test(item.text))
    .map((item, i) => ({ ...item, number: i + 1 }));
}

function resolveDeps(item, refs, errors) {
  const after = [];
  const blockedBy = [];
  const fail = (message) => errors.push({ line: item.line, message });
  refs.bad.forEach((t) => fail(`Item ${item.number} has a reference "${t}" that is not a number (use 1, 2 or #7).`));
  for (const id of refs.blockedBy) {
    if (id < 1) fail(`Item ${item.number} refers to board task #${id}, but task ids start at 1.`);
    else if (!blockedBy.includes(id)) blockedBy.push(id);
  }
  for (const n of refs.after) {
    if (n < 1) fail(`Item ${item.number} refers to item ${n}, but items are numbered from 1.`);
    else if (n >= item.number) fail(`Item ${item.number} can only wait on earlier items (got ${n}).`);
    else if (!after.includes(n)) after.push(n);
  }
  return { after, blockedBy };
}

function buildTask(item, skippedNumbers, errors) {
  const fail = (message) => errors.push({ line: item.line, message });
  const { title, priority, refText } = stripTitleTokens(item.text);
  const { fields, description } = readBody(item.body);
  const where = `Item ${item.number}`;

  if (!title) fail(`${where} has no title.`);
  else if (title.length > MAX_TITLE) fail(`${where} has a title longer than ${MAX_TITLE} characters.`);
  if (description.length > MAX_DESCRIPTION) fail(`${where} has a description longer than ${MAX_DESCRIPTION} characters.`);

  let level = 'normal';
  if (priority) {
    if (PRIORITIES.includes(priority.toLowerCase())) level = priority.toLowerCase();
    else fail(`${where} has an unknown priority "!${priority}" (use !low, !normal, !high or !urgent).`);
  }

  const refs = parseRefs([refText || '', ...fields.after].join(' '));
  if (refText !== null && !refText.trim() && !fields.after.length) {
    fail(`${where} has "(after)" with no item numbers.`);
  }
  const deps = resolveDeps(item, refs, errors);
  deps.after = deps.after.filter((n) => !skippedNumbers.has(n));
  if (deps.after.length + deps.blockedBy.length > MAX_DEPS) {
    fail(`${where} waits on more than ${MAX_DEPS} tasks.`);
  }

  if (fields.branch && !cleanBranch(fields.branch)) {
    fail(`${where} has a branch name that is not a valid git branch ("${fields.branch}").`);
  }
  const files = [];
  for (const raw of fields.files) {
    const path = cleanFilePath(raw);
    if (path === null) fail(`${where} has a file path that is not allowed ("${raw}"); use repo-relative paths.`);
    else if (!files.some((f) => f.toLowerCase() === path.toLowerCase())) files.push(path);
  }
  if (files.length > MAX_FILES) fail(`${where} lists more than ${MAX_FILES} files.`);

  return {
    number: item.number,
    line: item.line,
    title,
    description,
    priority: level,
    branch: fields.branch,
    files,
    after: deps.after,
    blockedBy: deps.blockedBy,
  };
}

export function parsePlan(text) {
  const result = { tasks: [], skipped: 0, errors: [] };
  if (typeof text !== 'string' || !text.trim()) return result;
  const items = collectItems(text.split(/\r\n|\r|\n/).map((l) => l.trimEnd()));
  const skippedNumbers = new Set(items.filter((i) => i.skipped).map((i) => i.number));
  result.skipped = skippedNumbers.size;
  for (const item of items) {
    if (item.skipped) continue;
    result.tasks.push(buildTask(item, skippedNumbers, result.errors));
  }
  if (result.tasks.length > MAX_PLAN_TASKS) {
    const extra = result.tasks[MAX_PLAN_TASKS];
    result.errors.push({
      line: extra.line,
      message: `A plan can hold at most ${MAX_PLAN_TASKS} tasks; item ${extra.number} is over the limit.`,
    });
  }
  result.errors.sort((a, b) => a.line - b.line);
  return result;
}

export function planRequest(parsed) {
  const position = new Map(parsed.tasks.map((task, i) => [task.number, i + 1]));
  const tasks = parsed.tasks.map((task) => {
    const out = { title: task.title };
    if (task.description) out.description = task.description;
    if (task.priority && task.priority !== 'normal') out.priority = task.priority;
    if (task.branch) out.branch = task.branch;
    if (task.files && task.files.length) out.files = [...task.files];
    const after = (task.after || []).map((n) => position.get(n)).filter(Boolean);
    if (after.length) out.after = after;
    if (task.blockedBy && task.blockedBy.length) out.blockedBy = [...task.blockedBy];
    return out;
  });
  return { tasks };
}
