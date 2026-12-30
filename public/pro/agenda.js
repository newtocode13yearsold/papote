// Les réunions prévues : les créer, dire si on vient, les voir dans un canal et sur la page Aujourd'hui.
// Chaque canal porte les siennes (chan.meets) : ses membres sont les invités.
import { S, A, ask, did, chan, space, nameOf, avatar, isBoss, chanLabel, chanName } from './etat.js';
import { h, fill, icon, btn, hhmm, dayName, isoDay, toast, field, dialog, confirmBox, plural } from './outils.js';
import { inHuddle } from './reunion.js';

const MIN = 6e4;
const SOON = 10 * MIN; // on peut entrer un peu avant l'heure
const REPEATS = [['', 'Une seule fois'], ['day', 'Du lundi au vendredi'], ['week', 'Chaque semaine']];
const ENDS = [15, 30, 45, 60, 90, 120, 180];
const long = (n) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${String(n % 60).padStart(2, '0')}` : ''}`);

export const meetEnd = (m) => m.at + m.mins * MIN;
export const meetOpen = (m) => Date.now() >= m.at - SOON && Date.now() < meetEnd(m); // c'est l'heure (ou presque)
export const meetsOf = (s) => s.channels.flatMap((c) => c.meets).sort((a, b) => a.at - b.at);
const find = (id) => { for (const s of S.spaces) for (const c of s.channels) { const m = c.meets.find((x) => x.id === id); if (m) return m; } return null; };
// Les prochaines fois d'une réunion qui se répète (la première est déjà dans m.at), pour le calendrier
export function meetNext(m, until) {
  const out = [];
  if (!m.repeat) return out;
  for (const d = new Date(m.at); ;) {
    d.setDate(d.getDate() + (m.repeat === 'week' ? 7 : 1));
    if (d.getTime() >= until) return out;
    if (m.repeat === 'week' || d.getDay() % 6) out.push(d.getTime());
  }
}
export const meetHours = (m) => `${hhmm(m.at)} à ${hhmm(meetEnd(m))}`;
const meetWhen = (m) => `${dayName(m.at)}, ${meetHours(m)}`;
const repeatText = (m) => (m.repeat ? REPEATS.find(([v]) => v === m.repeat)[1] : '');
// « Rejoindre », seulement quand c'est l'heure
const joinBtn = (m, cls = 'mark small') => (meetOpen(m) ? inHuddle(m.channelId) ? h('small', null, 'Tu y es') : btn('Rejoindre', (e) => { e.stopPropagation(); A.joinHuddle(m.channelId); }, cls) : null);
function answers(m) {
  if (meetEnd(m) < Date.now()) return null;
  const mine = m.yes.includes(S.me.uid) ? true : m.no.includes(S.me.uid) ? false : null;
  return h('div', { class: 'seg', role: 'group', 'aria-label': 'Ta réponse' }, [[true, 'Je viens'], [false, 'Je ne viens pas']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(mine === v), onclick: () => did('answerMeet', { meetId: m.id, yes: mine === v ? null : v }) }, l)));
}
function coming(m) {
  const n = m.yes.filter((u) => u !== S.me.uid).length;
  if (m.yes.includes(S.me.uid)) return n ? `tu viens, avec ${plural(n, 'autre personne', 'autres personnes')}` : 'tu viens';
  return n ? `${plural(n, 'personne vient', 'personnes viennent')}, et toi ?` : 'qui vient ?';
}
// La date comme sur un éphéméride : le jour en grand, le mois dessous
function leaf(at) {
  const d = new Date(at);
  return h('span', { class: 'leaf', 'aria-hidden': 'true' }, h('b', null, d.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')), h('strong', null, String(d.getDate())));
}

// ---------- Dans un canal : le message qui l'annonce ----------
export function meetCard(msg) {
  const m = msg.meet;
  if (m.gone) return h('div', { class: 'meet gone' }, icon('cal'), h('div', { class: 'grow' }, h('s', null, msg.text), h('small', null, 'Réunion annulée')));
  return h('div', { class: 'meet' }, leaf(m.at), h('div', { class: 'grow' },
    h('button', { type: 'button', class: 'plainbtn', onclick: () => openMeet(m.id) }, h('strong', null, m.title), h('span', null, meetWhen(m)), m.repeat ? h('small', null, repeatText(m)) : null),
    h('div', { class: 'row wrap' }, joinBtn(m), answers(m), m.yes.length ? h('span', { class: 'avs', title: `Viennent : ${m.yes.map(nameOf).join(', ')}` }, m.yes.slice(0, 6).map((u) => avatar(u, 'xs'))) : null)));
}
// Ce qui change avec l'heure, pour redessiner la carte au bon moment
export const meetSig = (m) => (m && !m.gone ? [meetOpen(m), meetEnd(m) < Date.now(), dayName(m.at), inHuddle(m.channelId)] : 0);

// ---------- Sur la page Aujourd'hui ----------
export function meetRow(m) {
  const c = chan(m.channelId);
  const today = isoDay(new Date(m.at)) === isoDay();
  return h('div', { class: `line meetrow ${meetOpen(m) ? 'fired' : ''}` }, h('span', { class: 'hour' }, h('strong', null, hhmm(m.at)), h('small', null, today ? long(m.mins) : new Date(m.at).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }))),
    h('button', { type: 'button', class: 'plainbtn grow', onclick: () => openMeet(m.id) }, h('strong', null, m.title), h('small', null, `${chanLabel(c)}, ${coming(m)}`)), joinBtn(m));
}

// ---------- La fenêtre d'une réunion ----------
let shown = null; // celle qui est ouverte : { id, paint, close }
export function meetChanged(id) { if (shown?.id === id) { if (find(id)) shown.paint(); else shown.close(); } }
export function openMeet(id) {
  const box = h('div', { class: 'form' });
  if (!find(id)) return toast('Cette réunion n’existe plus.');
  const people = (label, uids) => (uids.length ? h('div', { class: 'who3' }, h('h3', null, label), uids.map((u) => h('span', { class: 'row' }, avatar(u, 'xs'), nameOf(u)))) : null);
  const d = dialog({ title: 'Réunion', cls: 'small', body: box, onclose: () => { shown = null; } });
  const paint = () => {
    const m = find(id), c = chan(m.channelId);
    const mine = m.createdBy === S.me.uid || isBoss(space(m.spaceId)) || c.kind === 'dm';
    fill(box, h('div', { class: 'meethead' }, leaf(m.at), h('div', { class: 'grow' }, h('h3', null, m.title), h('p', null, meetWhen(m)), m.repeat ? h('p', { class: 'mute' }, repeatText(m)) : null)),
      m.details ? h('p', { class: 'pre' }, m.details) : null,
      h('p', { class: 'mute' }, c.kind === 'dm' ? 'Avec ' : 'Dans ', h('button', { type: 'button', class: 'sublink', onclick: () => { d.close(); A.go({ channelId: c.id }); } }, chanLabel(c)), m.createdBy ? `, prévue par ${nameOf(m.createdBy)}.` : '.'),
      h('div', { class: 'row wrap' }, meetOpen(m) ? btn('Rejoindre', () => { d.close(); A.joinHuddle(c.id); }, 'mark') : null, answers(m)),
      people('Viennent', m.yes), people('Ne viennent pas', m.no), people('Pas encore répondu', c.members.filter((u) => !m.yes.includes(u) && !m.no.includes(u)).slice(0, 30)),
      mine ? h('div', { class: 'row end' }, btn('Annuler la réunion', async () => {
        if (await confirmBox({ title: 'Annuler cette réunion ?', text: `« ${m.title} » disparaît du calendrier${m.repeat ? ', cette fois et les suivantes' : ''}. Les membres sont prévenus.`, yes: 'Annuler la réunion', no: 'La garder' })) did('delMeet', { meetId: m.id });
      }, 'ghost danger left'), btn('Modifier', () => { d.close(); meetDialog({ meet: m }); }, 'ghost')) : null);
  };
  shown = { id, paint, close: d.close };
  paint();
}

// ---------- Prévoir ou changer une réunion ----------
export function meetDialog({ meet: m = null, channelId = null, day = '', title = '' }) {
  const s = space(m?.spaceId);
  const start = m ? new Date(m.at) : new Date(Math.ceil((Date.now() + 5 * MIN) / (30 * MIN)) * 30 * MIN);
  if (!m && day && day !== isoDay()) start.setTime(new Date(`${day}T10:00:00`).getTime());
  const opt = (list, val) => list.map(([v, l]) => h('option', { value: String(v), selected: String(v) === String(val) }, l));
  const f = {
    title: h('input', { type: 'text', maxlength: '120', required: true, value: m?.title || title, placeholder: 'Point d’équipe, appel client…' }),
    day: h('input', { type: 'date', required: true, value: isoDay(start), min: isoDay() }),
    hour: h('input', { type: 'time', required: true, value: hhmm(start), class: 'full' }),
    mins: h('select', null, opt([...new Set([...ENDS, m?.mins || 30])].sort((a, b) => a - b).map((n) => [n, long(n)]), m?.mins || 30)),
    repeat: h('select', null, opt(REPEATS, m?.repeat || '')),
    details: h('textarea', { rows: '3', maxlength: '2000', value: m?.details || '', placeholder: 'Ordre du jour, liens utiles…' }),
  };
  const open = s.channels.filter((c) => c.joined && !c.archived);
  const pick = channelId || m?.channelId || open.find((c) => c.home)?.id;
  const group = (label, list) => (list.length ? h('optgroup', { label }, opt(list.map((c) => [c.id, chanLabel(c)]), pick)) : null);
  f.chan = h('select', { disabled: !!m }, group('Canaux', open.filter((c) => c.kind !== 'dm').sort((a, b) => b.home - a.home || a.name.localeCompare(b.name, 'fr'))), group('Messages directs', open.filter((c) => c.kind === 'dm' && c.members.length > 1).sort((a, b) => chanName(a).localeCompare(chanName(b), 'fr'))));
  const save = h('button', { class: 'btn main', type: 'submit' }, m ? 'Enregistrer' : 'Prévoir la réunion');
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const v = { title: f.title.value, details: f.details.value, at: new Date(`${f.day.value}T${f.hour.value}`).getTime(), mins: Number(f.mins.value), repeat: f.repeat.value };
    save.disabled = true;
    const ok = m ? await did('editMeet', { meetId: m.id, patch: v }) : await ask('addMeet', { channelId: f.chan.value, meet: v });
    save.disabled = false;
    if (!ok) return;
    d.close();
    toast(m ? 'Réunion enregistrée' : `Réunion prévue : ${dayName(v.at, true)} à ${hhmm(v.at)}`, m ? null : { label: 'Voir', run: () => openMeet(ok.id) });
  } }, field('Titre', f.title), h('div', { class: 'two tight' }, field('Jour', f.day), field('Heure', f.hour), field('Durée', f.mins), field('Répéter', f.repeat)),
  field('Avec', f.chan, m ? null : 'Tous les membres reçoivent l’invitation, puis un rappel 10 minutes avant.'), field('Détails', f.details), h('div', { class: 'row end' }, save));
  const d = dialog({ title: m ? 'Modifier la réunion' : 'Prévoir une réunion', body: form });
  if (!m) f.title.focus();
}
