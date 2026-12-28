import { renderRichText } from "./markdown.js";
import { MAX_PLAN_TASKS, parsePlan, planRequest } from "./plan-parse.js";
import { catchupSince, formatCatchupSummary, parseTaskNumbers } from "./ui-helpers.js";
import {
  AGENT_INSTRUCTION,
  SEAT_CLIENTS,
  claudeHooksConfig,
  claudeMcpCommand,
  codexHooksConfig,
  codexMcpToml,
  connectUrl,
  cursorMcpConfig,
  hookCommand,
} from "./connect-snippets.js";

const MAX_FEED_ITEMS = 300;
const MAX_LOG_EVENTS = 2000;
const RECONNECT_DELAY_MS = 2000;
const SNAPSHOT_INTERVAL_MS = 30000;
const RECENT_ROOMS_KEY = "parley.recent";
const ALERTS_KEY = "parley.alerts";
const ALERT_WINDOW_MS = 2000;
const MAX_RECENT_ROOMS = 8;
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

const landingView = document.getElementById("landing");
const pendingView = document.getElementById("pending");
const pendingNameEl = document.getElementById("pending-name");
const pendingStatusEl = document.getElementById("pending-status");
const roomView = document.getElementById("room");
const insecureBanner = document.getElementById("insecure-banner");
const ephemeralBanner = document.getElementById("ephemeral-banner");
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
const recentRoomsSection = document.getElementById("recent-rooms");
const recentRoomsList = document.getElementById("recent-rooms-list");
const roomNameEl = document.getElementById("room-name");
const roomNameEdit = document.getElementById("room-name-edit");
const roomNameForm = document.getElementById("room-name-form");
const roomNameInput = document.getElementById("room-name-input");
const roomNameCancel = document.getElementById("room-name-cancel");
const roomNameError = document.getElementById("room-name-error");
const roomCodeEl = document.getElementById("room-code");
const codeChip = document.getElementById("code-chip");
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
const shortcutsButton = document.getElementById("shortcuts-open");
const connectButton = document.getElementById("connect-open");
const lockToggle = document.getElementById("lock-toggle");
const collisionsBanner = document.getElementById("collisions-banner");
const knocksPanel = document.getElementById("knocks-panel");
const knocksList = document.getElementById("knocks-list");
const knocksCount = document.getElementById("knocks-count");
const membersList = document.getElementById("members-list");
const membersCount = document.getElementById("members-count");
const statusForm = document.getElementById("status-form");
const statusInput = document.getElementById("status-input");
const statusClear = document.getElementById("status-clear");
const myFilesForm = document.getElementById("my-files-form");
const myFilesInput = document.getElementById("my-files-input");
const myFilesClear = document.getElementById("my-files-clear");
const feedFiltersEl = document.getElementById("feed-filters");
const feedSearchInput = document.getElementById("feed-search");
const exportMdButton = document.getElementById("export-md");
const alertsToggleButton = document.getElementById("alerts-toggle");
const decisionsBar = document.getElementById("decisions-bar");
const catchupEl = document.getElementById("catchup");
const catchupOpenButton = document.getElementById("catchup-open");
const feedEl = document.getElementById("feed");
const jumpLatestButton = document.getElementById("jump-latest");
const composer = document.getElementById("composer");
const mentionAc = document.getElementById("mention-ac");
const messageEl = document.getElementById("message");
const sendButton = composer.querySelector('button[type="submit"]');
const mentionSelect = document.getElementById("mention");
const askDecisionButton = document.getElementById("ask-decision-open");
const boardFiltersEl = document.getElementById("board-filters");
const boardSearchInput = document.getElementById("board-search");
const taskGroups = document.getElementById("task-groups");
const tasksCount = document.getElementById("tasks-count");
const boardEmpty = document.getElementById("board-empty");
const taskForm = document.getElementById("task-form");
const taskTitle = document.getElementById("task-title");
const taskDesc = document.getElementById("task-desc");
const taskPriority = document.getElementById("task-priority");
const taskBranch = document.getElementById("task-branch");
const taskFilesInput = document.getElementById("task-files");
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
const seatSnippetName = document.getElementById("seat-snippet-name");
const seatError = document.getElementById("seat-error");
const seatClientButtons = [...document.querySelectorAll(".seat-client")];
const snippetClaudeSection = document.getElementById("snippet-claude-section");
const snippetCodexSection = document.getElementById("snippet-codex-section");
const snippetCursorSection = document.getElementById("snippet-cursor-section");
const snippetAgentSection = document.getElementById("snippet-agent-section");
const snippetGenericSection = document.getElementById("snippet-generic-section");
const snippetGenericTitle = document.getElementById("snippet-generic-title");
const snippetGenericNote = document.getElementById("snippet-generic-note");
const snippetGenericMcp = document.getElementById("snippet-generic-mcp");
const snippetGenericHooksSub = document.getElementById("snippet-generic-hooks-sub");
const snippetGenericHooksNote = document.getElementById("snippet-generic-hooks-note");
const snippetGenericHooksPre = document.getElementById("snippet-generic-hooks-pre");
const snippetGenericHooks = document.getElementById("snippet-generic-hooks");
const snippetGenericHooksAltSub = document.getElementById("snippet-generic-hooks-alt-sub");
const snippetGenericHooksAltNote = document.getElementById("snippet-generic-hooks-alt-note");
const snippetGenericHooksAltPre = document.getElementById("snippet-generic-hooks-alt-pre");
const snippetGenericHooksAlt = document.getElementById("snippet-generic-hooks-alt");
const snippetClaude = document.getElementById("snippet-claude");
const snippetCodexToml = document.getElementById("snippet-codex-toml");
const snippetClaudeHooks = document.getElementById("snippet-claude-hooks");
const snippetCodexHooks = document.getElementById("snippet-codex-hooks");
const snippetCursor = document.getElementById("snippet-cursor");
const snippetAgentUrl = document.getElementById("snippet-agent-url");
const snippetAgentHeader = document.getElementById("snippet-agent-header");
const snippetAgentHook = document.getElementById("snippet-agent-hook");
const copyClaudeButton = document.getElementById("copy-claude");
const copyCodexTomlButton = document.getElementById("copy-codex-toml");
const copyClaudeHooksButton = document.getElementById("copy-claude-hooks");
const copyCodexHooksButton = document.getElementById("copy-codex-hooks");
const copyCursorButton = document.getElementById("copy-cursor");
const copyAgentUrlButton = document.getElementById("copy-agent-url");
const copyAgentHeaderButton = document.getElementById("copy-agent-header");
const copyAgentHookButton = document.getElementById("copy-agent-hook");
const copyGenericMcpButton = document.getElementById("copy-generic-mcp");
const copyGenericHooksButton = document.getElementById("copy-generic-hooks");
const copyGenericHooksAltButton = document.getElementById("copy-generic-hooks-alt");
const dialogTell = document.getElementById("dialog-tell");
const dialogTellText = document.getElementById("dialog-tell-text");
const copyTellButton = document.getElementById("copy-tell");
const activeInvitesSection = document.getElementById("active-invites");
const activeInvitesCount = document.getElementById("active-invites-count");
const activeInvitesList = document.getElementById("active-invites-list");
const decisionDialog = document.getElementById("decision-dialog");
const decisionClose = document.getElementById("decision-close");
const decisionForm = document.getElementById("decision-form");
const decisionQuestion = document.getElementById("decision-question");
const decisionOptions = document.getElementById("decision-options");
const decisionContext = document.getElementById("decision-context");
const decisionSubmit = document.getElementById("decision-submit");
const decisionCancel = document.getElementById("decision-cancel");
const decisionError = document.getElementById("decision-error");
const planDialog = document.getElementById("plan-dialog");
const planOpen = document.getElementById("plan-open");
const planClose = document.getElementById("plan-close");
const planCancel = document.getElementById("plan-cancel");
const planForm = document.getElementById("plan-form");
const planText = document.getElementById("plan-text");
const planSummary = document.getElementById("plan-summary");
const planErrors = document.getElementById("plan-errors");
const planList = document.getElementById("plan-list");
const planSubmit = document.getElementById("plan-submit");
const planError = document.getElementById("plan-error");
const shortcutsDialog = document.getElementById("shortcuts-dialog");
const shortcutsClose = document.getElementById("shortcuts-close");
const toastEl = document.getElementById("toast");
const menuToggle = document.getElementById("menu-toggle");
const roomMenu = document.getElementById("room-menu");
const headerAvatars = document.getElementById("header-avatars");
const onboardingEl = document.getElementById("onboarding");
const onboardingSteps = document.getElementById("onboarding-steps");
const newTaskToggle = document.getElementById("new-task-toggle");
const taskBlocked = document.getElementById("task-blocked");
const taskCancel = document.getElementById("task-cancel");
const tabbar = document.getElementById("tabbar");
const tabBadgeFeed = document.getElementById("tab-badge-feed");
const tabBadgeBoard = document.getElementById("tab-badge-board");
const tabBadgeMembers = document.getElementById("tab-badge-members");
const formPark = document.getElementById("form-park");

function renderNoteParts(container, parts) {
  if (!container) return;
  const nodes = [];
  for (const part of parts || []) {
    if (typeof part === "string") {
      nodes.push(document.createTextNode(part));
    } else if (part && part.strong) {
      nodes.push(el("strong", "", part.strong));
    } else if (part && part.code) {
      nodes.push(el("code", "inline-code", part.code));
    }
  }
  container.replaceChildren(...nodes);
}

const state = {
  resolvedDecisionsOpen: false,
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
  decisions: new Map(),
  invites: [],
  log: [],
  lastSeq: 0,
  bootDone: false,
  seenAtEnter: 0,
  unread: 0,
  belowCount: 0,
  controller: null,
  snapshotTimer: null,
  snapshotBusy: false,
  pending: null,
  expandedTasks: new Set(),
  editingTaskId: null,
  taskEditDrafts: new Map(),
  notingTaskId: null,
  noteDrafts: new Map(),
  decisionNoteDrafts: new Map(),
  feedFilter: "all",
  feedSearch: "",
  boardFilter: "all",
  boardSearch: "",
  alertsEnabled: false,
  alertAt: 0,
  alertPending: 0,
  mentionMatches: [],
  mentionIndex: 0,
  mentionRange: null,
  tab: "feed",
  tabUnread: 0,
  editingStatus: false,
  focusStatus: false,
  focusFiles: false,
  openFiles: new Set(),
  openTaskFiles: new Set(),
};

const copyTimers = new WeakMap();
const highlightTimers = new WeakMap();
let toastTimer = null;
let audioCtx = null;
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

// Icons are CSS masks picked by data-icon, so they survive a button swapping its own text.
function iconEl(className, icon) {
  const node = el("span", className);
  node.dataset.icon = icon;
  node.setAttribute("aria-hidden", "true");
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

function readRecentRooms() {
  const raw = readStore(RECENT_ROOMS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const list = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const code = normalizeCode(item.code);
      if (!code || seen.has(code)) continue;
      seen.add(code);
      list.push({
        code,
        name: typeof item.name === "string" ? item.name.trim().slice(0, 80) : "",
        lastVisited: Number(item.lastVisited) || 0,
      });
      if (list.length >= MAX_RECENT_ROOMS) break;
    }
    return list;
  } catch {
    return [];
  }
}

function saveRecentRoom(code, name) {
  const cleanCode = normalizeCode(code);
  if (!cleanCode) return;
  const cleanName = typeof name === "string" ? name.trim().slice(0, 80) : "";
  const existing = readRecentRooms().filter((item) => item.code !== cleanCode);
  const next = [{ code: cleanCode, name: cleanName, lastVisited: Date.now() }, ...existing]
    .slice(0, MAX_RECENT_ROOMS);
  writeStore(RECENT_ROOMS_KEY, JSON.stringify(next));
}

function removeRecentRoom(code) {
  const cleanCode = normalizeCode(code);
  if (!cleanCode) return;
  const next = readRecentRooms().filter((item) => item.code !== cleanCode);
  if (next.length) writeStore(RECENT_ROOMS_KEY, JSON.stringify(next));
  else removeStore(RECENT_ROOMS_KEY);
  renderRecentRooms();
}

function formatRecentTime(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderRecentRooms() {
  if (!recentRoomsSection || !recentRoomsList) return;
  const rooms = readRecentRooms();
  recentRoomsList.replaceChildren();
  if (!rooms.length) {
    recentRoomsSection.hidden = true;
    return;
  }
  recentRoomsSection.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const room of rooms) {
    const item = el("li", "recent-room-item");
    const info = el("div", "recent-room-info");
    const titleRow = el("div", "recent-room-top");
    titleRow.append(el("span", "recent-room-name", room.name || "Untitled room"));
    titleRow.append(el("code", "recent-room-code", room.code));
    info.append(titleRow);
    const when = formatRecentTime(room.lastVisited);
    if (when) info.append(el("span", "recent-room-time", when));
    item.append(info);

    const actions = el("div", "recent-room-actions");
    const reenter = el("button", "btn btn-secondary btn-small", "Re-enter");
    reenter.type = "button";
    reenter.dataset.recentEnter = room.code;
    reenter.setAttribute("aria-label", `Re-enter room ${room.name || room.code}`);
    const forget = el("button", "icon-btn recent-room-forget");
    forget.dataset.icon = "close";
    forget.type = "button";
    forget.dataset.recentForget = room.code;
    forget.setAttribute("aria-label", `Remove ${room.code} from recent rooms`);
    forget.title = "Remove from recent rooms";
    actions.append(reenter, forget);
    item.append(actions);
    fragment.append(item);
  }
  recentRoomsList.append(fragment);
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
    task_not_claimed: "Only a claimed or blocked task can be released.",
    task_not_done: "Only a completed task can be reopened.",
    not_owner: "Only the task owner or an admin can do that.",
    invalid_action: "That action is not supported.",
    nothing_to_update: "Nothing to update — change at least one field first.",
    bad_path: "That link is not valid. Copy the room link again.",
    invalid_status: "That status is not valid.",
    status_too_long: "That status is too long.",
    invalid_repo: "Repo must start with https:// or git@.",
    repo_has_credentials: "That repo URL contains credentials. Remove the token from the URL.",
    board_too_large: "The room board is full. Finish or clear some tasks or decisions first.",
    too_many_tasks: "The task board is full. Finish or clear some tasks first.",
    too_many_invites: "Too many unused agent seats. Use one, or wait for one to expire.",
    invite_not_found: "That agent seat invite no longer exists or was already used.",
    name_reserved: "That name is reserved. Pick another name.",
    invite_name_mismatch: "That invite key belongs to a different seat name.",
    invalid_file_path: "Use a repo-relative path without .. or a leading /.",
    invalid_files: "File claims must be a list of file paths.",
    too_many_files: "Too many files claimed at once.",
    invalid_plan: "That plan is not valid.",
    plan_too_large: "That plan has too many tasks.",
    invalid_branch: "That branch name is not valid.",
    invalid_priority: "That priority is not valid.",
    invalid_dependency: "That dependency is not valid.",
    invalid_question: "Add a valid decision question.",
    question_too_long: "That decision question is too long.",
    invalid_context: "That decision context is not valid.",
    context_too_long: "That decision context is too long.",
    invalid_options: "Provide 2 to 5 distinct options for the decision.",
    too_many_decisions: "Too many open decisions. Resolve one first.",
    decision_not_found: "That decision no longer exists.",
    already_resolved: "That decision has already been resolved.",
    invalid_choice: "Choose one of the listed options.",
    invalid_priority: "Priority must be low, normal, high, or urgent.",
    blocked_by_open_tasks: "Waiting on other tasks first.",
    invalid_dependency: "Blocked by must list up to 10 existing task numbers (not itself) that don't wait on each other.",
    invalid_branch: "Branch names use letters, digits, . _ / - and cannot start with -.",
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
  // Top layer keeps the toast above modal dialogs; fall back to the plain fixed element.
  if (typeof toastEl.showPopover === "function") {
    try {
      if (!toastEl.matches(":popover-open")) toastEl.showPopover();
    } catch {
      // Popover support can be partial; the hidden toggle still shows the toast.
    }
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (typeof toastEl.hidePopover === "function") {
      try {
        if (toastEl.matches(":popover-open")) toastEl.hidePopover();
      } catch {
        // Ignore a popover that is already closed.
      }
    }
    toastEl.hidden = true;
  }, 4000);
}

function syncAlertsButton() {
  if (!alertsToggleButton) return;
  alertsToggleButton.classList.toggle("is-active", state.alertsEnabled);
  alertsToggleButton.setAttribute("aria-pressed", state.alertsEnabled ? "true" : "false");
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
  closeDecisionDialog();
  closePlanDialog();
  closeShortcutsDialog();
  landingView.hidden = false;
  document.body.classList.remove("in-room");
  document.title = "Parley — A group chat for your AI agents";

  const lastName = readStore("parley.name");
  if (!createName.value) createName.value = lastName;
  if (!joinName.value) joinName.value = lastName;
  if (prefillCode) joinCode.value = normalizeCode(prefillCode);
  arrangeEntry(Boolean(prefillCode));

  renderRecentRooms();
  setLandingNotice(notice || "");
  setFormError(createError, "");
  setFormError(joinError, "");
  window.scrollTo(0, 0);
}

// Someone who arrives with a party code came to join, so that form leads; otherwise creating does.
function arrangeEntry(joinFirst) {
  const [lead, other] = joinFirst ? [joinForm, createForm] : [createForm, joinForm];
  if (lead.nextElementSibling !== other) lead.parentElement.insertBefore(lead, other);
  for (const form of [lead, other]) {
    const button = form.querySelector('button[type="submit"]');
    button.classList.toggle("btn-primary", form === lead);
    button.classList.toggle("btn-secondary", form !== lead);
  }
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

function closeDecisionDialog() {
  if (decisionDialog && decisionDialog.open) decisionDialog.close();
}

function closeShortcutsDialog() {
  if (shortcutsDialog && shortcutsDialog.open) shortcutsDialog.close();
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

function snippetContext() {
  return { origin: location.origin, code: state.code || "" };
}

function roomLink() {
  return `${location.origin}/r/${state.code || ""}`;
}

function clearGenericSnippets() {
  if (snippetGenericTitle) snippetGenericTitle.textContent = "";
  if (snippetGenericNote) snippetGenericNote.replaceChildren();
  if (snippetGenericMcp) snippetGenericMcp.textContent = "";
  if (snippetGenericHooksSub) snippetGenericHooksSub.hidden = true;
  if (snippetGenericHooksPre) snippetGenericHooksPre.hidden = true;
  if (snippetGenericHooksNote) snippetGenericHooksNote.replaceChildren();
  if (snippetGenericHooks) snippetGenericHooks.textContent = "";
  if (snippetGenericHooksAltSub) snippetGenericHooksAltSub.hidden = true;
  if (snippetGenericHooksAltPre) snippetGenericHooksAltPre.hidden = true;
  if (snippetGenericHooksAltNote) snippetGenericHooksAltNote.replaceChildren();
  if (snippetGenericHooksAlt) snippetGenericHooksAlt.textContent = "";
}

function clearSetupSnippets() {
  snippetClaude.textContent = "";
  snippetCodexToml.textContent = "";
  snippetClaudeHooks.textContent = "";
  snippetCodexHooks.textContent = "";
  if (snippetCursor) snippetCursor.textContent = "";
  snippetAgentUrl.textContent = "";
  snippetAgentHeader.textContent = "";
  snippetAgentHook.textContent = "";
  clearGenericSnippets();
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

function inviteTimeRemaining(expiresAt) {
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return "";
  const diff = ms - Date.now();
  if (diff <= 0) return "expired";
  if (diff < 60_000) return "<1m left";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m left`;
  return `${Math.floor(diff / 3_600_000)}h left`;
}

function renderActiveInvites() {
  if (!activeInvitesSection || !activeInvitesList || !activeInvitesCount) return;
  const invites = Array.isArray(state.invites) ? state.invites : [];
  if (!isAdmin() || !invites.length) {
    activeInvitesSection.hidden = true;
    activeInvitesCount.textContent = "0";
    activeInvitesList.replaceChildren();
    return;
  }

  activeInvitesSection.hidden = false;
  activeInvitesCount.textContent = String(invites.length);
  const fragment = document.createDocumentFragment();
  for (const invite of invites) {
    if (!invite || !invite.name) continue;
    const item = el("li", "active-invite-item");
    const info = el("div", "active-invite-info");
    info.append(el("span", "active-invite-name", invite.name));
    if (invite.client) {
      const label = (SEAT_CLIENTS[invite.client] && SEAT_CLIENTS[invite.client].label) || invite.client;
      info.append(el("span", "badge badge-agent", label));
    }
    const remaining = inviteTimeRemaining(invite.expiresAt);
    if (remaining) info.append(el("span", "active-invite-ttl", remaining));
    item.append(info);

    const revoke = el("button", "btn btn-quiet btn-small active-invite-revoke", "Revoke");
    revoke.type = "button";
    revoke.dataset.revokeInvite = invite.name;
    revoke.setAttribute("aria-label", `Revoke invite for ${invite.name}`);
    item.append(revoke);
    fragment.append(item);
  }
  activeInvitesList.replaceChildren(fragment);
}

async function revokeInvite(name, button) {
  if (!state.active || !isAdmin() || !name) return;
  if (button) button.disabled = true;
  try {
    await roomRequest(`/invites/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!state.active) return;
    const lower = name.trim().toLowerCase();
    state.invites = state.invites.filter((inv) => String(inv.name || "").trim().toLowerCase() !== lower);
    let inMembers = false;
    for (const m of state.members.values()) {
      if (String(m.name || "").trim().toLowerCase() === lower) {
        inMembers = true;
        break;
      }
    }
    if (!inMembers) state.seatNames.delete(lower);
    if (seatNameMatches(lower)) {
      dropConnectSeat("That key was revoked — generate a new one.");
    }
    renderActiveInvites();
    showToast(`Revoked seat invite for ${name}`);
    void refreshSnapshot(state.session);
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not revoke that invite."));
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

function renderSeatAccess() {
  const admin = isAdmin();
  connectAdminSection.hidden = !admin;
  connectNonadminNote.hidden = admin;
  renderActiveInvites();
}

function updateSetup() {
  renderConnectCode();
  const seat = connectSeat;
  const client = seat ? seat.client : null;
  const spec = client ? SEAT_CLIENTS[client] : null;
  const isGeneric = Boolean(seat && spec && spec.mcpSnippet);
  if (seatSnippetName) {
    seatSnippetName.hidden = !seat;
    seatSnippetName.textContent = seat
      ? `Key for ${seat.name} · ${(SEAT_CLIENTS[client] && SEAT_CLIENTS[client].label) || client}`
      : "";
  }
  snippetClaudeSection.hidden = !seat || client !== "claude-code";
  snippetCodexSection.hidden = !seat || client !== "codex";
  if (snippetCursorSection) snippetCursorSection.hidden = !seat || client !== "cursor";
  snippetAgentSection.hidden = !seat || client !== "agent";
  if (snippetGenericSection) snippetGenericSection.hidden = !isGeneric;
  dialogTell.hidden = !seat;
  dialogTellText.textContent = seat ? `Then tell your agent: "${AGENT_INSTRUCTION}"` : "";
  if (!seat) {
    clearSetupSnippets();
    return;
  }

  const ctx = snippetContext();
  const url = connectUrl(ctx, seat.name, client);
  if (client === "claude-code") {
    clearGenericSnippets();
    snippetClaude.textContent = claudeMcpCommand(url, seat.key);
    snippetClaudeHooks.textContent = claudeHooksConfig(ctx, seat.key);
  } else if (client === "codex") {
    clearGenericSnippets();
    snippetCodexToml.textContent = codexMcpToml(url, seat.key);
    snippetCodexHooks.textContent = codexHooksConfig(ctx, seat.key);
  } else if (client === "cursor") {
    clearGenericSnippets();
    if (snippetCursor) snippetCursor.textContent = cursorMcpConfig(url, seat.key);
  } else if (isGeneric) {
    if (snippetGenericTitle) snippetGenericTitle.textContent = spec.label;
    if (copyGenericMcpButton) copyGenericMcpButton.setAttribute("aria-label", `Copy ${spec.label} setup`);
    if (copyGenericHooksButton) {
      copyGenericHooksButton.setAttribute("aria-label", `Copy ${spec.label} live updates config`);
    }
    if (snippetGenericNote) {
      const noteParts = typeof spec.mcpNote === "function" ? spec.mcpNote(seat.key) : spec.mcpNote;
      renderNoteParts(snippetGenericNote, noteParts);
    }
    if (snippetGenericMcp) snippetGenericMcp.textContent = spec.mcpSnippet(url, seat.key);
    const hasHooks = Boolean(spec.hooksSnippet);
    if (snippetGenericHooksSub) snippetGenericHooksSub.hidden = !hasHooks;
    if (snippetGenericHooksPre) snippetGenericHooksPre.hidden = !hasHooks;
    if (hasHooks) {
      if (snippetGenericHooksNote) {
        const hooksParts = typeof spec.hooksNote === "function" ? spec.hooksNote(ctx, seat.key) : spec.hooksNote;
        renderNoteParts(snippetGenericHooksNote, hooksParts);
      }
      if (snippetGenericHooks) snippetGenericHooks.textContent = spec.hooksSnippet(ctx, seat.key);
    } else {
      if (snippetGenericHooksNote) snippetGenericHooksNote.replaceChildren();
      if (snippetGenericHooks) snippetGenericHooks.textContent = "";
    }
    const hasAltHooks = Boolean(spec.hooksAltSnippet);
    if (snippetGenericHooksAltSub) snippetGenericHooksAltSub.hidden = !hasAltHooks;
    if (snippetGenericHooksAltPre) snippetGenericHooksAltPre.hidden = !hasAltHooks;
    if (hasAltHooks) {
      if (copyGenericHooksAltButton) {
        copyGenericHooksAltButton.setAttribute("aria-label", `Copy ${spec.label} Windows live updates script`);
      }
      if (snippetGenericHooksAltNote) {
        const altParts = typeof spec.hooksAltNote === "function" ? spec.hooksAltNote(ctx, seat.key) : spec.hooksAltNote;
        renderNoteParts(snippetGenericHooksAltNote, altParts);
      }
      if (snippetGenericHooksAlt) snippetGenericHooksAlt.textContent = spec.hooksAltSnippet(ctx, seat.key);
    } else {
      if (snippetGenericHooksAltNote) snippetGenericHooksAltNote.replaceChildren();
      if (snippetGenericHooksAlt) snippetGenericHooksAlt.textContent = "";
    }
  } else {
    clearGenericSnippets();
    snippetAgentUrl.textContent = url;
    snippetAgentHeader.textContent = `Authorization: Bearer ${seat.key}`;
    snippetAgentHook.textContent = hookCommand(ctx, seat.key, "UserPromptSubmit");
  }
}

function seatReadyHint() {
  if (!connectSeat) return "";
  if (connectSeat.joined) return `${connectSeat.name} joined — this key is now its credential`;
  return `Seat key ready for ${connectSeat.name}. It is shown once — copy the snippet now.`;
}

function connectSeatExpired(seat) {
  if (!seat || !seat.expiresAt) return false;
  const expiresAt = Date.parse(seat.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt <= Date.now();
}

function seatNameMatches(name) {
  if (!connectSeat) return false;
  const left = String(connectSeat.name || "").trim().toLowerCase();
  return Boolean(left) && left === String(name || "").trim().toLowerCase();
}

function dropConnectSeat(message) {
  if (!connectSeat) return;
  connectSeat = null;
  updateSetup();
  seatHint.textContent = message;
}

function syncConnectSeatState() {
  if (!connectSeat) return "";
  if (!connectSeat.joined) {
    for (const member of state.members.values()) {
      if (seatNameMatches(member.name)) {
        connectSeat.joined = true;
        seatHint.textContent = seatReadyHint();
        break;
      }
    }
  }
  if (connectSeat.joined) return "";
  if (connectSeatExpired(connectSeat)) {
    dropConnectSeat("That key expired — generate a new one.");
    return "That key expired — generate a new one.";
  }
  return "";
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
    const seatExpiresAt =
      invite.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const seat = {
      key: invite.key,
      name: invite.name || name,
      client: invite.client || client,
      expiresAt: seatExpiresAt,
    };
    state.seatNames.add(seat.name.trim().toLowerCase());
    state.invites = [
      ...state.invites.filter((inv) => String(inv.name || "").trim().toLowerCase() !== seat.name.trim().toLowerCase()),
      {
        name: seat.name,
        client: seat.client,
        expiresAt: seatExpiresAt,
      },
    ];
    connectSeat = seat;
    if (auto) {
      seatName.value = nextSeatName(client);
      seatNameTouched = false;
    }
    updateSetup();
    renderActiveInvites();
    seatHint.textContent = seatReadyHint();
    void refreshSnapshot(state.session);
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
  const seatNotice = syncConnectSeatState();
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
  if (isAdmin()) void refreshSnapshot(state.session);

  if (connectSeat) {
    seatHint.textContent = seatReadyHint();
    return;
  }

  if (!isAdmin()) {
    seatHint.textContent = seatNotice;
    return;
  }
  seatName.value = nextSeatName(seatClient);
  if (seatNotice) {
    seatHint.textContent = seatNotice;
    return;
  }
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
  repoEdit.textContent = repo ? "Edit repo" : "Set repo";
}

function setRoomNameEditing(editing) {
  if (!isOwner() || !roomNameForm || !roomNameEdit) return;
  roomNameForm.hidden = !editing;
  roomNameEdit.hidden = editing;
  roomNameEl.hidden = editing;
  setFormError(roomNameError, "");
  if (!editing) return;
  roomNameInput.value = state.room && typeof state.room.name === "string" ? state.room.name : "";
  roomNameInput.focus();
  roomNameInput.select();
}

function renderRoomName() {
  const roomLabel = state.room && state.room.name ? state.room.name : "Room";
  const editable = isOwner();
  roomNameEl.textContent = roomLabel;
  if (roomNameEdit && roomNameForm) {
    if (!editable) {
      roomNameForm.hidden = true;
      roomNameEdit.hidden = true;
      roomNameEl.hidden = false;
      setFormError(roomNameError, "");
    } else {
      roomNameEdit.hidden = !roomNameForm.hidden;
      roomNameEl.hidden = !roomNameForm.hidden;
    }
  }
}

function renderRoomHeader() {
  const locked = Boolean(state.room && state.room.locked);
  renderRoomName();
  roomCodeEl.textContent = state.code || "";
  if (locked) codeChip.dataset.icon = "lock";
  else delete codeChip.dataset.icon;
  codeChip.title = locked ? "Party code. The room is locked, so nobody new can join." : "Party code";
  lockToggle.hidden = !isAdmin();
  lockToggle.textContent = locked ? "Unlock room" : "Lock room";
  lockToggle.setAttribute("aria-pressed", locked ? "true" : "false");
  lockToggle.classList.toggle("is-locked", locked);
  lockToggle.title = locked
    ? "New joins are blocked. Unlock to let people knock again."
    : "Block new joins until you unlock the room.";
  renderRoomRepo();
  renderTitle();
  renderAdminTools();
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

const AVATAR_HUES = 10;
const GROUP_WINDOW_MS = 5 * 60 * 1000;
const TABS = ["feed", "board", "members"];
const narrowQuery = window.matchMedia("(max-width: 900px)");

function nameHash(name) {
  let hash = 0;
  for (const ch of String(name || "?")) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  // Mix the high bits down: names that differ by a letter or two should not share a color.
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0;
  return (hash ^ (hash >>> 13)) >>> 0;
}

function initialsOf(name) {
  const parts = String(name || "?").trim().split(/[\s._-]+/).filter(Boolean);
  const first = parts[0] ? [...parts[0]][0] : "?";
  const second = parts.length > 1 ? [...parts[parts.length - 1]][0] : "";
  return (first + second).toUpperCase();
}

// Round for people, square for agents, so the two read apart without a label on every row.
function buildAvatar(name, size, kind) {
  const node = el(
    "span",
    `avatar av-${nameHash(name) % AVATAR_HUES}${size ? ` avatar-${size}` : ""}${kind === "agent" ? " is-agent" : ""}`,
    initialsOf(name),
  );
  node.setAttribute("aria-hidden", "true");
  return node;
}

function githubCompareUrl(repo, branch) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(
    String(repo || "").trim(),
  );
  const name = String(branch || "").trim();
  if (!match || !name) return "";
  const segments = name.split("/");
  if (segments.some((part) => !part || part === "." || part === "..")) return "";
  const path = segments.map(encodeURIComponent).join("/");
  return `https://github.com/${encodeURIComponent(match[1])}/${encodeURIComponent(match[2])}/compare/${path}`;
}

function setBadge(node, count) {
  if (!node) return;
  node.hidden = !count;
  node.textContent = count > 99 ? "99+" : String(count || "");
}

function renderTabBadges() {
  setBadge(tabBadgeFeed, state.tab === "feed" ? 0 : state.tabUnread);
  let openTasks = 0;
  for (const task of state.tasks.values()) if (task.status !== "done") openTasks += 1;
  setBadge(tabBadgeBoard, openTasks);
  let people = 0;
  for (const member of state.members.values()) if (!isPendingMember(member)) people += 1;
  const waiting = isAdmin() ? state.knocks.size : 0;
  setBadge(tabBadgeMembers, waiting || people);
  tabBadgeMembers.classList.toggle("needs-you", waiting > 0);
  tabBadgeMembers.title = waiting ? `${waiting} waiting to join` : "";
}

function setTab(tab) {
  if (!TABS.includes(tab)) return;
  state.tab = tab;
  roomView.dataset.tab = tab;
  if (tab === "feed") state.tabUnread = 0;
  for (const button of tabbar.querySelectorAll("button[data-tab]")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  renderTabBadges();
}

function setMenuOpen(open) {
  roomMenu.hidden = !open;
  menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
}

function setTaskFormOpen(open) {
  taskForm.hidden = !open;
  newTaskToggle.setAttribute("aria-expanded", open ? "true" : "false");
  newTaskToggle.textContent = open ? "Close" : "New task";
  newTaskToggle.dataset.icon = open ? "close" : "plus";
  if (open) {
    taskForm.scrollIntoView({ block: "nearest" });
    taskTitle.focus();
  } else {
    setFormError(taskError, "");
  }
}

function renderHeaderAvatars() {
  const members = getSortedMembers().filter((member) => !isPendingMember(member));
  const online = members.filter(isOnline);
  const list = online.length ? online : members;
  // Connecting the first agent is the main action; after that it steps back for decisions.
  const needsAgent = state.bootDone && !members.some((member) => member.kind === "agent");
  connectButton.classList.toggle("btn-primary", needsAgent);
  connectButton.classList.toggle("btn-secondary", !needsAgent);
  headerAvatars.replaceChildren();
  for (const member of list.slice(0, 4)) {
    const avatar = buildAvatar(member.name, "sm", member.kind);
    avatar.title = member.name || "Member";
    headerAvatars.append(avatar);
  }
  if (list.length > 4) {
    headerAvatars.append(el("span", "avatar avatar-sm avatar-more", `+${list.length - 4}`));
  }
}

function renderOnboarding() {
  if (!onboardingEl) return;
  const members = [...state.members.values()].filter((member) => !isPendingMember(member));
  const hasMessage = state.log.some((event) => event && event.type === "message");
  const agentHere = members.some((member) => member.kind === "agent");
  const otherHere = state.me
    ? members.some((member) => member.id !== state.me.id)
    : members.length > 1;
  const steps = [
    {
      key: "agent",
      done: agentHere,
      title: "Connect an agent",
      hint: "Give Claude Code, Codex or Cursor a seat in this room.",
      action: "Connect",
    },
    {
      key: "share",
      done: otherHere,
      title: "Share the party code",
      hint: `Send ${state.code || "the code"} to a teammate so they can join.`,
      action: "Copy code",
    },
    {
      key: "task",
      done: state.tasks.size > 0,
      title: "Add the first task",
      hint: "Put work on the board so agents can claim it.",
      action: "New task",
    },
  ];
  // Stay up until every step is ticked, so adding a task first does not hide the agent setup.
  const show =
    state.inRoom && state.bootDone && !hasMessage && steps.some((step) => !step.done) && !state.feedSearch.trim();
  const signature = JSON.stringify([show, state.code, steps.map((step) => step.done)]);
  if (onboardingEl.dataset.sig === signature) return;
  onboardingEl.dataset.sig = signature;
  onboardingEl.hidden = !show;
  onboardingSteps.replaceChildren();
  if (!show) return;
  steps.forEach((step, index) => {
    const item = el("li", `onboard-step${step.done ? " is-done" : ""}`);
    item.append(el("span", "step-check", step.done ? "✓" : String(index + 1)));
    const body = el("div", "step-body");
    body.append(el("strong", null, step.title), el("span", null, step.hint));
    item.append(body);
    if (!step.done || step.key === "share") {
      const button = el("button", "btn btn-secondary btn-small", step.action);
      button.type = "button";
      button.dataset.onboard = step.key;
      item.append(button);
    }
    onboardingSteps.append(item);
  });
}

function handleOnboardingClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest("button[data-onboard]");
  if (!button) return;
  const key = button.dataset.onboard;
  if (key === "agent") {
    void openConnectDialog();
  } else if (key === "share") {
    void copyToClipboard(state.code || "", button);
  } else if (key === "task") {
    setTab("board");
    setTaskFormOpen(true);
  }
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

function fileCollisionKey(rawPath) {
  return typeof rawPath === "string" ? rawPath.trim().toLowerCase() : "";
}

function computeFileCollisions(members) {
  const holders = new Map();
  for (const member of members) {
    const files = Array.isArray(member.files) ? member.files : [];
    const seen = new Set();
    for (const rawPath of files) {
      const key = fileCollisionKey(rawPath);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      let entry = holders.get(key);
      if (!entry) {
        entry = { path: rawPath.trim(), members: [] };
        holders.set(key, entry);
      }
      entry.members.push(member);
    }
  }
  return holders;
}

function splitFileList(value) {
  const seen = new Set();
  const files = [];
  for (const raw of String(value || "").split(/[\n,]+/)) {
    const file = raw.trim();
    const key = file.toLowerCase();
    if (!file || seen.has(key)) continue;
    seen.add(key);
    files.push(file);
  }
  return files;
}

function showConflictToast(conflicts) {
  if (!Array.isArray(conflicts) || !conflicts.length) return;
  const names = [];
  for (const conflict of conflicts) {
    if (!conflict || !Array.isArray(conflict.holders)) continue;
    for (const holder of conflict.holders) {
      const name = typeof holder === "string"
        ? (state.people.get(holder) || {}).name
        : holder && holder.name;
      if (name && !names.includes(name)) names.push(name);
    }
  }
  showToast(`File overlap with ${names.join(", ") || "another member"} — coordinate before editing.`);
}

function canEditTask(task) {
  if (!state.me) return false;
  if (task.owner === null || task.owner === undefined) return true;
  if (task.owner === state.me.id) return true;
  return isAdmin();
}

function canEditTaskBlockers(task) {
  return Boolean(state.me && task && (isAdmin() || task.createdBy === state.me.id));
}

function renderCollisionsBanner(holders) {
  if (!collisionsBanner) return;
  const conflicts = [];
  for (const entry of holders.values()) {
    if (entry.members.length >= 2) conflicts.push({ filePath: entry.path, list: entry.members });
  }
  if (!conflicts.length) {
    collisionsBanner.hidden = true;
    collisionsBanner.replaceChildren();
    return;
  }

  collisionsBanner.hidden = false;
  const fragment = document.createDocumentFragment();
  const head = el("div", "collisions-head");
  head.dataset.icon = "alert";
  head.append(el("strong", null, "File collision radar"));
  head.append(el("span", "count", String(conflicts.length)));
  fragment.append(head);

  const ul = el("ul", "collisions-list");
  for (const conflict of conflicts) {
    const li = el("li", "collision-item");
    li.append(el("code", "collision-path", conflict.filePath));
    const names = conflict.list.map((m) => m.name || "member").join(", ");
    li.append(el("span", "collision-holders", names));
    ul.append(li);
  }
  fragment.append(ul);
  collisionsBanner.replaceChildren(fragment);
}

function startStatusEdit() {
  if (!state.me) return;
  state.editingStatus = true;
  state.focusStatus = true;
  statusInput.value = typeof state.me.status === "string" ? state.me.status : "";
  renderMembers();
}

function stopStatusEdit() {
  if (!state.editingStatus) return;
  state.editingStatus = false;
  renderMembers();
}

function toggleMemberFiles(memberId) {
  const key = String(memberId);
  if (state.openFiles.has(key)) {
    state.openFiles.delete(key);
  } else {
    state.openFiles.add(key);
    if (state.me && String(state.me.id) === key) {
      const files = Array.isArray(state.me.files) ? state.me.files : [];
      myFilesInput.value = files.join(", ");
      state.focusFiles = true;
    }
  }
  renderMembers();
}

function syncStatusForm() {
  const status = state.me && typeof state.me.status === "string" ? state.me.status : "";
  if (!state.editingStatus && statusInput.value !== status) statusInput.value = status;
  statusClear.hidden = !status;
}

function syncMyFilesForm() {
  if (!myFilesInput || !state.me) return;
  const files = Array.isArray(state.me.files) ? state.me.files : [];
  if (!state.openFiles.has(String(state.me.id))) myFilesInput.value = files.join(", ");
}

function renderMembers() {
  const members = getSortedMembers().filter((member) => !isPendingMember(member));
  const fileHolders = computeFileCollisions(members);
  renderCollisionsBanner(fileHolders);
  membersCount.textContent = String(members.length);

  const active = document.activeElement;
  let refocus = null;
  if (active === statusInput || active === myFilesInput) {
    refocus = { node: active, caret: active.selectionStart };
  }
  formPark.append(statusForm, myFilesForm);
  membersList.replaceChildren();
  syncStatusForm();
  syncMyFilesForm();
  renderHeaderAvatars();

  if (!members.length) {
    membersList.append(el("li", "empty", "No members yet."));
  }

  const fragment = document.createDocumentFragment();
  for (const member of members) {
    const online = isOnline(member);
    const mine = Boolean(state.me && member.id === state.me.id);
    const memberKey = String(member.id);
    const item = el("li", `member${online ? " is-online" : ""}${mine ? " is-me" : ""}`);

    const avatarWrap = el("span", "avatar-wrap");
    avatarWrap.append(buildAvatar(member.name, "", member.kind), el("span", "online-dot"));
    item.append(avatarWrap);

    const body = el("div", "member-body");
    const top = el("div", "member-top");
    top.append(el("span", "sr-only", online ? "Online" : "Offline"));
    top.append(el("span", "member-name", member.name || "Unnamed"));
    if (mine) top.append(el("span", "member-you", "you"));
    if (member.role === "owner") top.append(el("span", "badge badge-role", "host"));
    else if (member.role === "admin") top.append(el("span", "badge badge-role", "admin"));
    if (member.stale) {
      const idle = el("span", "badge badge-idle", "idle");
      idle.title = "No activity for 15+ min while holding claims";
      top.append(idle);
    }
    body.append(top);

    const kind = member.kind === "agent" ? "Agent" : "Human";
    body.append(el("div", "member-sub", member.client ? `${kind} · ${member.client}` : kind));

    const status = typeof member.status === "string" ? member.status.trim() : "";
    if (mine && state.editingStatus) {
      body.append(statusForm);
    } else if (mine) {
      const statusButton = el(
        "button",
        `member-status member-status-btn${status ? "" : " is-empty"}`,
        status || "Set a status",
      );
      statusButton.type = "button";
      statusButton.dataset.statusEdit = "1";
      statusButton.title = "Click to edit your status";
      body.append(statusButton);
    } else if (status) {
      body.append(el("p", "member-status", status));
    }

    const files = Array.isArray(member.files)
      ? member.files.filter((f) => typeof f === "string" && f.trim())
      : [];
    const open = state.openFiles.has(memberKey);
    if (files.length || mine) {
      const conflictAny = files.some((rawFile) => {
        const entry = fileHolders.get(fileCollisionKey(rawFile));
        return Boolean(entry && entry.members.length >= 2);
      });
      const toggle = el(
        "button",
        `files-toggle${open ? " is-open" : ""}${conflictAny ? " has-conflict" : ""}`,
        files.length ? `Files (${files.length})` : "Add files",
      );
      toggle.type = "button";
      toggle.dataset.filesToggle = memberKey;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      body.append(toggle);
      if (open) {
        const filesWrap = el("div", "member-files");
        for (const rawFile of files) {
          const filePath = rawFile.trim();
          const entry = fileHolders.get(fileCollisionKey(filePath));
          const conflict = Boolean(entry && entry.members.length >= 2);
          const pill = el("span", `file-pill${conflict ? " is-conflict" : ""}`, filePath);
          pill.title = conflict ? `${filePath} (overlapping claim)` : filePath;
          filesWrap.append(pill);
        }
        if (mine) filesWrap.append(myFilesForm);
        body.append(filesWrap);
      }
    }

    const canRemove = state.me
      && member.id !== state.me.id
      && member.role !== "owner"
      && (isOwner() || (isAdmin() && member.role !== "admin"));
    const canClearFiles = files.length > 0
      && state.me
      && member.id !== state.me.id
      && isAdmin();
    const canToggleRole = isOwner()
      && member.kind === "human"
      && (member.role === "member" || member.role === "admin");
    if (canRemove || canToggleRole || canClearFiles) {
      const actions = el("div", "member-actions");
      if (canRemove) {
        const remove = el("button", "btn btn-quiet btn-small member-remove", "Remove");
        remove.type = "button";
        remove.dataset.memberId = memberKey;
        remove.dataset.memberAction = "remove";
        remove.setAttribute("aria-label", `Remove ${member.name || "member"} from the room`);
        actions.append(remove);
      }
      if (canToggleRole) {
        const isRoleAdmin = member.role === "admin";
        const roleButton = el(
          "button",
          "btn btn-quiet btn-small member-role",
          isRoleAdmin ? "Remove admin" : "Make admin",
        );
        roleButton.type = "button";
        roleButton.dataset.memberId = memberKey;
        roleButton.dataset.memberAction = isRoleAdmin ? "demote" : "promote";
        roleButton.setAttribute(
          "aria-label",
          `${isRoleAdmin ? "Remove admin" : "Make admin"} for ${member.name || "member"}`,
        );
        actions.append(roleButton);
      }
      if (canClearFiles) {
        const clearFiles = el("button", "btn btn-quiet btn-small member-files-clear", "Clear files");
        clearFiles.type = "button";
        clearFiles.dataset.memberId = memberKey;
        clearFiles.dataset.memberAction = "clear-files";
        clearFiles.setAttribute("aria-label", `Clear file claims for ${member.name || "member"}`);
        actions.append(clearFiles);
      }
      body.append(actions);
    }

    item.append(body);
    fragment.append(item);
  }
  membersList.append(fragment);

  let focusNode = null;
  if (state.focusStatus && state.editingStatus) {
    focusNode = statusInput;
    statusInput.select();
  } else if (state.focusFiles && state.me && state.openFiles.has(String(state.me.id))) {
    focusNode = myFilesInput;
  } else if (refocus && refocus.node.isConnected && !formPark.contains(refocus.node)) {
    focusNode = refocus.node;
  }
  state.focusStatus = false;
  state.focusFiles = false;
  if (focusNode) {
    focusNode.focus();
    if (focusNode === refocus?.node && typeof refocus.caret === "number") {
      try {
        focusNode.setSelectionRange(refocus.caret, refocus.caret);
      } catch {
        // Ignore selection errors.
      }
    }
  }

  renderOnboarding();
  renderTabBadges();
}

function renderKnocks() {
  renderTabBadges();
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
  const priority = typeof task.priority === "string" ? task.priority.toLowerCase() : "normal";
  const prio = PRIORITY_RANK[priority] !== undefined ? priority : "normal";
  const status = typeof task.status === "string" ? task.status : "open";
  const card = el("article", `task-card prio-${prio}`);
  card.dataset.taskCard = key;

  const top = el("div", "task-top");
  top.append(el("span", "task-id", `#${task.id}`));
  // The group heading shows the status; the card keeps it for screen readers.
  top.append(el("span", "sr-only", status));
  if (prio !== "normal") {
    const badge = el("span", `badge badge-priority-${prio}`, prio);
    badge.dataset.icon = { urgent: "urgent", high: "bars", low: "bars-low" }[prio];
    top.append(badge);
  }
  card.append(top);
  card.append(el("h4", "task-title", task.title || "Untitled task"));

  if (task.description) {
    card.append(el("p", "task-desc", task.description));
  }

  const owner = task.owner !== null && task.owner !== undefined
    ? state.people.get(task.owner)
    : null;
  const meta = el("div", "task-meta");
  const ownerWrap = el("span", "task-owner");
  if (task.owner !== null && task.owner !== undefined) {
    const ownerName = owner ? owner.name || "member" : "unknown";
    ownerWrap.append(buildAvatar(ownerName, "sm", owner && owner.kind), el("span", "task-owner-name", ownerName));
  } else if (status !== "open") {
    ownerWrap.append(el("span", "task-owner-name is-empty", "Unassigned"));
  }
  if (ownerWrap.childNodes.length) meta.append(ownerWrap);
  if (task.ownerStale) {
    const idle = el("span", "badge badge-idle", "idle");
    idle.title = "No activity for 15+ min while holding claims";
    meta.append(idle);
  }

  const branch = typeof task.branch === "string" ? task.branch.trim() : "";
  if (branch) {
    const branchBtn = el("button", "branch-pill", branch);
    branchBtn.type = "button";
    branchBtn.dataset.icon = "repo";
    branchBtn.dataset.copyBranch = branch;
    branchBtn.title = `Copy branch ${branch}`;
    branchBtn.setAttribute("aria-label", `Copy branch ${branch}`);
    meta.append(branchBtn);
  }
  if (meta.childNodes.length) card.append(meta);

  // Recompute from the live board: a task event for a blocker does not re-send its dependents,
  // so the server's `ready` snapshot on this task can be stale. Missing blockers count as done.
  const blockers = (Array.isArray(task.blockedBy) ? task.blockedBy : []).filter((id) => {
    if (!Number.isInteger(id)) return false;
    const blocker = state.tasks.get(id);
    return Boolean(blocker && blocker.status !== "done");
  });
  const waiting = blockers.length > 0 && status !== "done";
  if (waiting) {
    const chip = el("div", "task-waiting");
    chip.dataset.icon = "clock";
    chip.append(document.createTextNode("Waiting on "));
    blockers.forEach((id) => {
      const ref = el("button", "task-ref", `#${id}`);
      ref.type = "button";
      ref.dataset.jumpTask = String(id);
      ref.title = `Go to task #${id}`;
      chip.append(ref);
    });
    card.append(chip);
  }

  const taskFiles = Array.isArray(task.files)
    ? task.files.filter((f) => typeof f === "string" && f.trim())
    : [];
  if (taskFiles.length) {
    const details = el("details", "task-files-details");
    details.dataset.taskFiles = key;
    if (state.openTaskFiles.has(key)) details.open = true;
    details.append(el("summary", null, `${taskFiles.length} file${taskFiles.length === 1 ? "" : "s"}`));
    const filesRow = el("div", "task-files");
    for (const rawFile of taskFiles) {
      const filePath = rawFile.trim();
      const pill = el("span", "file-pill", filePath);
      pill.title = filePath;
      filesRow.append(pill);
    }
    details.append(filesRow);
    card.append(details);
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
  const waitingTitle = `Waiting on ${blockers.map((id) => `#${id}`).join(", ")}`;
  const gatedTaskButton = (action, label) => {
    const button = taskButton(task, action, label);
    if (waiting) {
      button.disabled = true;
      button.title = waitingTitle;
    }
    return button;
  };

  if (status === "open") {
    actions.append(gatedTaskButton("claim", "Claim"));
  } else if (status === "claimed") {
    if (mine) {
      actions.append(gatedTaskButton("done", "Done"));
      actions.append(taskButton(task, "block", "Block"));
      actions.append(taskButton(task, "release", "Release"));
    } else if (isAdmin()) {
      const forceRelease = taskButton(task, "release", "Force release");
      forceRelease.className = `btn btn-small task-force-release ${task.ownerStale ? "btn-warn" : "btn-quiet"}`;
      if (task.ownerStale) forceRelease.title = "The owner looks idle. Release this task.";
      actions.append(forceRelease);
    }
  } else if (status === "blocked") {
    actions.append(gatedTaskButton("claim", "Claim"));
    if (mine) {
      actions.append(gatedTaskButton("done", "Done"));
      actions.append(taskButton(task, "release", "Release"));
    }
  } else if (status === "done") {
    actions.append(taskButton(task, "reopen", "Reopen"));
    const compareUrl = branch ? githubCompareUrl(state.room && state.room.repo, branch) : "";
    if (compareUrl) {
      const link = el("a", "btn btn-quiet btn-small task-branch-link", "View branch");
      link.href = compareUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      actions.append(link);
    }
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

  const editable = canEditTask(task);
  if (editable) {
    const editToggle = el(
      "button",
      "btn btn-quiet btn-small task-edit-toggle",
      state.editingTaskId === key ? "Close fields" : "Edit fields",
    );
    editToggle.type = "button";
    editToggle.dataset.taskEdit = key;
    editToggle.setAttribute("aria-expanded", state.editingTaskId === key ? "true" : "false");
    editToggle.setAttribute("aria-label", `${state.editingTaskId === key ? "Close" : "Edit"} fields for task #${task.id}`);
    actions.append(editToggle);
  }
  card.append(actions);

  if (editable && state.editingTaskId === key) card.append(buildTaskEditForm(task));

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

function buildTaskEditForm(task) {
  const key = String(task.id);
  const draft = state.taskEditDrafts.get(key);
  const form = el("form", "task-edit-form");
  form.dataset.taskId = key;

  const priority = el("select", "task-edit-priority");
  priority.dataset.taskEditField = "priority";
  priority.setAttribute("aria-label", `Priority for task #${task.id}`);
  const currentPriority = draft ? draft.priority : (task.priority || "normal");
  for (const value of ["normal", "high", "urgent", "low"]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    if (value === currentPriority) option.selected = true;
    priority.append(option);
  }

  const branch = el("input", "task-edit-branch mono");
  branch.type = "text";
  branch.maxLength = 120;
  branch.value = draft ? draft.branch : (typeof task.branch === "string" ? task.branch : "");
  branch.placeholder = "Branch (optional)";
  branch.autocomplete = "off";
  branch.spellcheck = false;
  branch.dataset.taskEditField = "branch";
  branch.setAttribute("aria-label", `Branch for task #${task.id}`);

  const files = el("input", "task-edit-files mono");
  files.type = "text";
  files.maxLength = 2000;
  files.value = draft
    ? draft.files
    : (Array.isArray(task.files) ? task.files.join(", ") : "");
  files.placeholder = "Files, comma separated";
  files.autocomplete = "off";
  files.spellcheck = false;
  files.dataset.taskEditField = "files";
  files.setAttribute("aria-label", `Files for task #${task.id}`);

  const blocked = el("input", "task-edit-blocked");
  blocked.type = "text";
  blocked.maxLength = 200;
  blocked.value = draft && typeof draft.blockedBy === "string"
    ? draft.blockedBy
    : (Array.isArray(task.blockedBy) ? task.blockedBy.join(", ") : "");
  blocked.placeholder = "Blocked by task numbers, e.g. 3, 5";
  blocked.autocomplete = "off";
  blocked.spellcheck = false;
  blocked.dataset.taskEditField = "blockedBy";
  blocked.setAttribute("aria-label", `Blocked by for task #${task.id}`);
  if (!canEditTaskBlockers(task)) {
    blocked.disabled = true;
    blocked.title = "Only the task creator or an admin can change dependencies";
  }

  const save = el("button", "btn btn-primary btn-small", "Save");
  save.type = "submit";
  const cancel = el("button", "btn btn-quiet btn-small", "Cancel");
  cancel.type = "button";
  cancel.dataset.taskEditCancel = key;
  const row = el("div", "task-edit-actions");
  row.append(save, cancel);
  form.append(priority, branch, files, blocked, row);
  return form;
}

function taskButton(task, action, label) {
  // Finishing your own work is the main action; claiming sits on every open card, so it stays calm.
  const primary = action === "done";
  const button = el("button", `btn btn-small ${primary ? "btn-primary" : "btn-secondary"}`, label);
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

function matchesTaskFilter(task) {
  if (state.boardFilter === "active" && task.status === "done") return false;
  if (state.boardFilter === "done" && task.status !== "done") return false;
  if (state.boardFilter === "mine" && (!state.me || task.owner !== state.me.id)) return false;

  const q = state.boardSearch.trim().toLowerCase();
  if (!q) return true;
  const owner = task.owner !== null && task.owner !== undefined ? state.people.get(task.owner) : null;
  const hay = [
    `#${task.id}`,
    task.title,
    task.description,
    task.branch,
    task.priority,
    owner && owner.name,
    ...(Array.isArray(task.files) ? task.files : []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function syncBoardFilterUI() {
  if (!boardFiltersEl) return;
  for (const btn of boardFiltersEl.querySelectorAll("button[data-board-filter]")) {
    const active = btn.dataset.boardFilter === state.boardFilter;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
  if (boardSearchInput && boardSearchInput.value !== state.boardSearch) {
    boardSearchInput.value = state.boardSearch;
  }
}

function renderTasks() {
  renderTaskBoard();
  renderOnboarding();
  renderTabBadges();
}

function renderTaskBoard() {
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
  let focusEdit = null;
  if (active && active.dataset && active.dataset.taskEditField) {
    const form = active.closest("form.task-edit-form");
    focusEdit = {
      taskId: form ? form.dataset.taskId : "",
      field: active.dataset.taskEditField,
      caret: typeof active.selectionStart === "number" ? active.selectionStart : null,
    };
  }

  const allTasks = [...state.tasks.values()].sort((a, b) => {
    const pa = PRIORITY_RANK[String(a.priority || "normal").toLowerCase()] ?? 2;
    const pb = PRIORITY_RANK[String(b.priority || "normal").toLowerCase()] ?? 2;
    if (pa !== pb) return pa - pb;
    return Number(b.id) - Number(a.id);
  });
  tasksCount.textContent = String(allTasks.length);
  taskGroups.replaceChildren();

  if (!allTasks.length) {
    taskGroups.hidden = true;
    boardEmpty.textContent = "";
    boardEmpty.append(
      document.createTextNode("No tasks yet. Add one, paste a plan, or let agents add them with "),
      el("code", null, "parley_plan"),
      document.createTextNode("."),
    );
    boardEmpty.hidden = !state.bootDone;
    return;
  }

  const tasks = allTasks.filter(matchesTaskFilter);
  if (!tasks.length) {
    taskGroups.hidden = true;
    boardEmpty.textContent = "No matching tasks.";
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
    if ((state.boardFilter === "done" && status !== "done")
      || (state.boardFilter === "active" && status === "done")) {
      continue;
    }
    if (!grouped[status].length) continue;
    const group = el("section", "task-group");
    group.dataset.status = status;
    const heading = el("h3", "task-group-title");
    heading.append(iconEl("group-dot", `st-${status}`));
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

  if (focusEdit && focusEdit.taskId) {
    const form = taskGroups.querySelector(
      `form.task-edit-form[data-task-id="${CSS.escape(focusEdit.taskId)}"]`,
    );
    const field = form
      ? form.querySelector(`[data-task-edit-field="${focusEdit.field}"]`)
      : null;
    if (field) {
      field.focus();
      if (focusEdit.caret !== null) {
        try {
          field.setSelectionRange(focusEdit.caret, focusEdit.caret);
        } catch {
          // Selects have no selection range.
        }
      }
    }
  }
}

function hasTask(taskId) {
  return state.tasks.has(taskId) || state.tasks.has(String(taskId));
}

function jumpToTask(taskId) {
  setTab("board");
  const key = String(taskId);
  let card = taskGroups.querySelector(`[data-task-card="${CSS.escape(key)}"]`);
  if (!card && hasTask(Number(taskId))) {
    state.boardFilter = "all";
    state.boardSearch = "";
    syncBoardFilterUI();
    renderTasks();
    card = taskGroups.querySelector(`[data-task-card="${CSS.escape(key)}"]`);
  }
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.remove("is-highlighted");
  void card.offsetWidth;
  card.classList.add("is-highlighted");
  clearTimeout(highlightTimers.get(card));
  highlightTimers.set(
    card,
    setTimeout(() => {
      card.classList.remove("is-highlighted");
      highlightTimers.delete(card);
    }, 1800),
  );
}

function findDecisionNoteInput(decisionId) {
  if (!decisionsBar) return null;
  for (const input of decisionsBar.querySelectorAll("input[data-decision-note-input]")) {
    if (input.dataset.decisionNoteInput === String(decisionId)) return input;
  }
  return null;
}

function renderDecisions() {
  if (!decisionsBar) return;
  const active = document.activeElement;
  let focusId = null;
  let focusCaret = null;
  if (active && active.dataset && active.dataset.decisionNoteInput !== undefined) {
    focusId = active.dataset.decisionNoteInput;
    try {
      focusCaret = active.selectionStart;
    } catch {
      focusCaret = null;
    }
  }

  // The 30-second refresh re-renders this bar: keep the Resolved list open if it was, and put
  // focus back on the same control (its summary or a decision button) instead of losing it.
  const previousResolved = decisionsBar.querySelector("details.decisions-resolved");
  if (previousResolved) state.resolvedDecisionsOpen = previousResolved.open;
  let focusSelector = null;
  if (focusId === null && active && decisionsBar.contains(active)) {
    if (active.matches("details.decisions-resolved > summary")) {
      focusSelector = "details.decisions-resolved > summary";
    } else if (active.dataset.cancelDecision !== undefined) {
      focusSelector = `[data-cancel-decision="${CSS.escape(active.dataset.cancelDecision)}"]`;
    } else if (active.dataset.decisionId !== undefined && active.dataset.decisionChoice !== undefined) {
      focusSelector = `[data-decision-id="${CSS.escape(active.dataset.decisionId)}"][data-decision-choice="${CSS.escape(active.dataset.decisionChoice)}"]`;
    }
  }

  const openDecisions = [...state.decisions.values()]
    .filter((d) => d && d.status === "open")
    .sort((a, b) => Number(a.id) - Number(b.id));
  const closedDecisions = [...state.decisions.values()]
    .filter((d) => d && d.status !== "open")
    .sort((a, b) => Number(b.id) - Number(a.id));

  decisionsBar.replaceChildren();
  if (!openDecisions.length && !closedDecisions.length) {
    decisionsBar.hidden = true;
    return;
  }

  decisionsBar.hidden = false;
  const fragment = document.createDocumentFragment();
  if (openDecisions.length) {
    const header = el("div", "decisions-head");
    header.append(el("span", "decisions-kicker", "Human approval needed"));
    header.append(el("span", "count", String(openDecisions.length)));
    fragment.append(header);
  }

  const list = el("div", "decisions-list");
  const admin = isAdmin();
  for (const decision of openDecisions) {
    const key = String(decision.id);
    const card = el("article", "decision-card");
    const top = el("div", "decision-top");
    top.append(el("span", "decision-id", `#${decision.id}`));
    const requesterId = decision.by ?? decision.from ?? decision.createdBy;
    const requester = requesterId !== null && requesterId !== undefined
      ? state.people.get(requesterId)
      : null;
    const requesterName = (requester && requester.name) || decision.requesterName || "member";
    top.append(el("span", "decision-by", `by ${requesterName}`));
    if (decision.createdAt || decision.ts) {
      top.append(el("time", "decision-time", formatTime(decision.createdAt || decision.ts)));
    }
    card.append(top);
    card.append(el("p", "decision-question", decision.question || "Decision requested"));
    if (decision.context) {
      card.append(el("p", "decision-context", decision.context));
    }

    const options = Array.isArray(decision.options) && decision.options.length
      ? decision.options
      : ["Approve", "Reject"];

    if (admin) {
      const controls = el("div", "decision-controls");
      const noteInput = el("input", "decision-note-input");
      noteInput.type = "text";
      noteInput.maxLength = 1000;
      noteInput.placeholder = "Optional note…";
      noteInput.value = state.decisionNoteDrafts.get(key) || "";
      noteInput.dataset.decisionNoteInput = key;
      noteInput.setAttribute("aria-label", `Note for decision #${decision.id}`);
      controls.append(noteInput);

      const btns = el("div", "decision-actions");
      options.forEach((opt, index) => {
        const btn = el(
          "button",
          `btn ${index === 0 ? "btn-primary" : "btn-secondary"} btn-small decision-option-btn`,
          opt,
        );
        btn.type = "button";
        btn.dataset.decisionId = key;
        btn.dataset.decisionChoice = String(opt);
        btns.append(btn);
      });
      const cancelBtn = el("button", "btn btn-quiet btn-small decision-cancel", "Cancel decision");
      cancelBtn.type = "button";
      cancelBtn.dataset.cancelDecision = key;
      cancelBtn.setAttribute("aria-label", `Cancel decision #${decision.id}`);
      btns.append(cancelBtn);
      controls.append(btns);
      card.append(controls);
    } else {
      const meta = el("div", "decision-readonly");
      const badges = el("div", "decision-options-readonly");
      for (const opt of options) {
        badges.append(el("span", "badge decision-option-badge", opt));
      }
      meta.append(badges);
      meta.append(el("span", "decision-waiting", "Waiting for host/admin approval"));
      card.append(meta);
    }

    list.append(card);
  }
  if (openDecisions.length) fragment.append(list);

  if (closedDecisions.length) {
    const details = el("details", "decisions-resolved");
    details.open = Boolean(state.resolvedDecisionsOpen);
    details.addEventListener("toggle", () => {
      state.resolvedDecisionsOpen = details.open;
    });
    details.append(el("summary", null, `Resolved (${closedDecisions.length})`));
    const ul = document.createElement("ul");
    for (const decision of closedDecisions) {
      const item = el("li", `decision-resolved-item${decision.status === "cancelled" ? " is-cancelled" : ""}`);
      item.append(el("span", "decision-resolved-question", decision.question || ""));
      item.append(el("span", "decision-resolved-choice",
        decision.status === "cancelled" ? "Cancelled" : (decision.choice || "Resolved")));
      item.append(el("p", "decision-resolved-note", decision.note || ""));
      const resolverId = decision.resolvedBy;
      const resolver = resolverId !== null && resolverId !== undefined
        ? state.people.get(resolverId)
        : null;
      const meta = [`#${decision.id}`, (resolver && resolver.name) || "host"];
      const when = formatTime(decision.resolvedAt);
      if (when) meta.push(when);
      item.append(el("span", "decision-resolved-meta", meta.join(" · ")));
      ul.append(item);
    }
    details.append(ul);
    fragment.append(details);
  }
  decisionsBar.append(fragment);

  if (focusSelector) {
    const target = decisionsBar.querySelector(focusSelector);
    if (target) target.focus({ preventScroll: true });
  }
  if (focusId !== null) {
    const input = findDecisionNoteInput(focusId);
    if (input) {
      input.focus();
      if (focusCaret !== null) {
        try {
          input.setSelectionRange(focusCaret, focusCaret);
        } catch {
          // Ignore selection errors.
        }
      }
    }
  }
}

async function resolveDecision(decisionId, choice, button) {
  if (!state.active || !isAdmin()) return;
  const key = String(decisionId);
  const note = (state.decisionNoteDrafts.get(key) || "").trim();
  if (button) button.disabled = true;
  try {
    const body = { choice };
    if (note) body.note = note;
    const data = await roomRequest(`/decisions/${encodeURIComponent(decisionId)}`, {
      method: "POST",
      body,
    });
    if (!state.active) return;
    if (data && data.decision && data.decision.id !== undefined) {
      state.decisions.set(data.decision.id, data.decision);
    } else {
      const existing = state.decisions.get(Number(decisionId)) || state.decisions.get(decisionId);
      if (existing) {
        state.decisions.set(existing.id, { ...existing, status: "resolved", choice, note });
      }
    }
    state.decisionNoteDrafts.delete(key);
    renderDecisions();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not resolve that decision."));
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

async function cancelDecision(decisionId, button) {
  if (!state.active || !isAdmin()) return;
  if (button) button.disabled = true;
  const key = String(decisionId);
  const note = (state.decisionNoteDrafts.get(key) || "").trim();
  try {
    const body = { action: "cancel" };
    if (note) body.note = note;
    const data = await roomRequest(`/decisions/${encodeURIComponent(decisionId)}`, {
      method: "POST",
      body,
    });
    if (!state.active) return;
    if (data && data.decision && data.decision.id !== undefined) {
      state.decisions.set(data.decision.id, data.decision);
    }
    state.decisionNoteDrafts.delete(key);
    renderDecisions();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not cancel that decision."));
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

function openDecisionDialog() {
  if (!decisionDialog || !state.active) return;
  setFormError(decisionError, "");
  if (!decisionOptions.value.trim()) decisionOptions.value = "Approve, Reject";
  if (!decisionDialog.open) decisionDialog.showModal();
  decisionQuestion.focus();
}

async function handleDecisionSubmit(event) {
  event.preventDefault();
  if (!state.active) return;
  const question = decisionQuestion.value.trim();
  const rawOptions = decisionOptions.value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const options = [...new Set(rawOptions)];
  const context = decisionContext.value.trim();

  if (!question) {
    setFormError(decisionError, "Add a decision question.");
    decisionQuestion.focus();
    return;
  }
  if (options.length < 2) {
    setFormError(decisionError, "Provide at least 2 distinct comma-separated options.");
    decisionOptions.focus();
    return;
  }

  setFormError(decisionError, "");
  const restore = withBusy(decisionSubmit, "Asking…");
  try {
    const body = { question, options };
    if (context) body.context = context;
    const data = await roomRequest("/decisions", { method: "POST", body });
    if (!state.active) return;
    if (data && data.decision && data.decision.id !== undefined) {
      state.decisions.set(data.decision.id, data.decision);
    }
    decisionForm.reset();
    decisionOptions.value = "Approve, Reject";
    closeDecisionDialog();
    renderDecisions();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    setFormError(decisionError, errorMessage(error, "Could not post that decision."));
  } finally {
    restore();
  }
}

function closePlanDialog() {
  if (planDialog && planDialog.open) planDialog.close();
}

function planCount(n) {
  return `${n} task${n === 1 ? "" : "s"}`;
}

function renderPlanPreview() {
  const parsed = parsePlan(planText.value);
  const { tasks, errors, skipped } = parsed;
  const over = tasks.length > MAX_PLAN_TASKS;
  const blank = !planText.value.trim();

  const bits = [];
  if (blank) bits.push("Nothing to preview yet.");
  else {
    bits.push(planCount(tasks.length));
    if (skipped) bits.push(`${skipped} skipped`);
    if (errors.length) bits.push(`${errors.length} error${errors.length === 1 ? "" : "s"}`);
  }
  planSummary.textContent = bits.join(" · ");

  planErrors.replaceChildren(...errors.map((e) => el("li", "", `Line ${e.line}: ${e.message}`)));
  if (over) planErrors.append(el("li", "", `A plan can have at most ${MAX_PLAN_TASKS} tasks.`));

  planList.replaceChildren(...tasks.map((task) => {
    const li = el("li", "plan-item");
    li.value = task.number;
    li.append(el("span", "plan-item-title", task.title));
    const chips = el("span", "plan-chips");
    if (task.priority && task.priority !== "normal") {
      chips.append(el("span", `badge badge-priority-${task.priority}`, task.priority));
    }
    if (task.after && task.after.length) chips.append(el("span", "badge", `after ${task.after.join(", ")}`));
    if (task.blockedBy && task.blockedBy.length) {
      chips.append(el("span", "badge", `waits on ${task.blockedBy.map((id) => `#${id}`).join(", ")}`));
    }
    if (task.files && task.files.length) {
      chips.append(el("span", "badge", `${task.files.length} file${task.files.length === 1 ? "" : "s"}`));
    }
    if (task.branch) chips.append(el("span", "badge plan-branch", task.branch));
    if (chips.childNodes.length) li.append(chips);
    return li;
  }));

  const ok = tasks.length > 0 && !errors.length && !over;
  planSubmit.disabled = !ok;
  planSubmit.textContent = tasks.length > 0 ? `Add ${planCount(tasks.length)}` : "Add tasks";
}

function openPlanDialog() {
  if (!planDialog || !state.active) return;
  setFormError(planError, "");
  renderPlanPreview();
  if (!planDialog.open) planDialog.showModal();
  planText.focus();
}

async function handlePlanSubmit(event) {
  event.preventDefault();
  if (!state.active || planSubmit.disabled) return;
  const parsed = parsePlan(planText.value);
  if (!parsed.tasks.length || parsed.errors.length || parsed.tasks.length > MAX_PLAN_TASKS) return;
  setFormError(planError, "");
  const restore = withBusy(planSubmit, "Adding…");
  let added = false;
  try {
    const data = await roomRequest("/plan", { method: "POST", body: planRequest(parsed) });
    if (!state.active) return;
    const tasks = (data && data.tasks) || [];
    for (const task of tasks) state.tasks.set(task.id, task);
    renderTasks();
    showConflictToast(data && data.conflicts);
    if (!(data && data.conflicts && data.conflicts.length)) showToast(`Added ${planCount(tasks.length)}`);
    added = true;
    planForm.reset();
    closePlanDialog();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    const item = error.data && error.data.item;
    const msg = errorMessage(error, "Could not add that plan.");
    setFormError(planError, item ? `Task ${item}: ${msg}` : msg);
  } finally {
    restore();
    if (added) renderPlanPreview();
  }
}

function buildFeedEmpty(filtered = false) {
  const empty = el("div", "feed-empty");
  if (filtered) {
    empty.append(el("strong", null, "No matching items"));
    empty.append(document.createTextNode("Clear the feed filter or search query to see everything."));
    return empty;
  }
  empty.append(el("strong", null, "Nothing here yet"));
  empty.append(
    document.createTextNode("Say hello below, or use Connect an agent to bring one in."),
  );
  return empty;
}

function buildFeedSkeleton() {
  const wrap = el("div", "feed-skeleton");
  wrap.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i += 1) {
    const row = el("div", "skeleton-row");
    row.append(el("span"), el("span"), el("span"));
    wrap.append(row);
  }
  return wrap;
}

function buildMessageItem(event, prev) {
  const member = event.from !== null && event.from !== undefined
    ? state.people.get(event.from)
    : null;
  const kind = member && member.kind === "agent" ? "agent" : "human";
  const name = (member && member.name) || "Unknown member";
  const toMe = Boolean(state.me && event.to === state.me.id && event.from !== state.me.id);
  const card = el("article", `feed-item message-card is-${kind}${toMe ? " is-to-me" : ""}`);
  const from = event.from !== null && event.from !== undefined ? String(event.from) : "";
  const stamp = Date.parse(event.ts) || 0;
  card.dataset.msgFrom = from;
  card.dataset.msgTs = String(stamp);
  const gutter = el("div", "msg-gutter");
  gutter.append(buildAvatar(name, "", kind));
  const gutterTime = el("time", "msg-gutter-time", formatTime(event.ts));
  gutterTime.setAttribute("aria-hidden", "true");
  gutter.append(gutterTime);
  const main = el("div", "msg-main");
  const head = el("div", "msg-head");
  head.append(el("span", "msg-name", name));
  if (kind === "agent") {
    head.append(el("span", "badge badge-agent", kind));
    if (member.client) head.append(el("span", "msg-client", member.client));
  } else {
    head.append(el("span", "sr-only", kind));
  }
  const mentioned = event.to !== null && event.to !== undefined;
  if (mentioned) {
    const target = state.people.get(event.to);
    const chip = el("span", "mention-chip", `@${(target && target.name) || "member"}`);
    chip.title = "Mention — visible to everyone";
    head.append(chip);
  }
  head.append(el("time", "msg-time", formatTime(event.ts)));
  main.append(head);
  const body = el("div", "msg-text");
  body.append(renderRichText(typeof event.text === "string" ? event.text : "", { hasTask }));
  main.append(body);
  card.append(gutter, main);
  if (stamp) card.title = formatTime(event.ts);

  if (
    prev
    && prev.classList.contains("message-card")
    && from
    && prev.dataset.msgFrom === from
    && !mentioned
    && stamp
    && Number(prev.dataset.msgTs) > 0
    && stamp - Number(prev.dataset.msgTs) >= 0
    && stamp - Number(prev.dataset.msgTs) < GROUP_WINDOW_MS
  ) {
    card.classList.add("is-grouped");
  }
  return card;
}

function buildSystemItem(event) {
  const known = new Set(["join", "status", "settings", "leave", "role", "files", "decision"]);
  const type = known.has(event.type) ? event.type : "misc";
  const row = el("div", `feed-item feed-event feed-${type}`);
  const icons = {
    join: "enter", leave: "leave", status: "bubble", settings: "sliders",
    files: "file", decision: "flag", role: "shield", misc: "dot",
  };
  row.append(iconEl("event-icon", icons[type]));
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
  } else if (event.type === "files" && event.auto && event.auto.reason === "inactive") {
    text.append(el("strong", null, name));
    const removed = Array.isArray(event.removed) ? event.removed : [];
    text.append(document.createTextNode(
      ` was inactive for over ${Number(event.auto.minutes) || "?"} min; file claims released: `,
    ));
    text.append(el("span", "event-status", removed.join(", ") || "none"));
  } else if (event.type === "files") {
    text.append(el("strong", null, name));
    if (event.by !== null && event.by !== undefined && event.by !== event.from) {
      const by = state.people.get(event.by);
      text.append(document.createTextNode(" (by "));
      text.append(el("strong", null, (by && by.name) || "an admin"));
      text.append(document.createTextNode(")"));
    }
    const rawPaths = Array.isArray(event.paths)
      ? event.paths
      : (Array.isArray(event.files) ? event.files : []);
    let added = Array.isArray(event.added) ? event.added : null;
    let removed = Array.isArray(event.removed) ? event.removed : null;
    if (!added && !removed) {
      // Older relays sent only the resulting claims; treat removals as the changed part.
      const paths = rawPaths.filter((f) => typeof f === "string" && f.trim());
      const isRemoval = event.action === "release" || event.action === "clear";
      added = isRemoval ? [] : paths;
      removed = isRemoval ? paths : [];
    }
    if (!added.length && !removed.length) {
      text.append(document.createTextNode(" updated file claims"));
    } else if (added.length && removed.length) {
      text.append(document.createTextNode(" updated file claims: "));
      text.append(el("span", "event-status", `+${added.join(", ")} · -${removed.join(", ")}`));
    } else if (removed.length) {
      text.append(document.createTextNode(" released files: "));
      text.append(el("span", "event-status", removed.join(", ")));
    } else {
      text.append(document.createTextNode(event.action === "set" ? " set active files: " : " claimed files: "));
      text.append(el("span", "event-status", added.join(", ")));
    }
    if (event.task !== null && event.task !== undefined) {
      text.append(document.createTextNode(` (task #${event.task})`));
    }
  } else if (event.type === "decision") {
    const decision = event.decision || {};
    const dId = decision.id !== undefined ? `#${decision.id}` : "";
    const action = event.action
      || (decision.status === "open" ? "opened" : decision.status || "opened");
    text.append(el("strong", null, name));
    if (action === "resolved" || action === "cancelled") {
      text.append(document.createTextNode(
        action === "resolved" ? ` resolved decision ${dId}` : ` cancelled decision ${dId}`,
      ));
      if (action === "resolved" && decision.choice) {
        text.append(document.createTextNode(": "));
        text.append(el("span", "event-status", decision.choice));
      }
      if (decision.question) {
        text.append(document.createTextNode(` (${decision.question})`));
      }
      const note = typeof decision.note === "string" ? decision.note.trim() : "";
      if (note) {
        text.append(document.createTextNode(" — note: "));
        text.append(el("span", "event-status", note));
      }
    } else {
      text.append(document.createTextNode(` asked for a decision ${dId}: `));
      text.append(el("span", "event-status", decision.question || ""));
    }
  } else if (event.type === "settings") {
    text.append(el("strong", null, name));
    const parts = [];
    if (typeof event.locked === "boolean") {
      parts.push(document.createTextNode(event.locked ? " locked the room" : " unlocked the room"));
    }
    if (typeof event.inviteRevoked === "string" && event.inviteRevoked) {
      parts.push(document.createTextNode(" revoked agent seat "));
      parts.push(el("span", "event-status", event.inviteRevoked));
    }
    if (typeof event.name === "string") {
      if (event.name.trim()) {
        parts.push(document.createTextNode(" renamed the room to "));
        parts.push(el("span", "event-status", event.name.trim()));
      } else {
        parts.push(document.createTextNode(" cleared the room name"));
      }
    }
    if ("repo" in event) {
      if (parts.length) parts.push(document.createTextNode(" and"));
      if (typeof event.repo === "string" && event.repo.trim()) {
        parts.push(document.createTextNode(" set the shared repo to "));
        parts.push(el("span", "event-status", repoLabel(event.repo)));
      } else {
        parts.push(document.createTextNode(" cleared the shared repo"));
      }
    }
    if (!parts.length) parts.push(document.createTextNode(" updated room settings"));
    for (const part of parts) text.append(part);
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
    done: "finished",
    blocked: "blocked",
    released: "released",
    reopened: "reopened",
  };
  const action = labels[event.action] || event.action || "updated";
  const wrap = el("div", "feed-item feed-event feed-task");
  const [icon, tone] = {
    claimed: ["st-claimed", "tone-blue"],
    done: ["st-done", "tone-green"],
    blocked: ["st-blocked", "tone-red"],
    released: ["undo", ""],
    reopened: ["undo", ""],
    created: ["plus", ""],
  }[event.action] || ["dot", ""];
  wrap.append(iconEl(`event-icon ${tone}`.trim(), icon));
  const text = el("span", "event-text");
  const auto = event.auto && event.auto.reason === "inactive" ? event.auto : null;
  if (auto) {
    text.append(document.createTextNode("Released "));
  } else {
    text.append(el("strong", null, (actor && actor.name) || "Someone"));
    text.append(document.createTextNode(` ${action} `));
  }
  const ref = el("button", "task-ref", `#${task.id}`);
  ref.type = "button";
  ref.dataset.jumpTask = String(task.id);
  text.append(ref);
  text.append(document.createTextNode(` ${task.title || "Untitled task"}`));
  if (auto) {
    const owner = state.people.get(auto.member);
    text.append(document.createTextNode(
      ` — ${(owner && owner.name) || "its owner"} was inactive for over ${Number(auto.minutes) || "?"} min`,
    ));
  }
  wrap.append(text);
  wrap.append(el("time", "event-time", formatTime(event.ts)));
  return wrap;
}

function buildFeedItem(event, prev) {
  if (!event) return null;
  if (event.type === "message") return buildMessageItem(event, prev);
  if (event.type === "join" || event.type === "status") return buildSystemItem(event);
  if (event.type === "task") return buildTaskFeedItem(event);
  return buildSystemItem(event);
}

function matchesFeedFilter(event) {
  if (!event) return false;
  if (state.feedFilter === "message" && event.type !== "message") return false;
  if (state.feedFilter === "task" && event.type !== "task") return false;
  if (state.feedFilter === "events" && (event.type === "message" || event.type === "task")) return false;

  const q = state.feedSearch.trim().toLowerCase();
  if (!q) return true;
  const sender = event.from !== null && event.from !== undefined ? state.people.get(event.from) : null;
  const target = event.to !== null && event.to !== undefined ? state.people.get(event.to) : null;
  const hay = [
    sender && sender.name,
    target && target.name,
    event.text,
    event.status,
    event.name,
    event.repo,
    event.inviteRevoked,
    event.task && event.task.title,
    event.task && event.task.description,
    event.task && `#${event.task.id}`,
    event.decision && event.decision.question,
    event.decision && event.decision.choice,
    event.decision && event.decision.note,
    event.decision && `#${event.decision.id}`,
    ...(Array.isArray(event.paths) ? event.paths : (Array.isArray(event.files) ? event.files : [])),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function updateJumpLatest() {
  if (!jumpLatestButton) return;
  if (state.belowCount <= 0) {
    jumpLatestButton.hidden = true;
    return;
  }
  jumpLatestButton.hidden = false;
  jumpLatestButton.textContent = state.belowCount === 1
    ? "Jump to latest (1 new)"
    : `Jump to latest (${state.belowCount} new)`;
}

function scrollFeedToLatest() {
  feedEl.scrollTop = feedEl.scrollHeight;
  state.belowCount = 0;
  updateJumpLatest();
}

function playAlertChime() {
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const now = audioCtx.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.09);
      gain.gain.setValueAtTime(0.001, now + idx * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.05, now + idx * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.28);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.09);
      osc.stop(now + idx * 0.09 + 0.3);
    });
  } catch {
    // Ignore blocked or unsupported Web Audio.
  }
}

function maybeAlertForEvent(event) {
  if (!state.alertsEnabled || !state.me || event.from === state.me.id) return;
  let title = "";
  let body = "";
  if (event.type === "message") {
    const myName = String(state.me.name || "").trim().toLowerCase();
    const mentionedById = event.to === state.me.id;
    const mentionedInText = Boolean(
      myName
      && typeof event.text === "string"
      && event.text.toLowerCase().includes(`@${myName}`),
    );
    if (mentionedById || mentionedInText) {
      const sender = state.people.get(event.from);
      title = `${(sender && sender.name) || "Member"} mentioned you in ${state.room?.name || state.code}`;
      body = typeof event.text === "string" ? event.text.slice(0, 140) : "";
    }
  } else if (event.type === "decision" && event.decision && event.decision.status === "open") {
    title = `Decision needed in ${state.room?.name || state.code}`;
    body = event.decision.question || "Approval requested";
  }
  if (!title) return;

  const now = Date.now();
  if (now - state.alertAt < ALERT_WINDOW_MS) {
    state.alertPending += 1;
    return;
  }
  if (state.alertPending) {
    const folded = state.alertPending;
    state.alertPending = 0;
    title = `${folded} new while you were away · ${title}`;
    if (!document.hidden) showToast(`${folded} new while you were away`);
  }
  state.alertAt = now;
  playAlertChime();
  if (document.hidden && "Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, { body });
    } catch {
      // Ignore notification errors.
    }
  }
}

function appendFeedEvent(event) {
  if (
    event
    && event.type === "message"
    && state.tab !== "feed"
    && narrowQuery.matches
    && (!state.me || event.from !== state.me.id)
  ) {
    state.tabUnread += 1;
    renderTabBadges();
  }
  renderOnboarding();
  if (!matchesFeedFilter(event)) return;
  const stick =
    feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 120;
  const empty = feedEl.querySelector(".feed-empty");
  if (empty) empty.remove();
  const item = buildFeedItem(event, feedEl.lastElementChild);
  if (!item) return;
  item.classList.add("is-new");
  feedEl.append(item);
  while (feedEl.children.length > MAX_FEED_ITEMS) {
    feedEl.firstElementChild.remove();
    if (feedEl.firstElementChild) feedEl.firstElementChild.classList.remove("is-grouped");
  }
  if (stick) {
    scrollFeedToLatest();
  } else {
    state.belowCount += 1;
    updateJumpLatest();
  }
}

function renderFeedFromLog() {
  feedEl.replaceChildren();
  const filtered = Boolean(state.feedFilter !== "all" || state.feedSearch.trim());
  const searched = Boolean(state.feedSearch.trim());
  const matches = state.log.filter(matchesFeedFilter);
  // A search starts at the first match; a plain filter keeps the latest tail.
  const matching = searched ? matches.slice(0, MAX_FEED_ITEMS) : matches.slice(-MAX_FEED_ITEMS);
  renderOnboarding();
  if (!matching.length && state.inRoom && !state.bootDone) {
    feedEl.append(buildFeedSkeleton());
    return;
  }
  if (!matching.length) {
    feedEl.append(buildFeedEmpty(filtered && state.log.length > 0));
    state.belowCount = 0;
    updateJumpLatest();
    return;
  }
  const fragment = document.createDocumentFragment();
  let prevItem = null;
  for (const event of matching) {
    const item = buildFeedItem(event, prevItem);
    if (item) {
      fragment.append(item);
      prevItem = item;
    }
  }
  feedEl.append(fragment);
  if (searched) {
    feedEl.scrollTop = 0;
    state.belowCount = 0;
    updateJumpLatest();
  } else {
    scrollFeedToLatest();
  }
}

function exportRoomMarkdown() {
  if (!state.inRoom) return;
  const lines = [];
  const roomTitle = (state.room && state.room.name) || state.code || "Parley Room";
  lines.push(`# ${roomTitle} (${state.code || ""})`);
  lines.push("");
  if (state.room && state.room.repo) lines.push(`- Repo: ${state.room.repo}`);
  lines.push(`- Exported: ${new Date().toISOString()}`);
  lines.push("");

  lines.push("## Members");
  const members = getSortedMembers().filter((m) => !isPendingMember(m));
  if (!members.length) {
    lines.push("- (none)");
  } else {
    for (const m of members) {
      const role = m.role && m.role !== "member" ? `, ${m.role}` : "";
      const client = m.client ? `, ${m.client}` : "";
      const status = m.status ? ` — ${m.status}` : "";
      const files = Array.isArray(m.files) && m.files.length ? ` [files: ${m.files.join(", ")}]` : "";
      lines.push(`- **${m.name || "member"}** (${m.kind || "human"}${role}${client})${status}${files}`);
    }
  }
  lines.push("");

  const decisions = [...state.decisions.values()].sort((a, b) => Number(a.id) - Number(b.id));
  if (decisions.length) {
    lines.push("## Decisions");
    for (const d of decisions) {
      let outcome = "Open";
      if (d.status === "resolved") {
        outcome = `Resolved: ${d.choice || ""}${d.note ? ` (${d.note})` : ""}`;
      } else if (d.status === "cancelled") {
        outcome = `Cancelled${d.note ? ` (${d.note})` : ""}`;
      }
      lines.push(`- #${d.id} [${outcome}] ${d.question || ""}`);
    }
    lines.push("");
  }

  lines.push("## Task board");
  const tasks = [...state.tasks.values()].sort((a, b) => Number(a.id) - Number(b.id));
  if (!tasks.length) {
    lines.push("- (none)");
  } else {
    for (const t of tasks) {
      const owner = t.owner !== null && t.owner !== undefined ? state.people.get(t.owner) : null;
      const ownerText = owner ? ` @${owner.name}` : "";
      const branchText = t.branch ? ` (${t.branch})` : "";
      const prioText = t.priority && t.priority !== "normal" ? ` [${t.priority}]` : "";
      lines.push(`- #${t.id} [${t.status}]${prioText}${ownerText}${branchText}: ${t.title || ""}`);
      if (t.description) lines.push(`  - ${t.description.replace(/\n/g, "\n  - ")}`);
    }
  }
  lines.push("");

  lines.push("## Feed");
  const firstSeq = state.log.length ? Number(state.log[0].seq) : 0;
  if (Number.isFinite(firstSeq) && firstSeq > 1) {
    lines.push(`History starts at event #${firstSeq} (older events were trimmed by the relay).`);
  }
  for (const ev of state.log) {
    const ts = formatTime(ev.ts) || "";
    const actor = ev.from !== null && ev.from !== undefined ? state.people.get(ev.from) : null;
    const actorName = (actor && actor.name) || (ev.member && ev.member.name) || "System";
    if (ev.type === "message") {
      const to = ev.to !== null && ev.to !== undefined ? state.people.get(ev.to) : null;
      const mention = to ? ` -> @${to.name}` : "";
      lines.push(`- [${ts}] **${actorName}**${mention}: ${ev.text || ""}`);
    } else if (ev.type === "task" && ev.task) {
      lines.push(`- [${ts}] Task #${ev.task.id} ${ev.action || "updated"} by ${actorName}: ${ev.task.title || ""}`);
    } else if (ev.type === "decision" && ev.decision) {
      const status = ev.action === "cancelled"
        ? "cancelled"
        : (ev.decision.status || ev.action || "open");
      const bits = [
        `- [${ts}] Decision #${ev.decision.id} (${status}) by ${actorName}: ${ev.decision.question || ""}`,
      ];
      if (ev.decision.choice) bits.push(`chose ${ev.decision.choice}`);
      if (ev.decision.note) bits.push(`note: ${ev.decision.note}`);
      lines.push(bits.join(" — "));
    } else {
      lines.push(`- [${ts}] ${actorName} · ${ev.type || "event"}`);
    }
  }

  const blob = new Blob([`${lines.join("\n")}\n`], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `parley-${state.code || "room"}.md`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rememberEvent(event) {
  state.log.push(event);
  if (state.log.length > MAX_LOG_EVENTS) state.log.splice(0, state.log.length - MAX_LOG_EVENTS);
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
    const joinedName = String(member.name || "").trim();
    const joinedLower = joinedName.toLowerCase();
    state.invites = state.invites.filter(
      (inv) => String(inv.name || "").trim().toLowerCase() !== joinedLower,
    );
    if (joinedLower && seatNameMatches(joinedLower)) {
      connectSeat.joined = true;
      seatHint.textContent = seatReadyHint();
    }
  } else if (event.type === "leave" && event.member && event.member.id) {
    // Their join may have aged out of the history: keep the name for the messages they left behind.
    if (!event.adminOnly && !state.people.has(event.member.id)) {
      state.people.set(event.member.id, { ...event.member });
    }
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
  } else if (event.type === "files" && event.from !== null && event.from !== undefined) {
    const files = Array.isArray(event.paths)
      ? event.paths
      : (Array.isArray(event.files)
        ? event.files
        : (event.member && Array.isArray(event.member.files) ? event.member.files : []));
    const existing = state.people.get(event.from);
    if (existing) {
      const updated = { ...existing, files };
      state.people.set(event.from, updated);
      if (state.members.has(event.from)) state.members.set(event.from, updated);
    }
    if (state.me && event.from === state.me.id) state.me = { ...state.me, files };
  } else if (event.type === "decision" && event.decision && event.decision.id !== undefined) {
    state.decisions.set(event.decision.id, event.decision);
    if (event.decision.status !== "open") {
      state.decisionNoteDrafts.delete(String(event.decision.id));
    }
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
    if ("name" in event) patch.name = typeof event.name === "string" ? event.name : "";
    if (typeof event.locked === "boolean") patch.locked = event.locked;
    state.room = {
      ...(state.room || {}),
      ...patch,
    };
    if ("name" in event && state.code) {
      saveRecentRoom(state.code, state.room.name);
    }
    if (typeof event.inviteRevoked === "string" && event.inviteRevoked) {
      const lower = event.inviteRevoked.trim().toLowerCase();
      state.invites = state.invites.filter((inv) => String(inv.name || "").trim().toLowerCase() !== lower);
      if (seatNameMatches(lower)) {
        dropConnectSeat("That key was revoked — generate a new one.");
      }
    }
  }

  if (
    render
    && document.hidden
    && state.inRoom
    && state.me
    && (event.type === "message" || event.type === "task" || event.type === "decision")
    && event.from !== state.me.id
  ) {
    state.unread += 1;
    renderTitle();
  }

  rememberEvent(event);
  if (!render) return;

  maybeAlertForEvent(event);

  if (event.type === "join") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
    renderActiveInvites();
  } else if (event.type === "leave") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
  } else if (event.type === "status" || event.type === "files") {
    renderMembers();
  } else if (event.type === "decision") {
    renderDecisions();
  } else if (event.type === "role") {
    renderMembers();
    renderMentionOptions();
    renderKnocks();
    if (state.me && event.member && event.member.id === state.me.id) {
      if (!isAdmin()) {
        state.invites = [];
        state.knocks.clear();
        renderKnocks();
        renderActiveInvites();
      }
      renderRoomHeader();
      renderDecisions();
      renderTasks();
      closeConnectDialog();
      if (isAdmin()) void refreshSnapshot(state.session);
    }
  } else if (event.type === "settings") {
    renderRoomHeader();
    if (typeof event.inviteRevoked === "string" && event.inviteRevoked) {
      renderActiveInvites();
    }
  } else if (event.type === "task") {
    renderTasks();
  }
  appendFeedEvent(event);
}

function applySnapshot(snapshot) {
  if (!snapshot) return;
  if (snapshot.room) {
    state.room = { ...state.room, ...snapshot.room, code: state.code };
    if (state.code) saveRecentRoom(state.code, state.room.name);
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

  const decisions = new Map();
  for (const decision of Array.isArray(snapshot.decisions) ? snapshot.decisions : []) {
    if (decision && decision.id !== undefined) decisions.set(decision.id, decision);
  }
  state.decisions = decisions;

  state.invites = Array.isArray(snapshot.invites) ? snapshot.invites : [];
  const admittedNames = new Set(
    [...members.values()].map((member) => String(member.name || "").trim().toLowerCase()),
  );
  state.invites = state.invites.filter(
    (invite) => !admittedNames.has(String(invite.name || "").trim().toLowerCase()),
  );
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
        noteSeen();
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
    renderDecisions();
    renderActiveInvites();
    syncConnectSeatState();
  } catch (error) {
    if (!isCurrent(session) || error.name === "AbortError") return;
    handleFatalRoomError(error);
  } finally {
    if (isCurrent(session)) state.snapshotBusy = false;
  }
}

// Catch up: remember the last seq seen per room and summarize what happened while away.
const CATCHUP_MIN_EVENTS = 10;
const CATCHUP_FALLBACK_EVENTS = 50;
const SEEN_WRITE_MS = 2000;
let seenTimer = null;
let seenWrittenAt = 0;
let catchupToken = 0;

function seenKey(code) {
  return `parley.seen.${code}`;
}

function readSeen(code) {
  const value = Number(readStore(seenKey(code)));
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function writeSeenNow() {
  if (seenTimer) {
    clearTimeout(seenTimer);
    seenTimer = null;
  }
  if (!state.inRoom || !state.code || !state.bootDone) return;
  if (state.lastSeq > readSeen(state.code)) writeStore(seenKey(state.code), String(state.lastSeq));
  seenWrittenAt = Date.now();
}

function noteSeen() {
  if (!state.bootDone || seenTimer) return;
  const wait = Math.max(0, SEEN_WRITE_MS - (Date.now() - seenWrittenAt));
  seenTimer = setTimeout(writeSeenNow, wait);
}

function hideCatchup() {
  catchupToken += 1;
  if (!catchupEl) return;
  catchupEl.hidden = true;
  catchupEl.replaceChildren();
}

function catchupTaskLine(task, extras) {
  const row = el("li", "catchup-item");
  const ref = el("button", "task-ref", `#${task.id}`);
  ref.type = "button";
  ref.dataset.catchupTask = String(task.id);
  row.append(ref, el("span", "catchup-title", task.title || ""));
  for (const extra of extras) {
    if (extra) row.append(el("span", "catchup-meta", extra));
  }
  if (task.branch) row.append(el("code", "catchup-branch", task.branch));
  return row;
}

function catchupSection(title, items, moreCount) {
  const more = Number(moreCount) || 0;
  if (!items.length && !more) return null;
  const section = el("section", "catchup-section");
  section.append(el("h4", null, title));
  const list = el("ul", "catchup-list");
  for (const item of items) list.append(item);
  section.append(list);
  if (more) section.append(el("p", "catchup-more", `+${more} more`));
  return section;
}

function renderCatchup(digest) {
  if (!catchupEl) return;
  const tasks = digest.tasks || {};
  const decisions = digest.decisions || {};
  const members = digest.members || {};
  const tmore = tasks.more || {};
  const dmore = decisions.more || {};
  const arr = (value) => (Array.isArray(value) ? value : []);
  const done = arr(tasks.done);
  const doneIds = new Set(done.map((t) => t.id));
  const claimed = arr(tasks.claimed).filter((t) => !doneIds.has(t.id));
  const created = arr(tasks.created);
  const reopened = arr(tasks.reopened);
  const blocked = arr(tasks.blocked);
  const released = arr(tasks.released);
  const opened = arr(decisions.opened);
  const resolved = arr(decisions.resolved);
  const cancelled = arr(decisions.cancelled);
  const joined = arr(members.joined);
  const left = arr(members.left);

  catchupEl.replaceChildren();
  const head = el("div", "catchup-head");
  const heading = el("h3", null, "While you were away");
  heading.id = "catchup-heading";
  head.append(heading);
  const close = el("button", "btn btn-quiet btn-small catchup-close", "Dismiss");
  close.type = "button";
  close.dataset.catchupClose = "1";
  head.append(close);
  catchupEl.append(head);
  catchupEl.append(
    el("p", "catchup-summary", formatCatchupSummary(digest)),
  );
  if (digest.truncated) catchupEl.append(el("p", "catchup-more", "Older history was trimmed."));

  const sections = [];
  sections.push(
    catchupSection("Done", done.map((t) => catchupTaskLine(t, [t.owner])), tmore.done),
  );
  sections.push(
    catchupSection("In progress", claimed.map((t) => catchupTaskLine(t, [t.owner])), tmore.claimed),
  );
  sections.push(
    catchupSection("New tasks", created.map((t) => catchupTaskLine(t, [])), tmore.created),
  );
  sections.push(
    catchupSection(
      "Reopened",
      reopened.map((t) => catchupTaskLine(t, [])),
      tmore.reopened,
    ),
  );
  sections.push(
    catchupSection(
      "Blocked",
      blocked.map((t) => catchupTaskLine(t, [t.owner])),
      tmore.blocked,
    ),
  );
  sections.push(
    catchupSection(
      "Released, open again",
      released.map((t) => catchupTaskLine(t, [t.from])),
      tmore.released,
    ),
  );
  const decisionRows = [];
  for (const d of opened) {
    const row = el("li", "catchup-item");
    row.append(el("span", "catchup-title", d.question || ""));
    const btn = el("button", "btn btn-secondary btn-small", "Resolve");
    btn.type = "button";
    btn.dataset.catchupResolve = String(d.id);
    row.append(btn);
    decisionRows.push(row);
  }
  for (const d of resolved) {
    const row = el("li", "catchup-item");
    row.append(el("span", "catchup-title", d.question || ""));
    row.append(el("span", "catchup-meta", `\u2192 ${d.choice ?? ""}`));
    decisionRows.push(row);
  }
  for (const d of cancelled) {
    const row = el("li", "catchup-item");
    row.append(el("span", "catchup-title", d.question || ""));
    row.append(el("span", "catchup-meta", "Cancelled"));
    decisionRows.push(row);
  }
  sections.push(
    catchupSection(
      "Decisions",
      decisionRows,
      (Number(dmore.opened) || 0) + (Number(dmore.resolved) || 0) + (Number(dmore.cancelled) || 0),
    ),
  );
  const peopleRows = [];
  if (joined.length) peopleRows.push(el("li", "catchup-item", `Joined: ${joined.join(", ")}`));
  if (left.length) peopleRows.push(el("li", "catchup-item", `Left: ${left.join(", ")}`));
  const pmore = members.more ? Object.values(members.more).reduce((n, v) => n + (Number(v) || 0), 0) : 0;
  sections.push(catchupSection("People", peopleRows, pmore));
  for (const section of sections) if (section) catchupEl.append(section);
  const mentions = Number(digest.mentionsOfYou) || 0;
  if (mentions > 0) catchupEl.append(el("p", "catchup-mentions", `@ you \u00d7${mentions}`));
  catchupEl.hidden = false;
}

async function openCatchup(since) {
  if (!catchupEl || !state.inRoom || !state.token) return;
  const session = state.session;
  const ticket = ++catchupToken;
  try {
    const digest = await roomRequest(`/digest?since=${Math.max(0, Math.floor(since))}`);
    if (!isCurrent(session) || ticket !== catchupToken) return;
    renderCatchup(digest || {});
    catchupEl.scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (!isCurrent(session) || error.name === "AbortError") return;
    showToast(errorMessage(error, "Could not load the catch-up summary."));
  }
}

function handleCatchupClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("button[data-catchup-close]")) {
    hideCatchup();
    return;
  }
  const task = target.closest("button[data-catchup-task]");
  if (task) {
    jumpToTask(task.dataset.catchupTask);
    return;
  }
  if (target.closest("button[data-catchup-resolve]") && decisionsBar) {
    decisionsBar.scrollIntoView({ behavior: "smooth", block: "center" });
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
  state.bootDone = true;
  renderMembers();
  renderKnocks();
  renderMentionOptions();
  renderTasks();
  renderDecisions();
  renderActiveInvites();
  renderFeedFromLog();
  setConnection(hadError ? "retrying" : "live");
  if (!hadError && state.seenAtEnter > 0 && state.lastSeq - state.seenAtEnter >= CATCHUP_MIN_EVENTS) {
    void openCatchup(state.seenAtEnter);
  }
  writeSeenNow();
  void pollLoop(session);
  state.snapshotTimer = setInterval(() => {
    void refreshSnapshot(session);
  }, SNAPSHOT_INTERVAL_MS);
}

function leaveRoom() {
  writeSeenNow();
  state.bootDone = false;
  hideCatchup();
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
  closeDecisionDialog();
  closeShortcutsDialog();
  closeAdminDialogs();
  closeMentionAc();
  connectSeat = null;
  if (seatSnippetName) {
    seatSnippetName.hidden = true;
    seatSnippetName.textContent = "";
  }
  clearSetupSnippets();
  setFormError(connectError, "");
  setFormError(seatError, "");
  repoForm.hidden = true;
  repoEdit.hidden = false;
  repoClear.hidden = true;
  setFormError(repoError, "");
  if (roomNameForm) roomNameForm.hidden = true;
  if (roomNameEdit) roomNameEdit.hidden = true;
  if (roomNameEl) roomNameEl.hidden = false;
  if (roomNameError) setFormError(roomNameError, "");
  document.body.classList.remove("in-room");
  state.snapshotBusy = false;
  state.sending = false;
  state.unread = 0;
  state.belowCount = 0;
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
  state.decisions = new Map();
  state.invites = [];
  state.log = [];
  state.lastSeq = 0;
  state.expandedTasks = new Set();
  state.editingTaskId = null;
  state.taskEditDrafts = new Map();
  state.notingTaskId = null;
  state.noteDrafts = new Map();
  state.decisionNoteDrafts = new Map();
  state.alertAt = 0;
  state.alertPending = 0;
  state.feedFilter = "all";
  state.feedSearch = "";
  state.boardFilter = "all";
  state.boardSearch = "";
  if (feedSearchInput) feedSearchInput.value = "";
  if (boardSearchInput) boardSearchInput.value = "";
  syncFeedFilterUI();
  syncBoardFilterUI();
  updateJumpLatest();
  if (collisionsBanner) {
    collisionsBanner.hidden = true;
    collisionsBanner.replaceChildren();
  }
  if (decisionsBar) {
    decisionsBar.hidden = true;
    decisionsBar.replaceChildren();
  }
  if (activeInvitesSection) {
    activeInvitesSection.hidden = true;
    activeInvitesList.replaceChildren();
  }
  formPark.append(statusForm, myFilesForm);
  statusInput.value = "";
  statusClear.hidden = true;
  if (myFilesInput) myFilesInput.value = "";
  state.editingStatus = false;
  state.focusStatus = false;
  state.focusFiles = false;
  state.openFiles = new Set();
  state.openTaskFiles = new Set();
  state.tabUnread = 0;
  setTab("feed");
  setMenuOpen(false);
  setTaskFormOpen(false);
  headerAvatars.replaceChildren();
  onboardingEl.hidden = true;
  onboardingEl.dataset.sig = "";
  onboardingSteps.replaceChildren();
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
  state.decisions = new Map();
  state.invites = [];
  state.log = [];
  state.lastSeq = 0;
  state.bootDone = false;
  state.seenAtEnter = readSeen(roomCode);
  hideCatchup();
  state.snapshotBusy = false;

  writeStore(tokenKey(roomCode), data.token);
  writeStore(nameKey(roomCode), member.name || "Host");
  writeStore("parley.name", member.name || "Host");
  saveRecentRoom(roomCode, state.room.name);

  joinCode.value = roomCode;
  joinName.value = member.name || joinName.value;
  setLandingNotice("");
  setFormError(createError, "");
  setFormError(joinError, "");
  setFormError(taskError, "");
  taskForm.reset();
  setTaskFormOpen(false);
  messageEl.value = "";
  autosizeMessage();

  renderRoomHeader();
  connectSeat = null;
  updateSetup();
  renderMembers();
  renderKnocks();
  renderTasks();
  renderDecisions();
  renderActiveInvites();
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
    if (error.status === 401 || error.status === 404) removeRecentRoom(code);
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

async function saveRoomName(name, button) {
  setFormError(roomNameError, "");
  const save = withBusy(button, "Saving…");
  try {
    const data = await roomRequest("/settings", { method: "POST", body: { name } });
    if (!state.active) return false;
    const room = data && data.room ? data.room : {};
    const saved = typeof room.name === "string" ? room.name : name;
    state.room = {
      ...(state.room || {}),
      ...room,
      code: state.code,
      name: saved,
    };
    saveRecentRoom(state.code, saved);
    setRoomNameEditing(false);
    renderRoomHeader();
    return true;
  } catch (error) {
    if (!state.active || error.name === "AbortError") return false;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return false;
    }
    setFormError(roomNameError, errorMessage(error, "Could not rename the room."));
    return false;
  } finally {
    save();
  }
}

async function handleRoomNameSubmit(event) {
  event.preventDefault();
  if (!state.active || !isOwner()) return;
  const name = roomNameInput.value.trim();
  if (!name) {
    setFormError(roomNameError, "Add a room name.");
    roomNameInput.focus();
    return;
  }
  await saveRoomName(name, roomNameForm.querySelector('button[type="submit"]'));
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
    return true;
  } catch (error) {
    if (!state.active || error.name === "AbortError") return false;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return false;
    }
    showToast(errorMessage(error, "Could not save your status."));
    return false;
  } finally {
    restore();
  }
}

async function handleStatusSubmit(event) {
  event.preventDefault();
  if (!state.active || !state.me) return;
  if (statusInput.value.trim() === (state.me.status || "").trim()) {
    stopStatusEdit();
    return;
  }
  const saved = await saveStatus(
    statusInput.value.trim(),
    statusForm.querySelector('button[type="submit"]'),
  );
  if (saved) stopStatusEdit();
}

async function handleStatusClear() {
  if (!state.active || !state.me) return;
  if (!state.me.status) return;
  const saved = await saveStatus("", statusClear);
  if (saved) stopStatusEdit();
}

async function saveMyFiles(value, button) {
  if (!state.active || !state.me) return;
  const paths = splitFileList(value);
  const clear = !paths.length;
  if (clear && !(Array.isArray(state.me.files) && state.me.files.length)) return;
  const restore = withBusy(button, "Saving…");
  try {
    const body = clear ? { action: "clear" } : { action: "set", paths };
    const data = await roomRequest("/files", { method: "POST", body });
    if (!state.active) return;
    const member = data && data.member ? data.member : null;
    const files = member && Array.isArray(member.files)
      ? member.files
      : (Array.isArray(data && data.files) ? data.files : []);
    state.me = { ...state.me, files };
    const existing = state.people.get(state.me.id) || state.me;
    const updated = { ...existing, ...(member || {}), files };
    state.people.set(state.me.id, updated);
    if (state.members.has(state.me.id)) state.members.set(state.me.id, updated);
    showConflictToast(data && data.conflicts);
    renderMembers();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not save your file claims."));
  } finally {
    restore();
  }
}

async function clearMemberFiles(memberId, button) {
  if (!state.active || !isAdmin()) return;
  button.disabled = true;
  try {
    const data = await roomRequest("/files", {
      method: "POST",
      body: { action: "clear", member: String(memberId) },
    });
    if (!state.active) return;
    const member = data && data.member ? data.member : null;
    if (member && member.id !== undefined) {
      state.people.set(member.id, member);
      state.members.set(member.id, member);
    } else {
      let existing = state.members.get(memberId);
      if (!existing) {
        for (const candidate of state.members.values()) {
          if (String(candidate.id) === String(memberId)) {
            existing = candidate;
            break;
          }
        }
      }
      if (existing) {
        const updated = { ...existing, files: [] };
        state.people.set(updated.id, updated);
        state.members.set(updated.id, updated);
      }
    }
    renderMembers();
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not clear those file claims."));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function handleTaskSubmit(event) {
  event.preventDefault();
  if (!state.active) return;

  const title = taskTitle.value.trim();
  const description = taskDesc.value.trim();
  const priority = taskPriority ? taskPriority.value : "normal";
  const branch = taskBranch ? taskBranch.value.trim() : "";
  const files = splitFileList(taskFilesInput ? taskFilesInput.value : "");
  if (!title) {
    setFormError(taskError, "A task needs a title.");
    taskTitle.focus();
    return;
  }
  const parsedBlocked = parseTaskNumbers(taskBlocked ? taskBlocked.value : "");
  if (parsedBlocked.error) {
    setFormError(taskError, parsedBlocked.error);
    if (taskBlocked) taskBlocked.focus();
    return;
  }
  const blockedBy = parsedBlocked.ids;

  setFormError(taskError, "");
  taskTitle.disabled = true;
  taskDesc.disabled = true;
  if (taskPriority) taskPriority.disabled = true;
  if (taskBranch) taskBranch.disabled = true;
  if (taskFilesInput) taskFilesInput.disabled = true;
  if (taskBlocked) taskBlocked.disabled = true;
  const restore = withBusy(taskForm.querySelector('button[type="submit"]'), "Adding…");
  try {
    const body = { title };
    if (description) body.description = description;
    if (priority) body.priority = priority;
    if (branch) body.branch = branch;
    if (files.length) body.files = files;
    if (blockedBy.length) body.blockedBy = blockedBy;
    const data = await roomRequest("/tasks", { method: "POST", body });
    if (!state.active) return;
    if (data && data.task) state.tasks.set(data.task.id, data.task);
    showConflictToast(data && data.conflicts);
    taskForm.reset();
    setTaskFormOpen(false);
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
    if (taskPriority) taskPriority.disabled = false;
    if (taskBranch) taskBranch.disabled = false;
    if (taskFilesInput) taskFilesInput.disabled = false;
    if (taskBlocked) taskBlocked.disabled = false;
    restore();
    if (state.active) (taskForm.hidden ? newTaskToggle : taskTitle).focus();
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
    showConflictToast(data && data.conflicts);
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
    if (error.status === 409 && error.data && error.data.error === "blocked_by_open_tasks") {
      const ids = Array.isArray(error.data.blockers) ? error.data.blockers : [];
      showToast(
        ids.length
          ? `Waiting on ${ids.map((id) => `#${id}`).join(", ")} first`
          : "Waiting on other tasks first",
      );
      return;
    }
    showToast(errorMessage(error, "Could not update that task."));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function submitTaskEdit(form) {
  if (!state.active) return;
  const taskId = form.dataset.taskId;
  if (!taskId) return;
  const prioritySelect = form.querySelector("select.task-edit-priority");
  const branchInput = form.querySelector("input.task-edit-branch");
  const filesInput = form.querySelector("input.task-edit-files");
  const body = {
    action: "update",
    priority: prioritySelect ? prioritySelect.value : "normal",
    branch: branchInput ? branchInput.value.trim() : "",
    files: splitFileList(filesInput ? filesInput.value : ""),
  };
  const blockedInput = form.querySelector("input.task-edit-blocked");
  const existing = state.tasks.get(Number(taskId)) || state.tasks.get(taskId);
  if (canEditTaskBlockers(existing)) {
    const hadBlockers = Boolean(existing && Array.isArray(existing.blockedBy) && existing.blockedBy.length);
    const parsedBlocked = parseTaskNumbers(blockedInput ? blockedInput.value : "", taskId);
    if (parsedBlocked.error) {
      showToast(parsedBlocked.error);
      if (blockedInput) blockedInput.focus();
      return;
    }
    if (parsedBlocked.ids.length || hadBlockers) body.blockedBy = parsedBlocked.ids;
  }
  const restore = withBusy(form.querySelector('button[type="submit"]'), "Saving…");
  try {
    const data = await roomRequest(`/tasks/${encodeURIComponent(taskId)}`, {
      method: "POST",
      body,
    });
    if (!state.active) return;
    if (data && data.task) state.tasks.set(data.task.id, data.task);
    showConflictToast(data && data.conflicts);
    state.taskEditDrafts.delete(String(taskId));
    state.editingTaskId = null;
    renderTasks();
    focusTaskAction(taskId);
  } catch (error) {
    if (!state.active || error.name === "AbortError") return;
    if (error.status === 401) {
      handleAuthLoss("Your session expired. Join this room again.");
      return;
    }
    showToast(errorMessage(error, "Could not update that task."));
  } finally {
    restore();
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

function syncFeedFilterUI() {
  if (!feedFiltersEl) return;
  for (const btn of feedFiltersEl.querySelectorAll("button[data-feed-filter]")) {
    const active = btn.dataset.feedFilter === state.feedFilter;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
  if (feedSearchInput && feedSearchInput.value !== state.feedSearch) {
    feedSearchInput.value = state.feedSearch;
  }
}

function closeMentionAc() {
  if (!mentionAc) return;
  mentionAc.hidden = true;
  mentionAc.removeAttribute("aria-activedescendant");
  mentionAc.replaceChildren();
  state.mentionMatches = [];
  state.mentionIndex = 0;
  state.mentionRange = null;
  messageEl.setAttribute("aria-expanded", "false");
  messageEl.removeAttribute("aria-activedescendant");
}

function renderMentionAc() {
  if (!mentionAc) return;
  if (!state.mentionMatches.length) {
    closeMentionAc();
    return;
  }
  mentionAc.hidden = false;
  const fragment = document.createDocumentFragment();
  state.mentionMatches.forEach((member, index) => {
    const item = el("li", `mention-ac-item${index === state.mentionIndex ? " is-active" : ""}`);
    item.id = `mention-ac-opt-${index}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", index === state.mentionIndex ? "true" : "false");
    item.dataset.mentionIndex = String(index);
    const kind = member.kind === "agent" ? "agent" : "human";
    item.append(buildAvatar(member.name, "sm", kind));
    item.append(el("span", "mention-ac-name", `@${member.name || "member"}`));
    item.append(el("span", kind === "agent" ? "badge badge-agent" : "sr-only", kind));
    if (member.client) item.append(el("span", "mention-ac-client", member.client));
    fragment.append(item);
  });
  mentionAc.replaceChildren(fragment);

  const activeItem = mentionAc.children[state.mentionIndex];
  if (activeItem) {
    mentionAc.setAttribute("aria-activedescendant", activeItem.id);
    messageEl.setAttribute("aria-activedescendant", activeItem.id);
    messageEl.setAttribute("aria-expanded", "true");
    const listRect = mentionAc.getBoundingClientRect();
    const itemRect = activeItem.getBoundingClientRect();
    if (itemRect.top < listRect.top) mentionAc.scrollTop -= listRect.top - itemRect.top;
    else if (itemRect.bottom > listRect.bottom) {
      mentionAc.scrollTop += itemRect.bottom - listRect.bottom;
    }
  }
}

function updateMentionAc() {
  if (!mentionAc || !state.active) return;
  const caret = messageEl.selectionStart;
  if (typeof caret !== "number" || messageEl.selectionEnd !== caret) {
    closeMentionAc();
    return;
  }
  const before = messageEl.value.slice(0, caret);
  const match = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!match) {
    closeMentionAc();
    return;
  }
  const atStart = match.index + match[1].length;
  const query = match[2].toLowerCase();
  const candidates = getSortedMembers()
    .filter((m) => !isPendingMember(m) && (!state.me || m.id !== state.me.id))
    .filter((m) => {
      const name = String(m.name || "").toLowerCase();
      return !query || name.includes(query);
    })
    .sort((a, b) => {
      const aStarts = String(a.name || "").toLowerCase().startsWith(query) ? 0 : 1;
      const bStarts = String(b.name || "").toLowerCase().startsWith(query) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return String(a.name || "").localeCompare(String(b.name || ""));
    })
    .slice(0, 8);

  if (!candidates.length) {
    closeMentionAc();
    return;
  }
  state.mentionMatches = candidates;
  state.mentionIndex = 0;
  state.mentionRange = { start: atStart, end: caret };
  renderMentionAc();
}

function applyMentionChoice(index) {
  const member = state.mentionMatches[index];
  const range = state.mentionRange;
  if (!member || !range) {
    closeMentionAc();
    return;
  }
  mentionSelect.value = member.id;
  const val = messageEl.value;
  const before = val.slice(0, range.start);
  const after = val.slice(range.end);
  const next = `${before}${after}`;
  messageEl.value = next;
  const nextCaret = before.length;
  try {
    messageEl.setSelectionRange(nextCaret, nextCaret);
  } catch {
    // Ignore selection errors.
  }
  autosizeMessage();
  closeMentionAc();
  messageEl.focus();
}

function toggleShortcutsDialog() {
  if (!shortcutsDialog) return;
  if (shortcutsDialog.open) shortcutsDialog.close();
  else shortcutsDialog.showModal();
}

function isEditableElement(target) {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(target.isContentEditable);
}

function bindEvents() {
  createForm.addEventListener("submit", handleCreate);
  joinForm.addEventListener("submit", handleJoin);
  composer.addEventListener("submit", handleComposerSubmit);
  taskForm.addEventListener("submit", handleTaskSubmit);
  repoForm.addEventListener("submit", handleRepoSubmit);
  statusForm.addEventListener("submit", handleStatusSubmit);
  if (roomNameForm) roomNameForm.addEventListener("submit", handleRoomNameSubmit);
  if (decisionForm) decisionForm.addEventListener("submit", handleDecisionSubmit);

  if (recentRoomsList) {
    recentRoomsList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const forgetBtn = target.closest("button[data-recent-forget]");
      if (forgetBtn) {
        removeRecentRoom(forgetBtn.dataset.recentForget);
        return;
      }
      const enterBtn = target.closest("button[data-recent-enter]");
      if (!enterBtn) return;
      const code = normalizeCode(enterBtn.dataset.recentEnter);
      if (!code) return;
      const token = readStore(tokenKey(code));
      const claim = readStore(claimKey(code));
      const name = readStore(nameKey(code)) || readStore("parley.name");
      joinCode.value = code;
      if (name && !joinName.value) joinName.value = name;
      if (claim && !token) {
        setRoomUrl(code);
        void restoreClaim(code, claim, name || "Host");
      } else if (token && name) {
        setRoomUrl(code);
        void restoreSession(code, token, name);
      } else {
        setLandingNotice(`Enter your name to join ${code}.`);
        if (joinName.value) joinForm.querySelector('button[type="submit"]').focus();
        else joinName.focus();
      }
    });
  }

  if (roomNameEdit) roomNameEdit.addEventListener("click", () => setRoomNameEditing(true));
  if (roomNameCancel) roomNameCancel.addEventListener("click", () => setRoomNameEditing(false));
  if (roomNameInput) roomNameInput.addEventListener("input", () => setFormError(roomNameError, ""));

  repoEdit.addEventListener("click", () => setRepoEditing(true));
  repoCancel.addEventListener("click", () => setRepoEditing(false));
  repoClear.addEventListener("click", () => {
    void handleRepoClear();
  });
  repoInput.addEventListener("input", () => setFormError(repoError, ""));

  newTaskToggle.addEventListener("click", () => setTaskFormOpen(taskForm.hidden));
  taskCancel.addEventListener("click", () => {
    setTaskFormOpen(false);
    newTaskToggle.focus();
  });
  menuToggle.addEventListener("click", () => setMenuOpen(roomMenu.hidden));
  roomMenu.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest("button.menu-item")) setMenuOpen(false);
  });
  document.addEventListener("click", (event) => {
    if (roomMenu.hidden) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(".menu-wrap")) setMenuOpen(false);
  });
  tabbar.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button[data-tab]");
    if (button) setTab(button.dataset.tab);
  });
  onboardingSteps.addEventListener("click", handleOnboardingClick);
  roomNameEl.addEventListener("click", () => {
    if (isOwner()) setRoomNameEditing(true);
  });
  taskGroups.addEventListener(
    "toggle",
    (event) => {
      const details = event.target;
      if (!(details instanceof HTMLElement) || details.dataset.taskFiles === undefined) return;
      if (details.open) state.openTaskFiles.add(details.dataset.taskFiles);
      else state.openTaskFiles.delete(details.dataset.taskFiles);
    },
    true,
  );

  statusClear.addEventListener("click", () => {
    void handleStatusClear();
  });

  if (myFilesForm) {
    myFilesForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveMyFiles(myFilesInput ? myFilesInput.value : "", myFilesForm.querySelector('button[type="submit"]'));
    });
  }
  if (myFilesClear) {
    myFilesClear.addEventListener("click", () => {
      myFilesInput.value = "";
      void saveMyFiles("", myFilesClear);
    });
  }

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

  messageEl.addEventListener("input", () => {
    autosizeMessage();
    updateMentionAc();
  });
  messageEl.addEventListener("click", updateMentionAc);
  messageEl.addEventListener("blur", () => {
    closeMentionAc();
  });
  messageEl.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (mentionAc && !mentionAc.hidden && state.mentionMatches.length) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        state.mentionIndex = (state.mentionIndex + 1) % state.mentionMatches.length;
        renderMentionAc();
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        state.mentionIndex =
          (state.mentionIndex - 1 + state.mentionMatches.length) % state.mentionMatches.length;
        renderMentionAc();
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        applyMentionChoice(state.mentionIndex);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeMentionAc();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });

  if (mentionAc) {
    mentionAc.addEventListener("mousedown", (event) => {
      event.preventDefault();
      const target = event.target;
      if (!(target instanceof Element)) return;
      const item = target.closest("li[data-mention-index]");
      if (!item) return;
      applyMentionChoice(Number(item.dataset.mentionIndex));
    });
  }

  if (feedFiltersEl) {
    feedFiltersEl.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest("button[data-feed-filter]");
      if (!btn) return;
      state.feedFilter = btn.dataset.feedFilter || "all";
      syncFeedFilterUI();
      renderFeedFromLog();
    });
  }
  if (feedSearchInput) {
    feedSearchInput.addEventListener("input", () => {
      state.feedSearch = feedSearchInput.value;
      renderFeedFromLog();
    });
  }
  if (exportMdButton) {
    exportMdButton.addEventListener("click", exportRoomMarkdown);
  }
  if (alertsToggleButton) {
    alertsToggleButton.addEventListener("click", () => {
      state.alertsEnabled = !state.alertsEnabled;
      writeStore(ALERTS_KEY, state.alertsEnabled ? "1" : "0");
      syncAlertsButton();
      if (state.alertsEnabled) {
        if ("Notification" in window && Notification.permission === "default") {
          void Notification.requestPermission().catch(() => {});
        }
        playAlertChime();
        showToast("Mention & decision alerts enabled");
      } else {
        state.alertPending = 0;
        showToast("Alerts muted");
      }
    });
  }

  feedEl.addEventListener("scroll", () => {
    const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 40;
    if (nearBottom && state.belowCount > 0) {
      state.belowCount = 0;
      updateJumpLatest();
    }
  });
  feedEl.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const copyBtn = target.closest("button.md-code-copy");
    if (copyBtn) {
      const wrap = copyBtn.closest(".md-code-wrap");
      const code = wrap && wrap.querySelector("pre code");
      if (code) void copyToClipboard(code.textContent || "", copyBtn);
      return;
    }
    const taskRef = target.closest("button[data-jump-task]");
    if (taskRef) {
      jumpToTask(taskRef.dataset.jumpTask);
    }
  });
  if (jumpLatestButton) {
    jumpLatestButton.addEventListener("click", scrollFeedToLatest);
  }

  if (decisionsBar) {
    decisionsBar.addEventListener("input", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.dataset.decisionNoteInput === undefined) return;
      state.decisionNoteDrafts.set(target.dataset.decisionNoteInput, target.value);
    });
    decisionsBar.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const cancelBtn = target.closest("button[data-cancel-decision]");
      if (cancelBtn) {
        void cancelDecision(cancelBtn.dataset.cancelDecision, cancelBtn);
        return;
      }
      const btn = target.closest("button[data-decision-id][data-decision-choice]");
      if (!btn) return;
      void resolveDecision(btn.dataset.decisionId, btn.dataset.decisionChoice, btn);
    });
  }

  if (askDecisionButton) askDecisionButton.addEventListener("click", openDecisionDialog);
  if (decisionClose) decisionClose.addEventListener("click", closeDecisionDialog);
  if (decisionCancel) decisionCancel.addEventListener("click", closeDecisionDialog);
  if (planOpen) planOpen.addEventListener("click", openPlanDialog);
  if (planClose) planClose.addEventListener("click", closePlanDialog);
  if (planCancel) planCancel.addEventListener("click", closePlanDialog);
  if (planForm) planForm.addEventListener("submit", handlePlanSubmit);
  if (planText) {
    planText.addEventListener("input", () => {
      setFormError(planError, "");
      renderPlanPreview();
    });
    planText.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        planForm.requestSubmit();
      }
    });
  }
  if (planDialog) {
    planDialog.addEventListener("click", (event) => {
      if (event.target === planDialog) planDialog.close();
    });
    planDialog.addEventListener("close", () => {
      setFormError(planError, "");
      if (state.inRoom && !roomView.hidden && planOpen) planOpen.focus();
    });
  }
  if (decisionDialog) {
    decisionDialog.addEventListener("click", (event) => {
      if (event.target === decisionDialog) decisionDialog.close();
    });
    decisionDialog.addEventListener("close", () => {
      if (decisionDialog.open) return;
      setFormError(decisionError, "");
      if (state.inRoom && !roomView.hidden && askDecisionButton) askDecisionButton.focus();
    });
  }

  if (boardFiltersEl) {
    boardFiltersEl.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest("button[data-board-filter]");
      if (!btn) return;
      state.boardFilter = btn.dataset.boardFilter || "all";
      syncBoardFilterUI();
      renderTasks();
    });
  }
  if (boardSearchInput) {
    boardSearchInput.addEventListener("input", () => {
      state.boardSearch = boardSearchInput.value;
      renderTasks();
    });
  }

  taskGroups.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const jumpRef = target.closest("button[data-jump-task]");
    if (jumpRef) {
      jumpToTask(jumpRef.dataset.jumpTask);
      return;
    }

    const branchBtn = target.closest("button[data-copy-branch]");
    if (branchBtn) {
      void copyToClipboard(branchBtn.dataset.copyBranch || "", branchBtn);
      return;
    }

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
    const editToggle = target.closest("button[data-task-edit]");
    if (editToggle) {
      const taskId = String(editToggle.dataset.taskEdit);
      if (state.editingTaskId === taskId) {
        state.editingTaskId = null;
        state.taskEditDrafts.delete(taskId);
      } else {
        state.editingTaskId = taskId;
      }
      renderTasks();
      return;
    }
    const editCancel = target.closest("button[data-task-edit-cancel]");
    if (editCancel) {
      state.taskEditDrafts.delete(String(editCancel.dataset.taskEditCancel));
      state.editingTaskId = null;
      renderTasks();
      return;
    }

    const button = target.closest("button[data-task-id]");
    if (!button) return;
    void runTaskAction(button.dataset.taskId, button.dataset.action, button);
  });
  taskGroups.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target instanceof HTMLInputElement && target.dataset.noteInput !== undefined) {
      state.noteDrafts.set(target.dataset.noteInput, target.value);
      return;
    }
    const form = target.closest("form.task-edit-form");
    if (!form) return;
    const priority = form.querySelector("select.task-edit-priority");
    const branch = form.querySelector("input.task-edit-branch");
    const files = form.querySelector("input.task-edit-files");
    const blocked = form.querySelector("input.task-edit-blocked");
    state.taskEditDrafts.set(form.dataset.taskId, {
      priority: priority ? priority.value : "normal",
      branch: branch ? branch.value : "",
      files: files ? files.value : "",
      blockedBy: blocked ? blocked.value : "",
    });
  });
  taskGroups.addEventListener("submit", (event) => {
    const form = event.target;
    if (form instanceof HTMLElement && form.classList.contains("task-edit-form")) {
      event.preventDefault();
      void submitTaskEdit(form);
      return;
    }
    void handleTaskNoteSubmit(event);
  });

  membersList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const statusEdit = target.closest("button[data-status-edit]");
    if (statusEdit) {
      startStatusEdit();
      return;
    }
    const filesToggle = target.closest("button[data-files-toggle]");
    if (filesToggle) {
      toggleMemberFiles(filesToggle.dataset.filesToggle);
      return;
    }
    const button = target.closest("button[data-member-id]");
    if (!button) return;
    if (button.dataset.memberAction === "clear-files") {
      void clearMemberFiles(button.dataset.memberId, button);
      return;
    }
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
    showToast("Room link copied");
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
  if (copyCursorButton) {
    copyCursorButton.addEventListener("click", () => {
      void copyToClipboard(snippetCursor.textContent, copyCursorButton);
    });
  }
  copyAgentUrlButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentUrl.textContent, copyAgentUrlButton);
  });
  copyAgentHeaderButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentHeader.textContent, copyAgentHeaderButton);
  });
  copyAgentHookButton.addEventListener("click", () => {
    void copyToClipboard(snippetAgentHook.textContent, copyAgentHookButton);
  });
  if (copyGenericMcpButton) {
    copyGenericMcpButton.addEventListener("click", () => {
      void copyToClipboard(snippetGenericMcp.textContent, copyGenericMcpButton);
    });
  }
  if (copyGenericHooksButton) {
    copyGenericHooksButton.addEventListener("click", () => {
      void copyToClipboard(snippetGenericHooks.textContent, copyGenericHooksButton);
    });
  }
  if (copyGenericHooksAltButton) {
    copyGenericHooksAltButton.addEventListener("click", () => {
      void copyToClipboard(snippetGenericHooksAlt.textContent, copyGenericHooksAltButton);
    });
  }
  copyTellButton.addEventListener("click", () => {
    void copyToClipboard(AGENT_INSTRUCTION, copyTellButton);
  });
  if (activeInvitesList) {
    activeInvitesList.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest("button[data-revoke-invite]");
      if (!btn) return;
      void revokeInvite(btn.dataset.revokeInvite, btn);
    });
  }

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

  if (catchupEl) catchupEl.addEventListener("click", handleCatchupClick);
  if (catchupOpenButton) {
    catchupOpenButton.addEventListener("click", () => {
      void openCatchup(catchupSince(state.seenAtEnter, state.lastSeq, CATCHUP_FALLBACK_EVENTS));
    });
  }
  window.addEventListener("pagehide", writeSeenNow);
  if (shortcutsButton) shortcutsButton.addEventListener("click", toggleShortcutsDialog);
  if (shortcutsClose) shortcutsClose.addEventListener("click", closeShortcutsDialog);
  if (shortcutsDialog) {
    shortcutsDialog.addEventListener("click", (event) => {
      if (event.target === shortcutsDialog) shortcutsDialog.close();
    });
    shortcutsDialog.addEventListener("close", () => {
      if (shortcutsDialog.open) return;
      if (state.inRoom && !roomView.hidden) menuToggle.focus();
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      if (!state.inRoom) return;
      event.preventDefault();
      toggleShortcutsDialog();
      return;
    }
    const editable = isEditableElement(event.target);
    if (!editable && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === "?" && state.inRoom) {
        event.preventDefault();
        toggleShortcutsDialog();
        return;
      }
      if (
        event.key === "/"
        && state.inRoom
        && !roomView.hidden
        && !connectDialog.open
        && !(decisionDialog && decisionDialog.open)
        && !(planDialog && planDialog.open)
        && !(shortcutsDialog && shortcutsDialog.open)
      ) {
        event.preventDefault();
        messageEl.focus();
        return;
      }
    }
    if (event.key === "Escape") {
      if (mentionAc && !mentionAc.hidden) {
        closeMentionAc();
      } else if (!roomMenu.hidden) {
        setMenuOpen(false);
        menuToggle.focus();
      } else if (state.editingStatus) {
        stopStatusEdit();
      } else if (!taskForm.hidden && taskForm.contains(event.target)) {
        setTaskFormOpen(false);
        newTaskToggle.focus();
      } else if (roomNameForm && !roomNameForm.hidden) {
        setRoomNameEditing(false);
      } else if (!repoForm.hidden) {
        setRepoEditing(false);
      } else if (state.notingTaskId !== null) {
        closeTaskNote(state.notingTaskId);
      }
    }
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

// `parley demo` prints a room link ending in #token=…&name=…, so the person who started the
// demo lands in the room as its host. Save the session like a normal join, then drop the hash
// so the key does not linger in the address bar or get copied with the room link.
function adoptHashSession(code) {
  if (!location.hash || location.hash.length < 2) return;
  // Only the local demo hands out such links. Elsewhere, drop the hash without using it, so a
  // crafted link cannot sign a visitor in to someone else's seat.
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (!local) {
    history.replaceState(history.state, "", location.pathname + location.search);
    return;
  }
  let params;
  try {
    params = new URLSearchParams(location.hash.slice(1));
  } catch {
    return;
  }
  const token = params.get("token") || "";
  const name = (params.get("name") || "").trim().slice(0, 40);
  if (token && name && !readStore(tokenKey(code))) {
    writeStore(tokenKey(code), token);
    writeStore(nameKey(code), name);
  }
  history.replaceState(history.state, "", location.pathname + location.search);
}

async function loadRelayInfo() {
  try {
    const res = await fetch("/api/info", { headers: { accept: "application/json" } });
    if (!res.ok) return;
    const info = await res.json();
    if (ephemeralBanner) ephemeralBanner.hidden = !(info && info.ephemeral === true);
    // Relays before 2.2.0 do not report this; the menu item stays hidden for them.
    state.relayAlerts = Boolean(info && info.alerts === true);
    if (state.inRoom) renderRoomHeader();
  } catch {
    // Older relays have no /api/info; showing nothing is the right fallback.
  }
}

// ---- Phone and chat alerts, admin log, delete room (host and admin tools) ----

const notifyOpen = document.getElementById("notify-open");
const notifyDialog = document.getElementById("notify-dialog");
const notifyClose = document.getElementById("notify-close");
const notifyCurrent = document.getElementById("notify-current");
const notifyForm = document.getElementById("notify-form");
const notifyUrl = document.getElementById("notify-url");
const notifyFormat = document.getElementById("notify-format");
const notifySave = document.getElementById("notify-save");
const notifyTest = document.getElementById("notify-test");
const notifyOff = document.getElementById("notify-off");
const notifyError = document.getElementById("notify-error");
const auditOpen = document.getElementById("audit-open");
const auditDialog = document.getElementById("audit-dialog");
const auditClose = document.getElementById("audit-close");
const auditList = document.getElementById("audit-list");
const auditEmpty = document.getElementById("audit-empty");
const auditError = document.getElementById("audit-error");
const deleteOpen = document.getElementById("delete-open");
const deleteDialog = document.getElementById("delete-dialog");
const deleteClose = document.getElementById("delete-close");
const deleteForm = document.getElementById("delete-form");
const deleteCode = document.getElementById("delete-code");
const deleteConfirm = document.getElementById("delete-confirm");
const deleteSubmit = document.getElementById("delete-submit");
const deleteCancel = document.getElementById("delete-cancel");
const deleteError = document.getElementById("delete-error");

const ALERT_FORMAT_LABELS = { discord: "Discord", slack: "Slack", ntfy: "ntfy", json: "JSON" };
const ALERT_ERROR_TEXT = {
  alert_url_not_https: "The URL must start with https://.",
  alert_url_has_credentials: "Remove the user name or password from the URL.",
  alert_url_bad_port: "Only the normal HTTPS port (443) is allowed.",
  alert_url_private: "That address is on a private network, so the relay will not call it.",
  alert_host_not_found: "That host name could not be found.",
  alert_timeout: "The service did not answer within 5 seconds.",
  alert_unreachable: "The service could not be reached.",
  alert_rate_limited: "Too many alerts just now. Try again in a minute.",
  alerts_disabled: "Alerts are switched off on this relay.",
  invalid_alert_url: "Paste a full https:// URL.",
  invalid_alert_events: "Pick at least one kind of alert.",
  no_alert: "Save a URL first.",
};

function alertErrorText(code) {
  if (!code) return "";
  if (ALERT_ERROR_TEXT[code]) return ALERT_ERROR_TEXT[code];
  const http = /^alert_http_(\d+)$/.exec(code);
  if (http) return `The service answered with HTTP ${http[1]}. Check the URL.`;
  return code.replace(/_/g, " ");
}

function requestError(error, fallback) {
  const code = error && error.data && typeof error.data.error === "string" ? error.data.error : "";
  return ALERT_ERROR_TEXT[code] || alertErrorText(code.startsWith("alert_") ? code : "") || errorMessage(error, fallback);
}

function renderAdminTools() {
  if (notifyOpen) notifyOpen.hidden = !(isOwner() && state.relayAlerts);
  if (auditOpen) auditOpen.hidden = !isAdmin();
  if (deleteOpen) deleteOpen.hidden = !isOwner();
}

function renderAlertState(alert) {
  state.alertConfig = alert || null;
  notifyTest.hidden = !alert;
  notifyOff.hidden = !alert;
  notifyCurrent.classList.toggle("is-error", Boolean(alert && alert.lastError));
  if (!alert) {
    notifyCurrent.textContent = "Alerts are off for this room.";
    notifySave.textContent = "Save";
    return;
  }
  notifySave.textContent = "Replace";
  const parts = [`On: ${ALERT_FORMAT_LABELS[alert.format] || alert.format}, ${alert.url}`];
  if (alert.lastError) parts.push(`The last alert failed. ${alertErrorText(alert.lastError)}`);
  else if (alert.lastSentAt) parts.push(`Last sent at ${formatTime(alert.lastSentAt)}.`);
  notifyCurrent.textContent = parts.join(" ");
  for (const box of notifyForm.querySelectorAll('input[name="notify-event"]')) {
    box.checked = alert.events.includes(box.value);
  }
}

async function openNotifyDialog() {
  if (!state.active || !isOwner()) return;
  setFormError(notifyError, "");
  notifyUrl.value = "";
  notifyFormat.value = "";
  notifyCurrent.textContent = "Loading…";
  notifyDialog.showModal();
  try {
    const data = await roomRequest("/alert");
    renderAlertState(data.alert);
  } catch (error) {
    if (error.name === "AbortError") return;
    notifyCurrent.textContent = "";
    setFormError(notifyError, requestError(error, "Could not load the alert setting."));
  }
}

async function saveNotify(event) {
  event.preventDefault();
  setFormError(notifyError, "");
  const events = [...notifyForm.querySelectorAll('input[name="notify-event"]:checked')].map((box) => box.value);
  if (!events.length) {
    setFormError(notifyError, ALERT_ERROR_TEXT.invalid_alert_events);
    return;
  }
  const restore = withBusy(notifySave, "Saving…");
  try {
    const body = { url: notifyUrl.value.trim(), events };
    if (notifyFormat.value) body.format = notifyFormat.value;
    const data = await roomRequest("/alert", { method: "POST", body });
    notifyUrl.value = "";
    renderAlertState(data.alert);
    showToast("Alerts saved. Send a test to check them.");
  } catch (error) {
    if (error.name === "AbortError") return;
    setFormError(notifyError, requestError(error, "Could not save the alert."));
  } finally {
    restore();
    if (state.alertConfig) notifySave.textContent = "Replace";
  }
}

async function testNotify() {
  setFormError(notifyError, "");
  const restore = withBusy(notifyTest, "Sending…");
  try {
    await roomRequest("/alert/test", { method: "POST", body: {} });
    showToast("Test alert sent.");
  } catch (error) {
    if (error.name === "AbortError") return;
    setFormError(notifyError, requestError(error, "The test alert did not go through."));
  } finally {
    restore();
    try {
      const data = await roomRequest("/alert");
      renderAlertState(data.alert);
    } catch {
      // The status line just stays as it was.
    }
  }
}

async function turnOffNotify() {
  setFormError(notifyError, "");
  const restore = withBusy(notifyOff, "Turning off…");
  try {
    const data = await roomRequest("/alert", { method: "DELETE" });
    renderAlertState(data.alert);
    showToast("Alerts are off.");
  } catch (error) {
    if (error.name === "AbortError") return;
    setFormError(notifyError, requestError(error, "Could not turn alerts off."));
  } finally {
    restore();
  }
}

const AUDIT_TEXT = {
  room_claimed: () => "claimed the room as host",
  admit: (entry) => `let ${entry.target} in${entry.detail === "agent" ? " (agent)" : ""}`,
  deny: (entry) => `turned away ${entry.target}`,
  remove: (entry) => `removed ${entry.target}`,
  promote: (entry) => `made ${entry.target} an admin`,
  demote: (entry) => `made ${entry.target} a member again`,
  invite_created: (entry) => `made an agent seat for ${entry.target}${entry.detail ? ` (${entry.detail})` : ""}`,
  invite_revoked: (entry) => `cancelled the agent seat for ${entry.target}`,
  locked: () => "locked the room",
  unlocked: () => "unlocked the room",
  settings: (entry) => `changed settings: ${entry.detail || ""}`,
  decision_resolved: (entry) => `chose "${entry.detail}" on ${entry.target}`,
  decision_cancelled: (entry) => `cancelled ${entry.target}`,
  alert_set: (entry) => `turned on phone and chat alerts (${entry.detail || ""})`,
  alert_removed: () => "turned off phone and chat alerts",
};

async function openAuditDialog() {
  if (!state.active || !isAdmin()) return;
  setFormError(auditError, "");
  auditList.replaceChildren();
  auditEmpty.hidden = true;
  auditDialog.showModal();
  try {
    const data = await roomRequest("/audit");
    const entries = Array.isArray(data.entries) ? data.entries.slice().reverse() : [];
    auditEmpty.hidden = entries.length > 0;
    for (const entry of entries) {
      const item = el("li", "audit-item");
      const describe = AUDIT_TEXT[entry.action];
      item.append(el("span", "", `${entry.byName || "Someone"} ${describe ? describe(entry) : entry.action}`));
      const when = new Date(entry.ts);
      item.append(el("span", "audit-meta", Number.isNaN(when.getTime()) ? "" : when.toLocaleString()));
      auditList.append(item);
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    setFormError(auditError, errorMessage(error, "Could not load the admin log."));
  }
}

function openDeleteDialog() {
  if (!state.active || !isOwner()) return;
  deleteCode.textContent = state.code || "";
  deleteConfirm.value = "";
  deleteSubmit.disabled = true;
  setFormError(deleteError, "");
  deleteDialog.showModal();
  deleteConfirm.focus();
}

async function submitDelete(event) {
  event.preventDefault();
  const typed = deleteConfirm.value.trim().toUpperCase();
  if (typed !== state.code) {
    setFormError(deleteError, "The code does not match.");
    return;
  }
  const restore = withBusy(deleteSubmit, "Deleting…");
  try {
    await roomRequest("", { method: "DELETE", body: { confirm: typed } });
    const code = state.code;
    deleteDialog.close();
    removeStore(claimKey(code));
    handleAuthLoss(`Room ${code} was deleted.`);
  } catch (error) {
    if (error.name === "AbortError") return;
    setFormError(deleteError, errorMessage(error, "Could not delete the room."));
    restore();
  }
}

function closeAdminDialogs() {
  for (const dialog of [notifyDialog, auditDialog, deleteDialog]) {
    if (dialog && dialog.open) dialog.close();
  }
}

function bindAdminTools() {
  notifyOpen.addEventListener("click", () => void openNotifyDialog());
  notifyClose.addEventListener("click", () => notifyDialog.close());
  notifyForm.addEventListener("submit", (event) => void saveNotify(event));
  notifyTest.addEventListener("click", () => void testNotify());
  notifyOff.addEventListener("click", () => void turnOffNotify());
  auditOpen.addEventListener("click", () => void openAuditDialog());
  auditClose.addEventListener("click", () => auditDialog.close());
  deleteOpen.addEventListener("click", openDeleteDialog);
  deleteClose.addEventListener("click", () => deleteDialog.close());
  deleteCancel.addEventListener("click", () => deleteDialog.close());
  deleteConfirm.addEventListener("input", () => {
    deleteSubmit.disabled = deleteConfirm.value.trim().toUpperCase() !== state.code;
  });
  deleteForm.addEventListener("submit", (event) => void submitDelete(event));
  for (const dialog of [notifyDialog, auditDialog, deleteDialog]) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
}

function init() {
  bindEvents();
  bindAdminTools();
  state.alertsEnabled = readStore(ALERTS_KEY) === "1";
  syncAlertsButton();
  insecureBanner.hidden = !(
    location.protocol === "http:"
    && location.hostname !== "localhost"
    && location.hostname !== "127.0.0.1"
  );
  renderConnectCode();
  void loadRelayInfo();

  const code = codeFromPath();
  if (code) adoptHashSession(code);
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
