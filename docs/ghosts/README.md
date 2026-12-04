# Ghosts: screenshots

What these show is described in [../ghosts.md](../ghosts.md). The chooser was shot on the demo
fixtures, behind the demo banner. Everything else writes to the machine, which the demo never
does, so it was shot on a scratch machine holding the three fixture ghosts of
`web/fixtures/ghosts.json`, with session starts stubbed and the transcripts planted. Desk is 1440
wide and a phone 393.

## Screenshots read

Every image was opened and read. Only example data is shown: the three fixture ghosts, "Ghost", the
name a new ghost is given, an `acme-api` address, and a key that is only ever shown masked. The
digests are recorded in `test/helpers/name-sweep.mjs`.

- `desk-1440-chooser.png`, `phone-393-chooser.png`: the first sign-in, a card in the lock's style
  that asks how the app will be used. It offers Ghostfleet (everything, with Ghosts as one page)
  and Ghosts (only the ghosts), each with its ships, and says it can be changed in Settings. On a
  phone the two choices stack.
- `desk-1440-ghosts-only.png`: Ghosts-only, with Quiet Tern working and its first question waiting
  at the foot of its chat: one input, Send and Skip. The chat has the ghost's words and the
  owner's, with no tool rows, no read-aloud beside the names and no row of tabs. The header has
  its ship, its name, its state with a small Stop beside it while it works, its role, and Edit.
  Settings is the gear in the roster's header.
- `phone-393-roster.png`, `phone-393-chat.png`: the same on a phone. The roster is the first page;
  a ghost opens on a page of its own, with ≡ in its header row instead of a row with a way back.
- `phone-393-drawer.png`: what ≡ opens. The app is called Ghosts, with its own tagline. The
  drawer lists the ghosts, each with its ship and its state in a word, then New ghost, and
  Settings at the foot.
- `phone-393-key.png`, `phone-393-key-saved.png`: the second question asks for a key, with the
  ghost's "Got it." inside the question rather than in a message of its own. The address is
  answered and marked. The key's input is masked, with Show, Save, Skip and "Kept on this
  computer, never in the chat". Once saved, the box says "Saved as Weather key" and nothing else.
- `phone-393-edit.png`: Edit, with the name, the colour and what the ghost does, and Remove this
  ghost at its foot. There is no principal checkbox, check-in or routine. Behind it, a ghost with
  nothing said yet shows "Start of conversation".
- `desk-1440-remove.png`: Remove's confirm, which replaces the Edit form and says what happens: it
  stops and leaves the list, and what it kept is set aside, not deleted.
- `phone-393-first-open.png`: Ghosts opened with no ghosts. There is no empty page: the chat with
  "Ghost" is open, and its first message asks whether to keep the name, with Keep Ghost inside the
  message and the composer for another name. Nothing is running yet.
- `desk-1440-new-ghost.png`, `phone-393-new-ghost.png`: New ghost, after two answers. Keep Ghost is
  marked as the answer where it was, the white ship is chosen and the header ship is white, and
  the third question waits with Skip. "Ghost" is on the roster as New, below the three others.
- `phone-393-settings.png`: Settings in Ghosts-only: the language, the app switch, Keys with the one
  key by its readable name and the day it was saved ("Saved Dec 4"), and "Tell this device when a ghost needs you". There is no session,
  fleet profile, requesting machine, More settings or shell version.
- `desk-1440-ghostfleet-mode.png`: Ghostfleet mode, where Ghosts is one more page in the sidebar,
  beside Home, the map and the projects. The Ghosts page is the same simple chat as in
  Ghosts-only.
