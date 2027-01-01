# Install TX on Windows

TX 2.0 is a Windows preview. It is free and open source under the MIT license. TX itself has no subscription.

Claude, Codex and Grok keep their own accounts and plans. Those plans are separate from TX.

The page for your phone's browser is part of this release. A separate phone app comes later.

## What you need

- A Windows PC.
- Claude, Codex or Grok, if you want an AI. TX can set up Claude or Codex for you. You can also install them yourself.
- Your own login for that AI.

## Get the installer

The installer is on the GitHub release of 2.0.0. Use only that release.

The Windows installer is unsigned. Windows may say that it does not recognise the publisher, or that it protected your PC. That warning is about the missing Windows certificate. It does not mean TX has a Windows publisher signature.

So check the file before you run it:

1. Download the installer and the checksum file from the same release.
2. Open PowerShell and run this line. Change the file name if yours is different.

   ```powershell
   Get-FileHash "$HOME\Downloads\TX_2.0.0_x64-setup.exe" -Algorithm SHA256
   ```

3. Compare the long code with the one in the checksum file. Capital and small letters do not matter.

**If the codes differ, do not run the file.** Delete it and download it again.

If they are the same and Windows shows **Windows protected your PC**, click **More info**, then **Run anyway**.

## Install

1. Close TX if it is already open.
2. Run the installer.
3. Open TX.

## Update from TX 1.11

If you already use TX 1.11, install TX 2.0 over it, or use the update TX offers. See [Updates](UPDATES.md).

An update from 1.11 keeps your accounts and projects. New features stay off until you turn them on.

Save your files and close TX before you update.

## First start

On the welcome page, click **Set up Claude or Codex**. TX can install the AI, open the sign-in, and let you pick a folder.

Or click **Open a project** and add an AI later.

A Windows install of an AI is separate from a WSL install of the same AI.

## Add another account

1. Open a project.
2. Click **Agents**.
3. Click **Add account**.
4. Pick Claude, Codex or Grok. Give the account a name.
5. Choose **New sign-in** for another account, or **Use my existing login** for the login already on this PC.
6. Click **Sign in** if TX offers it, and finish the sign-in in the window that opens.

TX does not copy a login from somewhere else.

Each account can **ask first**, or **work without asking**. A new account asks first, unless you already let another account work without asking. You can change that.

An AI that works without asking can edit files and run commands on its own. Use that only on a project you trust.

## Next

Read [Terminals, accounts and talking](TERMINALS.md) to open your AIs and work with them.
