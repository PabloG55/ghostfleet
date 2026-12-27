# Ghosts: screenshots

What these show is described in [../ghosts.md](../ghosts.md). The first page, the drawer and
Settings were shot on the demo fixtures, behind the demo banner. Everything else writes to the
machine, which the demo never does, so it was shot on a scratch machine holding the three fixture
ghosts of `web/fixtures/ghosts.json`, with session starts stubbed and the transcripts planted; those
are from before the way to the projects was at the foot of the list, so it is not in them. Desk is
1440 wide and a phone 393.

## Screenshots read

Every image was opened and read. Only example data is shown: the three fixture ghosts, "Ghost", the
name a new ghost is given, an `acme-api` address, and a key that is only ever shown masked. The
digests are recorded in `test/helpers/name-sweep.mjs`.

- `desk-1440-demo.png`: what somebody new opens on: Ghosts, with the ghosts in a list and the
  first one's chat beside it. At the foot of the list, over what the ghosts use, "Your projects and
  their work" leads to the whole app; it is there because the demo's fleet has projects, and its
  number is how many of their sessions wait for an OK.
- `desk-1440-ghosts-only.png`: Ghosts-only, with Quiet Tern working and its first question waiting
  at the foot of its chat: one input, Send and Skip. The chat has the ghost's words and the
  owner's, with no tool rows, no read-aloud beside the names and no row of tabs. The header has
  its ship, its name, its state with a small Stop beside it while it works, its role, and Edit.
  Settings is the gear in the roster's header.
- `phone-393-roster.png`, `phone-393-chat.png`: the same on a phone. The roster is the first page;
  a ghost opens on a page of its own, with ≡ in its header row instead of a row with a way back.
- `phone-393-drawer.png`: what ≡ opens. The app is called Ghosts, with its own tagline. The
  drawer has Waiting on you, then the ghosts, each with its ship and its state in a word, then New
  ghost, and at the foot "Your projects and their work" and Settings.
- `phone-393-key.png`, `phone-393-key-saved.png`: the second question asks for a key, with the
  ghost's "Got it." inside the question rather than in a message of its own. The address is
  answered and marked. The key's input is masked, with Show, Save, Skip and "Kept on this
  computer, never in the chat". Once saved, the box says "Saved as Weather key" and nothing else.
- `phone-393-edit.png`: Edit's Basics, under its three tabs (Basics, Ask me first, Routines): the
  name, the colour, the model and what the ghost does, and Remove this ghost at its foot. There is
  no principal checkbox, check-in or routine.
- `desk-1440-remove.png`: Remove's confirm, which replaces the Edit form and says what happens: it
  stops and leaves the list, and what it kept is set aside, not deleted.
- `phone-393-first-open.png`: Ghosts opened with no ghosts. There is no empty page: the chat with
  "Ghost" is open, and its first message asks whether to keep the name, with Keep Ghost inside the
  message and the composer for another name. Nothing is running yet.
- `desk-1440-new-ghost.png`, `phone-393-new-ghost.png`: New ghost, after two answers. Keep Ghost is
  marked as the answer where it was, the white ship is chosen and the header ship is white, and
  the third question waits with Skip. "Ghost" is on the roster as New, below the three others.
- `phone-393-settings.png`: Settings in Ghosts-only: the language, View with its two sides ("Only
  your ghosts" lit, "Everything" beside it), Keys, SMS codes and Notifications. There is no session,
  fleet profile, requesting machine, More settings or shell version.
- `desk-1440-ghostfleet-mode.png`: Ghostfleet mode, where Ghosts is one more page in the sidebar,
  beside Home, the map and the projects. The Ghosts page is the same simple chat as in
  Ghosts-only.
- `desk-1440-hold.png`, `phone-393-hold.png`: a call Steady Heron made and Ask me first held. The
  box in its chat asks "Can I do this?", says what the call would do ("Send a POST to
  127.0.0.1:8899/orders") and why it asks, and gives Allow once, Always and Don't, each on one line,
  of one width (on a phone narrower than this one, Allow once takes the room it needs). The
  ghost reads Waiting on you, in its header and in the list.
- `phone-393-hold-no.png`: the same box after Don't, and after a reload: "You said no" in the
  buttons' place.
- `desk-1440-ask-first.png`, `phone-393-ask-first.png`: Edit's Ask me first tab. Four switches in
  words, all on; a rule in the owner's words with the exact form the ghost proposed and Use this
  rule under it; and what was allowed with Always, each removable.
- `phone-393-skills.png`: Edit's Routines with a skill the ghost wrote, by its name and the first
  sentence of what it does, with Remove.
- `phone-393-learned.png`: the chat's one line where the ghost learned it, "Learned a new skill:
  Today service", with no path.
