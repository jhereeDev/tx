# Updates

TX can tell you when a newer version is ready. It never installs an update by itself.

TX 1.11 is the first version that can look for updates. Older versions need a new installer, by hand.

## What you see

About 12 seconds after TX starts, it looks for an update. While TX is open, it looks again every six hours, and when you come back to a window that is overdue.

If a newer version is ready, a line appears under the top bar:

- **What's new** shows the notes for that version.
- **Update and restart** starts the update.

You can also open **Settings** and click **Look for updates now**.

To stop the automatic look, open **Settings** and turn off **Look for updates automatically**.

## Install an update

1. Save your work.
2. Click **Update and restart**.
3. TX downloads the update and checks it.
4. If other TX windows are open, close them when TX asks.
5. Read the names of working AIs and unsaved files. Confirm only if you want TX to save and restart.

If you cancel, TX leaves your work as it is.

If the download or the check fails, TX leaves your work open and tells you.

An update from TX 1.11 keeps your accounts and projects.

## The Windows warning

TX checks the update with its own update signature. That signature is not a Windows certificate.

The installer is still unsigned for Windows. Windows may say that it does not recognise the publisher. That is expected for this preview.

## If TX cannot look for updates

A test build, or a build that is not the Windows TX app, may say:

**Updating is not configured for this build. Install a signed TX release manually.**

In that case, install a TX release by hand. See [Install TX on Windows](INSTALL.md).

## What the check sends

The check asks a public TX file whether a newer version exists. It does not send your project, your account, or your computer name.

GitHub still sees the usual details of a web request, such as the network address.
