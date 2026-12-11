function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export function catchupSince(seenAtEnter, lastSeq, fallback = 50) {
  const seq = Number.isFinite(lastSeq) ? Math.max(0, Math.floor(lastSeq)) : 0;
  const seen = Number.isFinite(seenAtEnter) ? Math.floor(seenAtEnter) : 0;
  return seen > 0 && seen < seq ? seen : Math.max(0, seq - fallback);
}

export function parseTaskNumbers(value, selfId) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return { ids: [], error: "" };
  const ids = [];
  for (const raw of trimmed.split(/[\s,]+/)) {
    if (!raw) continue;
    const stripped = raw.replace(/^#/, "");
    const n = Number(stripped);
    if (!/^\d+$/.test(stripped) || !Number.isSafeInteger(n) || n <= 0) {
      return {
        ids: [],
        error: `Invalid task number "${raw}". Use positive task numbers like 3, 5.`,
      };
    }
    if (selfId !== undefined && selfId !== null && n === Number(selfId)) {
      return { ids: [], error: `Task #${n} cannot be blocked by itself.` };
    }
    if (ids.includes(n)) {
      return { ids: [], error: `Duplicate task number #${n}.` };
    }
    ids.push(n);
    if (ids.length > 10) {
      return { ids: [], error: "At most 10 blocker task numbers are allowed." };
    }
  }
  return { ids, error: "" };
}

export function formatCatchupSummary(digest) {
  const d = digest || {};
  const messages = d.messages || {};
  const tasks = d.tasks || {};
  const decisions = d.decisions || {};
  const members = d.members || {};
  const tmore = tasks.more || {};
  const dmore = decisions.more || {};
  const mmore = members.more || {};
  const arr = (value) => (Array.isArray(value) ? value : []);

  const done = arr(tasks.done);
  const doneIds = new Set(done.map((t) => t.id));
  const claimed = arr(tasks.claimed).filter((t) => !doneIds.has(t.id));
  const created = arr(tasks.created);
  const reopened = arr(tasks.reopened);
  const blocked = arr(tasks.blocked);
  const opened = arr(decisions.opened);
  const resolved = arr(decisions.resolved);
  const cancelled = arr(decisions.cancelled);
  const joined = arr(members.joined);
  const left = arr(members.left);
  const byAuthor = arr(messages.byAuthor);

  const parts = [];
  const total = Number(messages.total) || 0;
  if (total) {
    const names = byAuthor.slice(0, 3).map((a) => a && a.name).filter(Boolean).join(", ");
    parts.push(`${plural(total, "message", "messages")}${names ? ` from ${names}` : ""}`);
  }
  const doneCount = done.length + (Number(tmore.done) || 0);
  if (doneCount) parts.push(`${plural(doneCount, "task", "tasks")} done`);
  const claimedCount = claimed.length + (Number(tmore.claimed) || 0);
  if (claimedCount) parts.push(`${plural(claimedCount, "task", "tasks")} claimed`);
  const createdCount = created.length + (Number(tmore.created) || 0);
  if (createdCount) parts.push(`${plural(createdCount, "new task", "new tasks")}`);
  const reopenedCount = reopened.length + (Number(tmore.reopened) || 0);
  if (reopenedCount) parts.push(`${plural(reopenedCount, "task", "tasks")} reopened`);
  const blockedCount = blocked.length + (Number(tmore.blocked) || 0);
  if (blockedCount) parts.push(`${plural(blockedCount, "task", "tasks")} blocked`);
  const openedCount = opened.length + (Number(dmore.opened) || 0);
  if (openedCount) parts.push(`${plural(openedCount, "decision", "decisions")} waiting`);
  const resolvedCount = resolved.length + (Number(dmore.resolved) || 0);
  if (resolvedCount) parts.push(`${plural(resolvedCount, "decision", "decisions")} resolved`);
  const cancelledCount = cancelled.length + (Number(dmore.cancelled) || 0);
  if (cancelledCount) parts.push(`${plural(cancelledCount, "decision", "decisions")} cancelled`);
  const joinedCount = joined.length + (Number(mmore.joined) || 0);
  if (joinedCount) parts.push(`${plural(joinedCount, "person", "people")} joined`);
  const leftCount = left.length + (Number(mmore.left) || 0);
  if (leftCount) parts.push(`${plural(leftCount, "person", "people")} left`);

  return parts.length ? parts.join(" \u00b7 ") : "Nothing new happened.";
}
