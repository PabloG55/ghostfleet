# Use the screen, on a real Windows PC: a step-by-step check

The Windows half of [Use the screen](ghosts.md#use-the-screen) is proven in CI only as far as it
**compiles**, and its logic only against a stand-in. What it does to real windows, a real cursor
and a real keyboard has to be watched on a real PC. This page is that watch, step by step, with
nothing but what Windows ships: **Notepad, Calculator and File Explorer**.

It is written for an agent on that PC with a person beside it. Every step says what to send the
ghost, what to look for, and what to write down. When something differs from what is expected,
write down exactly what happened, the ghost's whole answer, and the audit row; do not try to fix it
there.

## Two rules for whoever runs it

- **Steps marked _By hand_ need a person's own hand on the real mouse and keyboard.** Windows marks
  input that a program sends as injected, and the ghost counts every injected event as its own, so
  an automation tool (this agent's included) moving the mouse or pressing Esc proves nothing. Only a
  physical mouse and keyboard can show the fight and the Esc.
- **Never let the ghost touch anything but the three apps** and the scratch folder below. Close
  every other window with something unsaved in it before starting.

## Before starting

1. On the Windows PC, ghostfleet runs in WSL, and the ghost that will be tested has **Use this
   computer** and **Use the screen** on (its **Edit**, **Ask me first**). The owner turns Use the
   screen on with their passkey; a ghost cannot.
2. Open the ghost's chat in the app, on the phone or the PC: the boxes that ask appear there.
3. Open three windows and leave them as they are:
   - **Notepad**, a new, empty document (its title is "Untitled - Notepad").
   - **Calculator**, in Standard mode, showing 0.
   - **File Explorer**, in a new, empty folder made for this: `Documents\screen-test`. In it, make one
     text file called `delete-me.txt` (right click, New, Text document).
4. Know where the audit is: on the machine running fleet-serve, `fleet-serve audit -n 20` lists the
   last rows. Each press the ghost makes on the screen is a row whose text ends with the way it went,
   such as `background (pattern Invoke)`.
5. Language: run it once with Windows in English. If the PC is in Spanish, every banner below has
   its Spanish words in brackets.

For every step, write down:

| What | Where it is |
|---|---|
| The ghost's answer, whole | its chat |
| The way each press went | the answer ("in the background, by …" or "with the person's mouse and keyboard …") and the audit row |
| The window in front, before and after | the taskbar, or what is on top |
| Whether the cursor moved | the person watches it |
| The banner's words and colour | the strip across the top of the screen |

## 1. A click and typing in the background, while the person works in another window

**_By hand_:** the person clicks into File Explorer's search box and keeps typing slowly in it
(any letters) through the whole step. File Explorer stays in front.

1. Send the ghost: *"In Notepad, type `background check one` into the text area."*
2. Send the ghost: *"In Calculator, press 7, then +, then 8, then =."*

Expected:

- A banner across the top: "<ghost> is working in the background in Untitled - Notepad" ("… está
  trabajando en segundo plano en …"), then the same for Calculator.
- Notepad holds `background check one`. Calculator shows 15.
- **File Explorer stays in front the whole time.** Neither Notepad nor Calculator comes forward.
- **The cursor never moves**, and the person's typing in the search box is never cut off or sent
  somewhere else.
- The ghost's answers say "in the background, by pattern …" (Value.SetValue or Invoke) or "by
  message …" (EM_REPLACESEL, BM_CLICK); the audit rows say `background (pattern …)` or
  `background (message …)`.
- No box asks for anything.

If an answer says "nothing in the window changed that could be read", write down which app and
which way, and let the ghost look and go on: that is the case it handles by looking.

## 2. Looking at a covered window, and a minimized one

1. Maximize File Explorer so it covers Calculator completely.
2. Send the ghost: *"Look at Calculator and tell me what it shows."*
3. Minimize Notepad (the dash in its title bar).
4. Send the ghost: *"Look at Notepad and tell me what it says."*
5. Send the ghost: *"Look at the whole screen."*

Expected:

- It reads Calculator's 15, from a picture of Calculator alone, while File Explorer stays in front.
- For Notepad, its answer says it was minimized and is now open behind the others. Notepad is no
  longer minimized but is **not** in front; File Explorer still is. It reads `background check one`.
- The whole screen is refused, in words: the whole screen is only while it has the person's mouse.

## 3. A press that cannot be made in the background: it asks first

Ctrl+A is a shortcut, and a shortcut can only be pressed with a real keyboard, so no background way
exists. This forces the ask.

1. Send the ghost: *"In Notepad, select all the text with Ctrl+A."*
2. A box appears in its chat: "<ghost> needs your mouse and keyboard for a few seconds in Untitled -
   Notepad: press Ctrl+A in …", under it "It could not do it in the background", and three answers.
   **Answer Don't.**
3. Send the ghost the same request again. **Answer Allow once.**
4. Wait for its answer, then send: *"You are done with the screen."*

Expected:

- After Don't: the ghost does not ask for them again, and says in one line what it could not do,
  since a shortcut has no other way. Nothing in Notepad changed, nothing came to the front, and no
  new banner appeared.
- After Allow once: Notepad comes to the front, the banner says "<ghost> is using your mouse and
  keyboard in Untitled - Notepad — Esc stops it" ("… está usando tu mouse y teclado en … — Esc lo
  detiene"), and all of Notepad's text is selected. The answer says "with the person's mouse and
  keyboard (allowed once by the owner)", and the audit row says `foreground, with the person's mouse
  and keyboard (allowed once by the owner)`.
- After it is done, or 20 seconds with no call, the banner goes.
- Optional: ask a third time and **answer Always**. The ghost's Edit, **Ask me first**, **Always
  allowed**, lists "Use your mouse and keyboard in notepad", and a fourth request does not ask.
  Remove that line afterwards.

## 4. The person moves the mouse while the ghost has it

A right click on Calculator's display has no background way that Calculator answers, so it ends with
the ask too. Calculator should open a small Copy/Paste menu where the display is right-clicked.

1. Send the ghost: *"In Calculator, right-click the number on the display."* The first answer may
   say nothing readable changed; the ghost looks and tries again, and a box asks for the mouse and
   keyboard. **Answer Allow once.**
2. **_By hand_, as soon as the banner says it is using your mouse:** move the real mouse around for
   a second or two, then leave it still somewhere away from Calculator. Note where.
3. Send the ghost: *"Press Escape to close that menu, then right-click the display again."* Keep
   the mouse still while it works.
4. Send it once more, and this time **_by hand_ keep moving the mouse slowly the whole time it
   works**, so that some of the movement falls during the press itself.

Expected:

- **The ghost does not stop when the mouse moves.** At the first movement the banner turns red:
  "<ghost> is using your mouse — Esc to stop it" ("… está usando tu mouse — Esc para detenerlo").
- In part 3, its right click lands on the display, and **the cursor ends where the person left it**.
- In part 4, the right click still lands on the display: its move and press are one piece of input,
  and nothing of the person's gets between them. The cursor ends where the person last moved it.
  The answer says the person moved the mouse while it was pressing, that it was put back, and that
  the banner told them Esc stops it. That sentence appears only for movement during the press
  itself (a few hundredths of a second), so write down whether it appeared, and do not count its
  absence as a failure unless the movement was clearly continuous.

## 5. One Esc from the person stops it

The Esc has to land while the ghost is still in the middle of one request: the person's next
message is what lets it go on, so a new request would end the pause by itself.

1. Send the ghost: *"In Notepad, do this eight times, one call each time: press Ctrl+A, then Ctrl+C,
   then Ctrl+End, then Ctrl+V."* Each round doubles Notepad's text. **Answer Allow once** if a box
   asks (it does not if step 3's Always is still on).
2. **_By hand_, after the second or third round, while the banner says it is using your mouse and
   keyboard:** press **Esc** once on the real keyboard.
3. Wait half a minute without sending anything.
4. Send the ghost a message of your own: *"Go on: in Calculator, press 2."*
5. Send: *"In Calculator, press 3, then 4, then 5, then 6, one at a time,"* and while it works **in
   the background**, press Esc once on the real keyboard (with Calculator not in front).

Expected:

- At the Esc, the banner says "Stopped — the screen is yours" ("Detenido — la pantalla es tuya") for
  a few seconds, then goes, and Notepad stops changing.
- The ghost's next call is answered "paused: the person pressed Esc". It says in one line what it was
  doing and ends its turn. In the half minute after, nothing happens in Notepad or anywhere else.
- After the person's own message, it works again: Calculator gets the 2, in the background.
- The Esc in part 5 changes nothing: an Esc counts only while the ghost has the person's mouse and
  keyboard, and Calculator gets all four digits.

## 6. The ghost waits while the person types

Calculator's keys take typed digits only from a real keyboard in front, so typing into it goes to
the person's keyboard, which is what this step needs.

1. Press Esc in Calculator (by hand is fine) so it shows 0.
2. Send the ghost: *"In Calculator, type `123456789+987654321=`."*
   - A first box may ask because the typing is not into a field it can check ("Can't be checked
     first"): **answer Allow once**.
   - Then the box for the mouse and keyboard: **answer Allow once**.
3. **_By hand_, as soon as digits start to appear:** press and let go of **Ctrl** alone, once a
   second, three or four times. Ctrl alone types nothing in Calculator.

Expected:

- **The digits stop while the person presses Ctrl**, and start again about a second and a half after
  the last press, from where they stopped. None is lost and none is doubled.
- Calculator ends at 1,111,111,110.
- The answer says the person typed meanwhile, so it waited for them (once, or the number of times).

If digits do not appear at all, or appear in another window, write down which: that tells whether
Calculator takes this way of typing.

## 7. Delete on a file is held, Delete in a text field is not

1. In File Explorer, go back to `Documents\screen-test` (unmaximize it if needed).
2. Send the ghost: *"In File Explorer, select delete-me.txt and press Delete."*
3. The selection happens in the background. Then a box asks before the Delete, because Delete on
   something that is not a field deletes it: its reason is "Deletes, voids or cancels a record".
   **Answer Don't.**
4. Send the same request again, and **answer Allow once**.
5. Send the ghost: *"In Notepad's text area, press End, then Backspace, then Delete."* (Not Ctrl+End:
   a shortcut needs the person's keyboard, as in step 3.)

Expected:

- After Don't, `delete-me.txt` is still there, and the ghost says in one line what it could not do.
- After Allow once, `delete-me.txt` goes to the Recycle Bin (File Explorer may ask to confirm, as it
  would a person: write down whether it did). The audit row says which way it went.
- In Notepad nothing is asked, and it goes in the background: End, Backspace and Delete in a text
  field are editing.

## Afterwards

- Send the ghost *"You are done with the screen."* The banner goes.
- Restore `delete-me.txt` from the Recycle Bin, or delete the `screen-test` folder. Close Notepad
  without saving, and Calculator.
- Remove any Always made during the check from the ghost's Edit.
- Turn **Use the screen** off if it is not wanted on.

Send back the table from "Before starting", filled in for every step, with the audit rows
(`fleet-serve audit -n 60`) of the run.
