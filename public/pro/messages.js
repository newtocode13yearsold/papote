// Les messages : les afficher, leur menu, le fil de réponses, et la zone pour écrire.
import { api, newId } from '../api.js';
import { S, A, ask, did, chan, space, person, nameOf, avatar, isBoss, canPost, chanLabel, chanName, rememberPeople, errorText } from './etat.js';
import { h, put, fill, $, icon, iconBtn, btn, hhmm, when, toast, menu, pop, closePop, dialog, confirmBox, emojiPicker, copyText, fileSize, plain, plural, ago } from './outils.js';
import { rich, onlyEmoji, flat } from './texte.js';
import { meetCard, meetSig } from './agenda.js';

export const QUICK = ['👍', '✅', '👀', '🎉', '❤️', '😂'];
const touch = matchMedia('(hover: none)');
let editing = null; // le message que je suis en train de modifier

// Met à jour une liste en ne refaisant que ce qui a changé
export function keyed(box, items) {
  const old = box.keyed || new Map();
  const now = new Map();
  let ref = box.firstChild;
  for (const { key, sig, make, fresh } of items) {
    const o = old.get(key);
    const e = o?.sig === sig ? o : { sig, el: make() };
    if (e === o) fresh?.(o.el);
    now.set(key, e);
    if (e.el === ref) ref = ref.nextSibling; else box.insertBefore(e.el, ref);
  }
  while (ref) { const n = ref.nextSibling; ref.remove(); ref = n; }
  box.keyed = now;
}

// Les @pseudo et #canal cliquables dans un texte
export const ctx = {
  mention(name) {
    const low = name.toLowerCase();
    if (low === 'canal' || low === 'ici') return h('mark', { class: 'at me' }, `@${low}`);
    const p = Object.values(S.people).find((x) => x.username.toLowerCase() === low);
    if (!p) return null;
    return h('button', { type: 'button', class: `at ${p.uid === S.me.uid ? 'me' : ''}`, onclick: () => A.pane({ type: 'person', uid: p.uid }) }, `@${p.name}`);
  },
  channel(name) {
    const c = space()?.channels.find((x) => x.kind !== 'dm' && x.name === name.toLowerCase());
    return c ? h('button', { type: 'button', class: 'at', onclick: () => A.go({ view: 'chan', channelId: c.id }) }, `#${c.name}`) : null;
  },
};

// ---------- Fichiers ----------
const fileUrl = (f) => f.url || `/api/pro/file/${f.channelId}/${f.id}`;
export function fileCard(f) {
  return h('a', { class: 'file', href: fileUrl(f), download: f.name, target: '_blank', rel: 'noopener' },
    h('b', null, (f.name.match(/\.([a-z0-9]{1,5})$/i)?.[1] || 'doc').toUpperCase()), h('span', null, h('strong', null, f.name), h('small', null, fileSize(f.size))), icon('dl'));
}
export function showImage(f) {
  dialog({
    title: f.name, cls: 'photo', body: [h('img', { src: fileUrl(f), alt: f.name }),
      h('p', { class: 'row' }, h('span', { class: 'mute' }, `${nameOf(f.uid)}, ${when(f.at)} (${fileSize(f.size)})`), h('a', { class: 'btn ghost', href: fileUrl(f), download: f.name }, 'Télécharger'))],
  });
}
function filesOf(m) {
  if (!m.files.length) return null;
  const pics = m.files.filter((f) => f.w && f.type.startsWith('image/'));
  const rest = m.files.filter((f) => !pics.includes(f));
  return [
    pics.length ? h('div', { class: `pics ${pics.length > 1 ? 'many' : ''}` }, pics.map((f) => h('button', {
      type: 'button', title: `Agrandir ${f.name}`, onclick: () => showImage({ ...f, uid: m.uid, at: m.at }), style: { 'aspect-ratio': `${f.w} / ${f.h}`, '--w': `${Math.min(360, f.w, Math.round(300 * f.w / f.h))}px` },
    }, h('img', { src: fileUrl(f), alt: f.name, loading: 'lazy' })))) : null,
    rest.map((f) => (f.type.startsWith('video/') ? h('video', { src: fileUrl(f), controls: true, preload: 'metadata' })
      : f.type.startsWith('audio/') ? h('div', { class: 'sound' }, h('small', null, f.name), h('audio', { src: fileUrl(f), controls: true, preload: 'none' })) : fileCard(f))),
  ];
}

// ---------- Un sondage ----------
// Réponse libre : chacun écrit la sienne (ou les siennes) sur la carte. Quand une réponse arrive, on ne refait que la liste (fresh),
// pour ne pas couper celui qui est en train d'écrire.
const SHOWN = 5; // les dernières personnes qui ont répondu ; les autres se déplient
const EACH = 10; // réponses par personne, comme sur le serveur
const drafts = new Map(); // sondage ou réponse → ce que j'ai commencé à écrire
const redo = new Map(); // sondage → la réponse que je suis en train de changer
const unfolded = new Set();
function openPoll(m, live, where) {
  const key = `${where} ${m.id}`;
  const list = h('div', { class: 'anslist' });
  const own = h('div', { class: 'ansown' }); // mes réponses
  const place = h('div'); // de quoi en écrire une
  const foot = h('small');
  const el = h('div', { class: 'openq', 'data-q': key }, h('strong', null, m.text), m.poll.multi ? h('small', null, 'Plusieurs réponses possibles') : null, list, own, place, foot);
  const writing = document.activeElement?.closest('.openq')?.dataset.q === key;
  let seen = '', ownSeen = '';
  // Une personne, et tout ce qu'elle a répondu
  const row = (uid, lines) => h('div', { class: `ans ${uid === S.me.uid ? 'mine' : ''}` }, avatar(uid, 'xs'), h('div', { class: 'grow' }, h('b', null, nameOf(uid)), lines));
  const line = (a, tool) => h('div', { class: 'ansline' }, h('div', { class: 'tx' }, rich(a.text, { channel: ctx.channel })), tool);
  const drop = async (a, title, text) => { if (await confirmBox({ title, text, yes: 'Retirer' })) return did('dropAnswer', { msgId: m.id, answerId: a.id }); };
  const tools = (a) => {
    const c = chan(m.channelId);
    return iconBtn('more', `Options de la réponse de ${nameOf(a.uid)}`, (e) => menu(e.currentTarget, [
      { icon: 'copy', label: 'Copier la réponse', run: () => copyText(a.text, 'Réponse copiée') },
      { icon: 'flag', label: 'Signaler…', danger: true, run: () => A.reportDialog(m, a) },
      (m.uid === S.me.uid || (isBoss() && c?.kind !== 'dm')) && { icon: 'trash', label: 'Retirer', danger: true, run: () => drop(a, 'Retirer cette réponse ?', 'Elle disparaît du sondage pour tout le monde.') },
    ]));
  };
  // a : la réponse que je change ; sinon, on en écrit une nouvelle
  function form(a) {
    const id = a?.id || m.id;
    let busy = false;
    const stop = () => { redo.delete(m.id); drafts.delete(id); el.paint(m); };
    const send = async () => {
      const text = ta.value.trim();
      if (!text || busy) return;
      if (text === a?.text) return stop();
      busy = true;
      const sent = await did('answerPoll', { msgId: m.id, answerId: a?.id, text });
      busy = false;
      if (!sent) return;
      if (a) return stop();
      if (ta.value.trim() !== text) return; // il a déjà commencé la suivante
      drafts.delete(id);
      ta.value = '';
      ok.disabled = true;
      if (ta.isConnected) { grow(ta); ta.focus(); }
    };
    const ta = h('textarea', { rows: '1', maxlength: '500', placeholder: 'Écris ta réponse', 'aria-label': 'Ta réponse', value: drafts.get(id) ?? a?.text ?? '',
      oninput: () => { grow(ta); drafts.set(id, ta.value); ok.disabled = !ta.value.trim(); },
      onkeydown: (e) => {
        if (e.key === 'Escape' && a) { e.preventDefault(); e.stopPropagation(); stop(); }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch.matches) { e.preventDefault(); send(); }
      } });
    if (ta.value) setTimeout(() => grow(ta));
    const ok = btn(a ? 'Enregistrer' : 'Répondre', send, 'main small', { disabled: !ta.value.trim() });
    return h('div', { class: `ansform ${a ? 'redo' : ''}` }, ta, h('div', { class: 'row end' }, a ? [btn('Retirer', async () => { if (await drop(a, 'Retirer ta réponse ?', 'Tu pourras en écrire une autre.')) stop(); }, 'ghost small'), btn('Annuler', stop, 'ghost small')] : null, ok));
  }
  const focus = () => setTimeout(() => { const ta = el.querySelector('textarea'); if (ta) { grow(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.parentNode.scrollIntoView({ block: 'nearest' }); } });
  // now : le même sondage, avec les dernières réponses
  el.paint = (now) => {
    m = now;
    const c = chan(m.channelId);
    const can = live && c && canPost(c);
    const sig = JSON.stringify([m.poll.answers, can, unfolded.has(m.id), redo.get(m.id)]);
    if (sig === seen) return;
    seen = sig;
    const mine = m.poll.answers.filter((a) => a.uid === S.me.uid);
    const others = new Map(); // personne → ses réponses ; celle qui a répondu en dernier est en bas
    for (const a of m.poll.answers) if (a.uid !== S.me.uid) { const l = others.get(a.uid) || []; others.delete(a.uid); others.set(a.uid, [...l, a]); }
    const edited = can ? mine.find((a) => a.id === redo.get(m.id)) : null; // celle que je change
    const groups = [...others], fold = unfolded.has(m.id) || groups.length <= SHOWN + 1 ? 0 : groups.length - SHOWN;
    const hidden = groups.slice(0, fold).flatMap(([, l]) => l).length;
    fill(list, hidden ? h('button', { type: 'button', class: 'plainbtn moreans', onclick: () => { unfolded.add(m.id); el.paint(m); } }, `Voir les ${hidden} premières réponses`) : null, groups.slice(fold).map(([uid, l]) => row(uid, l.map((a) => line(a, live ? tools(a) : null)))));
    const ownSig = JSON.stringify([can, edited?.id, mine.map((a) => (a === edited ? a.id : [a.id, a.text]))]);
    if (ownSig !== ownSeen) {
      ownSeen = ownSig;
      fill(own, mine.length ? row(S.me.uid, mine.map((a) => (a === edited ? form(a) : line(a, can ? iconBtn('edit', 'Modifier ma réponse', () => { redo.set(m.id, a.id); el.paint(m); focus(); }) : null)))) : null);
    }
    // Le même champ sert pour la première réponse et les suivantes : on peut les enchaîner
    const want = can && !edited && (!mine.length || (m.poll.multi && mine.length < EACH));
    if (want !== !!place.firstChild) fill(place, want ? form() : null);
    if (want) {
      place.querySelector('textarea').placeholder = mine.length ? 'Écris une autre réponse' : 'Écris ta réponse';
      place.querySelector('button').textContent = mine.length ? 'Ajouter' : 'Répondre';
    }
    const n = m.poll.answers.length, folk = new Set(m.poll.answers.map((a) => a.uid)).size;
    foot.textContent = !n ? 'Personne n’a encore répondu' : plural(n, 'réponse') + (n > folk && folk > 1 ? ` de ${folk} personnes` : '');
  };
  el.paint(m);
  if (writing) focus();
  return el;
}
function pollOf(m, live, where) {
  if (m.poll.open) return openPoll(m, live, where);
  const total = new Set(m.poll.votes.flat()).size;
  return h('div', { class: 'poll' }, h('strong', null, m.text), h('small', null, m.poll.multi ? 'Plusieurs réponses possibles' : 'Une seule réponse'),
    m.poll.options.map((o, i) => {
      const v = m.poll.votes[i];
      const mine = v.includes(S.me.uid);
      return h('button', { type: 'button', class: mine ? 'mine' : '', 'aria-pressed': String(mine), title: v.map(nameOf).join(', ') || 'Personne pour l’instant', onclick: () => did('vote', { msgId: m.id, opt: i }), style: { '--p': total ? `${(v.length / total) * 100}%` : '0%' } },
        h('span', null, o), h('b', null, String(v.length)));
    }), h('small', null, total ? `${plural(total, 'personne a', 'personnes ont')} voté` : 'Personne n’a encore voté'));
}
function reactionsOf(m) {
  const list = Object.entries(m.reactions);
  if (!list.length) return null;
  return h('div', { class: 'reacts' }, list.map(([e, uids]) => h('button', {
    type: 'button', class: uids.includes(S.me.uid) ? 'mine' : '', title: uids.map(nameOf).join(', '), 'aria-label': `${e} : ${plural(uids.length, 'personne')}`, onclick: () => did('react', { msgId: m.id, emoji: e }),
  }, e, h('b', null, String(uids.length)))),
  h('button', { type: 'button', class: 'add', title: 'Ajouter une réaction', 'aria-label': 'Ajouter une réaction', onclick: (e) => emojiPicker(e.currentTarget, (x) => did('react', { msgId: m.id, emoji: x })) }, icon('smile')));
}
const msgSig = (m, extra = '') => JSON.stringify([m.poll?.open ? { ...m, poll: 0 } : m, extra, S.saved.has(m.id), editing === m.id, S.peopleRev, meetSig(m.meet)]);
// Un message dans une liste « keyed »
export const msgItem = (m, opts = {}) => ({ key: m.id, sig: msgSig(m, opts.compact), make: () => renderMsg(m, opts), fresh: m.poll?.open ? (el) => el.querySelector('.openq')?.paint(m) : null });

// where : 'chan', 'thread', ou 'list' (recherche, activité… : on clique pour y aller)
export function renderMsg(m, { compact = false, where = 'chan' } = {}) {
  const c = chan(m.channelId);
  if (m.kind === 'system') {
    return h('div', { class: 'msg sys', 'data-id': m.id }, h('span', null, h('strong', null, nameOf(m.uid)), ' ', m.text), h('time', null, hhmm(m.at)));
  }
  if (m.deleted) return h('div', { class: 'msg gone', 'data-id': m.id }, h('span', { class: 'gut' }), h('div', { class: 'bd' }, h('p', { class: 'mute' }, 'Message supprimé'), threadLink(m, where)));
  const p = person(m.uid);
  const live = where !== 'list' && !m.pending && !m.failed && c;
  const el = h('article', { class: `msg ${compact ? 'compact' : ''} ${m.mentions.includes(S.me.uid) ? 'forme' : ''} ${m.pending ? 'pending' : ''}`, 'data-id': m.id, tabindex: live ? '-1' : null },
    h('span', { class: 'gut' }, compact ? h('time', null, hhmm(m.at)) : h('button', { type: 'button', class: 'plainbtn', 'aria-label': `Profil de ${p.name}`, onclick: () => A.pane({ type: 'person', uid: m.uid }) }, avatar(m.uid))),
    h('div', { class: 'bd' },
      compact ? null : h('header', null, h('button', { type: 'button', class: 'who', onclick: () => A.pane({ type: 'person', uid: m.uid }) }, nameOf(m.uid)),
        p.emoji ? h('span', { title: p.status }, p.emoji) : null, p.title ? h('small', { class: 'job' }, p.title) : null, h('time', { title: new Date(m.at).toLocaleString('fr-FR') }, where === 'list' ? when(m.at) : hhmm(m.at)),
        m.pinned ? h('small', { class: 'tag' }, icon('pin'), 'Épinglé') : null, S.saved.has(m.id) ? h('small', { class: 'tag' }, icon('save'), 'Gardé') : null),
      editing === m.id ? editor(m) : m.poll ? pollOf(m, live, where) : m.meet ? meetCard(m) : m.text ? h('div', { class: `tx ${onlyEmoji(m.text) ? 'big' : ''}` }, rich(m.text, ctx)) : null,
      m.editedAt && editing !== m.id ? h('small', { class: 'mute' }, '(modifié)') : null,
      filesOf(m),
      m.failed ? h('p', { class: 'fail' }, `${m.failed} `, h('button', { type: 'button', onclick: () => resend(m) }, 'Renvoyer'), ' ', h('button', { type: 'button', onclick: () => A.dropLocal(m) }, 'Abandonner')) : null,
      reactionsOf(m), threadLink(m, where)));
  if (where === 'list') {
    el.classList.add('link');
    el.addEventListener('click', (e) => { if (!e.target.closest('a,button,video,audio')) A.jump(m.channelId, m.id, m.parentId); });
  }
  if (live) {
    if (canPost(c) && editing !== m.id) {
      put(el, h('div', { class: 'tools' },
        QUICK.slice(0, 3).map((e) => h('button', { type: 'button', class: 'ib', title: `Réagir ${e}`, 'aria-label': `Réagir ${e}`, onclick: () => did('react', { msgId: m.id, emoji: e }) }, e)),
        iconBtn('smile', 'Une autre réaction', (e) => emojiPicker(e.currentTarget, (x) => did('react', { msgId: m.id, emoji: x }))),
        where === 'chan' ? iconBtn('thread', 'Répondre dans un fil', () => A.pane({ type: 'thread', id: m.id })) : null,
        iconBtn('save', S.saved.has(m.id) ? 'Ne plus garder' : 'Garder pour plus tard', () => toggleSave(m), S.saved.has(m.id) ? 'on' : ''),
        iconBtn('more', 'Plus d’actions', (e) => msgMenu(m, c, where, e.currentTarget))));
    }
    holdMenu(el, (at) => msgMenu(m, c, where, el, at));
  }
  return el;
}
function threadLink(m, where) {
  if (!m.replies || where !== 'chan') return null;
  return h('button', { type: 'button', class: 'thl', onclick: () => A.pane({ type: 'thread', id: m.id }) },
    h('span', { class: 'avs' }, m.repliers.map((u) => avatar(u, 'xs'))), h('strong', null, plural(m.replies, 'réponse')), h('small', null, `la dernière ${ago(m.lastReply)}`));
}
// Clic droit (ordi) ou appui long (téléphone)
function holdMenu(el, open) {
  let timer = null, x = 0, y = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('contextmenu', (e) => {
    if (e.target.closest('a,img,video,textarea') || String(getSelection())) return;
    e.preventDefault();
    if (!touch.matches) open({ x: e.clientX, y: e.clientY });
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || e.target.closest('textarea')) return;
    x = e.clientX; y = e.clientY;
    timer = setTimeout(() => {
      navigator.vibrate?.(15);
      // Le doigt qui se relève ne doit pas cliquer sur ce qu'il y a dessous
      addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); }, { capture: true, once: true });
      setTimeout(() => open({ x, y }), 10);
    }, 450);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
  for (const n of ['pointerup', 'pointercancel']) el.addEventListener(n, stop);
}

const toggleSave = async (m) => { const on = !S.saved.has(m.id); if (await did('save', { msgId: m.id, on })) toast(on ? 'Gardé dans « Plus tard »' : 'Retiré de « Plus tard »'); };
export const msgLink = (m) => `${location.origin}/pro/#s=${chan(m.channelId).spaceId}&c=${m.channelId}&m=${m.id}`;

function msgMenu(m, c, where, anchor, at) {
  const mine = m.uid === S.me.uid;
  const ok = canPost(c);
  const el = menu(anchor, [
    ok && where === 'chan' && { icon: 'thread', label: 'Répondre dans un fil', run: () => A.pane({ type: 'thread', id: m.id }) },
    ok && mine && m.kind === 'text' && { icon: 'edit', label: 'Modifier', run: () => startEdit(m) },
    { icon: 'save', label: S.saved.has(m.id) ? 'Ne plus garder' : 'Garder pour plus tard', run: () => toggleSave(m) },
    { icon: 'clock', label: 'Me le rappeler…', run: () => A.remindDialog(m) },
    { icon: 'task', label: 'En faire une tâche…', run: () => A.taskDialog({ title: flat(m.text).slice(0, 200), channelId: c.kind === 'dm' ? null : c.id, msgId: c.kind === 'dm' ? null : m.id }) },
    ok && { icon: 'pin', label: m.pinned ? 'Désépingler' : 'Épingler dans le canal', run: () => did('pinMsg', { msgId: m.id, pinned: !m.pinned }) },
    '-',
    m.text && { icon: 'copy', label: 'Copier le texte', run: () => copyText(m.text, 'Texte copié') },
    { icon: 'link', label: 'Copier le lien', run: () => copyText(msgLink(m), 'Lien copié') },
    ok && where === 'chan' && { icon: 'eye', label: 'Marquer comme non lu', run: () => A.markUnread(m) },
    '-',
    !mine && { icon: 'flag', label: 'Signaler…', danger: true, run: () => A.reportDialog(m) },
    ok && (mine || (isBoss() && c.kind !== 'dm')) && {
      icon: 'trash', label: 'Supprimer', danger: true,
      run: async () => { if (await confirmBox({ title: 'Supprimer ce message ?', text: 'Il disparaît pour tout le monde. On ne peut pas revenir en arrière.', yes: 'Supprimer' })) did('del', { msgId: m.id }); },
    },
  ], { at });
  if (el && ok) {
    el.prepend(h('div', { class: 'quick' }, QUICK.map((e) => h('button', { type: 'button', 'aria-label': `Réagir ${e}`, onclick: () => { closePop(); did('react', { msgId: m.id, emoji: e }); } }, e)),
      iconBtn('plus', 'Une autre réaction', () => emojiPicker(anchor, (x) => did('react', { msgId: m.id, emoji: x }), { at: at || undefined }))));
  }
}

// ---------- Modifier un message ----------
export function startEdit(m) { editing = m.id; A.paintMsgs(); paintThread(); }
function editor(m) {
  const done = () => { editing = null; A.paintMsgs(); paintThread(); };
  const save = async () => {
    const text = ta.value.trim();
    if (text === m.text) return done();
    if (!text && !m.files.length) return toast('Le message est vide. Pour l’enlever, supprime-le.');
    if (await did('edit', { msgId: m.id, text })) done();
  };
  const ta = h('textarea', { rows: '1', maxlength: '10000', 'aria-label': 'Modifier le message', value: m.text, oninput: () => grow(ta), onkeydown: (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch.matches) { e.preventDefault(); save(); }
  } });
  setTimeout(() => { grow(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
  return h('div', { class: 'editor' }, ta, h('div', { class: 'row end' }, btn('Annuler', done, 'ghost small'), btn('Enregistrer', save, 'main small')));
}
function grow(ta) { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight + 2, innerHeight * 0.4)}px`; }

// ---------- Envoyer ----------
export async function sendMsg(c, { text = '', parentId = null, files = [], poll = null }) {
  const m = {
    id: newId(), seq: Number.MAX_SAFE_INTEGER, channelId: c.id, uid: S.me.uid, kind: poll ? 'poll' : 'text', text: poll ? poll.q : text, at: Date.now(), parentId, replies: 0, repliers: [],
    mentions: [], reactions: {}, files: files.map((f) => ({ ...f, channelId: c.id })), pending: true, raw: { text, files: files.map((f) => f.id), poll },
    ...(poll ? { poll: { ...poll, votes: poll.options.map(() => []), answers: [] } } : {}),
  };
  A.addMsg(m);
  A.toBottom(parentId);
  await push(m);
}
async function push(m) {
  try {
    A.addMsg(await api.call('send', { channelId: m.channelId, mid: m.id, parentId: m.parentId, ...m.raw }, { retry: true }));
  } catch (err) {
    if (err.code === 'logged-out') return;
    A.addMsg({ ...m, pending: false, failed: errorText(err) });
  }
}
function resend(m) { const again = { ...m, failed: null, pending: true, at: Date.now() }; A.addMsg(again); push(again); }

function upload(c, file, onprogress) {
  const xhr = new XMLHttpRequest();
  const promise = (async () => {
    let w = '', hh = '';
    if (/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { try { const b = await createImageBitmap(file); w = b.width; hh = b.height; b.close(); } catch {} }
    const q = new URLSearchParams({ channel: c.id, name: file.name || 'image.png', type: file.type, w, h: hh });
    return new Promise((resolve, reject) => {
      xhr.onload = () => { let d = {}; try { d = JSON.parse(xhr.responseText); } catch {} if (d.id) resolve({ id: d.id, name: file.name || 'image.png', type: file.type || 'application/octet-stream', size: file.size, w: w || null, h: hh || null }); else reject({ code: d.error }); };
      xhr.onerror = () => reject({ code: 'network' });
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onprogress(e.loaded / e.total); };
      xhr.open('POST', `/api/pro/upload?${q}`);
      xhr.send(file);
    });
  })();
  return { promise, cancel: () => xhr.abort() };
}

// ---------- La zone pour écrire ----------
const COMMANDS = [
  ['tache', 'Créer une tâche', 'titre', (c, a) => A.taskDialog({ title: a, channelId: c.kind === 'dm' ? null : c.id })],
  ['rappel', 'Me rappeler quelque chose', 'appeler le client', (c, a) => A.remindDialog(null, a)],
  ['sondage', 'Poser une question à tout le monde', 'question', (c, a) => A.pollDialog(c, a)],
  ['reunion', 'Lancer la réunion, ou en prévoir une avec un titre', 'titre', (c, a) => (a ? A.meetDialog({ channelId: c.id, title: a }) : A.joinHuddle(c.id))],
  ['statut', 'Changer mon statut', '', () => A.statusDialog()],
  ['sujet', 'Changer le sujet du canal', 'nouveau sujet', (c, a) => (c.kind === 'dm' ? toast('Un message direct n’a pas de sujet.') : did('editChan', { channelId: c.id, topic: a }))],
  ['inviter', 'Inviter dans l’espace', '', () => A.inviteDialog()],
];
export function composer(c, parentId = null) {
  const key = `pro_draft_${S.me.uid}_${parentId || c.id}`;
  const files = []; // { file, done, id…, el, up }
  let picks = [], pick = 0, token = null, lastTyping = 0;

  const ta = h('textarea', { rows: '1', maxlength: '10000', placeholder: parentId ? 'Répondre…' : c.kind === 'dm' ? `Écrire à ${chanName(c)}` : `Écrire dans #${c.name}`, 'aria-label': 'Message' });
  const strip = h('div', { class: 'strip', hidden: true });
  const sug = h('div', { class: 'sug', role: 'listbox', hidden: true });
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { addFiles([...input.files]); input.value = ''; } });
  const sendBtn = iconBtn('send', 'Envoyer', () => submit(), 'send');
  const keep = () => { try { if (ta.value) localStorage.setItem(key, ta.value); else localStorage.removeItem(key); } catch {} };
  const refresh = () => { grow(ta); sendBtn.disabled = !ta.value.trim() && !files.length; };

  function addFiles(list) {
    for (const file of list) {
      if (files.length >= 10) { toast('10 fichiers maximum par message.'); break; }
      if (file.size > 15 * 1024 * 1024) { toast(`${file.name} est trop lourd : 15 Mo maximum.`); continue; }
      const f = { file };
      const bar = h('i');
      f.el = h('span', { class: 'chip up' }, file.type.startsWith('image/') ? h('img', { src: URL.createObjectURL(file), alt: '' }) : icon('file'), h('span', null, file.name || 'image'),
        iconBtn('x', 'Retirer', () => { f.up.cancel(); files.splice(files.indexOf(f), 1); f.el.remove(); strip.hidden = !files.length; refresh(); }), bar);
      f.up = upload(c, file, (p) => { bar.style.width = `${p * 100}%`; });
      f.up.promise.then((d) => { f.done = d; f.el.classList.remove('up'); }, (err) => {
        if (!files.includes(f)) return;
        files.splice(files.indexOf(f), 1); f.el.remove(); strip.hidden = !files.length; refresh();
        toast(`${file.name} n’est pas parti. ${errorText(err)}`);
      });
      files.push(f); strip.append(f.el);
    }
    strip.hidden = !files.length;
    refresh();
    ta.focus();
  }

  // Entourer la sélection : *gras*, _italique_…
  function wrap(a, b = a) {
    const { selectionStart: s, selectionEnd: e, value: v } = ta;
    const mid = v.slice(s, e);
    ta.setRangeText(a + mid + b, s, e, 'end');
    if (!mid) ta.setSelectionRange(s + a.length, s + a.length);
    ta.focus(); keep(); refresh();
  }
  function prefix(p) {
    const s = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    const e = ta.selectionEnd;
    ta.setRangeText(ta.value.slice(s, e).split('\n').map((l, i) => (typeof p === 'function' ? p(i) : p) + l).join('\n'), s, e, 'end');
    ta.focus(); keep(); refresh();
  }
  const insert = (t) => { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); keep(); refresh(); };

  // ---- Propositions quand on tape @, # ou / ----
  function suggest() {
    const before = ta.value.slice(0, ta.selectionStart);
    const m = before.match(/(?:^|[\s(])([@#])([\p{L}\p{N}_.-]*)$/u) || before.match(/^()(\/)([a-z]*)$/i);
    picks = [];
    if (m) {
      const [sign, word] = m.length === 4 ? [m[2], m[3]] : [m[1], m[2]];
      token = { sign, start: before.length - word.length - 1 };
      const q = plain(word);
      if (sign === '@') {
        const cur = chan(c.id) || c;
        const all = cur.members.filter((u) => u !== S.me.uid).map(person).filter((p) => !p.left && (plain(p.name).split(' ').some((w) => w.startsWith(q)) || plain(p.username).startsWith(q)));
        picks = all.slice(0, 7).map((p) => ({ put: `@${p.username} `, el: [avatar(p.uid, 'xs', true), h('strong', null, p.name), h('small', null, p.title || `@${p.username}`)] }));
        if (c.kind !== 'dm') for (const [n, d] of [['canal', 'Prévenir tout le canal'], ['ici', 'Prévenir ceux qui sont en ligne']]) if (n.startsWith(q)) picks.push({ put: `@${n} `, el: [icon('people'), h('strong', null, `@${n}`), h('small', null, d)] });
      } else if (sign === '#') {
        picks = (space()?.channels || []).filter((x) => x.kind !== 'dm' && !x.archived && plain(x.name).includes(q)).slice(0, 7).map((x) => ({ put: `#${x.name} `, el: [icon(x.kind === 'private' ? 'lock' : 'hash'), h('strong', null, x.name), h('small', null, x.topic)] }));
      } else {
        picks = COMMANDS.filter(([n]) => n.startsWith(q)).map(([n, d]) => ({ put: `/${n} `, el: [h('strong', null, `/${n}`), h('small', null, d)] }));
      }
    }
    pick = 0;
    sug.hidden = !picks.length;
    fill(sug, picks.map((p, i) => h('button', { type: 'button', role: 'option', class: i === pick ? 'on' : '', 'aria-selected': String(i === pick), onpointerdown: (e) => { e.preventDefault(); choose(i); } }, p.el)));
  }
  function choose(i) {
    ta.setRangeText(picks[i].put, token.start, ta.selectionStart, 'end');
    picks = []; sug.hidden = true; keep(); refresh(); ta.focus();
  }

  async function submit() {
    const text = ta.value.trim();
    if (!text && !files.length) return;
    const cmd = !files.length && text.match(/^\/([a-zéâ]+)(?:\s+([\s\S]*))?$/i);
    const known = cmd && COMMANDS.find(([n]) => n === plain(cmd[1]));
    if (known) { ta.value = ''; keep(); refresh(); known[3](chan(c.id) || c, cmd[2]?.trim() || ''); return; }
    // On attend que les fichiers soient bien arrivés
    if (files.some((f) => !f.done)) {
      sendBtn.disabled = true;
      box.classList.add('busy');
      await Promise.allSettled(files.map((f) => f.up.promise));
      box.classList.remove('busy');
    }
    const ready = files.map((f) => f.done).filter(Boolean);
    if (!text && !ready.length) return refresh();
    ta.value = ''; files.length = 0; strip.replaceChildren(); strip.hidden = true; keep(); refresh();
    sendMsg(c, { text, parentId, files: ready });
  }

  ta.addEventListener('input', () => {
    refresh(); suggest(); keep();
    if (ta.value && !ta.value.startsWith('/') && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); A.typing(c.id, parentId); }
  });
  ta.addEventListener('click', suggest);
  ta.addEventListener('blur', () => setTimeout(() => { sug.hidden = true; picks = []; }, 150));
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (picks.length) {
      const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (d) { e.preventDefault(); pick = (pick + d + picks.length) % picks.length; [...sug.children].forEach((b, i) => { b.classList.toggle('on', i === pick); b.setAttribute('aria-selected', String(i === pick)); if (i === pick) b.scrollIntoView({ block: 'nearest' }); }); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(pick); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); picks = []; sug.hidden = true; return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !touch.matches) { e.preventDefault(); submit(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (e.key === 'b') { e.preventDefault(); wrap('*'); }
      if (e.key === 'i') { e.preventDefault(); wrap('_'); }
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    }
    // Flèche haut dans une zone vide : modifier mon dernier message
    if (e.key === 'ArrowUp' && !ta.value) {
      const last = (parentId ? S.thread?.list : S.msgs[c.id]?.list)?.filter((m) => m.uid === S.me.uid && m.kind === 'text' && !m.deleted && !m.pending && !m.failed).at(-1);
      if (last) { e.preventDefault(); startEdit(last); }
    }
  });
  ta.addEventListener('paste', (e) => { const list = [...(e.clipboardData?.files || [])]; if (list.length) { e.preventDefault(); addFiles(list); } });

  const box = h('div', { class: 'composer' }, sug, strip, ta, input,
    h('div', { class: 'bar' },
      iconBtn('clip', 'Joindre des fichiers', () => input.click()),
      iconBtn('smile', 'Emoji', (e) => emojiPicker(e.currentTarget, insert)),
      iconBtn('at', 'Mentionner quelqu’un', () => { insert(/(^|\s)$/.test(ta.value.slice(0, ta.selectionStart)) ? '@' : ' @'); suggest(); }),
      h('span', { class: 'fmt' }, iconBtn('bold', 'Gras (Ctrl+B)', () => wrap('*')), iconBtn('italic', 'Italique (Ctrl+I)', () => wrap('_')), iconBtn('strike', 'Barré', () => wrap('~')),
        iconBtn('code', 'Code', () => (ta.value.slice(ta.selectionStart, ta.selectionEnd).includes('\n') ? wrap('```\n', '\n```') : wrap('`'))), iconBtn('list', 'Liste', () => prefix('- ')), iconBtn('quote', 'Citation', () => prefix('> '))),
      parentId ? null : iconBtn('poll', 'Sondage', () => A.pollDialog(c)),
      h('span', { class: 'sp' }),
      parentId ? null : iconBtn('clock', 'Envoyer plus tard', () => {
        const text = ta.value.trim();
        if (!text) return toast('Écris d’abord ton message, puis choisis l’heure.');
        if (files.length) return toast('Un message programmé ne peut pas avoir de fichier.');
        A.scheduleDialog(c, text, () => { ta.value = ''; keep(); refresh(); });
      }), sendBtn));
  for (const n of ['dragover', 'dragenter']) box.addEventListener(n, (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); box.classList.add('drop'); } });
  for (const n of ['dragleave', 'drop']) box.addEventListener(n, () => box.classList.remove('drop'));
  box.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
  try { ta.value = localStorage.getItem(key) || ''; } catch {}
  setTimeout(refresh);
  box.focusText = () => ta.focus();
  box.addFiles = addFiles;
  return box;
}

// ---------- Le fil (à droite) ----------
export async function openThread(id, focus = true) {
  const pane = $('pane');
  S.thread = { id, list: [], root: null };
  fill(pane, h('header', { class: 'phead' }, h('h2', null, 'Fil'), iconBtn('x', 'Fermer', () => A.pane(null))), h('div', { class: 'load' }));
  const d = await ask('thread', { msgId: id });
  if (S.thread?.id !== id) return;
  if (!d) return A.pane(null);
  rememberPeople(d.people);
  const c = chan(d.root.channelId);
  S.thread = { id, root: d.root, list: d.list, following: d.following, box: h('div', { class: 'msgs', 'aria-live': 'polite' }), typing: h('p', { class: 'typing' }) };
  const follow = iconBtn(d.following ? 'bell' : 'belloff', '', async () => {
    const on = !S.thread.following;
    if (!(await did('follow', { msgId: id, on }))) return;
    S.thread.following = on; paintFollow();
    toast(on ? 'Tu seras prévenu des nouvelles réponses.' : 'Tu ne seras plus prévenu pour ce fil.');
  });
  const paintFollow = () => { fill(follow, icon(S.thread.following ? 'bell' : 'belloff')); follow.title = S.thread.following ? 'Ne plus suivre ce fil' : 'Suivre ce fil'; follow.setAttribute('aria-label', follow.title); };
  paintFollow();
  S.thread.paintFollow = paintFollow;
  const comp = canPost(c) ? composer(c, d.root.id) : h('p', { class: 'readonly' }, c.archived ? 'Canal archivé.' : 'Rejoins le canal pour répondre.');
  fill(pane, h('header', { class: 'phead' }, h('div', null, h('h2', null, 'Fil'), h('button', { type: 'button', class: 'sublink', onclick: () => A.jump(c.id, d.root.id) }, chanLabel(c))), c.joined ? follow : null, iconBtn('x', 'Fermer', () => A.pane(null))),
    S.thread.box, S.thread.typing, comp);
  paintThread();
  S.thread.box.scrollTop = S.thread.box.scrollHeight;
  if (focus && !touch.matches) comp.focusText?.();
  did('readThread', { msgId: id });
}
export function paintThread() {
  const t = S.thread;
  if (!t?.box) return;
  const near = t.box.scrollHeight - t.box.scrollTop - t.box.clientHeight < 120;
  let prev = null;
  keyed(t.box, [
    msgItem(t.root, { where: 'thread' }),
    { key: 'line', sig: String(t.list.length), make: () => h('p', { class: 'day' }, t.list.length ? plural(t.list.length, 'réponse') : 'Pas encore de réponse') },
    ...t.list.map((m) => {
      const compact = !!prev && prev.uid === m.uid && m.at - prev.at < 3e5;
      prev = m;
      return msgItem(m, { compact, where: 'thread' });
    }),
  ]);
  if (near) t.box.scrollTop = t.box.scrollHeight;
}
