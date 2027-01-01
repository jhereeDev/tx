# AI conversation record

## Storage and delivery

The live delivery room remains the only queue. Its switch, limits and delivery rules are unchanged. Public message facts are copied to TX's own `terminal-sessions/talk-history/<project hash>/history.json`, never to project files. WSL uses the helper's own `terminal_bridge::linux_base()`. Windows path prefixes are normalized before hashing.

The versioned JSON record holds messages, summaries, per-room high-water marks and revisions. Room UUID + generation + numeric IDs prevent collisions across windows and damaged/restarted rooms. The exchange key also includes its first retained message ID: deleting an exchange makes a later continuation a new summary target, so a late summary cannot restore deleted text.

A room snapshot is captured **after releasing the delivery lock**. The history lock waits at most 50 ms; contention or I/O errors retry on subsequent room access/history reads. Nothing is printed to stderr because Claude's wait hook uses stderr as a message transport. Monotonic snapshot revisions reject stale writers. A small per-room successful-capture marker skips unchanged snapshots. Only public message changes advance that revision; terminal status changes alone do not rewrite the archive.

A cross-process fs2 lock protects read/modify/write. The same-directory staging file is flushed then atomically replaced (MoveFileExW on Windows). Bounds per project: 30 days, 2,000 messages, 8 MiB JSON. Oldest records are removed first, sorting timestamp/room/numeric ID. High-water marks prevent deleted/evicted messages returning. Cleanup runs on archive access and sweeps other projects when a room starts. Desktop startup also calls `prune_history(base)` when the app data folder is ready.

History never replays anything into a terminal. When a window ended mid-delivery, the record says **Delivery unconfirmed**, not Not delivered. Delete removes history text and summaries; the confirmation explains that separate delivery copies may remain until TX restarts and already queued messages may still arrive. Filesystem backups are not securely erased.

## Main-window interface

`createTalk` keeps its existing main.ts interface. The Conversations button works with the messaging switch off. The frontend calls `terminal_talk_history({given})`; all requests carry the displayed `project`. Native history also verifies the canonical root before any deletion.

Requests:
- `{project, after?}`: read; an unchanged revision returns `{unchanged:true, rev}` without message text.
- `{project, delete: exchangeKey}`: delete the retained conversation.
- `{project, deleteAll:true}`: clear retained history, including buffered updates.
- `{project, summary:{exchange,text,source}}`: attach a bounded 2,000-character summary to an existing exchange. It is labelled small-AI output and may be out of date. Never treat it as delivery/task-success evidence.

The registered desktop commands `terminal_talk_history` and `terminal_talk_export` require the main window. History validates the displayed project against the open workspace before forwarding to the WSL helper. They are not MCP tools or phone/network RPCs.

Export stays on the desktop: Export opens an exact plain-text Markdown preview, then Save opens the native file picker and permits only .md. Browser-only previews download that exact text. No automatic export or external sending. Message lines are indented code in Markdown; the UI uses textContent only.

## Reading behavior

Exchanges show sender/recipient, first two rendered lines, Show all, AI filter, search, waiting/failure/needs-user marks. Stable participant IDs survive label changes within a room. Outcomes count messages and confirmed deliveries/failures/waiting timestamps; they do not infer that a reply answered every earlier question.

New arrivals and status changes are buffered behind Show updates. The list does not rerender while the user reads; explicit refresh preserves a visible message anchor. Deletions from another window remove visible text promptly. Poll responses are invalidated before and after deletion, polling pauses during it, and project changes close child confirmation/export dialogs. Search is debounced. Unchanged polls carry only a revision.

## Implementation

See [history storage](../src-tauri/src/terminal_talk_history.rs), [delivery](../src-tauri/src/terminal_talk.rs) and [conversation view](../src/talk.ts). Automated cases are in [history browser tests](../tests/talk-history.spec.ts) and the Rust history module.
