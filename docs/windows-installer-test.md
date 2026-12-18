# Install ghostfleet on a real Windows PC: a step-by-step check

The Windows installer is proven in CI only as far as a Windows **server** can take it: its logic
runs against a pretend PC, every download is checked against its pinned SHA-256, its screens are
drawn, and the `.exe` installs and uninstalls silently. What it does on a real desktop has to be
watched there: the SmartScreen warning, the restart, the setup window coming back by itself after
sign-in, Ubuntu, Tailscale's sign-in pages, and the phone. This page is that watch, step by step.

It is written for **a person who has never used Windows' Linux tools**, with nothing but the mouse,
the installer's own windows, a web browser and a phone. No step asks you to type a command. When
something differs from what is expected, write down exactly what happened and what the screen
said, take a photo of it, and go on to the next step if you can; do not try to fix it.

## Two rules for whoever runs it

- **Use a PC you can restart.** The installer may restart Windows once. Save and close your work
  in other apps before step 2.
- **Take a photo of every screen the installer shows**, even the ones that look right. A photo
  with your phone is fine. Number them by step.

## Before starting

You need:

1. **A Windows 10 or Windows 11 PC**, 64-bit (not ARM), with the latest updates, that you can
   sign in to as an **administrator** (the account that set up the PC usually is one).
2. **The internet**, and the PC **plugged in** (the install takes about 20 minutes).
3. **A phone**, iPhone or Android, for steps 6 and 7.
4. **A Google, Microsoft or Apple account** to sign in to Tailscale with, in step 6.
5. **The installer**, a file called `ghostfleet-setup-<version>-<commit>.exe`. The person who
   asked for this check sends it to you, or gives you its link. Save it to your **Downloads**
   folder.

For every step, write down:

| What | Where it is |
|---|---|
| The title of each screen, and any message | the installer's window |
| Whether a Windows box asked "Do you want to allow this app to make changes?" | the screen goes dark around a box |
| Anything that opened by itself (a browser tab, a black window, Notepad) | the taskbar |
| How long the step took, roughly | a clock |
| What you did, if anything was not as expected | your own words |

## 1. Open the installer, and get past SmartScreen

The installer is not signed yet, so Windows warns about it first. That warning is expected.

1. Open **File Explorer** (the folder icon on the taskbar), click **Downloads** on the left, and
   double-click the `ghostfleet-setup-…` file.
2. A blue box says **"Windows protected your PC"**. Click **More info** (under the text), then
   click **Run anyway**.
3. A box asks **"Do you want to allow this app to make changes to your device?"** and says
   *Unknown publisher*. Click **Yes**.

Expected:

- After **Yes**, a dark window titled **ghostfleet setup** opens, showing **Set up ghostfleet**
  and a list of what it installs, with **Install** and **Cancel** at the bottom.
- That "allow this app" box is the **only** one in the whole install. Write down every other time
  one appears, and when.
- If **Windows Security** (the antivirus) blocks or deletes the file instead, write down its exact
  words: that is something only a real PC can show.

## 2. Install, and the restart

1. Click **Install**.
2. The screen changes to **Setting up ghostfleet**, a list of steps. Each one gets a tick as it
   finishes, and the line under the list says what is happening (a download shows how many MB).
3. If the screen says **Restart to continue**, click **Restart now**. (If it never asks, Windows'
   Linux support was already on: write that down and go to the next numbered item.)
4. Sign in to Windows again as usual, and wait, without opening anything, **up to two minutes**.

Expected:

- The steps tick one by one. **Installing WSL** and **Adding Ubuntu 24.04** take the longest
  (several minutes each).
- After you sign in again, the **ghostfleet setup** window opens **by itself**, on the
  **Setting up ghostfleet** screen, with the steps before the restart already ticked, and goes on.
  You do not open the installer again, and no "allow this app" box appears.
- **No window asks you for a Linux user name or password**, and no black Ubuntu window opens and
  stays open. (A black window that flashes for under a second is worth writing down, not a
  failure.)
- Write down whether the setup window came to the front by itself or waited behind other windows
  (look for it on the taskbar).

At any point, **Show the log** at the bottom left opens what setup has done so far in Notepad.
Close Notepad again when you have looked.

## 3. The phone question: answer "Not now"

When the core install is done, the window asks **Use it from your phone too?**, with two large
buttons: **Yes, install Tailscale (recommended)**, which is highlighted, and **Not now (only on
this PC)**.

1. Photograph the screen. Check that the line under the title says **Nothing is installed until
   you choose.**
2. Click **Not now (only on this PC)**.

Expected:

- The window says **Finishing**, then **ghostfleet is ready on this PC**, with a code in big letters
  (two groups of five letters and numbers, like `K7QX2-M9PLR`).
- Your web browser opens by itself at **localhost:8787**, showing ghostfleet, and Windows asks to
  make a **passkey** (Windows Hello: your PIN, face or fingerprint) **without you typing or
  clicking anything**. Allow it. Write down every box Windows or the browser showed, whether the
  passkey box came by itself, and what the address bar says (nothing should follow the 8787).
- If the page asks for a code instead, enter the one from the window. If it shows a button
  instead of the passkey box, click it. Write down which happened.
- ghostfleet opens in the browser.
- A **ghostfleet** shortcut is now on the desktop, and in Start (click Start, then **All**, and
  look under **G**). That is how you come back to ghostfleet on this PC; the window says so too.
  Write down whether the shortcut shows ghostfleet's own picture or a browser's.
- Nothing about Tailscale was installed: open **Settings**, then **Apps**, then **Installed apps**,
  and check Tailscale is **not** in the list (unless it was there before you started).
- Click **Save log to Desktop** at the bottom left, then **Done**. A file
  `ghostfleet-setup-log-….txt` appears on your Desktop.

## 4. ghostfleet comes back after a restart

1. Restart the PC (Start, the power button, **Restart**). Sign in again.
2. Wait one minute, then double-click the **ghostfleet** shortcut on the desktop. Then open it
   from Start as well.
3. Open a **private window** in the browser: in Edge, the three dots at the top right, then **New
   InPrivate window**; in Chrome, **New Incognito window**. Type **localhost:8787** in its address
   bar and press Enter.

Expected:

- Both open ghostfleet in the browser, at **localhost:8787**, without the installer running again,
  and no window was left open on the desktop for it (nothing new on the taskbar).
- Start a ghost from the app. If it asks you to sign in to **Claude**, follow what it shows and
  write down every step it asked of you: that first sign-in is one of the things only a real PC can
  show.
- In the private window, write down which of these happened, and photograph it:
  - ghostfleet opened straight away, with no Windows Hello box and no code: the PC treated the
    browser as its own app.
  - Or it asked for **Windows Hello** (the passkey from step 3) or for a code.

  Either is allowed; nobody knows yet which one a real PC does, and this step is how we find out.
  The browser reaches ghostfleet through a connection Windows makes into Ubuntu on its behalf, so
  ghostfleet may not be able to tell that it is your browser asking. Close the private window
  afterwards.

## 5. Run the installer again: it only adds the phone

1. Double-click the same `ghostfleet-setup-…` file in **Downloads** again. Get past SmartScreen and
   click **Yes** as in step 1.

Expected:

- The window shows **Add your phone**, saying ghostfleet is already set up, with **Continue**.
- Click **Continue**. **Setting up ghostfleet** runs again, and every step ticks within a minute
  or two, because everything is already there: nothing is downloaded or installed a second time.
  (Open **Show the log** at the end if you want to check: the steps say *already in place*.)
- The phone question appears again. Go on to step 6.

## 6. The phone question: answer "Yes", with Tailscale not installed

1. Click **Yes, install Tailscale (recommended)**.
2. **Setting up your phone's access** shows its own list: **Installing Tailscale**, **Signing in to
   Tailscale**, and the rest.
3. The window says **Finish in your browser**, and the browser opens Tailscale's sign-in page.
   Sign in with your Google, Microsoft or Apple account, and accept what Tailscale asks.
4. Go back to the setup window. If it says **Finish in your browser** again, about allowing
   HTTPS, the browser shows a Tailscale page with a button to enable HTTPS: click it.

Expected:

- Setup carries on by itself once you have signed in, and again once HTTPS is allowed, without
  you clicking anything in the setup window. **Open the page again** brings the browser page back
  if you closed it.
- The Tailscale icon appears by the clock.

Then this PC, first. The browser opens by itself at an address that ends in **.ts.net**, and the
window says **ghostfleet is ready**: under **On this PC**, a code in big letters and **Waiting for
Windows Hello on this PC...**; under **Your phone**, *Its code appears here once this PC has its
passkey.* Photograph it.

1. The browser should already be asking for a passkey (Windows Hello, as in step 3), with nothing
   typed: allow it. If it asks for a code instead, enter the one from the window. Write down which
   happened, and every box Windows or the browser showed.

Expected:

- ghostfleet opens in the browser at the **.ts.net** address, with a padlock.
- Within a few seconds the window changes by itself: **On this PC** says **Its passkey is made**,
  with a tick, and **Your phone** shows two numbered steps beside a black-and-white square (a QR
  code). Under them, a line starting **Cannot scan it?** gives the same **.ts.net** address and a
  second code, different from this PC's. Photograph it.
- The **ghostfleet** shortcut on the desktop now opens the **.ts.net** address, and signs in with
  the passkey just made.
- If Windows Hello cannot be used on this PC, click **Skip this PC** at the bottom left instead:
  the phone's code appears within a few seconds. Write down that you skipped, and why.

Then the phone:

1. Install **Tailscale** on the phone from the App Store or Google Play, open it, and sign in with
   the **same account** you used on the PC. Allow it to add a VPN configuration when it asks.
2. Open the phone's camera and point it at the QR code on the PC's screen. Tap the link it offers.
3. Let the phone make a passkey when ghostfleet asks (Face ID, fingerprint or the phone's PIN).
   You should not have to type anything.

Expected:

- The camera offers a link to the **.ts.net** address. Write down what it showed.
- The page opens with a padlock (HTTPS), with no warning about the connection, and goes straight
  to making the passkey, with no code to type. Once it has, the address bar shows the **.ts.net**
  address with nothing after it.
- After the passkey, the phone shows the same ghostfleet as the PC.
- If the camera offers no link, or the page asks for a code: type the address and the code from
  the **Cannot scan it?** line instead (Safari or Chrome on the phone), and write down what the
  camera or the page did. **Copy address** on the PC copies the address, if you want to send it to
  yourself.
- Write down how long the phone took to open the page the first time (a slow first load, while
  Tailscale gets the certificate, is expected and worth timing).
- Click **Save log to Desktop**, then **Done**.

## 7. Uninstall, from Windows' Apps

1. Open **Settings**, then **Apps**, then **Installed apps**. Find **ghostfleet**, click the three
   dots beside it, and click **Uninstall**. Confirm, and click **Yes** to the "allow this app" box.
2. Read both boxes the uninstaller shows, and photograph them.

Expected:

- The first box asks **Remove ghostfleet from this PC?** and says what it leaves in place: WSL,
  the Ubuntu ghostfleet used (**ghostfleet-ubuntu**) with your projects in it, Claude Code inside
  it, and Tailscale.
- The last box says **ghostfleet was removed from this PC**, and again what is still installed, on
  purpose.
- **ghostfleet** is gone from the Apps list. **Tailscale** and **Windows Subsystem for Linux** are
  still there.
- The **ghostfleet** shortcut is gone from the desktop and from Start.
- In the browser, **localhost:8787** no longer opens ghostfleet, even after a minute, and after a
  restart nothing of ghostfleet starts.
- On the phone, the ghostfleet page no longer loads.

## 8. Install once more: Tailscale is already there

This shows the third answer to the phone question: Tailscale already installed.

1. Run the installer from **Downloads** again (SmartScreen and **Yes** as in step 1). It starts at
   **Set up ghostfleet** again; click **Install**.
2. When the phone question appears, photograph it.

Expected:

- The install is much faster than the first time, and does not restart Windows: WSL and Ubuntu are
  already there.
- The phone question shows, in green, **Tailscale is already on this PC. It is signed in.** The
  first button now reads **Yes, use Tailscale (recommended)** and says nothing new is installed.
- Click it. Nothing is downloaded and no Tailscale sign-in page opens; setup goes straight to the
  end. This PC still has its passkey from step 6 (the uninstall leaves the list of signed-in
  devices), so **On this PC** has its tick at once and **Your phone** shows a new QR code and a
  new code. The phone signs in by scanning it, as in step 6.
- The **ghostfleet** shortcut is back on the desktop and in Start, at the **.ts.net** address.

Optional, if there is time: before step 8, sign Tailscale out (click its icon by the clock, then
your account, then **Log out**). The phone question then says Tailscale is on this PC but not that
it is signed in, the first button says **You sign in to Tailscale next**, and step 6's sign-in page
comes back. Nothing is installed again.

## When something goes wrong

If any step stops with **Setup stopped at: …**, the window says **What happened** and **What to
do** in plain words, with **Try again**, **Save log to Desktop** and **Close**.

1. Photograph the screen.
2. Click **Save log to Desktop**.
3. Do what **What to do** says once, then click **Try again**, and write down whether it went on.

Nothing already done is lost: **Try again**, or running the installer again, picks up from that
step.

## Afterwards

Send back:

- the photos, numbered by step;
- the table from "Before starting", filled in for every step;
- every `ghostfleet-setup-log-….txt` on your Desktop;
- your Windows edition and version: open **Settings**, **System**, **About**, and photograph the
  part under **Windows specifications**.

To leave the PC close to how it was before this check: uninstall ghostfleet as in step 7; then,
if you do not want them, uninstall **Tailscale** and **Windows Subsystem for Linux** from the same
Apps list. The Ubuntu copy ghostfleet used, with anything made in it, stays on the disk even then
(a few GB): removing it is not part of this check, and the person who asked for it can do it for
you.
