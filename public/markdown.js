function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function trimTrailingUrlPunctuation(raw) {
  let url = raw;
  let trailing = "";
  while (url.length > 8) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"\]]/.test(last)) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = (url.match(/\(/g) || []).length;
      const closes = (url.match(/\)/g) || []).length;
      if (closes > opens) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trailing };
}

function appendInlineRichText(parent, text, hasTask, allowBold = true) {
  if (!text) return;
  // Bold delimiters must hug non-space text and not touch a word, slash or star outside.
  const tokenRe = allowBold
    ? /(?<![\w/*])\*\*(?=[^\s*])(?:`[^`\n]+`|[^*`\n])+?(?<=\S)\*\*(?![\w/*])|`[^`\n]+`|https?:\/\/[^\s<>"'`]+|#\d+\b/g
    : /`[^`\n]+`|https?:\/\/[^\s<>"'`]+|#\d+\b/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parent.append(el("code", "inline-code", token.slice(1, -1)));
    } else if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      appendInlineRichText(strong, token.slice(2, -2), hasTask, false);
      parent.append(strong);
    } else if (token.startsWith("http://") || token.startsWith("https://")) {
      const { url, trailing } = trimTrailingUrlPunctuation(token);
      let parsed = null;
      try {
        parsed = new URL(url);
      } catch {
        parsed = null;
      }
      if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:")) {
        const link = el("a", "md-link", url);
        link.href = parsed.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        parent.append(link);
        if (trailing) parent.append(document.createTextNode(trailing));
      } else {
        parent.append(document.createTextNode(token));
      }
    } else if (token.startsWith("#")) {
      const prevChar = match.index > 0 ? text[match.index - 1] : "";
      const taskId = Number(token.slice(1));
      const known = typeof hasTask === "function" && hasTask(taskId);
      if ((!prevChar || !/[\w/&-]/i.test(prevChar)) && Number.isFinite(taskId) && known) {
        const ref = el("button", "task-ref", `#${taskId}`);
        ref.type = "button";
        ref.dataset.jumpTask = String(taskId);
        ref.setAttribute("aria-label", `Jump to task #${taskId}`);
        parent.append(ref);
      } else {
        parent.append(document.createTextNode(token));
      }
    } else {
      parent.append(document.createTextNode(token));
    }
    lastIndex = tokenRe.lastIndex;
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)));
  }
}

export function renderRichText(text, { hasTask } = {}) {
  const fragment = document.createDocumentFragment();
  const source = typeof text === "string" ? text : "";
  if (!source) return fragment;

  const fenceRe = /```([a-zA-Z0-9_.+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;
  while ((match = fenceRe.exec(source)) !== null) {
    if (match.index > lastIndex) {
      appendInlineRichText(fragment, source.slice(lastIndex, match.index), hasTask);
    }
    const lang = match[1] ? match[1].trim() : "";
    const codeText = match[2].replace(/\r?\n$/, "");
    const wrap = el("div", "md-code-wrap");
    const head = el("div", "md-code-head");
    head.append(el("span", "md-code-lang", lang || "code"));
    const copyBtn = el("button", "btn btn-quiet btn-small md-code-copy", "Copy");
    copyBtn.type = "button";
    copyBtn.setAttribute("aria-label", "Copy code block");
    head.append(copyBtn);
    wrap.append(head);

    const pre = el("pre", "md-code-pre");
    const code = document.createElement("code");
    code.append(document.createTextNode(codeText));
    pre.append(code);
    wrap.append(pre);
    fragment.append(wrap);
    lastIndex = fenceRe.lastIndex;
  }

  if (lastIndex < source.length) {
    appendInlineRichText(fragment, source.slice(lastIndex), hasTask);
  }
  return fragment;
}
