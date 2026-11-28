import { crudObservatory, deriveMap, loadData, publishGate, readObservatory, sweepStale, updateBanner, validateData } from "./observatory.mjs";

const objectSchema = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const fileProperty = { type: "string", description: "Absolute path to data.js; defaults to OBSERVATORY_DATA_FILE or the local observatory data.js." };
const reasonProperty = { type: "string", minLength: 3, description: "Public reason recorded with the operation." };
const dryRunProperty = { type: "boolean", default: true, description: "Default true; no write occurs unless false." };
const confirmProperty = { type: "boolean", description: "Must be true when dryRun is false." };
const asOfProperty = { type: "string", description: "ISO timestamp applied to snapshot and metadata." };
const timelineEntryProperty = { type: "object", description: "Optional timeline entry added after the operation.", additionalProperties: true };
const writableCollection = { type: "string", enum: ["cards", "timeline", "surfaceCards", "mapNodes", "mapLines", "outboundActions", "outboundDrafts"] };
const readableCollection = { type: "string", enum: ["snapshot", "validate", "archive", "cards", "timeline", "surfaceCards", "mapNodes", "mapLines", "outboundActions", "outboundDrafts"] };

export const TOOLS = [
  {
    name: "observatory_read",
    description: "Read the offline observatory snapshot, a collection, an archive snapshot, or a validation report. Never writes.",
    inputSchema: objectSchema({
      file: fileProperty,
      collection: readableCollection,
      key: { type: "string" },
      id: { type: "string" },
      query: { type: "string" },
      status: { type: "string" },
      since: { type: "string" },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1 },
    }),
  },
  {
    name: "observatory_crud",
    description: "Create, read, update, or delete one observatory item using safe path patches. Writes default to dry-run and require confirm:true.",
    inputSchema: objectSchema({
      action: { type: "string", enum: ["create", "read", "update", "delete"] },
      collection: writableCollection,
      file: fileProperty,
      key: { type: "string" },
      id: { type: "string" },
      item: { description: "Create payload; object, or array for mapLines.", additionalProperties: true },
      patch: { description: "Update payload; dotted paths are set; mapLines accepts a replacement array.", additionalProperties: true },
      reason: reasonProperty,
      asOf: asOfProperty,
      dryRun: dryRunProperty,
      confirm: confirmProperty,
      timelineEntry: timelineEntryProperty,
    }, ["action", "collection"]),
  },
  {
    name: "observatory_banner",
    description: "Update the top-level current and run banners through the offline MCP server. Writes default to dry-run and require confirm:true.",
    inputSchema: objectSchema({
      file: fileProperty,
      patch: {
        type: "object",
        properties: {
          "current.display": { type: "string" },
          "current.value": { type: "string" },
          "current.detail": { type: "string" },
          "run.display": { type: "string" },
          "run.status": { type: "string" },
          "run.note": { type: "string" },
          "run.subagentsDetail": { type: "string" },
          "run.steps": { type: "integer", minimum: 0 },
          "run.writes": { type: "integer", minimum: 0 },
          "run.subagents": { type: "integer", minimum: 0 },
          "run.subagentsActive": { type: "integer", minimum: 0 },
          "run.subagentsIdle": { type: "integer", minimum: 0 },
          "run.pendingApprovals": { type: "integer", minimum: 0 },
        },
        additionalProperties: false,
      },
      reason: reasonProperty,
      asOf: asOfProperty,
      dryRun: dryRunProperty,
      confirm: confirmProperty,
      timelineEntry: timelineEntryProperty,
    }, ["patch"]),
  },
  {
    name: "observatory_validate",
    description: "Validate observatory structure, statuses, timestamps, map nodes, map line endpoints, and archive arrays. Never writes.",
    inputSchema: objectSchema({ file: fileProperty }),
  },
  {
    name: "observatory_sweep_stale",
    description: "Plan or apply a staleness consolidation into archive[snapshotKey]. Writes default to dry-run and require confirm:true.",
    inputSchema: objectSchema({
      file: fileProperty,
      reason: reasonProperty,
      dryRun: dryRunProperty,
      confirm: confirmProperty,
      archiveKey: { type: "string", description: "Archive key; defaults to the current UTC timestamp." },
      staleBefore: { type: "string", description: "Optional ISO cutoff; older timestamps are treated as stale." },
      staleStatuses: { type: "array", items: { type: "string" }, description: "Statuses counted as stale; defaults to [\"stale\"]." },
      surfaces: { type: "array", items: { type: "string", enum: ["cards", "surfaceCards", "mapNodes", "timeline", "outboundDrafts"] } },
      asOf: asOfProperty,
      timelineEntry: timelineEntryProperty,
    }),
  },
  {
    name: "observatory_derive_map",
    description: "Build a thread map with a deterministic local script from thread messages; optionally replace or merge map.nodes and map.lines.",
    inputSchema: objectSchema({
      file: fileProperty,
      mode: { type: "string", enum: ["preview", "replace", "merge"], default: "preview" },
      threads: { type: "array", items: { type: "object", additionalProperties: true } },
      sourcePath: { type: "string", description: "Path to a JSON array of threads or an object with a threads array." },
      sourceData: { type: "array", items: { type: "object", additionalProperties: true } },
      spacingX: { type: "integer", minimum: 4 },
      spacingY: { type: "integer", minimum: 4 },
      maxLabel: { type: "integer", minimum: 8 },
      asOf: asOfProperty,
      reason: reasonProperty,
      dryRun: dryRunProperty,
      confirm: confirmProperty,
      timelineEntry: timelineEntryProperty,
    }),
  },
  {
    name: "observatory_publish_gate",
    description: "Fail-closed offline publish gate. Evaluates exact-artifact approval and optionally records a gate-allowed-not-sent receipt; never sends.",
    inputSchema: objectSchema({
      file: fileProperty,
      action: { type: "string", enum: ["evaluate", "record"], default: "evaluate" },
      artifact: {
        type: "object",
        properties: {
          surface: { type: "string" },
          target: { type: "string" },
          text: { type: "string" },
          action: { type: "string" },
          link: { type: "string" },
          linkLabel: { type: "string" },
          at: { type: "string", description: "Timestamp of the exact artifact snapshot for TOCTOU freshness checks." },
        },
        required: ["surface", "target", "text"],
        additionalProperties: true,
      },
      approval: {
        type: "object",
        properties: {
          digest: { type: "string" },
          target: { type: "string" },
          surface: { type: "string" },
          surfaces: { type: "array", items: { type: "string" } },
          action: { type: "string" },
          expiresAt: { type: "string" },
          phrase: { type: "string" },
          decision: { type: "string", enum: ["ALLOW", "BLOCK"] },
          capability: { type: "string" },
          capabilityDigest: { type: "string" },
          policyDigest: { type: "string" },
          receiptId: { type: "string" },
          replayKey: { type: "string" },
          escalationStatus: { type: "string", enum: ["NONE", "PENDING", "ALLOWED", "BLOCKED", "TIMED_OUT"] },
          escalation: { type: "object", additionalProperties: true, description: "Escalation record with status, requestedAt, decidedAt, and timeoutSeconds." },
        },
        additionalProperties: true,
      },
      policy: {
        type: "object",
        description: "Offline gate policy: allowSurfaces, forbiddenPatterns, maxTextChars, requireDigest, requirePolicyBinding, requireReceiptBinding, requireReplayKey, requiredCapability, requiredCapabilityDigest, policyDigest, maxArtifactAgeSeconds, requireEscalation, escalationTimeoutSeconds.",
        additionalProperties: true,
      },
      priorReceipts: { type: "array", items: { type: "object", additionalProperties: true }, description: "Prior gate receipts for replay and idempotency checks; defaults to outbound.actions when file is available." },
      now: { type: "number", description: "Optional deterministic current time in epoch ms." },
      reason: reasonProperty,
      dryRun: dryRunProperty,
      confirm: confirmProperty,
      receiptId: { type: "string" },
      asOf: asOfProperty,
      timelineEntry: timelineEntryProperty,
    }, ["artifact"]),
  },
];

export async function callTool(name, args = {}) {
  switch (name) {
    case "observatory_read": return readObservatory(args);
    case "observatory_crud": return crudObservatory(args);
    case "observatory_validate": return { file: args.file ?? null, validation: validateData(loadData(args.file)) };
    case "observatory_sweep_stale": return sweepStale(args);
    case "observatory_banner": return updateBanner(args);
    case "observatory_derive_map": return deriveMap(args);
    case "observatory_publish_gate": return publishGate(args);
    default: throw new Error(`unknown tool: ${name}`);
  }
}

export function formatToolContent(result) {
  if (typeof result === "string") return result;
  return JSON.stringify(result, null, 2);
}
