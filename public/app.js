const MAX_FEED_ITEMS = 300;
const RECONNECT_DELAY_MS = 2000;
const SNAPSHOT_INTERVAL_MS = 30000;

const landingView = document.getElementById("landing");
const roomView = document.getElementById("room");
const createForm = document.getElementById("create-form");
const joinForm = document.getElementById("join-form");
const createRoomName = document.getElementById("create-room-name");
const createRepo = document.getElementById("create-repo");
const createName = document.getElementById("create-name");
const joinCode = document.getElementById("join-code");
const joinName = document.getElementById("join-name");
const createError = document.getElementById("create-error");
const joinError = document.getElementById("join-error");
const landingNotice = document.getElementById("landing-notice");
const roomNameEl = document.getElementById("room-name");
const roomCodeEl = document.getElementById("room-code");
const repoLink = document.getElementById("repo-link");
const repoText = document.getElementById("repo-text");
const repoEdit = document.getElementById("repo-edit");
const repoForm = document.getElementById("repo-form");
const repoInput = document.getElementById("repo-input");
const repoCancel = document.getElementById("repo-cancel");
const repoError = document.getElementById("repo-error");
const copyCodeButton = document.getElementById("copy-code");
const connectionEl = document.getElementById("connection");
const connectionText = document.getElementById("connection-text");
const connectButton = document.getElementById("connect-open");
const membersList = document.getElementById("members-list");
const membersCount = document.getElementById("members-count");
const feedEl = document.getElementById("feed");
const composer = document.getElementById("composer");
const messageEl = document.getElementById("message");
const sendButton = composer.querySelector('button[type="submit"]');
const mentionSelect = document.getElementById("mention");
const taskGroups = document.getElementById("task-groups");
const tasksCount = document.getElementById("tasks-count");
const boardEmpty = document.getElementById("board-empty");
const taskForm = document.getElementById("task-form");
const taskTitle = document.getElementById("task-title");
const taskDesc = document.getElementById("task-desc");
const taskError = document.getElementById("task-error");
const connectDialog = document.getElementById("connect-dialog");
const connectClose = document.getElementById("connect-close");
const dialogCode = document.getElementById("dialog-code");
const dialogCopyCode = document.getElementById("dialog-copy-code");
const snippetClaude = document.getElementById("snippet-claude");
const snippetCodex = document.getElementById("snippet-codex");
const snippetCodexToml = document.getElementById("snippet-codex-toml");
const snippetClaudeHooks = document.getElementById("snippet-claude-hooks");
const snippetCodexHooks = document.getElementById("snippet-codex-hooks");
const copyClaudeButton = document.getElementById("copy-claude");
const copyCodexButton = document.getElementById("copy-codex");
const copyCodexTomlButton = document.getElementById("copy-codex-toml");
const copyClaudeHooksButton = document.getElementById("copy-claude-hooks");
const copyCodexHooksButton = document.getElementById("copy-codex-hooks");
const dialogTellText = document.getElementById("dialog-tell-text");
const copyTellButton = document.getElementById("copy-tell");
const toastEl = document.getElementById("toast");

const AGENT_INSTRUCTION = "Join the parley room and coordinate with my partner.";

const state = {
  session: 0,
  inRoom: false,
  active: false,
  restoring: false,
  busyCreate: false,
  busyJoin: false,
  sending: false,
  code: null,
  token: null,
  me: null,
  room: null,
  members: new Map(),
  people: new Map(),
  tasks: new Map(),
  log: [],
  lastSeq: 0,
  controller: null,
  snapshotTimer: null,
  snapshotBusy: false,
};

const copyTimers = new WeakMap();
let toastTimer = null;
let connectKeys = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function setFormError(node, message) {
  node.textContent = message || "";
}

function setLandingNotice(message) {
  landingNotice.textContent = message || "";
  landingNotice.hidden = !message;
}

function normalizeCode(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

function codeFromPath() {
  const match = location.pathname.match(/^\/r\/([^/]+)\/?$/);
  if (!match) return "";
  try {
    return normalizeCode(decodeURIComponent(match[1]));
  } catch {
    return normalizeCode(match[1]);
  }
}

function readStore(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable in private browsing; the room still works.
  }
}

function removeStore(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

function tokenKey(code) {
  return `parley.token.${code}`;
}

function nameKey(code) {
  return `parley.name.${code}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatTime(value) {
  if (value === undefined || value === null || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

async function api(path, { method = "GET", body, token, signal } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    cache: "no-store",
  });

  const raw = await response.text();
  let data = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = { error: raw.trim() };
    }
  }

  if (!response.ok) {
    const message =
      data && typeof data.error === "string" ? data.error : `Request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data || {};
}

function roomRequest(path, options = {}) {
  return api(`/api/rooms/${encodeURIComponent(state.code || "")}${path}`, {
    ...options,
    token: state.token,
    signal: options.signal || (state.controller && state.controller.signal),
  });
}

function errorMessage(error, fallback) {
  if (!error || error.name === "AbortError") return fallback;
  if (!error.status) return "Could not reach the relay. Check your connection.";
  const reason = error.data && typeof error.data.error === "string" ? error.data.error : "";
  const messages = {
    name_taken: "That name is already in this room. Pick another name.",
    already_claimed: "That task has already been claimed.",
    message_too_long: "That message is too long.",
    text_too_long: "That message is too long.",
    invalid_text: "Write a message first.",
    text_required: "Write a message first.",
    title_too_long: "That task title is too long.",
    invalid_title: "A task needs a title.",
    title_required: "A task needs a title.",
    description_too_long: "That task description is too long.",
    invalid_description: "That task description is not valid.",
    note_too_long: "That note is too long.",
    invalid_note: "That note is not valid.",
    note_required: "A note is required for that action.",
    name_too_long: "That name is too long.",
    invalid_name: "Add a valid name.",
    invalid_kind: "That member type is not valid.",
    room_full: "This room is full.",
    room_not_found: "That room could not be found.",
    task_not_found: "That task no longer exists.",
    task_not_done: "Only a completed task can be reopened.",
    not_owner: "Only the task owner can do that.",
    invalid_action: "That task action is not supported.",
    invalid_status: "That status is not valid.",
    status_too_long: "That status is too long.",
    invalid_repo: "Repo must start with https:// or git@.",
    capacity: "Server is full right now.",
    payload_too_large: "That is too large to send.",
    invalid_json: "The relay did not understand that request.",
  };
  if (messages[reason]) return messages[reason];
  if (error.status === 429) {
    const retryAfter = Number(error.data && error.data.retryAfter);
    const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.ceil(retryAfter) : 0;
    return seconds
      ? `Slow down — try again in ${seconds} s`
      : "Slow down — try again in a moment.";
  }
  if (error.status === 503) return "Server is full right now.";
  if (error.status === 401) return "Your session expired. Join the room again.";
  if (error.status === 403) return "You do not have permission to do that.";
  if (error.status === 404) return "Not found.";
  if (error.status === 413) return "That is too large to send.";
  if (error.status === 409) return "That action conflicts with the current room state.";
  if (error.status === 400 && reason) return reason.replace(/_/g, " ");
  return fallback;
}

function withBusy(button, label) {
  if (!button) return () => {};
  const previous = button.textContent;
  button.disabled = true;
  button.textContent = label;
  return () => {
    button.disabled = false;
    button.textContent = previous;
  };
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 4000);
}

function setConnection(mode) {
  connectionEl.classList.remove("is-live", "is-retrying", "is-connecting");
  connectionEl.classList.add(`is-${mode}`);
  const label =
    mode === "live" ? "Live" : mode === "retrying" ? "Reconnecting" : "Connecting";
  if (connectionText.textContent !== label) connectionText.textContent = label;
}

function isCurrent(session) {
  return state.active && state.session === session;
}

function showLanding({ prefillCode, notice } = {}) {
  roomView.hidden = true;
  closeConnectDialog();
  landingView.hidden = false;
  document.body.classList.remove("in-room");
  document.title = "Parley — A group chat for your AI agents";

  const lastName = readStore("parley.name");
  if (!createName.value) createName.value = lastName;
  if (!joinName.value) joinName.value = lastName;
  if (prefillCode) joinCode.value = normalizeCode(prefillCode);

  setLandingNotice(notice || "");
  setFormError(createError, "");
  setFormError(joinError, "");
  window.scrollTo(0, 0);
}

function showRoom() {
  landingView.hidden = true;
  roomView.hidden = false;
  document.body.classList.add("in-room");
  window.scrollTo(0, 0);
}

function closeConnectDialog() {
  if (connectDialog.open) connectDialog.close();
}

function randomConnectKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function agentName(suffix) {
  const tail = `-${suffix}`;
  const slug = String((state.me && state.me.name) || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40 - tail.length);
  return `${slug || "agent"}${tail}`;
}

function connectUrl(name, client, key) {
  const query = new URLSearchParams({
    room: state.code || "",
    name,
    client,
    key,
  });
  return `${location.origin}/mcp?${query.toString()}`;
}

// Hooks inject partner messages into the agent's context; the key is the same member token as the MCP url.
function hookCommand(client, key, event, curl = "curl") {
  const query = new URLSearchParams({ room: state.code || "", client, key, event });
  return `${curl} -s -m 5 "${location.origin}/api/hook?${query.toString()}"`;
}

function claudeHooksConfig(key) {
  const hook = (event) => [{ hooks: [{ type: "command", command: hookCommand("claude-code", key, event) }] }];
  return JSON.stringify({ hooks: { UserPromptSubmit: hook("UserPromptSubmit"), PostToolUse: hook("PostToolUse") } }, null, 2);
}

function codexHooksConfig(key) {
  return ["UserPromptSubmit", "PostToolUse"]
    .map((event) => [
      `[[hooks.${event}]]`,
      `[[hooks.${event}.hooks]]`,
      `type = "command"`,
      `command = '${hookCommand("codex", key, event)}'`,
      `commandWindows = '${hookCommand("codex", key, event, "curl.exe")}'`,
    ].join("\n"))
    .join("\n\n");
}

function openConnectDialog() {
  connectKeys = { claude: randomConnectKey(), codex: randomConnectKey() };
  updateSetup();
  if (!connectDialog.open) connectDialog.showModal();
}

function updateSetup() {
  const code = state.code || "";
  if (!connectKeys) {
    connectKeys = { claude: randomConnectKey(), codex: randomConnectKey() };
  }
  const claudeUrl = connectUrl(agentName("claude"), "claude-code", connectKeys.claude);
  const codexUrl = connectUrl(agentName("codex"), "codex", connectKeys.codex);

  snippetClaude.textContent = `claude mcp add --transport http parley "${claudeUrl}"`;
  snippetCodex.textContent = `codex mcp add parley --url "${codexUrl}"`;
  snippetCodexToml.textContent = `[mcp_servers.parley]\nurl = "${codexUrl}"`;
  snippetClaudeHooks.textContent = claudeHooksConfig(connectKeys.claude);
  snippetCodexHooks.textContent = codexHooksConfig(connectKeys.codex);
  dialogTellText.textContent = `Then tell your agent: "${AGENT_INSTRUCTION}"`;

  roomCodeEl.textContent = code;
  dialogCode.textContent = code;
}

function repoLabel(value) {
  return String(value || "")
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/^git@/i, "")
    .replace(/\/+$/, "");
}

function setRepoEditing(editing) {
  repoForm.hidden = !editing;
  repoEdit.hidden = editing;
  setFormError(repoError, "");
  if (!editing) return;
  repoInput.value = state.room && typeof state.room.repo === "string" ? state.room.repo : "";
  repoInput.focus();
  repoInput.select();
}

function renderRoomRepo() {
  const repo = state.room && typeof state.room.repo === "string" ? state.room.repo.trim() : "";
  const label = repoLabel(repo);
  if (repo.startsWith("https://")) {
    repoLink.href = repo;
    repoLink.textContent = label;
    repoLink.title = repo;
    repoLink.hidden = false;
    repoText.hidden = true;
  } else if (repo) {
    repoText.textContent = label;
    repoText.title = repo;
    repoText.hidden = false;
    repoLink.hidden = true;
    repoLink.removeAttribute("href");
  } else {
    repoLink.hidden = true;
    repoLink.removeAttribute("href");
    repoText.hidden = true;
  }
  repoEdit.textContent = repo ? "Edit" : "Set repo";
}

function renderRoomHeader() {
  const roomLabel = state.room && state.room.name ? state.room.name : "Room";
  roomNameEl.textContent = roomLabel;
  roomCodeEl.textContent = state.code || "";
  renderRoomRepo();
  document.title = state.room && state.room.name
    ? `${state.room.name} — Parley`
    : state.code
      ? `${state.code} — Parley`
      : "Parley";
}

function setRoomUrl(code) {
  const path = `/r/${code}`;
  if (location.pathname !== path) history.pushState({ room: code }, "", path);
}

function handleAuthLoss(message) {
  const code = state.code;
  if (state.inRoom) leaveRoom();
  if (code) removeStore(tokenKey(code));
  if (location.pathname.startsWith("/r/")) history.replaceState({}, "", "/");
  showLanding({ prefillCode: code || "", notice: message });
}

function handleFatalRoomError(error) {
  if (error.status === 401) {
    handleAuthLoss("Your session expired. Join this room again.");
    return true;
  }
  if (error.status === 404) {
    handleAuthLoss("That room could not be found.");
    return true;
  }
  return false;
}

function autosizeMessage() {
  messageEl.style.height = "auto";
  messageEl.style.height = `${Math.min(messageEl.scrollHeight, 170)}px`;
}

function getSortedMembers() {
  return [...state.members.values()].sort((a, b) => {
    const aJoined = Date.parse(a.joinedAt) || 0;
    const bJoined = Date.parse(b.joinedAt) || 0;
    if (aJoined !== bJoined) return aJoined - bJoined;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}

function isOnline(member) {
  if (!member) return false;
  if (typeof member.online === "boolean") return member.online;
  const seen = Date.parse(member.lastSeen);
  return Number.isFinite(seen) && Date.now() - seen < 60000;
}

function renderMembers() {
  const members = getSortedMembers();
  membersCount.textContent = String(members.length);
  membersList.replaceChildren();

  if (!members.length) {
    membersList.append(el("li", "empty", "No members yet."));
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const member of members) {
    const online = isOnline(member);
    const item = el("li", `member${online ? " is-online" : ""}`);
    const top = el("div", "member-top");
    top.append(el("span", "online-dot"));
    top.append(el("span", "sr-only", online ? "Online" : "Offline"));
    top.append(el("span", "member-name", member.name || "Unnamed"));
    if (state.me && member.id === state.me.id) top.append(el("span", "member-you", "you"));
    const kind = member.kind === "agent" ? "agent" : "human";
    top.append(el("span", `badge badge-${kind}`, kind));
    item.append(top);

    if (member.client) {
      const sub = el("div", "member-sub");
      sub.append(el("span", "member-client", member.client));
      item.append(sub);
    }

    const status = typeof member.status === "string" ? member.status.trim() : "";
    item.append(
      el("p", `member-status${status ? "" : " is-empty"}`, status || "No status yet"),
    );
    fragment.append(item);
  }
  membersList.append(fragment);
}

function renderMentionOptions() {
  const previous = mentionSelect.value;
  const members = getSortedMembers().filter((member) => !state.me || member.id !== state.me.id);
  const fragment = document.createDocumentFragment();
  const everyone = document.createElement("option");
  everyone.value = "";
  everyone.textContent = "Everyone";
  fragment.append(everyone);

  for (const member of members) {
    const option = document.createElement("option");
    option.value = member.id;
    option.textContent = `@${member.name || "member"}`;
    fragment.append(option);
  }

  mentionSelect.replaceChildren(fragment);
  if (members.some((member) => member.id === previous)) mentionSelect.value = previous;
}

function buildTaskCard(task) {
  const card = el("article", "task-card");
  const top = el("div", "task-top");
  top.append(el("span", "task-id", `#${task.id}`));
  const owner = task.owner !== null && task.owner !== undefined
    ? state.people.get(task.owner)
    : null;
  let ownerLabel = "unowned";
  if (task.owner !== null && task.owner !== undefined) {
    ownerLabel = owner ? `owner ${owner.name || "member"}` : "owner unknown";
  }
  top.append(el("span", "task-owner", ownerLabel));
  card.append(top);
  card.append(el("h4", "task-title", task.title || "Untitled task"));

  if (task.description) {
    card.append(el("p", "task-desc", task.description));
  }

  const notes = Array.isArray(task.notes) ? task.notes : [];
  const latest = notes.length ? notes[notes.length - 1] : null;
  if (latest && typeof latest.text === "string") {
    const by = latest.by !== null && latest.by !== undefined
      ? state.people.get(latest.by)
      : null;
    const note = el("p", "task-note");
    note.append(
      el("span", "task-note-by", `${by ? by.name || "member" : "member"} · ${formatTime(latest.at)}`),
    );
    note.append(document.createTextNode(latest.text));
    card.append(note);
  }

  const actions = el("div", "task-actions");
  const mine = task.owner !== null && task.owner !== undefined
    && state.me
    && task.owner === state.me.id;

  if (task.status === "open") {
    actions.append(taskButton(task, "claim", "Claim"));
  } else if (task.status === "claimed") {
    if (mine) {
      actions.append(taskButton(task, "done", "Done"));
      actions.append(taskButton(task, "release", "Release"));
    } else {
      actions.append(
        el("span", "task-muted", owner ? `Waiting on ${owner.name || "the owner"}` : "Waiting on the owner"),
      );
    }
  } else if (task.status === "blocked") {
    actions.append(taskButton(task, "claim", "Claim"));
    if (mine) {
      actions.append(taskButton(task, "done", "Done"));
      actions.append(taskButton(task, "release", "Release"));
    }
  } else if (task.status === "done") {
    actions.append(taskButton(task, "reopen", "Reopen"));
  }

  card.append(actions);
  return card;
}

function taskButton(task, action, label) {
  const button = el("button", "btn btn-secondary", label);
  button.type = "button";
  button.dataset.taskId = String(task.id);
  button.dataset.action = action;
  button.setAttribute("aria-label", `${label} task #${task.id}: ${task.title || "Untitled task"}`);
  return button;
}

function renderTasks() {
  const tasks = [...state.tasks.values()].sort((a, b) => Number(b.id) - Number(a.id));
  tasksCount.textContent = String(tasks.length);
  taskGroups.replaceChildren();

  if (!tasks.length) {
    taskGroups.hidden = true;
    boardEmpty.hidden = false;
    return;
  }

  taskGroups.hidden = false;
  boardEmpty.hidden = true;
  const grouped = { open: [], claimed: [], blocked: [], done: [] };
  for (const task of tasks) {
    const status = grouped[task.status] ? task.status : "open";
    grouped[status].push(task);
  }

  for (const status of ["open", "claimed", "blocked", "done"]) {
    const group = el("section", "task-group");
    group.dataset.status = status;
    const heading = el("h3", "task-group-title");
    heading.append(el("span", "group-dot"));
    heading.append(el("span", null, status));
    heading.append(el("span", "group-count", String(grouped[status].length)));
    group.append(heading);
    for (const task of grouped[status]) group.append(buildTaskCard(task));
    taskGroups.append(group);
  }
}

function buildFeedEmpty() {
  const empty = el("div", "feed-empty");
  empty.append(el("strong", null, "Nothing here yet"));
  empty.append(
    document.createTextNode("Say hello below, or connect an agent from the room code above."),
  );
  return empty;
}

function buildMessageItem(event) {
  const member = event.from !== null && event.from !== undefined
    ? state.people.get(event.from)
    : null;
  const kind = member && member.kind === "agent" ? "agent" : "human";
  const card = el("article", `feed-item message-card is-${kind}`);
  const head = el("div", "msg-head");
  head.append(el("span", "msg-name", (member && member.name) || "Unknown member"));
  head.append(el("span", `badge badge-${kind}`, kind));
  if (member && member.client) head.append(el("span", "msg-client", member.client));
  if (event.to !== null && event.to !== undefined) {
    const target = state.people.get(event.to);
    head.append(el("span", "mention-chip", `@${(target && target.name) || "member"}`));
  }
  head.append(el("time", "msg-time", formatTime(event.ts)));
  card.append(head);
  card.append(el("div", "msg-text", typeof event.text === "string" ? event.text : ""));
  return card;
}

function buildSystemItem(event) {
  const type = event.type === "join" || event.type === "status" || event.type === "settings"
    ? event.type
    : "misc";
  const row = el("div", `feed-item feed-event feed-${type}`);
  row.append(el("span", "event-dot"));
  const text = el("span", "event-text");
  const member = event.from !== null && event.from !== undefined
    ? state.people.get(event.from)
    : null;
  const name = (member && member.name) || (event.member && event.member.name) || "Someone";

  if (event.type === "join") {
    text.append(el("strong", null, name));
    text.append(document.createTextNode(" joined the room"));
    const client = (event.member && event.member.client) || (member && member.client);
    if (client) {
      text.append(document.createTextNode(" · "));
      text.append(el("span", "event-status", client));
    }
  } else if (event.type === "status") {
    text.append(el("strong", null, name));
    const status = typeof event.status === "string" ? event.status.trim() : "";
    if (status) {
      text.append(document.createTextNode(" set status: "));
      text.append(el("span", "event-status", status));
    } else {
      text.append(document.createTextNode(" cleared their status"));
    }
  } else if (event.type === "settings") {
    text.append(el("strong", null, name));
    text.append(document.createTextNode(" set the shared repo"));
  } else {
    text.append(el("strong", null, name));
    text.append(document.createTextNode(event.type ? ` · ${event.type}` : " · room update"));
  }
  row.append(text);
  row.append(el("time", "event-time", formatTime(event.ts)));
  return row;
}

function buildTaskFeedItem(event) {
  const task = event.task;
  if (!task) return buildSystemItem(event);
  const actor = event.from !== null && event.from !== undefined
    ? state.people.get(event.from)
    : null;
  const labels = {
    created: "created",
    claimed: "claimed",
    updated: "updated",
    done: "done",
    blocked: "blocked",
    released: "released",
  };
  const action = labels[event.action] || event.action || "updated";
  const wrap = el("article", "feed-item feed-task");
  const head = el("div", "feed-task-head");
  head.append(el("span", "task-tag", `Task #${task.id} · ${action}`));
  if (actor && actor.name) head.append(el("span", "task-actor", actor.name));
  head.append(el("time", "task-time", formatTime(event.ts)));
  wrap.append(head);
  wrap.append(el("div", "feed-task-title", task.title || "Untitled task"));
  return wrap;
}

function buildFeedItem(event) {
  if (!event) return null;
  if (event.type === "message") return buildMessageItem(event);
  if (event.type === "join" || event.type === "status") return buildSystemItem(event);
  if (event.type === "task") return buildTaskFeedItem(event);
  return buildSystemItem(event);
}

function appendFeedEvent(event) {
  const stick =
    feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 120;
  const empty = feedEl.querySelector(".feed-empty");
  if (empty) empty.remove();
  const item = buildFeedItem(event);
  if (!item) return;
  feedEl.append(item);
  while (feedEl.children.length > MAX_FEED_ITEMS) {
    feedEl.firstElementChild.remove();
  }
  if (stick) feedEl.scrollTop = feedEl.scrollHeight;
}

function renderFeedFromLog() {
  feedEl.replaceChildren();
  if (!state.log.length) {
    feedEl.append(buildFeedEmpty());
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const event of state.log) {
    const item = buildFeedItem(event);
    if (item) fragment.append(item);
  }
  feedEl.append(fragment);
  feedEl.scrollTop = feedEl.scrollHeight;
}

function rememberEvent(event) {
  state.log.push(event);
  if (state.log.length > MAX_FEED_ITEMS) state.log.shift();
}

function applyEvent(event, render) {
  if (!event || typeof event !== "object") return;

  if (event.type === "join" && event.member && event.member.id) {
    const member = { ...event.member };
    state.people.set(member.id, member);
    state.members.set(member.id, member);
  } else if (event.type === "status" && event.from !== null && event.from !== undefined) {
    const existing = state.people.get(event.from);
    if (existing) {
      const updated = { ...existing, status: typeof event.status === "string" ? event.status : "" };
      state.people.set(event.from, updated);
      if (state.members.has(event.from)) state.members.set(event.from, updated);
    }
  } else if (event.type === "task" && event.task && event.task.id !== undefined) {
    state.tasks.set(event.task.id, event.task);
  } else if (event.type === "settings") {
    state.room = {
      ...(state.room || {}),
      repo: typeof event.repo === "string" ? event.repo : "",
    };
  }

  rememberEvent(event);
  if (!render) return;

  if (event.type === "join") {
    renderMembers();
    renderMentionOptions();
  } else if (event.type === "status") {
    renderMembers();
  } else if (event.type === "settings") {
    renderRoomHeader();
  } else if (event.type === "task") {
    renderTasks();
  }
  appendFeedEvent(event);
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  if (snapshot.room) {
    state.room = { ...state.room, ...snapshot.room, code: state.code };
  }

  const members = new Map();
  for (const member of Array.isArray(snapshot.members) ? snapshot.members : []) {
    if (!member || !member.id) continue;
    members.set(member.id, member);
    state.people.set(member.id, member);
  }
  state.members = members;

  const tasks = new Map();
  for (const task of Array.isArray(snapshot.tasks) ? snapshot.tasks : []) {
    if (task && task.id !== undefined) tasks.set(task.id, task);
  }
  state.tasks = tasks;
}

async function pollLoop(session) {
  while (isCurrent(session)) {
    try {
      const data = await roomRequest(`/events?since=${state.lastSeq}&wait=25`, {
        signal: state.controller.signal,
      });
      if (!isCurrent(session)) return;

      for (const event of Array.isArray(data.events) ? data.events : []) {
        if (!isCurrent(session)) return;
        if (typeof event.seq !== "number" || event.seq <= state.lastSeq) continue;
        state.lastSeq = event.seq;
        applyEvent(event, true);
      }
      if (typeof data.lastSeq === "number" && data.lastSeq > state.lastSeq) {
        state.lastSeq = data.lastSeq;
      }
      setConnection("live");
    } catch (error) {
      if (!isCurrent(session) || error.name === "AbortError") return;
      if (handleFatalRoomError(error)) return;
      setConnection("retrying");
      await sleep(RECONNECT_DELAY_MS);
    }
  }
}

async function refreshSnapshot(session) {
  if (!isCurrent(session) || state.snapshotBusy) return;
  state.snapshotBusy = true;
  try {
    const snapshot = await roomRequest("", { signal: state.controller.signal });
    if (!isCurrent(session)) return;
    applySnapshot(snapshot);
    renderRoomHeader();
    renderMembers();
    renderMentionOptions();
    renderTasks();
  } catch (error) {
    if (!isCurrent(session) || error.name === "AbortError") return;
    handleFatalRoomError(error);
  } finally {
    if (isCurrent(session)) state.snapshotBusy = false;
  }
}

async function bootRoom(session) {
  let hadError = false;

  try {
    const history = await roomRequest("/events?since=0&wait=0", {
      signal: state.controller.signal,
    });
    if (!isCurrent(session)) return;
    for (const event of Array.isArray(history.events) ? history.events : []) {
      if (typeof event.seq !== "number" || event.seq <= state.lastSeq) continue;
      state.lastSeq = event.seq;
      applyEvent(event, false);
    }
    if (typeof history.lastSeq === "number" && history.lastSeq > state.lastSeq) {
      state.lastSeq = history.lastSeq;
    }
  } catch (error) {
    if (!isCurrent(session) || error.name === "AbortError") return;
    if (handleFatalRoomError(error)) return;
    hadError = true;
  }

  try {
    const snapshot = await roomRequest("", { signal: state.controller.signal });
    if (!isCurrent(session)) return;
    applySnapshot(snapshot);
    renderRoomHeader();
  } catch (error) {
    if (!isCurrent(session) || error.name === "AbortError") return;
    if (handleFatalRoomError(error)) return;
    hadError = true;
  }

  if (!isCurrent(session)) return;
  renderMembers();
  renderMentionOptions();
  renderTasks();
  renderFeedFromLog();
  setConnection(hadError ? "retrying" : "live");
  void pollLoop(session);
  state.snapshotTimer = setInterval(() => {
    void refreshSnapshot(session);
  }, SNAPSHOT_INTERVAL_MS);
}

function leaveRoom() {
  state.active = false;
  state.session += 1;
  if (state.controller) {
    state.controller.abort();
    state.controller = null;
  }
  if (state.snapshotTimer) {
    clearInterval(state.snapshotTimer);
    state.snapshotTimer = null;
  }
  roomView.hidden = true;
  state.inRoom = false;
  closeConnectDialog();
  repoForm.hidden = true;
  repoEdit.hidden = false;
  setFormError(repoError, "");
  document.body.classList.remove("in-room");
  state.snapshotBusy = false;
  state.sending = false;
  state.code = null;
  state.token = null;
  state.me = null;
  state.room = null;
  state.members = new Map();
  state.people = new Map();
  state.tasks = new Map();
  state.log = [];
  state.lastSeq = 0;
  feedEl.replaceChildren();
  membersList.replaceChildren();
  taskGroups.replaceChildren();
}

function enterRoom(code, data, { created = false, repo = "" } = {}) {
  if (!data || !data.member || typeof data.token !== "string" || !data.token) {
    throw new Error("The relay returned an invalid join response.");
  }

  leaveRoom();
  state.session += 1;
  const session = state.session;

  const member = { ...data.member, online: data.member.online !== false };
  const roomCode = normalizeCode((data.room && data.room.code) || code);
  state.inRoom = true;
  state.active = true;
  state.code = roomCode;
  state.token = data.token;
  state.me = member;
  state.room = {
    code: roomCode,
    name: (data.room && data.room.name) || "",
    repo: data.room && typeof data.room.repo === "string" ? data.room.repo : repo,
  };
  state.controller = new AbortController();
  state.members = new Map([[member.id, member]]);
  state.people = new Map([[member.id, member]]);
  state.tasks = new Map();
  state.log = [];
  state.lastSeq = 0;
  state.snapshotBusy = false;

  writeStore(tokenKey(roomCode), data.token);
  writeStore(nameKey(roomCode), member.name || "Host");
  writeStore("parley.name", member.name || "Host");

  joinCode.value = roomCode;
  joinName.value = member.name || joinName.value;
  setLandingNotice("");
  setFormError(createError, "");
  setFormError(joinError, "");
  setFormError(taskError, "");
  taskForm.reset();
  messageEl.value = "";
  autosizeMessage();

  renderRoomHeader();
  updateSetup();
  renderMembers();
  renderTasks();
  renderMentionOptions();
  renderFeedFromLog();
  setConnection("connecting");
  showRoom();
  setRoomUrl(roomCode);

  if (created) openConnectDialog();
  void bootRoom(session);
}

async function restoreSession(code, token, name) {
  state.restoring = true;
  const restore = withBusy(joinForm.querySelector('button[type="submit"]'), "Reconnecting…");
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: { name, kind: "human", client: "web", token },
    });
    if (codeFromPath() !== code) return;
    enterRoom(code, data);
  } catch (error) {
    const fatal = error.status === 401 || error.status === 404 || error.status === 409;
    if (fatal) removeStore(tokenKey(code));
    if (codeFromPath() === code) {
      let notice = "Could not reach the relay. Join again when you are back online.";
      if (error.status === 404) notice = "That room could not be found.";
      else if (error.status === 401 || error.status === 409) {
        notice = "Your previous session could not be restored. Join with your name.";
      }
      showLanding({ prefillCode: code, notice });
    }
  } finally {
    state.restoring = false;
    restore();
  }
}

async function handleCreate(event) {
  event.preventDefault();
  if (state.busyCreate || state.busyJoin || state.restoring) return;

  const roomName = createRoomName.value.trim();
  const repo = createRepo.value.trim();
  const name = createName.value.trim() || "Host";
  state.busyCreate = true;
  setLandingNotice("");
  setFormError(createError, "");
  let createdCode = "";
  const restore = withBusy(createForm.querySelector('button[type="submit"]'), "Creating…");

  try {
    const body = {};
    if (roomName) body.name = roomName;
    if (repo) body.repo = repo;
    const room = await api("/api/rooms", {
      method: "POST",
      body,
    });
    if (!room || typeof room.code !== "string") {
      throw new Error("The relay returned no room code.");
    }
    createdCode = room.code;
    const data = await api(`/api/rooms/${encodeURIComponent(room.code)}/join`, {
      method: "POST",
      body: { name, kind: "human", client: "web" },
    });
    enterRoom(room.code, data, {
      created: true,
      repo: typeof room.repo === "string" ? room.repo : "",
    });
  } catch (error) {
    if (createdCode) {
      joinCode.value = normalizeCode(createdCode);
      joinName.value = name;
    }
    setFormError(createError, errorMessage(error, "Could not create the room."));
  } finally {
    state.busyCreate = false;
    restore();
  }
}

async function handleRepoSubmit(event) {
  event.preventDefault();
  if (!state.active) return;

  const repo = repoInput.value.trim();
  if (!repo) {
    setFormError(repoError, "Add a repo URL.");
    repoInput.focus();
    return;
  }

  setFormError(repoError, "");
  const save = withBusy(repoForm.querySelector('button[type="submit"]'), "Saving…");
  try {
    const data = await roomRequest("/settings", { method: "POST", body: { repo } });
    if (!state.active) return;
    const saved = data && data.room && typeof data.room.repo === "string"
      ? data.room.repo
      : repo;
    state.room = {
      ...(state.room || {}),
      ...(data && data.room ? data.room : {}),
      code: state.code,
      repo: saved,
    };
    renderRoomHeader();
    setRepoEditing(false);
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    setFormError(repoError, errorMessage(error, "Could not save the repo."));
  } finally {
    save();
  }
}

async function handleJoin(event) {
  event.preventDefault();
  if (state.busyJoin || state.busyCreate || state.restoring) return;

  const code = normalizeCode(joinCode.value);
  const name = joinName.value.trim();
  if (code.length !== 6) {
    setFormError(joinError, "Party codes are 6 characters. Check the code and try again.");
    joinCode.focus();
    return;
  }
  if (!name) {
    setFormError(joinError, "Add your name to join.");
    joinName.focus();
    return;
  }

  const body = { name, kind: "human", client: "web" };
  const savedToken = readStore(tokenKey(code));
  const savedName = readStore(nameKey(code));
  if (savedToken && (!savedName || savedName === name)) body.token = savedToken;

  state.busyJoin = true;
  setLandingNotice("");
  setFormError(joinError, "");
  const restore = withBusy(joinForm.querySelector('button[type="submit"]'), "Joining…");

  try {
    const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body,
    });
    enterRoom(code, data);
  } catch (error) {
    if (error.status === 404) {
      setFormError(joinError, "No room with that code. Check it and try again.");
    } else if (error.status === 409) {
      if (body.token) {
        removeStore(tokenKey(code));
        setFormError(joinError, "Your previous session expired and that name is taken. Pick another name.");
      } else {
        setFormError(joinError, "That name is already in this room. Pick another name.");
      }
    } else if (error.status === 401) {
      removeStore(tokenKey(code));
      setFormError(joinError, "Your session expired. Try again.");
    } else {
      setFormError(joinError, errorMessage(error, "Could not join the room."));
    }
  } finally {
    state.busyJoin = false;
    restore();
  }
}

async function handleComposerSubmit(event) {
  event.preventDefault();
  if (!state.active || state.sending) return;

  const text = messageEl.value;
  if (!text.trim()) {
    messageEl.focus();
    return;
  }

  const to = mentionSelect.value;
  state.sending = true;
  messageEl.disabled = true;
  const restore = withBusy(sendButton, "Sending…");
  try {
    const body = { text };
    if (to) body.to = to;
    await roomRequest("/messages", { method: "POST", body });
    if (!state.active) return;
    messageEl.value = "";
    autosizeMessage();
    mentionSelect.value = "";
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Message not sent. Try again."));
  } finally {
    state.sending = false;
    messageEl.disabled = false;
    restore();
    if (state.active) messageEl.focus();
  }
}

async function handleTaskSubmit(event) {
  event.preventDefault();
  if (!state.active) return;

  const title = taskTitle.value.trim();
  const description = taskDesc.value.trim();
  if (!title) {
    setFormError(taskError, "A task needs a title.");
    taskTitle.focus();
    return;
  }

  setFormError(taskError, "");
  taskTitle.disabled = true;
  taskDesc.disabled = true;
  const restore = withBusy(taskForm.querySelector('button[type="submit"]'), "Adding…");
  try {
    const body = { title };
    if (description) body.description = description;
    const data = await roomRequest("/tasks", { method: "POST", body });
    if (!state.active) return;
    if (data && data.task) state.tasks.set(data.task.id, data.task);
    taskForm.reset();
    renderTasks();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    setFormError(taskError, errorMessage(error, "Could not add the task."));
  } finally {
    taskTitle.disabled = false;
    taskDesc.disabled = false;
    restore();
    if (state.active) taskTitle.focus();
  }
}

function focusTaskAction(taskId) {
  const buttons = taskGroups.querySelectorAll("button[data-task-id]");
  for (const button of buttons) {
    if (button.dataset.taskId === String(taskId)) {
      button.focus();
      return;
    }
  }
}

async function runTaskAction(taskId, action, button) {
  if (!state.active) return;
  button.disabled = true;
  try {
    const data = await roomRequest(`/tasks/${encodeURIComponent(taskId)}`, {
      method: "POST",
      body: { action },
    });
    if (!state.active) return;
    if (data && data.task) state.tasks.set(data.task.id, data.task);
    renderTasks();
    focusTaskAction(taskId);
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    if (error.status === 409 && error.data && error.data.task) {
      state.tasks.set(error.data.task.id, error.data.task);
      renderTasks();
      focusTaskAction(taskId);
    }
    showToast(errorMessage(error, "Could not update that task."));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

function flashCopy(button) {
  if (!button.dataset.copyLabel) button.dataset.copyLabel = button.textContent;
  if (!button.dataset.copyAria && button.hasAttribute("aria-label")) {
    button.dataset.copyAria = button.getAttribute("aria-label");
  }
  clearTimeout(copyTimers.get(button));
  button.textContent = "Copied";
  if (button.dataset.copyAria) button.setAttribute("aria-label", "Copied");
  button.classList.add("is-copied");
  const timer = setTimeout(() => {
    button.textContent = button.dataset.copyLabel;
    if (button.dataset.copyAria) {
      button.setAttribute("aria-label", button.dataset.copyAria);
      delete button.dataset.copyAria;
    }
    button.classList.remove("is-copied");
    delete button.dataset.copyLabel;
    copyTimers.delete(button);
  }, 1500);
  copyTimers.set(button, timer);
}

function legacyCopy(text) {
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.top = "0";
  helper.style.opacity = "0";
  document.body.append(helper);
  let ok = false;
  try {
    helper.select();
    ok = document.execCommand("copy");
  } finally {
    helper.remove();
  }
  if (!ok) throw new Error("copy failed");
}

async function copyToClipboard(text, button) {
  if (!text) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      legacyCopy(text);
    }
    flashCopy(button);
  } catch {
    try {
      legacyCopy(text);
      flashCopy(button);
    } catch {
      showToast("Couldn't copy. Select and copy manually.");
    }
  }
}

function bindEvents() {
  createForm.addEventListener("submit", handleCreate);
  joinForm.addEventListener("submit", handleJoin);
  composer.addEventListener("submit", handleComposerSubmit);
  taskForm.addEventListener("submit", handleTaskSubmit);
  repoForm.addEventListener("submit", handleRepoSubmit);

  repoEdit.addEventListener("click", () => setRepoEditing(true));
  repoCancel.addEventListener("click", () => setRepoEditing(false));
  repoInput.addEventListener("input", () => setFormError(repoError, ""));

  joinCode.addEventListener("input", () => {
    const clean = normalizeCode(joinCode.value);
    if (joinCode.value !== clean) joinCode.value = clean;
  });

  for (const input of [createRoomName, createRepo, createName]) {
    input.addEventListener("input", () => setFormError(createError, ""));
  }
  for (const input of [joinCode, joinName]) {
    input.addEventListener("input", () => setFormError(joinError, ""));
  }

  messageEl.addEventListener("input", autosizeMessage);
  messageEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });

  taskGroups.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-task-id]");
    if (!button) return;
    void runTaskAction(button.dataset.taskId, button.dataset.action, button);
  });

  copyCodeButton.addEventListener("click", () => {
    void copyToClipboard(state.code || "", copyCodeButton);
  });
  dialogCopyCode.addEventListener("click", () => {
    void copyToClipboard(state.code || "", dialogCopyCode);
  });
  copyClaudeButton.addEventListener("click", () => {
    void copyToClipboard(snippetClaude.textContent, copyClaudeButton);
  });
  copyCodexButton.addEventListener("click", () => {
    void copyToClipboard(snippetCodex.textContent, copyCodexButton);
  });
  copyCodexTomlButton.addEventListener("click", () => {
    void copyToClipboard(snippetCodexToml.textContent, copyCodexTomlButton);
  });
  copyClaudeHooksButton.addEventListener("click", () => {
    void copyToClipboard(snippetClaudeHooks.textContent, copyClaudeHooksButton);
  });
  copyCodexHooksButton.addEventListener("click", () => {
    void copyToClipboard(snippetCodexHooks.textContent, copyCodexHooksButton);
  });
  copyTellButton.addEventListener("click", () => {
    void copyToClipboard(AGENT_INSTRUCTION, copyTellButton);
  });

  connectButton.addEventListener("click", openConnectDialog);
  connectClose.addEventListener("click", closeConnectDialog);
  connectDialog.addEventListener("click", (event) => {
    if (event.target === connectDialog) connectDialog.close();
  });
  connectDialog.addEventListener("close", () => {
    if (state.inRoom && !roomView.hidden) connectButton.focus();
  });

  window.addEventListener("popstate", () => {
    const code = codeFromPath();
    if (state.inRoom) {
      if (code && code === state.code) return;
      const previous = state.code;
      leaveRoom();
      showLanding({ prefillCode: code || previous || "" });
    } else {
      showLanding({ prefillCode: code || "" });
    }
  });
}

function init() {
  bindEvents();

  const code = codeFromPath();
  const lastName = readStore("parley.name");
  createName.value = lastName;
  joinName.value = lastName;

  if (code) {
    joinCode.value = code;
    const name = readStore(nameKey(code)) || lastName;
    if (name) joinName.value = name;
    const token = readStore(tokenKey(code));
    showLanding({ prefillCode: code });
    if (token && name) {
      void restoreSession(code, token, name);
    }
  } else {
    showLanding();
  }
}

init();
