# Your AIs on your phone or laptop

See what the AIs in TX are doing, and answer them, from the browser of your phone or another computer. Your PC does the work; the other device only shows it.

**This is new, and it has not been tried with a real phone or laptop yet.** The steps below come from TX's code and from Tailscale's own pages. Start with **Look only**, and with a project that is not important.

## Read this first: the risk

An AI in TX can change files and run commands on your PC. Many accounts in TX **work without asking**. So **whoever can type to such an AI can do almost anything on your PC that you can do**, for example read, change or delete your files.

- Turn this on only when you need it, and off when you are done.
- Use it only in a Tailscale network that is yours alone.
- Lock your phone with a code, fingerprint or face. An unlocked phone that **May type** is like an unlocked PC.
- **Look only** is safer, but the screens can still show private things, such as code, names or passwords.

## What it does and does not do

| A device can | A device cannot |
|---|---|
| See the names of the AIs in this window, and what each one is doing | See your other TX windows, or ordinary terminals such as PowerShell |
| Read the last lines of an AI's screen, at most 200 | Open or download your files |
| With **May type**: send a prompt, and answer a question with a few fixed keys | Start or close terminals, change settings, or let in another device |

There are no notifications on your phone. You have to open the page to see whether an AI needs you.

**Tailscale** is a separate program that connects your own devices in a private, encrypted network. TX uses it so that nothing of TX is on the public internet. You install nothing from TX on the phone or laptop, only Tailscale.

## What you need

- The Windows PC with TX, switched on, awake and connected to the internet. A sleeping PC cannot be reached.
- A phone or laptop. Tailscale needs Windows 10, iOS 16, Android 8 or macOS 13, or newer.
- **One personal Tailscale account.** Its Personal plan is free.

### Why a personal account

Every device in the network has to belong to **you, with the same sign-in**. TX refuses a network that also has devices of other people or of an organization, such as your company's. Somebody else could manage that network, and whoever reaches your AIs can run commands on your PC. There is no setting to skip this check.

So do not use your work account, and do not invite family or friends to this network. An address such as `@gmail.com` gives you the Personal plan. An address with a company's or your own domain starts a trial of a business plan instead.

## Step 1. Install Tailscale on the PC

1. Open <https://tailscale.com/download> and download the Windows installer.
2. Run it. A Tailscale icon appears near the clock. If you do not see it, click the small up arrow there.
3. Right-click the icon and select **Log in** under your account. A browser window opens.
4. Sign in with your **personal** account. If Tailscale asks, choose **Personal use**.

**Is this PC already in your company's Tailscale network?** Ask your company before you change anything. Tailscale can hold two accounts on one PC, but only one is active at a time, so the PC leaves the company's network while your own is active. To add yours: right-click the icon, select the account that is signed in, then **Add another account**.

## Step 2. Install Tailscale on the phone or laptop

Sign in with **the same account** as on the PC. Do not send yourself an invitation; that would make a second user.

- **iPhone or iPad:** get Tailscale from the App Store, open it, select **Get Started**, allow the VPN configuration, then select **Log in**.
- **Android:** get Tailscale from the Google Play Store, open it, select **Get Started**, allow the VPN configuration, then sign in with Google or with **Sign in with other**.
- **Windows laptop:** the same as step 1.
- **Mac:** download it from <https://tailscale.com/download> and follow its steps.

Tailscale's own pages, with more detail: [Windows](https://tailscale.com/docs/install/windows), [iPhone and iPad](https://tailscale.com/docs/install/ios), [Android](https://tailscale.com/docs/install/android), [Mac](https://tailscale.com/docs/install/mac).

To check: open <https://login.tailscale.com/admin/machines>. You should see your PC and your phone or laptop, and **no device you do not know**.

## Step 3. Turn it on in TX

1. In TX, open the project with the AIs you want to reach.
2. Press **Ctrl+Shift+P**, type `phone` and choose **Your AIs on your phone or laptop…**
3. TX shows three things: **Network**, **Signed in as** and **This PC**. Read them. Is this your personal account, and nobody else's network? TX cannot see everything about a network, so your own look matters.
4. If it is, click **This is my own network, open it**. TX remembers this network. The next time the button says **Open to my devices**.

TX now shows an address, such as `http://my-pc.example.ts.net:47800`. At the bottom of the window, **Open to your devices** stays visible for as long as it is on.

## Step 4. Let your phone or laptop in

1. On the phone or laptop, make sure Tailscale is connected.
2. In TX, click **Add a device**. A code of 8 characters appears. It works once and for two minutes.
3. On the phone or laptop, open the browser and type the whole address from TX, with `http://` and the number at the end.
4. Enter the code and a name for the device, such as `My phone`. Tap **Ask to connect**.
5. Back in TX on the PC, look at the question **"My phone wants in. Is that you, right now?"** and choose, within two minutes:
   - **Look only**: it can read, but not type.
   - **May type**: it can also send prompts and answer questions.
   - **No**: if it is not you.

The browser may call the page "Not secure", because the address begins with `http`. Tailscale encrypts the connection between your devices, but the browser does not know that. Never open the page through anything else than your own Tailscale network.

To change **Look only** into **May type** later, remove the device and add it again.

**Like an app, on an iPhone:** open the address in Safari, tap **Share**, then **Add to Home Screen**. Open TX from there and connect in it. An iPhone keeps that connection apart from Safari, so do this before you enter a code, or make a second one. Android's Chrome has **Add to Home screen** in its menu.

## Using the page

- The first page lists your AIs. The ones that **need you** come first.
- Tap an AI to read its conversation: your prompts, its answers and how many steps it took. Commands and their output are not in it. **Screen** shows its terminal as it is on the PC. The page updates by itself while it is open.
- For Grok and for projects in WSL, TX shows only the screen.
- **Look only** devices can read the conversation too, up to its last 80 parts.
- **To send a prompt**, write it and tap the arrow. "Sent to the PC." means the AI has it. "It is in the prompt on the PC, not sent." means somebody has to press Enter on the PC.
- **To answer a question**, use the buttons that appear: numbers, Enter, Esc, the arrows, y and n. They appear only while the AI is asking something. Read the question first. If the screen changed meanwhile, TX does not press the key.
- TX does not type into an AI that is busy, or over text that you have begun to write on the PC.

## Turning it off

Click **Open to your devices** at the bottom of TX, then **Stop it now**. Closing the project or closing TX turns it off too.

- **It is always off after TX starts.** Turn it on again when you need it. Your devices are remembered, so they need no new code.
- **Keep running** only hides the TX window. This stays on, so that you can reach your AIs while you are away; the icon near the clock says so when you point at it. Stop it first if you do not want that.
- **One window is one address.** Turning it on for one project does not open the others. Each window is turned on by itself, and each has its own list of devices.
- The number at the end of the address belongs to the window. If you open your TX windows in another order, it can change. Look at the address in TX, and pair the device again if the page asks for a code.
- A device that is not used for 30 days has to be paired again.

## Removing a device

Open the same window in TX. Under **Devices**, click **Remove** beside the device. It is out at once. The list is visible only while this is turned on. If you let the device into several projects, remove it in each one.

**What happened**, in the same window, shows when a device was paired, sent a prompt or pressed a key. It does not show the text, and it is empty again after you turn this off.

### If you lose your phone

Do this as soon as you can:

1. **At the PC:** click **Stop it now** in every TX window that is open to your devices, or close TX.
2. **From any device:** open <https://login.tailscale.com/admin/machines>, find the phone, open its menu and choose **Remove**, then **Remove machine**. It loses the connection at once, so this also helps when you are not at the PC.
3. Somebody with the unlocked phone could sign in to Tailscale again. Change the password of the account you use for Tailscale, and sign the phone out of that account.
4. Before you turn this on for others again: turn it on in TX, and **Remove** the phone from the list straight away.

## When something goes wrong

### In TX on the PC

| What TX says | What to do |
|---|---|
| "Tailscale is not installed on this PC. Install it from tailscale.com." | Do step 1, then click **Look again** |
| "Tailscale is not connected on this PC. Open Tailscale and sign in." | Click the Tailscale icon near the clock, connect or sign in, then click **Look again** |
| "This PC is in a Tailscale network with … devices that are not yours" | This network is not yours alone. Use a personal account, as in step 1. If it is your own network, remove the devices of others from it |
| "This PC is signed in to Tailscale as a server of an organization, not as you." | Sign in with your personal account |
| "Switch on MagicDNS in your Tailscale network, so that this PC has a name there." | Open <https://login.tailscale.com/admin/dns> and enable **MagicDNS**. New networks already have it |
| "Tailscale did not say which network this is. Update Tailscale." | Install the newest version from <https://tailscale.com/download> |
| "The Tailscale network changed. Look at it again." | Close the TX dialog, open it again and read the network's name |
| "The Tailscale network of this PC changed, so TX closed the way in." | Somebody switched the account or network. Check it, then turn it on again |
| "Another program already uses port … in Tailscale, so TX leaves it alone." or "Port … on this PC is taken" | Another program uses that number. Close that program, or open the project in another TX window |
| "Tailscale did not answer." | Wait a moment and try again. If it stays, restart Tailscale |
| "Another project is open now." or "The project was closed meanwhile." | Open the right project and try again |
| "That device does not ask any more." | The two minutes are over. Make a new code |
| "The list of devices is damaged: …" | TX lets nobody in. Delete the file it names, then pair your devices again |
| "TX is closed to other devices, but Tailscale kept its entry." | Nobody can reach your AIs. TX tries to clean up again at its next start |

TX looks at the network again every minute. When it cannot be sure any more, for example because Tailscale was switched off, it turns this off and says why.

### On the phone or laptop

| What you see | What to do |
|---|---|
| The page does not open at all | Check that Tailscale is connected on **both** devices with the same account, that the PC is awake, and that TX shows **Open to your devices**. Type the whole address again, with `http://` and the number |
| "No connection to the PC. Check that TX and Tailscale are running." | The same, then tap **Check connection** |
| "TX remote access is off or closing." | Turn it on in TX, then tap **Check connection** |
| "There is no open code. Make a new one in TX on the PC." | The code was used, is older than two minutes, or was wrong five times. Click **Add a device** again |
| "That code is wrong." | Check it. The code never contains 0, 1, I or O |
| "The PC did not approve this device." | You chose **No**, or two minutes passed. Make a new code |
| "This device is not paired any more. Get a new code on the PC." | It was removed, was not used for 30 days, or the address changed. Pair it again |
| "This PC only answers its owner." | This device is signed in to Tailscale with another account. Use the same one as on the PC |
| "Unknown address." | Type the address exactly as TX shows it |
| "Look only. Typing is allowed only from the PC." | This device may only look. To change that, remove it and add it again |
| "This AI is busy, or there is text in its prompt on the PC." | Wait until the AI is ready. If you left text in its prompt, send or delete it on the PC |
| "This AI asks something. Answer that first." | Use the answer buttons |
| "The screen changed. Look again." | Read the new screen, then answer |
| "Somebody types on the PC right now." | Wait a moment |
| "The result is unclear." | Look at the AI's screen before you send it again. TX sends nothing twice by itself |
| "Too many requests." or "Too many at once. Wait a minute." | Wait a minute |

After about 180 days Tailscale asks you to sign in again on each device. Until you do, that device cannot connect.

## Removing it all

1. In TX, click **Stop it now** in every window, then close TX.
2. To forget all devices and the network you confirmed: press Windows+R, type `%APPDATA%\dev.scalelabs.leanide` and press Enter. Delete only the folder `remote`. Leave the other files; they are your TX settings and accounts.
3. If you do not use Tailscale for anything else, remove your devices at <https://login.tailscale.com/admin/machines>. Uninstalling alone leaves them in the list.
4. Then uninstall Tailscale: on Windows in **Settings → Apps**, on a phone like any other app. Tailscale's page for every system: <https://tailscale.com/docs/features/client/uninstall>

TX works without all of this.
