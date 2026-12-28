// web/relay/src/words.js — what the bootstrap says, in one place, in English and in Spanish.
//
// THE FAILURE WORDS ARE docs/relay.md §11's, EXACTLY, in both languages: the table there is the
// design (an English column and a Spanish one), and a phone that paraphrased it would be a second
// design nobody reviewed. Each is a bold first sentence and the rest, drawn as one paragraph
// (app.js `say`). The machine's name is the only thing filled in, and "3 hours ago" is `ago`
// below. The suite reads them back off the page (relay-boot-check.mjs) and off the doc
// (test/relay/bootstrap.test.mjs).
//
// The few lines §11 has no row for (a link this app cannot use, an unlock the phone refused) are
// below the table, worded the same way, and say so.
//
// WHO READS THIS is a person who runs a small business, not one who runs a server. So no line
// names a command, a port, a protocol or the thing in the middle: where a new code or link is
// needed, the words send the person to the computer ("On {m}, open ghostfleet and choose Connect
// a phone"), and "passkey" is a face, a fingerprint or a PIN, because that is what they do. The
// suite refuses a list of words in every string here, in both languages (bootstrap.test.mjs).
//
// WHICH LANGUAGE: the phone's, by the rule the phone client uses (web/ui/pick-lang.js). The page
// has no saved choice to read; the client inside the frame has its own switch.
import { pickLang } from '../../ui/pick-lang.js';

let forced = null;
// For a test, which has no phone: 'en', 'es', or null to ask the browser again.
export function setLanguage(l) { forced = l === 'en' || l === 'es' ? l : null; }
export function language() {
  return forced || pickLang(typeof navigator !== 'undefined' ? navigator.language : '');
}

// ── English ──────────────────────────────────────────────────────────────────────────────────
const en = {
  ago(s) {
    if (s < 60) return 'a moment ago';
    const plural = (n, u) => `${n} ${u}${n === 1 ? '' : 's'} ago`;
    const m = Math.round(s / 60);
    if (m < 60) return plural(m, 'minute');
    const h = Math.round(m / 60);
    if (h < 24) return plural(h, 'hour');
    return plural(Math.round(h / 24), 'day');
  },
  noName: 'the computer',
  sensor: { phone: 'Face ID', mac: 'Touch ID', other: 'your face, fingerprint or PIN' },
  FAIL: {
    offline: (m, lastSeen) => ({ title: `${m} isn't answering.`,
      text: ago(lastSeen) ? `As far as ghostfleet can tell, it was last connected ${ago(lastSeen)}. It may be asleep, off or offline.`
                 : 'It may be asleep, off or offline.' }),
    relay_down: (m) => ({ title: "Can't connect right now.",
      text: `Check this phone's internet. If it is online, the problem may be on ghostfleet's side. ${m} itself may be fine.` }),
    wrong_key: (m) => ({ title: `This is not the ${m} you paired with.`,
      text: `Its key does not match the one in the QR code, so nothing was sent. If ghostfleet was reinstalled on ${m}, open ghostfleet there and choose Connect a phone to pair again. If not, something between this phone and ${m} is pretending to be ${m}. Do not pair from a link anyone sends you.` }),
    forgotten: (m) => ({ title: `${m} no longer knows this phone.`,
      text: `It may have been removed from ${m}'s phones. On ${m}, open ghostfleet and choose Connect a phone to pair again.` }),
    code_spent: (m) => ({ title: 'That code has expired or was already used.',
      text: `On ${m}, open ghostfleet and choose Connect a phone, then scan the new code.` }),
    pair_timeout: (m) => ({ title: `Pairing with ${m} timed out.`,
      text: `On ${m}, open ghostfleet and choose Connect a phone, then scan the new code.` }),
    busy: (m) => ({ title: `Too many connections to ${m} right now.`, text: 'Trying again in 30 seconds.' }),
    allowance: (m) => ({ title: `${m} has used up this month's phone connections.`, text: 'It can connect to this phone again on the 1st.' }),
    // The connection dropped after a change was sent and before its answer came. The phone asks the
    // computer what it kept for that change, and never sends it again (loader.js, `recheck`).
    checking: (m) => ({ title: `Checking whether ${m} got it…`, text: 'This phone asks; it does not send the change again.' }),
    ran_once: (m) => ({ title: `${m} got it.`, text: 'It ran once.' }),
    not_run: (m) => ({ title: `${m} did not get it.`, text: 'It did not run.' }),
    unsure: (m) => ({ title: `${m} can't say whether it got it.`, text: 'Check there before you send it again.' }),
    // A screen past the limits (§10): eight open to one computer, and 1 MB waiting for a screen
    // that stopped reading. Said where the screen was (the terminal's own line) and as a sheet.
    streams: (m) => ({ title: `Too many screens to ${m} are open.`, text: 'This phone keeps at most eight open to one computer. Close one, then try again.' }),
    slow: (m) => ({ title: `${m} sent more than this screen could keep up with.`, text: 'That screen was closed so it would not fill this phone. Open it again.' }),
    none: () => ({ title: 'No computers are paired with this phone.', text: 'Scan the QR code on a computer to add it.' }),
    too_old: (m) => ({ title: `${m} needs a newer ghostfleet`, text: `before this phone can connect to it. Update it on ${m}.` }),

    // Not in §11's table.
    // The QR named a connection this build was not made for: its policy (index.html's connect-src)
    // would refuse the socket, and "check this phone's connection" would send the person the wrong way.
    other_relay: (m) => ({ title: `This app can't connect to ${m} this way.`,
      text: `The link is for a different connection than this app was built for, so nothing was sent. Open the app address shown on ${m}'s screen instead.` }),
    // The link lost part of itself on the way (a QR read short, a link cut when it was pasted).
    bad_link: (m) => ({ title: 'That link is incomplete.', text: `Scan the QR code on ${m}'s screen again.` }),
    // The computer joined for another app address: its unlock is made for that name.
    other_host: (m, rp) => ({ title: `${m} expects its app at ${rp}.`,
      text: `This app is at ${location.hostname}, and an unlock made here would not open ${m}. Open the app address ${m} shows instead.` }),
    // A message changed on the way after the handshake: the connection is closed and nothing more is read.
    tampered: (m) => ({ title: `The connection to ${m} was cut.`,
      text: 'A message changed on the way, so this phone closed the connection to be safe. Try again.' }),
    // The connection ended on the computer's side for a reason that needs no more than a reconnect.
    closed: (m) => ({ title: `${m} closed the connection.`, text: 'Open it again to reconnect.' }),
    // An unlock step the computer refused. Only these words: what it said is for the console,
    // where the person who can act on it will look (app.js).
    refused: (m) => ({ title: `${m} did not accept that unlock.`, text: 'Try again.' }),
    // The computer answered, but could not put its app together (its reason is shown below the line).
    ui_failed: (m) => ({ title: `${m} could not send its app.`, text: `Its ghostfleet answered with an error. Update ghostfleet on ${m}, or try again.` }),
    // The computer took too long to answer a request inside an open connection.
    timeout: (m) => ({ title: `${m} did not answer in time.`, text: 'Try again.' }),
    // There is nothing here to unlock with: an old browser, or one with the feature turned off.
    no_passkey: () => ({ title: "This browser can't save a face or fingerprint unlock.", text: 'Open this page in Safari on an iPhone, or in Chrome, and try again.' }),
  },
  W: {
    tagline: 'your fleet, in your pocket',
    // §11's last row: after 15 minutes the app asks for Face ID, as it does today.
    unlock: (sensor) => `Unlock with ${sensor}`,
    unlocking: 'Unlocking…',
    pairWith: (m) => `Pairing with ${m}`,
    connecting: 'Connecting…',
    late: (m) => `${m} is taking longer than usual to open. You can wait, or go back to Computers and open it again.`,
    checking: (m) => `Checking it is really ${m}…`,
    makePasskey: (m) => `Set up the unlock for ${m}`,
    passkeyWhy: (m, sensor) => `${sensor} keeps ${m} locked on this phone. ${m} checks it itself; nothing in between ever sees it.`,
    waitingFor: (sensor) => `Waiting for ${sensor}…`,
    locked: (m, sensor) => `${sensor} unlocks ${m} after 15 minutes away. ${m} checks it itself; nothing in between ever sees it.`,
    paired: (m) => `${m} is paired with this phone.`,
    machines: 'Computers',
    open: 'Open',
    back: 'Computers',
    addAnother: 'To add a computer, open ghostfleet on it and choose Connect a phone.',
    close: 'Close',
    tryAgain: 'Try again',
    // Asked by the computer's page (the frame), answered by this one (loader.js).
    confirmWhy: (m, sensor) => `${m} asks for ${sensor} again before it does this.`,
    confirm: (sensor) => `Continue with ${sensor}`,
    openLink: { title: 'Open this link?', why: (m) => `${m}'s page asked to open it in your browser.`, go: 'Open' },
    cancel: 'Cancel',
    pairedOn: (d) => `paired ${d}`,
    via: (host) => `through ${host}`,
    // The Safari landing (decision 7): pairing finishes inside the installed app. Measured on iOS
    // 26.5: the app added from this page opens with its link, so the first computer needs nothing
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
      label: 'The link from the computer\'s QR code',
      hint: 'Scanning a QR code opens Safari. Copy the link there, then paste it here.',
      notLink: 'That is not a pairing link. Copy the whole link from the page Safari opened.',
      go: 'Pair',
    },
  },
};

// ── Spanish ──────────────────────────────────────────────────────────────────────────────────
// Neutral Latin American Spanish with "tú", the phone client's own (web/ui/words/es.js): "computadora",
// "teléfono", "llave"; no regional slang. A computer is feminine here ("dormida"), but its name is
// whatever the person called it, so a sentence never puts an article or an adjective on the name.
const es = {
  ago(s) {
    if (s < 60) return 'hace un momento';
    const plural = (n, u) => `hace ${n} ${u}${n === 1 ? '' : 's'}`;
    const m = Math.round(s / 60);
    if (m < 60) return plural(m, 'minuto');
    const h = Math.round(m / 60);
    if (h < 24) return plural(h, 'hora');
    const d = Math.round(h / 24);
    return d === 1 ? 'hace 1 día' : `hace ${d} días`;
  },
  noName: 'la computadora',
  sensor: { phone: 'Face ID', mac: 'Touch ID', other: 'tu cara, huella o PIN' },
  FAIL: {
    offline: (m, lastSeen) => ({ title: `${m} no responde.`,
      text: ago(lastSeen) ? `Por lo que ghostfleet puede ver, se conectó por última vez ${ago(lastSeen)}. Puede estar dormida, apagada o sin internet.`
                 : 'Puede estar dormida, apagada o sin internet.' }),
    relay_down: (m) => ({ title: 'No se puede conectar ahora.',
      text: `Revisa el internet de este teléfono. Si tiene conexión, el problema puede estar del lado de ghostfleet. ${m} puede estar bien.` }),
    wrong_key: (m) => ({ title: `Esta computadora no es ${m}, la que vinculaste.`,
      text: `Su llave no coincide con la del código QR, así que no se envió nada. Si reinstalaste ghostfleet en ${m}, abre ghostfleet allí y elige Conectar un teléfono para vincular de nuevo. Si no, algo entre este teléfono y ${m} se está haciendo pasar por ${m}. No te vincules desde un enlace que te envíe otra persona.` }),
    forgotten: (m) => ({ title: `${m} ya no reconoce este teléfono.`,
      text: `Puede que lo hayan quitado de los teléfonos de ${m}. En ${m}, abre ghostfleet y elige Conectar un teléfono para vincular de nuevo.` }),
    code_spent: (m) => ({ title: 'Ese código se venció o ya se usó.',
      text: `En ${m}, abre ghostfleet y elige Conectar un teléfono, y escanea el código nuevo.` }),
    pair_timeout: (m) => ({ title: `Se acabó el tiempo para vincular este teléfono con ${m}.`,
      text: `En ${m}, abre ghostfleet y elige Conectar un teléfono, y escanea el código nuevo.` }),
    busy: (m) => ({ title: `Hay demasiadas conexiones con ${m} en este momento.`, text: 'Se vuelve a intentar en 30 segundos.' }),
    allowance: (m) => ({ title: `${m} ya usó las conexiones de teléfono de este mes.`, text: 'Podrá conectarse con este teléfono otra vez el día 1.' }),
    checking: (m) => ({ title: `Comprobando si ${m} lo recibió…`, text: 'Este teléfono pregunta; no vuelve a enviar el cambio.' }),
    ran_once: (m) => ({ title: `${m} lo recibió.`, text: 'Se hizo una sola vez.' }),
    not_run: (m) => ({ title: `${m} no lo recibió.`, text: 'No se hizo.' }),
    unsure: (m) => ({ title: `${m} no puede decir si lo recibió.`, text: 'Revisa allí antes de volver a enviarlo.' }),
    streams: (m) => ({ title: `Hay demasiadas pantallas abiertas con ${m}.`, text: 'Este teléfono mantiene como máximo ocho abiertas con una computadora. Cierra una y vuelve a intentar.' }),
    slow: (m) => ({ title: `${m} envió más de lo que esta pantalla alcanzaba a mostrar.`, text: 'Esa pantalla se cerró para no llenar este teléfono. Ábrela de nuevo.' }),
    none: () => ({ title: 'Este teléfono no tiene ninguna computadora vinculada.', text: 'Escanea el código QR de una computadora para agregarla.' }),
    too_old: (m) => ({ title: `${m} necesita una versión más nueva de ghostfleet`, text: `para que este teléfono pueda conectarse. Actualízala en ${m}.` }),

    other_relay: (m) => ({ title: `Esta app no puede conectarse con ${m} de esta forma.`,
      text: `El enlace es de una conexión distinta a la que esta app usa, así que no se envió nada. Abre la dirección de la app que aparece en la pantalla de ${m}.` }),
    bad_link: (m) => ({ title: 'Ese enlace está incompleto.', text: `Escanea de nuevo el código QR de la pantalla de ${m}.` }),
    other_host: (m, rp) => ({ title: `${m} espera su app en ${rp}.`,
      text: `Esta app está en ${location.hostname}, y un desbloqueo hecho aquí no abriría ${m}. Abre la dirección de la app que muestra ${m}.` }),
    tampered: (m) => ({ title: `Se cortó la conexión con ${m}.`,
      text: 'Un mensaje cambió en el camino, así que este teléfono cerró la conexión por seguridad. Vuelve a intentar.' }),
    closed: (m) => ({ title: `${m} cerró la conexión.`, text: 'Ábrela de nuevo para reconectar.' }),
    refused: (m) => ({ title: `${m} no aceptó ese desbloqueo.`, text: 'Vuelve a intentar.' }),
    ui_failed: (m) => ({ title: `${m} no pudo enviar su app.`, text: `Su ghostfleet respondió con un error. Actualiza ghostfleet en ${m} o vuelve a intentar.` }),
    timeout: (m) => ({ title: `${m} no respondió a tiempo.`, text: 'Vuelve a intentar.' }),
    no_passkey: () => ({ title: 'Este navegador no puede guardar el desbloqueo con cara o huella.', text: 'Abre esta página en Safari en un iPhone, o en Chrome, y vuelve a intentar.' }),
  },
  W: {
    tagline: 'tu flota, en el bolsillo',
    unlock: (sensor) => `Desbloquear con ${sensor}`,
    unlocking: 'Desbloqueando…',
    pairWith: (m) => `Vinculando con ${m}`,
    connecting: 'Conectando…',
    late: (m) => `${m} está tardando más de lo normal en abrir. Puedes esperar, o volver a Computadoras y abrirla de nuevo.`,
    checking: (m) => `Comprobando que de verdad es ${m}…`,
    makePasskey: (m) => `Configurar el desbloqueo de ${m}`,
    passkeyWhy: (m, sensor) => `${sensor} protege ${m} en este teléfono. Lo comprueba ${m} directamente; nada en el camino lo ve.`,
    waitingFor: (sensor) => `Esperando ${sensor}…`,
    locked: (m, sensor) => `${sensor} desbloquea ${m} después de 15 minutos fuera. Lo comprueba ${m} directamente; nada en el camino lo ve.`,
    paired: (m) => `Este teléfono ya está vinculado con ${m}.`,
    machines: 'Computadoras',
    open: 'Abrir',
    back: 'Computadoras',
    addAnother: 'Para agregar una computadora, abre ghostfleet en ella y elige Conectar un teléfono.',
    close: 'Cerrar',
    tryAgain: 'Reintentar',
    confirmWhy: (m, sensor) => `${m} pide ${sensor} otra vez antes de hacer esto.`,
    confirm: (sensor) => `Continuar con ${sensor}`,
    openLink: { title: '¿Abrir este enlace?', why: (m) => `La página de ${m} pidió abrirlo en tu navegador.`, go: 'Abrir' },
    cancel: 'Cancelar',
    pairedOn: (d) => `vinculada ${d}`,
    via: (host) => `por ${host}`,
    install: {
      title: 'Agrega ghostfleet a tu pantalla de inicio',
      why: (m) => `Este teléfono guarda la llave de ${m} dentro de la app en tu pantalla de inicio, no en Safari, así que la vinculación termina allí.`,
      step1: 'Toca Compartir en la barra de Safari.',
      step2: 'Elige Agregar a pantalla de inicio y luego Agregar.',
      step3: (m) => `Abre ghostfleet desde tu pantalla de inicio. La vinculación con ${m} se hace sola.`,
      soon: 'El código de este enlace sirve cinco minutos y una sola vez.',
      already: '¿Ya la tienes en tu pantalla de inicio?',
      alreadyHow: 'Copia este enlace, abre ghostfleet y toca Pegar un enlace de vinculación.',
      copy: 'Copiar enlace',
      copied: 'Copiado',
      copyFailed: 'No se pudo copiar. Mantén presionada la barra de direcciones y cópialo desde allí.',
    },
    paste: {
      button: 'Pegar un enlace de vinculación',
      title: 'Enlace de vinculación',
      label: 'El enlace del código QR de la computadora',
      hint: 'Al escanear un código QR se abre Safari. Copia el enlace allí y pégalo aquí.',
      notLink: 'Ese no es un enlace de vinculación. Copia el enlace completo de la página que abrió Safari.',
      go: 'Vincular',
    },
  },
};

const LANGS = { en, es };
const cur = () => LANGS[language()];
// Read when used, never when imported: the language is the phone's at the moment of the sentence.
const live = (pick) => new Proxy({}, {
  get: (_, k) => pick(cur())[k],
  has: (_, k) => k in pick(cur()),
  ownKeys: () => Reflect.ownKeys(pick(cur())),
  getOwnPropertyDescriptor: (_, k) => (k in pick(cur()) ? { enumerable: true, configurable: true, value: pick(cur())[k] } : undefined),
});
export const FAIL = live((l) => l.FAIL);
export const W = live((l) => l.W);
// Every table, for the suite: it asks the same question of both.
export const TABLES = LANGS;

// What a machine with no name is called in a sentence.
export const noName = () => cur().noName;

export function ago(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  return cur().ago(Math.max(0, Math.round((Date.now() - t) / 1000)));
}

// "Face ID" on an iPhone or iPad, "Touch ID" on a Mac, as the phone client's lock says it
// (web/passkey.js device()). Anything else gets what the person does, not what it is called.
export function sensor() {
  const ua = navigator.userAgent || '';
  const s = cur().sensor;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return s.phone;
  if (/Macintosh/.test(ua)) return s.mac;
  return s.other;
}
