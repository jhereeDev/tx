# TX phone page, first version

This is the page for a phone's browser. It is part of this release. A separate phone app comes later.

The phone shows what the PC already sends. Every call to the PC goes through `link.js`. The pages are local files. They keep working in the browser, with no address of the PC written in the code, and without the service worker.

## What the phone can do today

- Pair with the code from TX, then read the AI list, one screen, and one conversation.
- Send a prompt, and send a quick answer key, when the device may type.
- Read tasks as a title and one state: Waiting, Doing, Needs you, or Done.
- Read usage as one row per account: name, how much is used, and when it resets. A missing number stays unknown.
- Stop one AI, when the device may type, for the session the phone was shown.
- Work offline far enough to say that the PC cannot be reached, and to show when the PC was last seen.
- Keep only the page files in the service worker cache. The pairing key and the last-seen time stay in the browser. No conversation is stored.

Approvals are answered only on the PC. The phone says "Answer this on your PC".

## Notices

The service worker can show a notice. The text is fixed in `sw.js`:

- `An AI needs you`
- `An AI is done`

The page may ask for the notice only by kind. It never passes a project name, an AI name, or a line of the conversation. Sending a notice from the PC waits for the new connection. This version does not register for push.

Voice is the phone keyboard. The page does not record.

## Calls the PC serves today

| action | given | answer |
|---|---|---|
| `POST /api/pair` | `{code, name}` | `{state:"asked", ticket}` |
| `POST /api/pair-wait` | `{ticket}` | `{state:"asked"}`, `{state:"no"}`, or `{state:"yes", key}` |
| `GET /api/state` | page key | `{pc, workspace, may, rev, at, ais:[{id, name, provider, project, status, title, session}]}`. `at` is the PC clock, in seconds |
| `GET /api/screen?id=` | AI id | `{id, screen, text, status}` |
| `GET /api/chat?id=&seen=` | AI id and last revision | `{id, chat:{rev, messages:[{who, text, count?}]}}` or `{chat:null}` |
| `GET /api/tasks` | page key | `{tasks:[{title, state}]}` with state Waiting, Doing, Needs you, or Done |
| `GET /api/usage` | page key | `{usage:[{name, used, reset}]}`. `used` and `reset` are null when TX has no number |
| `POST /api/send` | `{id, text, once}` | `{state:"sent"\|"pasted"\|"refused", why?}` |
| `POST /api/key` | `{id, key, screen, once}` | `{state:"sent"\|"refused", why?}` |
| `POST /api/stop` | `{id, once, session, at}` | `{state:"stopped"\|"asked"\|"refused", why?}` |

Stop interrupts only the work the AI is doing now. The AI stays open. The phone sends the `at` from the last state, not its own clock. The answer is `stopped` only when that AI has left working. If it is still working after a few seconds, the answer is `asked` and the phone says to look at the screen. Stop is refused when the AI is not working, the session changed, the once id was already used, the PC time is older than 30 seconds, or the device may only look.

## Still missing

| action | why it waits |
|---|---|
| approvals | answered only on the PC in this version |
| broken tests | the phone is not sent which test failed |
| notice from the PC | the PC does not yet tell the phone that an AI needs the person, or is done |


## Waiting

**Waiting** means the task is not being worked on right now. That includes a task that has not started, and a task whose work is finished while the next step has not started. It is not the same as Needs you.

## What Android and iPhone need

One set of pages is used for both. There is no Android-only look or gesture. The page uses `viewport-fit=cover` and `env(safe-area-inset-*)` for the notch and the home bar. Fields are at least 16px so iOS does not zoom them. Touch targets are at least 44px.

This is still a page in the browser. A store app would be a Tauri 2 mobile shell around the same pages. Nothing for the stores is installed, and no store account or project file exists yet. **Not verified on a phone or a simulator.**

From Tauri's prerequisites page (https://v2.tauri.app/start/prerequisites/, read 2026-12-31), not installed here:

- Android, on Windows, Linux or a Mac: Android Studio, then SDK Platform, Platform-Tools, NDK (Side by side), Build-Tools and Command-line Tools. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`. Add the Rust targets `aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android` and `x86_64-linux-android`.
- iPhone: only on a Mac, with the full Xcode app, not only the command-line tools. Add the Rust targets `aarch64-apple-ios`, `x86_64-apple-ios` and `aarch64-apple-ios-sim`, and install CocoaPods. This PC cannot build an iPhone app.

Notices and background, from Tauri's notification plugin docs, **not tried here**:

- The plugin's local notices can be scheduled on Android and iPhone. The official plugin does not receive a notice sent by the PC. This page's service worker is the browser only.
- The Rust side of a Tauri app does not keep running after the system stops the app. A notice from the PC while the app is closed needs a push service (APNs on iPhone, FCM on Android), which is not built.
- iPhone repeating notices need an interval of at least one minute. Android can hold a notice back while the phone is idle unless the notice is allowed during idle. Neither is wired.
