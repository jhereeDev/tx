# What TX can do, and how to drive it

For people and AIs that check a change in the real app. Each part says what a feature is, how to reach it, what to hold on to, how to see that it worked, and what goes wrong easily.

`scripts/tx-drive.mjs` does the common steps on a test build with accounts and data of its own, never on the TX you work with:

```powershell
npm run drive -- start --app <test build>
npm run drive -- open-ai claude
npm run drive -- open-ai codex
npm run drive -- talk on
npm run drive -- type Claude "send Codex hello"
npm run drive -- messages
npm run drive -- stop
```

`npm run drive -- --help` lists everything. For the rest, use its `click`, `fill`, `press`, `menu`, `wait-for` and `snapshot` with the names below. The stand-in AIs answer nobody and cost nothing; `--real` uses the real ones and your plan.

A browser test checks that every name in this file still exists in the source. When a feature changes, change its part here too.

## Rules for the driver

- Open File, View and Terminal menus through `#file-actions-toggle`, `#view-actions-toggle`, `#terminal-actions-toggle` before clicking their children. Many original toolbar buttons are moved into these menus.
- Prefer IDs, scoped accessible names and data attributes. Escape variable values in CSS. Discover terminal IDs, copy names and task IDs from the current page; do not hardcode them.
- Re-find elements after actions or polling. Explorer rows, editor tabs, terminal tabs, messages, Team cards and result cards can be replaced. Generated `ax-dialog-N`, `explorer-item-N` and `palette-option-N` IDs are not durable identities.
- Check `dialog[open]` before acting elsewhere. Modal dialogs block the page. Shared dialogs expose `.ax-dialog-error` and `aria-busy`; pending actions disable controls and can block dismissal. Use their own Cancel/Close buttons.
- Wait for a visible result or error, not a fixed sleep. `#notice`, `.toast`, `[role=alert]` and feature-specific error fields explain failures. A disabled or hidden control is a state to inspect, not bypass with JavaScript.
- Terminal programs paint an xterm screen. `.xterm-helper-textarea` is a keyboard sink, not the conversation text. `tx-drive read <terminal>` does that.
- Browser fixtures such as `tests/shell-fixture.ts` replace native calls. Their `window.disk`, `window.calls`, `window.asks` and similar objects are test-only; never use them as real-app state or success evidence.
- Clipboard, folder pickers, Windows voice typing and the separate site webview cross the main-page boundary. Their native automation routes must be checked in the real app.

## Open projects: Windows, WSL, recent and new

What: choose the folder and environment in which files, Git and terminals run.
Reach: File > Open Folder, File > Open WSL, welcome screen, or F9 for recent projects.
Drive: `#open-workspace`, `#welcome-open`, `#open-folder`; WSL uses `#open-wsl`, `#wsl-dialog`, `#wsl-distro`, `#wsl-path`, `#wsl-open`, `#wsl-cancel`, `#wsl-error`. Recent projects use `#open-recent`, `#workspace-name`, `#status-project`, or `.recent-project` scoped by text.
Check: `#workspace-name`, `#runtime-status`, `#directory-path` and `#file-list` show the intended project/runtime; WSL errors appear in the dialog or `#wsl-connection-message`, with `#wsl-reconnect`.
Traps: Windows selection is a native folder dialog with no confirmed DOM selector. A WSL UNC selection also routes to WSL. Switching with live work can open a leave dialog: `#leave-cancel`, `#leave-here`, `#leave-discard`, `#leave-window`. Read its wording before proceeding. Saved terminals may reopen with the project.
New project: `#new-project` or `#welcome-new` opens `#project-dialog`; fill `#project-name`, `#project-parent`, `#project-side`, optional `#project-goal`, then `#project-create`. `#project-browse` is native; `#project-cancel` exits. Creation includes Git, a shared brief and a first commit. `#project-setup .setup-row[data-ok]` reports setup needs after opening.
Evidence: `src/main.ts`, `src/projects.ts`, `src/setup.ts`; `tests/projects.spec.ts`, `tests/ready.spec.ts`.

## Explorer, file operations and its menu

What: browse, search and manage project files.
Reach: explorer sidebar; Ctrl+B toggles it. Use `#files-tab`, `#changes-tab`, `#refresh`, `#collapse-folders`, `#directory-path`.
Drive: scope to `#file-list .tree-row[data-path="<relative path>"]`, then its `[role=treeitem]`. Right-click the row or use Shift+F10 / ContextMenu on a focused tree item. Menu container: `.tx-context-menu`; actions use `[data-command="..."]`.
Commands: `entry-new-file`, `entry-new-folder`, `entry-open`, `entry-viewer`, `folder-focus`, `folder-root`, `entry-reveal`, `entry-terminal`, `entry-cut`, `entry-copy`, `entry-paste`, `entry-copy-path`, `entry-copy-relative`, `entry-rename`, `entry-delete`. Available entries depend on file, folder or empty space.
Forms: `#new-file`, `#new-folder` or menu actions open `#file-dialog`; fill `#file-path-input`, use `#file-dialog-submit` / `#file-dialog-cancel`, inspect `#file-dialog-error`. Delete confirmation uses `#discard-dialog`, `#discard-description`, `#discard-yes`, `#discard-no`.
Check: refreshed tree path/name, expanded state and selection; read the opened file after create, paste or rename. Confirm the actual filesystem outcome for a native test.
Traps: names may repeat across folders. Generated tree IDs change. Cut/paste is TX's project-local file clipboard, not a general OS file clipboard; mutation controls can be disabled by dirty buffers or saves. Reveal opens the OS file explorer; its success is outside the DOM. Check Windows and WSL separately.
Search: Ctrl+Shift+F / `#search-workspace` opens `#search-dialog`; `#search-input`, `#search-run`, `#search-status`, `#search-results`. Go to file: Ctrl+P / `#quick-open`, then `#quick-dialog`, `#quick-input`, `#quick-results`, `#quick-status`.
Evidence: `src/explorer.ts`, `src/main.ts`, `src/context-menu.ts`; `tests/explorer.spec.ts`, `tests/explorer-menu.spec.ts`, `tests/context-menu.spec.ts`.

## Editor tabs, saves, review and viewers

What: edit text, switch buffers, compare disk changes and view rendered files.
Reach: open a file from explorer or Go to file; tabs live in `#editor-tabs`.
Drive: `.editor-tab[data-editor-key]` contains `[role=tab][title="<relative path>"]` and `.tab-close` with accessible name `Close <path>` (diff tabs add ` diff`). Edit `#source .cm-content`; save with Ctrl+S / `#save-file`. Use `#save-as`, `#reload-file`, `#compare-file`, `#copy-file` as needed.
Check: active tab has `aria-selected=true`; dirty dot and saving ellipsis clear after a successful save. Read disk back for persistence; a closed dialog alone is insufficient. `#source-title`, `#file-mode` and `#save-warnings` give context.
Tab menu: right-click a tab; commands `tab-close`, `tab-close-others`, `tab-close-right`, `tab-close-all`, `tab-copy-path`. Unsaved close can require `#discard-dialog`. Bulk operations must retain the intended target after confirmation.
Review: F7 / `#changes-tab`; `.change-row .file-row` opens a diff, `#review-stats`, `#review-position`, `#review-next`, `#review-previous`, `#review-open`, `#review-stage`, `#review-revert`. Accept stages a change; Revert/Restore modifies disk after confirmation.
Viewers: `#preview-file`, View > `#viewer-only`, or explorer `entry-viewer`; inspect `#preview-pane`, sandboxed `#preview-frame`, or `#media-dialog` with `#media-content`, `#media-edit`, `#media-close`.
Traps: one editor view serves multiple buffers; tab elements are rebuilt. Diff and normal tabs can share a path. Save conflicts open `#compare-dialog` (`#compare-save`, `#compare-reload`, `#compare-close`, `#compare-error`). Static file preview is different from the development-site preview.
Evidence: `src/main.ts`, `src/source-view.ts`, `src/preview.ts`, `src/pdf-view.ts`; `tests/editing.spec.ts`, `tests/review.spec.ts`, `tests/context-menu.spec.ts`, `tests/pdf-view.spec.ts`.

## Projects of a workspace

Reach: `#group-rail` at the edge, when the open folder has folders in `projects/` or one was added.
Drive: `.rail-item[data-group]` shows a project (empty: the whole workspace); `#group-new` adds a folder; `#group-start` opens the menu for a new session; right-click for `group-icon` and `group-hide`; drag to arrange. `.ai-fold` unfolds earlier handoffs, `.ai-handoff` opens one.
Check: `[aria-current]`, `[data-state]` (`open`, `working`, `waiting`, `finished`; none without terminals), `#group-head`, visible `.terminal-pane` and `.ai-row`. Hidden panes belong to other projects and go on running.
Traps: new terminals belong to the project on the screen. AIs start in the workspace and are told their project; a shell starts in its folder. The limit of terminals counts for each project, 32 for all. One account can work in several projects.

## Terminals, launch and grid

What: run shells and AI CLIs, alone or in a visible group.
Reach: click `#profile-menu` (New terminal) and pick an AI or a shell, which opens at once; F10 / `#launch-ais` launches chosen AIs. Terminal > `#launch-choose` chooses the launch set. Ctrl+J shows/hides the panel.
Drive: `#terminal-tabs [data-terminal="<id>"]` selects a session; `.terminal-pane` contains `.terminal-instance`, `.pane-status` and `.xterm-helper-textarea`. Scope by the intended pane, focus its input, then send keys. `#stop-terminal` stops the active session; a tab's `Close terminal <name>` button removes it.
Arrange: Terminal menu `#grid-terminal`, `#split-terminal`, `#stack-terminal`. Check `#terminal[data-split]` (`grid`, `columns`, `rows`, `none`), visible panes and their bounds. F6 zooms; `#maximize-terminals` maximizes the area; `#hide-terminal` only hides it. F8 cycles AIs, favoring one waiting for input. F4 launches Lazygit if installed. Drag a pane by its title onto another to swap them, drag tabs, or drag rows of `#ai-list` (`.ai-row`; Alt+Up/Down on a focused row). List, tabs and panes share one order, which is reopened. `[data-drop]` marks the target, Escape cancels.
Find: Ctrl+F in a terminal, its menu `terminal-find` or the palette opens `.terminal-find` in that pane; Enter goes to the older match, Shift+Enter to the newer one, Escape closes. It searches what the terminal still holds, and Ctrl+F no longer reaches the program.
Menu: right-click terminal/tab; `terminal-new`, `terminal-split`, `terminal-copy`, `terminal-paste`, `terminal-select-all`, `terminal-rename`, `terminal-clear`, `terminal-kill`. Rename uses label `Terminal name`, `#terminal-rename-save`, `#terminal-rename-cancel`.
Check: session count, selected tab, `#session-state`, `#session-detail`, visible prompt/output and requested command result. A pane appearing does not prove the CLI authenticated or finished startup.
Traps: IDs are runtime values; tabs are rebuilt. Shell split starts a new process; AI split needs another eligible account. Login prompts are inside the terminal. Multiline paste can ask for confirmation; bracketed paste and changed-screen guards may refuse insertion. Failed cleanup can leave a stopped tab visible. Clear removes screen history, not the process.
Evidence: `src/terminals.ts`, `src/terminal-view.ts`, `src/main.ts`, `src/launch.ts`; `tests/context-menu.spec.ts`, `tests/terminal-safety.spec.ts`, `tests/workbench.spec.ts`.

## AI accounts, permissions and workflows

What: save provider/account choices and choose whether each CLI asks before acting.
Reach: `#agents-open` > account area; `#agents-add-account`, or palette “Add an AI account…”.
Drive: `.agents-account[data-agent-row="account:<id>"]`; scoped buttons `Edit`, `Sign in`, `Open terminal`, `Delete`. Permission select is labelled `Permissions for <name>`; values `normal` (Asks first) / `bypass` (Works without asking).
Form: dialog named `Add AI account` / `Edit account`; radiogroups `AI` and `Sign-in`, field `Account name`, checkbox `Work without asking for permission`. Advanced exposes `Provider`, `Runtime`, `Authentication`, `Model`, `Account ID` and configuration fields. `#agents-account-save`, `#agents-account-signin`, `#agents-account-cancel`.
Check: saved row has intended provider/runtime and permission value; reopen Edit to verify. Sign-in opens a CLI terminal whose own screen must confirm login.
Traps: new accounts default to bypass; missing permission on an existing account means normal. Permission changes apply to new terminals, not an already running CLI. Runtime must match the project. Never dump form secrets or auth files into reports. Grok is a terminal provider here, but Ask several and Challenge select Claude/Codex accounts only.
Workflows: `.agents-view`, `#agents-task`, `.agents-step`, labels `Role name`, `Account`, `Access`, `Saved workflows`; `.agents-run[data-agent-row="run:<id>"]` and scoped `Details / review`. Review actions include `#agents-run-approve`, `#agents-run-reject`, `#agents-run-review-again`; inspect review output and project diff after apply. Account/run rows refresh; a workflow is distinct from ordinary terminal work.
Evidence: `src/account-form.ts`, `src/agents-view.ts`, `src/permissions.ts`; `tests/accounts-integration.spec.ts`, `tests/agents-view.spec.ts`.

## Fresh sessions and finished AIs

What: before a Claude chat is full, Claude saves a handoff and the work goes on in a fresh session, as the next part of the same terminal. A mark counts the AIs that finished while you looked elsewhere.
Reach: `.pane-fresh` in the title of a terminal, palette “Continue this Claude chat in a fresh session” and “Fresh session before a Claude chat is full” (off, I start it, by itself); `.pane-part` opens `#fresh-dialog` with the earlier handoffs; `#status-finished` in the footer.
Drive/check: Claude’s `PostToolUse`, `UserPromptSubmit` and `Stop` hooks run TX with `--ax-fresh`. The size comes from the chat’s own file. TX asks at 300,000 tokens, or at 70% of a smaller window, and again after 40,000 more. The offer appears only when a handoff newer than the request was saved.
Traps: only Claude so far. “I start it” leaves the Enter to the user; “by itself” also asks Claude to pause a long turn. Nothing is replaced while the AI works, asks, has background tasks or wake-ups, or while something stands in its message box. An unknown size counts as not full.

## Status and usage

What: report whether an AI appears ready, working, waiting or stopped, plus available usage information.
Reach: terminal pane headers, footer, Team, and `#status-usage` / palette “AI usage and limits”.
Drive/check: `.terminal-pane[data-status]`, `#terminal-tabs [data-terminal][data-status]`, `.pane-status`, `#status-ai [data-status]`, `#session-state`, `#session-detail`, `#status-usage`. Status values include `starting`, `ready`, `working`, `waiting`, `unknown`, `exited`.
Traps: CLI statuses are inferred from screen contents, not proof of task success. Read the actual prompt/output for questions and completion. Unknown usage is not zero usage. F8 or a toast's `Show` finds the terminal needing attention; limit offers do not themselves start a replacement account.
Evidence: `src/agent-status.ts`, `src/terminals.ts`, `src/usage.ts`, `src/main.ts`; `tests/agent-status.spec.ts`, `tests/usage.spec.ts`, `tests/board.spec.ts`.

## Continue after a usage limit, and keep the PC awake

What: when a limit cut off Codex's own task, go on with it by itself after the reset, once. Claude Code continues by itself, and with “AIs can talk” on TX already tells Codex to, so neither gets the offer.
Reach: the toast about the limit, or its card in Team (`article[data-kind=limit]`): `Continue <name> when it resets`; the plan then has its own card (`article[data-kind=later]`) with `Do not continue`. Only for Codex terminals whose last task the limit ended.
Check: a minute after the reset, `The usage limit has reset. Continue where you stopped.` stands in that conversation once, and a toast says it goes on. `#notice` names the time when the plan is made.
Traps: this is one try at the time the CLI named, not proof that the AI may work again. It needs an empty message box: a limit menu, a half-written prompt or a question stops it, and after ten minutes a toast says so. It cannot be planned while such a screen is up. A key typed there, work started there, AIs can talk, another conversation or limit, closing the project or six hours of delay end the plan. No real limit was driven yet.
Awake: palette “Keep the PC awake while an AI works”, off by default; a planned continue always keeps Windows awake. It does not stop Sleep, the lid or a laptop's battery rules. `powercfg /requests` (as administrator) shows “An AI is working in TX”.
Evidence: `src/resume.ts`, `src/awake.ts`, `src/usage.ts`, `src/board.ts`, `src-tauri/src/awake.rs`; `tests/limits.spec.ts`.

## Plan

What: one AI proposes steps for a goal, the user approves, TX hands out one step at a time, another AI reviews the fixed result and the user accepts it.
Reach: `#plan-open` above the AI list, or palette “Plan: one AI hands out the work…”.
Drive: `#plan-goal`, `#plan-lead`, `#plan-ask`; a proposal has `.plan-edit li` and `#plan-approve`; a running plan has `.plan-columns` with `[data-column=you]` and `[data-step="1"]`.
Check: `#plan-open` says the step and has `data-attention=true` when the user is needed.
Traps: needs Git with a first commit and AI terminals that have the TX tools. The rules are in `terminal_plan.rs`. A step waits until its AI is idle with an empty message box.

## AIs can talk and Messages

What: let open AI terminals exchange bounded messages within the project window.
Reach: `#talk-toggle` or palette “AIs can talk”; Messages appears once there are messages.
Drive: `#talk-toggle[aria-pressed]`; `#talk-log` opens `#talk-dialog`; `.talk-log article[data-state]`; `#talk-stop`, `#talk-close`.
Check: toggle says on; message cards show sender, receiver, sequence, text, note and state (`waiting`, `sending`, `delivered`, `cancelled`, `failed`). Check the receiving terminal and its response as well as the log.
Traps: log rows are replaced on refresh; history is window-local. Default exchange limit is six. Turning off cancels waiting messages. Project setup can remember “Always on here”. Idle Grok/new Codex delivery uses screen checks and can type and submit automatically; a draft or permission question may leave it waiting or require Enter. “Delivered” alone does not prove the receiver answered.
Evidence: `src/talk.ts`, `src/terminals.ts`, `src/setup.ts`; `tests/talk.spec.ts`, `tests/agent-status.spec.ts`.

## Team board and inbox

What: share a goal, task ownership, questions and results across AIs working on a project.
Reach: `#status-team` or palette “Team board and inbox”.
Drive: `#team-dialog`, `#team-goal` (change/blur saves), `#team-task` (Enter adds), `article[data-task="<id>"][data-state]`; scoped owner select labelled `Who does "<title>"`. Actions include `Put in its prompt`, `Mark done`, `Open again`, `Remove`. Inbox cards use `data-kind=question|waiting|result|limit`; question text plus `Answer to <name>` identifies the answer field. `#team-close` exits.
Check: saved goal/task, correct owner, `.team-clash` notices and `#status-team[data-waiting]`. An inserted question answer remains pending until Enter is pressed in its terminal. Verify the target prompt before sending.
Traps: “done” and notes are reports by an AI, not independent checks; changed-file chips do not prove authorship. Cards refresh, with focused textarea/select protection. A question from another window must be answered there. Remove asks again as `Remove for good?`; do not retain the old button handle across refresh.
Evidence: `src/board.ts`; `tests/board.spec.ts` (including updates in a window without running AIs).

## Ask several AIs

What: ask up to four eligible accounts one question and read their independent answers together.
Reach: palette “Ask several AIs…” or Team `#team-ask`.
Drive: `#asks-dialog`, `#ask-question`, `.ask-who input[type=checkbox]` scoped by account label/value, `#asks-go`, `#asks-close`. Results: `.ask-run[data-run="<id>"] .ask-answers section[data-state]`; scope by account heading for `Stop`, `Copy` or the send-to select.
Check: question clears after accepted submission; chosen account sections appear, leave running state and show answer text/error. Selecting a target terminal inserts the answer; inspect the prompt before pressing Enter.
Traps: these are separate read-only runs, not messages to the already open terminal conversations. Each consumes its account's usage. Main wiring offers Claude/Codex, not Grok. Polling replaces result cards; sending into a terminal closes the dialog and does not submit.
Evidence: `src/asks.ts`, `src/main.ts`; `tests/asks.spec.ts`.

## Scheduled tasks

What: run a read-only AI question at a chosen time while its project stays open.
Reach: palette “Scheduled tasks…” or Team `#team-plans`.
Drive: `#plans-dialog`, `#plan-title`, `#plan-prompt`, `#plan-account`, `#plan-time`, `#plan-repeat` (`days` / `once`), `.plan-days` checkboxes or `#plan-date`; button `Add scheduled task` / `Save changes`. Cards: `article[data-plan="<id>"][data-on]` with `Run now`, `Turn off/on`, `Edit`, `Remove`; `#plans-close` exits.
Check: plan card displays intended account, days/date and time; `Run now` produces `.ask-run[data-run]` results; completed unseen scheduled results appear in Team. Reopen the form to check edits persisted.
Traps: schedule follows the PC clock; it is not a cloud job. Keep running can keep the open project alive, but a closed project cannot run it. Opening results marks finished results seen. Removal is a two-click confirmation; polling can replace cards. Do not simulate clocks in the real app as browser fixtures do.
Evidence: `src/asks.ts`; `tests/asks.spec.ts`.

## Challenge

What: ask another AI to break a change with a test which TX runs, or request a review only.
Reach: `#challenge-open`, project setup Challenge, or palette “Challenge this change…”.
Drive: `#challenge-dialog`; `#challenge-goal`, `#challenge-builder`, `#challenge-rival`; expand “How this project runs tests” for `#challenge-command` and `#challenge-check`. `#challenge-start` tries to break it; `#challenge-review` only reviews. Later: `#challenge-pick`, `#challenge-stop`, `#challenge-fix`, `#challenge-again`, `#challenge-new`, `#challenge-share`, `#challenge-close` as present.
Check: `.proof-card[data-state]`, test output and findings (`.finding[data-severity]`, optional `data-stale`). Rerunning the same test must support a fixed claim; review-only findings are a different result from failing-test proof.
Traps: save editor buffers first; Git/first commit and a usable test setup are prerequisites. Commands run on the machine in a copy. Main project changes are challenged; bring separate-copy work in first. Results and action buttons are rebuilt; stale findings refer to files changed since review. “Copy proof as image” needs image clipboard support.
Evidence: `src/challenge.ts`, `src/main.ts`, `src/setup.ts`; `tests/challenge.spec.ts`.

## Separate copies

What: give an AI its own Git branch and working folder, then inspect and bring its work back.
Reach: Terminal > `#copies-open` or palette “Separate copies…”.
Drive: `#copies-dialog`, `#copy-name`, `#copy-ai`, `#copy-create`, `#copies-close`; `.copy-card[data-copy="<name>"]`. Buttons use `copy-open-<name>`, `copy-diff-<name>`, `copy-commit-<name>`, `copy-bring-<name>`, `copy-remove-<name>` IDs. Confirmation uses `#copy-message`, `#copy-commit-now`, `#copy-bring-now`.
Check: copy card shows branch, files and commit count; its AI terminal carries the copy name. Inspect `.copy-diff` before confirmation; after Bring in verify the main project diff/history, not just a notice.
Traps: copies start from the last commit, not unsaved edits. Commit/Bring in use the exact previewed contents and may reject later changes. Stop its AI before removal. Loss warnings include uncommitted/ignored files; a second Remove can discard them. These are real repository mutations, not disposable UI state.
Evidence: `src/copies.ts`; `tests/copies.spec.ts`.

## Recording mode

What: cover names while the screen is shared or recorded.
Reach: palette “Recording mode”; the red `#recording` in the status bar switches it off. It survives a restart.
Check: `body[data-recording]`; solid bars over project, folder, branch, account and usage names, recent projects, terminal tabs and titles, the notice and toasts, and account names in the Agents and chat panes. The window title is only “TX”, and Windows notifications are off meanwhile.
Traps: **terminals, open files, the file tree and dialogs are not covered.** Tooltips on covered names are removed until it is off.
Evidence: `src/recording.ts`; `tests/recording.spec.ts`.

## Failed GitHub builds

What: notice that a build of the open branch failed on GitHub, and offer the end of its log to an AI.
Reach: palette “Watch the GitHub builds of this project”, off by default and kept per project. A failure brings a toast with `Give it to an AI…`.
Drive: `#build-dialog`, `#build-which` when several failed, `#build-to`, `#build-log`, `#build-give`, `#build-cancel`.
Check: one toast for all new failures, once per run and attempt; the chosen terminal's prompt holds the name, link and log, not submitted.
Traps: TX asks once a minute through the user's own `gh`, on the side where the project is, so WSL needs its own. After an error it waits ten minutes. Only the newest run of each workflow on the checked-out branch counts. GitHub has no log for some failures; then only the link goes along. A log can contain text from strangers, which is why Enter stays with the user.
Evidence: `src/builds.ts`, `src-tauri/src/builds.rs`; `tests/builds.spec.ts`.

## Give an AI a secret

What: hand an AI a key through a private file, so that the value does not stand in the prompt.
Reach: palette “Give an AI a secret…”.
Drive: `#secret-dialog`, `#secret-name`, `#secret-value` (masked), `#secret-to`, `#secret-give`, `#secret-forget`, `#secret-cancel`. Use made-up values only.
Check: the prompt names the secret and its path, never the value, and nothing is submitted. The file holds exactly the value, on the side where the AI runs. It is gone after `#secret-forget`, after closing the project, or after a day, once TX has the project open.
Traps: this keeps a value out of prompts and logs, not away from the AI. An AI that prints the file shows it, and then it goes to the provider. If TX is ended without closing the project, the file stays until the project opens again.
Evidence: `src/secrets.ts`, `src-tauri/src/secrets.rs`; `tests/secrets.spec.ts`.

## One task, several AIs

What: give two to four AIs the same task at once, each in its own copy, then compare and bring one in.
Reach: palette “One task, several AIs…” and “Compare what several AIs did…”.
Drive: `#race-dialog` with `#race-task`, `.race-who input[type=checkbox]` by account name, `#race-start`, `#race-cancel`. `#race-compare` with `#race-pick`, `.race-columns .copy-card[data-copy]`, `#race-refresh`, `#race-copies`, `#race-close`.
Check: one copy and one terminal per AI, and the task once in each. The dialog shows the sentence TX adds. Compare counts files and lines and shows the changes; bringing in happens in Separate copies.
Traps: a new folder can bring up a trust question, and the task waits up to 30 minutes until it is answered. A prompt the user gives first replaces the task. Copies start from the last commit. Every AI uses its own plan. The list of tasks is kept on this PC only.
Evidence: `src/race.ts`; `tests/race.spec.ts`.

## File checkpoints and AI handoffs

What: file checkpoints compare/restore project contents; AI handoffs carry recovery context to another terminal.
File route: Changes > `#since-save`, or palette “Save a checkpoint now”; choose `#since-pick`. Check a new option, then `.change-row` and `#review-position` after a change. `#review-revert` becomes Restore; confirm with `#discard-yes` only after reading the target. Palette “Automatic checkpoints” toggles capture before AI requests.
Handoff route: `#terminal-handoff` (Switch AI). Use dialog named `Checkpoint / Switch AI`, labels `Saved handoff`, `Handoff preview`, `Continue with AI`; `#handoff-copy`, `#handoff-delete`, `#handoff-switch`, `#handoff-cancel`. A new terminal may offer `#insert-handoff`.
Check: `.checkpoint-kind` distinguishes agent-authored handoff from recovery-only output. Verify source stopped, intended successor started and reviewed context inserted; Enter remains the user's submission step for this flow.
Traps: these are two different kinds of checkpoint. Recovery output is not a guaranteed complete handoff. Failed source cleanup blocks switching. File restore refuses stale displayed contents; save/review again if disk changed. Snapshot selectors and dialog serial IDs are not stable across openings.
Evidence: `src/since.ts`, `src/terminal-continuity.ts`, `src/main.ts`; `tests/keep.spec.ts`, `tests/recovery-safety.spec.ts`, `tests/board.spec.ts`.

## Site preview, pictures and Dictate

What: show a local development site beside the code and put a picked element or screenshot into an AI prompt.
Reach: View > `#web-preview-open` or palette “Site preview beside the code”.
Drive: `#site-pane`, `#site-address` then Enter, `#site-reload`, `#site-pick`, `#site-shot`, `#site-resize`, `#site-close`. Pick/Screenshot opens `#site-dialog`: `#site-words`, `#site-to`, `#site-dictate`, `#site-send`, `#site-cancel`.
Check: correct site visibly loads, Pick becomes enabled, selected element/screenshot appears in compose, intended terminal receives the text/image path without Enter. Pasting/dropping a picture on an AI also inserts a saved picture path.
Traps: start the development server separately; a normalized address or enabled Pick does not prove page load. The site is a separate native webview, not `#preview-frame` or a child DOM in the TX page. It hides while dialogs/menus cover it. Native page selection, screenshot and Win+H automation are not confirmed by browser fixture tests. Unsupported address/picture errors must stay visible.
Evidence: `src/site.ts`, `src/main.ts`; `tests/site.spec.ts`.

## Panel position and sizing

What: put terminals left, right or below the editor, with optional full-width bottom alignment.
Reach: right-click a terminal tab/header or empty terminal toolbar; palette also has “Move the terminal panel to the …”.
Drive: `[data-command=terminal-position]` then `panel-left`, `panel-right`, `panel-bottom`; `[data-command=terminal-align]` then `align-center` / `align-justify`. Also `terminal-maximize`, `terminal-hide`; `#terminal-resize`, `#sidebar-resize` support pointer/keyboard resizing.
Check: `.workbench[data-panel]`, `#layout.panel-justify`, `.terminal-maximized`, menu `aria-checked`, visible bounds and restored size. Test with site preview present too.
Traps: alignment applies to bottom placement. Moving a maximized panel restores it. Hidden terminals continue running. Geometry changes require terminal fit/layout to settle; a screenshot immediately after clicking may catch an intermediate frame.
Evidence: `src/layout.ts`, `src/terminals.ts`, `src/main.ts`; `tests/layout.spec.ts`, `tests/context-menu.spec.ts`, `tests/site.spec.ts`.

## Settings and command palette

What: configure editor, terminal and language defaults, or find commands by name.
Settings route: `#settings-open` > `#settings-dialog`; `#settings-general`, `#settings-advanced`, `#settings-form`, `#settings-json`; `#settings-vim`, `#settings-scrollback`, `#settings-max-sessions`, `#settings-profile-add`, `#settings-language-enabled`, `#settings-language-command`, `#settings-language-args`; `#settings-save`, `#settings-cancel`, `#settings-error`.
Check: save succeeds, reopen and read the retained value; test a new terminal for profile changes. Traps: profile controls have generated numeric suffixes; use labels scoped to their card. Invalid settings may require `#settings-replace-check` to back up before replacement. Do not silently accept that recovery choice.
Palette route: Ctrl+Shift+P > `#command-palette`, `#palette-input`, `#palette-list [role=option]`; filter by command text, select with arrows/Enter or click; Escape closes. Check the resulting feature, not only palette dismissal. Rows carry `aria-disabled`; numeric option IDs depend on the current search and are not command IDs.
Evidence: `src/settings.ts`, `src/settings-form.ts`, `src/palette.ts`, `src/main.ts`; `tests/settings-form.spec.ts`, `tests/productivity.spec.ts`.

## Close project, close TX and recovery

What: leave a project, stop a window, or hide it while its work continues.
Reach: File > `#close-project` leaves the project; `#window-close` requests native window close. `#window-minimize` and `#window-maximize` are separate actions.
Drive: `#close-dialog`, `#close-description`, `#close-keep`, `#close-save`, `#close-discard`, `#close-cancel`. Read current labels: Save may say Stop and close, Save all and close, or Keep drafts and close. On restart, `#restore-dialog`, `#restore-info`, `#restore-error`, `#restore-yes`, `#restore-no` handle saved work.
Check: Cancel leaves work intact; Close project yields “No folder open”; Keep running hides the native window and preserves sessions; Stop and close actually ends its window/process. Observe native lifecycle, not merely DOM visibility or CDP disconnection. Restore should show the expected drafts.
Traps: Keep running needs an eligible live terminal and is unavailable while WSL is disconnected; it does not survive restart, sign-out, update or crash. Unsaved/saving buffers can block closing. A hidden window's webview stays active. Dirty drafts and live sessions have different confirmation paths.
Evidence: `src/main.ts`, `src/recovery.ts`; `tests/keep.spec.ts`, `tests/projects.spec.ts`, `tests/recovery-safety.spec.ts`.

## Your AIs on another device

Reach: palette “Your AIs on your phone or laptop…”, or `#remote-badge` in the footer while it is on.
Drive: `#remote-start` confirms the network and opens; `#remote-add` shows `.remote-code`; `#remote-type`, `#remote-look`, `#remote-no` answer a device; `#remote-stop` ends it. The page itself is `src-tauri/remote/`.
The conversation on it comes from `terminal_chat.rs`; `#swap` changes between it and `#screen`, `#question` shows what an AI asks.
Traps: never switch it on in a network with devices of others; TX refuses that. It needs Tailscale and changes its serve settings. Off at every start of TX. Rules and tests: `remote_access.rs`, `tests/remote.spec.ts`, `tests/remote-page.spec.ts`.

## Reading

Reach: palette “Reading: news, documents and saved…”, or `#status-news` when a scheduled task found news.
Drive: `#reader-dialog` with the tabs News, Documents, Saved; `.story` is a card, `.story-save` its bookmark, `.reader-chip` filters, “Show full text” shows the answer as it was written. In Local AI, `#local-article` shows a document and `#local-edit` its text.
Traps: cards are read from what an AI wrote, so an unusual form shows fewer cards; the full text is always there. Links go through `open_link`, which takes only http and https. Rules and tests: `library.rs`, `tests/reader.spec.ts`.

## Local AI and speech

Reach: palette “Local AI…”; hold F11 or the chosen key in a terminal to talk.
Drive: `#local-skill`, `#local-model`, `#local-input`, `#local-run`, `#local-output`, `#local-send`; `#local-whisper`, `#local-speech` and `#local-key` under the speech section. `#local-voice` shows Listening and Writing.
Traps: needs Ollama and whisper.cpp on this PC. Models that run on Ollama's servers are not listed on purpose.

## An AI as a chat

What: the conversation of a Claude or Codex terminal as messages, over that terminal.
Reach: `.pane-view` in the title of a pane; palette “Show this AI as a chat” and “Show all AIs as a chat”; `#settings-view` in Settings (`chat` / `terminal`) for all. `.ai-chat` holds `.ai-talk`, `.ai-ask` and the form.
Check: `.ai-said.by-you|by-ai|by-other|by-steps`, `.ai-file`, `.ai-picture`, `.ai-choice`; `.ai-live` is text that is not in the file yet.
Traps: `terminal_conversation.rs` reads the file and is for the main window only. The phone uses `terminal_chat.rs`. Live text comes from Claude's MessageDisplay hook (`terminal_live.rs`), from 2.1.358 on. Codex shows whole messages.

## Setting up Claude or Codex

Reach: a button on the welcome page before the first project, and palette “Set up Claude or Codex…”. Windows only.
Check: `#easy-view-chat` and `#easy-view-terminal` in the last step; the first choice of a new user counts for all AIs.
Traps: “Install” runs the maker's installer and “Sign in” opens the browser for real. Do not drive these two in a test.

## What is new, and starting with Windows

Reach: palette “What’s new in TX” and “Start TX with Windows”. The second exists only in the installed app and writes one value under the Run key of the user.

## Not driven yet

No real account login, usage limit, native folder picker, WSL reconnect, voice typing, site webview, tray icon or long schedule was driven with this map. Their parts were read from the source.
