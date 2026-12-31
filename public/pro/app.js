// Papote Pro — le cœur de l'interface : connexion, navigation, barre de côté, canal, et les nouvelles du serveur.
import { api } from '../api.js';
import { S, A, ask, did, space, chan, person, nameOf, avatar, canPost, chanName, chanLabel, dmOthers, rememberPeople, logoOf, paintDots } from './etat.js';
import { h, put, fill, $, icon, iconBtn, btn, toast, menu, closePop, dayName, plural } from './outils.js';
import { msgItem, keyed, composer, openThread, paintThread } from './messages.js';
import * as V from './vues.js';
import * as D from './dialogues.js';
import { meetDialog, meetChanged, meetOpen, openMeet } from './agenda.js';
import { joinHuddle, rejoinHuddle, onHuddle, onHuddleOut, onSignal, inHuddle, leaveHuddle } from './reunion.js';

S.peopleRev = 0;
let cur = {};            // la page ouverte (ce qu'elle veut savoir : tâches changées, note changée…)
let started = false;     // l'application est affichée
let inviteCode = null;   // on est arrivé avec un lien d'invitation
const phone = matchMedia('(max-width: 760px)');

// =====================================================================
// Connexion (le même compte que Papote)
// =====================================================================
const AUTH_ERRORS = {
  'email-taken': 'Cet email a déjà un compte Papote. Connecte-toi plutôt.', 'invalid-email': 'Cet email n’est pas valide.', 'username-taken': 'Ce pseudo est déjà pris, choisis-en un autre.',
  'invalid-username': 'Pseudo : 3 à 20 caractères (lettres, chiffres, _ ou .).', 'bad-credentials': 'Email ou mot de passe incorrect.', 'too-many': 'Trop d’essais. Réessaie dans quelques minutes.',
  network: 'Pas de connexion internet.', rules: 'Il faut accepter les conditions d’utilisation.',
};
function screen(name) { for (const id of ['boot', 'auth', 'welcome', 'app']) $(id).hidden = id !== name; }
function showAuth(signup = false, msg = '') {
  started = false;
  screen('auth');
  $('loginForm').hidden = signup; $('signupForm').hidden = !signup;
  $('tabLogin').setAttribute('aria-selected', String(!signup)); $('tabSignup').setAttribute('aria-selected', String(signup));
  $('authIntro').textContent = signup ? 'Un seul compte pour Papote et Papote Pro.' : inviteCode ? 'Connecte-toi avec ton compte Papote pour accepter l’invitation.' : 'Entre avec ton compte Papote : même email, même mot de passe.';
  $('authMsg').textContent = msg;
}
$('tabLogin').onclick = () => showAuth(false);
$('tabSignup').onclick = () => showAuth(true);
$('installBtn').hidden = D.installed();
$('installBtn').onclick = D.installApp;
window.addEventListener('appinstalled', () => { window.__proInstall = null; toast('Papote Pro est installé'); });
for (const form of [$('loginForm'), $('signupForm')]) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = form.email.value.trim();
    const password = form.password.value;
    const b = form.querySelector('[type=submit]');
    const say = (t) => { $('authMsg').textContent = t; };
    if (!email.includes('@')) return say('Écris l’email de ton compte (pas ton pseudo).');
    if (!password) return say('Écris ton mot de passe.');
    b.disabled = true; say('');
    try {
      if (form === $('signupForm')) await api.signup(email, form.username.value, password);
      else {
        try { await api.login(email, password); } catch (err) {
          if (err.code !== 'bad-credentials') throw err;
          await api.migrate(email, password); // peut-être un compte de l'ancienne version de Papote
        }
      }
      form.reset();
      start();
    } catch (err) {
      say(err.code === 'banned' ? `Ce compte est suspendu. Raison : ${err.reason || 'il ne respectait pas les règles'}. Tu peux contester avec la page Contact, en bas.` : AUTH_ERRORS[err.code] || 'Oups, ça n’a pas marché. Réessaie.');
    } finally { b.disabled = false; }
  });
}
function start() { screen('boot'); api.connect(onEvent, '/api/pro/ws'); }
// Les brouillons ne restent pas sur l'appareil (il est peut-être partagé)
function dropDrafts() { try { for (const k of Object.keys(localStorage)) if (k.startsWith('pro_draft_')) localStorage.removeItem(k); } catch {} }
// Déconnecté depuis ailleurs : on recharge la page, pour que rien de l'équipe ne reste en mémoire
// (sinon le bouton « retour » du navigateur le montrait encore)
function signedOut(msg) {
  started = false;
  leaveHuddle();
  screen('boot');
  dropDrafts();
  try { sessionStorage.setItem('pro_out', msg || ' '); } catch {}
  location.replace('/pro/');
}
// « Retour » peut ressortir une copie gardée par le navigateur : on repart toujours de zéro
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
A.logout = async () => {
  leaveHuddle();
  screen('boot');
  dropDrafts();
  try { const reg = await navigator.serviceWorker?.getRegistration('/pro/'); await (await reg?.pushManager.getSubscription())?.unsubscribe(); } catch {}
  await api.logout();
  location.replace('/pro/');
};

// =====================================================================
// Première fois : profil pro, puis premier espace
// =====================================================================
// Le tiroir : derrière la chemise où on écrit, celles qui disent ce qu'il y a dans Papote Pro
const drawer = () => h('ul', { class: 'drawer', 'aria-label': 'Dans Papote Pro' }, [['prune', 'Réunions'], ['framboise', 'Fichiers'], ['ocre', 'Notes'], ['brique', 'Tâches'], ['marine', 'Canaux']].map(([c, t], i) => h('li', { 'data-color': c, style: { '--i': String(i) } }, h('span', null, t))));
$('auth').firstElementChild.prepend(drawer());
function showWelcome() {
  started = false;
  screen('welcome');
  document.documentElement.dataset.color = 'sapin';
  const profile = S.me.needsProfile || !S.rulesOk;
  fill($('welcome'), h('div', { class: 'folder' }, drawer(), h('div', { class: 'tabs' }, h('span', { 'aria-selected': 'true' }, profile ? 'Ton profil pro' : 'Ton espace de travail')), h('div', { class: 'sheet' },
    profile ? [
      h('h1', null, 'Complète ton compte'), h('p', null, `Tu es connecté avec @${S.me.username}, ton compte Papote. Pour travailler en équipe, il manque deux ou trois infos.`),
      D.profileForm(() => { S.me.needsProfile = false; proceed(); }, 'Continuer'),
    ] : [
      S.invites.length ? [h('h1', null, S.invites.length > 1 ? 'On t’attend dans plusieurs équipes' : 'On t’attend'), D.inviteCards(), h('h2', { class: 'or' }, 'Ou bien')]
        : [h('h1', null, 'Où est-ce que tu travailles ?'), h('p', null, 'Un espace réunit une équipe, avec ses canaux, ses tâches et ses fichiers.')],
      h('div', { class: 'choices' }, h('button', { type: 'button', onclick: D.newSpaceDialog }, icon('plus'), h('strong', null, 'Créer un espace'), h('small', null, 'Pour ton équipe, ton projet, ton club')),
        h('button', { type: 'button', onclick: () => D.joinDialog() }, icon('link'), h('strong', null, 'Rejoindre un espace'), h('small', null, 'Avec le lien d’invitation qu’on t’a envoyé'))),
    ]), h('nav', { class: 'legal' }, D.installed() ? null : h('button', { type: 'button', class: 'sublink', onclick: D.installApp }, 'Installer l’appli'), h('a', { href: '/?amis' }, 'Papote (amis)'), h('button', { type: 'button', class: 'sublink', onclick: A.logout }, 'Se déconnecter'))));
}
// Où aller maintenant ? Profil → espace → application
function proceed() {
  if (S.me.needsProfile || !S.rulesOk) return showWelcome();
  if (inviteCode) { const c = inviteCode; inviteCode = null; history.replaceState(null, '', '/pro/'); if (!S.spaces.length) showWelcome(); else openApp(); D.joinDialog(c); return; }
  if (!S.spaces.length) return showWelcome();
  openApp();
}
function openApp() {
  screen('app');
  started = true;
  readHash();
  D.pushOn();
}

// =====================================================================
// Navigation. L'adresse garde où on est : #s=espace&c=canal (ou &v=page)
// =====================================================================
function hashOf(at) {
  const q = new URLSearchParams();
  if (at.spaceId) q.set('s', at.spaceId);
  if (at.channelId) { q.set('c', at.channelId); if (at.tab !== 'msgs') q.set('t', at.tab); } else if (!at.side) q.set('v', at.view);
  return `#${q}`;
}
const lastSpace = () => { try { return localStorage.getItem('pro_space'); } catch { return null; } };
function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('rejoindre')) { history.replaceState(null, '', '/pro/'); D.joinDialog(q.get('rejoindre')); }
  const c = chan(q.get('c'));
  const s = c ? space(c.spaceId) : space(q.get('s')) || space(lastSpace()) || S.spaces[0];
  S.at = { spaceId: s.id, view: c ? 'chan' : VIEWS[q.get('v')] ? q.get('v') : 'today', channelId: c?.id || null, tab: c && D.CHAN_PAGES.some(([t]) => t === q.get('t')) ? q.get('t') : 'msgs', pane: null, side: !c && !q.get('v') };
  if (q.get('c') && !c) toast('Ce canal n’existe plus, ou tu n’y as pas accès.');
  const jump = q.get('m');
  history.replaceState(null, '', hashOf(S.at));
  render();
  if (c && q.get('f')) A.pane({ type: 'thread', id: q.get('f') });
  else if (c && jump) A.jump(c.id, jump, true);
}
A.go = (to) => {
  closePop();
  const c = to.channelId && chan(to.channelId);
  if (to.channelId && !c) return toast('Ce canal n’existe plus, ou tu n’y as pas accès.');
  const at = { spaceId: c?.spaceId || to.spaceId || S.at.spaceId, view: c ? 'chan' : to.view || 'today', channelId: c?.id || null, tab: to.tab || 'msgs', pane: null, side: !!to.side };
  if (!space(at.spaceId)) return;
  const same = hashOf(at) === location.hash;
  S.at = at;
  if (!started) { screen('app'); started = true; D.pushOn(); }
  if (!same) history.pushState(null, '', hashOf(at));
  render();
};
window.addEventListener('popstate', () => {
  if (started) return readHash();
  // Un lien d'invitation collé dans la barre d'adresse, avant d'être entré dans l'application
  inviteCode = new URLSearchParams(location.hash.slice(1)).get('rejoindre') || inviteCode;
  if (S.me) proceed(); else if (!$('auth').hidden) showAuth(!$('signupForm').hidden);
});
// Sur téléphone, le bouton retour montre la liste des canaux
const backBtn = () => iconBtn('back', 'Retour aux canaux', () => A.go({ side: true }), 'back');

const VIEWS = {
  today: ['sun', 'Aujourd’hui', V.todayView], activity: ['at', 'Activité', V.activityView], threads: ['thread', 'Fils', V.threadsView], tasks: ['task', 'Tâches', (b) => V.tasksView(b)],
  later: ['clock', 'Plus tard', V.laterView], files: ['file', 'Fichiers', (b) => V.filesView(b)], people: ['people', 'Équipe', V.peopleView],
};

function render() {
  const s = space();
  try { localStorage.setItem('pro_space', s.id); } catch {}
  document.documentElement.dataset.color = s.color;
  $('app').classList.toggle('on-side', !!S.at.side);
  if (!S.tasks[s.id]) V.loadTasks(s.id).then(A.repaint); // pour le nombre de tâches en retard
  paintRail(); paintSide(); openView(); paintPane(); paintTitle();
}
A.repaint = () => { if (started) { paintSide(); paintHead(); } };

// ---------- À gauche : les espaces ----------
const spaceCount = (s) => s.channels.reduce((n, c) => n + (!c.joined || c.notif === 'none' ? 0 : c.kind === 'dm' ? c.unread : c.mentions), 0);
const spaceNew = (s) => s.channels.some((c) => c.joined && c.unread && c.notif !== 'none' && !c.archived) || s.threads > 0;
function paintRail() {
  fill($('rail'), h('div', { class: 'spaces' }, S.spaces.map((s) => {
    const n = spaceCount(s);
    return h('button', { type: 'button', class: `sp ${s.id === S.at.spaceId ? 'on' : ''}`, 'data-color': s.color, title: s.name, 'aria-label': `${s.name}${n ? `, ${n} non lus` : ''}`, 'aria-current': s.id === S.at.spaceId ? 'true' : null, onclick: () => A.go({ spaceId: s.id, side: true }) },
      logoOf(s), n ? h('b', { class: 'badge' }, n > 99 ? '99+' : String(n)) : spaceNew(s) && s.id !== S.at.spaceId ? h('i', { class: 'new' }) : null);
  }), S.invites.map((i) => h('button', { type: 'button', class: 'sp wait', 'data-color': i.color, title: `${i.by} t’invite dans ${i.name}`, 'aria-label': `Invitation : ${i.name}`, onclick: () => D.joinDialog(i.code) }, logoOf(i), h('i', { class: 'new' }))), h('button', { type: 'button', class: 'sp add', title: 'Ajouter un espace', 'aria-label': 'Ajouter un espace', onclick: (e) => menu(e.currentTarget, [{ icon: 'plus', label: 'Créer un espace', run: D.newSpaceDialog }, { icon: 'link', label: 'Rejoindre avec un lien', run: () => D.joinDialog() }]) }, icon('plus'))),
  h('a', { class: 'home', href: '/?amis', title: 'Papote, pour les amis', 'aria-label': 'Aller sur Papote, pour les amis' }, icon('wave')));
}

// ---------- La chemise : les pages et les canaux de l'espace ----------
function chanRow(c) {
  const on = S.at.channelId === c.id;
  const hot = c.kind === 'dm' ? c.unread : c.mentions;
  const quiet = c.notif === 'none';
  const o = c.kind === 'dm' ? dmOthers(c) : [];
  return h('button', { type: 'button', class: `ch ${on ? 'on' : ''} ${c.unread && !quiet ? 'unread' : ''} ${quiet ? 'quiet' : ''}`, 'data-id': c.id, 'aria-current': on ? 'page' : null, onclick: () => A.go({ view: 'chan', channelId: c.id }) },
    c.kind === 'dm' ? (o.length > 1 ? h('span', { class: 'many' }, String(o.length)) : avatar(o[0] || S.me.uid, 'xs', true)) : icon(c.archived ? 'box' : c.kind === 'private' ? 'lock' : 'hash'),
    h('span', { class: 'nm' }, chanName(c)), o.length === 1 && person(o[0]).emoji ? h('span', { title: person(o[0]).status }, person(o[0]).emoji) : null,
    S.huddles[c.id] ? h('span', { class: 'live', title: 'Réunion en cours' }, icon('head')) : null, hot && !quiet ? h('b', { class: 'badge' }, hot > 99 ? '99+' : String(hot)) : null);
}
function paintSide() {
  const s = space();
  if (!s) return;
  const side = $('side');
  const y = side.querySelector('.scroll')?.scrollTop || 0;
  const mine = s.channels.filter((c) => c.joined && (!c.archived || c.id === S.at.channelId));
  const stars = mine.filter((c) => c.starred).sort((a, b) => chanName(a).localeCompare(chanName(b), 'fr'));
  // Le canal qu'on regarde sans l'avoir rejoint apparaît aussi
  const chans = [...mine, ...s.channels.filter((c) => !c.joined && c.id === S.at.channelId)].filter((c) => c.kind !== 'dm' && !c.starred).sort((a, b) => b.home - a.home || a.name.localeCompare(b.name, 'fr'));
  const dms = mine.filter((c) => c.kind === 'dm' && !c.starred && (c.lastAt || c.createdBy === S.me.uid)).sort((a, b) => (b.lastAt || b.createdAt) - (a.lastAt || a.createdAt)).slice(0, 25);
  const myTasks = (S.tasks[s.id] || []).filter((t) => t.assignee === S.me.uid && t.state !== 'done');
  const due = S.reminders.filter((r) => r.fired && r.spaceId === s.id).length;
  const counts = { activity: s.activity, threads: s.threads, later: due, tasks: myTasks.filter(V.isLate).length };
  const head = (label, add, run) => h('div', { class: 'sec' }, h('h2', null, label), add ? iconBtn('plus', add, run) : null);
  fill(side,
    h('header', { class: 'top' }, h('button', { type: 'button', class: 'name', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [
      { icon: 'people', label: 'Inviter des personnes', run: D.inviteDialog }, { icon: 'hash', label: 'Nouveau canal', run: D.newChanDialog }, { icon: 'search', label: 'Voir tous les canaux', run: D.browseDialog }, '-',
      { icon: 'gear', label: 'Réglages de l’espace', run: () => D.spaceDialog() }, { icon: 'user', label: 'Membres et rôles', run: () => D.spaceDialog('membres') },
    ]) }, h('strong', null, s.name), icon('down')), iconBtn('edit', 'Nouveau message', D.newDmDialog)),
    h('button', { type: 'button', class: 'find', onclick: () => D.searchDialog() }, icon('search'), h('span', null, 'Chercher'), h('kbd', null, 'Ctrl K')),
    h('div', { class: 'scroll' },
      h('div', { class: 'grp' }, Object.entries(VIEWS).map(([v, [ic, label]]) => h('button', { type: 'button', class: `ch ${!S.at.channelId && !(S.at.side && phone.matches) && S.at.view === v ? 'on' : ''} ${counts[v] ? 'unread' : ''}`, onclick: () => A.go({ view: v }) }, icon(ic), h('span', { class: 'nm' }, label), counts[v] ? h('b', { class: 'badge' }, String(counts[v])) : null))),
      stars.length ? [head('Favoris'), h('div', { class: 'grp' }, stars.map(chanRow))] : null,
      head('Canaux', 'Ajouter un canal', (e) => menu(e.currentTarget, [{ icon: 'plus', label: 'Créer un canal', run: D.newChanDialog }, { icon: 'search', label: 'Voir tous les canaux', run: D.browseDialog }])), h('div', { class: 'grp' }, chans.map(chanRow)),
      head('Messages directs', 'Nouveau message direct', D.newDmDialog), h('div', { class: 'grp' }, dms.map(chanRow)),
      s.members.length < 2 && s.code ? h('button', { type: 'button', class: 'ch soft', onclick: D.inviteDialog }, icon('plus'), h('span', { class: 'nm' }, 'Inviter ton équipe')) : null,
      pushBanner()),
    h('button', { type: 'button', class: 'me', 'aria-haspopup': 'menu', onclick: (e) => D.meMenu(e.currentTarget) }, avatar(S.me.uid, '', true), h('span', null, h('strong', null, S.me.name), h('small', null, S.me.notifOff ? 'Notifications coupées' : S.me.dndUntil > Date.now() ? 'Notifications en pause' : S.me.emoji || S.me.status ? `${S.me.emoji} ${S.me.status}` : 'Choisir un statut')), icon('more')));
  side.querySelector('.scroll').scrollTop = y;
}
function pushBanner() {
  let no = false;
  try { no = !!localStorage.getItem('pro_no_push'); } catch {}
  if (no || !('Notification' in window) || !('PushManager' in window) || Notification.permission !== 'default') return null;
  return h('div', { class: 'banner' }, h('p', null, 'Être prévenu quand on te répond, même si Papote Pro est fermé ?'), h('div', { class: 'row' },
    btn('Activer', async () => { toast(await D.pushOn(true) ? 'Notifications activées' : 'Ton navigateur bloque les notifications.'); paintSide(); }, 'small mark'), btn('Non merci', () => { try { localStorage.setItem('pro_no_push', '1'); } catch {} paintSide(); }, 'small clear')));
}
function paintTitle() {
  const n = S.spaces.reduce((t, s) => t + spaceCount(s), 0);
  const c = chan();
  document.title = `${n ? `(${n}) ` : ''}${c ? chanLabel(c) : VIEWS[S.at.view]?.[1] || 'Papote Pro'}, ${space()?.name || 'Papote Pro'}`;
  if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// ---------- Au milieu : la page ou le canal ----------
function openView() {
  cur.leave?.();
  cur = {};
  const view = $('view');
  const c = chan();
  if (!c) {
    const [, label, make] = VIEWS[S.at.view];
    const body = h('div', { class: 'body' });
    fill(view, h('header', { class: 'vhead only-phone' }, backBtn(), h('strong', null, label)), body);
    cur = make(body) || {};
    return;
  }
  const head = h('header', { class: 'vhead' });
  // Un canal montre ses messages. Ses tâches, sa note, ses fichiers et ses messages épinglés s'ouvrent depuis le panneau d'infos.
  const page = D.CHAN_PAGES.find(([t]) => t === S.at.tab);
  const bar = page ? h('div', { class: 'backbar' }, h('button', { type: 'button', class: 'btn small ghost', onclick: () => A.go({ channelId: c.id }) }, icon('back'), 'Messages'), h('h2', null, page[1])) : null;
  const body = h('div', { class: 'body' });
  fill(view, head, bar, body);
  const make = { msgs: () => chatView(body, c), tasks: () => V.tasksView(body, c.id), note: () => V.noteView(body, c), files: () => V.filesView(body, c.id), pins: () => V.pinsView(body, c) }[S.at.tab];
  cur = { ...(make() || {}), head };
  paintHead();
}
function paintHead() {
  const c = chan();
  if (!c || !cur.head) return;
  const o = c.kind === 'dm' ? dmOthers(c) : [];
  const live = S.huddles[c.id];
  const due = !live && c.meets.some(meetOpen); // une réunion prévue commence
  const solo = o.length === 1 ? person(o[0]) : null;
  fill(cur.head, backBtn(),
    h('button', { type: 'button', class: 'plainbtn ttl', title: 'Infos et membres', onclick: () => A.pane(S.at.pane?.type === 'info' ? null : solo ? { type: 'person', uid: o[0] } : { type: 'info' }) },
      solo ? avatar(o[0], '', true) : icon(c.kind === 'dm' ? (o.length ? 'people' : 'note') : c.archived ? 'box' : c.kind === 'private' ? 'lock' : 'hash'),
      h('span', null, h('strong', null, chanName(c)), h('small', null, c.kind === 'dm' ? (solo ? `${solo.emoji} ${solo.status}`.trim() || solo.title : o.length ? plural(c.members.length, 'personne') : 'Tes notes : personne d’autre ne les voit') : c.topic || 'Ajoute un sujet'))),
    c.joined ? h('button', { type: 'button', class: `btn small ${live || due ? 'mark' : 'ghost'}`, title: live ? live.members.map((m) => nameOf(m.uid)).join(', ') : due ? 'Entrer dans la réunion' : 'Lancer ou prévoir une réunion', 'aria-haspopup': live || due ? null : 'menu', disabled: inHuddle(c.id) || c.archived,
      onclick: (e) => (live || due ? joinHuddle(c.id) : menu(e.currentTarget, [{ icon: 'head', label: 'Lancer maintenant', run: () => joinHuddle(c.id) }, { icon: 'cal', label: 'Prévoir pour plus tard…', run: () => meetDialog({ channelId: c.id }) }])) },
    icon('head'), h('span', { class: 'hide-s' }, inHuddle(c.id) ? 'En réunion' : live ? `Rejoindre (${live.members.length})` : due ? 'Rejoindre' : 'Réunion')) : null,
    iconBtn('search', 'Chercher ici', () => D.searchDialog('', c.id), 'hide-s'),
    h('button', { type: 'button', class: 'btn small ghost', title: 'Infos et membres', 'aria-label': `${plural(c.members.length, 'membre')} : infos`, onclick: () => A.pane(S.at.pane?.type === 'info' ? null : { type: 'info' }) }, icon('people'), String(c.members.length)));
}

// ---------- Les messages d'un canal ----------
function chatView(body, c) {
  const box = h('div', { class: 'msgs', role: 'log', 'aria-live': 'polite', 'aria-label': `Messages de ${chanLabel(c)}` });
  const typing = h('p', { class: 'typing' });
  const down = h('button', { type: 'button', class: 'btn small down', hidden: true, onclick: () => latest() }, icon('down'), h('span', null, 'Derniers messages'));
  let comp = null;
  const foot = h('div', { class: 'foot' });
  const paintFoot = () => {
    const now = chan(c.id);
    if (!now) return;
    const want = canPost(now) ? 'write' : now.archived ? 'archived' : 'join';
    if (foot.dataset.kind === want) return;
    foot.dataset.kind = want;
    comp = want === 'write' ? composer(now) : null;
    fill(foot, comp || h('div', { class: 'readonly' }, want === 'archived' ? 'Ce canal est archivé : on peut le lire, mais plus y écrire.' : [h('span', null, `Tu regardes #${now.name} sans en faire partie.`), btn('Rejoindre le canal', () => did('joinChan', { channelId: c.id }), 'main small')]));
    if (comp && !phone.matches) comp.focusText();
  };
  fill(body, box, down, typing, foot);
  body.classList.add('chat');
  paintFoot();
  // On peut lâcher un fichier n'importe où dans la conversation
  box.addEventListener('dragover', (e) => { if (comp && e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  box.addEventListener('drop', (e) => { if (comp && e.dataTransfer.files.length) { e.preventDefault(); comp.addFiles([...e.dataTransfer.files]); } });

  const mark = c.joined && c.unread ? c.readSeq : null; // la ligne « Nouveaux messages »
  let stick = true, loading = false, light = null, dead = false;
  const M = () => S.msgs[c.id];
  const bottom = () => { box.scrollTop = box.scrollHeight; };

  function paint() {
    const m = M();
    if (!m?.ready || dead) return;
    const items = [];
    if (!m.older) items.push({ key: 'start', sig: JSON.stringify([c.name, c.topic, S.peopleRev]), make: () => startCard(chan(c.id) || c) });
    let prev = null, day = '', marked = false;
    for (const x of m.list) {
      const d = new Date(x.at).toDateString();
      if (d !== day) { day = d; const label = dayName(x.at); items.push({ key: `d${d}`, sig: label, make: () => h('p', { class: 'day' }, label) }); prev = null; }
      if (mark != null && !marked && x.seq > mark && x.uid !== S.me.uid) { marked = true; items.push({ key: 'new', sig: '', make: () => h('p', { class: 'day fresh', id: 'fresh' }, 'Nouveaux messages') }); prev = null; }
      const compact = !!prev && prev.uid === x.uid && prev.kind !== 'system' && x.kind !== 'system' && !prev.deleted && !x.deleted && x.at - prev.at < 3e5 && !x.pinned && !S.saved.has(x.id);
      prev = x;
      items.push(msgItem(x, { compact }));
    }
    keyed(box, items);
    if (light) { const el = box.querySelector(`[data-id="${light}"]`); if (el) { light = null; stick = false; el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2500); } }
    if (stick && !m.newer) bottom();
    showDown();
  }
  const showDown = () => { down.hidden = stick && !M()?.newer; const n = chan(c.id)?.unread; down.lastChild.textContent = n && !stick ? plural(n, 'nouveau message', 'nouveaux messages') : 'Derniers messages'; };
  async function load(args) {
    loading = true;
    const d = await ask('history', { channelId: c.id, ...args });
    loading = false;
    if (d) rememberPeople(d.people);
    return dead ? null : d;
  }
  async function latest() {
    const d = await load({});
    if (!d) return;
    S.msgs[c.id] = { list: d.list, older: d.older, newer: false, ready: true };
    stick = true; paint(); bottom(); markRead();
  }
  async function first() {
    if (!M()?.ready || M().newer || !c.joined) {
      put(box, h('div', { class: 'load' }));
      const d = await load({});
      if (!d) return;
      S.msgs[c.id] = { list: d.list, older: d.older, newer: false, ready: true };
    }
    paint();
    const fresh = box.querySelector('#fresh');
    if (fresh && box.scrollHeight - fresh.offsetTop > box.clientHeight) { stick = false; box.scrollTop = fresh.offsetTop - 60; } else bottom();
    showDown(); markRead();
  }
  async function around(msgId) {
    if (M()?.list.some((m) => m.id === msgId)) { light = msgId; paint(); return true; }
    const d = await load({ around: msgId });
    if (!d) return false;
    S.msgs[c.id] = { list: d.list, older: d.older, newer: d.newer, ready: true };
    stick = false; light = msgId; paint();
    return d.list.some((m) => m.id === msgId);
  }
  box.addEventListener('scroll', async () => {
    const m = M();
    stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    showDown();
    if (!m?.ready || loading) return;
    if (box.scrollTop < 300 && m.older) {
      const d = await load({ before: m.list[0]?.seq });
      if (!d) return;
      const h0 = box.scrollHeight - box.scrollTop;
      m.list = [...d.list, ...m.list]; m.older = d.older;
      paint();
      box.scrollTop = box.scrollHeight - h0; // on reste au même endroit
    } else if (stick && m.newer) {
      const d = await load({ after: m.list.at(-1)?.seq });
      if (!d) return;
      const y = box.scrollTop;
      m.list = [...m.list, ...d.list]; m.newer = d.newer;
      stick = false; paint(); box.scrollTop = y;
    }
    if (stick) markRead();
  }, { passive: true });
  let reading = false;
  function markRead() {
    const now = chan(c.id);
    if (reading || !now?.joined || !(now.unread || now.mentions) || !stick || M()?.newer || document.visibilityState !== 'visible' || (S.at.side && phone.matches)) return;
    reading = true;
    api.call('read', { channelId: c.id }).catch(() => {}).finally(() => { reading = false; });
  }
  first();
  const size = new ResizeObserver(() => { if (stick) bottom(); });
  size.observe(box);
  return {
    channelId: c.id, paint, paintFoot, markRead, around, latest, stick: () => { stick = true; paint(); bottom(); }, isDown: () => stick, reload: latest,
    paintTyping: () => { typing.textContent = typingText(c.id, null); },
    leave: () => { dead = true; size.disconnect(); },
  };
}
function startCard(c) {
  const o = c.kind === 'dm' ? dmOthers(c) : [];
  if (c.kind === 'dm') return h('div', { class: 'start' }, h('h2', null, chanName(c)), h('p', null, o.length ? 'Seules les personnes de cette conversation voient ces messages.' : 'C’est ta page à toi : liens, brouillons, idées, fichiers à retrouver.'));
  return h('div', { class: 'start' }, h('h2', null, `#${c.name}`), h('p', null, c.topic || 'C’est le tout début de ce canal.'), canPost(c) ? h('div', { class: 'row wrap' }, btn('Changer le sujet', () => D.editChanDialog(chan(c.id)), 'ghost small'), btn('Ajouter des personnes', () => D.addPeopleDialog(chan(c.id)), 'ghost small')) : null);
}
function typingText(channelId, parentId) {
  const now = Date.now();
  const who = Object.entries(S.typing[parentId || channelId] || {}).filter(([, t]) => t > now).map(([u]) => nameOf(u).split(' ')[0]);
  return who.length ? `${who.slice(0, 3).join(', ')} ${who.length > 1 ? 'écrivent' : 'écrit'}…` : '';
}
function paintTyping() { cur.paintTyping?.(); if (S.thread?.typing) S.thread.typing.textContent = typingText(null, S.thread.id); }

// ---------- À droite : un fil, les infos, un profil ----------
A.pane = (pane) => { S.at.pane = pane; paintPane(); };
function paintPane() {
  const pane = $('pane');
  const p = S.at.pane;
  pane.hidden = !p;
  $('app').classList.toggle('with-pane', !!p);
  if (p?.type !== 'thread') S.thread = null;
  if (!p) return pane.replaceChildren();
  if (p.type === 'thread') openThread(p.id);
  if (p.type === 'info') { const c = chan(); if (c) D.infoPane(pane, c); else A.pane(null); }
  if (p.type === 'person') D.personPane(pane, p.uid);
}
// Aller à un message (depuis la recherche, l'activité, un lien) ; si c'est une réponse, on ouvre aussi le fil
A.jump = async (channelId, msgId, reply = false) => {
  const c = chan(channelId);
  if (!c) return toast('Ce canal n’existe plus, ou tu n’y as pas accès.');
  if (S.at.channelId !== channelId || S.at.tab !== 'msgs' || (S.at.side && phone.matches)) A.go({ channelId });
  const view = cur;
  const found = await view.around?.(msgId);
  if (cur !== view) return;
  if (reply || !found) A.pane({ type: 'thread', id: msgId });
};
A.openTask = async (id) => {
  const t = (await V.loadTasks(S.at.spaceId)).find((x) => x.id === id);
  if (t) V.taskDialog({ task: t }); else A.go({ view: 'tasks' });
};

// ---------- Actions partagées ----------
Object.assign(A, {
  joinHuddle, meetDialog, taskDialog: V.taskDialog, remindDialog: D.remindDialog, reportDialog: D.reportDialog, pollDialog: D.pollDialog, scheduleDialog: D.scheduleDialog,
  statusDialog: D.statusDialog, inviteDialog: D.inviteDialog, inviteCards: D.inviteCards, profileDialog: D.profileDialog, newChanDialog: D.newChanDialog,
  paintMsgs: () => cur.paint?.(),
  typing: (channelId, parentId) => api.call('typing', { channelId, parentId }).catch(() => {}),
  toBottom: (parentId) => { if (parentId) { const b = S.thread?.box; if (b) b.scrollTop = b.scrollHeight; } else if (S.msgs[cur.channelId]?.newer) cur.latest(); else cur.stick?.(); },
  markUnread: async (m) => { if (await did('markUnread', { msgId: m.id })) { toast('Marqué comme non lu'); A.go({ view: 'today' }); } },
  addMsg,
  dropLocal: (m) => { for (const l of listsOf(m)) { const i = l.findIndex((x) => x.id === m.id); if (i >= 0) l.splice(i, 1); } cur.paint?.(); paintThread(); },
});
const listsOf = (m) => (m.parentId ? [S.thread?.root?.id === m.parentId ? S.thread.list : null] : [S.msgs[m.channelId]?.list]).filter(Boolean);
// Ajouter (ou remplacer) un message dans les listes affichées, à sa place
function addMsg(m) {
  for (const l of listsOf(m)) {
    const i = l.findIndex((x) => x.id === m.id);
    if (i >= 0 && m.failed && !l[i].pending) continue; // il était bien parti, finalement
    if (i >= 0) l.splice(i, 1);
    else if (!m.parentId && S.msgs[m.channelId].newer) continue; // on regarde d'anciens messages : il viendra en descendant
    let at = l.length;
    while (at > 0 && l[at - 1].seq > m.seq) at--;
    l.splice(at, 0, m);
  }
  if (m.channelId === cur.channelId) cur.paint?.();
  if (!m.parentId) return;
  // Répondre dans un fil, c'est aussi le suivre
  if (S.thread?.root?.id === m.parentId && m.uid === S.me.uid && !S.thread.following) { S.thread.following = true; S.thread.paintFollow(); }
  paintThread();
}
function updateMsg(m) {
  const swap = (l) => { const i = l?.findIndex((x) => x.id === m.id) ?? -1; if (i < 0) return; if (m.deleted && !m.replies) l.splice(i, 1); else l[i] = m; };
  if (m.parentId) { if (S.thread?.id === m.parentId) swap(S.thread.list); } else swap(S.msgs[m.channelId]?.list);
  if (S.thread?.root?.id === m.id) S.thread.root = m;
  if (m.channelId === cur.channelId) cur.paint?.();
  paintThread();
  if (S.at.channelId === m.channelId) cur.onPins?.();
}

// =====================================================================
// Les nouvelles du serveur
// =====================================================================
const peopleChanged = () => { S.peopleRev++; cur.paint?.(); cur.paintSide?.(); cur.paintTasks?.(); paintThread(); };
function putChan(c) {
  const s = space(c.spaceId);
  if (!s) return;
  const i = s.channels.findIndex((x) => x.id === c.id);
  if (i >= 0) s.channels[i] = c; else s.channels.push(c);
}
function sideNews() { if (started) { paintRail(); paintSide(); paintTitle(); cur.paintSide?.(); } }

function onEvent(ev) {
  switch (ev.t) {
    case 'ready': {
      Object.assign(S, { me: ev.me, people: ev.people, spaces: ev.spaces, huddles: ev.huddles, saved: new Set(ev.saved), reminders: ev.reminders, scheduled: ev.scheduled, invites: ev.invites, pushKey: ev.pushKey, rulesOk: ev.rulesOk, msgs: {}, tasks: {} });
      S.peopleRev++;
      $('offline').hidden = true;
      tellVisible();
      if (!started) return proceed();
      // De retour après une coupure : on recharge ce qui est affiché, sans toucher à ce qu'on écrit
      if (!space() || (S.at.channelId && !chan())) { if (!S.spaces.length) return showWelcome(); S.at.channelId = null; S.at.view = 'today'; if (!space()) S.at.spaceId = S.spaces[0].id; render(); return rejoinHuddle(); }
      paintRail(); paintSide(); paintTitle(); paintHead();
      if (cur.reload) { cur.paintFoot(); cur.reload(); } else if (S.at.tab !== 'note') openView();
      if (S.thread?.root) { const id = S.thread.id; ask('thread', { msgId: id }).then((d) => { if (d && S.thread?.id === id) { S.thread.root = d.root; S.thread.list = d.list; paintThread(); } }); }
      V.loadTasks(S.at.spaceId).then(() => { paintSide(); cur.paintTasks?.(); });
      rejoinHuddle();
      return;
    }
    case 'offline': $('offline').hidden = !started; return;
    case 'loggedOut': signedOut(ev.banned ? 'Ton compte a été suspendu. Tu peux contester avec la page Contact, en bas.' : ev.deleted ? 'Ce compte a été supprimé.' : ''); return;
    case 'me': S.me = ev.me; if (started) { paintSide(); peopleChanged(); } return;
    case 'person': {
      const old = S.people[ev.person.uid];
      S.people[ev.person.uid] = ev.person;
      if (ev.person.uid === S.me.uid) Object.assign(S.me, ev.person);
      if (!started) return;
      paintSide(); paintHead();
      if (JSON.stringify({ ...old, online: 0, lastSeen: 0 }) !== JSON.stringify({ ...ev.person, online: 0, lastSeen: 0 })) peopleChanged();
      if (S.at.pane?.type === 'person' && S.at.pane.uid === ev.person.uid) paintPane();
      return;
    }
    case 'member': {
      const m = space(ev.spaceId)?.members.find((x) => x.uid === ev.uid);
      if (m) Object.assign(m, { title: ev.title, company: ev.company });
      if (!started || ev.spaceId !== S.at.spaceId) return;
      paintSide(); paintHead(); peopleChanged();
      if (S.at.pane?.type === 'person' && S.at.pane.uid === ev.uid) paintPane();
      return;
    }
    case 'personGone': delete S.people[ev.uid]; if (started) { paintSide(); paintHead(); peopleChanged(); } return;
    case 'online': {
      const p = S.people[ev.uid];
      if (p) { p.online = ev.online; p.lastSeen = ev.lastSeen; }
      if (!started) return;
      paintSide(); paintHead(); cur.paintSide?.();
      if (S.at.pane?.type === 'person' && S.at.pane.uid === ev.uid) paintPane();
      paintDots(ev.uid);
      return;
    }
    case 'space': {
      const i = S.spaces.findIndex((s) => s.id === ev.space.id);
      if (i >= 0) S.spaces[i] = ev.space; else S.spaces.push(ev.space);
      // On n'a plus de nouvelles de ceux qui sont partis : ils ne s'affichent plus « en ligne »
      for (const p of Object.values(S.people)) if (p.online && !S.spaces.some((s) => s.members.some((m) => m.uid === p.uid))) p.online = false;
      if (!started) return;
      if (ev.space.id === S.at.spaceId) { document.documentElement.dataset.color = ev.space.color; paintHead(); }
      return sideNews();
    }
    case 'invites': {
      const had = new Set(S.invites.map((i) => i.code));
      S.invites = ev.invites;
      const fresh = S.invites.find((i) => !had.has(i.code));
      if (started) { if (fresh) toast(`${fresh.by} t’invite dans ${fresh.name}`, { label: 'Voir', run: () => D.joinDialog(fresh.code) }); sideNews(); } else if (!$('welcome').hidden) { if (!S.me.needsProfile && S.rulesOk) showWelcome(); }
      return;
    }
    case 'spaceGone': {
      const s = space(ev.spaceId);
      S.spaces = S.spaces.filter((x) => x.id !== ev.spaceId);
      delete S.tasks[ev.spaceId];
      if (!started) return;
      if (s) toast(`Tu n’es plus dans ${s.name}.`);
      if (S.at.spaceId === ev.spaceId) { closePop(); document.querySelectorAll('dialog[open]').forEach((d) => d.close()); } // les fenêtres ouvertes parlaient de cet espace
      if (!S.spaces.length) return showWelcome();
      if (S.at.spaceId === ev.spaceId) A.go({ spaceId: S.spaces[0].id, view: 'today' }); else sideNews();
      return;
    }
    case 'chan': {
      const was = chan(ev.chan.id);
      putChan(ev.chan);
      if (!started) return;
      sideNews();
      if (S.at.channelId === ev.chan.id) {
        paintHead(); cur.paintFoot?.(); cur.paint?.();
        if (was && was.joined !== ev.chan.joined && ev.chan.joined) cur.reload?.();
        if (S.at.pane?.type === 'info') paintPane();
      }
      return;
    }
    case 'chanGone': {
      const s = space(ev.spaceId);
      if (s) s.channels = s.channels.filter((c) => c.id !== ev.channelId);
      delete S.msgs[ev.channelId];
      if (started && S.at.channelId === ev.channelId) { toast('Tu ne fais plus partie de ce canal.'); A.go({ view: 'today' }); } else sideNews();
      return;
    }
    case 'msg': {
      const m = ev.msg;
      const c = chan(m.channelId);
      addMsg(m);
      if (S.typing[m.parentId || m.channelId]) { delete S.typing[m.parentId || m.channelId][m.uid]; paintTyping(); }
      if (!c) return;
      if (m.parentId) {
        if (S.thread?.root?.id === m.parentId && m.uid !== S.me.uid && document.visibilityState === 'visible') did('readThread', { msgId: m.parentId });
        return;
      }
      if (m.kind === 'system') return;
      c.lastAt = m.at;
      if (m.uid !== S.me.uid) {
        c.unread++;
        if (m.mentions.includes(S.me.uid)) c.mentions++;
        if (cur.channelId === c.id && cur.isDown?.()) cur.markRead();
        // Lu tout de suite ? La pastille n'a pas besoin de clignoter
        if (cur.channelId === c.id && cur.isDown?.() && document.visibilityState === 'visible') return;
      }
      return sideNews();
    }
    case 'msgUpd': return updateMsg(ev.msg);
    case 'read': {
      const c = chan(ev.channelId);
      if (c) Object.assign(c, { unread: ev.unread, mentions: ev.mentions, readSeq: ev.readSeq });
      return sideNews();
    }
    case 'typing': {
      (S.typing[ev.parentId || ev.channelId] ||= {})[ev.uid] = Date.now() + 5000;
      paintTyping();
      setTimeout(paintTyping, 5100);
      return;
    }
    case 'activity': { const s = space(ev.spaceId); if (s) { const more = ev.n > s.activity; s.activity = ev.n; if (started) { sideNews(); if (more && s.id === S.at.spaceId) cur.onActivity?.(ev.n); } } return; }
    case 'threads': { const s = space(ev.spaceId); if (s) { s.threads = ev.n; if (started) { sideNews(); if (s.id === S.at.spaceId) cur.onThreads?.(); } } return; }
    case 'saved': if (ev.on) S.saved.add(ev.msgId); else S.saved.delete(ev.msgId); cur.paint?.(); paintThread(); cur.paintLater?.(); return;
    case 'reminder': {
      const i = S.reminders.findIndex((r) => r.id === ev.reminder.id);
      if (i >= 0) S.reminders[i] = ev.reminder; else S.reminders.push(ev.reminder);
      if (ev.reminder.fired) toast(`Rappel : ${ev.reminder.text.slice(0, 80)}`, { label: 'Voir', run: () => A.go({ spaceId: ev.reminder.spaceId, view: 'later' }) });
      cur.paintLater?.();
      return sideNews();
    }
    case 'reminderGone': S.reminders = S.reminders.filter((r) => r.id !== ev.id); cur.paintLater?.(); return sideNews();
    case 'scheduled': S.scheduled = ev.list; cur.paintLater?.(); return;
    case 'task': {
      const l = S.tasks[ev.task.spaceId];
      if (!l) return;
      const i = l.findIndex((t) => t.id === ev.task.id);
      if (i >= 0) l[i] = ev.task; else l.push(ev.task);
      cur.paintTasks?.();
      return sideNews();
    }
    case 'taskGone': if (S.tasks[ev.spaceId]) S.tasks[ev.spaceId] = S.tasks[ev.spaceId].filter((t) => t.id !== ev.id); cur.paintTasks?.(); return sideNews();
    case 'meet': case 'meetGone': case 'meetSoon': {
      const c = chan(ev.meet?.channelId || ev.channelId), id = ev.meet?.id || ev.id;
      if (!c) return;
      if (ev.t === 'meetSoon') { const m = c.meets.find((x) => x.id === id); if (m && started) toast(`${m.title} commence ${m.at > Date.now() + 3e4 ? `dans ${Math.round((m.at - Date.now()) / 6e4)} min` : 'maintenant'}`, { label: 'Voir', run: () => openMeet(id) }); }
      else c.meets = [...c.meets.filter((x) => x.id !== id), ...(ev.meet ? [ev.meet] : [])];
      if (!started) return;
      meetChanged(id);
      if (S.at.channelId === c.id) { paintHead(); cur.paint?.(); }
      cur.paintSide?.();
      return;
    }
    case 'note': cur.onNote?.(ev); return;
    case 'huddle': onHuddle(ev); if (started) { sideNews(); paintHead(); } return;
    case 'huddleOut': return onHuddleOut(ev);
    case 'signal': onSignal(ev); return;
    default:
  }
}

// ---------- Présence : onglet affiché, caché, ou caché depuis 2 minutes ----------
let awayTimer = null, away = false;
function goAway() {
  awayTimer = null;
  if (inHuddle()) { awayTimer = setTimeout(goAway, 120e3); return; } // en réunion, on est là : on regardera plus tard
  away = true;
  if (api.online) api.call('away').catch(() => {}); // sinon, tellVisible le dira au retour du réseau
}
// Quand l'onglet change, et à chaque connexion : le serveur croit alors qu'on est là, même si l'onglet est caché
function tellVisible() {
  const hidden = document.visibilityState !== 'visible';
  api.call('vis', { hidden }).catch(() => {});
  if (hidden) { if (away) goAway(); else awayTimer ||= setTimeout(goAway, 120e3); return; }
  clearTimeout(awayTimer); awayTimer = null;
  if (away) { away = false; api.call('back').catch(() => {}); }
}
document.addEventListener('visibilitychange', () => {
  if (!api.online) return;
  tellVisible();
  if (document.visibilityState === 'visible') cur.markRead?.();
});
// Les heures (« il y a 5 min », fin d'une pause…) se remettent à jour toutes seules
setInterval(() => { if (started && document.visibilityState === 'visible') { paintSide(); paintHead(); cur.paint?.(); cur.paintSide?.(); } }, 60e3);

// ---------- Raccourcis clavier ----------
document.addEventListener('keydown', (e) => {
  if (!started) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!document.querySelector('dialog[open]')) D.searchDialog(); }
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape' && S.at.pane) A.pane(null);
  if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const rows = [...document.querySelectorAll('#side .ch[data-id]')];
    const i = rows.findIndex((r) => r.dataset.id === S.at.channelId);
    rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.click();
  }
});

// ---------- Démarrage ----------
if ('serviceWorker' in navigator && !window.__proMoved) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('sw', err));
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.go && started) { history.pushState(null, '', `#${e.data.go}`); readHash(); } });
}
inviteCode = new URLSearchParams(location.hash.slice(1)).get('rejoindre');
// On vient d'être déconnecté : on montre la connexion et pourquoi, sans réessayer tout seul
let out = null;
try { out = sessionStorage.getItem('pro_out'); sessionStorage.removeItem('pro_out'); } catch {}
if (out) showAuth(false, out.trim());
else api.me().then((m) => (m ? start() : showAuth(!!inviteCode))).catch(() => { showAuth(false, 'Pas de connexion internet. Réessaie dans un moment.'); });
