# Terminals, accounts and talking

This is how you open AIs in TX, talk to them, and keep the work.

The page for your phone's browser is part of this release. A separate phone app comes later. To use a phone or laptop browser with Tailscale, see [Your AIs on your phone or laptop](REMOTE.md).

## Open your AIs

1. Open a project.
2. Click **Launch AIs**, or press F10.
3. Choose the accounts. TX opens each one that is not already open.

Each pane shows **Working**, **Ready**, **Needs you**, **Unknown**, **Starting** or **Stopped**. TX reads this from the screen. The terminal itself is always the truth.

F8 moves to the next AI that needs you.

**Maximize terminals** hides the editor so the AIs have the window. Click it again to restore the layout.

Ctrl+L puts the selected code into an AI. TX does not press Enter. Look at the pane, then press Enter yourself.

## Add an account

1. Click **Agents**, or press **Ctrl+Shift+P** and choose **Add an AI account…**
2. Pick Claude, Codex or Grok. Name the account.
3. Choose **New sign-in** or **Use my existing login**.
4. Leave **Works without asking for permission** unticked if you want the AI to ask first.
5. Sign in if TX asks.

A new account asks first, unless you already let another account work without asking.

An AI that works without asking is marked **Bypass**. It can edit files and run commands on its own.

## Chat or terminal

Claude and Codex have **Chat** at the top of the pane. It shows the same running session as a conversation. **Terminal** brings the terminal back.

Grok stays a terminal. Projects in WSL stay a terminal.

In **Settings**, **Claude and Codex → Open as** chooses Chat or Terminal for new AIs.

In the command palette, **Show this AI as a chat** or **Show this AI as a terminal** changes the open AI. **Show all AIs as a chat or a terminal** sets them together.

When an AI reaches its usage limit, the Chat message box closes. **Continue in another AI** takes the work along. **Write anyway** opens the box at once.

## Reopen where you left off

Opening a project starts the terminals it had, and each AI continues the same conversation. Nothing is sent to an AI.

Turn this off with **Reopen terminals with a project** in the command palette.

## Rules and tools for all AIs

Press **Ctrl+Shift+P** and choose **Rules and tools for all AIs**.

Set rules and web tools once. Claude, Codex and Grok get them each time you open one. AIs that are already open keep what they started with.

To check a shared web tool:

1. Choose the account first. TX will not check until an account is chosen. If none is chosen, TX says **Choose an account first.**
2. Click **Check sign-in**.

Codex can report whether that account is signed in to the tool.

Claude and Grok cannot report that sign-in. TX shows that the sign-in is unknown, and tells you to check `/mcp` inside that AI.

TX never reads your sign-in data. Only the AI's own program reads it. No password, token or sign-in file is shown in the TX window.

## AIs that talk to each other

**AIs can talk** lets the AI terminals of a project message each other. It is off until you switch it on. Then it stays on until you switch it off.

**Messages** shows what they sent.

One exchange ends after six messages. Pressing Enter in a terminal starts a new one.

With **AIs can talk** on, the first AI of a project leads the others. **Let this AI lead the others** gives the lead to another AI, or takes it away.

Pushing, publishing, spending money, deleting what they did not make, account or security settings, and writing to other people still need your yes.

AIs that work without asking take part. A message from one AI can then make another edit files or run commands without asking you.

## Challenge

**Challenge** asks another AI to break the change you have now. An opinion does not count. It has to write a test that fails, and TX runs that test.

1. Click **Challenge**.
2. Say what the change should do.
3. Check the two test commands under **How this project runs tests**.
4. Click **Try to break it**. **Only review it** returns findings instead of a proof.

What the results mean:

- **Proven: it breaks**: the test failed. You still decide whether it asked for the right thing.
- **Fixed: the same test passes now**: the same test ran and passed.
- **Passes, but not confirmed**: TX could not confirm the proof.
- **No reproduced failure**: this AI could not prove a defect this time.

**Copy proof as image** makes a card. Read the AI's words before you share it.

**Add the test and hand it to** an AI puts the request in that AI. You press Enter.

Challenge works on the project itself. Bring work from a separate copy in first.

## Plan

**Plan** lets one AI hand out the work.

1. Press **Ctrl+Shift+P** and choose **Plan: one AI hands out the work…**
2. Write a goal and choose the AI that leads.
3. Change the steps if you want. Choose who does each one and who reviews it.
4. Click **Approve and start**.

When a step comes back to you, click **Accept** or **Send back**. **See changes** shows the files.

Only you approve, accept and send back.

## Team

**Team** in the status bar shows what waits for you, and the board of this project.

Write the goal and tasks, or let the AIs add their own. TX warns when two AIs claim the same file. It does not stop them.

When an account reaches its limit, **Continue in another AI** can move the work. Nothing starts until you confirm.

## Ask several AIs, and scheduled tasks

**Ask several AIs…** sends one question to more than one account. They do not see each other's answers.

**Scheduled tasks…** run while the project is open in TX, including while the window is hidden with **Keep running**.

## Separate copies

**Separate copies…** gives an AI its own branch and folder.

**See changes** shows its work. **Bring in…** puts that work into your project after you look at it.

**One task, several AIs…** gives the same task to more than one AI, each in its own copy.

## Site preview

**Site preview** opens a development server on this computer beside the code.

Pick an element or take a screenshot, write what should change, and TX puts that in an AI's prompt. You press Enter.

## Other tools

- **Recording mode** covers account, project and branch names in the main window. It does not cover terminals, open files or dialogs.
- **Watch the GitHub builds of this project** asks GitHub whether a build failed. It needs the GitHub CLI, signed in.
- **Give an AI a secret…** puts a key in a private file and only the path in the prompt. The AI can still read that file.
- Ctrl+F in a terminal searches what it still holds.
- **Windows notifications** tell you when an AI finishes or needs you, while TX is not in front. Click a notice to go there.
- **Keep the PC awake while an AI works** stops Windows from sleeping by itself. Closing the lid or choosing Sleep still works.
- F4 opens Lazygit, if it is installed.
- F7 opens the changed files.

## Keep running

Closing a window with open terminals can offer **Keep running**. Only the window goes away. The AIs keep working.

Start TX again, or click its icon near the clock, to come back. **Stop and close** ends them.

This does not survive a restart, sign-out, update or crash.

## Switch AI

**Switch AI** prepares a handoff from one account to another. The first AI must stop before the next one opens.

When the next AI is ready, click **Insert handoff**, read the text, and press Enter yourself. TX never sends that handoff by itself.

## Usage

The status bar shows how much of each open AI's plan is used. Click it for the limits and reset times.

Unknown usage is not zero usage.
