import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildThreadMap } from "./derive-map.mjs";
import { evaluatePublishGate } from "./publish-gate.mjs";
import {
  assertConfirm,
  assertReason,
  deepClone,
  digestText,
  displayFromTimestamp,
  findByIdentity,
  insertTimelineDescending,
  itemIdentity,
  parseTime,
  setByPath,
  stableStringify,
  touchData,
} from "./util.mjs";

export const DATA_PREFIX = "window.AGENT_ACTIVITY_DATA = ";
export const DEFAULT_DATA_FILE = process.env.OBSERVATORY_DATA_FILE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data.js");
const ALLOWED_STATUSES = new Set(["done", "active", "idle", "stale"]);
const BANNER_PATCH_TYPES = new Map([
  ["current.display", "string"],
  ["current.value", "string"],
  ["current.detail", "string"],
  ["run.display", "string"],
  ["run.status", "string"],
  ["run.note", "string"],
  ["run.subagentsDetail", "string"],
  ["run.steps", "integer"],
  ["run.writes", "integer"],
  ["run.subagents", "integer"],
  ["run.subagentsActive", "integer"],
  ["run.subagentsIdle", "integer"],
  ["run.pendingApprovals", "integer"],
]);
const SOURCE_MAP_NODE_FIELDS = ["id", "label", "tag", "className", "href", "updated", "stale"];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidMapNode(node) {
  return isObject(node) && Number.isFinite(node.x) && Number.isFinite(node.y) && typeof node.label === "string" && node.label;
}

function mapKey(x, y) {
  return `${x},${y}`;
}

function compareMapKeys(left, right) {
  const [leftX, leftY] = left.split(",").map(Number);
  const [rightX, rightY] = right.split(",").map(Number);
  return leftX - rightX || leftY - rightY || left.localeCompare(right);
}

function mapNodeId(node, used) {
  const candidate = isObject(node) && typeof node.id === "string" && node.id ? node.id : `map-node:${mapKey(node.x, node.y)}`;
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}:${suffix}`)) suffix += 1;
  const id = `${candidate}:${suffix}`;
  used.add(id);
  return id;
}

function preserveSourceMapNode(builtNode, source) {
  if (!source) return builtNode;
  const node = { ...builtNode };
  for (const field of SOURCE_MAP_NODE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
    node[field] = field === "id" ? builtNode.id : source[field];
  }
  node.x = source.x;
  node.y = source.y;
  return node;
}

function setMapCheckpoint(data, asOf) {
  if (!isObject(data?.map) || typeof asOf !== "string" || parseTime(asOf) === null) return;
  data.map.asOf = asOf;
  data.map.display = displayFromTimestamp(asOf) ?? data.map.display;
}

export function threadMapSourcesFromData(data) {
  const map = isObject(data?.map) ? data.map : {};
  const rawNodes = Array.isArray(map.nodes) ? map.nodes.filter(isValidMapNode) : [];
  const nodes = [];
  const seenKeys = new Set();
  for (const node of rawNodes) {
    const key = mapKey(node.x, node.y);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    nodes.push(node);
  }
  const lines = Array.isArray(map.lines) ? map.lines : [];
  const byKey = new Map();
  const idByKey = new Map();
  const usedIds = new Set();

  for (const node of nodes) {
    const key = mapKey(node.x, node.y);
    byKey.set(key, node);
    idByKey.set(key, mapNodeId(node, usedIds));
  }

  const parentByKey = new Map();
  for (const line of lines) {
    if (!Array.isArray(line) || line.length !== 4 || line.some((value) => !Number.isFinite(value))) continue;
    const startKey = mapKey(line[0], line[1]);
    const endKey = mapKey(line[2], line[3]);
    if (startKey === endKey || !byKey.has(startKey) || !byKey.has(endKey)) continue;
    const [parentKey, childKey] = compareMapKeys(startKey, endKey) <= 0 ? [startKey, endKey] : [endKey, startKey];
    const current = parentByKey.get(childKey);
    if (!current || compareMapKeys(parentKey, current) < 0) parentByKey.set(childKey, parentKey);
  }

  const threads = nodes.map((node) => {
    const key = mapKey(node.x, node.y);
    const parentKey = parentByKey.get(key);
    return {
      id: idByKey.get(key),
      parentId: parentKey ? idByKey.get(parentKey) ?? null : null,
      title: node.label,
      text: "",
      surface: "",
      updated: node.updated ?? null,
      tag: typeof node.tag === "string" && node.tag ? node.tag : "thread",
      className: typeof node.className === "string" ? node.className : "",
      stale: node.stale === true,
    };
  });
  const sourceById = new Map(nodes.map((node, index) => [threads[index].id, node]));
  return { threads, sourceById };
}

export function threadMapThreadsFromData(data) {
  return threadMapSourcesFromData(data).threads;
}

export function refreshThreadMap(data, options = {}) {
  if (!isObject(data?.map)) return null;
  const { threads, sourceById } = threadMapSourcesFromData(data);
  const asOf = options.asOf ?? data.snapshot ?? null;
  const built = buildThreadMap(threads, {
    spacingX: options.spacingX,
    spacingY: options.spacingY,
    maxLabel: options.maxLabel ?? 160,
    asOf,
  });
  const nodes = built.nodes.map((node) => preserveSourceMapNode(node, sourceById.get(node.id)));
  const idByBuiltKey = new Map(built.nodes.map((node) => [mapKey(node.x, node.y), node.id]));
  const coordinateById = new Map(nodes.map((node) => [node.id, [node.x, node.y]]));
  data.map.nodes = nodes;
  data.map.lines = built.lines.map((line) => {
    const startId = idByBuiltKey.get(mapKey(line[0], line[1]));
    const endId = idByBuiltKey.get(mapKey(line[2], line[3]));
    const start = startId ? coordinateById.get(startId) : null;
    const end = endId ? coordinateById.get(endId) : null;
    return start && end ? [start[0], start[1], end[0], end[1]] : line;
  });
  setMapCheckpoint(data, asOf);
  return {
    scriptVersion: built.scriptVersion,
    digest: built.digest,
    counts: built.counts,
    asOf: data.map.asOf ?? null,
  };
}

function resolveDataFile(file) {
  return typeof file === "string" && file ? file : DEFAULT_DATA_FILE;
}

function getAt(root, keyPath) {
  return keyPath.split(".").reduce((value, part) => (isObject(value) || Array.isArray(value) ? value[part] : undefined), root);
}

function requireReason(args, dryRun) {
  if (!dryRun || args.reason !== undefined) assertReason(args.reason);
}

export function loadData(file = DEFAULT_DATA_FILE) {
  const source = readFileSyncCompat(file);
  const context = vm.createContext({ window: {} });
  vm.runInContext(source, context, { filename: resolveDataFile(file), timeout: 5000 });
  const data = context.window.AGENT_ACTIVITY_DATA;
  if (!isObject(data)) throw new Error(`data.js did not define window.AGENT_ACTIVITY_DATA: ${resolveDataFile(file)}`);
  return data;
}

function readFileSyncCompat(file) {
  const resolved = resolveDataFile(file);
  const source = requireNodeFs().readFileSync(resolved, "utf8");
  return source;
}

function requireNodeFs() {
  return nodeFs;
}

import nodeFs from "node:fs";

export function serializeData(data) {
  return `${DATA_PREFIX}${JSON.stringify(data, null, 2)};\n`;
}

export async function writeDataAtomic(file, data) {
  const resolved = resolveDataFile(file);
  await mkdir(path.dirname(resolved), { recursive: true });
  const original = await stat(resolved).catch(() => null);
  const temporary = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, serializeData(data), "utf8");
  if (original && original.mode) await nodeFs.promises.chmod(temporary, original.mode);
  await rename(temporary, resolved);
  return resolved;
}

export function validateData(data) {
  const issues = [];
  if (!isObject(data)) return { ok: false, counts: {}, issues: [{ path: "$", message: "root must be an object" }] };
  const issue = (keyPath, message) => issues.push({ path: keyPath, message });
  const requireObject = (keyPath) => {
    const value = getAt(data, keyPath);
    if (!isObject(value)) issue(keyPath, "must be an object");
    return value;
  };
  const requireArray = (keyPath) => {
    const value = getAt(data, keyPath);
    if (!Array.isArray(value)) {
      issue(keyPath, "must be an array");
      return [];
    }
    return value;
  };

  for (const keyPath of ["map", "surface", "outbound", "cardMeta", "archive"]) requireObject(keyPath);

  const timeline = requireArray("timeline");
  const timelineIds = new Set();
  timeline.forEach((entry, index) => {
    const keyPath = `timeline[${index}]`;
    if (!isObject(entry)) return issue(keyPath, "must be an object");
    if (typeof entry.id !== "string" || !entry.id) issue(`${keyPath}.id`, "must be a non-empty string");
    else if (timelineIds.has(entry.id)) issue(`${keyPath}.id`, `duplicate id: ${entry.id}`);
    else timelineIds.add(entry.id);
    if (entry.status !== undefined && !ALLOWED_STATUSES.has(entry.status)) issue(`${keyPath}.status`, `must be one of ${[...ALLOWED_STATUSES].join(", ")}`);
    if (entry.at !== undefined && parseTime(entry.at) === null) issue(`${keyPath}.at`, "must be parseable");
  });

  const cards = requireArray("cards");
  const surfaceCards = requireArray("surface.cards");
  for (const [keyPath, list] of [["cards", cards], ["surface.cards", surfaceCards]]) {
    list.forEach((entry, index) => {
      if (!isObject(entry)) return issue(`${keyPath}[${index}]`, "must be an object");
      if (typeof entry.title !== "string" || !entry.title) issue(`${keyPath}[${index}].title`, "must be a non-empty string");
      if (entry.updated !== undefined && parseTime(entry.updated) === null) issue(`${keyPath}[${index}].updated`, "must be parseable");
    });
  }

  const mapNodes = requireArray("map.nodes");
  const nodeKeys = new Set();
  mapNodes.forEach((entry, index) => {
    const keyPath = `map.nodes[${index}]`;
    if (!isObject(entry)) return issue(keyPath, "must be an object");
    if (!Number.isFinite(entry.x) || !Number.isFinite(entry.y)) issue(keyPath, "x and y must be finite numbers");
    else {
      const key = `${entry.x},${entry.y}`;
      if (nodeKeys.has(key)) issue(keyPath, `duplicate coordinates: ${key}`);
      else nodeKeys.add(key);
    }
    if (typeof entry.label !== "string" || !entry.label) issue(`${keyPath}.label`, "must be a non-empty string");
    if (entry.updated !== undefined && parseTime(entry.updated) === null) issue(`${keyPath}.updated`, "must be parseable");
  });

  const mapLines = requireArray("map.lines");
  mapLines.forEach((line, index) => {
    const keyPath = `map.lines[${index}]`;
    if (!Array.isArray(line) || line.length !== 4 || line.some((value) => !Number.isFinite(value))) {
      issue(keyPath, "must be [x1, y1, x2, y2] with finite numbers");
      return;
    }
    const start = `${line[0]},${line[1]}`;
    const end = `${line[2]},${line[3]}`;
    if (!nodeKeys.has(start)) issue(keyPath, `start endpoint has no node: ${start}`);
    if (!nodeKeys.has(end)) issue(keyPath, `end endpoint has no node: ${end}`);
  });

  requireArray("outbound.actions");
  requireArray("outbound.draftQueue");

  for (const [snapshotKey, snapshot] of Object.entries(data.archive ?? {})) {
    if (!isObject(snapshot)) {
      issue(`archive.${snapshotKey}`, "must be an object");
      continue;
    }
    for (const key of ["cards", "surfaceCards", "mapNodes", "mapLines", "timeline"]) {
      if (snapshot[key] !== undefined && !Array.isArray(snapshot[key])) issue(`archive.${snapshotKey}.${key}`, "must be an array");
    }
  }

  return {
    ok: issues.length === 0,
    counts: {
      timeline: timeline.length,
      cards: cards.length,
      surfaceCards: surfaceCards.length,
      mapNodes: mapNodes.length,
      mapLines: mapLines.length,
      outboundActions: data.outbound.actions.length,
      outboundDrafts: data.outbound.draftQueue.length,
      archiveSnapshots: Object.keys(data.archive ?? {}).length,
    },
    issues,
  };
}

export function prepareDataForWrite(data, options = {}) {
  if (options.refreshThreadMap !== false) refreshThreadMap(data, options);
  const validation = validateData(data);
  if (!validation.ok) throw new Error(`validation failed: ${JSON.stringify(validation.issues)}`);
  return validation;
}

function getCollection(data, collection) {
  switch (collection) {
    case "cards": return data.cards;
    case "timeline": return data.timeline;
    case "surfaceCards": return data.surface.cards;
    case "mapNodes": return data.map.nodes;
    case "mapLines": return data.map.lines;
    case "outboundActions": return data.outbound.actions;
    case "outboundDrafts": return data.outbound.draftQueue;
    default: throw new Error(`unknown collection: ${collection}`);
  }
}

function applyPatch(item, patch) {
  if (Array.isArray(item) && Array.isArray(patch)) return patch;
  if (!isObject(patch)) throw new Error("patch must be an object, or an array for mapLines");
  for (const [key, value] of Object.entries(patch)) setByPath(item, key, value);
  return item;
}

export async function readObservatory(args = {}) {
  const data = loadData(args.file);
  const collection = args.collection ?? "snapshot";
  if (collection === "snapshot") return { file: resolveDataFile(args.file), data, validation: validateData(data) };
  if (collection === "validate") return { file: resolveDataFile(args.file), validation: validateData(data) };
  if (collection === "archive") {
    const snapshots = args.key ? { [args.key]: data.archive[args.key] } : data.archive;
    return { collection, snapshots, count: Object.keys(snapshots ?? {}).length };
  }

  const list = getCollection(data, collection);
  let items = list;
  const key = args.key ?? args.id;
  if (key !== undefined) {
    const index = findByIdentity(list, collection, String(key));
    if (index < 0) return { collection, key, found: false, items: [] };
    items = [list[index]];
  }
  if (typeof args.status === "string") items = items.filter((item) => isObject(item) && item.status === args.status);
  if (typeof args.query === "string" && args.query) {
    const needle = args.query.toLowerCase();
    items = items.filter((item) => JSON.stringify(item).toLowerCase().includes(needle));
  }
  if (args.since !== undefined) {
    const cutoff = parseTime(args.since);
    if (cutoff === null) throw new Error("since must be parseable");
    items = items.filter((item) => {
      const stamp = parseTime(isObject(item) ? item.updated ?? item.at : null);
      return stamp !== null && stamp > cutoff;
    });
  }
  const total = items.length;
  const offset = Number.isInteger(args.offset) ? Math.max(0, args.offset) : 0;
  const limit = Number.isInteger(args.limit) ? Math.max(1, args.limit) : total;
  return {
    collection,
    key,
    found: key === undefined || total > 0,
    total,
    returned: Math.min(limit, Math.max(0, total - offset)),
    items: items.slice(offset, offset + limit),
  };
}

export async function crudObservatory(args = {}) {
  const action = args.action;
  const collection = args.collection;
  if (!["create", "read", "update", "delete"].includes(action)) throw new Error("action must be create, read, update, or delete");
  if (action === "read") return readObservatory({ ...args, collection });
  if (!collection || ["archive", "snapshot", "validate"].includes(collection)) throw new Error("collection must be a writable array collection");
  const dryRun = args.dryRun !== false;
  requireReason(args, dryRun);
  if (!dryRun) assertConfirm(dryRun, args.confirm);

  const data = deepClone(loadData(args.file));
  const list = getCollection(data, collection);
  const key = args.key ?? args.id;
  let before = null;
  let after = null;
  let changed = false;

  if (action === "create") {
    const item = deepClone(args.item);
    if (item === null || typeof item !== "object") throw new Error("item is required");
    const identity = itemIdentity(collection, item);
    if (findByIdentity(list, collection, identity) >= 0) throw new Error(`item already exists: ${identity}`);
    list.push(item);
    before = null;
    after = identity;
    changed = true;
  } else {
    const index = findByIdentity(list, collection, String(key ?? ""));
    if (index < 0) throw new Error(`item not found: ${String(key ?? "")}`);
    before = itemIdentity(collection, list[index]);
    if (action === "update") {
      list[index] = applyPatch(list[index], deepClone(args.patch));
      after = itemIdentity(collection, list[index]);
      changed = true;
    } else {
      const [removed] = list.splice(index, 1);
      after = itemIdentity(collection, removed);
      changed = true;
    }
  }

  touchData(data, args.asOf);
  if (args.timelineEntry) insertTimelineDescending(data.timeline, deepClone(args.timelineEntry));
  const validation = prepareDataForWrite(data);

  let file = null;
  if (!dryRun) file = await writeDataAtomic(args.file, data);
  return {
    action,
    collection,
    key: before ?? after,
    before,
    after,
    changed,
    dryRun,
    file,
    reason: args.reason ?? null,
    validation,
  };
}

export async function updateBanner(args = {}) {
  const dryRun = args.dryRun !== false;
  requireReason(args, dryRun);
  if (!dryRun) assertConfirm(dryRun, args.confirm);
  if (!isObject(args.patch)) throw new Error("patch must be an object");

  for (const [keyPath, value] of Object.entries(args.patch)) {
    const expectedType = BANNER_PATCH_TYPES.get(keyPath);
    if (!expectedType) throw new Error(`unsupported banner patch path: ${keyPath}`);
    if (expectedType === "string" && typeof value !== "string") throw new Error(`${keyPath} must be a string`);
    if (expectedType === "integer" && !Number.isInteger(value)) throw new Error(`${keyPath} must be an integer`);
  }

  const data = deepClone(loadData(args.file));
  if (!isObject(data.current)) throw new Error("data.current must be an object");
  if (!isObject(data.run)) throw new Error("data.run must be an object");
  const before = { current: deepClone(data.current), run: deepClone(data.run) };

  for (const [keyPath, value] of Object.entries(args.patch)) setByPath(data, keyPath, deepClone(value));
  touchData(data, args.asOf);
  if (args.timelineEntry) insertTimelineDescending(data.timeline, deepClone(args.timelineEntry));

  const validation = prepareDataForWrite(data);

  let file = null;
  if (!dryRun) file = await writeDataAtomic(args.file, data);
  return {
    changed: true,
    dryRun,
    file,
    patch: deepClone(args.patch),
    before,
    after: { current: deepClone(data.current), run: deepClone(data.run) },
    reason: args.reason ?? null,
    validation,
  };
}

export async function sweepStale(args = {}) {
  const dryRun = args.dryRun !== false;
  requireReason(args, dryRun);
  if (!dryRun) assertConfirm(dryRun, args.confirm);

  const data = deepClone(loadData(args.file));
  const archiveKey = args.archiveKey ?? new Date().toISOString();
  if (data.archive[archiveKey]) throw new Error(`archive snapshot already exists: ${archiveKey}`);
  const cutoff = args.staleBefore === undefined ? null : parseTime(args.staleBefore);
  if (args.staleBefore !== undefined && cutoff === null) throw new Error("staleBefore must be parseable");
  const statuses = Array.isArray(args.staleStatuses) ? args.staleStatuses : ["stale"];
  const surfaces = Array.isArray(args.surfaces)
    ? args.surfaces
    : ["cards", "surfaceCards", "mapNodes", "timeline", "outboundDrafts"];

  const isStale = (item) => {
    if (!isObject(item)) return false;
    if (item.stale === true) return true;
    if (typeof item.status === "string" && statuses.includes(item.status)) return true;
    if (cutoff !== null) {
      const stamp = parseTime(item.updated ?? item.at);
      if (stamp !== null && stamp <= cutoff) return true;
    }
    return false;
  };

  const archiveEntry = {
    reason: assertReason(args.reason ?? "stale consolidation"),
    createdAt: archiveKey,
    cards: [],
    surfaceCards: [],
    mapNodes: [],
    mapLines: [],
    timeline: [],
    outboundDrafts: [],
  };

  const kept = {};
  for (const surface of surfaces) {
    if (!["cards", "surfaceCards", "mapNodes", "timeline", "outboundDrafts"].includes(surface)) {
      throw new Error(`unknown sweep surface: ${surface}`);
    }
    const list = getCollection(data, surface);
    const stale = list.filter(isStale);
    const staleKeys = new Set(stale.map((item) => itemIdentity(surface, item)));
    archiveEntry[surface] = stale.map(deepClone);
    kept[surface] = list.filter((item) => !staleKeys.has(itemIdentity(surface, item)));
  }

  const staleNodeKeys = new Set(archiveEntry.mapNodes.map((node) => `${node.x},${node.y}`));
  const lineIdentitySet = new Set();
  const staleLines = data.map.lines.filter((line) => {
    if (!Array.isArray(line) || line.length !== 4) return false;
    return staleNodeKeys.has(`${line[0]},${line[1]}`) || staleNodeKeys.has(`${line[2]},${line[3]}`);
  });
  for (const line of staleLines) lineIdentitySet.add(itemIdentity("mapLines", line));
  archiveEntry.mapLines = staleLines.map(deepClone);
  const keptLines = data.map.lines.filter((line) => !lineIdentitySet.has(itemIdentity("mapLines", line)));

  const totalStale = Object.entries(archiveEntry)
    .filter(([key, value]) => key !== "reason" && key !== "createdAt" && Array.isArray(value))
    .reduce((sum, [, value]) => sum + value.length, 0);

  if (totalStale === 0) {
    return {
      changed: false,
      dryRun,
      archiveKey,
      counts: {},
      validation: validateData(data),
      note: "no stale items found; nothing archived",
    };
  }

  data.cards = kept.cards ?? data.cards;
  data.surface.cards = kept.surfaceCards ?? data.surface.cards;
  data.map.nodes = kept.mapNodes ?? data.map.nodes;
  data.map.lines = keptLines;
  data.timeline = kept.timeline ?? data.timeline;
  data.outbound.draftQueue = kept.outboundDrafts ?? data.outbound.draftQueue;
  data.archive[archiveKey] = archiveEntry;

  const display = displayFromTimestamp(archiveKey) ?? archiveKey;
  insertTimelineDescending(data.timeline, {
    id: `stale-consolidation-${archiveKey}`,
    status: "done",
    at: archiveKey,
    display,
    text: `Stale consolidation ${display}: ${totalStale} item(s) archived and removed from live views. ${archiveEntry.reason}`,
    stale: false,
  });
  touchData(data, args.asOf ?? archiveKey);
  if (args.timelineEntry) insertTimelineDescending(data.timeline, deepClone(args.timelineEntry));

  const validation = prepareDataForWrite(data);
  const counts = Object.fromEntries(
    Object.entries(archiveEntry).filter(([, value]) => Array.isArray(value)).map(([key, value]) => [key, value.length]),
  );

  let file = null;
  if (!dryRun) file = await writeDataAtomic(args.file, data);
  return {
    changed: true,
    dryRun,
    archiveKey,
    counts,
    totalStale,
    file,
    reason: archiveEntry.reason,
    validation,
  };
}

export async function deriveMap(args = {}) {
  const dryRun = args.dryRun !== false;
  const mode = args.mode ?? "preview";
  if (!["preview", "replace", "merge"].includes(mode)) throw new Error("mode must be preview, replace, or merge");
  if (!dryRun || mode !== "preview") requireReason(args, false);
  if (!dryRun && mode !== "preview") assertConfirm(dryRun, args.confirm);

  let threads = args.threads;
  if (!threads && args.sourcePath) {
    const parsed = JSON.parse(await readFile(args.sourcePath, "utf8"));
    threads = Array.isArray(parsed) ? parsed : parsed.threads;
  }
  if (!threads && args.sourceData) threads = args.sourceData;
  const built = buildThreadMap(threads, {
    spacingX: args.spacingX,
    spacingY: args.spacingY,
    maxLabel: args.maxLabel,
    asOf: args.asOf,
  });

  let file = null;
  let changed = false;
  let validation = null;
  if (mode !== "preview") {
    const data = deepClone(loadData(args.file));
    if (mode === "replace") {
      data.map.nodes = built.nodes;
      data.map.lines = built.lines;
    } else {
      for (const node of built.nodes) {
        const identity = itemIdentity("mapNodes", node);
        const index = findByIdentity(data.map.nodes, "mapNodes", identity);
        if (index >= 0) data.map.nodes[index] = node;
        else data.map.nodes.push(node);
      }
      const existingLines = new Set(data.map.lines.map((line) => itemIdentity("mapLines", line)));
      for (const line of built.lines) {
        const identity = itemIdentity("mapLines", line);
        if (!existingLines.has(identity)) {
          data.map.lines.push(line);
          existingLines.add(identity);
        }
      }
    }
    const asOf = args.asOf ?? new Date().toISOString();
    touchData(data, asOf);
    setMapCheckpoint(data, asOf);
    if (args.timelineEntry) insertTimelineDescending(data.timeline, deepClone(args.timelineEntry));
    validation = prepareDataForWrite(data, { refreshThreadMap: false });
    if (!dryRun) file = await writeDataAtomic(args.file, data);
    changed = true;
  }

  return {
    mode,
    dryRun,
    changed,
    scriptVersion: built.scriptVersion,
    digest: built.digest,
    counts: built.counts,
    nodes: built.nodes,
    lines: built.lines,
    file,
    reason: args.reason ?? null,
    validation,
  };
}

export async function publishGate(args = {}) {
  const action = args.action ?? "evaluate";
  if (!["evaluate", "record"].includes(action)) throw new Error("action must be evaluate or record");

  let priorReceipts = Array.isArray(args.priorReceipts) ? args.priorReceipts : [];
  if (action === "record" && !Array.isArray(args.priorReceipts)) {
    priorReceipts = loadData(args.file).outbound.actions;
  }
  const verdict = evaluatePublishGate({ ...args, priorReceipts });

  if (action === "evaluate" || verdict.outcome !== "ALLOW") {
    return {
      ...verdict,
      recorded: false,
      recordSkipped: verdict.outcome !== "ALLOW" ? `gate did not ALLOW: ${verdict.outcome}` : null,
    };
  }

  const dryRun = args.dryRun !== false;
  requireReason(args, dryRun);
  if (!dryRun) assertConfirm(dryRun, args.confirm);

  const data = deepClone(loadData(args.file));
  const receiptId = args.receiptId ?? `gate-allow-${verdict.digest.slice(0, 12)}`;
  const index = findByIdentity(data.outbound.actions, "outboundActions", receiptId);
  if (index >= 0) {
    const existing = data.outbound.actions[index];
    if (existing.sent === true) throw new Error(`replay refused: receipt ${receiptId} was already sent`);
    if (existing.artifactDigest !== verdict.digest) throw new Error(`receipt ${receiptId} is bound to a different artifact`);
    return {
      ...verdict,
      recorded: true,
      idempotent: true,
      receiptId,
      file: null,
      reason: args.reason,
      validation: validateData(data),
    };
  }

  const receiptPayload = {
    id: receiptId,
    outcome: verdict.outcome,
    decision: verdict.decision,
    escalationStatus: verdict.escalation.status,
    surface: args.artifact.surface,
    target: args.artifact.target,
    artifactDigest: verdict.digest,
    replayKey: verdict.replay.key,
    action: `Publish gate ALLOW: ${args.artifact.action ?? "send"}`,
    status: "gate-allowed-not-sent",
    at: verdict.checkedAt,
    sent: false,
  };
  const payloadHash = digestText(stableStringify(receiptPayload));
  const chainPrev = [...data.outbound.actions].reverse().find((item) => typeof item.chainHash === "string" && item.chainHash)?.chainHash ?? null;
  const chainHash = digestText(`${chainPrev ?? "GENESIS"}\n${payloadHash}`);
  const receipt = {
    ...receiptPayload,
    payload: `${args.artifact.target} | digest ${verdict.digest}`,
    requirement: args.reason,
    phrase: args.approval?.phrase ?? "",
    link: args.artifact.link ?? "",
    linkLabel: args.artifact.linkLabel ?? "",
    payloadHash,
    chainPrev,
    chainHash,
  };
  data.outbound.actions.push(receipt);
  touchData(data, args.asOf ?? verdict.checkedAt);
  if (args.timelineEntry) insertTimelineDescending(data.timeline, deepClone(args.timelineEntry));
  const validation = prepareDataForWrite(data);

  let file = null;
  if (!dryRun) file = await writeDataAtomic(args.file, data);
  return { ...verdict, recorded: true, idempotent: false, receiptId, payloadHash, chainPrev, chainHash, file, reason: args.reason, validation };
}
