// Répartir les tâches : celles qui n'ont personne, et de nouvelles, partagées entre plusieurs personnes.
// La répartition se fait toute seule (d'abord ceux qui ont le moins de tâches), et on peut changer chaque ligne.
import { S, A, ask, chan, space, nameOf, avatar } from './etat.js';
import { h, put, iconBtn, btn, toast, dialog, field, plural, dayName, dayStart } from './outils.js';
import { loadTasks } from './vues.js';

const MAX = 100;       // pareil que le serveur
const ALL_UP_TO = 8;   // une petite équipe : tout le monde est coché d'avance

export async function shareDialog(channelId = null) {
  const spaceId = S.at.spaceId;
  const tasks = await loadTasks(spaceId);
  const s = space(spaceId);
  if (!s) return;
  const canSee = (id) => { const c = id && chan(id); return c?.kind === 'private' ? c.members : s.members.map((m) => m.uid); };
  const team = [...canSee(channelId)].sort((a, b) => (b === S.me.uid) - (a === S.me.uid) || nameOf(a).localeCompare(nameOf(b), 'fr'));
  const load = new Map(team.map((u) => [u, tasks.filter((t) => t.assignee === u && t.state !== 'done').length]));
  const chosen = new Set(team.length <= ALL_UP_TO ? team : []);
  // Une ligne par tâche. hand : choisie à la main, la répartition automatique n'y touche plus
  const rows = [];

  // ----- Entre qui -----
  const people = new Map(team.map((u) => {
    const badge = h('b', { class: 'badge' });
    const el = h('label', { class: 'line' },
      h('input', { type: 'checkbox', checked: chosen.has(u), onchange: (e) => { if (e.target.checked) chosen.add(u); else chosen.delete(u); share(); } }),
      avatar(u, 'xs'), h('span', { class: 'grow' }, h('strong', null, u === S.me.uid ? `${nameOf(u)} (moi)` : nameOf(u)), h('small', { class: 'mute' }, load.get(u) ? `${plural(load.get(u), 'tâche')} en cours` : 'Rien en cours')), badge);
    return [u, { el, badge }];
  }));

  // ----- Qui fait quoi -----
  const list = h('div', { class: 'sharelist' });
  const none = h('p', { class: 'mute' }, 'Toutes les tâches ont déjà quelqu’un. Écris-en de nouvelles juste au-dessus.');
  const addRow = (title, t = null) => {
    const r = { title, taskId: t?.id || null, who: canSee(t ? t.channelId : channelId), to: '', hand: false };
    const c = t?.channelId && !channelId ? chan(t.channelId) : null;
    const about = t ? [t.priority === 2 ? 'Urgent' : '', t.due ? `pour ${dayName(dayStart(t.due), true)}` : '', c ? `#${c.name}` : ''].filter(Boolean).join(', ') : 'Nouvelle';
    r.select = h('select', { 'aria-label': `Pour qui : ${title}`, onchange: () => { r.to = r.select.value; r.hand = true; share(); } },
      h('option', { value: '' }, 'Personne'), team.filter((u) => r.who.includes(u)).map((u) => h('option', { value: u }, u === S.me.uid ? `${nameOf(u)} (moi)` : nameOf(u))));
    r.el = h('div', { class: 'line' }, h('span', { class: 'grow' }, h('strong', null, title), about ? h('small', { class: 'mute' }, about) : null), r.select,
      t ? h('span', { class: 'gap' }) : iconBtn('x', `Retirer ${title}`, () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); share(); }));
    rows.push(r);
    list.append(r.el);
  };

  // ----- De nouvelles tâches -----
  const more = h('textarea', { rows: '3', placeholder: 'Réserver la salle\nFaire l’affiche\nAcheter à boire' });
  const addMore = () => {
    const titles = more.value.split('\n').map((x) => x.trim().slice(0, 200)).filter(Boolean);
    if (!titles.length) return;
    const fit = titles.slice(0, MAX - rows.length);
    fit.forEach((x) => addRow(x));
    more.value = titles.slice(fit.length).join('\n');
    if (more.value) toast(`${MAX} tâches maximum d’un coup.`);
    share();
  };

  // Chaque tâche va à la personne cochée qui en a le moins, en comptant ce qu'elle a déjà (à égalité : celle qui en reçoit le moins ici).
  // Les tâches que peu de gens peuvent prendre (canal privé) passent d'abord, sinon le partage tombe de travers.
  function share() {
    const now = new Map(load);
    const give = (r) => { if (r.to) now.set(r.to, now.get(r.to) + 1); };
    rows.filter((r) => r.hand).forEach(give);
    const less = (a, b) => now.get(a) - now.get(b) || load.get(b) - load.get(a);
    for (const { r, able } of rows.filter((x) => !x.hand).map((x) => ({ r: x, able: team.filter((u) => chosen.has(u) && x.who.includes(u)) })).sort((a, b) => a.able.length - b.able.length)) {
      r.to = able.reduce((best, u) => (!best || less(u, best) < 0 ? u : best), '');
      give(r);
    }
    for (const r of rows) r.select.value = r.to;
    for (const [u, p] of people) { const n = now.get(u) - load.get(u); p.badge.textContent = n ? `+${n}` : ''; }
    none.hidden = rows.length > 0;
    const n = rows.filter((r) => r.to).length;
    save.textContent = n ? `Confier ${plural(n, 'tâche')}` : 'Créer sans personne';
    save.hidden = !n && !rows.some((r) => !r.taskId);
  }

  const save = h('button', { type: 'submit', class: 'btn main' });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    if (more.value.trim()) { addMore(); toast('Tes nouvelles tâches sont dans la liste : vérifie qui fait quoi, puis confirme.'); return; }
    save.disabled = true;
    const r = await ask('shareTasks', { spaceId, channelId,
      give: rows.filter((x) => x.taskId && x.to).map((x) => ({ taskId: x.taskId, assignee: x.to })),
      add: rows.filter((x) => !x.taskId).map((x) => ({ title: x.title, assignee: x.to || null })) });
    save.disabled = false;
    if (!r) return;
    d.close();
    toast([r.given ? `${plural(r.given, 'tâche')} ${r.given > 1 ? 'confiées' : 'confiée'}.` : r.late ? '' : 'Tâches créées.', r.late ? `${plural(r.late, 'tâche')} laissée${r.late > 1 ? 's' : ''} de côté : quelqu’un s’en est déjà occupé.` : ''].filter(Boolean).join(' '));
  } });
  put(form,
    h('fieldset', null, h('legend', null, 'Entre qui ?'), h('div', { class: 'sharers' }, [...people.values()].map((p) => p.el)),
      s.members.length < 2 ? h('div', { class: 'row wrap' }, h('p', { class: 'mute' }, 'Il n’y a que toi dans cet espace pour l’instant.'), btn('Inviter ton équipe', () => { d.close(); A.inviteDialog(); }, 'ghost small')) : null),
    field('Nouvelles tâches', more, 'Une tâche par ligne.'), h('div', { class: 'row' }, btn('Ajouter à la liste', addMore, 'ghost small')),
    h('fieldset', null, h('legend', null, 'Qui fait quoi ?'), none, list),
    h('div', { class: 'row end sharebar' }, save));

  tasks.filter((t) => !t.assignee && t.state !== 'done' && (!channelId || t.channelId === channelId))
    .sort((a, b) => b.priority - a.priority || a.pos - b.pos).slice(0, MAX - 20).forEach((t) => addRow(t.title, t)); // on garde de la place pour en écrire
  const d = dialog({ title: 'Répartir les tâches', body: form });
  share();
}
