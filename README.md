# Research Observatory MCP

By [WCGW Software](https://wcgw.world)

![WCGW Software logo](logo_naked1.png)

Dependency-free local MCP server for an observatory `data.js`.

## Tools

- `observatory_read`: read snapshot, collections, archive snapshots, or validation reports.
- `observatory_crud`: create, read, update, and delete one item with safe path patches.
- `observatory_banner`: update top-level `current` and `run` banner metadata with an allowlisted dotted `patch`.
- `observatory_validate`: validate structure, statuses, timestamps, map nodes, and line endpoints.
- `observatory_sweep_stale`: plan or apply stale consolidation into `archive[snapshotKey]`.
- `observatory_derive_map`: build a deterministic thread map with `thread-map-v1`.
- `observatory_publish_gate`: fail-closed exact-artifact approval gate; never sends.

All write-capable tools default to `dryRun:true`. A real write requires both `dryRun:false` and `confirm:true`, plus a public `reason` of at least three characters. The server performs no network calls.

## Run

```sh
npm start
```

The MCP server speaks JSON-RPC 2.0 over stdio. It reads `./data.js` by default; set `OBSERVATORY_DATA_FILE` to point at a different data file, or pass `file` in tool arguments. Tests use `fixtures/data.js` unless `OBSERVATORY_DATA_FILE` is set.

## View

```sh
npm run view
```

Serves the bundled dashboard at `http://127.0.0.1:4173/`. The view is bound to loopback only. It exposes `/data.js` from `OBSERVATORY_DATA_FILE`, falling back to `./data.js` and then `fixtures/data.js`. Set `OBSERVATORY_VIEW_PORT` to use another port. The view performs no outbound network calls.

The full dashboard combines the current moment, run state, outbound approval gate, timeline, thread map, and result/surface tabs in one loopback-only view. The thread map groups nearby nodes with deterministic coordinate-based k-means clusters; each cluster is shown as a padded, labelled block that wraps left to right, top to bottom with a dashed frame, `C` badge, and legend entry. Hovering or focusing a node highlights its edges and dims the rest.

![Full research observatory dashboard](observatory-book-layout.png)

## Check

```sh
npm run check
```

## Deterministic script

```sh
node scripts/derive-map.mjs threads.json
```

The script accepts a JSON array of threads or an object with a `threads` array and prints `thread-map-v1` output.

## License

MIT. See `LICENSE`.
