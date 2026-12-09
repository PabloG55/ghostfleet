// web/relay/src/words.js — what the bootstrap says, in one place.
//
// THE FAILURE WORDS ARE docs/relay.md §11's, EXACTLY: the table there is the design, and a phone
// that paraphrased it would be a second design nobody reviewed. Each is a bold first sentence and
// the rest, drawn as one paragraph (app.js `say`). The machine's name is the only thing filled in,
// and "3 hours ago" is `ago` below. The suite reads them back off the page (relay-boot-check.mjs).
//
// The few lines §11 has no row for (a link this app cannot use, a passkey the phone refused) are
// below the table, worded the same way, and say so.
//
// English only for now. The phone client's words live in web/ui/words/, which pulls the whole
// client's vocabulary in with it; the bootstrap's are few enough to keep beside it until it is
// translated with the rest.

export function ago(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'a moment ago';
  const plural = (n, u) => `${n} ${u}${n === 1 ? '' : 's'} ago`;
  const m = Math.round(s / 60);
  if (m < 60) return plural(m, 'minute');
  const h = Math.round(m / 60);
  if (h < 24) return plural(h, 'hour');
  return plural(Math.round(h / 24), 'day');
}

// §11, row by row. `m` is the machine's name as its QR gave it.
export const FAIL = {
  offline: (m, lastSeen) => {
    const when = ago(lastSeen);
    return { title: `${m} is not reachable.`,
      text: when ? `The relay says ${m} was last connected ${when}. ${m} may be asleep, offline, or not running fleet-serve.`
                 : `The relay says ${m} is not connected. ${m} may be asleep, offline, or not running fleet-serve.` };
  },
  relay_down: (m) => ({ title: "Can't reach the relay.",
    text: `Check this phone's connection. If the phone is online, the relay may be down. ${m} itself may be fine.` }),
  wrong_key: (m) => ({ title: `This is not the ${m} you paired with.`,
    text: `Its key does not match the one in the QR code, so nothing was sent. If ghostfleet was reinstalled on ${m}, pair again from ${m}'s screen. If not, something between this phone and ${m} is pretending to be ${m}. Do not pair from a link anyone sends you.` }),
  forgotten: (m) => ({ title: `${m} no longer knows this phone.`,
    text: `It may have been removed from ${m}'s devices. Pair again from ${m}'s screen.` }),
  code_spent: (m) => ({ title: 'That code has expired or was already used.',
    text: `Show a new one on ${m} (`, code: 'fleet-serve relay pair', after: ') and scan it.' }),
  busy: (m) => ({ title: `Too many connections to ${m} right now.`, text: 'Trying again in 30 seconds.' }),
  allowance: (m) => ({ title: `${m} has used this month's relay allowance.`, text: 'It can be reached through the relay again on the 1st.' }),
  // The connection dropped after a change was sent and before its answer came. The phone asks the
  // machine what it kept for that change, and never sends it again (loader.js, `recheck`).
  checking: (m) => ({ title: `Checking whether ${m} got it…`, text: 'This phone asks; it does not send the change again.' }),
  ran_once: (m) => ({ title: `${m} got it.`, text: 'It ran once.' }),
  not_run: (m) => ({ title: `${m} did not get it.`, text: 'It did not run.' }),
  // A stream past the relay's limits (§10): eight open to one machine, and 1 MB waiting for a
  // screen that stopped reading. Said where the stream was (the terminal's own line) and as a sheet.
  streams: (m) => ({ title: `Too many streams to ${m} are open.`, text: 'This phone keeps at most eight open to one machine. Close one, then try again.' }),
  slow: (m) => ({ title: `${m} sent more than this screen could keep up with.`, text: 'That stream was closed so it would not fill this phone. Open it again.' }),
  none: () => ({ title: 'No machines are paired on this phone.', text: 'Scan the QR on a machine to add it.' }),
  too_old: (m) => ({ title: `${m} needs a newer ghostfleet`, text: `before it can be reached through the relay. Update it on ${m}.` }),

  // Not in §11's table.
  // The QR named a relay this build was not made for: its policy (index.html's connect-src) would
  // refuse the socket, and "check this phone's connection" would send the person the wrong way.
  other_relay: (m) => ({ title: `This app does not use ${m}'s relay.`,
    text: `The link names a relay this app was not built for, so nothing was sent. Pair from the app address ${m}'s screen shows.` }),
  // The link lost part of itself on the way (a QR read short, a link cut when it was pasted).
  bad_link: (m) => ({ title: 'That link is not a whole pairing link.', text: `Scan the QR on ${m}'s screen again.` }),
  // The machine joined its relay for another app address: its passkeys are for that name.
  other_host: (m, rp) => ({ title: `${m} expects its app at ${rp}.`,
    text: `This app is at ${location.hostname}, and a passkey made here would not open ${m}. Pair from the app ${m} names.` }),
  // A message changed on the way after the handshake: the session is closed and nothing more is read.
  tampered: (m) => ({ title: `The connection to ${m} was cut.`,
    text: 'A message arrived that this phone could not verify, so it closed the connection. Try again.' }),
  // The session ended on the machine's side for a reason that needs no more than a reconnect.
  closed: (m) => ({ title: `${m} closed the connection.`, text: 'Open it again to reconnect.' }),
  // A passkey step the machine refused. Only these words: what the machine said is for the
  // console, where the person who can act on it will look (app.js).
  refused: (m) => ({ title: `${m} did not accept the passkey.`, text: 'Try again.' }),
  // The machine answered, but could not put its app together (its reason is shown below the line).
  ui_failed: (m) => ({ title: `${m} could not send its app.`, text: `Its ghostfleet answered with an error. Update ghostfleet on ${m}, or try again.` }),
  // The machine took too long to answer a request inside an open connection.
  timeout: (m) => ({ title: `${m} did not answer in time.`, text: 'Try again.' }),
  // There is no passkey here to ask for: an old browser, or one with passkeys turned off.
  no_passkey: () => ({ title: 'This browser cannot make a passkey.', text: 'Open this page in Safari on an iPhone, or in Chrome, and try again.' }),
};

export const W = {
  tagline: 'your fleet, in your pocket',
  // §11's last row: after 15 minutes the app asks for Face ID, as it does today.
  unlock: (sensor) => `Unlock with ${sensor}`,
  unlocking: 'Unlocking…',
  pairWith: (m) => `Pairing with ${m}`,
  connecting: 'Connecting through the relay…',
  checking: (m) => `Checking ${m}'s key…`,
  makePasskey: (m) => `Make a passkey for ${m}`,
  passkeyWhy: (m, sensor) => `${sensor} keeps ${m} locked on this phone. ${m} checks the passkey itself; the relay never sees it.`,
  waitingFor: (sensor) => `Waiting for ${sensor}…`,
  locked: (m, sensor) => `${sensor} unlocks ${m} after 15 minutes away. ${m} checks the passkey itself; the relay never sees it.`,
  paired: (m) => `${m} is paired with this phone.`,
  machines: 'Machines',
  open: 'Open',
  back: 'Machines',
  addAnother: 'To add a machine, scan the QR it shows with fleet-serve relay pair.',
  close: 'Close',
  tryAgain: 'Try again',
  // Asked by the machine's page (the frame), answered by this one (loader.js).
  confirmWhy: (m, sensor) => `${m} asks for ${sensor} again before it does this.`,
  confirm: (sensor) => `Continue with ${sensor}`,
  openLink: { title: 'Open this link?', why: (m) => `${m}'s page asked to open it in your browser.`, go: 'Open' },
  cancel: 'Cancel',
  pairedOn: (d) => `paired ${d}`,
  via: (host) => `through ${host}`,
  // The Safari landing (decision 7): pairing finishes inside the installed app. Measured on iOS
  // 26.5: the app added from this page opens with its link, so the first machine needs nothing
  // typed; a link opened once the app is installed goes to Safari, so a later one is copied here
  // and pasted there.
  install: {
    title: 'Add ghostfleet to your Home Screen',
    why: (m) => `This phone keeps the key for ${m} inside the app on your Home Screen, not in Safari, so pairing finishes there.`,
    step1: 'Tap Share in Safari\'s toolbar.',
    step2: 'Choose Add to Home Screen, then Add.',
    step3: (m) => `Open ghostfleet from your Home Screen. It pairs with ${m} by itself.`,
    soon: 'The code in this link works for five minutes and only once.',
    already: 'Already on your Home Screen?',
    alreadyHow: 'Copy this link, open ghostfleet, and tap Paste a pairing link.',
    copy: 'Copy link',
    copied: 'Copied',
    copyFailed: 'Could not copy. Hold the address bar and copy it from there.',
  },
  paste: {
    button: 'Paste a pairing link',
    title: 'Pairing link',
    label: 'The link from the machine\'s QR',
    hint: 'Scanning a QR opens Safari. Copy the link there, then paste it here.',
    notLink: 'That is not a pairing link. Copy the whole link from the page Safari opened.',
    go: 'Pair',
  },
};

// "Face ID" on an iPhone or iPad, "Touch ID" on a Mac, as the phone client's lock says it
// (web/passkey.js device()). Anything else gets the generic word.
export function sensor() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'Face ID';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  return 'your passkey';
}
