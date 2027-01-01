# Local AI

Local AI is optional. TX works without it.

It runs small helpers on your own PC:

- **Talk instead of type.** Hold a key, speak, let go. The text appears in the terminal. TX does not press Enter.
- **Short notes.** When an AI finishes a task, TX can write a short note on this PC. You read it in **Local AI**.

These notes are drafts. TX never sends a draft to another AI, and never runs a draft, by itself. You read it, then decide.

Commit messages and task labels from the local model are not available yet.

## Set it up

You do not need to know Ollama or where the files live.

1. Open a project.
2. Press **Ctrl+Shift+P**, type `Local AI`, and press Enter.
3. Click **Set up local AI**.
4. Read the list. TX shows each download, its address, its size, and the folder it will use.
5. Click **Yes, set up local AI**. If you do not want talking, click **Set up without speech**.
6. Watch the progress. **Stop** cancels.

Nothing is downloaded until you say yes. TX does not ask for administrator rights. If a company PC blocks the install, ask IT.

If a file does not match its published check, TX deletes it and does not use it.

## What TX downloads

These sizes and checks are the ones TX itself uses. They were recorded on 2026-12-31.

| What | From | Size |
|---|---|---|
| Ollama for Windows | [OllamaSetup.exe v0.40.26](https://github.com/ollama/ollama/releases/download/v0.40.26/OllamaSetup.exe) | 2,109,369,192 bytes |
| Writing model `qwen3.5:4b` | [qwen3.5:4b](https://ollama.com/library/qwen3.5:4b) | 3,324,173,934 bytes |
| Speech program, no NVIDIA card | [whisper.cpp CPU](https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip) | 9,168,428 bytes |
| Speech program, NVIDIA card | [whisper.cpp NVIDIA](https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip) | 735,571,214 bytes |
| Speech model, no NVIDIA card | [small English model](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin) | 190,098,681 bytes |
| Speech model, NVIDIA card | [large turbo model](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin) | 574,041,195 bytes |

The speech program also needs the Microsoft Visual C++ Redistributable. Many PCs already have it. TX does not install that, because it can ask for administrator rights. If speech cannot start, install it from Microsoft: [Visual C++ Redistributable](https://aka.ms/vc14/vc_redist.x64.exe).

## Read a draft

1. Press **Ctrl+Shift+P**, type `Local AI`, and press Enter.
2. Read the note.
3. Open **What this came from** and compare the note with the original text.

The window says: **Short notes written on this PC. Nothing here is sent to another AI or saved into your files.**

Each draft also says: **This is a draft. Check it against what it came from.**

**Delete** removes one note. **Delete all** removes the notes in this window.

## More options

**More options** is for a one-off job, or if you already have the files.

1. Open **Local AI**.
2. Click **More options**.
3. Choose a **Skill** and a **Model**.
4. Check the text and click **Run**.
5. Click **Copy**, or **Put in** the open AI. TX then says **Check the text, then press Enter.**

The skills TX offers are:

| Skill | What it does |
|---|---|
| **Tidy dictation** | Cleans spoken text |
| **Documentation** | Writes a short draft about code |
| **Summary** | Writes a short draft about terminal output or a log |

The local helper is smaller than Claude, Codex or Grok, and it makes more mistakes. Check every draft.

## Talk

1. Close the Local AI window.
2. Click the terminal you want to talk to.
3. Hold **F11**. TX shows that it is listening.
4. Speak, then let go.
5. Read the text, correct it, and press Enter yourself.

To cancel, press Esc while you still hold the key.

To use another key, open **Local AI**, click **More options**, open the speech section, click the button beside **Talk key**, and press the key you want.

Talking uses a speech program on this PC. In a Claude terminal of a Windows project, the same key uses Claude's own dictation instead.

### Live words for Codex and Grok

With a Deepgram key, Codex and Grok write your words while you speak. Without a key, they use the speech program on this PC.

- **Your voice leaves this PC.** It goes to Deepgram while you hold the key, and Deepgram charges your own account.
- It understands English only.

To set it up, press **Ctrl+Shift+P**, choose **Deepgram dictation…** and enter your own key. TX asks once more before the first use. Open the same window to remove the key.

## Privacy

Your voice is recorded only while you hold the key. The text goes to the helper on this PC.

Once you put text in a terminal and press Enter, Claude, Codex or Grok receives it like anything you type.

Ollama also offers models whose names end in `cloud`. TX does not offer those.

## When something goes wrong

Open **Set up local AI**, or **More options**, and click **Check again**.

| What you see | What to do |
|---|---|
| The local helper is not running | Open **Set up local AI**, or start Ollama |
| **Choose a model first.** | Choose a model under **Model** |
| **The local AI took longer than 3 minutes.** | Use a shorter text |
| **Speech is not set up yet.** | Open **Set up local AI** |
| **The downloaded file did not match its published checksum.** | The file was deleted and not used. Try again later |
| **Local AI setup is already running in another TX window.** | Finish or stop the other window first |

## Remove it

Do only the parts you want to remove. TX keeps working.

1. Open **Set up local AI** and choose **Remove model…**, then confirm twice.
2. Uninstall Ollama in Windows Settings if you do not want it.
3. Close TX, press Windows+R, type `%APPDATA%\dev.scalelabs.leanide`, and press Enter. Delete only the folder `local-ai` if you want TX to forget the local helpers. Leave the other files. They are your TX settings and accounts.
