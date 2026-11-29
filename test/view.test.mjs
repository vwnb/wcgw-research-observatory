import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createViewServer } from "../scripts/serve-view.mjs";

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataFile = path.join(projectRoot, "fixtures", "data.js");
const logoFile = path.join(projectRoot, "logo_naked1.png");

test("bundled view serves the dashboard and data.js on loopback", async () => {
  const server = createViewServer({ dataFile });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const indexResponse = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(indexResponse.status, 200);
    assert.match(indexResponse.headers.get("content-type"), /text\/html/);
    const html = await indexResponse.text();
    assert.doesNotMatch(html, /http-equiv="refresh"/);
    assert.doesNotMatch(html, /<meta[^>]+content="5"/);
    assert.match(html, /Could not load \.\/data\.js/);
    assert.match(html, /\.\/data\.js\?cb=/);
    assert.match(html, /function captureViewState\(\)/);
    assert.match(html, /function restoreViewState\(state\)/);
    assert.match(html, /function parseDataText\(text\)/);
    assert.match(html, /async function refreshData\(\)/);
    assert.match(html, /if \(text === currentDataText\) return/);
    assert.match(html, /setInterval\(refreshData, 3000\)/);
    assert.match(html, /const UI_PAUSE_MS = 15000;/);
    assert.match(html, /let refreshPausedUntil = 0;/);
    assert.match(html, /let pointerPaused = false;/);
    assert.match(html, /function uiPaused\(\)/);
    assert.match(html, /function setPointerPaused\(value\)/);
    assert.match(html, /function armUiPause\(\)/);
    assert.match(html, /root\.addEventListener\("mouseenter"/);
    assert.match(html, /root\.addEventListener\("mouseleave"/);
    assert.match(html, /document\.addEventListener\("pointerdown", pauseUiRefresh/);
    assert.match(html, /" · UI refresh paused"/);
    assert.doesNotMatch(html, /UI refresh paused " \+ remaining \+ "s/);
    assert.match(html, /function updateRefreshStatus\(\)/);
    assert.match(html, /function pauseUiRefresh\(\)/);
    assert.match(html, /function activate\(key, interactive\)/);
    assert.match(html, /button\.addEventListener\("click", \(\) => activate\(key, true\)\);/);
    assert.match(html, /activate\(order\[next\], true\);/);
    assert.match(html, /if \(interactive\) pauseUiRefresh\(\);/);
    assert.match(html, /root\.querySelectorAll\("details > summary"\)\.forEach\(summary => \{/);
    assert.match(html, /summary\.addEventListener\("click", \(\) => pauseUiRefresh\(\)\);/);
    assert.match(html, /if \(uiPaused\(\)\) return;/);
    assert.match(html, /id: "refresh-status", className: "refresh-status"/);
    assert.match(html, /updateRefreshStatus\(\);/);
    assert.match(html, /"data-state-key": "outbound-writes-index"/);
    assert.match(html, /"data-state-key": "gate-history"/);
    assert.match(html, /"data-state-key": "earlier-moments"/);
    assert.match(html, /restoreViewState\(state\);/);
    assert.match(html, /function buildMapEdges/);
    assert.match(html, /function graphRelativeMapHeight\(nodes\)/);
    assert.match(html, /const MAP_CLUSTER_MAX = 8;/);
    assert.match(html, /function kMeansClusters\(nodes\)/);
    assert.match(html, /function kMeansPreferredPositions\(nodes, width, height\)/);
    assert.match(html, /const layout = kMeansPreferredPositions\(nodes, width, height\)/);
    assert.match(html, /const columns = Math\.min\(clusters\.length, Math\.max\(1, Math\.floor\(width \/ 210\)\)\);/);
    assert.match(html, /const maxClusterSize = clusters\.reduce\(\(max, cluster\) => Math\.max\(max, cluster\.length\), 1\);/);
    assert.match(html, /className: "cluster-area"/);
    assert.match(html, /className: "cluster-badge"/);
    assert.match(html, /Thread map — k-means layout/);
    assert.match(html, /Dashed frames and C labels mark deterministic coordinate-based clusters shown as vertical lanes/);
    assert.match(html, /--map-height:/);
    assert.match(html, /className: "header-brand"/);
    assert.match(html, /src: "\/logo_naked1\.png", alt: "WCGW Software logo"/);
    assert.match(html, /href: "https:\/\/wcgw\.world", target: "_blank", rel: "noopener", text: "By WCGW Software"/);
    assert.match(html, /const children = \[header, now, gateSection\(d\.outbound\), run, map, timeline, tabs, footer\];/);
    assert.match(html, /function byUpdatedDesc\(items\)/);
    assert.match(html, /return bTime - aTime \|\| a\.index - b\.index;/);
    assert.match(html, /const visibleResults = byUpdatedDesc\(/);
    assert.match(html, /const visibleSurface = byUpdatedDesc\(/);
    assert.match(html, /const freshnessBasis = basis && basis\.freshness \? basis\.freshness : basis;/);
    assert.match(html, /\.card-note \{ display: block; white-space: pre-wrap; overflow-wrap: anywhere; \}/);
    assert.match(html, /make\("div", \{ className: "small card-note", text \}\)/);
    assert.doesNotMatch(html, /-webkit-line-clamp: 3/);
    assert.doesNotMatch(html, /text\.length > 190/);
    assert.doesNotMatch(html, /Full note/);

    const dataResponse = await fetch(`http://127.0.0.1:${port}/data.js`);
    assert.equal(dataResponse.status, 200);
    assert.match(dataResponse.headers.get("content-type"), /javascript/);
    const servedData = await dataResponse.text();
    assert.equal(servedData, await readFile(dataFile, "utf8"));
    const sandbox = { window: {} };
    vm.runInNewContext(servedData, sandbox);
    const data = sandbox.window.AGENT_ACTIVITY_DATA;
    for (const key of ["title", "sourceNote", "current", "run", "timeline", "cardMeta", "cards", "surface", "map", "outbound", "footer", "archive"]) {
      assert.ok(key in data, key);
    }
    assert.ok(data.current.value);
    assert.ok(data.run.steps !== undefined);
    assert.ok(Array.isArray(data.timeline));
    assert.ok(Array.isArray(data.cards));
    assert.ok(Array.isArray(data.surface.cards));
    assert.ok(Array.isArray(data.map.nodes));
    assert.ok(data.map.legend);
    assert.ok(data.map.nodes.every(item => item.tag));
    assert.ok(data.cardMeta.freshness);
    assert.ok(data.surface.freshness);
    assert.ok(data.map.freshness);

    const logoResponse = await fetch(`http://127.0.0.1:${port}/logo_naked1.png`);
    assert.equal(logoResponse.status, 200);
    assert.match(logoResponse.headers.get("content-type"), /image\/png/);
    assert.deepEqual(Buffer.from(await logoResponse.arrayBuffer()), await readFile(logoFile));

    const missing = await fetch(`http://127.0.0.1:${port}/missing`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
