# Windows preview installation

Download the installer and SHA256SUMS.txt from the matching GitHub release. The installer is unsigned; Windows may display a publisher warning. Confirm the release URL and checksum before deciding whether to run it. Native fixtures ran on Windows 11 with fake CLI accounts. The 1.7.0 checks used an isolated debug build; the release installer was packaged separately. Close every AX or TX window before updating, and do not run two versions at the same time. Other Windows versions and installed upgrade/migration paths are unverified.

Save drafts, checkpoint important work and close AX or TX before updating. Back up projects and app data first if you need to preserve recovery/history. Keep the previous installer available. From 1.11.0 on, TX looks for a newer version and offers it; it never installs one by itself. You can switch that off in Settings.

New to this? **Set up Claude or Codex** on the welcome page installs it, opens the sign-in and picks a folder. Or install Claude Code, Codex or Grok yourself, in the runtime where you will work. A Windows installation of a CLI is separate from its WSL installation. Provider authentication and subscriptions remain with their CLIs.

Open a small test project first. In **Agents → Add account**, use different IDs and `cli-isolated` profiles for separate accounts. Native Windows profiles can leave the configuration folder blank for TX to create an account-specific location. WSL profiles need separate absolute Linux paths outside the project. Click **Sign in** and authenticate with the intended account; TX does not copy existing logins.

See [Terminal workflow](TERMINALS.md) to test handoff and account switching. Do not rely on an untested account/permission flow for your only copy of important work.

## TX name change

TX is the new display name for AX. The application identifier, account storage, recovery paths and terminal tool identifiers remain unchanged. Older published installers retain the AX name.

The NSIS installer uses the product name for its install directory, uninstall entry and shortcuts. TX may install alongside AX instead of replacing it. They share app data: never run both together, and never select **Delete application data** when removing AX if you want to keep those settings for TX. Save work and back up app data before uninstalling AX. Updating from 0.7.1 remains unverified. `TERM_PROGRAM` becomes `TX`; update personal shell rules that explicitly match `AX`.

For TX 1.11.0, use `TX_1.11.0_x64-setup.exe` and its matching checksum supplied together. TX 0.7.1 cannot read an account list with an account that skips permission questions, so remove that account before going back. Versions before 1.6.0 cannot read a list with a Grok account. Keep the default TX folder; do not install into the existing AX folder. The installer may not detect AX running elsewhere, so close all AX windows first. Deleting application data while uninstalling either app deletes shared data for both.
