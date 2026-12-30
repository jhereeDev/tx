# TX

Formerly AX. TX 1.11.0 is available as an experimental Windows preview.

A Windows coding workspace built around real Claude Code, Codex and Grok terminals.
Edit files, work in Windows or WSL, and prepare a handoff when switching AI accounts.

**Experimental preview.** The Windows installer is unsigned. TX is not affiliated with OpenAI, Anthropic or xAI. Bring your own installed CLIs and accounts.

[Download the Windows preview](https://github.com/jhereeDev/tx/releases/tag/v1.11.0) · [Install](docs/INSTALL.md) · [Terminal workflow](docs/TERMINALS.md) · [Your AIs on another device](docs/REMOTE.md) · [Local AI](docs/LOCAL-AI.md) · [Build from source](docs/DEVELOPMENT.md)

![Four AI terminals side by side in TX, with a list of what each AI is doing](docs/images/terminals.png)

## What it does

- **Chat or terminal**: see Claude and Codex as a conversation with pictures, links, file cards and buttons for their questions, or as the real terminal. One click switches, and it stays the same session. [How it works](docs/TERMINALS.md#chat-instead-of-a-terminal).
- **Set up without a terminal**: TX installs Claude or Codex when you say so, opens the browser to sign in, and lets you pick a folder.
- Native Windows app using Tauri/Rust, CodeMirror and xterm.js/ConPTY.
- Windows and WSL project access, editable tabs, guarded saves, Git diffs, search and document previews.
- One window per project. Open several at once, switch the current one, or close it.
- **Launch AIs** (F10) opens every AI account you choose in one grid. Each pane shows whether that AI is working, ready or needs your answer.
- Send selected code to an AI (Ctrl+L), then review its changes side by side and accept or revert each file.
- Reopen a project with the same terminals and the same AI conversations.
- Give one task to several AIs, each in its own copy, then compare and bring one in.
- **Many projects in one window**: open a folder that has a `projects` folder in it, and each project gets an icon with its own AIs. Click to swap; the others go on working. Each AI is told which project it is for.
- **Your AIs on your phone or laptop**, through your own Tailscale network. Off until you switch it on, and every device needs your yes. [How it works](docs/REMOTE.md).
- **Talk to your AIs** and use small AIs on your own PC to tidy dictation, draft documentation and summarize output. [Set it up](docs/LOCAL-AI.md).
- **AIs by API key**: OpenRouter, OpenAI, Anthropic, Google, xAI, DeepSeek, Mistral, Groq, Together or a service of your own, in a chat beside your files. The service bills each use.
- Watch a project's GitHub builds and hand a failed one to an AI. Give an AI a key through a private file. Search in a terminal (Ctrl+F). Cover names while you record.
- Right-click menus as in VS Code, for files, tabs and terminals. Put the terminals at the bottom, left or right.
- Add several Claude, Codex and Grok accounts in a few clicks. Each has one plain choice: **Asks first**, which makes the AI ask before it changes something ([with the exceptions you allowed](docs/TERMINALS.md#adding-accounts)), or **Works without asking**. New ones work without asking unless you untick it, so use them on projects you trust.
- **Challenge**: one AI builds, another has to break it with a failing test. TX runs the test itself, and runs the same one again after the fix.
- **Site preview** beside the code: click an element or take a screenshot, say what should change, and TX puts both in an AI's prompt. Paste or drop pictures on an AI too.
- **Team**: one board with the goal, tasks, who works on which files, and a warning when two AIs claim the same one. Their questions, limits and results wait for you in one place.
- **Ask several AIs** the same question and read the answers side by side.
- **Scheduled tasks**: an AI looks at the project at a planned time, or when TX starts, and reports. It can only read. Ready-made: open pull requests, and news about people and companies you choose, found by Grok.
- **Separate copies**: give an AI its own branch and folder, look at its work, then bring it in.
- **New project** sets up Git and one brief that Claude and Codex both read. An existing project shows what is ready.
- **One AI leads**: with AIs can talk on, the first AI of a project hands out work to the others, and they start on it at once. Choose another lead, or none.
- **Reading**: news as cards you can filter, open and save, and documents of the small AIs as articles.
- **AIs can talk**: let the open AI terminals message each other, with a visible log and a limit. Grok reads its messages at the end of its next answer.
- **Usage**: see what each subscription has used and when it resets. After a reset TX can wake Codex and tell the AI that is waiting for it.
- **Keep running**: close the window and your AIs carry on. Open TX again to come back to them.
- **Checkpoints**: see what changed since you last asked an AI, and put single files back.
- **Update notice**: TX tells you when a new version is out and installs it when you click. Can be switched off.
- Windows notifications that say what an AI works on, when it finishes or needs you. Click one to go there.
- Lazygit on F4.
- Command palette (Ctrl+Shift+P), recent projects (F9) and GPU-drawn terminals with split, grid and full-height views.
- Separate CLI account profiles and session-local tools for authored handoffs and read-only peer reviews.
- **Switch AI** previews saved context, stops the selected source and opens the next account. You confirm insertion and press Enter yourself.
- Optional managed chat and isolated multi-step workflows with ordered backup accounts and approval before Apply.

Opening a project starts the terminals it had last time; you can turn that off. TX starts no AI work by itself, with two exceptions. While **AIs can talk** is on, messages between AIs and notices after a usage limit resets can start work without you. A scheduled task that you set up starts at its time, while its project is open. Terminal switching is manual. Automatic quota fallback belongs to managed chat/workflows, not ordinary interactive terminals.

## The AIs of your other PC

Two Windows PCs with TX can show each other's AIs, over your own Tailscale network. You compare six digits once, and each PC decides whether the other may only look or also type. Off until you turn it on. **New in 1.11, and not tried on two real PCs before the release.**

## Your AIs on another device

Look at the AIs of a TX window, and answer them, in the browser of your own phone or laptop. It works through your personal [Tailscale](https://tailscale.com) network, not over the public internet, and it is off until you turn it on.

Whoever can type to an AI that works without asking can run commands on your PC. TX therefore refuses networks with devices of other people, such as a company's, and you choose for each device: **Look only** or **May type**. This has not been tried with a real phone or laptop yet. Read [the step-by-step guide](docs/REMOTE.md) first.

## Local AI

Hold a key and talk instead of typing, or let a small model on your own PC tidy dictated text and draft documentation and summaries. Optional; you install the programs yourself. See [the step-by-step guide](docs/LOCAL-AI.md).

## Screenshots

These show a made-up shop project with example text in the terminals.

**Plan.** One AI proposes the steps, you approve them, and TX hands each one to an AI and its reviewer.

![The Plan view with steps to do, in work and done](docs/images/plan.png)

**Review.** Look at what an AI changed, then accept or revert each file.

![A file's changes against the last commit, with Accept and Revert](docs/images/review.png)

## Quick start

1. Install the Windows preview from Releases. Read [the install notes](docs/INSTALL.md).
2. Open a small Windows or WSL project. Install your chosen CLI in that same runtime.
3. Press Ctrl+Shift+P and choose **Add an AI account**. Pick Claude, Codex or Grok, name it and sign in. Repeat for each account.
4. Open a terminal. Ask the agent to save a TX handoff after a useful milestone.
5. Use **Switch AI** when you want to continue with another account. Check the preview and finish any CLI trust/login prompts before inserting it.

## Current limits

A recovery snapshot is visible terminal output, not an authored task summary. Structured handoffs depend on the agent using its tool. Usage numbers are only as new as the last answer in TX, and some plans and setups report none.

Cross-provider routing has been exercised with fake CLIs through native Windows/WSL processes. Real authenticated provider cooperation, same-provider peer routing, actual quota exhaustion, installed upgrades and the full IME matrix remain manual checks. Read-only peer tools do not make a hostile primary agent safe. See [validation and limitations](docs/VALIDATION.md) and [security notes](SECURITY.md).

## Development

Requires Node/npm, Rust and platform prerequisites. Core tests can run on Linux without the desktop GUI libraries. The desktop target is Windows x64; Linux supplies the WSL helper.

```sh
npm ci
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
npm run build
npx playwright install chromium
npm run test:ui
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --locked
```

The desktop bundle also needs the Linux helper; follow [the complete build instructions](docs/DEVELOPMENT.md). Browser-only preview does not provide native file/terminal access.

## License

TX source is [MIT licensed](LICENSE). Dependencies retain their respective licenses; see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt) and the bundled [Rust](third_party/rust-COPYRIGHT-library.html) and [musl](third_party/musl-COPYRIGHT) notices.
