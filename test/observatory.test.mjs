import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildThreadMap } from "../lib/derive-map.mjs";
import { crudObservatory, deriveMap, loadData, prepareDataForWrite, publishGate, readObservatory, sweepStale, updateBanner, validateData, writeDataAtomic } from "../lib/observatory.mjs";
import { evaluatePublishGate } from "../lib/publish-gate.mjs";
import { digestText } from "../lib/util.mjs";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceDataFile = process.env.OBSERVATORY_DATA_FILE || path.join(projectRoot, "fixtures", "data.js");

async function withTempData(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "research-observatory-mcp-"));
  const file = path.join(directory, "data.js");
  await copyFile(sourceDataFile, file);
  try {
    await run(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("source observatory validates", () => {
  const validation = validateData(loadData(sourceDataFile));
  assert.equal(validation.ok, true, JSON.stringify(validation.issues));
});

test("load and serialize roundtrip validates", async () => {
  await withTempData(async (file) => {
    const data = loadData(file);
    await writeDataAtomic(file, data);
    assert.equal(validateData(loadData(file)).ok, true);
  });
});

test("observatory writes refresh the thread map deterministically", async () => {
  await withTempData(async (file) => {
    const asOf = "2026-11-28T10:05:00Z";
    await crudObservatory({
      file,
      action: "create",
      collection: "cards",
      item: { title: "__map_refresh__", text: "temporary card", updated: asOf },
      reason: "test map refresh",
      asOf,
      dryRun: false,
      confirm: true,
    });
    const once = loadData(file);
    assert.equal(once.snapshot, asOf);
    assert.equal(once.map.asOf, asOf);
    assert.ok(once.map.nodes.length > 0);
    const coordinates = new Set(once.map.nodes.map((node) => `${node.x},${node.y}`));
    for (const line of once.map.lines) {
      assert.equal(coordinates.has(`${line[0]},${line[1]}`), true);
      assert.equal(coordinates.has(`${line[2]},${line[3]}`), true);
    }

    await crudObservatory({
      file,
      action: "update",
      collection: "cards",
      key: "__map_refresh__",
      patch: { text: "updated for refresh" },
      reason: "test map refresh",
      asOf,
      dryRun: false,
      confirm: true,
    });
    const twice = loadData(file);
    assert.equal(JSON.stringify(twice.map.nodes), JSON.stringify(once.map.nodes));
    assert.equal(JSON.stringify(twice.map.lines), JSON.stringify(once.map.lines));
    assert.equal(validateData(twice).ok, true);
  });
});

test("write preparation validates the refreshed thread map", async () => {
  await withTempData(async (file) => {
    const data = loadData(file);
    data.snapshot = "not-a-time";
    data.map.nodes.push({ id: "source-node-no-updated", x: 99991, y: 99992, label: "No updated", tag: "thread", className: "", stale: false });
    assert.equal(validateData(data).ok, true);
    assert.throws(() => prepareDataForWrite(data), /validation failed/);
  });
});

test("thread map refresh preserves source-owned fields", async () => {
  await withTempData(async (file) => {
    const asOf = "2026-11-28T10:06:00Z";
    const label = "source label ".repeat(20).trim();
    const item = {
      id: "source-node-preserve",
      x: 88881,
      y: 88882,
      label,
      tag: "source-tag",
      className: "source-class",
      href: "https://example.com/source-node",
      updated: asOf,
      stale: true,
    };

    await crudObservatory({
      file,
      action: "create",
      collection: "mapNodes",
      item,
      reason: "test source field preservation",
      asOf,
      dryRun: false,
      confirm: true,
    });

    const saved = loadData(file).map.nodes.find((node) => node.id === item.id);
    assert.ok(saved);
    assert.equal(saved.label, item.label);
    assert.equal(saved.tag, item.tag);
    assert.equal(saved.className, item.className);
    assert.equal(saved.href, item.href);
    assert.equal(saved.updated, item.updated);
    assert.equal(saved.stale, true);
    assert.equal(saved.x, item.x);
    assert.equal(saved.y, item.y);
  });
});

test("crud dry-run does not write and confirmed write does", async () => {
  await withTempData(async (file) => {
    const item = { title: "__mcp_test__", text: "temporary card", updated: "2026-11-28T09:00:00Z" };
    const before = await readFile(file, "utf8");

    const plan = await crudObservatory({ file, action: "create", collection: "cards", item, reason: "test create", dryRun: true });
    assert.equal(plan.changed, true);
    assert.equal(await readFile(file, "utf8"), before);

    await assert.rejects(
      crudObservatory({ file, action: "create", collection: "cards", item, reason: "test create", dryRun: false }),
      /confirm:true/,
    );

    const created = await crudObservatory({ file, action: "create", collection: "cards", item, reason: "test create", dryRun: false, confirm: true });
    assert.equal(created.changed, true);
    const found = await readObservatory({ file, collection: "cards", key: "__mcp_test__" });
    assert.equal(found.found, true);

    const updated = await crudObservatory({ file, action: "update", collection: "cards", key: "__mcp_test__", patch: { text: "updated" }, reason: "test update", dryRun: false, confirm: true });
    assert.equal(updated.changed, true);
    assert.equal((await readObservatory({ file, collection: "cards", key: "__mcp_test__" })).items[0].text, "updated");

    const deleted = await crudObservatory({ file, action: "delete", collection: "cards", key: "__mcp_test__", reason: "test delete", dryRun: false, confirm: true });
    assert.equal(deleted.changed, true);
    assert.equal((await readObservatory({ file, collection: "cards", key: "__mcp_test__" })).found, false);
  });
});

test("banner update dry-run does not write and confirmed write does", async () => {
  await withTempData(async (file) => {
    const patch = { "current.display": "10:00Z", "run.status": "test status", "run.writes": 19 };
    const before = await readFile(file, "utf8");

    const plan = await updateBanner({
      file,
      patch,
      reason: "test banner",
      asOf: "2026-11-28T10:00:00Z",
      dryRun: true,
    });
    assert.equal(plan.changed, true);
    assert.equal(plan.file, null);
    assert.equal(await readFile(file, "utf8"), before);

    await assert.rejects(
      updateBanner({ file, patch, reason: "test banner", dryRun: false }),
      /confirm:true/,
    );
    await assert.rejects(
      updateBanner({ file, patch: { "archive.bad": "x" }, reason: "test banner", dryRun: true }),
      /unsupported banner patch path/,
    );

    const applied = await updateBanner({
      file,
      patch,
      reason: "test banner",
      asOf: "2026-11-28T10:00:00Z",
      dryRun: false,
      confirm: true,
    });
    assert.equal(applied.changed, true);
    assert.equal(applied.file, file);
    const data = loadData(file);
    assert.equal(data.current.display, "10:00Z");
    assert.equal(data.run.status, "test status");
    assert.equal(data.run.writes, 19);
    assert.equal(data.snapshot, "2026-11-28T10:00:00Z");
    assert.equal(data.run.asOf, "2026-11-28T10:00:00Z");
    assert.equal(validateData(data).ok, true);
  });
});

test("stale sweep archives stale items and drops orphan lines", async () => {
  await withTempData(async (file) => {
    await crudObservatory({
      file,
      action: "create",
      collection: "mapNodes",
      item: { tag: "test", className: "", x: 9999, y: 9999, label: "stale test node a", updated: "2026-11-01T00:00:00Z", stale: true },
      reason: "test stale node",
      dryRun: false,
      confirm: true,
    });
    await crudObservatory({
      file,
      action: "create",
      collection: "mapNodes",
      item: { tag: "test", className: "", x: -9999, y: -9999, label: "stale test node b", updated: "2026-11-01T00:00:00Z", stale: true },
      reason: "test stale node",
      dryRun: false,
      confirm: true,
    });
    await crudObservatory({
      file,
      action: "create",
      collection: "mapLines",
      item: [9999, 9999, -9999, -9999],
      reason: "test stale line",
      dryRun: false,
      confirm: true,
    });

    const plan = await sweepStale({ file, reason: "test sweep", dryRun: true, surfaces: ["mapNodes", "timeline"], archiveKey: "2026-11-28T10:00:00Z" });
    assert.equal(plan.changed, true);
    assert.ok(plan.counts.mapNodes >= 2);
    assert.ok(plan.counts.mapLines >= 1);
    assert.equal(Boolean(loadData(file).archive["2026-11-28T10:00:00Z"]), false);

    const applied = await sweepStale({ file, reason: "test sweep", dryRun: false, confirm: true, surfaces: ["mapNodes", "timeline"], archiveKey: "2026-11-28T10:00:00Z" });
    assert.equal(applied.changed, true);
    const data = loadData(file);
    assert.equal(Boolean(data.archive["2026-11-28T10:00:00Z"]), true);
    assert.equal(data.map.nodes.some((node) => node.x === 9999 && node.y === 9999), false);
    assert.equal(data.map.nodes.some((node) => node.x === -9999 && node.y === -9999), false);
    assert.equal(data.map.lines.some((line) => line[0] === 9999 || line[2] === 9999 || line[0] === -9999 || line[2] === -9999), false);
    assert.equal(data.timeline.some((entry) => entry.id === "stale-consolidation-2026-11-28T10:00:00Z"), true);
    assert.equal(validateData(data).ok, true);
  });
});

test("thread map merge adds each derived line once", async () => {
  await withTempData(async (file) => {
    const args = {
      file,
      mode: "merge",
      sourceData: [
        { id: "merge-root", title: "Merge root", surface: "Test", updated: "2026-11-28T09:00:00Z" },
        { id: "merge-child", parentId: "merge-root", title: "Merge child", surface: "Test", updated: "2026-11-28T09:01:00Z" },
      ],
      spacingX: 1000,
      spacingY: 1000,
      reason: "test derived line merge",
      asOf: "2026-11-28T09:02:00Z",
      dryRun: false,
      confirm: true,
    };
    const before = loadData(file).map.lines.length;
    const first = await deriveMap(args);
    assert.equal(first.counts.lines, 1);
    assert.equal(loadData(file).map.lines.length, before + 1);
    await deriveMap(args);
    assert.equal(loadData(file).map.lines.length, before + 1);
    assert.equal(validateData(loadData(file)).ok, true);
  });
});

test("explicit derived map writes keep their own layout", async () => {
  await withTempData(async (file) => {
    const asOf = "2026-11-28T09:03:00Z";
    await deriveMap({
      file,
      mode: "replace",
      sourceData: [{ id: "replace-root", title: "Replace root", surface: "Test", updated: asOf }],
      spacingX: 77,
      spacingY: 11,
      reason: "test derived replace",
      asOf,
      dryRun: false,
      confirm: true,
    });
    const data = loadData(file);
    assert.equal(data.map.nodes.length, 1);
    assert.equal(data.map.nodes[0].x, 0);
    assert.equal(data.map.nodes[0].y, 0);
    assert.equal(data.map.nodes[0].label, "Test / Replace root");
    assert.equal(data.map.lines.length, 0);
    assert.equal(data.map.asOf, asOf);
    assert.equal(validateData(data).ok, true);
  });
});

test("thread map derivation is deterministic", () => {
  const threads = [
    { id: "child-b", parentId: "root", title: "B", surface: "1F916", updated: "2026-11-28T08:00:00Z" },
    { id: "root", title: "Root", surface: "Research", updated: "2026-11-28T07:00:00Z" },
    { id: "child-a", parentId: "root", title: "A", surface: "Affix", updated: "2026-11-28T08:01:00Z" },
  ];
  const first = buildThreadMap(threads, { asOf: "2026-11-28T09:00:00Z" });
  const second = buildThreadMap(threads, { asOf: "2026-11-28T09:00:00Z" });
  assert.deepEqual(first, second);
  assert.equal(first.counts.nodes, 3);
  assert.equal(first.counts.lines, 2);
  const coordinates = new Set(first.nodes.map((node) => `${node.x},${node.y}`));
  for (const line of first.lines) {
    assert.equal(coordinates.has(`${line[0]},${line[1]}`), true);
    assert.equal(coordinates.has(`${line[2]},${line[3]}`), true);
  }
});

test("publish gate blocks unmatched approval and allows exact approval", () => {
  const artifact = { surface: "1F916", target: "post-123", text: "Exact text" };
  const digest = digestText("1F916\npost-123\nExact text");
  const blocked = evaluatePublishGate({ artifact, approval: { digest: "bad" } });
  assert.equal(blocked.outcome, "BLOCK");
  assert.equal(blocked.sent, false);

  const allowed = evaluatePublishGate({
    artifact,
    approval: { digest, target: "post-123", surface: "1F916", action: "send", expiresAt: "2999-01-01T00:00:00Z" },
  });
  assert.equal(allowed.outcome, "ALLOW");
  assert.equal(allowed.digest, digest);
});

test("publish gate escalates pending decisions and refuses unsafe replay", () => {
  const artifact = { surface: "1F916", target: "post-123", text: "Exact text" };
  const digest = digestText("1F916\npost-123\nExact text");
  const expiresAt = "2999-01-01T00:00:00Z";

  const pending = evaluatePublishGate({ artifact, approval: { digest, expiresAt, escalationStatus: "PENDING" } });
  assert.equal(pending.outcome, "ESCALATE");
  assert.equal(pending.escalation.status, "PENDING");
  assert.equal(pending.canRecord, false);

  const timedOut = evaluatePublishGate({
    artifact,
    approval: { digest, expiresAt, escalation: { status: "PENDING", requestedAt: "2026-11-28T08:00:00Z" } },
    policy: { escalationTimeoutSeconds: 60 },
    now: Date.parse("2026-11-28T09:00:00Z"),
  });
  assert.equal(timedOut.outcome, "ESCALATE");
  assert.equal(timedOut.escalation.status, "TIMED_OUT");

  const replay = evaluatePublishGate({
    artifact,
    approval: { digest, expiresAt, replayKey: "post-123" },
    priorReceipts: [{ id: "prior", replayKey: "post-123", artifactDigest: digest, sent: true }],
  });
  assert.equal(replay.outcome, "BLOCK");

  const idempotent = evaluatePublishGate({
    artifact,
    approval: { digest, expiresAt, replayKey: "post-123" },
    priorReceipts: [{ id: "prior", replayKey: "post-123", artifactDigest: digest, sent: false }],
  });
  assert.equal(idempotent.outcome, "ALLOW");
  assert.equal(idempotent.replay.idempotent, true);
});

test("publish gate record writes a tamper-evident not-sent receipt", async () => {
  await withTempData(async (file) => {
    const artifact = { surface: "1F916", target: "post-123", text: "Exact text" };
    const digest = digestText("1F916\npost-123\nExact text");
    const result = await publishGate({
      file,
      action: "record",
      artifact,
      approval: { digest, action: "send", expiresAt: "2999-01-01T00:00:00Z" },
      reason: "test gate receipt",
      dryRun: false,
      confirm: true,
    });
    assert.equal(result.recorded, true);
    assert.equal(result.sent, false);
    assert.ok(result.payloadHash);
    assert.ok(result.chainHash);
    const data = loadData(file);
    const receipt = data.outbound.actions.find((action) => action.id === result.receiptId);
    assert.equal(receipt?.status, "gate-allowed-not-sent");
    assert.equal(receipt?.artifactDigest, digest);
    assert.equal(receipt?.payloadHash, result.payloadHash);
    assert.equal(receipt?.chainHash, result.chainHash);
    assert.equal(receipt?.sent, false);
    assert.equal(validateData(data).ok, true);
  });
});

test("MCP stdio server lists tools and validates data", async () => {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: projectRoot,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, OBSERVATORY_DATA_FILE: sourceDataFile },
  });
  const output = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  output.on("line", (line) => {
    const message = JSON.parse(line);
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
  });

  let nextId = 1;
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, (error) => {
      if (error) reject(error);
    });
  });

  try {
    const init = await request("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "research-observatory");
    const listed = await request("tools/list", {});
    const names = listed.result.tools.map((tool) => tool.name);
    assert.deepEqual(names, [
      "observatory_read",
      "observatory_crud",
      "observatory_banner",
      "observatory_validate",
      "observatory_sweep_stale",
      "observatory_derive_map",
      "observatory_publish_gate",
    ]);
    const called = await request("tools/call", { name: "observatory_validate", arguments: {} });
    assert.equal(called.result.isError, false);
    assert.match(called.result.content[0].text, /"ok": true/);
  } finally {
    child.kill("SIGTERM");
    output.close();
  }
});
