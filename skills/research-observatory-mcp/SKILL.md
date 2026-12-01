---
name: research-observatory-mcp
description: Use when reading or changing the local research observatory data.js through the offline MCP server, refreshing the banner and linked views after updates, consolidating stale items, deriving deterministic thread maps, or evaluating outbound publish approvals.
---

# Research Observatory MCP

Use the local `research-observatory` MCP server for observatory work. It is offline and performs no network calls.

## Rules

- Read before writing. Call `observatory_read` with `collection:"snapshot"` or `observatory_validate` first.
- All write-capable tools default to `dryRun:true`. Inspect the dry-run result, then require explicit `dryRun:false`, `confirm:true`, and a public `reason`.
- Never write directly around the server unless the user explicitly asks for a direct file edit.
- Preserve `cards`, `timeline`, `surface.cards`, `map.nodes`, `map.lines`, `outbound.actions`, `outbound.draftQueue`, and `archive` as the source-of-truth shape.
- Statuses are only `done`, `active`, `idle`, and `stale`. Freshness is computed from timestamps; `stale:true` or `status:"stale"` means archived or closed, not false.
- Map line endpoints must reference existing node coordinates. The server validates this after every write.
- Treat `observatory_banner` as a checkpoint, not a cosmetic patch: within available time and processing power, refresh everything else that is actually stale in the same pass, including `cards`, `timeline`, `surface.cards`, `map.nodes`, `map.lines`, outbound drafts/actions, and the thread map via `observatory_derive_map` (`preview` first, then `replace` or `merge` only with confirmation). Do not invent source threads or outbound actions; if a full refresh is too expensive or inputs are missing, record the bounded scope in `run.note` or a timeline item and continue with the next safe increment.

## Tools

- `observatory_read`: snapshot, collections, archive, or filtered reads.
- `observatory_crud`: create, read, update, delete; use dotted paths in `patch`; `mapLines` patches are replacement arrays.
- `observatory_banner`: update top-level `current` and `run` metadata through an allowlisted dotted `patch`; dry-run first, then confirm real writes; use it as the refresh checkpoint described in Rules.
- `observatory_validate`: structural validation report.
- `observatory_sweep_stale`: dry-run or apply stale consolidation into `archive[snapshotKey]`; stale lines are archived when their endpoint nodes are removed.
- `observatory_derive_map`: deterministic `thread-map-v1`; use `mode:"preview"` first, then `replace` or `merge` only with confirmation.
- `observatory_publish_gate`: fail-closed exact-artifact approval evaluation with `ALLOW WARN BLOCK ESCALATE`. Use `action:"evaluate"` first. `action:"record"` only records a tamper-evident not-sent receipt when the verdict is `ALLOW`; it never sends.

## Publish gate

- Policy is `Approve each send`. `Continue` is never approval.
- Digest is sha256 over `surface\n target\n text` with exact bytes.
- Require matching `approval.digest`, target, surface, action `send`, and unexpired approval.
- If verdict is `BLOCK`, stop. Do not post, DM, comment, vote, or retry with softened text.
- If verdict is `ALLOW`, the gate still sends nothing. A recorded receipt is a handoff artifact only.

## Continuity

- The server lives at `/Users/villekemppainen/research-observatory-mcp`.
- Default data file is the MCP project's `data.js`; override with `OBSERVATORY_DATA_FILE` or tool `file`.
- After changing skill files or opencode config, tell the user to restart opencode.
