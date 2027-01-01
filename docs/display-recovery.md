# Display recovery

Windows registers WebView2 ProcessFailed on the main WebView only. Browser exit and main renderer exit use the same restart path. An unresponsive renderer is left alone: a slow page answers again, and a restart would cut off every AI at work. GPU, utility and subframe failures are left to WebView2. No memory-exhaustion cause is inferred from these events.

The pure decision is `display_recovery::decide(kind, now, last)`. A shared, exclusively locked native data file reserves at most one automatic restart in 180 seconds across all TX processes. Corrupt records, lock failure and backwards clocks fail closed. It is persisted before launching a replacement. Repeated failure shows the native message: “TX had to close its window. Close other programs and start TX again.”

The callback only reads the event kind and starts a worker. Once failure is observed, page/window callbacks skip WebView bounds/memory calls and teardown. The worker allows native cleanup 12 seconds, including the asynchronous terminal cleanup phase. If cleanup is not confirmed, it shows the native message rather than opening duplicate writers. Otherwise it launches the current executable with an exact slot and parent PID, then exits without COM/window teardown. The replacement waits up to 30 seconds for that parent to exit before initializing Tauri, and must acquire that exact slot (never some other window’s drafts). Spawn failure also uses the native message. A one-shot slot marker arms the quiet frontend notice, so an updater retaining old arguments does not repeat it.

## Data and reopening

The renderer may already be dead: asking it to save would hang or invent a guarantee. The handler preserves the existing native draft recovery snapshots, CLI handoffs, workflow records and browser session storage. Native cleanup persists stopped workflow state through the existing path. Draft recovery normally debounces 500 ms with a 3-second deadline; edits not yet delivered to the backend at failure may be lost. No recovery file is cleared or replaced by this handler.

On this restart, valid saved drafts are restored automatically using the ordinary restore path. Terminal reopening still uses existing user settings, profiles, conversation bindings and cleanup checks. The exact notice “TX restarted because its display stopped. Your AIs were reopened.” is emitted once only after confirmed reopening with no skipped terminal. If reopening is disabled, nothing is saved, or some terminals cannot start, the notice only says “TX restarted because its display stopped.” Existing detailed failure notices remain.

Reload is not safe for running terminals: `main.rs` on_page_load Started calls cleanup; cleanup detaches and stops all sessions, and IPC channels belong to the old page. This is why renderer failures restart too.

## Hang investigation limits

Code inspection found synchronous cleanup waits of up to four seconds each for machines and remote access, plus locks and shutdown work, from normal page/window callbacks. Bounds/memory COM calls also run on the UI thread. That is a responsiveness hazard, not proof of the reported AppHangB1’s exact blocking stack. The recovery callback avoids these calls, performs cleanup on a worker and suppresses later page/window work after failure. It does not attempt a broad normal-reload lifecycle refactor: moving all cleanup later would race new terminals and could stop the new page’s sessions. A native hang dump is still needed to identify the original hang precisely. If the event loop is already blocked before ProcessFailed can run, this handler cannot rescue it.

## Measured on Windows

On 2027-01-01 a debug build of commit `02f1bf6` with its own identifier ran on a hidden desktop of Windows 11. Each process was ended from outside, which is not the same as running out of memory.

- Browser process ended: a new TX with the same slot was up in about one second, and the old one was gone.
- Browser process ended again within 180 seconds: no restart, the native message appeared, and TX ended after OK.
- Renderer process ended, with a project, a PowerShell terminal and unsaved text open: the project and the unsaved text came back, the terminal was opened again, the file on disk was unchanged, and the notice appeared once.
- GPU process ended: TX kept running with the same terminal and text.

Not measured: an AI terminal at work, two windows at once, a hanging page, a restart that fails to start, slow cleanup, and real memory exhaustion.

## Hidden native test recipe

Use an already compiled candidate on a memory-healthy Windows test machine; do not reproduce virtual-memory exhaustion. Use a disposable Windows user/profile and fixture project with unsaved draft text and two harmless local terminals (no paid AI). Keep all candidate windows hidden on a dedicated test desktop or use an external harness that hides the HWND before navigation. A mere Start-Process -WindowStyle Hidden is not proof that Tauri will remain hidden. The native warning must also stay on the dedicated desktop.

1. Record parent PID, exact TX slot, recovery snapshot and terminal PIDs. Identify this candidate’s browser PID via ICoreWebView2.BrowserProcessId from the test harness, never by killing all msedgewebview2 processes.
2. Terminate only that browser. Observe one replacement TX PID, old PID exit, same slot, saved draft restored, ordinary terminal reopening and one notice. Confirm all old terminal processes ended before replacements. Verify no file save or AI request was synthesized.
3. Trigger a second browser failure inside 180 seconds. Expect no replacement and the exact native warning. Dismiss it; confirm failed TX exits. Repeat after 180 seconds and expect one automatic restart. With two candidate windows, fail both concurrently; only one may reserve restart and neither may steal the other’s slot.
4. Repeat with the main renderer PID; expect restart rather than reload. Repeat with a controlled renderer hang of 30 seconds; expect no restart. Kill a GPU/utility PID; TX must not restart itself. Exercise helper launch failure, unavailable slot and delayed cleanup; expect native fallback, never duplicate writers.
5. Test reopening disabled, a removed account, a missing project, invalid recovery JSON and a dirty draft. Do not claim all AIs reopened unless they actually did. Repeat a normal app update/restart after recovery to ensure the notice does not recur.
6. Capture full host thread stacks if the host hangs after browser death. Compare the UI thread with normal callback cleanup, COM calls and the new worker path. Report measured stacks, not inferred cause.
