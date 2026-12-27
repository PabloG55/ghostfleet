// AN EMAIL IS ASKED FOR AS ONE (lib/ghosts-model.mjs mailsWith, lib/ghost-guard.mjs mailsOut, web/ui/ghosts.jsx
// actWords). The words of the box, from what the guard really makes of a call, both ways: what sends an email is
// said so, and what reads, lists or drafts mail, or sends something else, is not. And what the guard decides is the
// same with the mark as without it. Nothing here runs a command or a tool: a verdict is on a string.
//
//   node ghost-mail-words-check.mjs
//
// GM_WORDS_SOURCE runs another tree's code against these rows (how each was watched go red).
// Prints one row per line, name \x1f want \x1f got.
import './isolated.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), SRC = process.env.GM_WORDS_SOURCE || root;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gmw-')));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
const is = (n, w, g) => console.log([n, JSON.stringify(w), JSON.stringify(g)].join('\x1f'));
const mod = (p) => import(pathToFileURL(path.join(SRC, p)).href);
const G = await mod('lib/ghost-guard.mjs'), M = await mod('lib/ghosts-model.mjs'), I = await mod('web/ui/i18n.js');

const home = path.join(tmp, 'ghosts'), dir = path.join(home, 'steady-heron');
fs.mkdirSync(dir, { recursive: true });
const ctx = G.contextOf({ dir, home, userHome: tmp }), decide = (tool, input, guard = {}) => G.decide(tool, input, G.guardOf(guard), ctx);
const held = (d) => (d.acts || []).map(G.actOf), command = (c) => held(decide('Bash', { command: c })), tool = (name) => held(decide(name, { to: 'team@acme-api.example' }));
const said = (acts) => acts.map(M.actPlain).join(' + ');
const table = (name, want, of) => is(name, want, Object.fromEntries(Object.keys(want).map(k => [k, said(of(k))])));

table('a command that sends an email says so, and with what where that is a name', {
  'mail -s hello team@acme-api.example < note.txt': 'Send an email',
  'echo hi | mail -s "$SUBJECT" team@acme-api.example': 'Send an email',
  'mailx -s hello -c lead@acme-api.example team@acme-api.example': 'Send an email with mailx',
  'mutt -s hello -a report.pdf -- team@acme-api.example': 'Send an email with mutt',
  'sendmail -oi -t < note.txt': 'Send an email with sendmail',
  'sendmail -f me@acme-api.example team@acme-api.example': 'Send an email with sendmail',
  'msmtp team@acme-api.example < note.txt': 'Send an email with msmtp',
  'sh -c "mail -s hello team@acme-api.example"': 'Send an email',
}, command);
table('one that reads, checks or prints, or whose words cannot be read, is said by its name', {
  mail: 'Run mail', 'mail -H': 'Run mail', 'mail -e': 'Run mail', 'mail -f team@acme-api.example': 'Run mail', 'mail -r me@acme-api.example': 'Run mail', 'mail -s team@acme-api.example': 'Run mail',
  'mail $OPTS team@acme-api.example': 'Run mail', 'mail -s hello "$TO"': 'Run mail',
  mutt: 'Run mutt', 'mutt -f imaps://me@acme-api.example/': 'Run mutt', 'sendmail -bp': 'Run sendmail', 'sendmail -bv team@acme-api.example': 'Run sendmail',
  'msmtp --serverinfo': 'Run msmtp', 'msmtp -P team@acme-api.example': 'Run msmtp',
  'fleet-telegram "hello team@acme-api.example"': 'Run fleet-telegram', 'wa team@acme-api.example': 'Run wa',
}, command);
table('an app\'s tool that sends an email says so, with the app\'s name', {
  mcp__claude_ai_Gmail__send_email: 'Send an email with Gmail', mcp__claude_ai_Gmail__send_message: 'Send an email with Gmail', mcp__claude_ai_Gmail__send_draft: 'Send an email with Gmail',
  mcp__gmail__gmail_send_email: 'Send an email with gmail', mcp__gmail__users_messages_send: 'Send an email with gmail', mcp__gmail__sendEmail: 'Send an email with gmail',
  mcp__outlook__send_mail: 'Send an email with outlook', mcp__crm__send_html_email: 'Send an email with crm', mcp__workspace__send_gmail_message: 'Send an email with workspace',
  mcp__mail__send_message: 'Send an email', 'mcp__email-server__send_email': 'Send an email',
}, tool);
// Asked of the words alone, so that one the guard lets by unasked (a list, a search) is here too: a rule of the owner's holds it.
const names = ['create_draft', 'draft_email', 'create_draft_reply', 'reply_draft', 'update_draft', 'send_email_to_drafts', 'send_message_draft', 'list_messages', 'search_emails', 'get_email', 'read_message', 'delete_email', 'archive_message',
  'list_send_as', 'update_send_as', 'get_send_status', 'check_send_email_quota', 'cancel_send_email', 'undo_send_email', 'schedule_send_email', 'send_email_preview', 'send_email_and_archive', 'mark_email_sent', 'reply_to_email', 'forward_email', 'email', 'send_file'];
is('one that reads, drafts, lists or does more than send keeps its own name', names.map(n => `Use Gmail: ${n.replaceAll('_', ' ')}`), names.map(n => M.actPlain({ kind: 'tool', tool: `mcp__claude_ai_Gmail__${n}` })));
is('and one that sends something that is not an email', ['Use slack: send message', 'Use Telegram: send message', 'Use crm: send invoice', 'Use Gmail'],
  ['mcp__slack__send_message', 'mcp__claude_ai_Telegram__send_message', 'mcp__crm__send_invoice', 'mcp__claude_ai_Gmail__'].map(x => M.actPlain({ kind: 'tool', tool: x })));

// The page's own words for the same acts: its function as it is in the file, over its own two catalogues.
const page = fs.readFileSync(path.join(SRC, 'web/ui/ghosts.jsx'), 'utf8'), body = /\nfunction actWords\(a, ghost = ''\) \{\n[\s\S]*?\n\}\n/.exec(page)?.[0] ?? '';
const asked = [...command('mail -s hello team@acme-api.example'), ...command('mailx -s hello team@acme-api.example'), ...command('mail -H'), ...tool('mcp__claude_ai_Gmail__send_email'), ...tool('mcp__claude_ai_Gmail__create_draft'), { kind: 'program', program: 'email' }];
const onPage = (l) => new Function('t', 'toolWords', 'mailsWith', `${body}\nreturn actWords;`)((k, v) => I.translate(l, k, v), M.toolWords, M.mailsWith);
is('the page says what the ghost is told, in English', asked.map(M.actPlain), asked.map(a => onPage('en')(a)));
is('and the same in Spanish', ['Enviar un correo', 'Enviar un correo con mailx', 'Ejecutar mail', 'Enviar un correo con Gmail', 'Usar Gmail: create draft', 'Enviar un correo'], asked.map(a => onPage('es')(a)));

// What the guard decides. `mails` is for the words: with it or without it the verdict, the reasons and what an Always keeps
// are the same, and an Always is for the program, which can do more than send, so the list of them names the program.
const both = ['mail -s hello team@acme-api.example', 'mail -H'], MAIL = { kind: 'program', program: 'mail' };
const decided = (guard) => both.map(c => { const d = decide('Bash', { command: c }, guard); return [d.verdict, ...(d.acts || []).map(a => [a.reasons, G.allowsFor(a, d.fp)])]; });
is('mail that sends and mail that reads are held alike, and an Always keeps the program', [['hold', [['message'], [MAIL]]], ['hold', [['message'], [MAIL]]]], decided({}));
is('the owner\'s rule on the program holds both, and an Always lets both run', [[['hold', [['rule:a1b2c3'], [MAIL]]], ['hold', [['rule:a1b2c3'], [MAIL]]]], [['allow'], ['allow']]],
  [decided({ switches: { message: false }, rules: [{ id: 'a1b2c3', state: 'on', words: 'Ask before mail', rule: { program: 'mail' } }] }), decided({ allows: [{ id: 'a1b2c4', ...MAIL }] })]);
is('one command over many addresses is one act, and it sends if it does for any of them', ['Send an email', 'Send an email', 'Run mail'],
  ['for t in team@acme-api.example root; do mail -s hello $t; done', 'for t in root team@acme-api.example; do mail -s hello $t; done', 'for t in root lead; do mail -s hello $t; done'].map(c => said(command(c))));
is('what was allowed for good names the program, not one email', 'Run mail', M.actPlain(MAIL));
is('the box keeps that it sends, never to whom or what about', [{ kind: 'program', reasons: ['message'], program: 'mail', mails: true }], command('mail -s private-subject team@acme-api.example'));
