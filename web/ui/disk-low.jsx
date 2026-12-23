// A machine whose disk is filling up (lib/disk.mjs): the Queue's card, one per machine, with what is
// free on it and the few largest things that could go.
//
// NOTHING HERE REMOVES ANYTHING. The list is what the machine found finished, and which of it goes is
// decided with the lead that got the same list, so the card's one button opens that lead.
import { STATUS, splitAddr } from './ui.jsx';
import { t, locale } from './i18n.js';
import { CardStatePill } from './phone-screen.jsx';

// In the units a disk is sold in, as lib/disk.mjs size() says it to the lead, in this page's language.
export function diskSize(bytes) {
  if (!Number.isFinite(bytes)) return t('disk.notMeasured');
  const n = (v, max) => new Intl.NumberFormat(locale(), { maximumFractionDigits: max }).format(v);
  if (bytes >= 0.9995e9) return `${n(bytes / 1e9, bytes >= 9.95e9 ? 0 : 1)}\u00a0GB`;
  return bytes >= 1e6 ? `${n(bytes / 1e6, 0)}\u00a0MB` : t('disk.tiny');
}
const what = (i) => (i.kind !== 'docker' ? null
  : i.volumes ? t('disk.containersAndVolumes', { n: i.containers, v: i.volumes }) : t(i.containers === 1 ? 'disk.containers.one' : 'disk.containers', { n: i.containers }));
const why = (i) => t(i.pr ? `disk.pr.${i.state}` : `disk.state.${i.state}`, { n: i.pr });

export function DiskLowCard({ row, one = false }) {
  const items = row.items || [], more = Math.max(0, (row.total || 0) - items.length);
  return <article class={`card extra-card s-${STATUS['need-you'].color} disk-low`} data-disk={row.id}>
    <CardStatePill status="need-you" /><h3>{t('disk.title', { free: diskSize(row.free) })}</h3>
    {one ? null : <p>{row.host || t('phone.thisHost')}</p>}
    <p>{t('disk.say')}</p>
    {items.length ? <><p class="muted" id={`disk-${row.id}`}>{t('disk.could')}</p>
      <ul class="disk-list" aria-labelledby={`disk-${row.id}`}>{items.map(i => <li key={`${i.kind}/${i.project}/${i.name}`}>
        <span class="disk-what"><b>{i.name}</b><small class="muted">{[splitAddr(i.project)[0], what(i), why(i)].filter(Boolean).join(' · ')}</small></span>
        <span class={Number.isFinite(i.bytes) ? 'disk-size' : 'disk-size muted'}>{diskSize(i.bytes)}</span></li>)}</ul>
      {more ? <p class="muted">{t(more === 1 ? 'disk.more.one' : 'disk.more', { n: more })}</p> : null}</>
      : <p class="muted">{t('disk.none')}</p>}
    {row.lead ? <><p class="muted">{t('disk.lead', { project: splitAddr(row.lead)[0] })}</p>
      <a class="btn" href={`#/p/${encodeURIComponent(row.lead)}/s/master`}>{t('disk.openLead')}</a></> : null}
  </article>;
}
