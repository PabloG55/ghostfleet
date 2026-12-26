# Requests stay above the page

Permission requests, agent questions, assistant approvals and quota notices use the shared dialog: centred at desktop width and a bottom sheet below 901px. Closing leaves a button in the existing composer space (approvals use a reserved 36px slot). The session keeps a dismissed request closed across polls and navigation, and clears an open dialog when its request disappears. Team project viewers can inspect but cannot answer.

## Arrival proof

The arrival row was run against the old inline card first. At 390px the tabs moved from y=209.92 to y=596.73; at 320px from y=225.92 to y=677.17; at 1280px from y=136.63 to y=490.19. The old client opened no dialog. The same row was also run against a team build loading the old session component: at 390px the tabs moved from y=228.92 to y=598.48, and the 320px and 1280px arrival rows failed too. The replacement keeps the tabs, chat, composer, speak toggle and Send button rectangles identical before arrival, after arrival and after dismissal. The return button fills the input’s reserved box; the speak toggle keeps its own 46px slot. Every existing chat bubble keeps its play button. The added voice checks were run against the pre-merge bundle at 390, 320 and 1280 and failed at all three widths before passing on the merged bundle.

`node test/helpers/phone-check.mjs --arrival-only` runs the focused rows. The normal phone browser group includes them. `node --test ee/team/test/request-arrival.test.mjs` runs the same arrival sequence against the built team demo for an admin and a project viewer, with data under the system temp directory.

The rows also exercise X, outside press, Escape, returning to the session, a different fingerprint, remote disappearance, and the original answer payload sent once (including desktop number keys). The existing dialog audit includes permission and assistant approval dialogs.

A request arriving during composer activity waits for a 2 s typing pause or blur. Enter opens the held request without sending the draft. Digit shortcuts wait at least 600 ms after opening and more than 1.5 s after the last composer keystroke, and then for the same wait as a click (below). Answering or disappearance restores the existing draft from `drafts.js`.

`node test/helpers/phone-check.mjs --typing-only` exercises real keyboard events at 390 and 1280. Against `2447a8e`, the 100 ms digit called `fleet_answer`, leaving the 1 s digit with no dialog to answer; arrival also stole composer focus and truncated the sentence. Those rows pass with the guards and deferral. The assistant approval dismissal/navigation regression already passed on that baseline and remains covered. The transcript check retains the pending fixture, types while reads are delayed, then checks opening after the pause and draft restoration after answering.

## What has just come up takes no answer yet

A request that comes up under a finger already tapping put its Yes under that finger, live at once. 90 taps on one spot, 65 ms apart, answered five requests in the list on the first page, one after the other, and as many as fifteen of the assistant's proposals; in the chat they answered the sheet that had just opened by itself.

So the answers wait (`useStill` in `web/ui/ui.jsx`): 0.7 s when a request arrives, and 1.5 s when it takes the place of another one, which includes a card in the list that moved because another was answered, arrived, or gained the line that says its answer was refused. A press during the wait does not answer and starts it again, wherever on the page it lands, so only a tap after a pause answers. The wait is decided in the render that draws the request, so there is no frame in which it takes a tap. It covers every answer, No included, and Enter on a focused one; waiting answers are dimmed and `aria-disabled`, so they keep the focus and are announced as unavailable. The native client waits the same way with the same two numbers.

The other sheets that open by themselves wait the same way: a new passkey (*That was me*, *Remove it*), a session that needs a secret, and a ghost a teammate shares (*Accept*, *Decline*). Closing the secret's sheet declines it, so its ✕, Esc and a tap beside it wait too; closing the other two answers nothing and does not wait, nor does a secret that is typed and saved.

A request with another sheet, a dialog or a picture drawn over it takes no answer, by tap or by key, and when what covers it goes it waits 1.5 s again, however it went: declined, saved, closed, expired or answered on another device. Covered means drawn above that request on the screen, so the one on top takes its answer with others under it. `node test/helpers/covered-wait-check.mjs` checks it in every place that holds a request.

The menu drawer, the assistant's panel and the list of tasks cover a request the same way while they float over the page (`useCover` in `web/ui/ui.jsx`): on a phone always, at a desk never, where they are columns, and in between only what the list of tasks really lies over. A panel that becomes a column while it is open, because the phone was turned or the window made wider, has gone from over the request, and it waits then too. The same question, `onTop`, decides three more things. A sheet that comes up under something leaves the focus where it is and takes it once it is on top, unless somebody is typing. `a` and `r` in a review count only when the verdict is on top. A `Confirm` takes `y` or a tap only when it is on top, and waits 1.5 s once what was over it goes; it does not wait as it comes up, because the owner's own press opened it. And Esc closes the sheet on top and marks the key as taken, so the one it uncovers does not close on the same press.

The Requests page asks it too, where one tap on an option answers for good: a card that comes up waits 0.7 s, and one that moved, because the card before it was answered or another came above it, 1.5 s. The options in the Explain sheet wait as the sheet opens, and again when the explanation arrives over them. The Reply window's Send, which the person opened, waits only after something was over it. `PART=page node test/helpers/covered-wait-check.mjs` checks these.

The chat, the list and the assistant's proposals ask the same hook, and the team app gets it with the shared chat. `node test/helpers/asks-wait-check.mjs` runs the tapping finger against all of them.

### A card in a ghost's chat is moved by what is around it

A call a ghost was stopped at (Allow once, Always, Don't) and a question it asks stand in its chat and not in a sheet, so the request can stay the same while its answer moves under a finger: a new line, an image that loads, a second card or the keyboard. Those cards give the hook their row, and the wait starts again, 1.5 s, when their buttons stand somewhere else on the screen. It is measured, not guessed from what changed: a line that grows above the card while the chat is at its end moves nothing on the screen, and starts no wait.

The owner's own scroll moves the card too and starts no wait: the answers stay ready all through it, and a tap right after it counts. The chat keeps the offset it last scrolled to by itself, and any other one is the owner's. A tap on a quoted message is the chat's own scroll, so the card it carries along waits.

Every button that answers or skips waits, Send included. What is typed into a question's box does not, nor does the Enter that sends it. `node test/helpers/ghost-wait-check.mjs` checks all of this, frame by frame.

## Screenshots read

Every image below was opened and read. Only fixture/demo data is shown. Digests are recorded in `test/helpers/name-sweep.mjs`. The numbered choices and their colours intentionally retain the existing content, including all three choices on desktop.

These five PNGs were re-shot after merging staging through #178 and opened for visual review. The arrival helpers also exercise 320px and both team roles; only the views below are retained in git. Sheet captures wait for staging’s shared slide-in animation to finish.

| View | Screenshot |
|---|---|
| Phone 390, open | [phone-390-open.png](phone-390-open.png) |
| Phone 390, dismissed (re-shot) | [phone-390-closed.png](phone-390-closed.png) |
| Desktop 1280, open | [phone-1280-open.png](phone-1280-open.png) |
| Team viewer 390, open | [team-390-readonly-open.png](team-390-readonly-open.png) |
| Phone 390, pending request with play buttons and speak toggle | [phone-390-pending-voice.png](phone-390-pending-voice.png) |

Choices fill one column in every view, the dialog container receives automatic focus without a keyboard ring, and Tab gives the X its keyboard ring. The return button uses the request's yellow, an icon and a pointer cursor, fills exactly the input's reserved box, and leaves Send disabled beside it. The arrival rows assert each behavior.

## Sweep decisions

- Converted: session permission requests and agent questions (`web/ui/session.jsx`), the session quota notice, and assistant approvals on Home and in the assistant panel (`web/ui/assistant.jsx`).
- Left for review: `web/ui/phone-screen.jsx` and `views.jsx` polling errors are read failures, with no required answer; their inline error messages may still move surrounding content.
- Left for review: `web/ui/terminal.jsx` connection notices include reconnect/sign-in paths in the dedicated terminal view; changing their recovery flow needs a separate decision.
- Left for review: `web/ui/tasks.jsx` task questions and failures are rows of the dedicated task list responding to a submitted task; it is unclear whether they should interrupt the current screen.
- Left for review: `web/ui/automations.jsx` fresh run notices and paused-run warnings are informational status on the dedicated Automations screen; they can still expand its list.
- Left for review: `web/ui/accounts.jsx` changing login/usage states and `voices.jsx` background voice-install failures are status in a dedicated picker, not pending agent decisions.
- Left for review: the phone-only notifications opt-in (`web/src/phone.jsx`, styled by `web/ui/ui.css`) appears after unlock; it is optional and outside the shared request flow.
- Already overlays: toasts, automation notices delivered as toasts, the task chip, menus, popovers, assistant panel and confirms. User-opened details, forms and attachment feedback remain at their trigger.

Load path: unchanged. No live fleet or runtime was used for validation.

The generic `look.mjs` audit was also run at 390 and 1280 and its images read. Its remaining findings are the existing terminal skin's spacing/type/accent system, a contrast report on the disabled Send button, a branch name containing `null`, and background text deliberately covered by the modal. Those were left unchanged for this focused fix. The arrival rectangle checks and dialog behavior checks are the acceptance tests here. Physical phone keyboards and a deployed runtime are unchecked; validation used headless Chrome and fixtures only.
