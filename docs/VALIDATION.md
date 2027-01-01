# Validation and remaining work

TX (formerly AX) is an experimental preview, not a production assurance claim.

## TX 2.0.0

2027-01-01. These numbers are from the author's own PC. After these runs one line of the app changed: the first look at the PC before the local AI set-up may take 60 seconds in place of 15, because GitHub's slow Windows machine needed longer. Notes, one made-up name in a test and the GitHub test file changed too. GitHub runs all tests again on the released commit.

- Window tests with mocked native calls: 1,036 passed. They prove how the window behaves. They are not a test of the native app.
- Rust library tests: 843 passed on Linux, 794 on Windows.
- The project's own PC installed a 2.0.0 test build over TX 1.11.0, and later a newer 2.0.0 test build. Eight AI terminals reopened each time. A message from one real AI reached a real Grok and was answered.
- In a separate native test copy the browser part of TX was ended on purpose. TX came back in about a second with its project and its unsaved text. After a second crash within three minutes TX stops with a message.

Not checked for TX 2.0.0:

- Installation on a clean Windows system.
- Two real PCs linked together.
- A real signed update from one installed version to the next.
- The page for a phone's browser on a real phone.
- A display crash while an AI works, and a PC that really runs out of memory.
- A real local AI download, a real GitHub pull request and a real Deepgram key.

Known faults in TX 2.0.0, found by the automatic Codex review on GitHub. Both stop with a message and change nothing:

- A Challenge in the main project can stop with "Another builder joined the folder after sealing" when another AI works in a separate copy of that project. Start it again when the other AI has finished.
- The way back in Git refuses when a saved folder has since been replaced by a file of the same name. Move that file aside first.

## TX 1.11.0


Claude and Codex as a chat, set-up without a terminal, Asks first that really asks, notifications with a click, a closed message box at a usage limit, small windows, and the AIs of a second PC.

- Browser tests with mocked IPC and Rust tests run on GitHub for Linux and Windows with every pull request.
- In the native Windows app with a stand-in Claude: live text, a permission question, a file card, a picture, Stop, and switching to the terminal and back. In a debug build each line stood in the chat 1 to 4 ms after it was written.
- With the real Codex: the question whether to trust a folder, the list of `/model`, and a permission question. Set to Asks first, it asked before it wrote a file, and the file was there only after the click on Yes.
- With the real Claude: the question whether to trust a folder, an answer, and the list of `/model`. It starts in the mode that asks; a real question before an edit was not seen.
- Another AI reviewed the code several times. What it found was fixed, except one point left on purpose: a message sent just before a usage limit still goes out.
- Live text needs Claude Code 2.1.358 or newer. Codex shows whole messages.
- No chat for Grok and for projects in WSL.
- Not tested: the AIs of a second PC with two real PCs, the whole set-up on a Windows without any AI, a real usage limit in the chat, an update from one installed version to the next, and what was listed for TX 1.10.0.

## TX 1.10.0

News as cards, documents as articles, one AI that leads the others, and prompts from the phone that count like typed ones.

- Browser tests with mocked IPC and Rust tests run on GitHub for Linux and Windows with every pull request.
- In the native Windows app with stand-in AIs: the first AI leads by itself, a small AI wrote a document that was kept, and addresses other than web pages were refused.
- The author's own TX: a lead gave four tasks and a review to four real AIs, and all of them answered.
- The cards were tried with two real answers of Grok in different forms. An AI that writes news in another form can give fewer cards; the full text is always there.
- Another AI reviewed the code. It found one fault, which is fixed and has a test.
- That pushing, publishing, spending, deleting and writing to people need the user is an instruction to the AIs, not a lock.
- Not tested: opening a news link in the browser from the native app, and the points listed for TX 1.9.0.

## TX 1.9.0

Projects of one folder as a bar, dragging, the PC's AIs on another device over Tailscale, local AI with speech, AIs by API key, tasks when TX starts, news through Grok, starting with Windows, and a window with what is new.

- Browser tests with mocked IPC and Rust tests run on GitHub for Linux and Windows with every pull request. The page for other devices has tests of its own at 360 and 1440 pixels.
- In the native Windows app: the bar with a folder of 13 projects, also after closing and restoring; the same account in two projects; a terminal that went on printing out of sight; speech to text and the three local skills with real models on one PC with an NVIDIA card; What's new after an update; the list of models of OpenRouter; and that remote access stays closed in a network with devices of others.
- The author uses the bar and speech to text in the installed app.
- Another AI reviewed the remote access, the API keys and the start with Windows by reading the code, several times. What it found was fixed, with tests. This is no guarantee that nothing is left.
- One real run showed that Grok accepts the restrictions of a web task and gives its answer in the expected form.
- Remote access was opened by the author on a real iPhone over a Tailscale network of their own: pairing, the yes on the PC, the list and the screen of an AI. The page was then made new, with the conversation instead of the terminal; **that new page was not tried on a real phone yet.**
- Not tested: a real API key, starting with Windows after a real restart, a scheduled run of the news task, speech on a PC without an NVIDIA card in the app, a folder with projects in WSL in the native app, and Windows display scaling.
- The packages of the Windows app have no known advisory that applies to it. Two advisories concern D-Bus notifications in a Linux desktop build, which TX does not ship.

## TX 1.8.0

One AI plans the work and TX hands out the steps, a fresh session before a Claude chat is full, usage limits of Grok and between the AIs, copy on select, and a new look. It contains what was prepared as 1.7.1, which had no release of its own.

- 376 browser tests with mocked IPC, also at 900×640, 1280×720 and 3440×1440. Linux Rust: 310 pass; the Rust code did not change after that run. The Rust tests run on GitHub for Linux and Windows with every pull request.
- In the native Windows app with stand-in AIs, on an earlier build of this version: a plan from the goal to the last step. A step was handed out once, an old ticket and the wrong AI were refused, the review looked at the files as they were handed in, and a later change to them gave a warning before accepting.
- With real AIs: the author ran a plan with one step in the installed app. Claude Code proposed and did it, and the author accepted the result.
- The author found that AIs can talk was off after closing TX and restoring the workspace. That is fixed, and browser tests cover it.
- Limit: TX asks once more right before its Enter whether a plan still runs. A pause from a second window in that last moment can come too late.
- Not explained: in one plan, every letter "r" was missing from the goal. Typing and pasting the same words in a browser test kept them all.
- Not tested: a plan with several steps and real AIs, a plan in a WSL project in the native app, two real windows of one project, a real usage limit, and Windows display scaling. TX 1.7.0 stopped responding once with six AIs open; the cause is not known.

## TX 1.7.0

One task for several AIs, secrets through a private file, failed GitHub builds, recording mode, find in a terminal, keeping the PC awake, and continuing Codex after a usage limit.

- 340 browser tests with mocked IPC. Linux Rust: 292 core and one integration, seven ignored. Windows Rust: 250 core and seven desktop, four ignored.
- In the native Windows app with stand-in AIs: find in a terminal, one task for two AIs and the comparison, a secret of two lines and its deletion, a real failed GitHub build with and without a log, and recording mode in the main window.
- In a WSL project with a real Codex 0.179.0: a secret of two lines reached a file only the user can read, and only its path came into the prompt. Nothing was submitted. The file was gone after the button, and after closing the project. While Codex asked whether to trust the folder, TX inserted nothing.
- Keep awake: Windows reported a request to stay awake only while a stand-in worked, not before and not after.
- Not tested: a real usage limit, and so continuing Codex after its reset; one task with several real AIs; updating an installed 1.6.2.

## TX 1.6.2

AI terminals can build native code again, Settings names the commit a build was made from, and two display fixes.

- Terminals started by TX now know the standard Windows folders. In the native app, a small Rust program in an AI terminal failed with "linker not found" before the change, and built and ran after it.
- Beside the editor, the terminal buttons stay on one line; in a very narrow panel whole buttons move to a second row. The project page counts accounts that arrive late.
- 293 browser tests with mocked IPC. The Rust tests run on GitHub for Linux and Windows with every pull request.
- Not tested: updating an installed 1.6.1.

## TX 1.6.1

Messages between AIs no longer need a first prompt from the user, and the Team count follows the board in a window without running AIs.

- 287 browser tests with mocked IPC. Linux Rust: 283 core, seven ignored. Windows Rust: 243 core and seven desktop, four ignored.
- Real Codex 0.179.0 and real Grok 2.0.25 in the native Windows app, both freshly opened and with nothing typed in them: each took a message from a stand-in Claude, worked on it and answered through TX.
- TX types a message only while AIs can talk is on, the AI is idle and nothing is typed there. Browser tests cover a half-written prompt, also with new lines or a picked file name, a question on the screen, an answer of one key, and that the Enter of TX does not renew the message limit.
- Limits: TX judges from the screen whether an AI is idle. If the user types in the 0.4 seconds between the message and its Enter, TX leaves the Enter to them.
- In a WSL project in the native Windows app, two freshly opened real Codex 0.179.0 terminals: a message sent in the name of one reached the other with nothing typed, the answer came back, and a second message arrived too.
- The author installed 1.6.1 on his own PC. Codex and Grok both answered a message from Claude Code there, with real accounts and nothing typed.
- Not tested: two real windows of one project side by side, and Grok in WSL.

## TX 1.6.0

Grok as a third AI, one plain permission choice, right-click menus and a movable terminal panel.

- 282 browser tests with mocked IPC. Linux Rust: 282 core, seven ignored. Windows Rust: 242 core and seven desktop, four ignored. One Windows test with a two-second limit failed once while the installer was being built at the same time; it passed in the full run after that and in eight repeats.
- Real Grok 2.0.25 in the native Windows app, beside a fake Codex: its folder question showed as Needs you, it used the TX tools, read a message at the end of its answer and replied through TX, and came back in the same conversation after a restart.
- Grok's permission rule for the TX command, checked with the real CLI outside the app: the command alone ran, also with an apostrophe and a list in its arguments. With `;`, `&&`, a line break, a pipe, a redirect or `$(…)` added, Grok asked instead of running it.
- Menus in the native Windows app with real files, on a Windows and on a WSL project: copy, paste, cut, a free name beside the original, a shell opened in a folder, Reveal in File Explorer, the clipboard, and the panel on the right and at full width.
- Limits: that Grok has read a message is not confirmed by Grok; TX marks it when it has handed it over.
- The author installed 1.6.0 on his own PC. Claude Code, Codex and Grok, all working without asking, exchanged messages there with real accounts.
- Known issue: a new Codex terminal receives messages from other AIs only after a first message from the user, and the sending AI is not told this.
- Not tested: Grok in WSL, a separate Grok sign-in, and a real Grok limit.

## TX 1.5.0

Contains the work planned as 1.3, 1.4 and 1.5.

- 261 browser tests with mocked IPC. Linux Rust: 279 core and one integration, seven ignored. Windows Rust: 239 core and six desktop, four ignored.
- Site preview on native Windows with a small test page: the page was refused every TX command it tried, made room for menus, and a picked element with its picture reached the prompt without being submitted. WebView2 private memory in one run: 346 MB before, 437 MB with the page open, 388 MB after closing it.
- Pictures in the native app on a WSL project: open Claude Code 2.1.358 and Codex 0.179.0 terminals both named the shape and colour of a pasted picture.
- Team board on native Windows with fake CLIs: shared tasks, one owner each, a named clash, an answered question, and the same board after a restart. Real Claude Code used the board, asked and received its answer in the app. Real Codex used it only in a one-shot check outside the app.
- Ask several AIs in the native app on a WSL project: both real CLIs answered from the project, in 6 and 8 seconds.
- Scheduled tasks and Stop on native Windows with fake CLIs: one run at the planned minute; no CLI or child process was left after Stop, after closing TX or after killing it; nothing ran twice. An account with unverified billing was refused.
- While minimized, the page kept its size, so terminals did not shrink. An earlier build of this version did shrink them.
- The 0.8 to 1.2 native checks passed again with fake CLIs, except the large-project memory check of 1.1.1, which was not repeated.
- The page matched the window when restored and maximized, on one screen at 100% scaling.
- Limits: a scheduled run in WSL that is delayed for minutes inside WSL itself can start late. Whether an AI keeps the board current is its own choice.
- The author installed 1.5.0 on his own PC and went through the main features by hand. No details were recorded.
- Known issue: with one project open in two windows, the Team count in a window without running AIs can be old until Team is opened.
- Not tested: installing on other computers, a real limit followed by continuing in another account, scheduled tasks with real accounts over several days, screens with different scaling, and how well Windows dictation understands anyone.

## TX 1.2.0

- 244 browser tests with mocked IPC. Linux Rust: 268 core and one integration, seven ignored. Windows Rust: 228 core and four desktop, four ignored.
- Challenge with real AIs on a small test project with one planted defect: Codex 0.179.0 and Claude Code 2.1.358 each proved it in the first round through the Rust test. In the native app on a WSL project, Codex proved it in 71 seconds, the same test failed again before the fix and passed after it. This shows that the steps work, not how many real defects it finds.
- Native Windows with fake CLIs: Challenge from proof to fix, the proof card on the clipboard, work in a separate copy committed, brought in and removed, and a new project. The 0.8 to 1.1 checks passed again.
- WebView2 working set in that check: 487 MB open and 392 MB while minimized. This is one small project on one computer, and part of it may come back when the window is opened.
- Claude Code no longer reports a key source for a subscription, which made TX treat it as unverified. Claude accounts signed in with an API key, a token, a helper or Bedrock are still refused; this was checked with made-up credentials.
- Limits of Challenge: the copies are not a sandbox, counts come from the output of the test runner, and a test that TX cannot read is marked as such. It works on the project, not inside a separate copy.
- A commit or merge in a separate copy that takes over 15 minutes, for example because of a Git hook, may finish after TX has stopped waiting.
- Not tested: the 1.2.0 installer, Challenge on large projects or with several real accounts, and new projects in WSL from the app.

## TX 1.1.1

- 234 browser tests with mocked IPC. Linux Rust: 255 core and one integration, six ignored. Windows Rust: 216 core and four desktop, four ignored.
- 1.1.0 ran as an installed app on native Windows with five real accounts, two Claude and three Codex 0.180.0. All five showed their usage, and a message from Claude reached Codex. Codex answered only in its own terminal, which 1.1.1 corrects.
- WSL project with real Claude Code 2.1.358 and Codex 0.179.0: Claude was asked three everyday questions for Codex. Each answer came back through TX. Which tool an AI picks remains its own choice.
- Native Windows, 14,569 new files: the page used 1,353 MB in 1.1.0 after opening Changes and five file updates, and 108 MB in 1.1.1. A checkpoint of these very small files took 1.7 seconds, the next one 0.9.
- The 0.9 to 1.1 native checks passed again with fake CLIs.
- Not tested: 1.1.1 with several real accounts on native Windows, a real limit and its reset inside TX, and the 1.1.1 installer.

## TX 1.1.0

- 232 browser tests with mocked IPC. Linux Rust: 255 core and one integration, six ignored. Windows Rust: 216 core and four desktop, four ignored.
- Native Windows with fake CLIs and limits of a few seconds: usage of both CLIs was shown, a message to a limited Codex waited, and after the reset Codex was woken and Claude was told, once each. Nothing was sent after a reset while **AIs can talk** was off.
- Native app on a WSL project with real Claude Code 2.1.358 and Codex 0.179.0: both showed their real usage after one short prompt.
- How Codex records a limit was taken from a real one in its log. The wording of Claude's limit came from a real conversation, but its failure hook has not been seen at a real limit.
- The status line command ran in PowerShell and Git Bash from a folder with spaces.
- The 0.9 and 1.0 native checks passed again with fake CLIs.
- Not tested: a real limit and its reset inside TX, several real accounts, paid extra usage, and installing over an earlier version. Enter pressed in the last second before a notice arrives may not stop it.

## TX 1.0.0

- 230 browser tests with mocked IPC. Linux Rust: 248 core and one integration, six ignored. Windows Rust: 209 core and four desktop, four ignored.
- Native Windows with fake CLIs: a window hidden with **Keep running** took 8 MB of terminal output, came back when TX was started again and from another window, and still accepted input. A checkpoint showed two changes and one file was restored.
- Timers in the hidden page stayed at one second for seven minutes with no debugger attached. Browsers slow hidden pages after five minutes, which would have held up terminal output.
- Native app on a WSL project with real Claude Code 2.1.358 in normal mode: a request sent five seconds before hiding was complete when the window came back. A long task that runs mostly while hidden was not tried with a real model. Saving a checkpoint of that project, 5.7 MB of text, took 0.3 seconds.
- Checkpoint tests act as another program between the steps of a restore: a newer version, and a folder swapped for a link, on Linux and Windows. Git filters did not run.
- The 0.8 and 0.9 native checks passed again with fake CLIs.
- Not tested: the tray icon with a real mouse, signing out or updating while hidden, checkpoints in very large projects, a folder swapped during a Windows scan, and installing over an earlier version.

## TX 0.9.0

- 223 browser tests with mocked IPC. Linux Rust: 239 core and one integration in repeated parallel runs, six ignored. Windows Rust: 203 core and four desktop, four ignored.
- Real Claude Code 2.1.358 and Codex 0.179.0 in a WSL project, both in normal mode with existing logins: Claude asked Codex for a word, Codex answered, and the answer woke the idle Claude. No keystroke and no approval question. Claude also received a message after its turn was interrupted with Esc, and nothing was sent after the switch went off.
- Native Windows with fake CLIs: the wake-up hook, the Codex queue through a `.cmd` shim with quotes and `&`, refusal before and after the switch. Real CLIs on native Windows were not tested.
- The 0.7 and 0.8 native checks passed again. A window showing a project was restored from another window, and Windows accepted a notification; how it looks was not checked.
- Not tested: more than two real AIs at once, real AIs in bypass mode, long exchanges with real models, and installing over an earlier version.

## TX 0.8.0

- 217 browser tests with mocked IPC. Linux Rust: 234 core and one integration passed in three consecutive parallel runs, six ignored. Windows Rust: 199 core and four desktop, four ignored.
- Native Windows app, disposable identity, fake CLIs: adding and signing in to a Claude and a Codex account, bypass flags, separate profiles, both conversations continued after a restart, and a second window refused the same conversations. The 0.7 native checks passed again.
- Native Windows app with a WSL project and real signed-in Claude Code 2.1.358 and Codex 0.179.0: one short prompt each, then a restart; both continued the same conversation. Lazygit opened on F4 and closed with q.
- Lock handling after a WSL helper crash is tested by simulation, not by killing a helper under a running CLI. If a job started by an AI runs as another user, TX may be unable to stop it.
- Codex conversation tracking relies on its terminal title and session file names. An update to either can make TX fall back to the CLI's own list.
- Not tested: two real accounts of one provider side by side, real CLIs on native Windows, Lazygit on Windows, and installing over 0.7.1.
- TX 0.7.1 cannot read an account list that contains an account in bypass mode.

## TX 0.7.1 rename and packaging

- The TX installer was built from `fec0a37`; later release commits update documentation and repository metadata only.
- Frontend build and 206 browser tests passed; five workbench tests passed again after the icon change. Linux Rust passed serially: 231 core and one integration, six ignores. A parallel run failed the unlinked-executable and crashed-window recovery tests; parallel instability remains unresolved.
- The musl helper and Windows production installer built successfully. Extracted helper and four notice files matched their inputs; the executable differed only by Tauri's expected three-byte bundle marker. Executable metadata and embedded icon identify TX.
- A separate debug Windows app with a disposable identity passed native title, welcome/status text, icon loading and clean exit. This is not a run of the shipped executable. Installation, upgrade/migration and real accounts remain untested for TX; Windows Rust tests were not rerun for the rename.

## AX 0.7.1 baseline

- Windows AI terminals no longer show AX's launch command. It is passed in an environment variable that is cleared before the program starts; the existing ConPTY test with awkward arguments covers the new path.
- Launch AIs pressed while a project is loading now waits instead of doing nothing, and a window opened for one project avoids storage that still holds another project's drafts.
- 206 browser tests; Linux Rust 231 core and one integration; Windows Rust 197 core and four desktop tests (four ignored). The native Windows and WSL checks described for 0.7.0 passed again.

## 0.7.0

- 204 browser tests passed with mocked native IPC, including software-rendered WebGL and recovery from a lost graphics context.
- Linux Rust: 231 core tests and one integration test passed, with six helper-test ignores. Windows Rust tests were first rerun for 0.7.1.
- An isolated Windows 11 debug build passed with real windows, ConPTY and WSL terminals and fake CLIs: two projects in two processes, closing and switching projects, a WSL project after a Windows one, review and revert with CRLF, launching two accounts, a selection arriving as one paste without Enter, an account locked against deletion by another window, and an unsaved draft recovered after a window was killed.
- On one machine with a 165 Hz display and an RTX 4060, one terminal printing 20,000 lines kept a 6.2 ms 95th-percentile frame time. This is a single measurement, not a benchmark against other terminals.

AI status is a reading of what each CLI shows. Codex's working title and both CLIs' question prompts were taken from the installed programs. Claude's working marker was not observed during a real task, so treat **Working** for Claude as unconfirmed. Send selection checks for a visible message box, but a CLI can open a prompt between that check and the paste.

Up to 16 windows can be open. Terminal checkpoints are shared between windows and capped, so the least recently updated leave first. Files that cannot be shown as text, including links, cannot be reverted from the review. Two windows can use one account at the same time; how each provider's CLI handles that is up to the CLI.

## 0.6 baseline

- 170 browser tests passed with mocked native IPC.
- Linux Rust: 222 core tests and one account-terminal integration passed (six helper-test ignores).
- Windows Rust: 187 core tests and four desktop tests passed (four helper-test ignores).
- Native Windows and WSL fixtures used actual terminal/helper processes and separate fake provider profiles. They covered malformed checkpoint archiving, authored handoffs, Claude→Codex and Codex→Claude reviews, source Stop and prepared paste without Enter.
- Linux MCP fixtures covered billing refusal, maximum handoff preservation, responsive ping/save during a review, cancellation and active-peer EOF cleanup.

## 0.6.1 patch

The checkpoint dialog previously had a body wider than its container. The patch sizes the dialog to the viewport, keeps footer controls visible while its body scrolls vertically, aligns checkboxes and opens the preview at the start. Recovery-only text now explains how it differs from an authored handoff.

- All 175 browser tests passed with mocked IPC, including 1920×1080, 1366×768, 900×640 and 595×930 checkpoint viewports, long account names, live peer labels and visible errors. The 29 affected language/terminal tests passed again after Windows import-path normalization; those browser tests ran on Linux, not Windows.
- Rust test builds for the x86-64 musl target passed 222 core tests and one integration test, with six helper-test ignores. An initial parallel run crashed with SIGBUS; a serial run and a fresh default-parallel rerun both passed. The initial crash remains unexplained.
- The actual release helper passed MCP handoff, cross-provider review, billing refusal, cancellation and EOF cleanup fixtures.
- An isolated Windows debug build with that helper passed actual Windows/WSL terminal fixtures using fake CLIs: malformed checkpoint preservation, authored handoff, both peer-provider directions, source Stop and prepared insertion without Enter. Native WebView checks at an emulated 900×640 viewport confirmed no horizontal overflow, complete footer buttons and preview starting at the top.
- A clean staged-source export built its frontend using the existing installed dependency directory. This was not a fresh network install.

The final installer was built separately in release mode. Package inspection is described in the GitHub release notes. Windows Rust tests were not rerun for 0.6.1; the 187 core and four desktop results above belong to the 0.6 baseline. Installer execution and upgrade behavior have not been tested.

## Not established

Real authenticated provider cooperation, same-provider peer routing, real quota exhaustion, actual CLI MCP permission screens, installed upgrades/migration and full IME behavior remain manual checks. Native Windows active-peer cancellation and hard-killed WSL peer behavior were not separately exercised. The latest cancelled-start and incomplete-cleanup paths were source-reviewed without dedicated fault injection.

Authored handoffs depend on agents calling their tools. Snapshots may lag output by about ten seconds, and authored session files are not automatically pruned. Recognized permission-bypass flags suppress peer lists, but detection is not a complete policy parser. Other terminals remain independently active. No comparative RAM/CPU claim is made.

A browser test proves UI behavior with mocked IPC; it is not a native app test. A fake CLI proves routing, flags and lifecycle plumbing; it is not a real provider subscription or model test.
