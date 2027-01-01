# Undo one prompt — window/Rust contract

For copy cards, include `copyName` in list/scan/preview/apply; omitting it selects the project. beforePrompt resolves its copy from the session, never from caller-supplied paths. All actions use main-window IPC `prompt_undo({given})`. WSL forwards the same action to the helper. The workspace is taken from the open window; a supplied folder is never authority. TX-managed copies resolve through copies.rs every time. No Git command changes the index, branch or history. The feature also works without Git.

## Capture and identity

A point has `{id,sessionId,conversationId,turnId,sourceId,copyName,created,state,reason,ambiguous,chat}`. IDs are opaque. `state` is `capturing`, `ready`, `unavailable`, `applied`, or `interrupted`. Reasons are `{code,text}`. `chat` is initially `{mode:"filesOnly",text:"Only the files go back. The AI still remembers this prompt."}`. No prompt text or secret/ignored path is returned by this feature. The window matches sourceId/turnId to its existing prompt display.

Capture happens before submission, never from a later transcript scan pretending to be a before-state. `beforePrompt` is called before the window sends a complete prompt, with `{sessionId}`; it returns `{pointId,state,reason}`. Terminal input and supported synchronous UserPromptSubmit hooks also prepare a point. Duplicate observations bind to one turn. `scan` reconciles actual task_capture turn IDs/completion and returns the same list as `list`. Call it while terminals are open and after a turn completes. A turn without a pre-submission capture has state unavailable and a plain explanation. Unknown completion cannot authorize undo. Capture itself never calls an AI.

The synchronous Claude/Grok Stop hook saves the end image, then the normal capture adapter validates completion. A polled end boundary (including Codex) is marked ambiguous and requires explicit file selection. The whole eligible folder is observed before and after the turn; only changed entries appear. This is temporal attribution, not proof of which process wrote a file. Overlapping builders, uncertain turn boundaries or interrupted capture mark attribution ambiguous; those entries are not selected by default. The window says “TX cannot tell which AI changed these files. Choose only the ones you want to put back.” Selecting a file does not override a later-change conflict. A missing or removed copy refuses work; paths never fall back to its parent.

## Actions

- `list` / `scan`: `{sessionId?}` -> `{points:[Point],limits:{maxFileBytes,maxFiles,maxPointBytes,maxStoreBytes,keep,maxAgeDays}}`.
- `beforePrompt`: `{sessionId}` -> `{pointId,state,reason}`. Its optional `notice` is informational: the terminal-write backend injects it, so the window must not prepend it a second time. The window must await it before sending; unavailable capture does not prevent the user's prompt, but must not show Undo as available.
- `preview`: `{pointId}` -> `{previewId,pointId,expiresAt,files:[{path,change,eligible,selected,reason}],chat,reason}`. `change` is `modified`, `created`, or `deleted`. Later edits are `eligible:false,selected:false` with reason “This file changed again, so TX will leave it.” Ambiguous entries remain eligible but unselected. Preview does not change files.
- `apply`: `{previewId,paths:[string],confirmed:true}` -> `{operationId,state,restored:[string],left:[{path,reason}],undoPointId,chat,noticePending}`. Empty selection does nothing. Preview expires after five minutes and is single-use. The server binds every selected path to its preview. The point's AI must be finished at both preview and apply; new input invalidates the plan. Current file identity/content and scope are checked again immediately before each write. Conflicts are left untouched and named. A changed ignore rule excludes a file even if it was previously eligible. The explicit click authorizes removal of unchanged files created by this turn only.
- To undo the undo, use `preview` and `apply` on `undoPointId`; the same later-edit checks apply. No separate destructive shortcut.

The window must show the file list and memory warning before its one Apply click. It must never automatically select ambiguous files. Apply may finish partially when files change or an I/O error occurs. Results say which files actually changed; do not label a partial result fully undone. Recovery is saved before the first mutation. Interrupted operations are not replayed at restart; their recovery point remains available.

## Safety and storage

Only regular files inside the validated folder are eligible. Links, reparse points, special files, Git metadata, dependency/build folders, ignored files and secret filenames are excluded before content is read. Secret-looking text is excluded from storage and UI; no excluded names or text enter responses. Unknown/binary/oversized content is not silently treated as absent. Exclusion is deliberately conservative; negation rules do not force a secret or generated file into capture. Unreadable ignore policy fails closed. Existing snapshots.rs and git_control checkpoints are not reused blindly: the former requires Git and the latter is designed for repository operations and can hold material unsuitable for this feature.

Default bounds: 2 MiB per file, 10,000 eligible files, 32 MiB per before/after capture, 256 MiB per folder store, 30 completed points, 14 days. Old completed points are cleaned oldest first. Active points, live previews and unfinished recovery are protected; capture refuses when protected data exhausts the allowance. All operations use a short per-folder interprocess lock. Restore never intentionally overwrites a changed destination: it compares the saved after-state, stages the old destination safely and installs with no-replace semantics. It cannot promise filesystem transactions against arbitrary uncooperative processes; uncertainty leaves a conflict/recovery record instead of silently reporting success. No filesystem-wide watcher or model subscription is needed.

After a successful restoration, a durable local notice lists only restored eligible paths. It must be included with the next prompt delivered to the same AI/conversation, not sent as a separate paid turn. Failed delivery retains it. No transcript files are rewritten. A new conversation in the same terminal retains its pending notice. A different terminal identity is not guessed to be the same AI. The UI displays whether that notice is pending.

## Initial example answers

```json
{"points":[{"id":"u1","sessionId":7,"conversationId":"conversation","turnId":"turn","sourceId":"prompt","copyName":null,"created":1798734600,"state":"ready","reason":{"code":"ready","text":"You can put back the files changed during this prompt."},"ambiguous":false,"chat":{"mode":"filesOnly","text":"Only the files go back. The AI still remembers this prompt."}}],"limits":{"maxFileBytes":2097152,"maxFiles":10000,"maxPointBytes":33554432,"maxStoreBytes":268435456,"keep":30,"maxAgeDays":14}}
```
```json
{"previewId":"p1","pointId":"u1","expiresAt":1798734900,"files":[{"path":"src/app.ts","change":"modified","eligible":true,"selected":true,"reason":{"code":"ready","text":"This file can be put back."}},{"path":"README.md","change":"modified","eligible":false,"selected":false,"reason":{"code":"changed","text":"This file changed again, so TX will leave it."}}],"chat":{"mode":"filesOnly","text":"Only the files go back. The AI still remembers this prompt."},"reason":{"code":"preview","text":"Choose the files to put back."}}
```
```json
{"operationId":"o1","state":"done","restored":["src/app.ts"],"left":[],"undoPointId":"u2","chat":{"mode":"filesOnly","text":"Only the files go back. The AI still remembers this prompt."},"noticePending":true}
```

## Limits and delivery

Undo restores files only; it does not rewind the AI conversation. Provider-specific selected-turn rewind has not been verified. Attribution of concurrent outside writes is uncertain, and filesystem operations are not transactions against arbitrary other processes. Killing TX between a write and its journal update can leave a protected recovery record and a conflict; restart never replays the operation.

Secret filtering recognizes filenames and key-like text, not every possible secret embedded in source. Unsupported complex ignore patterns refuse capture. Point manifests also have a 16 MiB ceiling. A plain folder does not invoke Git; a Git project uses a bounded read-only ignored-file query. A failed query makes capture unavailable.

The restore notice uses bracketed paste without Enter before the user's next input, with a 1.2-second delay on a real terminal. Lists over 1,000 characters use a local session file. Live CLI notice timing remains unverified. A different terminal identity does not inherit the notice automatically.

`terminal_write` returns null on ordinary success or a plain capture-failure reason when input was delivered without an undo point. Native and WSL routes use the same reply. The window shows “This prompt cannot be undone”. This is not a failed delivery and must not trigger a second send. Actual write failures remain errors.

See [prompt_undo.rs](../src-tauri/src/prompt_undo.rs), [capture adapters](../src-tauri/src/task_capture.rs), [Undo view](../src/undo.ts) and [browser tests](../tests/undo.spec.ts).
