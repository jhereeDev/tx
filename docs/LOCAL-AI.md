# Local AI: small helpers that run on your own PC

Local AI is new and optional. TX works without it. It gives you two things:

- **Talk instead of type.** Hold a key, say what you want, let go. The text appears in your terminal. TX does not press Enter.
- **Three small text jobs:** clean up dictated text, draft documentation, and summarize terminal output.

You do not need both. For talking only, do steps 1, 4 and 5. For the text jobs only, do steps 2, 3 and 5.

## What it does not do

- It does not replace Claude, Codex or Grok. It is much smaller and makes more mistakes.
- It does not change files, run commands or press Enter. It gives you text, and you decide.
- Talking works in **English only**, and the text appears after you let go of the key, not while you speak.
- **Documentation** and **Summary** open as an article and are kept in this project under **Reading**, **Documents**, the newest 100. **Edit text** changes what you copy, not the kept one.
- **Documentation** and **Summary** give drafts. In our test, one summary said an unfinished upload had worked, and two documentation drafts stated small things the code did not say. Check them against the source before you use them.
- TX downloads and installs nothing for this. You do that yourself, in the steps below.

## What your PC needs

| | For the text jobs | For talking |
|---|---|---|
| Windows | Windows 10 22H2 or newer (required by Ollama) | 64-bit Windows on an Intel or AMD processor |
| Free disk space | About 8 GB: at least 4 GB for Ollama, 3.3 GB for the model | About 0.3 GB, or 3 GB with an NVIDIA card |
| Graphics card | Helps a lot. The model used about 4 GB of its memory in our test | Helps. The larger speech model used about 1 GB in our test |
| Without a suitable card | Works, but slower | Works with a smaller speech model |
| Also | | A microphone |

We tested on one PC: Windows 11, an NVIDIA RTX 4060 with 8 GB, and an AMD Ryzen 5 7500F. Other PCs will be faster or slower.

**Do you have an NVIDIA card?** Press Ctrl+Shift+Esc, open **Performance** and look at the **GPU** entries. For the steps below its driver has to be version 551.61 or newer. To see the version, open PowerShell and type `nvidia-smi`.

If your projects are in WSL, install everything here in **Windows**, not in WSL. TX always runs Local AI on the Windows side.

## Step 1. Make a folder for the speech files

Make a folder that can stay where it is, for example `C:\local-ai`. TX remembers the exact place of the files, so do not move them later. If you only want the text jobs, skip this step.

## Step 2. Install Ollama

Ollama is a separate free program that runs the language model.

1. Open <https://ollama.com/download> and download the Windows installer, `OllamaSetup.exe` (about 2.1 GB).
2. Run it. It does not need administrator rights.
3. Ollama then runs in the background. Its icon is near the clock.

## Step 3. Download the language model

1. Open the Start menu, type `PowerShell` and open it.
2. Type this line and press Enter:

   ```powershell
   ollama pull qwen3.5:4b
   ```

3. Wait until it says `success`. The model is 3.3 GB. Its page is <https://ollama.com/library/qwen3.5>.

If PowerShell does not know `ollama`, close PowerShell, open it again and try once more.

Why this model: we gave two models the same small jobs, and `qwen3.5:4b` did better than the larger `qwen3:8b`. Other models in Ollama can be chosen too, but we have not tested them.

## Step 4. Get the speech program and the speech model

### The speech program

The program is whisper.cpp. Its Windows files are on this page, under **Assets**:

<https://github.com/ggml-org/whisper.cpp/releases/tag/b5907>

Use this link. The page that GitHub marks as the latest version (v1.9.6) has no files for Windows; it points to the page above. This is also the version we tested.

Download **one** of these:

| Your PC | File | Size |
|---|---|---|
| NVIDIA card | `whisper-bin-win-cuda-12.4.0-x64.zip` | 736 MB |
| No NVIDIA card, or not sure | `whisper-bin-x64.zip` | 9 MB |

1. Right-click the downloaded file, choose **Extract All** and pick your folder from step 1.
2. You now have a folder `Release` with many files. Keep them together. The one TX needs is **`whisper-cli.exe`**. Do not open it yourself; TX does that.

The program also needs the Microsoft Visual C++ Redistributable. Many PCs already have it. If you are not sure, install it: <https://aka.ms/vc14/vc_redist.x64.exe> (19 MB, from Microsoft).

### The speech model

Click the file name to download it, and put it in your folder from step 1. The files come from the makers of whisper.cpp: <https://huggingface.co/ggerganov/whisper.cpp>

| Your PC | File | Size | Time for an 11.5-second recording on our PC |
|---|---|---|---|
| NVIDIA card | [`ggml-large-v3-turbo-q5_0.bin`](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin) | 574 MB | about 1.5 seconds |
| No NVIDIA card | [`ggml-small.en-q5_1.bin`](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin) | 190 MB | about 3 seconds |

The large model also works without an NVIDIA card, but it took between 13 and 48 seconds for the same recording. TX stops waiting after 90 seconds. The times are from a computer voice, not a person.

### Optional: check the downloads

In PowerShell, `Get-FileHash` followed by a space and the file's path shows a long code. It should match, whether in capitals or not:

| File | SHA-256 |
|---|---|
| `whisper-bin-win-cuda-12.4.0-x64.zip` | `34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039` |
| `whisper-bin-x64.zip` | `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b` |
| `ggml-large-v3-turbo-q5_0.bin` | `394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2` |
| `ggml-small.en-q5_1.bin` | `bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30` |

## Step 5. Choose them in TX

1. In TX, press **Ctrl+Shift+P**, type `Local AI` and press Enter.
2. While something is missing, a list called **Still to do** is at the top. Each line says what to do next.
3. For the text jobs: under **Model**, choose `qwen3.5:4b`.
4. For talking: open **Set up speech**. Beside **Speech program**, click **Choose…** and pick `whisper-cli.exe`. Beside **Speech model**, click **Choose…** and pick the `.bin` file.

TX saves each choice at once. The list disappears when all four lines are done. If you set up only talking or only the text jobs, it stays, and that is fine.

## Talking

1. Close the Local AI window and click the terminal you want to talk to.
2. Hold **F11**. TX shows **Listening** at the bottom.
3. Speak, then let go. TX shows **Writing…**, and the text appears in the terminal.
4. Read it, correct it, and press Enter yourself.

- **To cancel**, press Esc while you still hold the key. Switching to another window cancels too.
- One recording can last up to 2 minutes. Then TX stops listening and writes what it has.
- The first time, Windows or TX may ask for the microphone. Allow it, then hold the key again.
- TX gives the speech program the names of your open and changed files, so that it writes those names correctly.

**To use another key:** open Local AI, open the speech section, click the button beside **Talk key** and press the key you want. These work alone: F1, F11, F13 to F24, Insert, Pause, Scroll Lock and Right Ctrl. Or hold Ctrl, Alt or Shift with Space or an F key. TX says so when a key is already needed for something else. Esc keeps the old key.

## The three text jobs

Open Local AI, choose a **Skill**, check the text and click **Run**. Then use **Copy**, or **Put in …** to place the result in your terminal without sending it.

| Skill | What it does | What TX fills in for you | Longest text |
|---|---|---|---|
| **Tidy dictation** | Removes "um", repeats and false starts, adds punctuation | Nothing; paste your text | 6,000 characters |
| **Documentation** (draft) | A short description of a piece of code | Your selected code, or the open file | 20,000 characters |
| **Summary** (draft) | At most five short points about terminal output or a log | The latest output of the active terminal | 20,000 characters |

A text can also be too long for the model before it reaches that number. TX then tells you, and does not quietly cut it.

The first answer after a pause takes longer, because the model has to load. After an answer, Ollama keeps it in memory for 10 minutes.

## Changing a skill

A skill is a small text file with instructions. You can use your own version.

1. Open Local AI and the speech section. The last line shows the folder for your skills, usually `%APPDATA%\dev.scalelabs.leanide\local-ai\skills`.
2. Make that folder if it does not exist.
3. Copy the original from [local-ai/skills](../local-ai/skills) into it and keep its name: `tidy.md`, `document.md` or `summary.md`.
4. Change the instructions and save. TX reads the file every time, so you do not have to restart.

Keep the block between the two `---` lines at the top; a skill without it does not work. `name` and `input` are what TX shows, and `max_input` is the longest text, up to 20,000.

To go back to the original, delete your file. You cannot add a fourth skill this way.

## Privacy

What TX does:

- **Your voice** is recorded only while you hold the key. After you let go, TX writes the recording to a file in its own data folder, gives it to the speech program on your PC and deletes the file, also when something fails. If TX or the PC crashes at that moment, the file can stay behind. TX deletes such files, once they are 10 minutes old, when you next open Local AI.
- **Your text** goes to Ollama at `127.0.0.1`, which is your own PC. TX sends it nowhere else.
- **TX does not keep** the text or the answers of Local AI. It saves only the model you chose, the places of the two speech files and your talk key.

What you should know:

- **Text you put in a terminal is no longer local.** Once you press Enter, Claude, Codex or Grok receives it like anything you type.
- **Ollama also offers models on its own servers.** Their names end in `cloud`. TX does not offer those, because your text would leave your PC. To switch them off in Ollama itself, see [its instructions](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features).
- Ollama and whisper.cpp are made by others. Ollama says it does not see your text when a model runs on your PC, and that it downloads its own updates.

## When something goes wrong

After a fix, open Local AI and click **Check again**.

| What you see | What to do |
|---|---|
| **Ollama is not running**, or "Ollama does not answer" | Open Ollama from the Start menu |
| No model in the list | Do step 3 |
| "(not in Ollama)" beside your model | It was removed from Ollama. Download it again with step 3 or choose another |
| "Choose a model first." | Choose one under **Model** |
| "This text has … characters" or "This text is too long for the local AI" | Use a smaller part |
| "The local AI took longer than 3 minutes." | Use a shorter text, and close programs that use the graphics card |
| "Click the terminal you want to talk to first." | Click in a running terminal, then hold the key |
| "Speech is not set up yet." | Do steps 4 and 5 |
| "There is no speech program at …" or "TX does not find one of the two speech files" | A file was moved or deleted. Choose it again with **Choose…** |
| "Windows or TX does not allow the microphone" | In Windows Settings, open **Privacy & security → Microphone**. Turn on **Microphone access** and **Let desktop apps access your microphone** |
| "No microphone was found" or "I heard nothing" | In Windows Settings, open **System → Sound** and check the microphone under **Input** |
| "Too short" | Hold the key the whole time you speak |
| "I heard no words" | Speak closer to the microphone and try again |
| "The speech program failed" with `0xc0000135` | A file it needs is missing. Install the Visual C++ Redistributable from step 4, and check that all files of `Release` are still together |
| "The speech program failed" with something else | Check that you chose `whisper-cli.exe` and one of the two `.bin` files from step 4. With an NVIDIA card, update its driver, or use the package without NVIDIA |
| "Turning the recording into text took too long." | Speak in shorter pieces, or use the smaller speech model |
| The wrong words, often a name | Open the file with that name in TX before you talk, or correct the text before you press Enter |

## Removing it

Do only the parts you want to remove. TX keeps working.

1. **The language model:** in PowerShell, type `ollama rm qwen3.5:4b`. Do this before you remove Ollama.
2. **Ollama:** in Windows Settings, open **Apps → Installed apps**, find Ollama and choose **Uninstall**. If you moved its models to another folder, delete that folder yourself.
3. **Speech:** delete your folder from step 1.
4. **What TX saved:** close TX, press Windows+R, type `%APPDATA%\dev.scalelabs.leanide` and press Enter. Delete only the folder `local-ai`. This also deletes your own skills. Leave the other files; they are your TX settings and accounts.

The Visual C++ Redistributable can stay. Other programs may need it.
