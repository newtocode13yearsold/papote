// Les pages de Papote Pro : Aujourd'hui, Activité, Fils, Tâches, Plus tard, Fichiers, Équipe, et la note d'un canal.
import { S, A, ask, did, chan, space, person, nameOf, avatar, canPost, chanLabel, chanName, dmOthers, rememberPeople, isBoss } from './etat.js';
import { h, put, fill, icon, iconBtn, btn, hhmm, when, ago, dayName, dayStart, isoDay, toast, menu, field, dialog, confirmBox, localClock, fileSize, plain, plural, minToTime } from './outils.js';
import { renderMsg, fileCard, showImage, keyed } from './messages.js';
import { flat } from './texte.js';

const empty = (ic, title, text, action) => h('div', { class: 'empty' }, h('span', { class: 'fold' }, icon(ic)), h('strong', null, title), h('p', null, text), action || null);
const goChan = (id) => A.go({ view: 'chan', channelId: id });

// ---------- Tâches ----------
export const STATES = [['todo', 'À faire'], ['doing', 'En cours'], ['done', 'Fini']];
export const PRIORITIES = [[2, 'Urgent'], [1, 'Normal'], [0, 'Quand on peut']];
export const isLate = (t) => t.due && t.state !== 'done' && t.due < isoDay();
export async function loadTasks(spaceId, force = false) {
  if (!S.tasks[spaceId] || force) S.tasks[spaceId] = (await ask('tasks', { spaceId })) || S.tasks[spaceId] || [];
  return S.tasks[spaceId];
}
const dueTag = (t) => t.due && h('span', { class: `due ${isLate(t) ? 'late' : t.due === isoDay() ? 'today' : ''}` }, icon('clock'), dayName(dayStart(t.due), true));
const toggleDone = (t) => did('editTask', { taskId: t.id, patch: { state: t.state === 'done' ? 'todo' : 'done' } });
const tick = (t) => h('button', { type: 'button', class: `tick ${t.state === 'done' ? 'on' : ''}`, 'aria-pressed': String(t.state === 'done'), title: t.state === 'done' ? 'Remettre à faire' : 'Marquer comme fini', 'aria-label': `Fini : ${t.title}`, onclick: (e) => { e.stopPropagation(); toggleDone(t); } }, icon('check'));

function taskCard(t, showChan) {
  const c = t.channelId && chan(t.channelId);
  return h('article', { class: `task p${t.priority} ${t.state === 'done' ? 'done' : ''}`, draggable: true, 'data-id': t.id, tabindex: '0', onclick: () => A.taskDialog({ task: t }), onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) A.taskDialog({ task: t }); },
    ondragstart: (e) => { e.dataTransfer.setData('text/papote-task', t.id); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('drag'); }, ondragend: (e) => e.currentTarget.classList.remove('drag') },
  tick(t), h('div', null, h('p', null, t.title), h('div', { class: 'meta' }, t.priority === 2 && t.state !== 'done' ? h('span', { class: 'urgent' }, 'Urgent') : null, dueTag(t), showChan && c ? h('span', null, `#${c.name}`) : null, t.details ? h('span', { title: 'Il y a des détails' }, icon('list')) : null)),
  t.assignee ? h('span', { title: nameOf(t.assignee) }, avatar(t.assignee, 'xs')) : null);
}
const filter = { mine: false }; // « Pour moi » reste choisi quand on change de page
export function tasksView(box, channelId = null) {
  const spaceId = S.at.spaceId;
  const cols = STATES.map(([state, label]) => {
    const list = h('div', { class: 'list' });
    const count = h('small');
    const input = h('input', { type: 'text', maxlength: '200', placeholder: 'Ajouter une tâche', 'aria-label': `Ajouter une tâche dans « ${label} »`, onkeydown: async (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      const title = input.value; input.value = '';
      const task = { title, state, ...(filter.mine ? { assignee: S.me.uid } : {}) };
      if (!(await did('addTask', { spaceId, channelId, task }))) input.value = title;
    } });
    const col = h('section', { class: `col ${state}`, 'aria-label': label }, h('header', null, h('h3', null, label), count), input, list);
    // Déposer une tâche ici (glisser-déposer)
    const before = (y) => [...list.querySelectorAll('.task:not(.drag)')].find((el) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; });
    const clear = () => { col.classList.remove('over'); list.querySelectorAll('.above').forEach((x) => x.classList.remove('above')); };
    col.addEventListener('dragover', (e) => { if (!e.dataTransfer.types.includes('text/papote-task')) return; e.preventDefault(); clear(); col.classList.add('over'); before(e.clientY)?.classList.add('above'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) clear(); });
    col.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('text/papote-task');
      const next = before(e.clientY);
      clear();
      if (!id) return;
      e.preventDefault();
      const all = S.tasks[spaceId];
      const here = [...list.querySelectorAll('.task')].map((el) => all.find((t) => t.id === el.dataset.id)).filter((t) => t && t.id !== id);
      const i = next ? here.findIndex((t) => t.id === next.dataset.id) : here.length;
      const a = here[i - 1]?.pos, b = here[i]?.pos;
      const pos = a == null ? (b ?? 1) - 1 : b == null ? a + 1 : (a + b) / 2;
      const t = all.find((x) => x.id === id);
      Object.assign(t, { state, pos }); // tout de suite à l'écran, le serveur confirme après
      paint();
      did('editTask', { taskId: id, patch: { state, pos } }).then((ok) => { if (!ok) loadTasks(spaceId, true).then(paint); });
    });
    return { state, list, count, col };
  });
  const mine = h('div', { class: 'seg', role: 'group', 'aria-label': 'Quelles tâches' }, [[false, 'Toutes'], [true, 'Pour moi']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(filter.mine === v), onclick: () => { filter.mine = v; [...mine.children].forEach((b, i) => b.setAttribute('aria-pressed', String(!!i === v))); paint(); } }, l)));
  fill(box, h('div', { class: 'boardbar' }, mine, btn('Nouvelle tâche', () => A.taskDialog({ channelId }), 'main small')), h('div', { class: 'board' }, cols.map((c) => c.col)));
  function paint() {
    const all = (S.tasks[spaceId] || []).filter((t) => (!channelId || t.channelId === channelId) && (!filter.mine || t.assignee === S.me.uid)).sort((a, b) => a.pos - b.pos);
    for (const c of cols) {
      let list = all.filter((t) => t.state === c.state);
      if (c.state === 'done') list = list.sort((a, b) => b.doneAt - a.doneAt);
      c.count.textContent = list.length || '';
      keyed(c.list, list.map((t) => ({ key: t.id, sig: JSON.stringify([t, S.peopleRev, isoDay()]), make: () => taskCard(t, !channelId) })));
    }
  }
  loadTasks(spaceId).then(paint);
  return { paintTasks: paint };
}

export function taskDialog({ task: t = null, title = '', channelId = null, msgId = null, due = '' }) {
  const s = space(t?.spaceId);
  const f = {};
  const opts = (list, val) => list.map(([v, l]) => h('option', { value: String(v), selected: String(v) === String(val) }, l));
  f.title = h('input', { type: 'text', maxlength: '200', required: true, value: t?.title || title });
  f.details = h('textarea', { rows: '4', maxlength: '4000', value: t?.details || '', placeholder: 'Ce qu’il faut savoir, les liens utiles…' });
  f.state = h('select', null, opts(STATES, t?.state || 'todo'));
  f.priority = h('select', null, opts(PRIORITIES, t?.priority ?? 1));
  f.due = h('input', { type: 'date', value: t?.due || due });
  f.channel = h('select', { disabled: !!t || !!msgId }, opts([['', 'Tout l’espace'], ...s.channels.filter((c) => c.kind !== 'dm' && c.joined && !c.archived || c.id === (t?.channelId || channelId)).map((c) => [c.id, `#${c.name}`])], t ? t.channelId || '' : channelId || ''));
  f.assignee = h('select');
  const paintWho = () => {
    const c = f.channel.value && chan(f.channel.value);
    const uids = c?.kind === 'private' ? c.members : s.members.map((m) => m.uid);
    const cur = f.assignee.value || t?.assignee || '';
    fill(f.assignee, opts([['', 'Personne'], [S.me.uid, `${S.me.name} (moi)`], ...uids.filter((u) => u !== S.me.uid).map((u) => [u, nameOf(u)])], cur));
  };
  paintWho();
  f.channel.addEventListener('change', paintWho);
  const save = h('button', { class: 'btn main', type: 'submit' }, t ? 'Enregistrer' : 'Créer la tâche');
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    const v = { title: f.title.value, details: f.details.value, state: f.state.value, priority: Number(f.priority.value), due: f.due.value || null, assignee: f.assignee.value || null };
    save.disabled = true;
    const ok = t ? await did('editTask', { taskId: t.id, patch: v }) : await did('addTask', { spaceId: s.id, channelId: f.channel.value || null, msgId, task: v });
    save.disabled = false;
    if (ok) { d.close(); if (!t) toast('Tâche créée', { label: 'Voir', run: () => A.go({ view: 'tasks' }) }); }
  } }, field('Titre', f.title), field('Détails', f.details),
  h('div', { class: 'two' }, field('Pour qui', f.assignee), field('Pour quand', f.due), field('État', f.state), field('Priorité', f.priority)), field('Canal', f.channel, t || msgId ? null : 'Dans un canal privé, seuls ses membres voient la tâche.'),
  t ? h('p', { class: 'mute' }, `Créée par ${t.createdBy ? nameOf(t.createdBy) : 'un compte supprimé'}, ${ago(t.createdAt)}. `, t.msgId ? h('button', { type: 'button', class: 'sublink', onclick: () => { d.close(); A.jump(t.channelId, t.msgId); } }, 'Voir le message') : null) : null,
  h('div', { class: 'row end' }, t && (t.createdBy === S.me.uid || t.assignee === S.me.uid || isBoss(s)) ? btn('Supprimer', async () => {
    if (await confirmBox({ title: 'Supprimer cette tâche ?', text: `« ${t.title} » disparaît pour toute l’équipe.`, yes: 'Supprimer' }) && await did('delTask', { taskId: t.id })) d.close();
  }, 'ghost danger left') : null, save));
  const d = dialog({ title: t ? 'Tâche' : 'Nouvelle tâche', body: form });
  if (!t) f.title.focus();
}

// ---------- Aujourd'hui ----------
// L'agenda : les 7 jours qui viennent, avec les tâches de toute l'équipe (les miennes surlignées), mes rappels et mes messages programmés
function weekPage(s) {
  const names = new Set(s.channels.map((c) => c.id));
  const open = (S.tasks[s.id] || []).filter((t) => t.due && t.state !== 'done');
  return h('div', { class: 'week', role: 'list', tabindex: '0', 'aria-label': 'Les 7 prochains jours' }, Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i);
    const iso = isoDay(d);
    const label = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const here = (at) => isoDay(new Date(at)) === iso;
    return h('div', { class: `wday ${i ? '' : 'now'}`, role: 'listitem', 'aria-label': label },
      h('header', null, h('span', null, i ? d.toLocaleDateString('fr-FR', { weekday: 'long' }) : 'Aujourd’hui'), h('strong', null, String(d.getDate())), iconBtn('plus', `Ajouter une tâche pour ${i ? label : 'aujourd’hui'}`, () => A.taskDialog({ due: iso }))),
      open.filter((t) => t.due === iso).sort((a, b) => (b.assignee === S.me.uid) - (a.assignee === S.me.uid) || b.priority - a.priority).map((t) => h('button', { type: 'button', class: `wk ${t.assignee === S.me.uid ? 'mine' : ''}`, title: `${t.title}${t.assignee ? ` (${nameOf(t.assignee)})` : ''}`, onclick: () => A.openTask(t.id) },
        t.assignee ? avatar(t.assignee, 'xs') : icon('task'), h('span', null, t.title))),
      S.reminders.filter((r) => !r.fired && r.spaceId === s.id && here(r.at)).map((r) => h('button', { type: 'button', class: 'wk mine', title: `Rappel : ${r.text}`, onclick: () => A.go({ view: 'later' }) }, icon('clock'), h('span', null, `${hhmm(r.at)} ${r.text}`))),
      S.scheduled.filter((r) => names.has(r.channelId) && here(r.at)).map((r) => h('button', { type: 'button', class: 'wk mine', title: `Message programmé : ${r.text}`, onclick: () => A.go({ view: 'later' }) }, icon('send'), h('span', null, `${hhmm(r.at)} ${flat(r.text)}`))));
  }));
}
export function todayView(box) {
  const s = space();
  function paint() {
    const now = new Date();
    const hello = now.getHours() < 5 || now.getHours() >= 18 ? 'Bonsoir' : 'Bonjour';
    const mine = (S.tasks[s.id] || []).filter((t) => t.assignee === S.me.uid && t.state !== 'done').sort((a, b) => (a.due || '9') < (b.due || '9') ? -1 : 1);
    const soon = isoDay(new Date(Date.now() + 7 * 864e5));
    const groups = [['En retard', mine.filter(isLate)], ['Pour aujourd’hui', mine.filter((t) => t.due === isoDay())], ['Dans la semaine', mine.filter((t) => t.due > isoDay() && t.due <= soon)], ['Plus tard ou sans date', mine.filter((t) => !t.due || t.due > soon)]];
    const live = space(s.id);
    if (!live) return;
    const unread = live.channels.filter((c) => c.joined && !c.archived && c.unread && c.notif !== 'none').sort((a, b) => (b.kind === 'dm') - (a.kind === 'dm') || b.mentions - a.mentions || b.lastAt - a.lastAt);
    const fired = S.reminders.filter((r) => r.fired && r.spaceId === s.id);
    const around = live.members.map((m) => m.uid).filter((u) => u !== S.me.uid && person(u).online);
    const meets = live.channels.filter((c) => S.huddles[c.id]);
    const steps = [
      live.members.length < 2 && live.code && ['people', 'Invite ton équipe', 'Choisis tes amis Papote, ou envoie un lien.', () => A.inviteDialog()],
      live.channels.filter((c) => c.kind !== 'dm').length < 3 && ['hash', 'Crée un canal pour un projet', 'Un sujet = un canal : on s’y retrouve mieux.', () => A.newChanDialog()],
      !S.tasks[s.id]?.length && ['task', 'Note ta première tâche', 'Avec une date et quelqu’un qui s’en occupe.', () => A.taskDialog({})],
      !S.me.title && ['user', 'Dis ce que tu fais dans l’équipe', 'Ton poste s’affiche à côté de ton nom.', () => A.profileDialog()],
    ].filter(Boolean);
    const keep = [box.scrollTop, box.querySelector('.week')?.scrollLeft || 0]; // la page se redessine sans bouger
    fill(box, h('div', { class: 'page today' },
      h('header', { class: 'hello' }, h('div', { class: 'grow' }, h('h1', null, `${hello} ${S.me.name.split(' ')[0]}`), h('p', null, now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))),
        around.length ? h('button', { type: 'button', class: 'around', onclick: () => A.go({ view: 'people' }) }, h('span', { class: 'avs' }, around.slice(0, 5).map((u) => avatar(u, '', true))), h('span', null, around.length === 1 ? `${nameOf(around[0]).split(' ')[0]} est là` : `${around.length} en ligne`)) : null),
      S.invites.length ? h('section', null, h('h2', null, S.invites.length > 1 ? 'Invitations' : 'Invitation'), A.inviteCards()) : null,
      fired.length ? h('section', null, h('h2', null, 'Rappels'), fired.map(reminderRow)) : null,
      meets.length ? h('section', null, h('h2', null, 'Réunion en cours'), meets.map((c) => h('div', { class: 'line' }, h('span', { class: 'avs' }, S.huddles[c.id].members.map((m) => avatar(m.uid, 'xs'))), h('span', { class: 'grow' }, chanLabel(c)), S.huddles[c.id].members.some((m) => m.uid === S.me.uid) ? h('small', null, 'Tu y es') : btn('Rejoindre', () => A.joinHuddle(c.id), 'main small')))) : null,
      h('section', null, h('h2', null, 'La semaine de l’équipe'), weekPage(live)),
      h('div', { class: 'split' },
        h('section', null, h('h2', null, 'Mes tâches', mine.length ? h('small', null, String(mine.length)) : null),
          mine.length ? groups.filter(([, l]) => l.length).map(([label, l]) => [h('h3', { class: label === 'En retard' ? 'late' : '' }, label), l.map((t) => taskCard(t, true))])
            : h('p', { class: 'mute' }, 'Rien à faire pour l’instant. Les tâches qu’on te confie arrivent ici.')),
        h('section', null, h('h2', null, 'À lire', unread.length ? h('small', null, String(unread.length)) : null),
          unread.length ? unread.map((c) => h('button', { type: 'button', class: 'line', onclick: () => goChan(c.id) }, c.kind === 'dm' ? avatar(dmOthers(c)[0] || S.me.uid, 'xs', true) : icon(c.kind === 'private' ? 'lock' : 'hash'),
            h('span', { class: 'grow' }, h('strong', null, chanName(c)), h('small', null, `${plural(c.unread, 'nouveau message', 'nouveaux messages')}, ${ago(c.lastAt)}`)), c.mentions || c.kind === 'dm' ? h('b', { class: 'badge' }, String(c.kind === 'dm' ? c.unread : c.mentions)) : null))
            : h('p', { class: 'mute' }, 'Tu as tout lu.'))),
      steps.length ? h('section', null, h('h2', null, 'Pour bien démarrer'), h('div', { class: 'steps' }, steps.map(([ic, t, d, run]) => h('button', { type: 'button', onclick: run }, icon(ic), h('strong', null, t), h('small', null, d))))) : null));
    box.scrollTop = keep[0];
    box.querySelector('.week').scrollLeft = keep[1];
  }
  paint();
  loadTasks(s.id).then(paint);
  return { paintTasks: paint, paintSide: paint };
}

// ---------- Activité ----------
export function activityView(box) {
  const load = async () => {
    const d = await ask('activity', { spaceId: S.at.spaceId });
    if (!d) return;
    rememberPeople(d.people);
    const what = { mention: ['at', 't’a mentionné'], reply: ['thread', 'a répondu dans un fil'], reaction: ['smile', 'a réagi à ton message'], task: ['task', 't’a confié une tâche'], added: ['hash', 't’a ajouté à un canal'] };
    fill(box, h('div', { class: 'page narrow' }, h('h1', null, 'Activité'), d.list.length ? h('div', null, d.list.map((a) => {
      const c = a.channelId && chan(a.channelId);
      return h('button', { type: 'button', class: `act ${a.seen ? '' : 'new'}`, onclick: () => (a.kind === 'task' ? A.openTask(a.taskId) : a.msgId ? A.jump(a.channelId, a.msgId, a.kind === 'reply') : goChan(a.channelId)) },
        avatar(a.uid), h('span', { class: 'grow' }, h('span', null, h('strong', null, nameOf(a.uid)), ` ${what[a.kind][1]}`, c ? ` (${chanLabel(c)})` : ''), h('span', { class: 'tx1' }, a.kind === 'reaction' ? h('span', { class: 'bigmoji' }, a.text) : flat(a.text))), h('time', null, ago(a.at)));
    })) : empty('at', 'Rien pour l’instant', 'Quand quelqu’un te mentionne, te répond ou te confie une tâche, c’est ici.')));
  };
  load();
  return { onActivity: (n) => { if (n) load(); } };
}

// ---------- Fils ----------
export function threadsView(box) {
  const load = async () => {
    const d = await ask('threads', { spaceId: S.at.spaceId });
    if (!d) return;
    rememberPeople(d.people);
    fill(box, h('div', { class: 'page narrow' }, h('h1', null, 'Fils'), d.list.length ? d.list.map(({ root, last, unread }) => h('section', { class: `tcard ${unread ? 'new' : ''}` },
      h('header', null, h('button', { type: 'button', class: 'sublink', onclick: () => A.jump(root.channelId, root.id) }, chanLabel(chan(root.channelId))), unread ? h('b', { class: 'badge' }, 'Nouveau') : null),
      renderMsg(root, { where: 'list' }), root.replies > last.length ? h('p', { class: 'mute' }, `${plural(root.replies - last.length, 'réponse')} avant`) : null, last.map((m) => renderMsg(m, { where: 'list' })),
      btn('Ouvrir le fil', () => A.pane({ type: 'thread', id: root.id }), 'ghost small')))
      : empty('thread', 'Aucun fil suivi', 'Réponds à un message « dans un fil » : la discussion reste rangée dessous, et tu la retrouves ici.')));
  };
  load();
  return { onThreads: load };
}

// ---------- Plus tard : rappels, messages programmés, messages gardés ----------
function reminderRow(r) {
  return h('div', { class: `line ${r.fired ? 'fired' : ''}` }, icon('clock'), h('span', { class: 'grow' }, h('strong', null, flat(r.text)), h('small', null, r.fired ? `C’était pour ${when(r.at)}` : when(r.at))),
    r.msgId ? btn('Voir', () => A.jump(r.channelId, r.msgId), 'ghost small') : null,
    r.fired ? btn('Encore 1 h', async () => { if (await did('remind', { spaceId: r.spaceId, msgId: r.msgId, text: r.text, at: Date.now() + 36e5 })) did('unremind', { reminderId: r.id }); }, 'ghost small') : null,
    btn(r.fired ? 'C’est fait' : 'Annuler', () => did('unremind', { reminderId: r.id }), 'ghost small'));
}
export function laterView(box) {
  const saved = h('div');
  const top = h('div', { class: 'secs' });
  const paint = () => {
    const rem = S.reminders.filter((r) => r.spaceId === S.at.spaceId).sort((a, b) => b.fired - a.fired || a.at - b.at);
    const sch = S.scheduled.filter((x) => chan(x.channelId)?.spaceId === S.at.spaceId);
    fill(top, h('section', null, h('h2', null, 'Rappels'), rem.length ? rem.map(reminderRow) : h('p', { class: 'mute' }, 'Aucun rappel.')),
      sch.length ? h('section', null, h('h2', null, 'Messages programmés'), sch.map((x) => h('div', { class: 'line' }, icon('send'), h('span', { class: 'grow' }, h('strong', null, flat(x.text)), h('small', null, `${chanLabel(chan(x.channelId))}, ${when(x.at)}`)),
        btn('Envoyer maintenant', () => did('unschedule', { schedId: x.id, now: true }), 'ghost small'), btn('Annuler', () => did('unschedule', { schedId: x.id }), 'ghost small')))) : null);
  };
  const load = async () => {
    const d = await ask('savedList', { spaceId: S.at.spaceId });
    if (!d) return;
    rememberPeople(d.people);
    fill(saved, h('h2', null, 'Messages gardés'), d.list.length ? d.list.map((m) => h('div', { class: 'found' }, h('div', { class: 'row' }, h('small', { class: 'grow' }, chanLabel(chan(m.channelId))), btn('C’est fait', () => did('save', { msgId: m.id, on: false }), 'ghost small')), renderMsg(m, { where: 'list' })))
      : h('p', { class: 'mute' }, 'Aucun message gardé. Dans le menu d’un message, choisis « Garder pour plus tard ».'));
  };
  fill(box, h('div', { class: 'page narrow' }, h('header', { class: 'row' }, h('h1', { class: 'grow' }, 'Plus tard'), btn('Nouveau rappel', () => A.remindDialog(null, ''), 'main small')), top, saved));
  paint(); load();
  return { paintLater: () => { paint(); load(); } };
}

// ---------- Fichiers ----------
export function filesView(box, channelId = null) {
  const out = h('div');
  let all = [];
  const paint = () => {
    const q = plain(input.value);
    const list = all.filter((f) => plain(`${f.name} ${nameOf(f.uid)}`).includes(q));
    const pics = list.filter((f) => f.w);
    const rest = list.filter((f) => !f.w);
    fill(out, !list.length ? empty('file', q ? 'Aucun fichier trouvé' : 'Pas encore de fichier', q ? 'Essaie un autre mot.' : 'Les fichiers envoyés dans les messages se rangent ici tout seuls.') : null,
      pics.length ? h('div', { class: 'gallery' }, pics.map((f) => h('button', { type: 'button', title: `${f.name}, ${nameOf(f.uid)}`, onclick: () => showImage(f) }, h('img', { src: `/api/pro/file/${f.channelId}/${f.id}`, alt: f.name, loading: 'lazy' })))) : null,
      rest.map((f) => h('div', { class: 'frow' }, fileCard(f), h('small', null, `${nameOf(f.uid)}, ${when(f.at)}${channelId ? '' : `, ${chanLabel(chan(f.channelId))}`}`), btn('Voir le message', () => A.jump(f.channelId, f.msgId), 'ghost small'))));
  };
  const input = h('input', { type: 'search', placeholder: 'Chercher un fichier ou une personne', 'aria-label': 'Chercher un fichier', oninput: paint });
  fill(box, h('div', { class: 'page' }, channelId ? null : h('h1', null, 'Fichiers'), input, out));
  ask('files', { spaceId: S.at.spaceId, channelId }).then((d) => { if (d) { rememberPeople(d.people); all = d.list; paint(); } });
  return {};
}

// ---------- L'équipe ----------
export const workText = (p) => {
  const names = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
  const days = p.workDays === '12345' ? 'du lundi au vendredi' : p.workDays === '1234567' ? 'tous les jours' : [...p.workDays].map((d) => names[d - 1]).join(', ');
  return days ? `${days}, de ${minToTime(p.workStart)} à ${minToTime(p.workEnd)}` : 'pas d’horaires';
};
export const openDm = async (uids) => { const r = await ask('openDm', { spaceId: S.at.spaceId, uids }); if (r) goChan(r.id); };
export function peopleView(box) {
  const out = h('div', { class: 'cards' });
  const paint = () => {
    const s = space();
    if (!s) return;
    const q = plain(input.value);
    const list = s.members.map((m) => ({ ...person(m.uid), role: m.role })).filter((p) => plain(`${p.name} ${p.username} ${p.title} ${p.company}`).includes(q)).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name, 'fr'));
    keyed(out, list.map((p) => ({ key: p.uid, sig: JSON.stringify([p, localClock(p)]), make: () => {
      const t = localClock(p);
      return h('article', { class: 'pcard' }, h('button', { type: 'button', class: 'plainbtn', onclick: () => A.pane({ type: 'person', uid: p.uid }) }, avatar(p.uid, 'l', true),
        h('strong', null, p.name), h('span', null, p.title || `@${p.username}`), p.status || p.emoji ? h('small', null, `${p.emoji} ${p.status}`) : h('small', null, `Heure locale : ${t.time}${t.working ? '' : ' (hors horaires)'}`), p.role !== 'member' ? h('small', { class: 'tag' }, p.role === 'owner' ? 'Propriétaire' : 'Admin') : null),
      btn(p.uid === S.me.uid ? 'Mes notes' : 'Message', () => openDm(p.uid === S.me.uid ? [] : [p.uid]), 'ghost small'));
    } })));
  };
  const input = h('input', { type: 'search', placeholder: 'Chercher un nom ou un poste', 'aria-label': 'Chercher une personne', oninput: paint });
  fill(box, h('div', { class: 'page' }, h('header', { class: 'row' }, h('h1', { class: 'grow' }, 'Équipe'), space().code ? btn('Inviter', () => A.inviteDialog(), 'main small') : null), input, out));
  paint();
  return { paintSide: paint };
}

// ---------- La note partagée d'un canal ----------
export function noteView(box, c) {
  let rev = -1, sent = '', timer = null, busy = false, dead = false;
  const state = h('small', { class: 'mute grow', role: 'status' });
  const ta = h('textarea', { class: 'note', maxlength: '60000', spellcheck: 'true', disabled: true, 'aria-label': `Note de ${chanLabel(c)}`, placeholder: 'Compte rendu, liens utiles, qui fait quoi… Tout le canal peut lire et modifier cette note.' });
  const by = (d) => { state.textContent = d.by ? `Modifiée par ${nameOf(d.by)}, ${ago(d.at)}` : d.rev ? '' : 'Vide pour l’instant'; };
  const take = (d) => { rev = d.rev; sent = d.text; ta.value = d.text; by(d); };
  async function save() {
    clearTimeout(timer); timer = null;
    if (busy || rev < 0 || ta.value === sent) return;
    busy = true;
    const text = ta.value;
    const r = await ask('saveNote', { channelId: c.id, text, rev });
    busy = false;
    if (!r) { state.textContent = 'Pas enregistré'; if (!dead) timer = setTimeout(save, 5000); return; }
    if (r.conflict) {
      if (dead) { toast('Quelqu’un a modifié la note en même temps : ta dernière modification n’a pas été enregistrée.'); return; }
      const d = dialog({ title: 'La note a changé', cls: 'small', body: [h('p', null, `${nameOf(r.by)} a modifié la note en même temps que toi. Quelle version garder ?`),
        h('div', { class: 'row end' }, btn('La sienne', () => { take({ ...r, at: Date.now() }); d.close(); }, 'ghost'), btn('La mienne', () => { rev = r.rev; d.close(); save(); }, 'main'))] });
      return;
    }
    rev = r.rev; sent = text;
    state.textContent = 'Enregistrée';
    if (ta.value !== text) timer = setTimeout(save, 800);
  }
  ta.addEventListener('input', () => { state.textContent = 'Enregistrement…'; clearTimeout(timer); timer = setTimeout(save, 800); });
  ta.addEventListener('blur', save);
  fill(box, h('div', { class: 'notebar' }, state, btn('Télécharger', () => {
    const a = h('a', { href: URL.createObjectURL(new Blob([ta.value], { type: 'text/plain;charset=utf-8' })), download: `note ${c.kind === 'dm' ? 'message direct' : c.name}.txt` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'ghost small')), ta);
  ask('note', { channelId: c.id }).then((d) => { if (d && !dead) { take(d); ta.disabled = !canPost(c); } });
  return {
    onNote: (d) => { if (d.channelId === c.id && d.rev > rev && !busy && ta.value === sent) { const p = ta.selectionStart; take(d); ta.setSelectionRange(p, p); } },
    leave: () => { dead = true; save(); },
  };
}

// ---------- Messages épinglés ----------
export function pinsView(box, c) {
  const load = async () => {
    const d = await ask('pins', { channelId: c.id });
    if (!d) return;
    rememberPeople(d.people);
    fill(box, h('div', { class: 'page narrow' }, d.list.length ? d.list.map((m) => h('div', { class: 'found' }, renderMsg(m, { where: 'list' }), canPost(c) ? h('div', { class: 'row end' }, btn('Désépingler', () => did('pinMsg', { msgId: m.id, pinned: false }), 'ghost small')) : null))
      : empty('pin', 'Rien d’épinglé', 'Épingle les messages importants : tout le canal les retrouve ici.')));
  };
  load();
  return { onPins: load };
}
