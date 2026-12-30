# Signed TX updates

TX 1.11.0 is the first version that can look for updates. Older versions must be updated by hand. The public half of the update key stands in `plugins.updater.pubkey` of `src-tauri/tauri.conf.json`; the private half is outside the repository. Test identities and non-Windows builds do not update. The update signature is not a Windows certificate: the installer is still unsigned for Windows.

## Release address

TX checks the fixed public HTTPS file `https://raw.githubusercontent.com/jhereeDev/tx/main/update.json`. It does not use GitHub's `releases/latest`, so a release marked pre-release can be offered. The manifest names the exact `v<version>` release asset. No project, account, machine name or user identifier is included in the request. GitHub necessarily sees the connection's IP address and ordinary HTTP headers.

The release publisher must first upload the installer and its `.sig` to the named GitHub tag, then publish the generated `update.json` at that address. Publishing is a separate user-approved step. Until that file exists, automatic failures are silent; a manual check reports that it could not check.

## Keys and build output

The user creates and backs up the real Tauri signing key outside the repository. Only its public key goes into the updater config. Make the first updater-enabled release available as a normal manual installation.

The existing `scripts/build-windows.mjs` uses Tauri's `TAURI_SIGNING_PRIVATE_KEY` and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` environment variables. Do not put their values in command arguments, tracked files, logs or messages. When a key is present for a production build, a temporary build configuration enables `createUpdaterArtifacts`. Tauri signs the installer; the script copies the `.sig` and generates `update.json`, alongside the existing build record and checksums. `TX_UPDATE_NOTES` may supply plain release notes. Without a key, the normal installer build remains unchanged. Test apps never emit update artifacts.

The pinned CLI writes the release version into the signature's trusted comment. TX requires this signed version and rejects mismatches, missing versions, invalid signatures, equal versions and downgrades. The manifest helper also refuses a signature without the expected version. Its tests use fake metadata only; Rust signature tests generate disposable keys in memory and verify ordinary fixture bytes.

## User flow

A check runs about 12 seconds after startup and every six hours while enabled. Waking or focusing an overdue window triggers another check. Settings contains the automatic-check switch and **Look for updates now**. A quiet line offers **What's new** and **Update and restart**. Release notes are plain text.

Clicking Update downloads and verifies the installer before touching current work. TX then requires other TX windows (including hidden ones) to close and holds their window slots so a new window cannot start during installation. The confirmation names working AIs and unsaved files. Cancel releases the slots and leaves the session alone.

After confirmation, TX saves files, recovery state, terminal snapshots and any existing agent-authored handoffs through the existing close flow, then closes sharing and removes temporary secrets. It does not ask an AI to invent a fresh handoff. A checkpoint/save/cleanup failure prevents installation. The updater verifies the bytes again before starting the installer. Native cleanup uses TX's existing cleanup function. The Windows updater then exits TX and requests that the installer restart it.

Download or signature failure leaves work open. An installer-start failure is different: close cleanup may already have run; TX reports the failure and restores its controls, but cannot promise that stopped sessions or sharing resume.

## Checks

Run `node --test scripts/update-manifest.test.mjs`, the Rust core tests, and `npm run build` followed by `npm run test:ui -- updates.spec.ts`. These window tests use the normal built-dist preview server; no source-module imports or dev server are needed. For concurrent local runs, override only the preview port and base URL in a local configuration. The window tests mock native update commands; they never execute an installer. A Windows desktop compile and a disposable native end-to-end installation are separate release gates. Do not use real user data for the first installation test.

The machines feature is developed separately: when merging, its sharing shutdown must stay in the shared close/cleanup paths used by both normal closing and updating.

## Going back to an older TX manually

Automatic checking is the default and is omitted from saved settings in both Rust and the window. With that default, the updater adds no settings field that TX 1.10 or older would reject. Turning automatic checking off saves `"updates":{"enabled":false}`; those older versions reject that field. Before manually going back, turn checking on and save Settings in the newer TX, or remove only the `updates` field from a backed-up settings file. The updater itself never downgrades TX.

Update requests use the system proxy configuration. HTTPS and mandatory signature/version verification still apply when a proxy is present.
