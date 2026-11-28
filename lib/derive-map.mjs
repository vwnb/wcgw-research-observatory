import { digest } from "./util.mjs";

export const THREAD_MAP_SCRIPT_VERSION = "thread-map-v1";

function truncate(value, maxLength) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

function sortKey(message) {
  return digest({ scriptVersion: THREAD_MAP_SCRIPT_VERSION, id: message.id });
}

function normalizeThread(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" && raw.id ? raw.id : `thread-${index + 1}`;
  const parentId = raw.parentId === null || raw.parentId === undefined ? null : String(raw.parentId);
  return {
    id,
    parentId,
    title: typeof raw.title === "string" ? raw.title : "",
    text: typeof raw.text === "string" ? raw.text : "",
    surface: typeof raw.surface === "string" ? raw.surface : "",
    updated: raw.updated ?? raw.at ?? null,
    tag: typeof raw.tag === "string" && raw.tag ? raw.tag : typeof raw.surface === "string" && raw.surface ? raw.surface : "thread",
    className: typeof raw.className === "string" ? raw.className : "",
    stale: raw.stale === true,
  };
}

export function buildThreadMap(threads, options = {}) {
  if (!Array.isArray(threads)) throw new Error("threads must be an array");
  const spacingX = Number.isFinite(options.spacingX) ? Math.max(4, Math.trunc(options.spacingX)) : 22;
  const spacingY = Number.isFinite(options.spacingY) ? Math.max(4, Math.trunc(options.spacingY)) : 14;
  const maxLabel = Number.isFinite(options.maxLabel) ? Math.max(8, Math.trunc(options.maxLabel)) : 72;
  const asOf = options.asOf ?? null;

  const messages = threads.map(normalizeThread).filter(Boolean);
  const byId = new Map();
  for (const message of messages) {
    if (byId.has(message.id)) throw new Error(`duplicate thread id: ${message.id}`);
    byId.set(message.id, message);
  }

  const children = new Map();
  const roots = [];
  for (const message of messages) {
    if (message.parentId && byId.has(message.parentId)) {
      if (!children.has(message.parentId)) children.set(message.parentId, []);
      children.get(message.parentId).push(message);
    } else {
      roots.push(message);
    }
  }
  roots.sort((left, right) => sortKey(left).localeCompare(sortKey(right)) || left.id.localeCompare(right.id));

  const visited = new Set();
  const nodes = [];
  const nodeById = new Map();
  let depthBase = 0;

  const processComponent = (root) => {
    if (visited.has(root.id)) return;
    let currentLevel = [[root, depthBase]];
    let deepest = depthBase;

    while (currentLevel.length > 0) {
      const seenThisLevel = new Set();
      const level = [];
      for (const [message, depth] of currentLevel) {
        if (visited.has(message.id) || seenThisLevel.has(message.id)) continue;
        seenThisLevel.add(message.id);
        level.push([message, depth]);
      }
      if (level.length === 0) break;
      level.sort((left, right) => sortKey(left[0]).localeCompare(sortKey(right[0])) || left[0].id.localeCompare(right[0].id));

      const nextLevel = [];
      level.forEach(([message, depth], position) => {
        visited.add(message.id);
        deepest = Math.max(deepest, depth);
        const x = depth * spacingX;
        const y = Math.round((position - (level.length - 1) / 2) * spacingY);
        const labelSource = message.title || message.text || message.id;
        const label = truncate(message.surface ? `${message.surface} / ${labelSource}` : labelSource, maxLabel);
        const node = {
          id: message.id,
          tag: message.tag,
          className: message.className,
          x,
          y,
          label,
          updated: message.updated ?? asOf,
          stale: message.stale,
        };
        nodes.push(node);
        nodeById.set(message.id, node);

        const kids = children.get(message.id) ?? [];
        kids.sort((left, right) => sortKey(left).localeCompare(sortKey(right)) || left.id.localeCompare(right.id));
        for (const kid of kids) {
          if (!visited.has(kid.id)) nextLevel.push([kid, depth + 1]);
        }
      });
      currentLevel = nextLevel;
    }
    depthBase = deepest + 1;
  };

  for (const root of roots) processComponent(root);
  const remaining = messages
    .filter((message) => !visited.has(message.id))
    .sort((left, right) => sortKey(left).localeCompare(sortKey(right)) || left.id.localeCompare(right.id));
  for (const message of remaining) processComponent(message);

  const lines = [];
  const ordered = messages.slice().sort((left, right) => sortKey(left).localeCompare(sortKey(right)) || left.id.localeCompare(right.id));
  for (const message of ordered) {
    if (!message.parentId) continue;
    const parent = nodeById.get(message.parentId);
    const child = nodeById.get(message.id);
    if (!parent || !child) continue;
    lines.push([parent.x, parent.y, child.x, child.y]);
  }

  const digestInput = {
    scriptVersion: THREAD_MAP_SCRIPT_VERSION,
    options: { spacingX, spacingY, maxLabel },
    messages: messages.map((message) => ({
      id: message.id,
      parentId: message.parentId,
      title: message.title,
      text: message.text,
      surface: message.surface,
      updated: message.updated,
    })),
  };

  return {
    scriptVersion: THREAD_MAP_SCRIPT_VERSION,
    digest: digest(digestInput),
    nodes,
    lines,
    counts: { nodes: nodes.length, lines: lines.length },
  };
}
