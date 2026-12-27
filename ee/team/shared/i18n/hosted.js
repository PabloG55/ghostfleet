// shared/i18n/hosted.js: what a server says differently when it is somebody's for other people and not
// a company's for its own (GFW_HOSTED=1, docs/ghosts-team.md §5). Laid over en.js and es.js by the
// server and by the page, so every place that says one of these says it this way: there is one person
// here, who knows whoever gave them a code, and nobody else.
//   test/hosted.test.mjs reads every word such a person can be shown, and refuses a company, an admin
// or a team in any of them.
const en = {
  'people.join.bad': 'This invitation link does not work: ask whoever invited you for a new one',
  'people.join.expired': 'This invitation expired: ask whoever invited you for a new one',
  'people.err.space': 'The server could not reach your space. Try again in a minute',
  'people.err.stuck': 'There is a failure on our server, and nothing can be deleted until it is fixed. We have been told of it. Try again later',
  'spaces.stuck.say': 'There is a failure on our server. We have been told of it, and they come back by themselves when it is fixed. The files in your space are kept.',
  'spaces.stuck.now': 'Your ghosts are stopped by a failure on our server. We have been told of it, and they come back by themselves when it is fixed.',
  'people.err.deactivated': 'This account is closed. Ask whoever gave you your code',
  'spaces.signin.new': 'New here? Ask us for a code.',
  'spaces.join.as': 'Check your name: your ghosts will call you by it.',
  'code.before.where': 'Your ghosts and files live on our server, and whoever runs it could read them.',
  'code.new.labelPh': 'Sam, my cousin',
  'code.new.labelWhy': 'Only you see this.',
  'spaces.admin.sub': 'Who gets in, and with which code.',
  'spaces.settings.adminWhere': 'People and codes are in',
  'spaces.setup.then': 'It prints a link that works once. Open it on the device you will use and create a passkey there. After that you make the codes that let people in, in Administration.',
  'people.err.pastWindow': 'Their data is already gone: give them a new code instead',
  'settings.team': 'People',
};
const es = {
  'people.join.bad': 'Este enlace de invitación no funciona: pídele uno nuevo a quien te invitó',
  'people.join.expired': 'Esta invitación venció: pídele una nueva a quien te invitó',
  'people.err.space': 'El servidor no pudo llegar a tu espacio. Inténtalo en un minuto',
  'people.err.stuck': 'Hay una falla en nuestro servidor y no se puede eliminar nada hasta que esté arreglada. Ya nos llegó el aviso. Intenta más tarde',
  'spaces.stuck.say': 'Hay una falla en nuestro servidor. Ya nos llegó el aviso, y vuelven solos cuando esté arreglado. Los archivos de tu espacio se conservan.',
  'spaces.stuck.now': 'Tus ghosts están detenidos por una falla en nuestro servidor. Ya nos llegó el aviso, y vuelven solos cuando esté arreglado.',
  'people.err.deactivated': 'Esta cuenta está cerrada. Pregúntale a quien te dio tu código',
  'spaces.signin.new': '¿Eres nuevo? Pídenos un código.',
  'spaces.join.as': 'Revisa tu nombre: así te van a llamar tus ghosts.',
  'code.before.where': 'Tus ghosts y tus archivos viven en nuestro servidor, y quien lo administra podría leerlos.',
  'code.new.labelPh': 'Sam, mi primo',
  'code.new.labelWhy': 'Solo tú ves esto.',
  'spaces.admin.sub': 'Quién entra, y con qué código.',
  'spaces.settings.adminWhere': 'Las personas y los códigos están en',
  'spaces.setup.then': 'Imprime un enlace que sirve una vez. Ábrelo en el dispositivo que vas a usar y crea ahí una llave de acceso. Después creas en Administración los códigos con los que entra la gente.',
  'people.err.pastWindow': 'Sus datos ya se borraron: dale un código nuevo',
  'settings.team': 'Personas',
};
export default { en, es };
