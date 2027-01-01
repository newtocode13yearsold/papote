// Répartir les tâches : celles qui n'ont personne, et de nouvelles, partagées entre plusieurs personnes.
// Tout se partage tout seul, à parts égales ; on change une ligne si on veut.
import { S, A, ask, chan, space, nameOf, avatar } from './etat.js';
import { h, put, iconBtn, btn, toast, dialog, plural, dayName, dayStart } from './outils.js';
import { loadTasks } from './vues.js';

const MAX = 100;       // pareil que le serveur
const ALL_UP_TO = 8;   // une petite équipe : tout le monde est choisi d'avance

export async function shareDialog(channelId = null) {
  const spaceId = S.at.spaceId;
  const tasks = await loadTasks(spaceId);
  const s = space(spaceId);
  if (!s) return;
  const canSee = (id) => { const c = id && chan(id); return c?.kind === 'private' ? c.members : s.members.map((m) => m.uid); };
  const label = (u) => (u === S.me.uid ? 'Moi' : nameOf(u));
  const team = [...canSee(channelId)].sort((a, b) => (b === S.me.uid) - (a === S.me.uid) || nameOf(a).localeCompare(nameOf(b), 'fr'));
  const load = new Map(team.map((u) => [u, tasks.filter((t) => t.assignee === u && t.state !== 'done').length]));
  const chosen = new Set(team.length <= ALL_UP_TO ? team : []);
  // Une ligne par tâche. hand : choisie à la main, le partage automatique n'y touche plus
  const rows = [];

  // ----- Les personnes : on touche pour mettre ou enlever -----
  const people = new Map(team.map((u) => {
    const badge = h('b', { class: 'badge' });
    const el = h('button', { type: 'button', class: 'pickwho', 'aria-pressed': String(chosen.has(u)), title: load.get(u) ? `A déjà ${plural(load.get(u), 'tâche')}` : 'N’a pas encore de tâche', onclick: () => {
      if (!chosen.delete(u)) chosen.add(u);
      el.setAttribute('aria-pressed', String(chosen.has(u)));
      share();
    } }, avatar(u, 'xs'), h('span', null, label(u)), badge);
    return [u, { el, badge }];
  }));

  // ----- Les tâches -----
  const fresh = h('div');  // les nouvelles d'abord, juste sous la case où on écrit
  const old = h('div');
  const addRow = (title, t = null) => {
    const r = { title, taskId: t?.id || null, who: canSee(t ? t.channelId : channelId), to: '', hand: false };
    const c = t?.channelId && !channelId ? chan(t.channelId) : null;
    const about = t && [t.priority === 2 ? 'Urgent' : '', t.due ? `pour ${dayName(dayStart(t.due), true)}` : '', c ? `#${c.name}` : ''].filter(Boolean).join(', ');
    r.select = h('select', { 'aria-label': `Pour qui : ${title}`, onchange: () => { r.to = r.select.value; r.hand = true; share(); } },
      h('option', { value: '', disabled: true }, 'Choisir'), team.filter((u) => r.who.includes(u)).map((u) => h('option', { value: u }, label(u))));
    // La croix l'enlève d'ici ; une tâche qui existait reste dans le tableau, sans personne
    r.el = h('div', { class: 'line' }, h('span', { class: 'grow' }, h('strong', null, title), about ? h('small', { class: 'mute' }, about) : null), r.select,
      iconBtn('x', t ? `Ne pas donner maintenant : ${title}` : `Retirer : ${title}`, () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); share(); }));
    rows.push(r);
    (t ? old : fresh).append(r.el);
  };
  // Une tâche, puis Entrée. Une liste collée (une par ligne) marche aussi.
  const input = h('input', { type: 'text', maxlength: '200', enterkeyhint: 'done', placeholder: 'Écris une tâche, puis Entrée', 'aria-label': 'Nouvelle tâche', oninput: () => share(),
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } },
    onpaste: (e) => {
      const text = e.clipboardData.getData('text');
      if (!text.trim().includes('\n')) return;
      e.preventDefault();
      addAll(text.split('\n'));
    } });
  const addAll = (lines) => {
    const titles = lines.map((x) => x.trim().slice(0, 200)).filter(Boolean);
    const room = MAX - rows.length;
    titles.slice(0, room).forEach((x) => addRow(x));
    if (titles.length > room) toast(`${MAX} tâches maximum d’un coup.`);
    share();
    return titles.length <= room;
  };
  const addTyped = () => { const ok = addAll([input.value]); if (ok) { input.value = ''; share(); } return ok; };

  // À parts égales entre les personnes choisies. À égalité, la tâche va à celle qui en a déjà le moins.
  // Les tâches que peu de gens peuvent prendre (canal privé) passent d'abord, sinon le partage tombe de travers.
  function share() {
    const now = new Map(team.map((u) => [u, 0])); // ce que chacun reçoit
    const give = (r) => { if (r.to) now.set(r.to, now.get(r.to) + 1); };
    rows.filter((r) => r.hand).forEach(give);
    const less = (a, b) => now.get(a) - now.get(b) || load.get(a) - load.get(b);
    for (const { r, able } of rows.filter((x) => !x.hand).map((x) => ({ r: x, able: team.filter((u) => chosen.has(u) && x.who.includes(u)) })).sort((a, b) => a.able.length - b.able.length)) {
      r.to = able.reduce((best, u) => (!best || less(u, best) < 0 ? u : best), '');
      give(r);
    }
    for (const r of rows) r.select.value = r.to;
    for (const [u, p] of people) p.badge.textContent = now.get(u) ? `+${now.get(u)}` : '';
    // Ce qui est encore dans la case compte aussi : le bouton l'ajoute avant d'envoyer
    const n = rows.filter((r) => r.to).length + (input.value.trim() && chosen.size ? 1 : 0);
    save.textContent = n ? `Donner ${plural(n, 'tâche')}` : !chosen.size ? 'Choisis des personnes' : 'Écris une tâche';
    save.disabled = !n;
  }

  const save = h('button', { type: 'submit', class: 'btn main' });
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    if (input.value.trim() && !addTyped()) return;
    const give = rows.filter((x) => x.taskId && x.to).map((x) => ({ taskId: x.taskId, assignee: x.to }));
    const add = rows.filter((x) => !x.taskId).map((x) => ({ title: x.title, assignee: x.to || null }));
    save.disabled = true;
    const r = await ask('shareTasks', { spaceId, channelId, give, add });
    save.disabled = false;
    if (!r) return;
    d.close();
    toast([r.given ? `${plural(r.given, 'tâche')} ${r.given > 1 ? 'données' : 'donnée'}.` : '', r.late ? `${plural(r.late, 'tâche')} laissée${r.late > 1 ? 's' : ''} de côté : quelqu’un s’en est déjà occupé.` : ''].filter(Boolean).join(' '));
  } });
  put(form,
    h('div', { class: 'sharers', role: 'group', 'aria-label': 'Entre qui' }, [...people.values()].map((p) => p.el),
      s.members.length < 2 ? btn('Inviter ton équipe', () => { d.close(); A.inviteDialog(); }, 'ghost small') : null),
    input, h('div', { class: 'sharelist' }, fresh, old),
    h('div', { class: 'row sharebar' }, h('small', { class: 'mute grow' }, 'Partagé à parts égales. Tu peux changer chaque ligne.'), save));

  tasks.filter((t) => !t.assignee && t.state !== 'done' && (!channelId || t.channelId === channelId))
    .sort((a, b) => b.priority - a.priority || a.pos - b.pos).slice(0, MAX - 20).forEach((t) => addRow(t.title, t)); // on garde de la place pour en écrire
  const d = dialog({ title: 'Répartir les tâches', body: form });
  share();
  input.focus();
}
