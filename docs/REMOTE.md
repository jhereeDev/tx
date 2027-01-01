# Your AIs on your phone or laptop

You can look at the AIs in one TX window, and answer them, from the browser of your phone or another computer. Your PC does the work. The other device only shows it.

This uses your own Tailscale network. Nothing of this goes over the public internet.

The page for your phone's browser is part of this release. A separate phone app comes later.

## Read this first

An AI in TX can change files and run commands on your PC. Whoever can type to such an AI can do a great deal on your PC.

- Turn this on only when you need it. Turn it off when you are done.
- Use it only in a Tailscale network that is yours alone.
- Lock your phone. An unlocked phone that **May type** is like an unlocked PC.
- **Look only** is safer, but the screen can still show private things.

TX refuses a Tailscale network that also has devices of other people, or of an organisation.

## What you need

- The Windows PC with TX, switched on and awake.
- Tailscale on the PC and on the phone or laptop.
- The same personal Tailscale sign-in on both.

Install Tailscale from [tailscale.com](https://tailscale.com/download). Sign in with a personal account. Do not use a work account for this.

## Turn it on in TX

1. Open the project with the AIs you want to reach.
2. Press **Ctrl+Shift+P**, type `phone`, and choose **Your AIs on your phone or laptop…**
3. Read **Network**, **Signed in as** and **This PC**.
4. If this is your own network, click **This is my own network, open it**. The next time, the button says **Open to my devices**.

TX then shows an address. At the bottom of the window, **Open to your devices** stays visible while this is on.

This is always off after TX starts.

## Let a device in

1. On the phone or laptop, make sure Tailscale is connected.
2. In TX, click **Add a device**. A code appears. It works once, for two minutes.
3. On the phone or laptop, open the browser and type the whole address from TX.
4. Enter the code and a name, such as `My phone`. Tap **Ask to connect**.
5. Back in TX, read **wants in. Is that you, right now?** and choose within two minutes:
   - **Look only**: it can read, but not type.
   - **May type**: it can also send messages and answer questions.
   - **No**: if it is not you.

The browser may call the page not secure, because the address begins with `http`. Tailscale encrypts the connection between your devices. Open the page only through your own Tailscale network.

To change **Look only** into **May type**, remove the device and add it again.

## Use the page

- **Needs you** lists AIs that wait for you.
- **AIs** lists the AIs of this window.
- Tap an AI to read it. **Screen** shows the terminal. **Stop** asks a working AI to stop.
- To send a message, write it and tap the arrow. **Sent to the PC.** means the AI has it. **It is in the prompt on the PC, not sent.** means someone still has to press Enter on the PC.
- To answer a question, use the buttons that appear. Read the question first.
- **Tasks** and **Usage** show the short lists TX has for this window.
- **Tell me when an AI needs me** asks the browser for notices. Those notices say only that an AI needs you, or that an AI is done.

**Look only** devices can read. They cannot type.

## Another PC with TX

Two PCs with TX can also connect directly. You then see the AIs of one PC in a window on the other. This needs no Tailscale.

On the PC with the AIs:

1. Open your project. Press **Ctrl+Shift+P** and choose **Your machines…**.
2. Choose **Let another PC use its AIs…**, then **Turn on and go on**. Nothing is shared yet.
3. Tick **Share the AIs of** your project.
4. Choose **Connect a device…**, then **Copy the code**. Send the code to yourself. It works once, for two minutes.

On the other PC:

1. Open **Your machines…** and choose **Use the AIs of another PC…**.
2. Paste the code and choose **Connect**. TX shows six digits.

Back on the first PC:

1. TX shows six digits too. If they are not the same, choose **No**.
2. If they are the same, choose what the other PC may do with each project: **Look only** or **May type**.
3. Choose **Let it in**.

- **Look only** shows the AIs and their text. It cannot send anything.
- **May type** can send prompts. An AI that works without asking can change and delete files, so whoever may type can make it do that.
- **Remove…** ends the access of a PC. **Stop sharing** closes one project for all of them.

If TX says that nobody knows whether a message arrived, look at the AI before you send it again.

This connection passed its automated tests, but it has not been checked with two real PCs yet.

## Turn it off

Click **Open to your devices** at the bottom of TX, then **Stop it now**. Closing the project or closing TX turns it off too.

**Keep running** only hides the TX window. This stays on. Stop it first if you do not want that.

One window is one address. Turning it on for one project does not open the others.

A device that is not used for 30 days has to be paired again.

## Remove a device

Open the same window in TX. Under **Devices**, click **Remove**. The device is out at once.

**What happened** shows when a device was paired, sent a message or pressed a key. It does not show the text.

## If you lose your phone

1. At the PC, click **Stop it now** in every TX window that is open to your devices, or close TX.
2. In Tailscale, remove that phone from your machines.
3. If someone could use the unlocked phone, change the password of the account you use for Tailscale.

## When something goes wrong

| What you see | What to do |
|---|---|
| **Tailscale is not installed on this PC.** | Install Tailscale, then click **Look again** |
| **Tailscale is not connected on this PC.** | Open Tailscale and sign in, then click **Look again** |
| **This PC is in a Tailscale network with … devices that are not yours** | Use a personal network that holds only your devices |
| **This PC is signed in to Tailscale as a server of an organization, not as you.** | Sign in with your personal account |
| **Switch on MagicDNS in your Tailscale network** | Turn on MagicDNS in Tailscale |
| **Your PC cannot be reached. Is it awake?** | Wake the PC. Check Tailscale on both devices. Check that TX shows **Open to your devices** |
| **TX remote access is off or closing.** | Turn it on in TX, then click **Check connection** |
| **There is no open code.** | Click **Add a device** again |
| **That code is wrong.** | Check the code |
| **The PC did not approve this device.** | Make a new code |
| **This device is not paired any more.** | Pair it again |
| **Look only. Typing is allowed only from the PC.** | This device may only look |
| **The screen changed. Look again.** | Read the new screen, then answer |
| **The result is unclear.** | Look at the AI on the PC before you send again |

TX works without any of this.
