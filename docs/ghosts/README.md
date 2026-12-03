# Ghosts: screenshots

What these show is described in [../ghosts.md](../ghosts.md). They were shot on the demo
fixtures (`web/fixtures/ghosts.json`, `web/fixtures/session-ghosts-steady-heron.json`), on desk at
1440 and on a phone at 393.

## Screenshots read

Every image was opened and read. Only demo data is shown: the demo banner, the three fixture
ghosts, the fixture projects, and the names the form suggests. The digests are recorded in
`test/helpers/name-sweep.mjs`.

- `desk-1440-chooser.png`, `phone-393-chooser.png`: the first sign-in, a card in the lock's style
  that asks how the app will be used. It offers Ghostfleet (everything, with Ghosts as one page)
  and Ghosts (only the ghosts), each with its ships, and says it can be changed in Settings. On a
  phone the two choices stack.
- `desk-1440-ghosts-only.png`: Ghosts-only with three ghosts and Steady Heron's chat open. The
  sidebar has Ghosts and the Settings gear, nothing else. The roster is on the left, each ghost a
  ship in its own colour, with its status and its role. The principal is marked. The chat in the
  middle is the session screen, with its header saying how often it checks in and how many
  routines it has.
- `phone-393-roster.png`, `phone-393-chat.png`: the same on a phone. The roster is the first page,
  and a ghost opens on a page of its own with a way back.
- `desk-1440-new-ghost.png`, `phone-393-new-ghost.png`: New ghost, a dialog on desk and a bottom
  sheet on a phone. It asks for a name (suggested, with Another for a new suggestion), a colour as
  five ships, what it does, the principal (saying who holds it now), the check-in, and routines.
  Create stays disabled, and says why, until the role is written.
- `phone-393-routine.png`: one routine added. It has the weekdays, a time, and the message it is
  sent.
- `phone-393-settings.png`: Settings in Ghosts-only. App switches between Ghostfleet and Ghosts,
  on the server.
- `desk-1440-ghostfleet-mode.png`: Ghostfleet mode, where Ghosts is one more page in the
  sidebar beside Home, the map and the projects.
