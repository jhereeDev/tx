# Terminals, accounts and handoffs

Use **Maximize terminals** to hide the upper editor/workflow area while retaining your terminal panes. Restore with the same control.

## Launch, status and sending code

**Launch AIs** (F10) starts each chosen account that is not already open and arranges the panes. Without accounts it starts one terminal for each CLI in your settings. Use the command palette to choose which accounts it opens; a new account joins that list.

Each pane shows **Working**, **Ready**, **Needs you**, or **Unknown** when TX does not recognise the screen. TX reads this from the terminal title, progress signals and the prompts on screen, so a CLI update can make it wrong; the terminal itself is always the truth. F8 moves to the next AI that needs you.

Ctrl+L pastes the selected code, with its file and line numbers, into an AI terminal. TX does not press Enter. It inserts only when it can see the CLI's message box and no question; otherwise it copies the code to your clipboard. Look at the pane before you press Enter, because a CLI can open a prompt at any moment.

## Adding accounts

Choose **Add an AI account** in the command palette (Ctrl+Shift+P), the terminal profile menu, the launch list or Agents. Pick Claude, Codex or Grok, name it, and choose **New sign-in** for another account or **Use my existing login** for the one already on the computer. TX fills in the rest; model, folder, runtime and API providers are under **Advanced**. When a sign-in finishes, TX opens that account.

Each account has one choice, in the **Accounts** list under Agents: **Asks first** or **Works without asking**. TX passes the matching option of that CLI (`--dangerously-skip-permissions`, `--yolo` or `--always-approve`), so you never type it. An AI that asks first is started that way too: Claude and Grok with `--permission-mode default`, Codex with `--sandbox read-only --ask-for-approval on-request`. It asks before it edits files or runs commands that can change something; reading can go on without a question, and so can what you allowed in the CLI itself. It counts for new terminals. New accounts start without asking unless you untick that; such panes are marked **Bypass** and edit files and run commands on their own. TX never changes the choice of an account you already have.

**Settings → Terminal profiles** is something else: those terminals use the login already on this computer, not an account. They have the same choice. **Custom** means that other options under **Advanced** decide. Terminals in bypass mode are not offered peer review, but can take part when you switch on **AIs can talk**. Managed chat, workflows and peer reviews never use bypass mode.

## Chat instead of a terminal

Claude and Codex have **Chat** at the top of their pane. It shows the same running session as a conversation: formatted answers, work folded into one line, changed files as cards, pictures, and the AI's questions as buttons. **Terminal** brings the terminal back, and nothing is lost in between. TX remembers the choice for each account. In the command palette, **Show all AIs as a chat** and **Show all AIs as a terminal** set it for all, as does **Settings → Claude and Codex → Open as**. New users start with the chat, or choose during the set-up.

- The message box takes pictures with **+** or by pasting, speech with the microphone, and commands after `/`. Below it stand the model, how long the AI thinks and what it may do without asking; click the first two to change them.

- A message you write while the AI works goes out when it is free. Until then you can take it back.
- Links open in your browser. Pages, pictures and documents of the project open in TX.
- What stands there comes from the file the CLI keeps itself. TX sends it nowhere, and your phone and other PC still get the short form without commands and pictures.
- Not available for Grok and for projects in WSL. They stay a terminal.

## Reopening where you left off

Opening a project starts the terminals it had, with the same arrangement, and each AI continues the same conversation. Nothing is sent to an AI. An answer that was still being written when TX closed is lost. **Reopen** on a stopped AI pane does the same for one terminal. Turn it off with **Reopen terminals with a project** in the command palette.

Claude reports its conversation through a hook that TX passes for that launch only. Grok does the same through a hook folder for that launch. Codex shows a shortened id in its terminal title, which TX also sets for that launch only, and TX matches it to a Codex session file of the same project. If that is not possible, Codex shows its own list. A conversation belongs to its project and login, and one that is open in another TX terminal or window is not opened twice. TX can only warn, not prevent, when you switch to an open conversation inside a CLI, and it does not know about CLIs running outside TX.

## AIs that talk to each other

**AIs can talk**, in the terminal toolbar, lets the AI terminals of a project window message each other. It is off until you switch it on. Then it stays on, also in other projects and after a restart, until you switch it off. While it is on, messages can start work that uses your plans. Ask an AI in your own words, for example “ask Codex to check this”. **Messages** shows everything they sent.

- One exchange ends after six messages in total. Pressing Enter in a terminal, or sending a prompt from your phone, starts a new one. An AI that was asked can always answer once.
- **One AI leads.** With AIs can talk on, the first AI of a project leads the others. **Let this AI lead the others**, in the right-click menu of a terminal, gives the lead to another AI or, on the one that leads, takes it away. The others start on its work at once. Pushing, publishing, spending money, deleting what they did not make, account or security settings and writing to other people still need your yes; that is an instruction to the AIs, not a lock. The limit of six does not count for the lead. It can send up to 60 messages for each thing you ask, and each gets one answer. The others keep the limit of six. This uses the limits of the other accounts, and an AI without permission questions starts work at once.
- TX never types into a terminal. Claude is woken by a hook that TX passes for that launch; Codex receives messages through `codex queue`.
- **An idle AI starts on a message by itself.** Grok, and a Codex without a conversation, cannot be reached from outside, so TX types the message into their terminal and presses Enter. It does that only while **AIs can talk** is on, the AI is idle, and you have nothing typed there. Otherwise the message waits and TX tells you.
- A message waits while the receiver is asking you something, and for Codex also while it is working. A message not delivered within 30 minutes is dropped.
- Switching off cancels waiting messages. It does not stop an AI that is already working, and a message Codex was taking at that moment may still arrive.
- AIs in bypass mode take part. A message from one AI can then make another edit files or run commands without asking you.
- Messages use your subscriptions like any prompt. They stay on this computer and are deleted after the window closes.

## Challenge

**Challenge** in the terminal bar asks another AI to break the change you have now: your uncommitted work, or the last commit when there is none. An opinion does not count. It has to write a test that fails, and TX runs that test itself.

1. Say what the change should do. The challenger gets this and the change, not what the builder says about it.
2. Check the two test commands under **How this project runs tests**. TX suggests them from your project and runs them on your computer, in copies of the project. Clicking **Try to break it** approves them.
3. TX runs all your tests first. If they already fail, it stops there and uses no AI.
4. The challenger works in its own copy. TX runs its test twice, each time in a new copy that no AI was given. Only a test that fails both times is a proof.
5. **Add the test and hand it to** the AI that made the change adds the file and puts the request in its terminal. You press Enter. When that AI finishes, TX runs the original test again, even if the file in your project was changed.

What the results mean:

- **Proven: it breaks**: the test fails. Read it: whether it asks for the right thing is still your judgement.
- **Fixed**: the same test ran and passes, and so do all your tests if there is a command for them.
- **Passes, but not confirmed**: the command succeeded, but TX could not see that the test ran, or the test setup changed since the proof.
- **No reproduced failure**: this AI could not prove a defect this time. It is not a guarantee.

**Copy proof as image** makes a card without your project, file or account names; the title and explanation are the AI's own words, so read them before you share. **Only review it** returns findings instead of proof. A finding is marked outdated when its file changes.

TX reads the results of Vitest, Jest, Mocha, Playwright, pytest, Cargo, `node --test` and `go test -v`. Copies leave out files that Git ignores, links, files above 50 MB and files that look private, such as `.env`. Installed packages are linked, not copied. The copies are not a sandbox: tests run with your rights, as they do in a terminal. A challenge uses the subscription of the challenger. TX does not start one that it cannot confirm to be a subscription.

## Site preview, pictures and dictation

**Site preview** (command palette, or a localhost link in a terminal) opens your development server beside the code. Only addresses on this computer with a port work. The page stays on that address, cannot open windows or download files, forgets its logins when closed, and has no access to TX.

- **Pick** an element or take a **Screenshot**. Write what the AI should do, choose the AI, and TX puts your words, the address, the element and a picture in its prompt. You press Enter. Field values are not included as text, but a picture shows whatever is on the page.
- Paste or drop a PNG, JPEG, GIF or WebP picture of up to 10 MB on an AI terminal. TX stores a copy for seven days and puts its path in the prompt.
- **Dictate** opens Windows voice typing (Win+H). Microsoft's service turns speech into text.

The page is hidden while a menu or dialog of TX covers it. It uses memory only while it is open.

## Team

**Team** in the status bar shows what waits for you: questions, terminals that seem to need an answer, reached limits and results of scheduled tasks. Below that is the board of this project, shared by you and every AI in it, also across windows and restarts.

- Write the goal and tasks, or let the AIs add their own. They are told to read the board before larger work, name the files they will edit, and update it when they are blocked or done. Whether they do is up to them.
- An AI can change only its own tasks and take ones nobody has. When its terminal closes the task stays its own, because the work may be half done. You decide who gets it. A reopened conversation keeps its tasks.
- TX warns when two AIs claim the same file. It does not stop them. What an AI says is marked as such; a yellow file has changes that are not committed, and TX cannot tell who made them.
- An answer to a question goes into the prompt of the AI that asked. You press Enter. TX cannot see what you sent, so the answer stays under **Answered questions**.

When an account reaches its limit, **Continue in another AI** opens **Switch AI** with a free account chosen, if there is one. Nothing starts until you confirm. The tasks move along.

## Ask several AIs, and scheduled tasks

Both start a fresh, separate run of an account's CLI that can read the project and change nothing. That is a limit of the CLI, not a request. A run uses the account's limit, and one whose billing cannot be verified as a subscription is refused.

- **Ask several AIs** sends one question to up to four accounts. They do not see each other's answers. Put one answer or all of them in an AI's prompt, or copy them.
- **Scheduled tasks** run once on a date or on chosen weekdays, by the clock of this PC, and only while the project is open in TX. A time that passed more than 15 minutes ago is shown as missed and does not start by itself. One runs at a time, for at most 10 minutes. After three failures in a row or a reached limit the task pauses and says why.
- Closing the project or TX stops what is running. Nothing is repeated by itself.

## Separate copies

**Terminal → Separate copies** gives an AI its own branch and folder, so two AIs do not edit the same files. A copy starts from your last commit; work you have not committed is not in it. An account that is already open can also work in a copy.

**See changes** shows its work, new files included. **Commit** and **Bring in** show it too, and approve exactly what is shown: if anything changed since, TX asks you to look again. **Bring in** merges into the branch you have open, only when your project has no uncommitted changes and nothing conflicts. TX never resolves a conflict. **Remove** lists the files that would be lost, also those that Git ignores, and needs a second click. Commits that your project lacks stay on a branch.

One AI at a time works in a copy. Challenge works on the project itself, so bring the work in first.

**Plan**, above the list of AIs, lets one AI hand out the work. Write a goal and choose the AI that leads. It proposes steps; you change them, choose who does and who reviews each one, and approve. Then TX gives out one step at a time, as soon as that AI is free. When it hands a step in, TX keeps the files as they are at that moment, another AI reviews exactly that, and you accept it or send it back.

- Only you approve, accept and send back. An AI cannot add steps after your approval. It covers work on files in this project, not publishing or paying, but an AI that works without asking is not stopped by this rule.
- A step that cannot go on moves to **Needs you** and says why: a question, a usage limit, a closed terminal, or an AI that stopped without handing in.
- One approval covers a limited number of prompts. TX never sends a prompt again by itself if it cannot tell whether it arrived.
- A plan needs a Git project with a first commit. TX does not commit or merge.

**One task, several AIs…** in the command palette gives two to four AIs the same task, each in a new copy. TX sends the task as soon as an AI's message box is free, so answer it if it asks whether to trust the folder. **Compare what several AIs did…** shows their changes side by side. You bring one in under Separate copies, as always. Every AI uses its own plan.

Copies separate source files only. They share the Git repository, installed packages, ports and databases.

## Recording mode

**Recording mode** in the command palette puts solid bars over the names of accounts, projects, folders and branches in the main window, and stops Windows notifications. It stays on until you click **Recording mode** in the status bar. **It does not cover terminals, open files, the file tree or dialogs**, so look at those before you record.

## Failed GitHub builds

**Watch the GitHub builds of this project** in the command palette asks GitHub once a minute whether a build of the open branch failed. It uses your own GitHub CLI (`gh`), which must be installed and signed in where the project is: Windows or WSL. It is off at first. When a build fails, **Give it to an AI…** shows the end of its log and puts it into a prompt. You press Enter. A log can contain text from other people, so look at it first.

## Give an AI a secret

**Give an AI a secret…** in the command palette puts a key into a file in TX's data folder and only the path of that file into the prompt. The value then does not stand in the conversation or in your terminal history. **The AI can still read the file, and what it reads goes to its provider**, so use keys with few rights that you can replace. TX deletes the files when you close the project, or after a day, as soon as TX has that project open. Programs that run as you can read them until then.

## Find in a terminal

Ctrl+F in a terminal searches what it still holds. Enter goes to the older match, Shift+Enter to the newer one, Escape closes. The program in the terminal does not get Ctrl+F any more.

## Right-click menus and the panel position

The menus work as in VS Code. Shift+F10 or the menu key opens them too.

- **A terminal, its tab or the bar above it:** Split, New Terminal, Copy, Paste, Find, Select All, Clear, Kill Terminal, Maximize Panel Size, Hide Panel. The tab also has Rename, which lasts until the terminal closes. A paste goes through the same check as Ctrl+V.
- **Panel Position** puts the terminals at the bottom, left or right of the editor. **Align Panel** keeps them under the editor (Center) or gives them the full width under the explorer as well (Justify). TX remembers both.
- **Split** on a shell starts another shell. On an AI it asks for another account, because one account runs in one terminal.
- **The Files heading:** moves the files to the left or right, or hides them.
- **Explorer:** New File, New Folder, Open, Reveal in File Explorer (Shift+Alt+R), Open in Integrated Terminal, Cut, Copy, Paste (Ctrl+X, C, V), Copy Path (Shift+Alt+C), Copy Relative Path, Rename (F2) and Delete (Del).
- **Editor tabs:** Close, Close Others, Close to the Right, Close All, Copy Path.

Text you select in a terminal is copied at once. Claude draws its own selection and asks TX to copy it. TX does that at once only if the text is exactly what you just marked with the mouse, once for each selection. Something else that a program wants to copy right after a selection or Enter, such as Claude's `/copy`, is shown to you first with a Copy button. At any other time it is ignored. A terminal can never read your clipboard.

Cut, Copy and Paste work inside the open project, not with File Explorer. A copy never replaces a file: it becomes `name copy.ts`. TX does not copy links, a `.git` folder, or more than 20,000 entries or 1 GB at once. Delete moves to the project's `.lean-ide-trash` folder. Rename, Cut and Delete need saved files. There is no Open to the Side yet, because TX has one editor.

## Grok

TX opens the Grok CLI like the other two: accounts, the grid, status, reopening, checkpoints, the team board, separate copies, handoffs and messages. Install it from x.ai and sign in once, or add an account with its own sign-in.

- Grok 2.0.25 takes no tool server for a single launch. TX gives it its tools as one shell command and allows only that command, for that terminal. Nothing is written to Grok's settings or to your project.
- Grok also reads your Claude Code setup by itself: instructions, permission rules, plugins and tool servers. That is Grok's own behaviour. `[compat.claude]` in its `config.toml` turns it off.
- Not available for Grok: managed chat, workflows, peer review, Challenge, **Ask several AIs** and scheduled tasks. TX has not verified a read-only mode or its billing.
- `grok usage` shows your plan, and whether pay-as-you-go is on. If it is, work can go on past the plan's limit at a price. While a Grok terminal is open, TX asks `grok usage --json` at most every five minutes, with the same login folder as that terminal. It does not read Grok's login file. If the command fails or the answer is not the known shape, the usage window names Grok and says there are no numbers. It never shows 0% for that.

## Usage and limits

The status bar shows how much of each subscription is used, for the Claude, Codex and Grok terminals open in this window. Click it for every limit and its reset time. TX tells you at 90%, when a limit is reached and when it resets. For Grok it also says when pay-as-you-go is on, because work can then go on past the plan at a price.

The numbers come from the CLIs and cost no tokens. Claude and Codex change after each answer, so work done outside TX shows up with the next one. Grok is asked at most every five minutes while one of its terminals is open. Claude reports them only for paid claude.ai plans and through its status line. If you made your own status line, TX leaves it alone and has no numbers for Claude. On Windows the same can happen if TX is installed in a folder with spaces that has no short name.

While **AIs can talk** is on, TX also acts on a limit:

- Messages to an AI at its limit wait for the reset, and the sender is told.
- After the reset TX tells Codex to continue, but only a terminal whose last task the limit cut off. Claude Code continues by itself, unless you turned that off in Claude Code.
- An AI that is still waiting for an answer from it is told that it can work again. Others are not, because each notice uses some of their limit.

These notices start work without you, also while TX runs in the background. They start one new exchange of at most six messages for each reset. Nothing is sent while the switch is off or after TX closes. If the last numbers before the limit were missing or below 80%, TX does not know the reset time and sends nothing. At 100% TX treats Claude as stopped, also if you allowed paid extra usage, so messages to it then wait.

Without that switch, the message about the limit and **Team** offer **Continue when it resets** for a Codex terminal whose last task the limit cut off. It holds for that terminal and that reset only. A minute after the reset TX types one line there and sends it, if the message box is empty. Close Codex's limit screen before you ask for it. If you type there, start something there or switch on **AIs can talk**, it is called off. TX must stay open, and it asks Windows to stay awake until then.

**Keep the PC awake while an AI works** in the command palette (Ctrl+Shift+P) stops Windows from going to sleep by itself during work. Closing the lid or choosing Sleep still works. It is off at first, and the screen may still turn off.

## Usage limits in Chat

When an AI has reached its usage limit, its message box in Chat closes and says when it can work again. It opens by itself after the reset, and what you typed stays. **Continue in another AI** takes the work along; **Write anyway** opens the box at once.

## Notifications

TX sends a Windows notification when an AI needs your answer, or finishes after at least ten seconds, while TX is not in front. It says what the AI works on and in which project, for example “Fix the login page · my-app” and below it “Claude needs your input to continue”. Click it to go to that AI. Turn it off with **Windows notifications** in the command palette.

## Lazygit

F4 opens Lazygit over the other terminals; quitting it returns to them. It must be installed on Windows, or in the distribution for a WSL project.

## Projects and windows

**New project** makes a folder on Windows or in WSL with Git, a `.gitignore`, a first commit and one brief that both Claude (`CLAUDE.md`) and Codex (`AGENTS.md`) read. When you open an existing project, TX shows what already works there and what is missing. It adds Git or the brief only when you click, and never overwrites a file. **Always on here** switches on **AIs can talk** each time you open that project.

Each window holds one project and runs as its own process, with its own drafts and workflow history. Accounts, settings and handoff records are shared. Choosing a project that is already open in another window brings that window to the front. Opening another project while terminals are running asks whether to use a new window or stop them first.

## Keep running after closing the window

Closing a window with open terminals offers **Keep running**. Only the window goes away: terminals, AIs, unsaved files and the "AIs can talk" switch stay as they are, for Windows and WSL projects. TX still notifies you when an AI finishes or needs you.

To come back, start TX again, click its icon near the clock, or choose the project in any TX window (F9). **Stop and close** on that icon asks before it ends anything.

This is a hidden window, not a service. Signing out, restarting Windows, updating TX or a TX crash still ends the terminals. After that TX reopens the conversations, as described above. AIs keep using your subscription while hidden.

TX asks WebView2 to give memory back while the window is hidden or minimized.

## Checkpoints

A checkpoint remembers the project's files as they are, so you can later see what changed since then. TX saves one before you ask an AI something, at most once a minute and not while another AI is working, and whenever you press **Checkpoint** under Changes. Your request waits for its checkpoint, usually a fraction of a second and at most four; if TX cannot finish in time it says that no checkpoint was saved. Automatic ones can be switched off in the command palette.

Choose a checkpoint in the list above the changes, open a file, and **Restore** puts that one file back. The current version goes to `.lean-ide-trash` first. TX refuses when the file changed after you opened it, and a version written while it restores is kept, never overwritten. It cannot stop an AI that writes to the file afterwards. It shows every change since the checkpoint, whoever made it: it cannot tell an AI's edits from yours.

Checkpoints need a Git repository, which TX only asks for the list of files: no Git filter runs, and history, staging and Git's storage are not touched. TX keeps copies of the text files for the last 20 checkpoints, up to 300 MB for each project, in its own data folder. When that is nearly full it starts again and older checkpoints are gone. Files larger than 5 MB, links, and new files that look like secrets (`.env*`, keys) are noted without their content, so TX refuses to restore them. Files that Git ignores are not part of a checkpoint. Only text files up to 2 MB can be shown and restored.

## Reviewing changes

F7 opens the changed files against the last commit. **Accept** stages the file in Git. **Revert** restores the last commit and first keeps the discarded version, and any different staged version, in `.lean-ide-trash` inside the project. Both refuse if the file or its staged version changed after you opened the review. Files that cannot be shown as text, including links, must be reverted with Git.

## Session tools

Each AI terminal receives session-local TX tools; Grok gets them as a command and without the two for peer reviews. No global provider settings are installed. Start a new terminal after adding peer accounts or updating TX.

- `save_handoff`: save public task progress, constraints, completed work, actual test results and next steps.
- `list_peers`: list up to eight configured CLI accounts for the current runtime.
- `ask_peer_review`: request a read-only second opinion when the user asks for collaboration. The primary stays sole writer. Example: “Ask the other account to review these changes; you remain the only writer.”

Normal CLI permissions still apply. Verified subscription profiles can receive peer requests; unknown billing is refused unless you explicitly allow possible charges for that account in the checkpoint dialog. Read-only peer requests are serialized per account and limited to eight attempts per tool-server process. Other independently opened terminals continue running.

## Test account switching without exhausting a subscription

1. Add and sign into two separate accounts for the same runtime.
2. In account A, ask: “Remember marker TX-TEST-42. Next step: create hello.txt containing handoff worked. Do not create it yet. Save a TX handoff using save_handoff.”
3. Choose **Switch AI**. Confirm that the selected record has an authored handoff with the marker and next step. **Recovery only** means no authored summary is available.
4. Select account B and choose **Stop source & open selected AI**. The selected source must stop before its replacement opens.
5. Finish any login/trust/permission prompts. At the normal message prompt choose **Insert handoff**, review the text and press Enter yourself.
6. B should continue from the unfinished step. Repeat in reverse. Same-provider peer routing still needs manual validation.

TX never submits this handoff automatically. If source progress changes while you preview, review again. Your edited handoff text is preserved alongside a new checkpoint, so removed private information is not silently reintroduced into the outgoing text.

## Recovery

TX also saves visible-output snapshots roughly every ten seconds while output changes, bounded to 128 records and 8 MiB across all windows; the least recently updated leave first. These are recovery context, not semantic task summaries. Structured handoffs depend on the agent using its tool; no universal pre-quota signal is available.

Review private content before sharing a handoff. You can disable visible-output capture per terminal. Deleting a recovery record does not delete authored handoff/session files; automatic pruning of those files is not implemented. A damaged recovery file can be archived without parsing its bytes.

Cleanup failure blocks switching while the source tab remains open. Old/closed sessions require confirmation that their previous processes really stopped. Do not confirm while another writer is still active.

## Automatic fallback

Ordinary terminals use manual Switch AI. **Agents → Chat with fallback** and isolated workflows have ordered backups triggered by recognized quota/rate-limit responses. Typing “I hit my limit” does not trigger fallback. These managed flows are separate from terminal handoffs and have their own billing/approval controls.
