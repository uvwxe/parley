import test from 'node:test';
import assert from 'node:assert/strict';

class TextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
  }
}

class Element {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.className = '';
    this.childNodes = [];
    this.dataset = {};
    this.attributes = {};
  }
  get children() {
    return this.childNodes.filter((node) => node.nodeType === 1);
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join('');
  }
  set textContent(value) {
    this.childNodes = [new TextNode(value)];
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && node.nodeType === 11) this.childNodes.push(...node.childNodes);
      else if (node !== null && node !== undefined) this.childNodes.push(node);
    }
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }
}

class Fragment {
  constructor() {
    this.nodeType = 11;
    this.childNodes = [];
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join('');
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && node.nodeType === 11) this.childNodes.push(...node.childNodes);
      else if (node !== null && node !== undefined) this.childNodes.push(node);
    }
  }
}

globalThis.document = {
  createElement: (tag) => new Element(tag),
  createTextNode: (text) => new TextNode(text),
  createDocumentFragment: () => new Fragment(),
};

const { renderRichText } = await import('../public/markdown.js');

const ALLOWED_TAGS = new Set(['DIV', 'SPAN', 'BUTTON', 'PRE', 'CODE', 'A', 'STRONG']);
const DANGEROUS_TAGS = new Set(['IMG', 'SCRIPT', 'IFRAME', 'SVG', 'OBJECT', 'EMBED']);

function walk(node, visit) {
  visit(node);
  for (const child of node.childNodes || []) walk(child, visit);
}

function elements(root) {
  const found = [];
  walk(root, (node) => {
    if (node.nodeType === 1) found.push(node);
  });
  return found;
}

function tags(root) {
  return elements(root).map((node) => node.tagName);
}

function textOf(root) {
  let text = '';
  walk(root, (node) => {
    if (node.nodeType === 3) text += node.textContent;
  });
  return text;
}

function byTag(root, tag) {
  return elements(root).filter((node) => node.tagName === tag);
}

function byClass(root, className) {
  return elements(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function assertRendersFast(source, label) {
  renderRichText('warm **up**');
  const started = performance.now();
  const fragment = renderRichText(source, { hasTask: () => true });
  const elapsed = performance.now() - started;
  assert.ok(fragment.childNodes.length > 0, `${label}: rendered output`);
  assert.ok(elapsed < 50, `${label}: render took ${elapsed.toFixed(1)}ms`);
  return elapsed;
}

test('hostile markup stays text and never becomes an element', () => {
  const inputs = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '```html\n<img src=x onerror=alert(1)>\n```',
    '```\n<iframe src="https://evil.test"></iframe>\n```',
    '**<script>alert(1)</script>**',
  ];
  for (const input of inputs) {
    const fragment = renderRichText(input);
    for (const node of elements(fragment)) {
      assert.equal(ALLOWED_TAGS.has(node.tagName), true, `${node.tagName} is not whitelisted`);
      assert.equal(DANGEROUS_TAGS.has(node.tagName), false, `${node.tagName} was created`);
    }
    assert.match(textOf(fragment), /<img|<script|<iframe/);
  }
});

test('unsafe and relative URLs are never links', () => {
  const inputs = [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'jav&#x09;ascript:alert(1)',
    '//evil.com/path',
    'ftp://example.com/file',
  ];
  for (const input of inputs) {
    const fragment = renderRichText(input);
    assert.deepEqual(byTag(fragment, 'A'), []);
    assert.equal(textOf(fragment), input);
  }
});

test('http links are safe and trailing punctuation stays outside', () => {
  const fragment = renderRichText('https://example.com/a).');
  const links = byTag(fragment, 'A');
  assert.equal(links.length, 1);
  const link = links[0];
  assert.equal(link.className, 'md-link');
  assert.equal(link.href, 'https://example.com/a');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.textContent, 'https://example.com/a');
  assert.equal(textOf(fragment), 'https://example.com/a).');
});

test('#N is a task ref only when hasTask knows it and never inside code', () => {
  const known = renderRichText('see #12', { hasTask: (id) => id === 12 });
  const refs = byClass(known, 'task-ref');
  assert.equal(refs.length, 1);
  assert.equal(refs[0].tagName, 'BUTTON');
  assert.equal(refs[0].type, 'button');
  assert.equal(refs[0].dataset.jumpTask, '12');
  assert.equal(refs[0].getAttribute('aria-label'), 'Jump to task #12');
  assert.equal(refs[0].textContent, '#12');
  assert.equal(textOf(known), 'see #12');

  assert.deepEqual(byClass(renderRichText('see #12'), 'task-ref'), []);
  assert.deepEqual(byClass(renderRichText('see #12', { hasTask: () => false }), 'task-ref'), []);

  assert.equal(byClass(renderRichText('`#12`', { hasTask: () => true }), 'task-ref').length, 0);
  assert.equal(byClass(renderRichText('```\n#12\n```', { hasTask: () => true }), 'task-ref').length, 0);

  const near = renderRichText('x#12 /#12 &#12 -#12 (#12', { hasTask: () => true });
  assert.equal(byClass(near, 'task-ref').length, 1);
  assert.equal(textOf(near), 'x#12 /#12 &#12 -#12 (#12');
});

test('bold needs non-space inner text and clean outer boundaries', () => {
  const done = renderRichText('**done**');
  assert.deepEqual(tags(done), ['STRONG']);
  assert.equal(done.textContent, 'done');
  assert.equal(byTag(done, 'STRONG')[0].textContent, 'done');

  const inline = renderRichText('a **bold** word');
  assert.deepEqual(tags(inline), ['STRONG']);
  assert.equal(inline.textContent, 'a bold word');

  const paths = renderRichText('src/**/test/**/*.js');
  assert.deepEqual(tags(paths), []);
  assert.equal(paths.textContent, 'src/**/test/**/*.js');

  const math = renderRichText('2 ** 3 ** 4');
  assert.deepEqual(tags(math), []);
  assert.equal(math.textContent, '2 ** 3 ** 4');

  for (const literal of ['word**bold**', '**bold**word', '** spaced**', '**spaced **', '**a * b**']) {
    const fragment = renderRichText(literal);
    assert.deepEqual(tags(fragment), [], literal);
    assert.equal(fragment.textContent, literal);
  }
});

test('inline code inside bold renders as code inside strong', () => {
  const fragment = renderRichText('**`code` inside**');
  const strong = byTag(fragment, 'STRONG');
  assert.equal(strong.length, 1);
  assert.equal(strong[0].textContent, 'code inside');
  const code = byTag(strong[0], 'CODE');
  assert.equal(code.length, 1);
  assert.equal(code[0].className, 'inline-code');
  assert.equal(code[0].textContent, 'code');
  assert.equal(fragment.textContent, 'code inside');

  const starred = renderRichText('**`a**b`**');
  const starredStrong = byTag(starred, 'STRONG');
  assert.equal(starredStrong.length, 1);
  assert.equal(byTag(starredStrong[0], 'CODE')[0].textContent, 'a**b');
  assert.equal(starred.textContent, 'a**b');
});

test('fenced blocks keep the expected structure and stay unformatted', () => {
  const fragment = renderRichText('before\n```js\nconst x = 1; #12 https://x.test **b**\n```\nafter', {
    hasTask: () => true,
  });
  const wraps = byClass(fragment, 'md-code-wrap');
  assert.equal(wraps.length, 1);
  const wrap = wraps[0];
  assert.equal(wrap.tagName, 'DIV');
  assert.equal(wrap.children.length, 2);

  const head = wrap.children[0];
  assert.equal(head.className, 'md-code-head');
  assert.equal(head.children.length, 2);
  assert.equal(head.children[0].className, 'md-code-lang');
  assert.equal(head.children[0].textContent, 'js');

  const copy = head.children[1];
  assert.equal(copy.className, 'btn btn-quiet btn-small md-code-copy');
  assert.equal(copy.tagName, 'BUTTON');
  assert.equal(copy.type, 'button');
  assert.equal(copy.getAttribute('aria-label'), 'Copy code block');
  assert.equal(copy.textContent, 'Copy');

  const pre = wrap.children[1];
  assert.equal(pre.className, 'md-code-pre');
  assert.equal(pre.children.length, 1);
  assert.equal(pre.children[0].tagName, 'CODE');
  assert.equal(pre.children[0].textContent, 'const x = 1; #12 https://x.test **b**');

  assert.equal(byTag(fragment, 'A').length, 0);
  assert.equal(byClass(fragment, 'task-ref').length, 0);
  assert.equal(byClass(fragment, 'inline-code').length, 0);
  assert.equal(fragment.textContent, 'before\njsCopyconst x = 1; #12 https://x.test **b**\nafter');

  const defaultLang = byClass(renderRichText('```\nplain\n```'), 'md-code-lang');
  assert.equal(defaultLang.length, 1);
  assert.equal(defaultLang[0].textContent, 'code');
});

test('an 8 KB adversarial string renders in under 50 ms', () => {
  const unit = '**a `b` #12 https://e.com/a). src/**/x/**/*.js 2 ** 3 ** 4\n```js\n**no** `<img>`\n```\n';
  let source = '';
  while (source.length < 8192) source += unit;
  source = source.slice(0, 8192);

  assertRendersFast(source, '8 KB');
});

test('overlapping backtick/asterisk runs cannot backtrack exponentially', () => {
  for (const n of [24, 40]) {
    assertRendersFast("**" + "`a`".repeat(n) + " tail without close", `unclosed bold n=${n}`);
  }
  for (const n of [20, 40]) {
    assertRendersFast("**" + "`ab`c".repeat(n) + "**x", `interleaved bold n=${n}`);
  }
});
