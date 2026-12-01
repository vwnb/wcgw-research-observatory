import { createHash } from "node:crypto";

const FORBIDDEN_PATH_PARTS = new Set(["__proto__", "prototype", "constructor"]);

export function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

export function digest(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function digestText(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

export function deepClone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function parseTime(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function displayFromTimestamp(value) {
  const parsed = parseTime(value);
  if (parsed === null) return null;
  return `${new Date(parsed).toISOString().slice(11, 16)}Z`;
}

export function setByPath(target, keyPath, value) {
  const parts = String(keyPath).split(".").filter(Boolean);
  if (parts.length === 0) throw new Error("empty patch path");
  if (parts.some((part) => FORBIDDEN_PATH_PARTS.has(part))) throw new Error(`forbidden patch path: ${keyPath}`);
  let cursor = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    const nextPart = parts[index + 1];
    if (cursor[part] === null || typeof cursor[part] !== "object") {
      cursor[part] = /^\d+$/.test(nextPart) ? [] : {};
    }
    cursor = cursor[part];
  }
  cursor[parts[parts.length - 1]] = value;
}

export function itemIdentity(collection, item) {
  if (collection === "mapLines" && Array.isArray(item) && item.length === 4) return item.join(",");
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  if (["cards", "surfaceCards"].includes(collection) && typeof item.title === "string" && item.title) return item.title;
  if (collection === "timeline" && typeof item.id === "string" && item.id) return item.id;
  if (collection === "mapNodes" && Number.isFinite(item.x) && Number.isFinite(item.y)) return `${item.x},${item.y}`;
  if (["outboundActions", "outboundDrafts"].includes(collection) && typeof item.id === "string" && item.id) return item.id;
  return `${collection}:${digest({ collection, item }).slice(0, 16)}`;
}

export function findByIdentity(list, collection, key) {
  if (typeof key !== "string" || !key) return -1;
  return list.findIndex((item) => itemIdentity(collection, item) === key);
}

export function insertTimelineDescending(timeline, entry) {
  timeline.push(entry);
  timeline.sort((left, right) => (parseTime(right.at) ?? 0) - (parseTime(left.at) ?? 0));
  return entry;
}

export function touchData(data, asOf) {
  if (!asOf) return data;
  const display = displayFromTimestamp(asOf) ?? asOf;
  data.snapshot = asOf;
  for (const section of ["cardMeta", "map", "surface", "outbound"]) {
    if (!data[section] || typeof data[section] !== "object") continue;
    data[section].asOf = asOf;
    data[section].display = display;
  }
  if (data.run && typeof data.run === "object") data.run.asOf = asOf;
  return data;
}

export function assertReason(reason) {
  if (typeof reason !== "string" || reason.trim().length < 3) {
    throw new Error("reason must be at least 3 characters");
  }
  return reason.trim();
}

export function assertConfirm(dryRun, confirm) {
  if (!dryRun && confirm !== true) {
    throw new Error("confirm:true is required for a write");
  }
}
