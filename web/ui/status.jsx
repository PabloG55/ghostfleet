// web/ui/status.jsx — STATUS: one row per project, so which one needs the owner is seen at a glance.
// #/status, and #/status/sources for where each number comes from and how old it is.
//
// The rows, their states and their order are the server's (lib/status-rows.mjs, fleet-serve
// /api/status): this file puts them into words and decides nothing. An app whose adapter has no
// `projectStatus` has no link to it.
//
//   WHAT WAS NOT MEASURED SAYS SO. A null is drawn as words, never as 0 and never as a dash that could
// be read as one: "not measured", or what stopped it (no GitHub, gh signed out, no answer in time). A
// count that stopped at a limit is "300 or more".
//   A REPO IS READ BEHIND THE PAGE, so the first look at one says "reading…" and is asked for again
// soon; everything else is on the page already.
import { useEffect } from 'preact/hooks';
import { useFleet } from './adapter.jsx';
import { usePoll, sinceTs, ProjectName } from './ui.jsx';
import { Led } from './fleet.jsx';
import { AsOf } from './skeleton.jsx';
import { PhoneScreen, joinMeta } from './phone-screen.jsx';
import { notRead } from './why.js';
import { projectTo } from './keyboard.jsx';
import { t, locale } from './i18n.js';
import './status.css';

const POLL_MS = 20000, READING_MS = 2500;
const LIGHT = { wait: ['wait', 'yellow'], red: ['error', 'red'], work: ['work', 'green'], pr: ['done', 'cyan'], old: ['idle', 'grey'], ok: ['idle', 'grey'], quiet: ['off', 'grey'] };
// What stops every repo of a machine at once, and so is said once above the rows as well as in them.
const WHOLE = ['missing', 'login', 'limited'];
const num = (n) => n.toLocaleString(locale());
const atLeast = (n, more) => (more ? t('state.orMore', { n: num(n) }) : num(n));
const span = (s) => (s < 5400 ? t('state.min', { n: Math.max(1, Math.round(s / 60)) }) : s < 172800 ? t('state.h', { n: Math.round(s / 3600) }) : t('state.d', { n: Math.round(s / 86400) }));
const Nm = ({ children }) => <span class="nm">{children || t('state.nm')}</span>;
const why = (state) => t(`state.gh.${state}`);

// "Up to date" is a claim about everything on the row, so it takes everything on the row.
export function stateWord(r) {
  if (r.state !== 'ok') return t(`state.${r.state}`);
  if (!r.sessions || r.waiting.read == null || (!r.prs && r.github !== 'none')) return t('state.partial');
  return t(r.waiting.read ? 'state.ok' : 'state.nolead');
}

// The first thing to look at: what put the project where it is.
export function firstThing(r) {
  const w = r.waiting, p = r.prs, s = r.sessions;
  if (s?.need.length) return [t('state.why.need', { n: s.need.length }), s.need.join(', ')];
  if (w.fresh) return [t('state.why.asks', { n: w.fresh }), w.newest?.text];
  if (r.state === 'red' && p.main?.ci === 'red') return [t('state.why.main', { branch: p.main.name }), p.main.at ? t('state.why.commit', { when: sinceTs(p.main.at) }) : ''];
  if (r.state === 'red') return [t('state.why.pr', { num: p.open.first_red.n }), p.open.first_red.title];
  if (r.state === 'work') return [t('state.why.work', { n: s.working.length }), s.working.join(', ')];
  if (r.state === 'pr') return p.open.first ? [t('state.why.open', { num: p.open.first.n, when: sinceTs(p.open.first.at) }), p.open.first.title] : [t('state.why.opens', { n: p.open.total }), ''];
  if (r.state === 'old') return [t('state.why.asks', { n: w.older }), w.newest ? t('state.why.newest', { when: sinceTs(w.newest.since) }) : ''];
  return [t(w.read ? 'state.why.nothing' : w.read === false ? 'state.why.nolead' : 'state.why.unread'), p?.last ? t('state.why.merged', { when: sinceTs(p.last) }) : ''];
}

const Weeks = ({ p }) => {
  const max = Math.max(...p.weeks, 1), end = (i) => new Date((p.at - (p.weeks.length - 1 - i) * 604800) * 1000).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
  return <span class="mini" role="img" aria-label={t('state.weeksLabel', { list: p.weeks.map(num).join(', ') })}>
    {p.weeks.map((v, i) => <span key={i} title={t('state.weekTip', { n: v, count: num(v), date: end(i) })}><i class={v ? '' : 'zero'} style={{ height: v ? `${Math.max(8, v / max * 100)}%` : '1px' }} /></span>)}
  </span>;
};

function OpenPrs({ p }) {
  const o = p.open;
  if (!o.total) return <span class="muted">0</span>;
  const ci = o.red ? <span class="c-red">{t('state.nRed', { count: atLeast(o.red, o.more) })}</span>
    : o.running ? <span class="c-yellow">{t('state.ciRunning')}</span>
    : o.green && !o.none && !o.more ? <span class="c-green">{t('state.ciGreen')}</span>
    : !o.green ? <span class="muted">{t('state.ciNone')}</span> : null;
  return <>{num(o.total)}{ci ? <>, {ci}</> : null}</>;
}

function Row({ r, go }) {
  const [led, color] = LIGHT[r.state], [head, text] = firstThing(r), p = r.prs, to = projectTo(r.project), s = r.sessions;
  const old = p && !['ok', 'reading'].includes(r.github);
  // The whole row opens the project; its name is the link a keyboard, a middle click and a reader use.
  return <tr class={`st-${r.state}`} data-project={r.project} onClick={(e) => { if (!e.target.closest('a') && !String(getSelection())) go(to); }}>
    <td class="c-name"><span class="st-name"><Led state={led} size={9} hidden /><span class="st-who"><a href={`#${to}`}><ProjectName name={r.project} /></a><small class={`st-word c-${color}`}>{stateWord(r)}</small></span></span></td>
    <td class="c-why"><span class="st-why"><b>{head}</b>{text ? <> <span class="muted">{text}</span></> : null}</span></td>
    <td class="num" data-k={t('state.col.working')}>{s ? (s.working.length ? num(s.working.length) : <span class="muted">0</span>) : <Nm />}</td>
    {/* GitHub's three columns with nothing in them are one cell that says why, not a reason and two dashes. */}
    {!p ? <td class="c-prs c-gone" colSpan={3} data-k={t('state.col.prs')}><Nm>{r.github === 'reading' ? why('reading') : t('state.nmWhy', { why: why(r.github) })}</Nm></td> : <>
      <td class="c-prs" data-k={t('state.col.mergedShort')}><span class="st-cell"><Weeks p={p} /><span class="v">{atLeast(p.merged, p.more)}{old ? <small class="muted" title={why(r.github)}> {t('state.asOf', { when: sinceTs(p.at) })}</small> : null}</span></span></td>
      <td class="num" data-k={t('state.col.takes')}>{p.median == null ? <span class="muted" role="img" aria-label={t('state.noMerge')} title={t('state.noMerge')}>—</span> : span(p.median)}</td>
      <td data-k={t('state.col.open')}><OpenPrs p={p} /></td></>}
    <td class="c-dep" data-k={t('state.col.deploy')}>{r.deploy ? <>{sinceTs(r.deploy.at)}{r.deploy.ok === false ? <span class="c-red">, {t('state.deployFailed')}</span> : null}</> : <Nm />}</td>
  </tr>;
}

function Projects({ d, go }) {
  const rows = d.rows.filter(r => r.state !== 'quiet'), quiet = d.rows.filter(r => r.state === 'quiet');
  if (!d.rows.length) return <p class="empty">{t('state.none')}</p>;
  return <>
    {rows.length ? <table class="st-table"><thead><tr>
      <th>{t('state.col.project')}</th><th>{t('state.col.first')}</th><th class="num">{t('state.col.working')}</th><th>{t('state.col.merged')}</th>
      <th class="num" title={t('state.takesTip')}>{t('state.col.takes')}</th><th>{t('state.col.open')}</th><th>{t('state.col.deploy')}</th></tr></thead>
      <tbody>{rows.map(r => <Row key={`${r.project} ${r.profile}`} r={r} go={go} />)}</tbody></table> : null}
    {quiet.length ? <p class="st-quiet"><b>{t('state.quietN', { n: quiet.length })}</b>{' '}
      <span class="muted">{quiet.map((r, i) => <span key={`${r.project} ${r.profile}`}>{i ? ', ' : ''}<a href={`#${projectTo(r.project)}`}><ProjectName name={r.project} /></a></span>)}</span></p> : null}
    <p class="muted st-foot">{t('state.foot')} <span class="wide">{t('state.footBars')}</span></p>
  </>;
}

// ── what is left of Claude (accounts.jsx useUsage's answer, read once by the app) ─────────────
// Each profile's account in use, and a window's figures from it: [{ profile, w }].
const using = (u) => (u && u.enabled ? u.profiles || [] : []).map(p => ({ profile: p.profile, a: p.single ? p : (p.accounts || []).find(a => a.active) || {} }));
const live = (w, now) => !!w && !(w.resets && w.resets <= now);
// Of several profiles the one with least left is the one that stops first. One whose window has started
// over since it was read has no reading, so it is shown only when no other has one either.
export function tightest(u, key, now) {
  const all = using(u).map(x => ({ profile: x.profile, w: x.a[key], many: (u.profiles || []).length > 1 })).filter(x => x.w && Number.isFinite(x.w.pct));
  return all.sort((a, b) => live(b.w, now) - live(a.w, now) || b.w.pct - a.w.pct)[0] || null;
}
const resetWhen = (at) => {
  const d = new Date(at * 1000), hm = { hour: '2-digit', minute: '2-digit' };
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(locale(), hm) : d.toLocaleString(locale(), { weekday: 'short', ...hm });
};
function Limit({ label, x, threshold, now }) {
  const w = x?.w;
  if (!w) return <div class="st-lim"><span class="k">{label}</span><Nm /></div>;
  const on = live(w, now), left = Math.max(0, 100 - Math.round(w.pct)), color = w.pct >= threshold ? 'red' : w.pct >= 75 ? 'yellow' : 'cyan';
  return <div class="st-lim"><span class="k">{label}</span><b>{on ? t('state.left', { pct: left }) : t('state.restarted')}</b>
    {on ? <span class={`st-bar c-${color}`} role="meter" aria-valuenow={Math.round(w.pct)} aria-valuemin={0} aria-valuemax={100} aria-label={t('state.usedLabel', { label, pct: Math.round(w.pct) })}><i style={{ width: `${Math.min(100, w.pct)}%` }} /></span> : null}
    <small>{[x.many ? x.profile : '', on ? (w.resets ? t('state.resets', { when: resetWhen(w.resets) }) : '') : t('state.noneSince'), w.at ? t('state.readAt', { when: sinceTs(w.at) }) : '']
      .filter(Boolean).map(s => <span key={s}>{s}</span>)}</small></div>;
}

const Fig = ({ n, label, note, lead }) => <div class={`st-fig${lead ? ' lead' : ''}`}>{n == null ? <Nm /> : <b>{n}</b>}<span>{label}{note ? <small>{note}</small> : null}</span></div>;
function Strip({ d, usage }) {
  const T = d.totals, now = Date.now() / 1000;
  return <div class="st-strip">
    <Fig lead={T.waiting > 0} n={T.waiting == null ? null : num(T.waiting)} label={t('state.nWaiting', { n: T.waiting })} />
    <Fig n={T.working == null ? null : num(T.working)} label={t('state.nWorking', { n: T.working })} note={T.working != null && T.working_read < T.working_of ? t('state.ofProjects', { read: T.working_read, of: T.working_of }) : ''} />
    <Fig n={T.open == null ? null : num(T.open)} label={<>{t('state.nOpen', { n: T.open })}{T.red ? <>, <em class="c-red">{t('state.nRed', { count: atLeast(T.red, T.red_more) })}</em></> : null}</>}
         note={T.open != null && T.open_read < T.open_of ? t('state.ofRepos', { read: T.open_read, of: T.open_of }) : ''} />
    <Limit label={t('state.lim5')} x={tightest(usage, 'five_hour', now)} threshold={usage?.threshold || 100} now={now} />
    <Limit label={t('state.lim7')} x={tightest(usage, 'seven_day', now)} threshold={usage?.threshold || 100} now={now} />
  </div>;
}

// ── where it comes from ───────────────────────────────────────────────────────────────────────
// A machine is named only when there is more than one to tell apart.
const SOURCES = [['waiting', m => m.waiting], ['sessions', m => m.sessions], ['prs', m => m.github?.at, true], ['ci', m => m.github?.at, true], ['deploys', m => m.deploys]];
function Ages({ d, at, github }) {
  const many = d.machines.length > 1;
  return d.machines.map(m => {
    const r = m.read || {}, when = m.state === 'ok' ? at(r) : null, whys = github && m.state === 'ok' ? (r.github?.why || []).filter(x => x !== 'none') : [];
    const words = m.state !== 'ok' ? <Nm>{t(`state.host.${m.state}`)}</Nm> : when ? sinceTs(when) : github && !r.github?.repos ? <Nm>{t('state.noRepos')}</Nm> : whys.length ? null : <Nm />;
    return <span class="st-age" key={m.key}>{many ? <b>{m.label} </b> : null}{words}{whys.length ? <Nm>{words ? ' · ' : ''}{whys.map(w => (w === 'access' ? t('state.gh.access.all') : why(w))).join(', ')}</Nm> : null}</span>;
  });
}
function Sources({ d, usage }) {
  const now = Date.now() / 1000, profiles = using(usage), dk = { from: t('state.src.from'), age: t('state.src.age'), blind: t('state.src.blind') };
  const cell = (w) => (!w ? <Nm /> : live(w, now) ? joinMeta(t('state.left', { pct: Math.max(0, 100 - Math.round(w.pct)) }), w.resets ? t('state.resets', { when: resetWhen(w.resets) }) : '') : joinMeta(t('state.restarted'), t('state.noneSince')));
  return <>
    <table class="st-table st-src"><thead><tr><th>{t('state.src.what')}</th><th>{dk.from}</th><th>{dk.age}</th><th>{dk.blind}</th></tr></thead><tbody>
      {SOURCES.map(([k, at, github]) => <tr key={k}><th scope="row">{t(`state.src.${k}`)}</th><td data-k={dk.from}>{t(`state.src.${k}.from`)}</td><td data-k={dk.age}><Ages d={d} at={at} github={github} /></td><td data-k={dk.blind} class="muted">{t(`state.src.${k}.blind`)}</td></tr>)}
      <tr><th scope="row">{t('state.src.limits')}</th><td data-k={dk.from}>{t('state.src.limits.from')}</td>
        <td data-k={dk.age}>{profiles.length ? profiles.map(({ profile, a }) => { const at = Math.max(a.five_hour?.at || 0, a.seven_day?.at || 0); return <span class="st-age" key={profile}>{profiles.length > 1 ? <b>{profile} </b> : null}{at ? sinceTs(at) : <Nm />}</span>; }) : <Nm />}</td>
        <td data-k={dk.blind} class="muted">{t('state.src.limits.blind')}</td></tr>
    </tbody></table>
    {profiles.length ? <><h2>{t('state.byProfile')}</h2><table class="st-table st-src st-lims"><thead><tr><th>{t('state.profile')}</th><th>{t('state.lim5')}</th><th>{t('state.lim7')}</th></tr></thead>
      <tbody>{profiles.map(({ profile, a }) => <tr key={profile}><th scope="row">{profile}</th><td data-k={t('state.lim5')}>{cell(a.five_hour)}</td><td data-k={t('state.lim7')}>{cell(a.seven_day)}</td></tr>)}</tbody></table></> : null}
  </>;
}

// What is missing from the page as a whole: a machine that is not in it, and a GitHub nobody could read.
function Missing({ d }) {
  const many = d.machines.length > 1, out = [];
  for (const m of d.machines) {
    if (m.state !== 'ok') out.push(t(m.state === 'old' ? 'state.hostOld' : `state.${m.state}`, { host: m.label }) + (m.state === 'away' && m.last_seen ? ` ${t('state.lastSeen', { when: sinceTs(m.last_seen) })}` : ''));
    else for (const w of WHOLE) if (m.read?.github?.why?.includes(w)) out.push(t(many ? `state.gh.${w}.on` : `state.gh.${w}.here`, { host: m.label }));
  }
  return out.map(x => <p class="st-miss" role="status" key={x}>{x}</p>);
}

const TABS = [['projects', '/status'], ['sources', '/status/sources']];
export function Status({ tab, usage }) {
  const fleet = useFleet();
  const { data: d, error, loading, at, stale, reload } = usePoll(() => fleet.projectStatus(), POLL_MS, [], { key: 'status' });
  const reading = !!d?.rows.some(r => r.github === 'reading');
  useEffect(() => {
    if (!reading || document.hidden) return undefined;
    const h = setTimeout(reload, READING_MS);
    return () => clearTimeout(h);
  }, [d, reading]);
  return <PhoneScreen title={t('state.title')} error={notRead('read.status', error)} retry={reload} loading={loading} skeleton="rows" class="st-page">
    <AsOf at={at} stale={stale} />
    {d ? <>
      <Strip d={d} usage={usage} />
      <Missing d={d} />
      <div class="tabs page-tabs" role="tablist">{TABS.map(([k, to]) => <a key={k} role="tab" class={tab === k ? 'on' : ''} aria-selected={tab === k} href={`#${to}`}>{t(`state.tab.${k}`)}</a>)}</div>
      {tab === 'sources' ? <Sources d={d} usage={usage} /> : <Projects d={d} go={fleet.go} />}
    </> : !loading && !error ? <p class="empty">{t('app.notHere')}</p> : null}
  </PhoneScreen>;
}
