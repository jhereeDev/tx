# TX

![Claude, Codex and Grok working beside the code in TX](docs/images/hero.png)

TX is a Windows workspace for coding with Claude Code, Codex and Grok. It puts your AI terminals, project files and Git changes in one window, so you can give work to several AIs and review what they change.

**TX 2.0 is an open-source Windows preview, licensed under MIT.** TX has no subscription; AI providers may require their own subscriptions or charge for API use. TX is not affiliated with Anthropic, OpenAI or xAI.

[![TX in thirty seconds](docs/media/tx-2.gif)](https://github.com/jhereeDev/tx/releases/download/v2.0.0/tx-2.mp4)

## Install in three steps

1. Download the Windows installer and matching checksum file from the [GitHub release of 2.0.0](https://github.com/jhereeDev/tx/releases). Check the release version and checksum. The installer is unsigned, so Windows may show a publisher warning.
2. Save your work and close any running TX or AX windows, then run the installer and open TX.
3. Choose **Set up Claude or Codex** on the welcome page to install a CLI, sign in and choose a project folder. For Grok, existing CLI installations or WSL projects, follow the [terminal setup guide](docs/TERMINALS.md).

See the [installation guide](docs/INSTALL.md) for account setup and older AX installations. Start with a small project and review each account's permissions before giving it work.

## What you can do

- **Work with several AIs.** Open Claude, Codex and Grok terminals in a grid. See which are working or waiting for you. Claude and Codex also have a chat view of the same session.
- **Keep files beside the conversation.** Edit files, search your project and review changes side by side. Projects can run in Windows or WSL.
- **Let your AIs work together.** Switch on **AIs can talk**, choose a lead, and follow their messages and task board. Messages can start work without another prompt from you.
- **Approve a plan.** An AI proposes steps; you approve them, and TX hands them out one at a time.
- **Challenge a change.** A second AI lists possible problems, then tries to prove them with tests. Only failing tests that TX runs twice count as proven; opinions and untried checks stay separate.
- **Try separate copies.** Give AIs their own branches and folders, compare the results, then bring selected work into your project.
- **Review and undo.** Inspect Git changes, make commits, and restore files from checkpoints. Undo a prompt keeps files that have changed again since that prompt.
- **Continue your work.** Reopen saved conversations with their original accounts, or preview a hand-over before switching to another AI.

| Challenge: proof that a change breaks | Plan: one AI hands out the work |
|---|---|
| ![A failing test, run by TX, that proves a coupon works twice](docs/images/challenge.png) | ![Plan board with a step that needs the user](docs/images/plan.png) |
| **Chat view of the same session** | **Git: history, branches and sending online** |
| ![A Claude session shown as a chat](docs/images/chat.png) | ![Git history with the change to the cart](docs/images/git.png) |

The pictures show an example project with example answers.

[Every feature, with where to find and how to drive it](docs/FEATURES.md) · [Terminal workflow](docs/TERMINALS.md) · [Local AI helpers](docs/LOCAL-AI.md)

## Preview limits

- AI tools can change files and run programs on your PC. Check **Asks first** or **Works without asking** for each account. File rules are a best-effort check, not a security boundary; separate copies are not sandboxes.
- Challenge needs supported Claude/Codex accounts and tests the project can run. A result with no proven problems does not mean the work is safe.
- An installation of 2.0.0 over 1.11.0 was checked on the project's own PC: eight AI terminals reopened. Installation on a clean Windows system, two real PCs linked together, and a real signed update have not been checked.
- The page for your phone's browser is part of this release. A separate phone app comes later.
- Usage readings can be missing or out of date. Recovery output is not a complete task summary, and keeping terminals running does not survive a PC restart.

Read the [validation notes](docs/VALIDATION.md) and [security notes](SECURITY.md) before relying on TX for important work.

## Build from source

The desktop target is Windows x64. You need Node/npm, Rust with the MSVC toolchain, Visual Studio C++ build tools, Git and WebView2. The bundle also needs a Linux helper built in WSL with Rust and musl tools.

After preparing the helper as described in the [build guide](docs/DEVELOPMENT.md), run in the Windows checkout:

```sh
npm ci
npm run build
npm run tauri -- build --bundles nsis -- --locked
```

The [build guide](docs/DEVELOPMENT.md) includes helper generation, tests and reproducible release builds. A browser preview alone cannot access native files or terminals.

## Licence

TX is [MIT licensed](LICENSE). Dependencies keep their own licences; see [third-party notices](THIRD_PARTY_NOTICES.txt) and the bundled [Rust](third_party/rust-COPYRIGHT-library.html) and [musl](third_party/musl-COPYRIGHT) notices.
