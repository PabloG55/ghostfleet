import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Fragment, cloneElement } from 'preact';
import { Ship } from './fleet.jsx';
import { STATUS, statusOf, StatusPill, Btn, SendBtn, usePoll, toast, Markdown, Confirm, Modal, onTop, useRequest, useStill, Around, sinceTs, ago } from './ui.jsx';
import { Skeleton } from './skeleton.jsx';
import { render as renderAnsi } from '../ansi.js';   // the phone client's own, not a copy
import { useFleet, useSlot } from './adapter.jsx';
import { t, locale } from './i18n.js';
import { answerWords } from './asked.js';
import { Icon } from './icon.jsx';
import { sendsOnEnter, finePointer } from './keys.js';
import { ToolTabs, ToolPanel } from './terminal.jsx';
import { useLayer } from './select.jsx';
import { BackLink } from './back.jsx';
import { useTranscript } from './transcript.js';
import { useReading, toggleRead, stopRead, useSpeakMode } from './chatvoice.js';
import { draftKey, draftText, draftFiles, lostFiles, keepDraft, seenLost, sentDraft } from './drafts.js';
import { useWake, ASLEEP_FAILED } from './wake.jsx';
import { arrivedAt, lookFailed } from './sent.js';
import { outbox, onOutbox, post, retry, reconcile, lookFor, settle, fill, discard, wasNote } from './outbox.js';
import { hearNote } from './voice.js';
import { useVoiceNote, keepNoteAudio, noteAudio, forgetNoteAudio, mmss } from './voicenote.jsx';
import { SwitchAgent } from './switch.jsx';
import { markFor, numberOf, nextNumber, insertMark, removeMark, compose, shownText, refsIn, keepPreview, previewOf } from './marks.js';
import { ImageViewer } from './viewer.jsx';
import { reduced } from './motion.js';
import { permissionNote, permissionOptions, permissionTitle } from './permission-labels.js';
import { stepLabel, liveLine } from './steps.js';
import { replyTo, withReply, parseReply, plainOf, quotes } from './reply.js';
import { useChatDrop } from './filedrop.js';
import { prepare, whyKey } from './attach-prep.js';
import { OrgSteps } from './org-stopped.jsx';

const BYPASS_DOCS = 'https://code.claude.com/docs/en/security';
// The consent's two answers in the page's language: English buttons under the explanation this
// card gives in Spanish read as a half-finished app. Looked up by Claude's own label, never by
// position, so a menu Claude reorders or rewords keeps Claude's words rather than putting
// «Sí, acepto» on "No, exit". Shown only: the button still sends the option's number. Every other
// menu keeps Claude's words, which the app cannot know the meaning of.
const SCREEN_ANSWERS = {
  bypass: { 'no, exit': 'sess.bypass.no', 'yes, i accept': 'sess.bypass.yes' },
  'default-mode': { 'yes, set auto mode as my default permission mode': 'sess.mode.yes', 'no, keep manual mode': 'sess.mode.no' },
};
function answerLabel(prompt, label) {
  const key = SCREEN_ANSWERS[prompt.screen]?.[String(label || '').trim().toLowerCase()];
  return key ? t(key) : label;
}
// What a menu asks: Claude's own two screens in the app's words, every other one in Claude's.
const questionOf = (prompt, ghost) => (prompt.screen === 'bypass' ? (ghost ? t(prompt.space ? 'sess.bypass.space' : 'sess.bypass.ghost', { name: ghost }) : t('sess.bypass.agent'))
  : prompt.screen === 'default-mode' ? t('sess.mode.ask') : prompt.question);
// WHAT A TOOL CALL IS, APART FROM WHAT IS SAID ABOUT IT (lib/permission-dialog.mjs `parts`). The box used to
// hold all of it in one run of small type: the command, Claude's own description, its tip about auto mode and
// "Hook PreToolUse:Bash requires confirmation for this command: … [settings] settings.json to update hooks".
// The box is what runs and nothing else. Why it is asked stands above it: a sentence of ghostfleet's as it is,
// anybody else's as a quotation from a rule in the person's own settings, since those words are not the app's.
// Whatever the server could not place stands under the box, as it was. A server from before `parts`, and a
// drawing it does not know, get the whole of it in the box.
const UNCHECKED = 'This session is a ghost, and whether this spends money could not be checked.';   // hooks/fleet-telegram-guard.sh
function CallParts({ prompt }) {
  const { parts } = prompt;
  if (!parts) return prompt.command ? <pre class="ask-cmd">{prompt.command.replace(/╌+/g, '').trim()}</pre> : null;
  const { command, about, reason, extra } = parts;
  return <>
    {reason ? <p class="ask-why">{reason.ours ? (reason.text === UNCHECKED ? t('sess.why.unchecked') : reason.text)
      : reason.text ? t('sess.why.rule', { text: reason.text }) : t('sess.why.ruleOnly')}</p> : null}
    {about ? <p class="ask-about">{about}</p> : null}
    {command ? <pre class="ask-cmd">{command}</pre> : null}
    {extra ? <p class="ask-extra">{extra}</p> : null}
  </>;
}
// `ghost`: the ghost's name, when this is a ghost's chat (its words say whose rules apply).
// `said`: why the last answer did not go in, in the page's words (SessionView `refused`), drawn in
// the card under the answers rather than in a toast, which on a phone lay over the first of them.
// `waiting`: it has only just come up (ui.jsx useStill), so its answers are drawn and announced as not
// ready. They keep taking the press, which `onAnswer` refuses and which starts the wait again.
// `there`: the machine it is answered on, when it is not this one. What it asks and offers is then words, with that
// machine's name under them: four answers nobody can press said nothing of why, and looked like a page that hangs.
export function PromptCard({ prompt, onAnswer, busy, waiting = false, typed, setTyped, ghost = null, said = '', there = '' }) {
  const notReady = waiting ? 'true' : undefined;
  // Two lines are kept for it whether or not there is anything to say, so the line appearing moves
  // no answer under the finger about to press it again.
  // In a card taller than the screen it is brought into sight: the finger is on the answers, above it.
  const line = useRef(null);
  useEffect(() => { if (said) line.current?.scrollIntoView({ block: 'nearest' }); }, [said]);
  const saidLine = <p ref={line} class="ask-said err" role="status" aria-live="polite">{said}</p>;
  // THE OTHER-ORGANIZATION DIALOG HAS NO KEY HERE, and no row to tap (org-stopped.jsx says why):
  // the card says which row its owner picks at the computer.
  if (prompt.kind === 'org') return <div class="ask question fleet-extra"><p>{t('org.sayOne')}</p><OrgSteps org={prompt.org} /><p class="muted">{t('org.shares')}</p></div>;
  // AN MCP SERVER'S SIGN-IN PROMPT HAS NO KEY HERE EITHER. Its "No" and "Yes" carry no number, and a
  // number key was what this card drew: two buttons that sent "1" and "2" into a prompt that
  // ignores digits. No key is offered instead of the right one, because none may be sent from
  // here at all (bin/fleet-answer refuses every key to it): the owner answers it at the desk, or
  // the connected app's own switch does. The callback it shows is the server's (lib/permission-
  // dialog.mjs), its code and state already replaced.
  if (prompt.kind === 'permission' && prompt.signin) {
    return (
      <div class="ask permission">
        <div class="ask-head"><b>{permissionTitle(prompt, t)}</b></div>
        {prompt.command ? <pre class="ask-cmd">{prompt.command}</pre> : null}
        <p>{t('sess.signinOwnerOnly', { server: prompt.server || t('sess.aTool') })}</p>
      </div>
    );
  }
  if (there) {
    return (
      <div class={`ask ${prompt.kind === 'permission' ? 'permission' : 'question'}`}>
        {prompt.kind === 'permission' ? <><div class="ask-head"><b>{permissionTitle(prompt, t)}</b></div><CallParts prompt={prompt} /></>
          : <p class="ask-q">{questionOf(prompt, ghost)}</p>}
        {prompt.kind !== 'permission' && prompt.options?.length ? <ul class="ask-offers">{prompt.options.map(o => <li key={o.n}>{answerLabel(prompt, o.label)}</li>)}</ul> : null}
        <p><b>{t('sess.requestOn', { host: there })}</b></p>
      </div>
    );
  }
  if (prompt.kind === 'permission') {
    return (
      <div class="ask permission">
        <div class="ask-head"><b>{permissionTitle(prompt, t)}</b></div>
        <CallParts prompt={prompt} />
        <div class="ask-opts">
          {/* Claude's dialog speaks English; the buttons say what pressing them does (permission-labels.js). */}
          {permissionOptions(prompt.options, t, prompt.tool).map(o => (
            <button key={o.n} disabled={busy} aria-disabled={notReady} class={`opt ${o.kind}`} onClick={() => onAnswer(String(o.n), false)}>
              <span class="n">{o.n}</span><span><b>{o.what ? o.said : o.text}</b>{o.what ? <>{' '}<code>{o.what}</code></> : null}</span>
            </button>
          ))}
        </div>
        {saidLine}
        {permissionNote(prompt, t) ? <p class="muted small">{permissionNote(prompt, t)}</p> : null}
        <p class="muted small">{t('sess.checkCmd')}</p>
      </div>
    );
  }
  const tabs = (prompt.tabs || []).filter(x => !x.submit);
  return (
    <div class="ask question">
      <div class="ask-head">
        {tabs.length > 1 ? <span>{t('sess.qOf', { i: prompt.tab != null ? prompt.tab + 1 : '?', n: tabs.length })}</span> : null}
        {prompt.submit ? <span>{t('sess.review')}</span> : null}</div>
      {/* CLAUDE'S CONSENT TO BYPASS PERMISSIONS, in the app's words. The line the server reads as
          this menu's question is the docs link under Claude's warning (lib/permission-dialog.mjs
          knownScreen), so the box said only "https://code.claude.com/docs/en/security" over "No,
          exit" and "Yes, I accept". What it means is said here instead, and the link is offered as
          a link. Nothing is chosen for the person: the choice stays theirs.
            Claude's own warning stands under it, whole and as Claude wrote it (`says`): the person is asked to
          take a responsibility, and words of ours are no place to do that from. In a person's space on a Team
          server (`space`) a ghost's card also says what is around it there and what it stops at. Each of those
          is what the guard does for a new ghost (lib/ghost-guard.mjs decide; bypass-card-check.mjs asks it), and
          that it asks before it signs in is not among them: a site's sign-in is asked about once.
            What a Yes makes the person answer for is said in the app's words too (`yours`): it is the one thing
          they agree to, and in Claude's words alone it is in English for everybody. */}
      {prompt.screen === 'bypass' ? <>
        <p class="ask-q">{questionOf(prompt, ghost)}</p>
        {prompt.space && ghost ? <><p>{t('sess.bypass.space.alone')}</p><p>{t('sess.bypass.space.asks', { name: ghost })}</p></> : null}
        <p class="ask-yours">{t('sess.bypass.yours')}</p>
        <div class="ask-says">
          {prompt.says?.length ? <><p>{t('sess.bypass.says')}</p><blockquote lang="en">{prompt.says.map((p, i) => <p key={i}>{p}</p>)}</blockquote></> : null}
          <p><a href={BYPASS_DOCS} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{t('sess.bypass.more')}</a></p>
        </div>
      </> : <p class="ask-q">{questionOf(prompt, ghost)}</p>}
      {prompt.typing ? (
        <form class="row" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onAnswer(typed.trim(), false); }}>
          <input class="grow" disabled={busy} value={typed} onInput={(e) => setTyped(e.currentTarget.value)} placeholder={t('sess.yourAnswer')} autoFocus />
          <SendBtn disabled={busy || !typed.trim()} aria-disabled={notReady} />
        </form>
      ) : (
        <div class={`ask-opts${prompt.screen === 'bypass' ? ' two' : ''}`}>
          {(prompt.options || []).map(o => (
            <button key={o.n} disabled={busy} aria-disabled={notReady} class={`opt${o.chosen ? ' chosen' : ''}`} onClick={() => onAnswer(String(o.n), true)}>
              <span class="n">{o.n}</span><span><b>{answerLabel(prompt, o.label)}</b>{o.description ? <small>{o.description}</small> : null}
                {prompt.screen === 'bypass' && answerLabel(prompt, o.label) !== o.label ? <small lang="en">{o.label}</small> : null}</span>
            </button>
          ))}
        </div>
      )}
      {/* "MAKE AUTO MODE YOUR DEFAULT PERMISSION MODE?": what that mode is, in plain words, under the two answers.
          Its Yes is written into the person's settings, for every session they start from then on, and Claude's
          own label says neither. */}
      {prompt.screen === 'default-mode' ? <p class="muted small">{t('sess.mode.what')}</p> : null}
      {/* What a No does, before it is pressed: it ends nothing for good. It stands in the room kept for the line
          about an answer that did not go in, which takes its place: below it, that room was an empty strip. */}
      {prompt.screen === 'bypass' && ghost
        ? <div class={`ask-foot${said ? ' said' : ''}`}><p class="muted small">{t('sess.bypass.later', { name: ghost })}</p>{saidLine}</div> : saidLine}
    </div>
  );
}

// The play button on a message. Its slot is the same size playing or not (it swaps play for stop), so a bubble never
// moves when one is pressed.
function ReadBtn({ on, onClick }) {
  return (
    <button type="button" class={`read-btn${on ? ' on' : ''}`} aria-pressed={on} aria-label={on ? t('chat.stopRead') : t('chat.read')}
            title={on ? t('chat.stopRead') : t('chat.read')} onClick={onClick}><Icon name={on ? 'stop' : 'play'} /></button>
  );
}

// ONE MESSAGE, as the chat draws it: who said it and when, then what was said. Exported because a
// ghost's introduction (ghosts.jsx GhostIntro) is said in this same chat before its session exists,
// and its lines must be these rows and not a lookalike, so nothing moves when the session's own
// chat takes over from it. `readKey` is the read-aloud button's (chatvoice.js), when it has one.
// `enter` is its place in a burst of rows arriving together (Chat `arrival`), when it is one; `box`
// is a ref to its row, for a card that settles in place when it is answered (motion.js settleHeight).
export function Said({ k, mine = false, who, ts, readKey = null, text = '', enter = null, box = null, children }) {
  const reading = useReading();
  return (
    <div ref={box} data-k={k} class={`msg ${mine ? 'me' : 'ai'}${enter != null ? ' enter' : ''}`} style={enter != null ? { '--i': enter } : undefined}>
      <div class="who">
        {who}
        <span class="when">{sinceTs(ts)}</span>
        {readKey ? <ReadBtn on={reading === readKey} onClick={() => toggleRead(readKey, text)} /> : null}
      </div>
      <div class="bubble">{children}</div>
    </div>
  );
}

function Terminal({ pane }) {
  const ref = useRef(null);
  const stick = useRef(true);
  const html = pane ? renderAnsi(pane).html : '';
  useEffect(() => { const n = ref.current; if (n && stick.current) n.scrollTop = n.scrollHeight; }, [html]);
  return (
    <div class="term" ref={ref} onScroll={(e) => { const n = e.currentTarget; stick.current = n.scrollHeight - n.scrollTop - n.clientHeight < 40; }}>
      {pane == null ? <Skeleton shape="lines" n={8} /> : <pre class="pane" dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  );
}

// The words of a message of the owner's: markers where its files went (marks.js), and under them
// the pictures this device still holds, numbered the same, each opening the viewer. A REPLY
// (reply.js) is drawn as one: `quote(reply)` is the card of what it answers, above the words, and
// the words are what was typed, never the quote written in front of them for the agent.
function ownWords(text, cls, onView, quote = null) {
  const r = quote ? parseReply(text) : null;
  const words = r ? r.body : text;
  const pics = refsIn(words).map(r => ({ ...r, src: previewOf(r.path) })).filter(r => r.src);
  return [r ? <Fragment key="quote">{quote(r)}</Fragment> : null, <p key="words" class={cls}>{shownText(words)}</p>,
    pics.length ? <div key="pics" class="msg-imgs">{pics.map(p => (
      <button key={p.path} type="button" class="msg-img" aria-label={t('img.view', { num: p.num })} onClick={() => onView({ src: p.src, num: p.num })}>
        <img src={p.src} alt="" /><span class="att-n" aria-hidden="true">{p.num}</span></button>))}</div> : null];
}

// WHAT A REPLY ANSWERS, at the top of the owner's bubble: who said it and its first line. With the
// original loaded (`onGo`) it is a button that takes the chat to it; without, the same card and
// nothing to press, since there is nowhere to go.
function QuoteCard({ who, quote, onGo = null, ai = false }) {
  const inner = <><span class="sr">{t('chat.inReplyTo')} </span><b class="quote-who">{who}</b><span class="quote-text">{quote}</span></>;
  const cls = `quote${ai ? ' ai' : ''}`;
  return onGo
    ? <button type="button" class={cls} onClick={(e) => { e.stopPropagation(); onGo(); }}>{inner}</button>
    : <div class={cls}>{inner}</div>;
}

// ONE MESSAGE'S REPLY BUTTON, in its header row beside the time: shown at a desk while the message
// is hovered, or when the keyboard reaches it; on a touch screen it is there for a screen reader
// and a keyboard, and a finger swipes the message instead (Chat). Its name says whose message.
function ReplyBtn({ label, onClick }) {
  return (
    <button type="button" class="reply-btn" aria-label={label} onClick={onClick}>
      <Icon name="reply" /><span class="reply-word" aria-hidden="true">{t('chat.reply')}</span></button>
  );
}

// A message's key: when it was said, by whom, and which of that pair it is. Not its index — a page
// prepended above shifts every index, and a key that moves rebuilds the bubble, which throws a table
// scrolled sideways back to its first column and drops a selection in it.
function keyed(msgs) {
  const seen = new Map();
  return msgs.map((m) => { const k = `${m.ts}:${m.role}`; const n = seen.get(k) || 0; seen.set(k, n + 1); return [`${k}:${n}`, m]; });
}

// One of the owner's messages not yet in the transcript: sending, accepted, or not sent. The same
// shape as a message that has landed (the play button's room is held, unseen), so the server's copy takes
// its place without a pixel moving.
// A plain element and not a component, of the same shape as the server's copy: the copy keeps
// this one's key, so Preact patches the SAME node (an animation under way carries on) instead of
// swapping one element type for another.
const ENTER_MS = 600;
// A voice note's mark, beside the time: on the note while it is heard and sent, and on the server's
// copy that takes its place, so confirming it moves nothing.
const noteMark = () => <span class="note-mark" title={t('chat.voiceNote')}><Icon name="mic" label={t('chat.voiceNote')} /></span>;
// `rx` is the chat's reply kit: `quote(reply)` draws a reply's card and `btn(k)` this row's Reply
// button, the same two the server's copy will have, so the copy taking its place moves nothing.
function mine(item, who, onRetry, onView, hold = true, rx = null) {
  const failed = item.state === 'failed';
  // Its words are not back yet: the bubble says it is being heard (a shimmer while it is, still when
  // it could not be), and how long it is. The words take the line's place when they arrive. A note
  // that answers a message shows what it answers from the start (outbox.js `reply`).
  const unheard = item.voice && !item.message;
  return (
    <div key={item.id} data-k={item.id} class={`msg me${item.state === 'sending' ? ' sending' : ''}${failed ? ' failed' : ''}${item.voice ? ' note' : ''}${Date.now() - item.at < ENTER_MS ? ' enter' : ''}`}>
      <div class="who">
        {failed ? <><span class="unsent" role="status">{t(unheard ? 'chat.noteUnheard' : 'sess.notSent')}</span>
          <button type="button" class="link-btn retry" onClick={() => onRetry(item.id)}>{t('sess.retry')}</button></>
          : <>{who}{item.voice ? noteMark() : null}<span class="when">{item.state === 'sending' ? t(unheard ? 'chat.noteHearing' : 'sess.sending') : sinceTs(Math.floor(item.at / 1000))}</span></>}
        {hold ? <span class="read-btn hold" aria-hidden="true"><Icon name="play" /></span> : null}
        {rx && !unheard ? rx.btn(item.id) : null}
      </div>
      <div class="bubble">{unheard
        ? [item.reply && rx ? <Fragment key="quote">{rx.quote(item.reply)}</Fragment> : null,
          <p key="wait" class={`plain note-wait${failed ? '' : ' shimmer'}`}><Icon name="mic" /> {t('chat.voiceNote')} · {mmss((item.secs || 0) * 1000)}</p>]
        : ownWords(item.message, `plain${item.voice ? ' note-words' : ''}`, onView, rx ? rx.quote : null)}</div>
    </div>
  );
}

// THE AGENT AT WORK, where its answer will appear: the ship under way on its dotted water. Its
// slot is always the chat's last row, drawn or empty, so showing it and taking it away move
// nothing above.
//   `ship` is Chat's: 'on' while the agent works, 'wait' for the answer of a turn that has ended
// (the ship stays where the answer is about to be), 'leaving' as it sails out of the answer's way,
// 'off'. Only 'on' is announced: the turn is over the moment it ends, whatever is still on screen.
//   It is gone when its sailing is: the animation's own end, not a timer beside it, so the hand-off
// is the same at any speed the page is drawn at. One that is not drawing (a hidden tab, no motion)
// has no sailing to wait for and goes at once.
//   BESIDE IT, WHAT IT IS DOING (steps.js liveLine): the step the turn is on and its number, or
// "Thinking…" before its first. ONE LINE, clipped with an ellipsis, in a row whose height is set
// (ui.css .thinking), so a long step and a short one, or the line coming and going, move nothing
// above it. It is said only to the eye: read out at every step it would talk over everything
// else, so a screen reader keeps the one "Working on it" and the steps are behind the answer's
// link. It goes with the ship, faded, never ahead of it.
function Thinking({ ship, onGone, line = null }) {
  const drawn = ship !== 'off', el = useRef(null);
  useEffect(() => {
    if (ship !== 'leaving') return;
    let live = true;
    const id = requestAnimationFrame(() => {
      const going = el.current?.getAnimations?.().filter(a => a.animationName === 'think-out') || [];
      Promise.all(going.map(a => a.finished)).catch(() => {}).then(() => { if (live) onGone(); });
    });
    return () => { live = false; cancelAnimationFrame(id); };
  }, [ship]);
  return (
    <div class={`thinking${ship === 'on' || ship === 'wait' ? ' on' : ''}${ship === 'leaving' ? ' leaving' : ''}`} role="status">
      {drawn ? <span class="thinking-ship" ref={el} aria-hidden="true"><Ship state="working" size={40} /></span> : null}
      {drawn && line ? <span class="thinking-step" aria-hidden="true">
        <span class="thinking-what">{line.label}</span>
        {line.n ? <span class="thinking-n">{` · ${t('step.n', { n: line.n })}`}</span> : null}
      </span> : null}
      {ship === 'on' ? <span class="sr">{t('sess.thinking')}</span> : null}
    </div>
  );
}

// THE STEPS OF ONE ANSWER, opened from its "8 steps" link: a sheet at a phone's width, a dialog at
// a desk, like every other sheet here, and never a list opened in the chat, which would push the
// conversation around under the reader. The list is the last ones the server kept (fleet-read
// STEPS_MAX); the line above it says how many came before.
function StepsSheet({ steps, plain, onClose }) {
  const list = steps.list || [], n = steps.n || list.length, earlier = Math.max(0, n - list.length);
  return (
    <Modal sheet title={t('steps.count', { n })} onClose={onClose}>
      <div class="modal-body steps-sheet">
        {earlier ? <p class="muted small">{t('steps.earlier', { n: earlier })}</p> : null}
        <ol class={`steps-list${plain ? '' : ' real'}`} start={earlier + 1}>
          {list.map((s, i) => <li key={i}><span>{stepLabel(s, plain)}</span></li>)}
        </ol>
      </div>
    </Modal>
  );
}
// THE SHIP HANDS OVER TO THE ANSWER. The card says a turn is over on one read and the transcript
// brings its answer on another, in either order, a second or two apart; drawn as they came, the
// ship vanished and the answer popped in later, or the other way round. So a ship whose turn has
// ended waits where it is for the answer, at most SHIP_WAIT_MS, and sails off as the answer comes
// in at its back; if the answer came in just before the turn was read as over (SHIP_EARLY_MS) it
// sails at once. The answer is a row that ARRIVED then, not whatever row is last: mid-turn the last
// row is usually the agent's own ("running the suite…"), and taken for the answer it sent the ship
// off a second or two before the real one came in.
const SHIP_WAIT_MS = 4000, SHIP_EARLY_MS = 2500;

// Waiting is drawn as the shape of a conversation, without words — the phone's rule. A read that
// FAILED says so in one line, why and that it is being asked again, because a skeleton that never
// resolves is exactly the "it does not load until I send" this was reported as.
function ChatLoading({ load }) {
  return (
    <div class="chat sk-late" aria-busy="true" onClick={dropKeyboard}>
      {load.tries ? <p class="loading err center" role="status">{t('chat.loadFailed', { why: load.why })}</p> : null}
      {[0, 1, 2].map(i => <div key={i} class={`msg ${i === 1 ? 'me' : 'ai'} skel`} aria-hidden="true"><div class="bubble skel" /></div>)}
    </div>
  );
}

// OLDER MESSAGES LOAD BY SCROLLING UP: within OLDER_NEAR_PX of the top is the press. The message the
// reader is on stays exactly where it was: measured when the page above is ASKED for, and held there
// on every paint until it lands — through the "loading" line going in above it as well as the page,
// either of which alone would push it down. A scroll while it is out moves the hold with the reader,
// so it never fights a thumb. A list that does not fill its box asks by itself: it has no top to
// scroll to.
const OLDER_NEAR_PX = 240;
// THE SWIPE to the next or previous session, on the chat and not the screen: the Screen tab is a
// terminal that scrolls sideways on purpose. A finger only (a mouse drag there is selecting text),
// never from the left edge (iOS's own back gesture starts there), and more across than down.
const SWIPE_NEXT = 60, EDGE = 24;
// A MESSAGE SWIPED TO THE RIGHT IS ANSWERED (a phone's way to reply; a desk's is the Reply button).
// The row follows the finger, and the reply arrow comes up in the room it leaves; let go past
// REPLY_AT and the reply starts, with a short buzz where the platform has one. Past it the row
// drags, and stops at REPLY_MAX. Which way the finger is going is decided on its first AXIS_PX:
// across and to the right is a reply and the chat does not scroll for it; anything else is left to
// the scroll (or to the swipe to the next session), and the reply does not start for that touch at
// all. Not from the left EDGE, which is iOS's back gesture, and not on a code block or a table that
// scrolls sideways, whose own scroll it is. Touch events, not pointer events: only a touchmove can
// be cancelled before the browser takes the touch for a scroll.
const REPLY_AT = 56, REPLY_MAX = 84, AXIS_PX = 8;

// A TAP ON THE CONVERSATION PUTS THE KEYBOARD AWAY, as a chat app does. Only a tap that is not for
// something: not a control or a link, and not one that has left words selected. iOS keeps a field
// focused through a tap on plain text, so the field has to be let go by hand.
const CONTROLS = 'a, button, input, textarea, select, summary, label, [role=button], [contenteditable]';
function dropKeyboard(e) {
  if (e.target.closest?.(CONTROLS) || String(getSelection() || '')) return;
  const f = document.activeElement;
  if (f?.matches?.('textarea, input')) f.blur();
}

// `author(message)` is an app's slot: who wrote a prompt. Without it, every prompt is an instruction.
// `speaker` is who the agent is to the person reading: a ghost (ghosts.jsx) speaks under its own
// name, and what the person wrote is theirs ("You"), where a fleet session's turns are Claude's and
// what was sent to it is an instruction.
// `simple` (a ghost's chat): the conversation and nothing about how it was done, so no rows of
// tool actions and no read-aloud button on a message. `cards` are drawn among the messages by
// their time (`at`, seconds), each a whole row of its own (a ghost's question box, ghosts.jsx), and
// `hideMsg` leaves out a message one of them already shows.
// `onSteps(steps)` opens one answer's steps (StepsSheet), from the "N steps" link on it.
// `onReply(message, k, who)` starts a reply to one message (SessionView's strip; reply.js): `k` is
// its row, `who` the name it is drawn under.
function Chat({ scope, page, queued, older, onOlder, onRetryOlder, onStep, sent = 0, box: boxKey, loading = false, thinking = false, busy = false, onRetry, onView,
               speaker = null, prelude = null, simple = false, cards = null, hideMsg = null, eventOf = null, onSteps = null, onReply = null, openAt = null, onOpened = null, find = null }) {
  const author = useSlot('author');
  const reading = useReading();
  const ref = useRef(null);
  const stick = useRef(true);
  const ours = useRef(-1);            // the scrollTop this chat last set itself (below)
  const anchor = useRef(null);
  const reader = useRef(null);
  const swipe = useRef(null);
  const msgs = page.messages || [];
  // A BOX IS THE LAST WORD OF THE TURN THAT POSTED IT. A ghost is told to write nothing after
  // asking, and wrote "I've sent you a question, I'll wait" anyway, twice in one chat, so it is not
  // left to the instructions: what the ghost said after the tool call that made a box, until the
  // owner speaks again, is not drawn. Found by the transcript's order and the box's own second,
  // never by what the words say. A tool call made just before the box is the one that posted it
  // (the box is written by that call, within its run), and words before it are the lead-in, kept.
  const quiet = new Set();
  if (simple && cards && cards.length) {
    const all = keyed(msgs);
    for (const c of cards) {
      // An `event` card is a line about what happened (a ghost learned a skill), not a box that
      // ended the turn: what was said after it stays. So does what follows a `goesOn` card, a call
      // the machine held: it stopped that call, not the turn, and the ghost's answer can come after
      // it (live, all of it did).
      if (c.event || c.goesOn) continue;
      const at = all.findLastIndex(([, m]) => m.role === 'tools' && (m.tools || []).some(x => (x.ts || m.ts || 0) <= c.at && c.at - (x.ts || m.ts || 0) <= 30));
      for (let j = at + 1; at >= 0 && j < all.length && all[j][1].role !== 'user'; j++) if (all[j][1].role === 'assistant') quiet.add(all[j][0]);
    }
  }
  // A TURN THE OWNER DID NOT TYPE IS NOT DRAWN AS THEIRS. `eventOf(message, next)` says what a
  // message is in a ghost's chat: a string is one centred line in place of it (a routine that ran,
  // another ghost's request), null leaves it out (a note to the ghost, a check-in that found
  // nothing, and the HEARTBEAT_OK under it), and undefined draws it as it is. `next` is the message
  // after it, tool rows and what the agent says on the way aside (fleet-read `progress`), which is
  // how a check-in, and what was said during it, know that it found nothing.
  const events = new Map();
  if (eventOf) {
    const all = keyed(msgs);
    let next = null;
    for (let i = all.length - 1; i >= 0; i--) {
      const [k, m] = all[i];
      if (m.role === 'tools') continue;
      const e = eventOf(m, next);
      if (e !== undefined) events.set(k, e);
      if (!m.progress) next = m;
    }
  }
  // Every message is matched against what the owner sent (the outbox, outbox.js); only the ones
  // drawn are `rows`.
  const all = keyed(msgs);
  const { waiting, confirmed, alias, over, look } = reconcile(boxKey, all, queued, busy, !!page.next_before);
  useLayoutEffect(() => { settle(boxKey, confirmed); if (look.length && find) lookFor(boxKey, look, find); });
  // Where the server's copy confirmed a message of ours, it keeps that message's key.
  const keyOf = (k) => alias.get(k) || k;
  const enterOf = (k) => { const id = alias.get(k); return id && Date.now() - parseInt(id.slice(1, -4), 36) < ENTER_MS ? ' enter' : ''; };
  const who = author({ role: 'user' }) || (speaker ? t('sess.you') : t('sess.instruction'));
  const rows = all.filter(([k, m]) => !(simple && m.role === 'tools') && !quiet.has(k) && events.get(k) !== null && !(hideMsg && hideMsg(m)));
  // EACH ANSWER'S STEPS, on the row that is drawn for it. The server puts a turn's steps on the
  // last thing the agent said in it (fleet-read); when that line is not drawn (a ghost's words
  // after its question box, above), they go on the line of the same turn that is, before it or
  // after it, so a turn that did something never loses its link for being quiet about it.
  const stepsAt = new Map();
  {
    const drawn = new Set(rows.map(([k]) => k));
    let lastAi = null, carry = null;
    for (const [k, m] of all) {
      if (m.role === 'user') { lastAi = null; carry = null; continue; }
      if (m.role !== 'assistant') continue;
      const own = m.steps?.n > 0 ? m.steps : null;
      if (drawn.has(k)) { lastAi = k; if (own || carry) stepsAt.set(k, own || carry); carry = null; }
      else if (own && lastAi && !stepsAt.has(lastAi)) stepsAt.set(lastAi, own);
      else if (own) carry = own;
    }
  }
  // ── REPLIES (reply.js) ────────────────────────────────────────────────────────────────────────
  // Every message drawn can be answered, the owner's and the agent's alike, by its row's key.
  const drawnKeys = new Set(rows.map(([k]) => k));
  const replyable = new Map();
  for (const [k, m] of rows) if (m.role === 'user' || m.role === 'assistant') if (!events.has(k)) replyable.set(keyOf(k), m);
  for (const it of waiting) if (it.message) replyable.set(it.id, { role: 'user', text: it.message });
  const nameOf = (m) => (m.role === 'user' ? author(m) || t('sess.you') : speaker || 'Claude');
  const pickReply = (k) => { const m = replyable.get(k); if (m && onReply) onReply(m, k, nameOf(m)); };
  const lastPick = useRef(pickReply); lastPick.current = pickReply;
  const canReply = useRef(replyable); canReply.current = replyable;
  const replyBtn = (k) => {
    const m = replyable.get(k);
    if (!m || !onReply) return null;
    return <ReplyBtn label={m.role === 'user' ? t('chat.replyToMine') : t('chat.replyTo', { who: speaker || 'Claude' })} onClick={() => pickReply(k)} />;
  };
  // A REPLY'S CARD GOES TO WHAT IT ANSWERS: the latest message drawn before it, of the side it
  // quotes, whose words begin with the quote. Text, because the transcript has no ids to point at;
  // the quote is the original's own start, so the match is exact rather than near.
  const plainCache = new Map();
  const posOf = new Map(all.map(([k], i) => [k, i]));
  const originOf = (r, before) => {
    const role = r.who === 'me' ? 'user' : 'assistant';
    for (let j = before - 1; j >= 0; j--) {
      const [k, m] = all[j];
      if (m.role !== role || !drawnKeys.has(k) || events.has(k)) continue;
      if (!plainCache.has(k)) plainCache.set(k, plainOf(m));
      if (quotes(r.quote, plainCache.get(k))) return [keyOf(k), m];
    }
    return null;
  };
  // ...and there it is lit for a moment, where the chat puts it: in the middle of the box, scrolled
  // by the chat's own box, never by the page (scrollIntoView would move every scroller above it).
  const goTo = (k, jump = false) => {
    const box = ref.current, el = box && [...box.children].find(c => c.dataset.k === k);
    if (!el) return false;
    const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - Math.max(12, (box.clientHeight - el.offsetHeight) / 2);
    box.scrollTo({ top: Math.max(0, top), behavior: jump || reduced() ? 'auto' : 'smooth' });
    stirred(true);
    el.removeAttribute('data-lit'); void el.offsetWidth; el.setAttribute('data-lit', '');
    clearTimeout(el.__lit); el.__lit = setTimeout(() => el.removeAttribute('data-lit'), 1600);
    return true;
  };
  const quoteAt = (before) => (r) => {
    const o = originOf(r, before);
    const who = r.who === 'me' ? (o && author(o[1])) || t('sess.you') : speaker || 'Claude';
    return <QuoteCard who={who} quote={r.quote} ai={r.who === 'ai'} onGo={o ? () => goTo(o[0]) : null} />;
  };
  const rx = onReply ? { btn: replyBtn, quote: quoteAt(all.length) } : null;
  // THE SWIPE ITSELF: on the chat's box, for whichever message the finger is on (REPLY_AT above).
  // Moved by hand, frame by frame, outside the draw: a re-render per pixel would redraw the chat.
  // `swiped` is the arrow the row leaves behind it.
  const swiped = useRef(null);
  const rs = useRef(null);
  useEffect(() => {
    const box = ref.current;
    if (!box || !onReply) return undefined;
    const sideways = (n, row) => {
      for (; n && n !== row; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
      }
      return false;
    };
    const touchOf = (e, s) => [...e.changedTouches].find(x => x.identifier === s.id);
    const cue = (s, d) => {
      const c = swiped.current;
      if (!c) return;
      const p = Math.min(1, Math.max(0, (d - 16) / (REPLY_AT - 16)));
      c.style.opacity = String(p);
      c.style.transform = `scale(${0.6 + 0.4 * p})`;
      c.toggleAttribute('data-armed', d >= REPLY_AT);
    };
    const begin = (s) => {
      const c = swiped.current, b = s.row.querySelector('.bubble') || s.row;
      if (c) {
        // The arrow sits in the room the row leaves, level with the middle of the bubble's part on
        // screen. `.chat` is the offset parent of both (ui.css), so these are the box's own lengths.
        const mid = Math.min(Math.max(b.offsetTop + b.offsetHeight / 2, box.scrollTop + 24), box.scrollTop + box.clientHeight - 24);
        c.style.top = `${Math.round(mid - 12)}px`;
        c.style.left = `${s.row.offsetLeft + 6}px`;
      }
      s.row.setAttribute('data-swipe', 'on');
      // ...and the swipe to the next session (`up`, below) is not this touch's.
      swipe.current = null;
    };
    const release = (s) => {
      s.row.setAttribute('data-swipe', 'back');
      s.row.style.transform = '';
      cue(s, 0);
      setTimeout(() => { if (s.row.getAttribute('data-swipe') === 'back') s.row.removeAttribute('data-swipe'); }, 300);
    };
    const start = (e) => {
      if (rs.current?.phase === 'on') release(rs.current);
      rs.current = null;
      if (e.touches.length !== 1) return;
      const tch = e.touches[0];
      const row = e.target.closest?.('.msg[data-k]');
      if (!row || row.parentElement !== box || tch.clientX <= EDGE || !canReply.current.has(row.dataset.k)) return;
      if (e.target.closest('textarea, input, select, [contenteditable]') || sideways(e.target, row)) return;
      rs.current = { id: tch.identifier, x: tch.clientX, y: tch.clientY, row, k: row.dataset.k, phase: 'wait', d: 0, armed: false, held: e.cancelable };
    };
    const move = (e) => {
      const s = rs.current;
      if (!s || s.phase === 'off') return;
      const tch = touchOf(e, s);
      if (!tch) return;
      const dx = tch.clientX - s.x, dy = tch.clientY - s.y;
      if (s.phase === 'wait') {
        if (Math.abs(dx) < AXIS_PX && Math.abs(dy) < AXIS_PX) return;
        // Across, to the right, and still ours to stop. A touch the browser has started scrolling
        // stops being cancelable partway, and is its own. One that was never cancelable, not even
        // its touchstart, came down on a chat still coasting from a fling. Chrome sends every
        // event of that touch uncancelable, so being uncancelable says nothing about whose the
        // touch is, and its direction alone decides. Refusing it dropped the swipe a person makes
        // right after a flick, measured: all six events of a swipe right after a fling arrived
        // uncancelable, and 40ms later, with the chat at rest, the same swipe arrived cancelable.
        if (dx <= 0 || Math.abs(dx) < Math.abs(dy) * 1.5 || (s.held && !e.cancelable)) { s.phase = 'off'; return; }
        s.phase = 'on';
        begin(s);
      }
      if (e.cancelable) e.preventDefault();
      const d = Math.max(0, dx);
      s.d = d <= REPLY_AT ? d : Math.min(REPLY_MAX, REPLY_AT + (d - REPLY_AT) * 0.35);
      s.row.style.transform = `translateX(${s.d}px)`;
      const armed = s.d >= REPLY_AT;
      if (armed && !s.armed) { try { navigator.vibrate?.(10); } catch {} }
      s.armed = armed;
      cue(s, s.d);
    };
    const end = (e) => {
      const s = rs.current;
      if (!s || !touchOf(e, s)) return;
      rs.current = null;
      if (s.phase !== 'on') return;
      release(s);
      // A reply let go of: no click after it (a tap on the chat would put the keyboard away, and
      // the reply has just put the caret in the box), and the reply starts.
      if (e.type === 'touchend' && s.armed) { if (e.cancelable) e.preventDefault(); lastPick.current(s.k); }
    };
    box.addEventListener('touchstart', start, { passive: true });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', end, { passive: false });
    box.addEventListener('touchcancel', end, { passive: true });
    return () => {
      if (rs.current?.phase === 'on') release(rs.current);
      rs.current = null;
      box.removeEventListener('touchstart', start);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', end);
      box.removeEventListener('touchcancel', end);
    };
  }, [!!onReply]);
  const queueKey = (q) => `q:${q.at}:${String(q.text || '').replace(/\s+/g, ' ').trim()}`;
  const pend = queued.filter(q => !over.has(queueKey(q)) && !(hideMsg && hideMsg({ role: 'user', text: q.text, ts: Date.now() / 1000 })));
  // A card older than the first message drawn belongs on a page not loaded yet, until there is none.
  // The one the chat was opened at is drawn whatever page it is on: above the oldest message here is
  // where it was asked, and the pages between go in under it as they are read.
  const extra = (cards || []).filter(c => !page.next_before || !rows.length || c.at >= (rows[0][1].ts || 0) || (openAt && c.row === openAt)).sort((a, b) => a.at - b.at);
  const items = [];
  let ci = 0;
  for (const [k, m] of rows) {
    // Both clocks are whole seconds, so a card and the message the ghost wrote just before asking
    // can share one. The message goes first on a tie: an ask ends the ghost's turn, so what shares
    // its second was said before it, and a card drawn above the words that led to it reads backwards.
    while (ci < extra.length && extra[ci].at < (m.ts || 0)) items.push({ card: extra[ci++] });
    items.push({ k, m });
  }
  while (ci < extra.length) items.push({ card: extra[ci++] });
  // WHAT ARRIVES, AND ONLY THAT, COMES IN WITH MOTION. The rows on screen when the chat first
  // draws are what was already there and stand still; so do older ones paged in above. A row is
  // arriving when it is new AND below every row already drawn, which is the agent answering (or
  // a message from another place, Telegram or the terminal). One of the owner's own is already
  // on screen under its own key (`alias`) and is not drawn twice. Rows that land together are
  // numbered in their order, for the stagger (ui.css .enter, --i).
  //   A CARD IS A ROW HERE TOO (a ghost's question, a call it was stopped at, a skill it learned):
  // it is how that ghost's turn ended, so it comes in the way an answer does and the ship hands
  // over to it. Its key is the card's own and not its state, so a card answered in place stays
  // where it stood and is not drawn arriving a second time.
  const seen = useRef(null), arrived = useRef(new Map()), answered = useRef(0);
  const now = Date.now();
  const itemKey = (it) => (it.card ? `card:${it.card.key}` : it.k);
  if (!loading) {
    const keys = items.map(itemKey);
    if (!seen.current) seen.current = new Set(keys);
    else {
      let below = -1;
      keys.forEach((k, i) => { if (seen.current.has(k)) below = i; });
      let n = 0;
      keys.forEach((k, i) => {
        if (seen.current.has(k)) return;
        seen.current.add(k);
        if (i <= below || alias.has(k)) return;
        arrived.current.set(k, { at: now, i: n++ });
        if (items[i].card || items[i].m.role !== 'user') answered.current = now;
      });
    }
  }
  const arrival = (k) => {
    const a = arrived.current.get(k);
    if (a && now - a.at > ENTER_MS) { arrived.current.delete(k); return null; }
    return a || null;
  };
  const lastOne = items[items.length - 1];
  const lastRole = !lastOne ? '' : lastOne.card ? 'card' : lastOne.m.role;
  const answerLast = lastRole && lastRole !== 'user' && !waiting.length && !pend.length;
  const [ship, setShip] = useState(thinking ? 'on' : 'off');
  const endedAt = useRef(0);
  useEffect(() => {
    if (thinking) { endedAt.current = 0; setShip('on'); return; }
    if (ship === 'off' || ship === 'leaving') return;
    if (reduced()) { setShip('off'); return; }
    if (!endedAt.current) endedAt.current = Date.now();
    if (answerLast && answered.current >= endedAt.current - SHIP_EARLY_MS) { setShip('leaving'); return; }
    if (ship === 'on') setShip('wait');
    const id = setTimeout(() => setShip('leaving'), Math.max(0, endedAt.current + SHIP_WAIT_MS - Date.now()));
    return () => clearTimeout(id);
  }, [thinking, answerLast, answered.current, ship]);
  // THE TURN UNDER WAY, while the ship is out for it: the line beside the ship says its steps, and
  // its answer so far carries no link yet. A message of the owner's the transcript does not hold
  // yet is a turn that has not started there, so the line says "Thinking…" rather than the step
  // the turn before it ended on; one typed INTO the running turn is not (it is read at its next
  // step). A ghost's step is an activity, said as one going on: "Reading a file…".
  const liveTurn = ship === 'on' || ship === 'wait';
  const live = liveLine(page.live, simple, waiting.some(it => !it.into));
  const line = simple && live.n && !live.label.endsWith('…') ? { ...live, label: `${live.label}…` } : live;
  // WHAT IS NOT IN THE TRANSCRIPT YET STANDS AT THE END (`waiting`, drawn last), one typed into a running turn
  // too: the agent has not read it, so all it has said came before. It is written down where it was read, and there
  // the server's copy takes over the bubble; what is said after goes under it. It used to be held after the row that
  // was last when the server took it, which is an older one whenever the page is a read behind.
  const lastItem = items[items.length - 1];
  const last = !lastItem ? '' : lastItem.card ? `card:${lastItem.card.key}:${lastItem.card.rev || ''}` : lastItem.k;
  // The cards that take an answer here are told each time what is around them may have moved them
  // (ui.jsx useStill), after the chat has put its scroll where it wants it and not before.
  const around = useRef(null);
  if (!around.current) around.current = { box: ref, ours, cards: new Set(), last: null, leftAt: 0 };
  const stirred = (sure) => { for (const look of around.current.cards) look(sure); };
  const toEnd = (n) => { n.scrollTop = n.scrollHeight; ours.current = n.scrollTop; reader.current = null; stirred(); };
  const rememberReader = (box) => {
    const top = box.getBoundingClientRect().top;
    const n = !stick.current && [...box.children].find(c => c.dataset.k && c.getBoundingClientRect().bottom > top);
    reader.current = n ? { node: n, top: n.getBoundingClientRect().top, scroll: box.scrollTop } : null;
  };
  // OPENED AT ONE OF ITS ROWS (`openAt`, ghosts.jsx: a question or a held call tapped in the list of
  // what waits), the chat starts there and not at its end. Once, when its first page is in, and
  // before the jump to the end below can run, so the end is never drawn first. `stick` is then
  // whatever is true of that place: a row near the end is at the end, and the chat goes on following
  // it. A row that is not there (answered from another device meanwhile) leaves the chat at its end.
  const openedAt = useRef(null);
  useLayoutEffect(() => {
    if (!openAt || loading || openedAt.current === openAt) return;
    openedAt.current = openAt;
    const box = ref.current;
    if (goTo(openAt, true)) {
      stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      ours.current = box.scrollTop;
      if (!stick.current) rememberReader(box);
    }
    onOpened?.();
  }, [openAt, loading]);
  useEffect(() => { const n = ref.current; if (n && stick.current) toEnd(n); }, [last, pend.length]);
  // A SEND TAKES THE CHAT TO ITS END, wherever the reader had scrolled to. The end used to follow
  // only a reader already at it (`stick`), so a message sent while reading older turns went in
  // below the fold and the chat stayed where it was, with nothing on screen to say it had gone.
  // The send puts the reader back at the end, and the jump above and the size watch below then
  // keep them there when the message lands, a moment later, from the transcript's next read or
  // as a queued bubble. The chat's own box scrolls; the window never does (viewport.js).
  useEffect(() => { const n = ref.current; if (!sent || !n) return; stick.current = true; toEnd(n); }, [sent]);
  // A CHAT AT ITS END STAYS AT ITS END. It jumped there when a message arrived, and its end moves
  // without one: the box shrinks when a permission card or a keyboard comes up, and a message grows
  // when its font lands. Under a permission card at 390x844 it sat 29 px short as opened, and the
  // newest message's last line lay under the Assistant button, the room left for that button being
  // at the very end. So the box and every row in it are watched, and while the reader is at the end
  // (`stick`) a change of size takes it back there. Not a tools row, which grows because the reader
  // opened it, and not while older messages land above (`anchor`).
  //   `stick` is the READER's: the browser sends the scroll event for a jump the chat made itself a
  // frame later, measured against whatever the box is by then, and a card drawn in that frame read
  // as the reader leaving the end, 415 px up, after which nothing took the chat back. A scroll that
  // lands where the chat put it (`ours`) leaves `stick` as it was.
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const seen = new WeakSet();
    const hold = () => {
      if (anchor.current) return;
      if (stick.current) { toEnd(box); return; }
      // Late header metadata or a row's font can move the message the reader
      // scrolled to without firing a scroll event. Keep that message on screen.
      const a = reader.current;
      if (a && box.contains(a.node)) {
        const d = a.node.getBoundingClientRect().top - a.top;
        if (Math.abs(d) > 0.5) { box.scrollTop += d; ours.current = box.scrollTop; a.scroll = box.scrollTop; }
      }
      stirred();
    };
    const ro = new ResizeObserver(hold);
    const watch = () => { for (const c of [box, ...box.children]) if (!seen.has(c) && c.tagName !== 'DETAILS') { seen.add(c); ro.observe(c); } };
    watch();
    // A row that goes changes the size of nothing that is watched, and can still move a card.
    const mo = new MutationObserver(() => { watch(); if (around.current.cards.size) hold(); });
    mo.observe(box, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);
  const measure = () => {
    const box = ref.current; if (!box) return;
    const top = box.getBoundingClientRect().top;
    const n = [...box.children].find(c => c.dataset.k && c.getBoundingClientRect().bottom > top);
    anchor.current = n ? { k: n.dataset.k, top: n.getBoundingClientRect().top } : null;
  };
  const held = () => { const box = ref.current, a = anchor.current; return a && box ? [...box.children].find(c => c.dataset.k === a.k) : null; };
  useLayoutEffect(() => {
    const box = ref.current, a = anchor.current;
    if (a && box) {
      const n = held();
      const d = n ? n.getBoundingClientRect().top - a.top : 0;
      if (d) box.scrollTop += d;
      if (!older.busy) anchor.current = null;
    }
    if (box && page.next_before && !older.busy && !older.err && box.scrollHeight <= box.clientHeight + 1) onOlder();
  });
  const nearTop = (box) => {
    const n = held(); if (n) anchor.current.top = n.getBoundingClientRect().top;
    if (!page.next_before || older.busy || older.err) return;
    if (box.scrollHeight <= box.clientHeight || box.scrollTop > OLDER_NEAR_PX) return;
    measure(); onOlder();
  };
  const down = (e) => { swipe.current = e.pointerType !== 'mouse' && e.clientX > EDGE ? { x: e.clientX, y: e.clientY } : null; };
  const up = (e) => {
    const s0 = swipe.current; swipe.current = null;
    if (!s0 || !onStep) return;
    const dx = e.clientX - s0.x, dy = e.clientY - s0.y;
    if (Math.abs(dx) < SWIPE_NEXT || Math.abs(dx) <= Math.abs(dy) * 2) return;
    onStep(dx < 0 ? 1 : -1);
  };
  return (
    <Around.Provider value={around.current}>
    <div class="chat" ref={ref} data-keep-scroll="chat" onClick={dropKeyboard} onPointerDown={down} onPointerUp={up} onPointerCancel={() => { swipe.current = null; }}
         onScroll={(e) => {
           const n = e.currentTarget;
           if (Math.abs(n.scrollTop - ours.current) > 1) {
             ours.current = -1; stick.current = n.scrollHeight - n.scrollTop - n.clientHeight < 60;
             // A queued scroll event can arrive after layout moved the box.
             // If the offset did not change, it is still the same reading spot.
             if (stick.current || !reader.current || Math.abs(n.scrollTop - reader.current.scroll) > 1) rememberReader(n);
           }
           nearTop(n);
           stirred();
         }}>
      {/* The reply arrow a swiped message leaves behind it (the swipe, above). First, so every row
          is drawn over it; placed and shown only while a finger is swiping. */}
      {onReply ? <span class="reply-cue" ref={swiped} aria-hidden="true"><Icon name="reply" size={24} /></span> : null}
      {page.next_before
        ? (older.busy ? <p class="older muted center" role="status">{t('chat.olderLoading')}</p>
          : older.err ? <div class="older center"><span class="muted">{t('chat.olderFailed', { why: older.err })}</span>
                          <button class="link" onClick={() => { measure(); onRetryOlder(); }}>{t('sess.older')}</button></div>
          : null)
        : msgs.length || prelude || simple ? <p class="start muted center">{t('chat.start')}</p> : null}
      {/* What was said before this conversation began (a ghost's introduction), at its very top:
          drawn only once every older page is in, so it is never above a page still to load. */}
      {page.next_before ? null : prelude}
      {/* A ghost's chat with nothing in it yet is a conversation not started, not a "session". */}
      {!msgs.length && !waiting.length && !loading && !prelude && !extra.length && !simple ? <p class="muted center">{t('sess.noMsgs')}</p> : null}
      {/* ONE LIST, so a key can move within it: Preact matches keys inside one array only, and
          the server's copy of a message comes in among the rows while the message it replaces
          stood at the end. Three arrays would redraw it. */}
      {[...items.map(({ k, m, card }) => {
        if (card) {
          // A card arriving carries the arrival to its own row (Said `enter`); a line of the chat's
          // own (a skill learned) takes the class as an event does.
          const a = arrival(`card:${card.key}`), n = card.node;
          const node = !a ? n : typeof n.type === 'string'
            ? cloneElement(n, { class: `${n.props.class || ''} enter`, style: { '--i': a.i } })
            : cloneElement(n, { enter: a.i });
          return [<Fragment key={`card:${card.key}`}>{node}</Fragment>];
        }
        if (events.has(k)) return [<p key={k} data-k={k} class={`start event muted center${arrival(k) ? ' enter' : ''}`} style={arrival(k) ? { '--i': arrival(k).i } : undefined}>{events.get(k)}</p>];
        if (m.role === 'tools') {
          const tools = m.tools || [];
          const names = [...new Set(tools.map(x => x.name))];
          return (
            <details key={k} data-k={k} class={`tools${arrival(k) ? ' enter' : ''}`} style={arrival(k) ? { '--i': arrival(k).i } : undefined}>
              <summary><Icon name="gear" /> {t('sess.actions', { n: tools.length })} · {names.slice(0, 4).join(', ')}{names.length > 4 ? '…' : ''}<span class="when">{sinceTs(m.ts)}</span></summary>
              <ul>{tools.map((x, j) => <li key={j}><b>{x.name}</b> <span>{x.detail}</span></li>)}</ul>
            </details>
          );
        }
        const steps = stepsAt.get(k);
        const row = (
          <div key={keyOf(k)} data-k={keyOf(k)} class={`msg ${m.role === 'user' ? 'me' : 'ai'}${enterOf(k) || (arrival(k) ? ' enter' : '')}`}
               style={arrival(k) ? { '--i': arrival(k).i } : undefined}>
            <div class="who">
              {m.role === 'user'
                ? <>{author(m) || (speaker ? t('sess.you') : t('sess.instruction'))}{wasNote(keyOf(k)) ? noteMark() : null}</>
                : speaker || 'Claude'}
              <span class="when">{sinceTs(m.ts)}</span>
              {/* In the header row the answer already has, so it adds no row; not on a turn still
                  being worked on, whose steps are the live line's until it is over. */}
              {steps && onSteps && !(steps.open && liveTurn)
                ? <button type="button" class="steps-link" aria-label={t('steps.see', { n: steps.n })}
                          onClick={() => onSteps(steps)}>{t('steps.count', { n: steps.n })}</button> : null}
              {simple ? null : <ReadBtn on={reading === `${scope}:${k}`} onClick={() => toggleRead(`${scope}:${k}`, m.role === 'user' ? shownText(parseReply(m.text)?.body ?? m.text) : m.text)} />}
              {replyBtn(keyOf(k))}
            </div>
            <div class="bubble">{m.role === 'user' ? ownWords(m.text, `plain${wasNote(keyOf(k)) ? ' note-words' : ''}`, onView, onReply ? quoteAt(posOf.get(k)) : null) : <Markdown text={m.text} />}</div>
          </div>
        );
        return [row];
      }).flat(),
      ...pend.map((q, i) => {
        return (
          <div key={alias.get(queueKey(q)) || `q${i}`} class="msg me pending">
            <div class="who">{t('sess.queuedMsg')}{simple ? null : <span class="read-btn hold" aria-hidden="true"><Icon name="play" /></span>}</div>
            <div class="bubble">{ownWords(q.text, 'plain', onView, rx ? rx.quote : null)}</div>
          </div>
        );
      }),
      ...waiting.map(it => mine(it, who, onRetry, onView, !simple, rx))]}
      <Thinking ship={ship} line={line} onGone={() => setShip(v => v === 'leaving' ? 'off' : v)} />
    </div>
    </Around.Provider>
  );
}

const NO_PAGE = { messages: [] };
const STATE_KEY = { listening: 'chat.speakListening', hearing: 'chat.speakHearing', sending: 'chat.speakSending', waiting: 'chat.speakWaiting', speaking: 'chat.speakReading' };
const hhmm = (at) => new Date(at * 1000).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const localInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

// ── DETAILS: what this session left listening, running or booted ─────────────
// lib/ports.mjs's last scan, narrowed to this one session by the daemon (/api/ports). READ ONCE
// WHEN THE SHEET OPENS, NEVER POLLED: the scan is a dozen processes and the governor already redoes
// it every five minutes. Every row says HOW it was tied to the session, because that is what makes
// it believable: a port is this session's only if a parent process, a working directory, a compose
// label, a mount or a process naming the device says so.
//   THE PHONE GETS NO CONTROL HERE. `can_refresh` and `can_stop` are the daemon saying this is the
// owner's own browser on this machine, the one place a scan may be started or a thing stopped
// from (and never a stop in a work-profile project). A stop is ONE row, through a modal that names
// it; "Force stop" exists only after a TERM left that process running, behind a second modal of
// its own. Nothing on a card says any of this: the line at the top is the flag, and it is shown
// only here and in fleet-ports.
//   THE FLAG SPEAKS IN THE CHIP'S WORD. The scan's own state word ("done") sat under a header
// whose chip said "Ready" for the same session — two names for one moment, side by side. So the
// scan says WHETHER to flag (the session is not running a turn), and the header's status says
// what to call it. A chip that says the session is busy again means the scan is older than that,
// and a leftover flag on a working session would be the stale half talking.
export const IDLE_STATES = ['done', 'asleep', 'parked', 'lost', 'exited', 'stopped'];
const BUSY_CHIP = new Set(['working', 'need-you', 'starting']);
export function detailsFlag(state, items, status) {
  if (!IDLE_STATES.includes(state) || !items?.length || BUSY_CHIP.has(status)) return '';
  const ports = [...new Set(items.flatMap(i => i.kind === 'listen' ? [i.port] : i.kind === 'container' ? (i.ports || []).map(p => p.host) : []))].sort((a, b) => a - b);
  const nc = items.filter(i => i.kind === 'container').length, ns = items.filter(i => i.kind === 'simulator').length;
  const bits = [];
  if (ports.length) bits.push(t('details.flagListen', { ports: ports.map(p => ':' + p).join(', ') }));
  if (nc) bits.push(t(nc === 1 ? 'details.flagContainer' : 'details.flagContainers', { n: nc }));
  if (ns) bits.push(t(ns === 1 ? 'details.flagSimulator' : 'details.flagSimulators', { n: ns }));
  return `${STATUS[status]?.label || t(`details.state.${state}`)} — ${bits.join(', ')}`;
}
// What Details sends back to stop a row: the identity it SHOWED, so the daemon stops the
// process that was confirmed or refuses — never whatever holds that port now.
const wantOf = (it) => it.kind === 'listen' ? { kind: 'listen', port: it.port, pid: it.pid, start: it.start, cmd: it.cmd }
  : it.kind === 'container' ? { kind: 'container', id: it.id } : { kind: 'simulator', udid: it.udid };
const rowKey = (it) => `${it.kind}:${it.port || it.id || it.udid}:${it.pid || ''}`;
const rowName = (it) => it.kind === 'listen' ? `:${it.port} ${it.name || ''} (pid ${it.pid})`.replace('  ', ' ') : it.name || it.id;
function howWords(tie) {
  const at = tie.path ? tie.path.replace(/^\/(?:Users|home)\/[^/]+/, '~') : '';
  if (tie.how === 'parent') return t('details.how.parent', { chain: (tie.chain || []).join(' ← ') });
  if (tie.how === 'cwd') return t('details.how.cwd', { path: at });
  if (tie.how === 'label') return t('details.how.label', { path: at });
  if (tie.how === 'mount') return t('details.how.mount', { path: at });
  if (tie.how === 'argv') return t('details.how.argv', { pid: tie.pid });
  return '';
}
function DetailsModal({ project, name, status, onClose }) {
  const fleet = useFleet();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);       // { it, kill } — the row a modal is asking about
  const [left, setLeft] = useState({});       // rowKey -> the text of a TERM that left it running
  const load = async () => {
    try { setData(await fleet.ports(project, name)); setErr(''); }
    catch (e) { setErr(String(e?.message || e)); }
  };
  useEffect(() => { load(); }, [project, name]);
  const refresh = async () => {
    setBusy(true);
    try { await fleet.portsRefresh(project); await load(); }
    catch (e) { toast(String(e?.message || e), 'bad'); }
    finally { setBusy(false); }
  };
  const stopOne = async ({ it, kill }) => {
    try {
      const r = await fleet.portsStop(project, name, wantOf(it), kill);
      if (r.result === 'still-running' && !kill) setLeft(l => ({ ...l, [rowKey(it)]: r.text }));
      else setLeft(l => { const n = { ...l }; delete n[rowKey(it)]; return n; });
      toast(r.text, r.result === 'stopped' ? 'ok' : 'bad');
    } catch (e) { toast(String(e?.message || e), 'bad'); }
    await load();
  };
  const items = data?.items || [];
  const canStop = data?.can_stop === true && !!fleet.portsStop;
  const flag = data ? detailsFlag(data.state, items, status) : '';
  const groups = [['listen', 'details.listening'], ['container', 'details.containers'], ['simulator', 'details.simulators']]
    .map(([kind, head]) => [head, items.filter(i => i.kind === kind)]).filter(([, list]) => list.length);
  const age = data?.at ? Date.now() / 1000 - data.at : null;
  // The confirm is the sheet's SIBLING, not its child, so the sheet's Tab trap does not walk into
  // it; and while it is open the sheet ignores its own Esc, which would otherwise close both.
  const keep = () => {};
  return (<>
    <Modal sheet wide title={t('details.title', { name })} onClose={ask ? keep : onClose}>
      <div class="modal-body stack details">
        {flag ? <p class="details-flag" role="status"><Icon name="warning" /> {flag}</p> : null}
        {err ? <p class="bad small">{err}</p>
          : !data ? <p class="muted">{t('common.loading')}</p>
          : !data.at ? <p class="muted">{t('details.never')}</p>
          : !items.length ? <p class="muted">{t('details.empty')}</p>
          : groups.map(([head, list]) => (
            <section key={head} class="details-group">
              <h3>{t(head)}</h3>
              <ul>
                {list.map(it => (
                  <li key={`${it.kind}:${it.port || it.id || it.udid}:${it.pid || ''}`}>
                    <div class="details-what">
                      {it.kind === 'listen' ? <><b>:{it.port}</b> <span>{it.name || '?'}</span> <span class="muted small">pid {it.pid}</span></>
                        : it.kind === 'container' ? <><b>{it.name || it.id}</b> <span class="muted small">{it.image}</span>{(it.ports || []).map(p => <span key={`${p.host}${p.to}`} class="muted small"> :{p.host}→{p.to}</span>)}</>
                        : <><b>{it.name}</b> <span class="muted small">{it.runtime}</span></>}
                    </div>
                    <div class="details-how muted small">{howWords(it.tie)}</div>
                    {it.kind === 'listen' && it.cmd ? <code class="details-cmd small">{it.cmd}</code> : null}
                    {canStop && left[rowKey(it)] ? <p class="details-left small" role="status">{t('details.stillRunning')}</p> : null}
                    {canStop ? <div class="details-stop">
                      {left[rowKey(it)] && it.kind === 'listen'
                        ? <Btn kind="danger sm" onClick={() => setAsk({ it, kill: true })}>{t('details.force')}</Btn>
                        : <Btn kind="ghost sm" icon="stop" onClick={() => setAsk({ it, kill: false })}>{t('details.stop')}</Btn>}
                    </div> : null}
                  </li>))}
              </ul>
            </section>))}
        <footer>
          <span class="muted small">{data?.at ? (age < 60 ? t('details.scannedNow') : t('details.scanned', { ago: ago(age) })) : ''}</span>
          {data?.can_refresh && fleet.portsRefresh
            ? <Btn kind="ghost sm" disabled={busy} onClick={refresh} icon="refresh">{t('details.refresh')}</Btn> : null}
        </footer>
      </div>
    </Modal>
    {ask ? <Confirm danger
        title={t(ask.kill ? 'details.forceTitle' : 'details.stopTitle', { what: rowName(ask.it) })}
        body={ask.kill ? t('details.forceBody', { pid: ask.it.pid })
          : t(ask.it.kind === 'listen' ? 'details.stopBodyListen' : ask.it.kind === 'container' ? 'details.stopBodyContainer' : 'details.stopBodySimulator',
              { pid: ask.it.pid, id: ask.it.id, udid: ask.it.udid, name })}
        action={t(ask.kill ? 'details.forceGo' : 'details.stopGo')}
        onYes={() => stopOne(ask)} onClose={() => setAsk(null)} /> : null}
  </>);
}

function ScheduleModal({ name, onClose, onSave }) {
  const [msg, setMsg] = useState(() => t('sched.default'));
  const [when, setWhen] = useState(() => localInput(new Date(Date.now() + 3600e3)));
  const [busy, setBusy] = useState(false);
  const quick = [
    [t('sched.in30'), () => Date.now() + 30 * 60e3],
    [t('sched.in1h'), () => Date.now() + 3600e3],
    [t('sched.in3h'), () => Date.now() + 3 * 3600e3],
    [t('sched.tomorrow'), () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); }],
  ];
  const save = async (ms) => { setBusy(true); try { await onSave(Math.floor(ms / 1000), msg.trim() || t('sched.default')); onClose(); } finally { setBusy(false); } };
  return (
    <Modal title={t('sched.title', { name })} onClose={onClose}>
      <div class="stack modal-body">
        <p class="muted">{t('sched.why')}</p>
        <label class="field"><span>{t('sched.message')}</span><textarea rows={3} value={msg} onInput={(e) => setMsg(e.currentTarget.value)} /></label>
        <div class="quick">{quick.map(([l, f]) => <Btn key={l} kind="ghost" disabled={busy} onClick={() => save(f())}>{l}</Btn>)}</div>
        <label class="field"><span>{t('sched.exact')}</span><input type="datetime-local" value={when} onInput={(e) => setWhen(e.currentTarget.value)} /></label>
        <footer><Btn onClick={onClose}>{t('common.cancel')}</Btn><Btn kind="primary" disabled={busy || !when} onClick={() => save(new Date(when).getTime())}>{t('sched.go')}</Btn></footer>
      </div>
    </Modal>
  );
}

// One of the state's controls in the header (Interrupt, Pause, Wake, Reopen, Resume, Start). Its
// word is a span of its own, so a phone can draw the button as its icon alone (ui.css) while the
// word stays its name: what a screen reader says and what a test or a search of the page finds.
function Act({ kind = '', icon, word, title, ...rest }) {
  return <Btn kind={`ghost sm act ${kind}`} icon={icon} title={title || word} {...rest}><span class="act-word">{word}</span></Btn>;
}

// Slots (adapter.jsx): `ownerPicker({ project, name, owner, onChanged })` beside the session's
// tools, and `presence(here)` under the header, where `here` is the pane's list of who else has
// it open. The adapter's optional `presence(project, session, typing)` is told every 5 s.
//
// `embedded`: the session is a column inside another page (a stack, stacks.jsx), under a header
// that already names it and links to it. Its own back link and title would say both again, so they
// are left out; its state, branch and tools stay.
//
// `quiet`: a column that does not have the focus. A STACK IS SEVERAL OF THESE READING AT ONCE, and
// the daemon allows one device 240 reads a minute. A focused session reads its transcript every
// 2 s while an answer is owed and its pane every 2.5 s, up to 54 a minute; four of those is most of
// the budget, and the old phone client was told by a burst of 429s what that costs: replies that
// did not land until the chat was reopened. So a quiet column reads its transcript at the idle
// pace and its pane every 15 s, 16 a minute, and the focused one reads as a session does. A stack
// of twelve fits. The pane read keeps its last answer between reads, so nothing flickers.
export const QUIET_PANE_MS = 15000;
// `waiting` is the parent saying its read of the cards has not answered yet, which is not the
// same as a session with no card: the first is drawn as the header's shape (below), the second
// as "No data", which is a finding and was being shown for the length of every load.
// `keepName`: the session's name belongs to something else (a ghost's folder and metadata,
// ghosts.jsx), so it is not renamed here, and its folder is not removed with it; Stop stays.
// THE PLACEHOLDER FITS ITS BOX. A phone's composer has three buttons beside it, and at 393 wide
// "Write to Steady Heron…" was cut mid-name; "Escríbele a …" is longer still, and a name can be
// any length. So no one wording is right: of the ones offered, longest first, the first that fits
// on one line is shown, and the last ("Message") is short enough for any box. Measured with the
// box's own font, again when the box changes width and when the web font arrives.
//   From the longhands, not `font`: the composer sets font-feature-settings (ui.css), which the
// shorthand cannot say, so getComputedStyle gives it as "" and a canvas handed "" keeps its own
// 10px sans-serif. The test that measured that way read "Write to Steady Heron…" as 158px in a box
// of 169 when at the box's real 16px Inter it is 180.
function useFitted(ref, options) {
  const [n, setN] = useState(0);
  const key = options.join('\x1f');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof getComputedStyle !== 'function') return undefined;
    const ctx = document.createElement('canvas').getContext?.('2d');
    if (!ctx) return undefined;
    let live = true;
    const fit = () => {
      if (!live) return;
      const cs = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      if (!(room > 0)) return;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
      const i = options.findIndex(o => ctx.measureText(o).width <= room);
      setN(i < 0 ? options.length - 1 : i);
    };
    fit();
    document.fonts?.ready?.then(fit);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    ro?.observe(el);
    return () => { live = false; ro?.disconnect(); };
  }, [key]);
  return options[Math.min(n, options.length - 1)];
}

export function SessionView({ project, name, card, waiting = false, onChanged, onGone, onStep = null, tool: routeTool = null, embedded = false, quiet = false, startLead = null, keepName = false, speaker = null, simple = false, answerOn = null, prelude = null, cards = null, hideMsg = null, eventOf = null, openAt = null, onOpened = null }) {
  const fleet = useFleet();
  const ownerPicker = useSlot('ownerPicker'), presence = useSlot('presence');
  const [tab, setTab] = useState('chat');
  const [localTool, setLocalTool] = useState(null);
  const tool = embedded ? localTool : routeTool;
  // From a Terminal or Editor tab (a route of its own) the session's two tabs go back to its page.
  const pick = (x) => { setTab(x); if (embedded) setLocalTool(null); else if (tool) fleet.go(`/p/${encodeURIComponent(project)}/s/${encodeURIComponent(name)}`); };
  // The box is this session's draft (drafts.js): its words and files are back when the session is
  // opened again, after a reload and after a relaunch, until a send of them succeeds. The view is
  // mounted per session (keyed by its parent), so the draft is read once, here.
  const dkey = draftKey(project, name);
  const [draft, setDraftState] = useState(() => draftText(dkey));
  const setDraft = (v) => { setDraftState(v); keepDraft(dkey, v); };
  const [lost, setLost] = useState(() => lostFiles(dkey));
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [rename, setRename] = useState(null);
  const [menu, setMenu] = useState(false);
  // What this server does at all (adapter.jsx `can`): a verb it refuses by name is not offered,
  // rather than offered and refused on every tap.
  const can = (verb) => (typeof fleet.can === 'function' ? fleet.can(verb) : true);
  // Stop, rename and pause wait for the CARD, not just for "not the lead": a deep link draws this
  // screen before the grid answers, and `!card?.lead` read the lead as a worker for that second —
  // measured, the lead's menu offered "Stop session…" until its card arrived.
  // More is a layer like every picker and popover: Esc closes it and puts the focus back on its
  // button, a press outside closes it. It used to close only when the mouse left it, so on a
  // touch screen it stayed open until one of its actions was chosen, and Esc did nothing.
  const menuWrap = useRef(null);
  useLayer(menu, (n) => menuWrap.current?.contains(n), (focus) => {
    setMenu(false);
    if (focus) menuWrap.current?.querySelector('.btn')?.focus({ preventScroll: true });
  });
  const [labelEdit, setLabelEdit] = useState(null);
  const [schedOpen, setSchedOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [files, setFilesState] = useState(() => draftFiles(dkey));   // {id, name, size, state: 'up'|'ok'|'err', path, preview, why}
  // An upload answers seconds after it was picked, perhaps once the person has moved on: it lands in
  // THIS session's draft, and on the screen only while the screen is still this session's.
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const setFiles = (fn) => {
    const next = fn(draftFiles(dkey));
    keepDraft(dkey, draftText(dkey), next);
    if (mounted.current) setFilesState(next);
  };
  const root = useRef(null);
  // Pictures this browser cannot draw (HEIC outside Safari) are the file tile, not a broken image.
  const [undrawn, setUndrawn] = useState(() => new Set());
  const [failed, setFailed] = useState(null);
  const sources = useRef(new Map());
  const picker = useRef(null);
  const typing = useRef(!!draft);
  const composer = useRef(null);
  // The hint names dragging a file and ⏎ only where a mouse is, which is where ⏎ sends (keys.js):
  // on a phone it wrapped to three lines in the two-line box, the last one cut. Where a mouse is,
  // that whole hint stays whatever the width, because it is the one place that says ⏎ sends
  // (phone-fit holds it); fitted, a narrow window traded it for the short one. The fitting is
  // for the wordings without it: a touch screen's, and a chat inside another page.
  const who = { name: speaker || name };
  const hint = useFitted(composer, embedded || !finePointer() ? [t('sess.writeToShort', who), t('sess.writeMin')] : [t('sess.writeTo', who)]);
  // WHERE THE CARET WAS, kept past the box losing focus: the photo picker takes the focus and iOS
  // gives it back with the caret at the start of the words. `held` is what was true at the press of
  // the attach button; `put` is a caret to set once the new words are drawn.
  const sel = useRef(null);
  const attachFrom = useRef(null);
  const putCaret = useRef(null);
  const [viewing, setViewing] = useState(null);
  const [stepsOpen, setStepsOpen] = useState(null);   // one answer's steps (StepsSheet)
  // THE MESSAGE BEING ANSWERED (reply.js): picked in the chat, shown over the box, written in front
  // of the next message sent and cleared by it. Picking another replaces it; ✕ and Esc let it go.
  // The caret goes to the box, as a chat app's does, so the answer can be typed at once.
  const [reply, setReply] = useState(null);
  const replyId = useRef(`reply-${Math.random().toString(36).slice(2, 8)}`).current;
  const pickReply = (m, k, who) => {
    setReply({ ...replyTo(m, k), name: who });
    composer.current?.focus({ preventScroll: true });
  };
  // A reply belongs to its chat: a view handed another session lets it go.
  useEffect(() => () => setReply(null), [dkey]);
  useEffect(() => {
    if (!reply) return undefined;
    // Esc anywhere but another field or an open layer: a list (select.jsx) and a sheet or dialog
    // (ui.jsx Modal) take their own Esc, and one drawn over the composer hides the reply it would drop.
    const key = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !onTop(composer.current)) return;
      if (e.target !== composer.current && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
      e.preventDefault(); setReply(null);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [!!reply]);
  const noteSel = () => { const n = composer.current; if (n) sel.current = [n.selectionStart, n.selectionEnd]; };
  const caretNow = () => {
    const n = composer.current;
    const focused = !!n && document.activeElement === n;
    return { at: focused || sel.current ? (focused ? [n.selectionStart, n.selectionEnd] : sel.current) : null, focused };
  };
  useLayoutEffect(() => {
    const p = putCaret.current, n = composer.current;
    if (!p || !n) return;
    putCaret.current = null;
    // Only a box that is to be focused: setting a selection on one that is not focuses it on iOS.
    if (!p.focus) return;
    n.focus({ preventScroll: true });
    n.setSelectionRange(p.at, p.at);
  }, [draft]);
  // ON A PHONE THE BOX IS AS TALL AS WHAT IS TYPED IN IT: one line at rest, the buttons' height
  // (ui.css), and a line more for each line typed, up to its cap, after which it scrolls. Sized from
  // the draft and nothing else, so a message that arrives or a card that lands never moves it, and
  // a send that empties it puts it back on one line. Before paint (a layout effect), so a draft
  // brought back from an earlier visit opens at its height instead of growing into it. The desk
  // keeps its two rows and does not grow.
  useLayoutEffect(() => {
    const n = composer.current;
    const fit = () => {
      if (!n) return;
      n.style.height = '';
      if (!matchMedia('(max-width: 900px)').matches) return;
      const cs = getComputedStyle(n);
      const need = n.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
      if (need > n.offsetHeight + 0.5) n.style.height = `${need}px`;
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, [draft, tool]);   // a tool tab unmounts the composer; back on the chat, the draft is fitted again
  const lastComposerKey = useRef(-Infinity);
  const typingPause = useRef(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [composerRecent, setComposerRecent] = useState(false);
  const composerKey = () => {
    lastComposerKey.current = performance.now();
    setComposerRecent(true);
    clearTimeout(typingPause.current);
    typingPause.current = setTimeout(() => setComposerRecent(false), 2000);
  };
  useEffect(() => () => clearTimeout(typingPause.current), []);

  // The transcript on its own poll (transcript.js), LIVE while an answer is owed: the session
  // working, or a message sent in the last two minutes.
  const sentAt = useRef(0);
  // How many messages this screen has sent: each one takes the chat to its end (Chat's `sent`).
  const [sends, setSends] = useState(0);
  // The messages being sent (outbox.js), drawn again whenever that list changes.
  const [, outboxTick] = useState(0);
  useEffect(() => onOutbox(() => outboxTick(n => n + 1)), []);
  const statusNow = useRef('unknown');
  // A SHIP WAITING FOR ITS ANSWER IS AN ANSWER OWED. The chat read at the idle pace (5 s) from the
  // moment the turn was read as over, while the ship waits 4 s for the answer: an answer that missed
  // the one read already due came 5 s later, with the ship long gone, which is the very jump the
  // ship waits to prevent (measured: answer at +7 s, the ship gone at +4.2 s). So the pace stays live
  // for as long as the ship can wait.
  const turnOver = useRef(0);
  const quietRef = useRef(quiet); quietRef.current = quiet;
  const tr = useTranscript(fleet, project, name, () => !quietRef.current &&
    (statusNow.current === 'working' || statusNow.current === 'starting' || Date.now() - sentAt.current < 120000
      || Date.now() - turnOver.current < SHIP_WAIT_MS));
  const lastPane = useRef({ at: 0, data: null });
  const pane = usePoll(async () => {
    const was = lastPane.current;
    if (quietRef.current && was.data && Date.now() - was.at < QUIET_PANE_MS) return was.data;
    const data = await fleet.pane(project, name);
    lastPane.current = { at: Date.now(), data };
    return data;
  }, 2500, [project, name]);
  useEffect(() => {
    if (!fleet.presence) return undefined;
    const iv = setInterval(() => { if (!document.hidden) fleet.presence(project, name, typing.current).catch(() => {}); }, 5000);
    return () => clearInterval(iv);
  }, [project, name]);

  const st = card ? statusOf(card) : (tr.page?.status || 'unknown');
  const inTurn = (x) => x === 'working' || x === 'starting';
  if (inTurn(statusNow.current) && !inTurn(st)) turnOver.current = Date.now();
  statusNow.current = st;
  // THE HEADER IS A SHAPE UNTIL THE CARD LANDS, its controls included. With no card the state
  // above is the conversation's own read, which can land first: a working session then drew
  // Interrupt beside the controls' shape, and when the card came the shape went and Interrupt
  // slid 82 px back along the row (two loads in six, at either width).
  const shaped = waiting && !card;
  const owner = card?.owner || tr.page?.owner || null;
  const prompt = pane.data?.prompt || null;
  const available = !quiet && !confirm && rename == null && labelEdit == null && !schedOpen && !detailsOpen;
  // A request waits for a pause in an active sentence. The draft stays in its original box
  // until then; Enter explicitly opens the request rather than sending that sentence.
  const held = !!prompt && composerFocused && composerRecent;
  const request = useRequest(`session:${project}/${name}`, pane.data ? (prompt?.fingerprint || null) : undefined, available && !held);
  const wait = useStill(request.open ? prompt.fingerprint : null);
  const showRequest = () => { clearTimeout(typingPause.current); setComposerRecent(false); request.show(); };
  const quota = useRequest(`quota:${project}/${name}`, card ? (st === 'limit' ? String(card.limit_at || 'limit') : null) : undefined, available && !prompt);
  // `answerOn`: the machine Claude's own question is answered on, when it is not this one (ghosts.jsx). An answer to it
  // crosses for no project, and the sheet offered one all the same, refused it and said to try again in a moment.
  const canAnswer = !answerOn && (!fleet.canAnswer || fleet.canAnswer(project));
  const [typedAnswer, setTypedAnswer] = useState('');
  // Why the last answer did not go in (refused, below): kept for the prompt it was about only.
  const [answerSaid, setAnswerSaid] = useState('');
  useEffect(() => { setTypedAnswer(''); setAnswerSaid(''); }, [prompt?.fingerprint]);
  const answering = useRef(false);

  // A wake that failed, whether it was Wake or a send that had to wake it first (fleet-send wakes
  // an asleep session before it types, and refuses when the wake does), says why in the wake's
  // own sheet (wake.jsx); everything else that is refused keeps its line.
  const wk = useWake();
  const refresh = () => { onChanged(); tr.reload(); pane.reload(); };
  const act = async (tool, args = {}, opts = {}) => {
    setBusy(true);
    try {
      const r = await fleet.act(tool, { project, session: name, ...args }, opts);
      if (r.queued === 'question') toast(t('sess.queuedQ'), '');
      else if (r.queued) toast(t('sess.queuedTurn'), '');
      else if (r.into) toast(t('sess.intoTurn'), '');
      refresh();
      return r;
    } catch (e) { refused(tool, e); return null; } finally { setBusy(false); }
  };
  const refused = (tool, e) => {
    if (e.body?.changed) { toast(t('sess.changed'), 'bad'); pane.reload(); }
    else if (tool === 'fleet_wake' || ASLEEP_FAILED.test(e.message)) wk.fail(project, name, e.message, refresh);
    // AN ANSWER THAT DID NOT GO IN is said in the page's words, in the card it was given in
    // (PromptCard `said`), and the answers are offered again (busy ends with this call).
    // fleet-answer's own sentence is about arrows, Enter and a session name, in English, under a
    // sheet that asked in Spanish; the server marks the cases worth telling apart: a menu that
    // did not move to the answer (`unmoved`), one the server itself refused, and for anything else that
    // nobody can tell whether it was taken (asked.js). The pane is read again, so the card shows what
    // Claude shows now.
    else if (tool === 'fleet_answer') { setAnswerSaid(t(answerWords(e))); pane.reload(); }
    else toast(e.message, 'bad');
  };
  // A SEND IS NOT A VERB THE SCREEN WAITS ON: no `busy`, so the next message can be typed and
  // sent while this one is still going. The message is in the outbox before the request leaves.
  const sender = (message, after) => async () => {
    try {
      const r = await fleet.act('fleet_send', { project, session: name, ...(after ? { prompt: message, after_turn: true } : { prompt: message }) }, {});
      if (r.queued === 'question') toast(t('sess.queuedQ'), '');
      else if (r.queued) toast(t('sess.queuedTurn'), '');
      else if (r.into) toast(t('sess.intoTurn'), '');
      sentAt.current = Date.now();
      refresh();
      return r;
    } catch (e) { refused('fleet_send', e); return null; }
  };
  const deliver = (message, after = false) => {
    const sent = post(dkey, { message, after, page: tr.page }, sender(message, after));
    sentAt.current = Date.now(); setSends(n => n + 1);
    return sent.done;
  };
  // AGAIN ONLY IF IT IS NOT THERE: "not sent" is also what a message says when it arrived and its answer was
  // lost. Looked for first (sent.js); a look that fails leaves it as it was, not sent, and says so. A voice
  // note with no words yet never left.
  const unlessThere = (run) => async (it) => {
    try { if (await arrivedAt(fleet, project, name, it.message, it)) { refresh(); return {}; } }
    catch (e) { toast(lookFailed(e), 'bad'); return null; }
    return run(it);
  };
  const resend = (id) => {
    const it = outbox(dkey).find(i => i.id === id);
    if (!it) return;
    const run = it.voice ? noteRun : sender(it.message, it.after);
    retry(dkey, id, tr.page, it.message ? unlessThere(run) : run);
  };
  // A VOICE NOTE: in the chat at once, heard by the machine, then sent as the words it heard — an
  // ordinary message, in its turn among the others (the outbox sends one at a time, in order). Its
  // sound is let go the moment its words are back. One the machine could not hear stays, with its
  // sound, as not sent; Retry hears it again.
  const noteRun = async (it) => {
    let text = it.message;
    if (!text) {
      const wav = noteAudio(it.id);
      if (!wav) return null;
      try { text = String(await hearNote(wav) || '').trim(); }
      catch (e) { if (!e.shown) toast(t('voice.transcribeFailed', { why: e.message }), 'bad'); return null; }
      forgetNoteAudio(it.id);
      if (!text) { discard(dkey, it.id); toast(t('chat.noteEmpty'), ''); return {}; }
      // A note that answers a message goes as a reply too, once there are words to put it in front of.
      text = withReply(it.reply, text);
      fill(dkey, it.id, text);
    }
    return sender(text, false)();
  };
  const sendNote = ({ wav, secs }) => {
    const sent = post(dkey, { message: '', voice: true, secs, page: tr.page, reply: reply ? { who: reply.who, quote: reply.quote } : null }, noteRun);
    keepNoteAudio(sent.id, wav);
    setReply(null);
    sentAt.current = Date.now(); setSends(n => n + 1);
  };
  const answer = async (text, noEnter) => {
    if (!canAnswer || answering.current || !prompt || !wait.take()) return;
    answering.current = true;
    setAnswerSaid('');
    try {
      const r = await act('fleet_answer', { text, no_enter: noEnter, expect: prompt.fingerprint });
      if (r) request.close();
    } finally { answering.current = false; }
  };
  // The dialog owns these keys; the app's normal desk shortcuts deliberately stop at a modal.
  const requestOpenedAt = useRef(Infinity);
  useLayoutEffect(() => {
    requestOpenedAt.current = request.open ? performance.now() : Infinity;
  }, [request.open, prompt?.fingerprint]);
  useLayoutEffect(() => {
    if (!request.open || !canAnswer || prompt?.typing || prompt?.signin) return;
    const key = (e) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229 || /^(INPUT|TEXTAREA)$/.test(e.target?.tagName) || e.target?.isContentEditable) return;
      // Focus may have just left a sentence containing a number. Neither typed-through keys
      // nor a held key may authorize a tool. What is left waits as a click does (`answer`).
      const now = performance.now();
      if (now - requestOpenedAt.current < 600 || now - lastComposerKey.current <= 1500) return;
      const o = prompt.options?.find(o => String(o.n) === e.key);
      if (o) { e.preventDefault(); answer(String(o.n), prompt.kind !== 'permission'); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [request.open, prompt, canAnswer]);
  // Speak mode and the play button on messages (chatvoice.js). Leaving the session stops whichever of them is
  // this session's, and only this session's: an embedded stack holds several of these at once.
  const scope = `${project}/${name}`;
  const speakMode = useSpeakMode({
    scope, page: tr.page, status: st,
    send: (text) => deliver(text),
  });
  const composerRow = useRef(null);
  const note = useVoiceNote({ row: composerRow, onSend: sendNote, voiceOn: speakMode.on, onVoiceOff: speakMode.toggle });
  useEffect(() => () => stopRead(scope), [scope]);
  // One upload, and again for "Try again". A picture the server may refuse by type is converted
  // here first when this browser can read it (attach-prep.js).
  const upload = async (id, f) => {
    const { file, converted } = await prepare(f);
    if (converted) {
      const again = URL.createObjectURL(file);
      setFiles(x => x.map(y => { if (y.id === id && y.preview) URL.revokeObjectURL(y.preview); return y.id === id ? { ...y, name: file.name, preview: again } : y; }));
      setUndrawn(u => { const n = new Set(u); n.delete(id); return n; });
    }
    fleet.attach(project, name, file)
      .then(r => { const p = draftFiles(dkey).find(y => y.id === id)?.preview; if (p) keepPreview(r.path, p); setFiles(x => x.map(y => y.id === id ? { ...y, state: 'ok', path: r.path, why: '' } : y)); })
      .catch(e => {
        const why = t(whyKey(e), { n: Math.round(fleet.attachMaxMb || 6) });
        setFiles(x => x.map(y => y.id === id ? { ...y, state: 'err', why, raw: String(e && e.message || '') } : y));
        toast(why, 'bad');
      });
  };
  // Each file goes up as soon as it is picked, so "Send" only sends the words that name them.
  function addFiles(list, from = caretNow()) {
    const picked = [...(list || [])].slice(0, Math.max(0, fleet.attachPerMessage - files.length));
    if (list?.length > picked.length) toast(t('sess.maxFiles', { n: fleet.attachPerMessage }), '');
    if (!picked.length) return;
    let text = draftText(dkey);
    let [start, end] = from.at || [text.length, text.length];
    start = Math.min(start, text.length); end = Math.min(Math.max(end, start), text.length);
    let num = nextNumber(text, draftFiles(dkey));
    for (const f of picked) {
      const id = Math.random().toString(36).slice(2);
      const image = f.type.startsWith('image/');
      const preview = image ? URL.createObjectURL(f) : null;
      const mark = markFor(num++, image);
      const put = insertMark(text, start, end, mark);
      text = put.text; start = end = put.caret;
      setFiles(x => [...x, { id, name: f.name || t('sess.pasted'), size: f.size, state: 'up', preview, mark }]);
      sources.current.set(id, f);
      upload(id, f);
    }
    sel.current = [start, end];
    putCaret.current = { at: start, focus: from.focused };
    typing.current = true;
    setDraft(text);
  }
  // The whole chat takes a drop, not only the composer (filedrop.js).
  useChatDrop(root, { onFiles: addFiles, text: () => t('sess.dropOver'), enabled: () => !tool });
  // A picture that went up is the chat's to draw (marks.js), so only one that did not is let go.
  const dropFile = (id) => {
    const f = draftFiles(dkey).find(y => y.id === id);
    if (!f) return;
    if (f.preview && f.state !== 'ok') URL.revokeObjectURL(f.preview);
    sources.current.delete(id);
    setFiles(x => x.filter(y => y.id !== id));
    const cut = removeMark(draftText(dkey), f.mark);
    if (cut.at < 0) return;
    const from = caretNow();
    if (from.at) {
      const move = (p) => (p <= cut.at ? p : Math.max(cut.at, p - cut.len));
      sel.current = [move(from.at[0]), move(from.at[1])];
      putCaret.current = { at: sel.current[1], focus: from.focused };
    }
    setDraft(cut.text);
  };
  const uploading = files.some(f => f.state === 'up');
  const ready = files.filter(f => f.state === 'ok');
  const sendOff = (!!prompt && !held) || st === 'limit' || busy || uploading || (!draft.trim() && !ready.length);
  const [sendMenu, setSendMenu] = useState(false);
  const hold = useRef({ timer: 0, fired: false, at: 0 });
  const openSendMenu = () => { hold.current.at = Date.now(); setSendMenu(true); };
  // the same press, arriving late on a browser that does not honour the cancelled touchend
  const sendMenuFresh = () => Date.now() - hold.current.at < 400;
  useEffect(() => () => clearTimeout(hold.current.timer), []);
  // after: the composer's "send after this turn" (the Send button held, or right-clicked). A plain
  // send to a working session goes INTO its turn (bin/fleet-send), so holding it is the choice.
  const sendDraft = (after = false) => {
    if (prompt) { showRequest(); return; }
    if (st === 'limit') return;
    if (uploading) return;
    // Each file's path where its marker stands (marks.js). It opens with "[", never with the "/"
    // that would read as a slash command.
    const typed = compose(draft, files);
    if (!typed) return;
    // A reply carries the message it answers in front of the words (reply.js), and is used up.
    const message = withReply(reply, typed);
    // The box empties and the message is in the chat now; from here the outbox holds the words.
    typing.current = false;
    deliver(message, after);
    for (const f of files) if (f.preview && f.state !== 'ok') URL.revokeObjectURL(f.preview);
    sel.current = null;
    sentDraft(dkey); setDraftState(''); setLost(0); setFilesState([]); setReply(null);
  };

  const stop = (reclaim) => setConfirm({
    title: reclaim ? t('sess.stopRmTitle') : t('sess.stopTitle'),
    action: reclaim ? t('sess.stopRm') : t('sess.stop'), danger: true,
    typed: reclaim ? name : null,
    body: reclaim
      ? <p>{t('sess.stopRmBody.a')}<b>{name}</b>{t('sess.stopRmBody.b')}</p>
      : <p>{t('sess.stopRmBody.a')}<b>{name}</b>{t('sess.stopBody.b')}</p>,
    onYes: async () => { const r = await act('fleet_stop', reclaim ? { reclaim: true } : {}, { confirm: true }); if (r) { toast(r.text?.split('\n')[0] || t('sess.stopped'), 'good'); onGone(); } },
  });

  const parked = st === 'parked';
  // Under way: the session says so, or a message of ours is on its way to it or has just been
  // taken and the card has not caught up. Never while it waits on the person.
  const pending = outbox(dkey);
  const thinking = !prompt && !['limit', 'asleep', 'lost', 'need-you'].includes(st)
    && (st === 'working' || st === 'starting' || pending.some(i => i.state === 'sending' || (i.state === 'sent' && Date.now() - i.at < 15000)));
  return (
    <section class="session" ref={root}>
      {/* `simple` (a ghost's chat): no header row at all. A ghost is not paused, has no More (its
          details are ports and processes, and removing one is in its Edit), and its state and its
          one control, Stop while it works, are in its own header (ghosts.jsx GhostChat), beside its
          name. The full app's screen for the same session keeps all of it. */}
      {simple ? null : <header class={`sess-head${embedded ? ' embedded' : ''}`}>
        {/* where the person came from, by name; opened by a link, the session's project */}
        {embedded ? null : <BackLink parent={`/p/${encodeURIComponent(project)}`} />}
        <div class="sess-title">
          {/* THE HEADER AT ITS FINAL SIZE BEFORE ITS CARD HAS LANDED. Its state, branch, PR and
              controls all come with the card, so the header used to be a name and "More", and
              grew a row when the card answered: 28 px at 390 wide, under which the tabs and the
              whole conversation went down. The same elements are drawn as shapes (ui.css
              .sk-ghost) where the real ones will stand. */}
          {embedded ? null : <span class="sess-name"><Ship state={shaped ? 'idle' : st} size={24} /><h1 title={name}>{name}</h1></span>}
          {/* ONE ROW, as a chat app's header is: back, ship, name, state, and the controls with
              More at the end. The branch, the PR, the label, the schedule, the agent and a pending
              switch are at the top of More (.menu-info). A stack's column (embedded) has no name
              of its own, so its line still holds them.
                The state's width is the card's to say ("Unfinished" is half as wide again as
              "Ready"), so nothing the header draws stands after it but the free space. */}
          <span class="sess-meta">
            {shaped ? <span class="sk sk-ghost-row" role="status" aria-label={t('common.loading')}>
              <span class="pill sk-ghost" aria-hidden="true">Working</span>
              {embedded ? <span class="branch sk-ghost" aria-hidden="true"><Icon name="branch" /> feat/a-branch-name</span> : null}
              {embedded ? <span class="tag pr sk-ghost" aria-hidden="true">PR 0000</span> : null}
            </span> : <StatusPill status={st} />}
            {embedded ? <>
              {card?.agent && card.agent !== 'claude' ? <span class="tag agent">{card.agent}</span> : null}
              {card?.switching ? <span class="tag agent switching" title={t('sess.switchingTo', { to: card.switching })}>→ {card.switching}…</span> : null}
              {card?.branch ? <span class="branch" title={card.branch}><Icon name="branch" /> {card.branch}</span> : null}
              {card?.pr ? <span class="tag pr">PR {card.pr}</span> : null}
              {card?.label ? (can('gfw_label')
                ? <button class="chip-label" title={t('sess.changeLabel')} onClick={() => setLabelEdit(card.label)}><Icon name="tag" /> {card.label}</button>
                : <span class="chip-label"><Icon name="tag" /> {card.label}</span>) : null}
              {card?.sched ? (
                <span class="chip-sched" title={t('sess.schedMsg', { msg: card.sched.msg || '' })}><Icon name="clock" /> {hhmm(card.sched.at)} · “{String(card.sched.msg || '').slice(0, 30)}”
                  {can('gfw_unschedule') ? <button aria-label={t('sess.unsched')} onClick={() => act('gfw_unschedule')}><Icon name="close" /></button> : null}</span>
              ) : null}
            </> : null}
          </span>
        </div>
        {/* MORE HAS A PLACE OF ITS OWN, at the row's end, and the state's controls fill the room
            before it (ui.css .sess-acts). They are a different set in every state (Interrupt and
            Pause while working, Wake asleep, Reopen lost, Resume parked, none for an idle lead),
            so More, drawn after them, was wherever they ended: one shape and More while the card
            was out, then Interrupt and Pause landed and pushed it 97 px along, and it moved again
            each time the session started or stopped working. On a phone each control is its icon
            alone, 38 px wide, with its word kept as its name (Act). */}
        <div class="sess-tools">
          {/* THE CONTROLS' ROOM ON A DESK, where each shows its word: the widest set any state has,
              in this language, drawn as nothing in the controls' own cell (ui.css .acts-room).
              They stand at the row's end, so a set wider than the shape before it grew the room
              leftward when the card came: Interrupt landed 88 px wide in front of Pause. A phone's
              controls are icons, two wide in every state, and need no such room. */}
          {embedded ? null : <span class="sk acts-room" aria-hidden="true">
            <span class="acts-room-set"><span class="btn ghost sm act"><Icon name="hand" /><span class="act-word">{t('sess.interrupt')}</span></span>
              <span class="btn ghost sm act"><Icon name="pause" /><span class="act-word">{t('sess.pause')}</span></span></span>
            <span class="acts-room-set"><span class="btn ghost sm act"><Icon name="play" /><span class="act-word">{t('project.leadStart')}</span></span></span>
          </span>}
          <div class="sess-acts">
          {ownerPicker({ project, name, owner, onChanged: () => { onChanged(); tr.reload(); } })}
          {shaped ? <span class="sk" aria-hidden="true"><Act kind="sk-ghost" disabled tabIndex={-1} icon="pause" word={t('sess.pause')} /></span> : null}
          {st === 'working' && !shaped ? <Act disabled={busy} onClick={() => act('fleet_interrupt')} title={t('sess.interruptHint')} icon="hand" word={t('sess.interrupt')} /> : null}
          {st === 'asleep' && !shaped ? <Act disabled={busy} onClick={() => act('fleet_wake')} icon="sun" word={t('sess.wake')} /> : null}
          {st === 'lost' && !shaped ? <Act disabled={busy} onClick={() => act('fleet_reopen')} icon="refresh" word={t('sess.reopen')} /> : null}
          {card && !card.lead && !['asleep', 'lost'].includes(st)
            ? <Act disabled={busy} onClick={() => act(parked ? 'fleet_resume' : 'fleet_pause')} icon={parked ? 'play' : 'pause'} word={parked ? t('sess.resume') : t('sess.pause')} /> : null}
          {/* A LEAD IS NEVER PAUSED HERE, but a parked one has to come back from here: the pair
              above is a worker's, so a lead parked by an older build or by hand had no way up
              from its own screen. Only Resume, never Pause (fleet_pause refuses a lead). */}
          {card?.lead && parked ? <Act disabled={busy} onClick={() => act('fleet_resume')} icon="play" word={t('sess.resume')} /> : null}
          {/* ...and a project with NO lead, opened at its lead's name: the project page's own
              start (startLead, fleet.lead), so both places start one the same way. */}
          {!card && startLead ? <Act disabled={busy} onClick={startLead} icon="play" word={t('project.leadStart')} /> : null}
          </div>
          <div class="menu-wrap" ref={menuWrap}>
            <Btn kind="ghost sm more-btn" onClick={() => setMenu(m => !m)} aria-haspopup="true" aria-expanded={menu} title={t('sess.more')}>
              <Icon name="more" class="more-ico" /><span class="act-word">{t('sess.more')}</span><span class="more-caret" aria-hidden="true"> ▾</span></Btn>
            {menu ? (
              <div class="menu">
                {/* What the card says of this session, whole. The header has no room for it. */}
                {card && !embedded && (card.branch || card.pr || card.label || card.sched || card.switching || (card.agent && card.agent !== 'claude')) ? (
                  <div class="menu-info">
                    {card.agent && card.agent !== 'claude' ? <span class="tag agent">{card.agent}</span> : null}
                    {card.branch ? <span class="branch"><Icon name="branch" /> {card.branch}</span> : null}
                    {card.pr ? <span class="tag pr">PR {card.pr}</span> : null}
                    {card.label ? <span class="chip-label"><Icon name="tag" /> {card.label}</span> : null}
                    {card.sched ? <span class="chip-sched"><Icon name="clock" /> {hhmm(card.sched.at)} · “{String(card.sched.msg || '').slice(0, 60)}”</span> : null}
                    {card.switching ? <span class="tag agent switching">{t('sess.switchingTo', { to: card.switching })}</span> : null}
                  </div>) : null}
                {/* Tell me when this PR is merged, green or closed (lib/pr-watch.mjs): one push and a
                    line in the lead's inbox, then the watch is gone. */}
                {card && card.pr && fleet.watchPr ? <>
                  {['merged', 'green', 'closed'].map(w => (
                    <button key={w} class="menu-watch" onClick={async () => {
                      setMenu(false);
                      try {
                        const r = await fleet.watchPr(project, card.pr, w);
                        toast(t(r && r.existed ? 'watch.already' : 'watch.set', { pr: card.pr, when: t(`watch.${w}`) }), 'good');
                      } catch (e) { toast(String((e && e.body && e.body.text) || (e && e.message) || e), 'bad'); }
                    }}><Icon name="bell" /> {t('watch.ask', { pr: card.pr, when: t(`watch.${w}`) })}</button>))}
                </> : null}
                {/* ...and the rest of what this session is about, beside it: what it left listening,
                    running or booted (DetailsModal), on a desk and a phone alike. */}
                {card && fleet.ports ? <button onClick={() => { setMenu(false); setDetailsOpen(true); }}><Icon name="list" /> {t('sess.details')}</button> : null}
                {/* Another agent, with the thread (switch.jsx): a running session only, since
                    fleet-model has nothing to move in an asleep or lost one. */}
                {card && fleet.models && can('fleet_model') && !card.exited && !['asleep', 'lost'].includes(st)
                  ? <button onClick={() => { setMenu(false); setSwitchOpen(true); }}><Icon name="swap" /> {t('sess.switchAgent')}</button> : null}
                {/* Speak mode, as it always was: it listens, sends what it heard, reads the answer
                    and listens again. The composer's mic records a voice note instead. */}
                <button class="voice-mode" aria-pressed={speakMode.on} onClick={() => { setMenu(false); speakMode.toggle(); }}>
                  <Icon name="mic" /> {speakMode.on ? t('chat.speakOff') : t('chat.speak')}</button>
                {can('gfw_label') ? <button onClick={() => { setMenu(false); setLabelEdit(card?.label || ''); }}><Icon name="tag" /> {t('sess.setLabel')}</button> : null}
                {can('gfw_schedule') ? <button onClick={() => { setMenu(false); setSchedOpen(true); }}><Icon name="clock" /> {t('sess.schedule')}</button> : null}
                {/* The schedule's × rides in its chip, which a phone does not draw (above), so its
                    cancel is here as well. */}
                {card?.sched && can('gfw_unschedule') ? <button onClick={() => { setMenu(false); act('gfw_unschedule'); }}><Icon name="close" /> {t('sess.unsched')}</button> : null}
                {card && !card.lead && !keepName ? <button onClick={() => { setMenu(false); setRename(name); }}>{t('sess.renameMenu')}</button> : null}
                {card && !card.lead ? <button onClick={() => { setMenu(false); stop(false); }}>{t('sess.stopMenu')}</button> : null}
                {card && !card.lead && !keepName ? <button class="danger" onClick={() => { setMenu(false); stop(true); }}>{t('sess.stopRmMenu')}</button> : null}
              </div>
            ) : null}
          </div>
        </div>
        {presence(pane.data?.here || [])}
      </header>}

      {quota.open ? <Modal sheet title={t('status.limit.hint')} onClose={quota.close}>
        <div class="ask limit">
          <div class="ask-head"><b><Icon name="hourglass" /> {t('status.limit.hint')}</b>{card?.limit_at ? <span>{t('sess.quotaBack', { when: hhmm(card.limit_at) })}</span> : null}</div>
          <p class="muted small">{t('sess.limitWhy')}</p>
          {card?.sched
            ? <p>{t('sess.alreadySched', { when: hhmm(card.sched.at) })}</p>
            : !can('gfw_schedule') ? null
            : <div class="row wrap">
                <Btn kind="primary" disabled={busy} onClick={async () => { const r = await act('gfw_schedule', { at: (card?.limit_at || Math.floor(Date.now() / 1000) + 5 * 3600) + 90, msg: t('sess.continueMsg') }); if (r) quota.close(); }}>
                  <Icon name="clock" /> {t('sess.resumeOnQuota')}</Btn>
                <Btn kind="ghost" onClick={() => { quota.close(); setSchedOpen(true); }}>{t('sess.otherTime')}</Btn>
              </div>}
        </div>
      </Modal> : null}

      {failed && files.find(f => f.id === failed) ? (() => { const f = files.find(y => y.id === failed); return (
        <Modal sheet title={t('sess.up.title')} onClose={() => setFailed(null)}>
          <div class="modal-body"><p class="att-why-text"><b>{f.name}</b></p><p>{f.why}</p></div>
          <footer>
            <Btn kind="danger" onClick={() => { setFailed(null); dropFile(f.id); }}>{t('sess.up.remove')}</Btn>
            <Btn kind="primary" onClick={() => { setFailed(null); setFiles(x => x.map(y => y.id === f.id ? { ...y, state: 'up' } : y)); upload(f.id, sources.current.get(f.id) || f); }}>{t('sess.up.retry')}</Btn>
          </footer>
        </Modal>); })() : null}

      {request.open ? <Modal sheet title={t(prompt.kind === 'permission' ? 'sess.asksPermission' : 'sess.asks')} at={wait.at} onClose={request.close}>
        <PromptCard key={prompt.fingerprint} prompt={prompt} onAnswer={answer} busy={busy || !canAnswer} waiting={!wait.still} typed={typedAnswer} setTyped={setTypedAnswer}
                    ghost={simple ? speaker : null} said={answerSaid} there={answerOn || ''} />
        {!canAnswer && !answerOn ? <p class="modal-body muted small">{t('sess.requestReadonly')}</p> : null}
      </Modal> : null}

      {/* `simple` (a ghost's chat, ghosts.jsx): the conversation is the whole session, so the pane
          and the code tools, which are about a repo it does not have, are not offered, and a row
          holding one "Chat" tab would be a row for nothing. */}
      {simple ? null : <div class="tabs" role="tablist">
        <button role="tab" class={!tool && tab === 'chat' ? 'on' : ''} onClick={() => pick('chat')}>{t('sess.chat')}</button>
        <button role="tab" class={!tool && tab === 'term' ? 'on' : ''} title={t('sess.screenHint')} onClick={() => pick('term')}>{t('sess.screen')}</button>
        <ToolTabs project={project} session={name} tool={tool} onPick={embedded ? setLocalTool : null} />
      </div>}
      {tool ? <ToolPanel key={tool} project={project} session={name} kind={tool} quiet={quiet} onUnavailable={embedded ? () => setLocalTool(null) : null} /> : tab === 'chat'
        // A chat with a prelude is drawn with it while its first page loads, rather than as the
        // loading shape: the prelude was on screen a moment ago (ghosts.jsx), and swapping it for
        // a skeleton and back would be the jump a person reading it sees.
        ? (!tr.page && !pending.length && !prelude ? <ChatLoading load={tr.load} />
            : <Chat scope={scope} page={tr.page || NO_PAGE} loading={!tr.page} queued={tr.page?.queued || []} older={tr.older} onOlder={tr.loadOlder}
                    onRetryOlder={tr.retryOlder} onStep={onStep} sent={sends} box={dkey} thinking={thinking} busy={['working', 'starting', 'need-you'].includes(st)} onRetry={resend} onView={setViewing}
                    speaker={speaker} prelude={prelude} simple={simple} cards={cards} hideMsg={hideMsg} eventOf={eventOf} onSteps={setStepsOpen} onReply={pickReply} openAt={openAt} onOpened={onOpened}
                    find={(it) => arrivedAt(fleet, project, name, it.message, it)} />)
        : <Terminal pane={pane.data?.pane ?? null} />}

      {/* The composer is the agent's; a Terminal or Editor tab has the keyboard to itself. */}
      {!tool && <form class="composer" onSubmit={(e) => { e.preventDefault(); sendDraft(); }}>
        {lost ? (
          <p class="att-lost" role="status">{t('sess.filesLost', { n: lost })}{' '}
            <button type="button" class="link-btn" onClick={() => { seenLost(dkey); setLost(0); }}>{t('common.ok')}</button></p>
        ) : null}
        {files.length ? (
          <div class="att-list">
            {files.map(f => (
              <span key={f.id} class={`att att-${f.state}`} title={f.why || f.path || f.name} data-refused={f.raw || undefined}>
                {f.state === 'err'
                  ? <button type="button" class="att-view att-why" aria-haspopup="dialog" aria-label={`${f.name}: ${f.why}`} onClick={() => setFailed(f.id)}>
                      {f.preview && !undrawn.has(f.id)
                        ? <img src={f.preview} alt="" onError={() => setUndrawn(u => new Set(u).add(f.id))} />
                        : <i class="att-ico"><Icon name="file" size={24} /></i>}
                    </button>
                  : f.preview && !undrawn.has(f.id)
                  ? <button type="button" class="att-view" aria-label={t('img.view', { num: numberOf(f.mark) })}
                            onClick={() => setViewing({ src: f.preview, num: numberOf(f.mark) })}><img src={f.preview} alt="" onError={() => setUndrawn(u => new Set(u).add(f.id))} /></button>
                  : <i class="att-ico"><Icon name="file" size={24} /></i>}
                {numberOf(f.mark) ? <span class="att-n" aria-hidden="true">{numberOf(f.mark)}</span> : null}
                {/* A picture says what it is: its name and size are noise beside it. A file
                    cannot (nor can a picture this browser cannot draw), so it keeps a short name.
                    Uploading and a failed upload are drawn on the tile (ui.css), and said to a
                    screen reader; a failed one opens its reason on a tap. */}
                {f.preview && !undrawn.has(f.id) ? null : <span class="att-name">{f.name}</span>}
                {f.state === 'ok' ? null : <small class={f.preview && !undrawn.has(f.id) ? 'sr' : ''}>{f.state === 'up' ? t('sess.uploading') : t('sess.notUploaded')}</small>}
                {f.preview && !undrawn.has(f.id) && f.state === 'err' ? <i class="att-warn" aria-hidden="true"><Icon name="warning" /></i> : null}
                <button type="button" class="att-x" aria-label={t('sess.remove', { name: f.name })} onClick={() => dropFile(f.id)}><Icon name="close" /></button>
              </span>
            ))}
          </div>
        ) : null}
        {/* THE MESSAGE BEING ANSWERED, right over the box: whose it is and its start on one line,
            and ✕. The owner opened it, so it takes its room in the bar rather than covering the
            chat; sending puts it away again. The box names it to a screen reader. */}
        {reply ? (
          <div class={`reply-strip${reply.who === 'ai' ? ' ai' : ''}`}>
            <span class="reply-ico" aria-hidden="true"><Icon name="reply" size={24} /></span>
            <p class="reply-what" id={replyId}><span class="sr">{t('chat.replyingTo')} </span><b class="quote-who">{reply.name}</b>
              <span class="quote-text">{reply.quote}</span></p>
            <button type="button" class="reply-x" aria-label={t('chat.replyCancel')} title={t('chat.replyCancel')}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => { setReply(null); composer.current?.focus({ preventScroll: true }); }}><Icon name="close" /></button>
          </div>
        ) : null}
        <div class="composer-row" ref={composerRow}>
          <button type="button" class="cbtn attach-btn" onPointerDown={() => { attachFrom.current = caretNow(); }} onMouseDown={(e) => e.preventDefault()}
                  onClick={() => picker.current?.click()} title={t('sess.attach')} aria-label={t('sess.attach')}><Icon name="clip" size={24} /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles(e.currentTarget.files, attachFrom.current || caretNow()); attachFrom.current = null; e.currentTarget.value = ''; }} />
          <div class={`composer-input${(prompt && !held) || st === 'limit' ? ' has-request' : ''}`}>
          <textarea ref={composer} rows={embedded ? 1 : 2} value={draft} placeholder={hint} aria-describedby={reply ? replyId : undefined}
                    onFocus={() => setComposerFocused(true)} onBlur={() => { noteSel(); setComposerFocused(false); }} onSelect={noteSel}
                    onInput={(e) => { setDraft(e.currentTarget.value); typing.current = !!e.currentTarget.value;
                      if (document.activeElement === composer.current) composerKey(); }}
                    onPaste={(e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } }}
                    onKeyDown={(e) => {
                      composerKey();
                      // Esc lets a reply go, and then leaves the box. ⏎ sends with a keyboard and is
                      // a new line on a phone's on-screen one, never mid-composition (keys.js sendsOnEnter).
                      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); if (reply) setReply(null); else e.currentTarget.blur(); }
                      else if (held && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); showRequest(); }
                      else if (sendsOnEnter(e)) { e.preventDefault(); sendDraft(); }
                    }} />
          {(prompt && !held) || st === 'limit' ? <button type="button" class="btn request-return" onClick={prompt ? showRequest : quota.show}>
            <Icon name={prompt ? 'question' : 'hourglass'} size={18} />
            {t(prompt ? (canAnswer ? 'sess.answerRequest' : 'sess.viewRequest') : 'sess.viewLimit')}
          </button> : null}
          </div>
          {note.mic}
          {/* HELD, OR RIGHT-CLICKED, IT ASKS WHEN. A tap sends at once, into the running turn
              when there is one; the choice of waiting for that turn to end opens as a sheet over
              the screen (a modal on a desk), never as something inline that would move the
              composer under the thumb. A long press that opened it must not also send, and must
              not choose for the owner either: the sheet opens UNDER the finger, and the release's
              compatibility mousedown and click landed on its first option, "Send now" (measured
              at 390, touch: pointerup, touchend, then mousedown/mouseup/click on the option, all
              at the same millisecond). A cancelled touchend sends no compatibility events. */}
          <SendBtn busy={uploading} disabled={sendOff} title={t('sess.sendHold')} aria-haspopup="dialog"
                   onPointerDown={(e) => { clearTimeout(hold.current.timer); hold.current.fired = false; if (e.button > 0 || sendOff) return;
                     hold.current.timer = setTimeout(() => { hold.current.fired = true; openSendMenu(); }, 500); }}
                   onPointerUp={() => clearTimeout(hold.current.timer)} onPointerLeave={() => clearTimeout(hold.current.timer)}
                   onPointerCancel={() => clearTimeout(hold.current.timer)}
                   onTouchEnd={(e) => { if (hold.current.fired) e.preventDefault(); }}
                   onContextMenu={(e) => { e.preventDefault(); clearTimeout(hold.current.timer); if (!sendOff) { hold.current.fired = true; openSendMenu(); } }}
                   onClick={(e) => { if (hold.current.fired) { e.preventDefault(); hold.current.fired = false; } }} />
          {note.strip}
        </div>
        {/* VOICE MODE SAYS IT IS ON, AND HOW TO STOP IT, over the bar: it is in More now, so the
            screen has to say what it is doing without the mic to say it. */}
        {speakMode.on ? <div class="speak-state small"><span class="vm-dot" aria-hidden="true" /><b>{t('chat.speak')}</b>
          <span class="muted" role="status" aria-live="polite">{t(STATE_KEY[speakMode.phase] || 'chat.speakListening')}</span>
          <button type="button" class="link-btn vm-stop" onClick={speakMode.toggle}>{t('chat.speakStop')}</button></div> : null}
      </form>}

      {viewing ? <ImageViewer src={viewing.src} alt={t('img.view', { num: viewing.num })} onClose={() => setViewing(null)} /> : null}
      {confirm ? <Confirm {...confirm} onClose={() => setConfirm(null)} /> : null}
      {sendMenu ? <Modal sheet title={t('sess.sendMenu', { name })} onClose={() => setSendMenu(false)}>
        <div class="modal-body ask-opts send-opts">
          <button type="button" class="opt" onClick={() => { if (sendMenuFresh()) return; setSendMenu(false); sendDraft(false); }}>
            <span><b>{t('sess.sendNow')}</b><small>{t('sess.sendNowHint')}</small></span></button>
          <button type="button" class="opt" onClick={() => { if (sendMenuFresh()) return; setSendMenu(false); sendDraft(true); }}>
            <span><b>{t('sess.sendAfter')}</b><small>{t('sess.sendAfterHint')}</small></span></button>
        </div>
      </Modal> : null}
      {detailsOpen ? <DetailsModal project={project} name={name} status={st} onClose={() => setDetailsOpen(false)} /> : null}
      {stepsOpen ? <StepsSheet steps={stepsOpen} plain={simple} onClose={() => setStepsOpen(null)} /> : null}
      {switchOpen ? <SwitchAgent project={project} name={name} onClose={() => setSwitchOpen(false)} onDone={refresh} /> : null}
      {wk.sheet}
      {schedOpen ? <ScheduleModal name={name} onClose={() => setSchedOpen(false)}
                                  onSave={async (at, msg) => { const r = await act('gfw_schedule', { at, msg }); if (r) toast(r.text, 'good'); }} /> : null}
      {labelEdit != null ? (
        <Modal title={t('sess.labelTitle')} onClose={() => setLabelEdit(null)}>
          <form class="stack modal-body" onSubmit={async (e) => { e.preventDefault(); const r = await act('gfw_label', { text: labelEdit }); if (r) setLabelEdit(null); }}>
            <p class="muted">{t('sess.labelWhy')}</p>
            <label class="field"><span>{t('sess.labelField')}</span><input maxLength={40} value={labelEdit} onInput={(e) => setLabelEdit(e.currentTarget.value)} autoFocus /></label>
            <footer><Btn onClick={() => setLabelEdit(null)}>{t('common.cancel')}</Btn><Btn kind="primary" type="submit">{t('common.save')}</Btn></footer>
          </form>
        </Modal>
      ) : null}
      {rename != null ? (
        <Modal title={t('sess.renameTitle')} onClose={() => setRename(null)}>
          <form class="stack modal-body" onSubmit={async (e) => {
            e.preventDefault();
            const r = await act('fleet_rename', { new_name: rename.trim() }, { confirm: true });
            if (r) { setRename(null); fleet.go(`/p/${encodeURIComponent(project)}/s/${encodeURIComponent(rename.trim())}`, { replace: true }); }
          }}>
            <label class="field"><span>{t('sess.newName')}</span><input value={rename} onInput={(e) => setRename(e.currentTarget.value)} autoFocus /></label>
            <footer><Btn onClick={() => setRename(null)}>{t('common.cancel')}</Btn><Btn kind="primary" type="submit" disabled={!rename.trim() || rename.trim() === name}>{t('sess.rename')}</Btn></footer>
          </form>
        </Modal>
      ) : null}
    </section>
  );
}
