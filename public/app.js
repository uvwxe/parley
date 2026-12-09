const MAX_FEED_ITEMS = 300;
const RECONNECT_DELAY_MS = 2000;
const SNAPSHOT_INTERVAL_MS = 30000;

const landingView = document.getElementById("landing");
const pendingView = document.getElementById("pending");
const pendingNameEl = document.getElementById("pending-name");
const pendingStatusEl = document.getElementById("pending-status");
const roomView = document.getElementById("room");
const insecureBanner = document.getElementById("insecure-banner");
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
const roomHome = document.getElementById("room-home");
const repoLink = document.getElementById("repo-link");
const repoText = document.getElementById("repo-text");
const repoEdit = document.getElementById("repo-edit");
const repoForm = document.getElementById("repo-form");
const repoInput = document.getElementById("repo-input");
const repoClear = document.getElementById("repo-clear");
const repoCancel = document.getElementById("repo-cancel");
const repoError = document.getElementById("repo-error");
const copyCodeButton = document.getElementById("copy-code");
const copyLinkButton = document.getElementById("copy-link");
const connectionEl = document.getElementById("connection");
const connectionText = document.getElementById("connection-text");
const connectButton = document.getElementById("connect-open");
const lockToggle = document.getElementById("lock-toggle");
const knocksPanel = document.getElementById("knocks-panel");
const knocksList = document.getElementById("knocks-list");
const knocksCount = document.getElementById("knocks-count");
const membersList = document.getElementById("members-list");
const membersCount = document.getElementById("members-count");
const statusForm = document.getElementById("status-form");
const statusInput = document.getElementById("status-input");
const statusClear = document.getElementById("status-clear");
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
const connectError = document.getElementById("connect-error");
const dialogCode = document.getElementById("dialog-code");
const dialogCopyCode = document.getElementById("dialog-copy-code");
const dialogCopyLink = document.getElementById("dialog-copy-link");
const connectAdminSection = document.getElementById("connect-admin-section");
const connectNonadminNote = document.getElementById("connect-nonadmin-note");
const seatForm = document.getElementById("seat-form");
const seatName = document.getElementById("seat-name");
const seatSubmit = document.getElementById("seat-submit");
const seatHint = document.getElementById("seat-hint");
const seatError = document.getElementById("seat-error");
const seatClientButtons = [...document.querySelectorAll(".seat-client")];
const snippetClaudeSection = document.getElementById("snippet-claude-section");
const snippetCodexSection = document.getElementById("snippet-codex-section");
const snippetAgentSection = document.getElementById("snippet-agent-section");
const snippetClaude = document.getElementById("snippet-claude");
const snippetCodexToml = document.getElementById("snippet-codex-toml");
const snippetClaudeHooks = document.getElementById("snippet-claude-hooks");
const snippetCodexHooks = document.getElementById("snippet-codex-hooks");
const snippetAgentUrl = document.getElementById("snippet-agent-url");
const snippetAgentHeader = document.getElementById("snippet-agent-header");
const snippetAgentHook = document.getElementById("snippet-agent-hook");
const copyClaudeButton = document.getElementById("copy-claude");
const copyCodexTomlButton = document.getElementById("copy-codex-toml");
const copyClaudeHooksButton = document.getElementById("copy-claude-hooks");
const copyCodexHooksButton = document.getElementById("copy-codex-hooks");
const copyAgentUrlButton = document.getElementById("copy-agent-url");
const copyAgentHeaderButton = document.getElementById("copy-agent-header");
const copyAgentHookButton = document.getElementById("copy-agent-hook");
const dialogTell = document.getElementById("dialog-tell");
const dialogTellText = document.getElementById("dialog-tell-text");
const copyTellButton = document.getElementById("copy-tell");
const toastEl = document.getElementById("toast");

const AGENT_INSTRUCTION = "Join the parley room and coordinate with my partner.";
const SEAT_CLIENTS = {
  "claude-code": { suffix: "claude", label: "Claude Code" },
  codex: { suffix: "codex", label: "Codex" },
  agent: { suffix: "agent", label: "Other MCP" },
};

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
  seatNames: new Set(),
  people: new Map(),
  knocks: new Map(),
  tasks: new Map(),
  log: [],
  lastSeq: 0,
  unread: 0,
  controller: null,
  snapshotTimer: null,
  snapshotBusy: false,
  pending: null,
  expandedTasks: new Set(),
  notingTaskId: null,
  noteDrafts: new Map(),
};

const copyTimers = new WeakMap();
let toastTimer = null;
let connectSeat = null;
let seatClient = "claude-code";
let seatNameTouched = false;
let seatGenerating = false;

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
    .slice(0, 8);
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

function claimKey(code) {
  return `parley.claim.${code}`;
}

function clearClaim(code) {
  if (code) removeStore(claimKey(code));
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
    room_locked: "This room is locked.",
    pending_approval: "Waiting for the host to let you in.",
    too_many_pending: "Too many people are waiting to join. Try again in a bit.",
    not_admin: "Only the host or an admin can do that.",
    cannot_promote: "Only admitted humans can be made admin.",
    owner_protected: "The host cannot be demoted.",
    task_not_found: "That task no longer exists.",
    task_not_done: "Only a completed task can be reopened.",
    not_owner: "Only the task owner can do that.",
    invalid_action: "That task action is not supported.",
    invalid_status: "That status is not valid.",
    status_too_long: "That status is too long.",
    invalid_repo: "Repo must start with https:// or git@.",
    repo_has_credentials: "That repo URL contains credentials. Remove the token from the URL.",
    board_too_large: "The task board is full. Finish or clear some tasks first.",
    too_many_tasks: "The task board is full. Finish or clear some tasks first.",
    too_many_invites: "Too many unused agent seats. Use one, or wait for one to expire.",
    name_reserved: "That name is reserved. Pick another name.",
    invite_name_mismatch: "That invite key belongs to a different seat name.",
    bad_token: "That key is invalid or has expired. Join again.",
    unknown_member: "That member is no longer in the room.",
    member_not_found: "That member is no longer in the room.",
    forbidden: "Only the host can do that.",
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

function isAdmin() {
  const me = state.me;
  if (!me) return false;
  return me.state === "admitted" && (me.role === "owner" || me.role === "admin");
}

function isOwner() {
  const me = state.me;
  return Boolean(me && me.state === "admitted" && me.role === "owner");
}

function baseTitle() {
  if (state.room && state.room.name) return `${state.room.name} — Parley`;
  if (state.code) return `${state.code} — Parley`;
  return "Parley";
}

function renderTitle() {
  const base = baseTitle();
  document.title = state.unread > 0 ? `(${state.unread}) ${base}` : base;
}

function isPendingMember(member) {
  return Boolean(member && member.state === "pending");
}

function stopPending() {
  const pending = state.pending;
  state.pending = null;
  if (!pending) return;
  pending.active = false;
  if (pending.controller) pending.controller.abort();
}

function showPending(code, data) {
  const token = data && data.token;
  if (typeof token !== "string" || !token) {
    throw new Error("The relay returned an invalid join response.");
  }
  leaveRoom();
  const roomCode = normalizeCode((data.room && data.room.code) || code);
  const member = data.member || {};
  const name = member.name || "guest";
  const pending = {
    code: roomCode,
    token,
    name,
    room: {
      code: roomCode,
      name: (data.room && data.room.name) || "",
      locked: Boolean(data.room && data.room.locked),
    },
    active: true,
    controller: new AbortController(),
  };
  state.session += 1;
  state.pending = pending;
  writeStore(tokenKey(roomCode), token);
  writeStore(nameKey(roomCode), name);
  writeStore("parley.name", name);

  landingView.hidden = true;
  roomView.hidden = true;
  pendingView.hidden = false;
  pendingNameEl.textContent = name;
  pendingStatusEl.textContent = "Still waiting…";
  document.title = "Waiting — Parley";
  setRoomUrl(roomCode);
  void pendingLoop(pending);
}

async function pendingLoop(pending) {
  while (pending.active && state.pending === pending) {
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(pending.code)}/me?wait=25`, {
        token: pending.token,
        signal: pending.controller.signal,
      });
      if (!pending.active || state.pending !== pending) return;
      const member = data && data.member;
      if (!member) continue;
      if (isPendingMember(member)) continue;

      state.pending = null;
      pending.active = false;
      enterRoom(pending.code, { member, token: pending.token, room: pending.room });
      return;
    } catch (error) {
      if (!pending.active || state.pending !== pending || error.name === "AbortError") return;
      if (error.status === 401 || error.status === 404) {
        stopPending();
        removeStore(tokenKey(pending.code));
        if (location.pathname.startsWith("/r/")) history.replaceState({}, "", "/");
        showLanding({
          prefillCode: pending.code,
          notice: error.status === 404
            ? "That room could not be found."
            : "The host declined your request to join this room.",
        });
        return;
      }
      pendingStatusEl.textContent = "Connection lost — retrying…";
      await sleep(RECONNECT_DELAY_MS);
      if (pending.active && state.pending === pending) {
        pendingStatusEl.textContent = "Still waiting…";
      }
    }
  }
}

function showLanding({ prefillCode, notice } = {}) {
  stopPending();
  roomView.hidden = true;
  pendingView.hidden = true;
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

const SEAT_NAME_MAX = 40; // Matches src/store.js LIMITS.name: UTF-16 code units.

function seatSlug() {
  return String((state.me && state.me.name) || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function truncateCodePoints(value, max) {
  let out = "";
  for (const char of Array.from(value)) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

// The client suffix and index stay intact; only the slug gives way to the limit.
function seatNameFor(suffix, index = 1) {
  const tail = `-${suffix}${index > 1 ? `-${index}` : ""}`;
  const slug = truncateCodePoints(seatSlug(), SEAT_NAME_MAX - tail.length).replace(/-+$/, "");
  return `${slug || "agent"}${tail}`;
}

function seatNameTaken(name) {
  const lower = String(name || "").trim().toLowerCase();
  if (!lower) return true;
  if (state.seatNames.has(lower)) return true;
  for (const member of state.members.values()) {
    if (String(member.name || "").trim().toLowerCase() === lower) return true;
  }
  for (const member of state.knocks.values()) {
    if (String(member.name || "").trim().toLowerCase() === lower) return true;
  }
  return false;
}

function nextSeatName(client) {
  const suffix = (SEAT_CLIENTS[client] || SEAT_CLIENTS["claude-code"]).suffix;
  const base = seatNameFor(suffix);
  if (!seatNameTaken(base)) return base;
  let index = 2;
  for (;;) {
    const candidate = seatNameFor(suffix, index);
    if (!seatNameTaken(candidate)) return candidate;
    index += 1;
  }
}

function roomLink() {
  return `${location.origin}/r/${state.code || ""}`;
}

function connectUrl(name, client) {
  const query = new URLSearchParams({
    room: state.code || "",
    name,
    client,
  });
  return `${location.origin}/mcp?${query.toString()}`;
}

// Hooks inject partner messages into the agent's context. The key travels in the Authorization header, never the URL.
// -m 5 keeps a hook from hanging when the relay is unreachable.
function hookCommand(key, event, curl = "curl") {
  const query = new URLSearchParams({ room: state.code || "", event });
  return `${curl} -s -m 5 -H "Authorization: Bearer ${key}" "${location.origin}/api/hook?${query.toString()}"`;
}

function claudeHooksConfig(key) {
  const hook = (event) => [{ hooks: [{ type: "command", command: hookCommand(key, event) }] }];
  return JSON.stringify({ hooks: { UserPromptSubmit: hook("UserPromptSubmit"), PostToolUse: hook("PostToolUse") } }, null, 2);
}

function codexHooksConfig(key) {
  return ["UserPromptSubmit", "PostToolUse"]
    .map((event) => [
      `[[hooks.${event}]]`,
      `[[hooks.${event}.hooks]]`,
      `type = "command"`,
      `command = '${hookCommand(key, event)}'`,
      `commandWindows = '${hookCommand(key, event, "curl.exe")}'`,
    ].join("\n"))
    .join("\n\n");
}

function clearSetupSnippets() {
  snippetClaude.textContent = "";
  snippetCodexToml.textContent = "";
  snippetClaudeHooks.textContent = "";
  snippetCodexHooks.textContent = "";
  snippetAgentUrl.textContent = "";
  snippetAgentHeader.textContent = "";
  snippetAgentHook.textContent = "";
}

function renderConnectCode() {
  const code = state.code || "";
  roomCodeEl.textContent = code;
  dialogCode.textContent = code;
}

function renderSeatClients() {
  for (const button of seatClientButtons) {
    const active = button.dataset.client === seatClient;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function renderSeatAccess() {
  const admin = isAdmin();
  connectAdminSection.hidden = !admin;
  connectNonadminNote.hidden = admin;
}

function updateSetup() {
  renderConnectCode();
  const seat = connectSeat;
  const client = seat ? seat.client : null;
  snippetClaudeSection.hidden = !seat || client !== "claude-code";
  snippetCodexSection.hidden = !seat || client !== "codex";
  snippetAgentSection.hidden = !seat || client !== "agent";
  dialogTell.hidden = !seat;
  dialogTellText.textContent = seat ? `Then tell your agent: "${AGENT_INSTRUCTION}"` : "";
  if (!seat) {
    clearSetupSnippets();
    return;
  }

  const url = connectUrl(seat.name, client);
  if (client === "claude-code") {
    snippetClaude.textContent =
      `claude mcp add --transport http parley "${url}" --header "Authorization: Bearer ${seat.key}"`;
    snippetClaudeHooks.textContent = claudeHooksConfig(seat.key);
  } else if (client === "codex") {
    snippetCodexToml.textContent =
      `[mcp_servers.parley]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${seat.key}" }`;
    snippetCodexHooks.textContent = codexHooksConfig(seat.key);
  } else {
    snippetAgentUrl.textContent = url;
    snippetAgentHeader.textContent = `Authorization: Bearer ${seat.key}`;
    snippetAgentHook.textContent = hookCommand(seat.key, "UserPromptSubmit");
  }
}

function seatReadyHint() {
  return connectSeat ? `Seat key ready for ${connectSeat.name}. It is shown once — copy the snippet now.` : "";
}

async function generateSeatKey() {
  if (!state.active || !isAdmin() || seatGenerating) return;
  let name = seatName.value.trim();
  if (!name) {
    setFormError(seatError, "Add a name for the agent seat.");
    seatName.focus();
    return;
  }

  setFormError(seatError, "");
  const code = state.code;
  const session = state.session;
  const client = seatClient;
  const auto = !seatNameTouched;
  seatGenerating = true;
  for (const button of seatClientButtons) button.disabled = true;
  const restore = withBusy(seatSubmit, "Generating…");
  try {
    let invite = null;
    let lastError = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        invite = await roomRequest("/invites", {
          method: "POST",
          body: { name, client },
        });
        break;
      } catch (error) {
        const reserved =
          error.status === 409 &&
          error.data &&
          (error.data.error === "name_reserved" || error.data.error === "name_taken");
        if (!reserved || !auto) throw error;
        state.seatNames.add(name.toLowerCase());
        name = nextSeatName(client);
        lastError = error;
      }
    }
    if (!invite) throw lastError || new Error("Could not find a free seat name.");
    if (!state.active || state.session !== session || state.code !== code || !connectDialog.open) return;
    if (seatClient !== client) {
      seatHint.textContent = "";
      return;
    }
    if (typeof invite.key !== "string" || !invite.key) {
      throw new Error("The relay returned an invalid invite key.");
    }
    const seat = {
      key: invite.key,
      name: invite.name || name,
      client: invite.client || client,
    };
    state.seatNames.add(seat.name.trim().toLowerCase());
    connectSeat = seat;
    if (auto) {
      seatName.value = nextSeatName(client);
      seatNameTouched = false;
    }
    updateSetup();
    seatHint.textContent = seatReadyHint();
  } catch (error) {
    if (!state.active || state.session !== session || error.name === "AbortError" || !connectDialog.open) return;
    // A failed extra seat leaves the earlier seat's snippet on screen: keep naming it.
    seatHint.textContent = seatReadyHint();
    updateSetup();
    setFormError(
      seatError,
      error.status === 403
        ? "Only the host or an admin can create agent seats."
        : errorMessage(error, "Could not create the seat key. Try again."),
    );
  } finally {
    seatGenerating = false;
    for (const button of seatClientButtons) button.disabled = false;
    restore();
  }
}

function openConnectDialog() {
  setFormError(connectError, "");
  setFormError(seatError, "");
  if (connectSeat) {
    seatClient = connectSeat.client;
  } else if (!seatGenerating) {
    seatClient = "claude-code";
    seatNameTouched = false;
  }
  renderConnectCode();
  renderSeatClients();
  renderSeatAccess();
  updateSetup();
  if (!connectDialog.open) connectDialog.showModal();

  if (connectSeat) {
    seatHint.textContent = seatReadyHint();
    return;
  }

  seatHint.textContent = "";
  if (!isAdmin()) return;
  seatName.value = nextSeatName(seatClient);
  seatHint.textContent = "Generating a seat key…";
  void generateSeatKey();
}

function repoLabel(value) {
  return String(value || "")
    .trim()
    .replace(/^https:\/\//i, "")
    .replace(/^git@/i, "")
    .replace(/\/+$/, "");
}

function setRepoEditing(editing) {
  if (!isOwner()) return;
  repoForm.hidden = !editing;
  repoEdit.hidden = editing;
  setFormError(repoError, "");
  if (!editing) return;
  const repo = state.room && typeof state.room.repo === "string" ? state.room.repo : "";
  repoInput.value = repo;
  repoClear.hidden = !repo;
  repoInput.focus();
  repoInput.select();
}

function renderRoomRepo() {
  const repo = state.room && typeof state.room.repo === "string" ? state.room.repo.trim() : "";
  const editable = isOwner();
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
  repoEdit.hidden = !editable || !repoForm.hidden;
  repoClear.hidden = !editable || !repo;
  if (!editable) {
    repoForm.hidden = true;
    setFormError(repoError, "");
  }
  repoEdit.textContent = repo ? "Edit" : "Set repo";
}

function renderRoomHeader() {
  const roomLabel = state.room && state.room.name ? state.room.name : "Room";
  const locked = Boolean(state.room && state.room.locked);
  roomNameEl.textContent = roomLabel;
  roomCodeEl.textContent = state.code || "";
  lockToggle.hidden = !isAdmin();
  lockToggle.textContent = locked ? "Unlock room" : "Lock room";
  lockToggle.setAttribute("aria-pressed", locked ? "true" : "false");
  lockToggle.classList.toggle("is-locked", locked);
  lockToggle.title = locked
    ? "New joins are blocked. Unlock to let people knock again."
    : "Block new joins until you unlock the room.";
  renderRoomRepo();
  renderTitle();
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
    handleAuthLoss("Room not found or access revoked");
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

function syncStatusForm() {
  const status = state.me && typeof state.me.status === "string" ? state.me.status : "";
  if (document.activeElement !== statusInput && statusInput.value !== status) {
    statusInput.value = status;
  }
  statusClear.hidden = !status;
  statusForm.hidden = !state.me;
}

function renderMembers() {
  const members = getSortedMembers().filter((member) => !isPendingMember(member));
  membersCount.textContent = String(members.length);
  membersList.replaceChildren();
  syncStatusForm();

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
    if (member.role === "owner") top.append(el("span", "badge badge-role", "host"));
    else if (member.role === "admin") top.append(el("span", "badge badge-role", "admin"));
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

    const canRemove = state.me
      && member.id !== state.me.id
      && member.role !== "owner"
      && (isOwner() || (isAdmin() && member.role !== "admin"));
    const canToggleRole = isOwner()
      && member.kind === "human"
      && (member.role === "member" || member.role === "admin");
    if (canRemove || canToggleRole) {
      const actions = el("div", "member-actions");
      if (canRemove) {
        const remove = el("button", "btn btn-secondary btn-small member-remove", "Remove");
        remove.type = "button";
        remove.dataset.memberId = String(member.id);
        remove.dataset.memberAction = "remove";
        remove.setAttribute("aria-label", `Remove ${member.name || "member"} from the room`);
        actions.append(remove);
      }
      if (canToggleRole) {
        const isRoleAdmin = member.role === "admin";
        const roleButton = el(
          "button",
          "btn btn-secondary btn-small member-role",
          isRoleAdmin ? "Remove admin" : "Make admin",
        );
        roleButton.type = "button";
        roleButton.dataset.memberId = String(member.id);
        roleButton.dataset.memberAction = isRoleAdmin ? "demote" : "promote";
        roleButton.setAttribute(
          "aria-label",
          `${isRoleAdmin ? "Remove admin" : "Make admin"} for ${member.name || "member"}`,
        );
        actions.append(roleButton);
      }
      item.append(actions);
    }

    fragment.append(item);
  }
  membersList.append(fragment);
}

function renderKnocks() {
  const knocks = [...state.knocks.values()].sort((a, b) => {
    const aJoined = Date.parse(a.joinedAt) || 0;
    const bJoined = Date.parse(b.joinedAt) || 0;
    if (aJoined !== bJoined) return aJoined - bJoined;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
  if (!isAdmin() || !knocks.length) {
    knocksPanel.hidden = true;
    knocksList.replaceChildren();
    knocksCount.textContent = "0";
    return;
  }

  knocksPanel.hidden = false;
  knocksCount.textContent = String(knocks.length);
  const fragment = document.createDocumentFragment();
  for (const member of knocks) {
    const item = el("li", "knock");
    const top = el("div", "knock-top");
    top.append(el("span", "knock-name", member.name || "Unnamed"));
    const kind = member.kind === "agent" ? "agent" : "human";
    top.append(el("span", `badge badge-${kind}`, kind));
    item.append(top);
    if (member.client) item.append(el("span", "knock-client", member.client));
    if (member.verified === false) {
      item.append(
        el("span", "knock-unverified", "Unverified — not from an invite link"),
      );
    }

    const actions = el("div", "knock-actions");
    const admit = el("button", "btn btn-primary btn-small", "Admit");
    admit.type = "button";
    admit.dataset.memberId = String(member.id);
    admit.dataset.memberAction = "admit";
    admit.setAttribute("aria-label", `Admit ${member.name || "member"} to the room`);
    const deny = el("button", "btn btn-secondary btn-small", "Deny");
    deny.type = "button";
    deny.dataset.memberId = String(member.id);
    deny.dataset.memberAction = "deny";
    deny.setAttribute("aria-label", `Deny ${member.name || "member"}`);
    actions.append(admit, deny);
    item.append(actions);
    fragment.append(item);
  }
  knocksList.replaceChildren(fragment);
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

function buildTaskNote(entry) {
  const by = entry.by !== null && entry.by !== undefined
    ? state.people.get(entry.by)
    : null;
  const note = el("p", "task-note");
  note.append(
    el("span", "task-note-by", `${by ? by.name || "member" : "member"} · ${formatTime(entry.at)}`),
  );
  note.append(document.createTextNode(entry.text));
  return note;
}

function buildTaskCard(task) {
  const key = String(task.id);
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

  const notes = (Array.isArray(task.notes) ? task.notes : [])
    .filter((entry) => entry && typeof entry.text === "string");
  const expanded = notes.length > 1 && state.expandedTasks.has(key);
  if (notes.length) {
    const list = el("div", `task-notes${expanded ? " is-expanded" : ""}`);
    for (const entry of expanded ? notes : notes.slice(-1)) list.append(buildTaskNote(entry));
    card.append(list);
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
      actions.append(taskButton(task, "block", "Block"));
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

  if (notes.length > 1) {
    const toggle = el(
      "button",
      "btn btn-quiet btn-small task-notes-toggle",
      expanded ? "Hide older notes" : `All ${notes.length} notes`,
    );
    toggle.type = "button";
    toggle.dataset.notesToggle = key;
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    actions.append(toggle);
  }

  const noteToggle = el(
    "button",
    "btn btn-quiet btn-small task-note-toggle",
    state.notingTaskId === key ? "Cancel note" : "Note",
  );
  noteToggle.type = "button";
  noteToggle.dataset.noteToggle = key;
  noteToggle.setAttribute("aria-expanded", state.notingTaskId === key ? "true" : "false");
  actions.append(noteToggle);
  card.append(actions);

  if (state.notingTaskId === key) {
    const form = el("form", "task-note-form");
    form.dataset.taskId = key;
    const input = el("input", "task-note-input");
    input.type = "text";
    input.maxLength = 4000;
    input.placeholder = "Add a note…";
    input.value = state.noteDrafts.get(key) || "";
    input.dataset.noteInput = key;
    input.setAttribute("aria-label", `Add a note to task #${task.id}`);
    const save = el("button", "btn btn-primary btn-small", "Save note");
    save.type = "submit";
    const cancel = el("button", "btn btn-quiet btn-small", "Cancel");
    cancel.type = "button";
    cancel.dataset.noteCancel = key;
    form.append(input, save, cancel);
    card.append(form);
  }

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

function findNoteInput(taskId) {
  for (const input of taskGroups.querySelectorAll("input[data-note-input]")) {
    if (input.dataset.noteInput === String(taskId)) return input;
  }
  return null;
}

function renderTasks() {
  const active = document.activeElement;
  let focusNoteId = null;
  let focusCaret = null;
  if (active && active.dataset && active.dataset.noteInput !== undefined) {
    focusNoteId = active.dataset.noteInput;
    try {
      focusCaret = active.selectionStart;
    } catch {
      focusCaret = null;
    }
  }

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

  if (focusNoteId !== null) {
    const input = findNoteInput(focusNoteId);
    if (input) {
      input.focus();
      if (focusCaret !== null) {
        try {
          input.setSelectionRange(focusCaret, focusCaret);
        } catch {
          // Inputs without selection support keep their text.
        }
      }
    }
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
    const chip = el("span", "mention-chip", `@${(target && target.name) || "member"}`);
    chip.title = "Mention — visible to everyone";
    head.append(chip);
  }
  head.append(el("time", "msg-time", formatTime(event.ts)));
  card.append(head);
  card.append(el("div", "msg-text", typeof event.text === "string" ? event.text : ""));
  return card;
}

function buildSystemItem(event) {
  const type = event.type === "join" || event.type === "status" || event.type === "settings" || event.type === "leave" || event.type === "role"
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
    if (typeof event.locked === "boolean") {
      text.append(document.createTextNode(event.locked ? " locked the room" : " unlocked the room"));
    } else if (typeof event.repo === "string" && event.repo.trim()) {
      text.append(document.createTextNode(" set the shared repo to "));
      text.append(el("span", "event-status", repoLabel(event.repo)));
    } else {
      text.append(document.createTextNode(" cleared the shared repo"));
    }
  } else if (event.type === "leave") {
    const leaving = event.member || member;
    text.append(el("strong", null, (leaving && leaving.name) || name));
    if (event.by !== null && event.by !== undefined) {
      const by = state.people.get(event.by);
      text.append(document.createTextNode(" was removed by "));
      text.append(el("strong", null, (by && by.name) || "a host"));
    } else {
      text.append(document.createTextNode(" left the room"));
    }
  } else if (event.type === "role") {
    const target = event.member || member;
    const by = state.people.get(event.by);
    const promoted = Boolean(target && target.role === "admin");
    text.append(el("strong", null, (by && by.name) || "The host"));
    text.append(document.createTextNode(promoted ? " made " : " removed "));
    text.append(el("strong", null, (target && target.name) || name));
    text.append(document.createTextNode(promoted ? " an admin" : " as admin"));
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
    reopened: "reopened",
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

  if (event.type === "knock") {
    if (event.member && event.member.id) {
      if (isAdmin()) state.knocks.set(event.member.id, { ...event.member });
      if (render) renderKnocks();
    }
    return;
  }

  if (event.type === "join" && event.member && event.member.id) {
    const member = { ...event.member };
    state.people.set(member.id, member);
    state.members.set(member.id, member);
    state.knocks.delete(member.id);
  } else if (event.type === "leave" && event.member && event.member.id) {
    state.members.delete(event.member.id);
    state.knocks.delete(event.member.id);
  } else if (event.type === "status" && event.from !== null && event.from !== undefined) {
    const status = typeof event.status === "string" ? event.status : "";
    const existing = state.people.get(event.from);
    if (existing) {
      const updated = { ...existing, status };
      state.people.set(event.from, updated);
      if (state.members.has(event.from)) state.members.set(event.from, updated);
    }
    if (state.me && event.from === state.me.id) state.me = { ...state.me, status };
  } else if (event.type === "task" && event.task && event.task.id !== undefined) {
    const incoming = event.task;
    const existing = state.tasks.get(incoming.id);
    let task = incoming;
    // Live task events carry only the latest note. Keep the history already loaded,
    // and append a genuinely new note instead of dropping older ones.
    if (
      existing
      && Array.isArray(existing.notes)
      && existing.notes.length
      && Array.isArray(incoming.notes)
      && incoming.notes.length === 1
    ) {
      const latest = incoming.notes[0];
      const last = existing.notes[existing.notes.length - 1];
      const duplicate = Boolean(
        last && latest && last.at === latest.at && last.by === latest.by && last.text === latest.text,
      );
      if (duplicate) task = { ...incoming, notes: existing.notes };
      else task = { ...incoming, notes: [...existing.notes, latest] };
    }
    state.tasks.set(task.id, task);
  } else if (event.type === "role" && event.member && event.member.id) {
    const member = { ...event.member };
    state.people.set(member.id, member);
    state.members.set(member.id, member);
    if (state.me && member.id === state.me.id) state.me = { ...state.me, ...member };
  } else if (event.type === "settings") {
    const patch = {};
    if ("repo" in event) patch.repo = typeof event.repo === "string" ? event.repo : "";
    if (typeof event.locked === "boolean") patch.locked = event.locked;
    state.room = {
      ...(state.room || {}),
      ...patch,
    };
  }

  if (
    render
    && document.hidden
    && state.inRoom
    && state.me
    && (event.type === "message" || event.type === "task")
    && event.from !== state.me.id
  ) {
    state.unread += 1;
    renderTitle();
  }

  rememberEvent(event);
  if (!render) return;

  if (event.type === "join") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
  } else if (event.type === "leave") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
  } else if (event.type === "status") {
    renderMembers();
  } else if (event.type === "role") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
    if (state.me && event.member && event.member.id === state.me.id) {
      renderRoomHeader();
      closeConnectDialog();
      if (isAdmin()) void refreshSnapshot(state.session);
    }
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
  const pendingMembers = [];
  for (const member of Array.isArray(snapshot.members) ? snapshot.members : []) {
    if (!member || !member.id) continue;
    if (isPendingMember(member)) {
      pendingMembers.push(member);
      continue;
    }
    members.set(member.id, member);
    state.people.set(member.id, member);
    if (state.me && member.id === state.me.id) {
      state.me = { ...state.me, ...member };
    }
  }
  for (const member of Array.isArray(snapshot.pending) ? snapshot.pending : []) {
    if (member && member.id) pendingMembers.push(member);
  }
  state.members = members;
  state.knocks = isAdmin() ? new Map(pendingMembers.map((member) => [member.id, member])) : new Map();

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
    renderKnocks();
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
  renderKnocks();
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
  stopPending();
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
  pendingView.hidden = true;
  state.inRoom = false;
  closeConnectDialog();
  connectSeat = null;
  clearSetupSnippets();
  setFormError(connectError, "");
  setFormError(seatError, "");
  repoForm.hidden = true;
  repoEdit.hidden = false;
  repoClear.hidden = true;
  setFormError(repoError, "");
  document.body.classList.remove("in-room");
  state.snapshotBusy = false;
  state.sending = false;
  state.unread = 0;
  document.title = baseTitle();
  state.code = null;
  state.token = null;
  state.me = null;
  state.room = null;
  state.members = new Map();
  state.seatNames = new Set();
  state.people = new Map();
  state.knocks = new Map();
  state.tasks = new Map();
  state.log = [];
  state.lastSeq = 0;
  state.expandedTasks = new Set();
  state.notingTaskId = null;
  state.noteDrafts = new Map();
  statusInput.value = "";
  statusClear.hidden = true;
  knocksPanel.hidden = true;
  knocksList.replaceChildren();
  knocksCount.textContent = "0";
  feedEl.replaceChildren();
  membersList.replaceChildren();
  taskGroups.replaceChildren();
}

function enterRoom(code, data, { created = false, repo = "" } = {}) {
  if (!data || !data.member || typeof data.token !== "string" || !data.token) {
    throw new Error("The relay returned an invalid join response.");
  }

  const roomCode = normalizeCode((data.room && data.room.code) || code);
  clearClaim(roomCode);
  leaveRoom();
  state.session += 1;
  const session = state.session;

  const member = { ...data.member, online: data.member.online !== false };
  state.inRoom = true;
  state.active = true;
  state.code = roomCode;
  state.token = data.token;
  state.me = member;
  state.room = {
    code: roomCode,
    name: (data.room && data.room.name) || "",
    repo: data.room && typeof data.room.repo === "string" ? data.room.repo : repo,
    locked: Boolean(data.room && data.room.locked),
  };
  state.controller = new AbortController();
  state.members = new Map([[member.id, member]]);
  state.people = new Map([[member.id, member]]);
  state.knocks = new Map();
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
  connectSeat = null;
  updateSetup();
  renderMembers();
  renderKnocks();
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
    if (data && (data.pending === true || (data.member && data.member.state === "pending"))) {
      showPending(code, data);
    } else {
      enterRoom(code, data);
    }
  } catch (error) {
    const fatal = error.status === 401 || error.status === 404 || error.status === 409;
    if (fatal) removeStore(tokenKey(code));
    if (codeFromPath() === code) {
      let notice = "Could not reach the relay. Join again when you are back online.";
      if (error.status === 404) notice = "That room could not be found.";
      else if (error.status === 401) notice = "Room not found or access revoked";
      else if (error.status === 409) {
        notice = "Your previous session could not be restored. Join with your name.";
      }
      showLanding({ prefillCode: code, notice });
    }
  } finally {
    state.restoring = false;
    restore();
  }
}

async function restoreClaim(code, claim, name) {
  state.restoring = true;
  const restore = withBusy(joinForm.querySelector('button[type="submit"]'), "Claiming…");
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: { name, kind: "human", client: "web", token: claim },
    });
    if (codeFromPath() !== code) return;
    clearClaim(code);
    if (data && (data.pending === true || (data.member && data.member.state === "pending"))) {
      showPending(code, data);
    } else {
      enterRoom(code, data);
    }
  } catch (error) {
    const reason = error.data && error.data.error;
    if (error.status === 401 || (error.status === 400 && reason === "bad_token")) {
      clearClaim(code);
    }
    if (codeFromPath() === code) {
      let notice;
      if (reason === "invalid_name" || reason === "name_too_long") {
        notice = "That name isn't allowed. Fix it, then join again to claim the room.";
      } else if (error.status === 404) {
        notice = "That room could not be found.";
      } else {
        notice = "Could not claim this room. Create it again and keep this tab open.";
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
    if (!room || typeof room.code !== "string" || typeof room.ownerKey !== "string" || !room.ownerKey) {
      throw new Error("The relay returned no room code.");
    }
    createdCode = room.code;
    writeStore(claimKey(room.code), room.ownerKey);
    writeStore(nameKey(room.code), name);
    writeStore("parley.name", name);
    const data = await api(`/api/rooms/${encodeURIComponent(room.code)}/join`, {
      method: "POST",
      body: { name, kind: "human", client: "web", token: room.ownerKey },
    });
    clearClaim(room.code);
    if (data && (data.pending === true || (data.member && data.member.state === "pending"))) {
      showPending(room.code, data);
    } else {
      enterRoom(room.code, data, {
        created: true,
        repo: typeof room.repo === "string" ? room.repo : "",
      });
    }
  } catch (error) {
    if (createdCode) {
      if (error.status === 401 || (error.status === 400 && error.data && error.data.error === "bad_token")) {
        clearClaim(createdCode);
      }
      joinCode.value = normalizeCode(createdCode);
      joinName.value = name;
    }
    setFormError(createError, errorMessage(error, "Could not create the room."));
  } finally {
    state.busyCreate = false;
    restore();
  }
}

async function saveRepo(repo, button) {
  setFormError(repoError, "");
  const save = withBusy(button, "Saving…");
  try {
    const data = await roomRequest("/settings", { method: "POST", body: { repo } });
    if (!state.active) return false;
    const room = data && data.room ? data.room : {};
    const saved = typeof room.repo === "string" ? room.repo : "";
    state.room = {
      ...(state.room || {}),
      ...room,
      code: state.code,
      repo: saved,
    };
    renderRoomHeader();
    setRepoEditing(false);
    return true;
  } catch (error) {
    if (!state.active || error.name === "AbortError") return false;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return false;
    }
    setFormError(repoError, errorMessage(error, "Could not save the repo."));
    return false;
  } finally {
    save();
  }
}

async function handleRepoSubmit(event) {
  event.preventDefault();
  if (!state.active || !isOwner()) return;

  const repo = repoInput.value.trim();
  if (!repo) {
    const current = state.room && typeof state.room.repo === "string" ? state.room.repo : "";
    if (!current) {
      setFormError(repoError, "Add a repo URL.");
      repoInput.focus();
      return;
    }
    await saveRepo("", repoForm.querySelector('button[type="submit"]'));
    return;
  }

  await saveRepo(repo, repoForm.querySelector('button[type="submit"]'));
}

async function handleRepoClear() {
  if (!state.active || !isOwner()) return;
  const current = state.room && typeof state.room.repo === "string" ? state.room.repo : "";
  if (!current) {
    setRepoEditing(false);
    return;
  }
  await saveRepo("", repoClear);
}

async function handleJoin(event) {
  event.preventDefault();
  if (state.busyJoin || state.busyCreate || state.restoring) return;

  const code = normalizeCode(joinCode.value);
  const name = joinName.value.trim();
  if (code.length !== 6 && code.length !== 8) {
    setFormError(joinError, "Party codes are 8 characters (older rooms have 6). Check the code and try again.");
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
  const claim = readStore(claimKey(code));
  const usingClaim = Boolean(claim && !savedToken);
  if (usingClaim) {
    body.token = claim;
  } else if (savedToken && (!savedName || savedName === name)) {
    body.token = savedToken;
  }

  state.busyJoin = true;
  setLandingNotice("");
  setFormError(joinError, "");
  const restore = withBusy(joinForm.querySelector('button[type="submit"]'), "Joining…");

  try {
    const data = await api(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body,
    });
    if (usingClaim) clearClaim(code);
    if (data && (data.pending === true || (data.member && data.member.state === "pending"))) {
      showPending(code, data);
    } else {
      enterRoom(code, data);
    }
  } catch (error) {
    const reason = error.data && error.data.error;
    if (usingClaim && (error.status === 401 || (error.status === 400 && reason === "bad_token"))) {
      clearClaim(code);
    }
    if (error.status === 404) {
      setFormError(joinError, "No room with that code. Check it and try again.");
    } else if (error.status === 409) {
      if (body.token && !usingClaim) {
        removeStore(tokenKey(code));
        setFormError(joinError, "Your previous session expired and that name is taken. Pick another name.");
      } else {
        setFormError(joinError, "That name is already in this room. Pick another name.");
      }
    } else if (error.status === 401) {
      removeStore(tokenKey(code));
      setFormError(joinError, "Room not found or access revoked");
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

async function saveStatus(status, button) {
  if (!state.active || !state.me) return;
  const restore = withBusy(button, "Saving…");
  try {
    const data = await roomRequest("/status", {
      method: "POST",
      body: { status },
    });
    if (!state.active) return;
    const member = data && data.member ? data.member : null;
    const saved = member && typeof member.status === "string" ? member.status : status;
    state.me = { ...state.me, status: saved };
    const existing = state.people.get(state.me.id) || state.me;
    const updated = { ...existing, ...(member || {}), status: saved };
    state.people.set(state.me.id, updated);
    if (state.members.has(state.me.id)) state.members.set(state.me.id, updated);
    renderMembers();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not save your status."));
  } finally {
    restore();
  }
}

async function handleStatusSubmit(event) {
  event.preventDefault();
  if (!state.active || !state.me) return;
  if (statusInput.value.trim() === (state.me.status || "").trim()) return;
  await saveStatus(statusInput.value.trim(), statusForm.querySelector('button[type="submit"]'));
}

async function handleStatusClear() {
  if (!state.active || !state.me) return;
  if (!state.me.status) return;
  await saveStatus("", statusClear);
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

function toggleTaskNote(taskId) {
  const key = String(taskId);
  if (state.notingTaskId === key) {
    state.notingTaskId = null;
    state.noteDrafts.delete(key);
    renderTasks();
    return;
  }
  state.notingTaskId = key;
  renderTasks();
  const input = findNoteInput(key);
  if (input) input.focus();
}

function closeTaskNote(taskId) {
  const key = String(taskId);
  state.noteDrafts.delete(key);
  if (state.notingTaskId === key) state.notingTaskId = null;
  renderTasks();
}

function toggleTaskNotes(taskId) {
  const key = String(taskId);
  if (state.expandedTasks.has(key)) state.expandedTasks.delete(key);
  else state.expandedTasks.add(key);
  renderTasks();
}

async function submitTaskNote(taskId, note, button) {
  if (!state.active) return;
  button.disabled = true;
  try {
    const data = await roomRequest(`/tasks/${encodeURIComponent(taskId)}`, {
      method: "POST",
      body: { action: "note", note },
    });
    if (!state.active) return;
    if (data && data.task) state.tasks.set(data.task.id, data.task);
    state.noteDrafts.delete(String(taskId));
    state.notingTaskId = null;
    renderTasks();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not save that note."));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function handleTaskNoteSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLElement) || !form.classList.contains("task-note-form")) return;
  event.preventDefault();
  const taskId = form.dataset.taskId;
  const input = form.querySelector("input[data-note-input]");
  const note = input ? input.value.trim() : "";
  if (!note) {
    if (input) input.focus();
    return;
  }
  await submitTaskNote(taskId, note, form.querySelector('button[type="submit"]'));
}

function deleteMapEntry(map, id) {
  if (map.has(id)) {
    map.delete(id);
    return;
  }
  for (const key of map.keys()) {
    if (String(key) === String(id)) {
      map.delete(key);
      return;
    }
  }
}

async function runMemberAction(memberId, action, button) {
  if (!state.active) return;
  const needsOwner = action === "promote" || action === "demote";
  if (needsOwner ? !isOwner() : !isAdmin()) return;
  button.disabled = true;
  try {
    const data = await roomRequest(`/members/${encodeURIComponent(memberId)}`, {
      method: "POST",
      body: { action },
    });
    if (!state.active) return;
    if (data && data.member && data.member.id) {
      const member = { ...data.member };
      state.people.set(member.id, member);
      state.members.set(member.id, member);
      if (state.me && member.id === state.me.id) state.me = { ...state.me, ...member };
    }
    if (action === "admit" || action === "deny") deleteMapEntry(state.knocks, memberId);
    if (action === "remove" || action === "deny") deleteMapEntry(state.members, memberId);
    renderMembers();
    renderMentionOptions();
    renderKnocks();
    void refreshSnapshot(state.session);
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not update that member."));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function toggleRoomLock() {
  if (!state.active || !isAdmin()) return;
  const locked = !(state.room && state.room.locked);
  const restore = withBusy(lockToggle, locked ? "Locking…" : "Unlocking…");
  try {
    const data = await roomRequest("/lock", { method: "POST", body: { locked } });
    if (!state.active) return;
    const room = data && typeof data.room === "object" ? data.room : null;
    state.room = {
      ...(state.room || {}),
      ...(room || {}),
      code: state.code,
      locked: room && typeof room.locked === "boolean" ? room.locked : locked,
    };
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not change the lock."));
  } finally {
    restore();
    if (state.active) renderRoomHeader();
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
  statusForm.addEventListener("submit", handleStatusSubmit);

  repoEdit.addEventListener("click", () => setRepoEditing(true));
  repoCancel.addEventListener("click", () => setRepoEditing(false));
  repoClear.addEventListener("click", () => {
    void handleRepoClear();
  });
  repoInput.addEventListener("input", () => setFormError(repoError, ""));

  statusClear.addEventListener("click", () => {
    void handleStatusClear();
  });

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

    const noteToggle = target.closest("button[data-note-toggle]");
    if (noteToggle) {
      toggleTaskNote(noteToggle.dataset.noteToggle);
      return;
    }
    const notesToggle = target.closest("button[data-notes-toggle]");
    if (notesToggle) {
      toggleTaskNotes(notesToggle.dataset.notesToggle);
      return;
    }
    const noteCancel = target.closest("button[data-note-cancel]");
    if (noteCancel) {
      closeTaskNote(noteCancel.dataset.noteCancel);
      return;
    }

    const button = target.closest("button[data-task-id]");
    if (!button) return;
    void runTaskAction(button.dataset.taskId, button.dataset.action, button);
  });
  taskGroups.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.dataset.noteInput === undefined) return;
    state.noteDrafts.set(target.dataset.noteInput, target.value);
  });
  taskGroups.addEventListener("submit", (event) => {
    void handleTaskNoteSubmit(event);
  });

  membersList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-member-id]");
    if (!button) return;
    void runMemberAction(button.dataset.memberId, button.dataset.memberAction, button);
  });

  knocksList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-member-id]");
    if (!button) return;
    void runMemberAction(button.dataset.memberId, button.dataset.memberAction, button);
  });

  lockToggle.addEventListener("click", () => {
    void toggleRoomLock();
  });

  copyCodeButton.addEventListener("click", () => {
    void copyToClipboard(state.code || "", copyCodeButton);
  });
  copyLinkButton.addEventListener("click", () => {
    void copyToClipboard(roomLink(), copyLinkButton);
  });
  dialogCopyCode.addEventListener("click", () => {
    void copyToClipboard(state.code || "", dialogCopyCode);
  });
  dialogCopyLink.addEventListener("click", () => {
    void copyToClipboard(roomLink(), dialogCopyLink);
  });
  copyClaudeButton.addEventListener("click", () => {
    void copyToClipboard(snippetClaude.textContent, copyClaudeButton);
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
  copyAgentUrlButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentUrl.textContent, copyAgentUrlButton);
  });
  copyAgentHeaderButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentHeader.textContent, copyAgentHeaderButton);
  });
  copyAgentHookButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentHook.textContent, copyAgentHookButton);
  });
  copyTellButton.addEventListener("click", () => {
    void copyToClipboard(AGENT_INSTRUCTION, copyTellButton);
  });

  seatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void generateSeatKey();
  });
  seatName.addEventListener("input", () => {
    setFormError(seatError, "");
    const suggested = nextSeatName(seatClient);
    seatNameTouched = seatName.value.trim() !== suggested;
  });
  for (const button of seatClientButtons) {
    button.addEventListener("click", () => {
      const client = button.dataset.client;
      if (!SEAT_CLIENTS[client] || client === seatClient) return;
      seatClient = client;
      renderSeatClients();
      if (!seatNameTouched) seatName.value = nextSeatName(client);
      if (connectSeat && connectSeat.client !== client) {
        connectSeat = null;
      }
      if (!connectSeat) {
        seatHint.textContent = `Click Generate seat key to create a key for ${seatName.value.trim() || nextSeatName(client)}.`;
      }
      updateSetup();
    });
  }

  connectButton.addEventListener("click", () => {
    void openConnectDialog();
  });
  connectClose.addEventListener("click", closeConnectDialog);
  connectDialog.addEventListener("click", (event) => {
    if (event.target === connectDialog) connectDialog.close();
  });
  connectDialog.addEventListener("close", () => {
    if (connectDialog.open) return;
    clearSetupSnippets();
    setFormError(connectError, "");
    setFormError(seatError, "");
    seatHint.textContent = "";
    if (state.inRoom && !roomView.hidden) connectButton.focus();
  });

  roomHome.addEventListener("click", () => {
    history.pushState({}, "", "/");
    if (state.inRoom) leaveRoom();
    showLanding();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    state.unread = 0;
    if (state.inRoom) renderTitle();
  });

  window.addEventListener("popstate", () => {
    const code = codeFromPath();
    if (state.pending) {
      const pendingCode = state.pending.code;
      stopPending();
      showLanding({ prefillCode: code || pendingCode });
      return;
    }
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
  insecureBanner.hidden = !(
    location.protocol === "http:"
    && location.hostname !== "localhost"
    && location.hostname !== "127.0.0.1"
  );
  renderConnectCode();

  const code = codeFromPath();
  const lastName = readStore("parley.name");
  createName.value = lastName;
  joinName.value = lastName;

  if (code) {
    joinCode.value = code;
    const name = readStore(nameKey(code)) || lastName;
    if (name) joinName.value = name;
    const token = readStore(tokenKey(code));
    const claim = readStore(claimKey(code));
    showLanding({ prefillCode: code });
    if (claim && !token) {
      void restoreClaim(code, claim, name || "Host");
    } else if (token && name) {
      void restoreSession(code, token, name);
    }
  } else {
    showLanding();
  }
}

init();
