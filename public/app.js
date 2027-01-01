// Papote — chat entre amis.
// Le serveur tourne sur Cloudflare (voir src/index.js) ; api.js s'occupe de lui parler :
// comptes (email + mot de passe), puis une connexion en direct pour tout le reste.
import { api, newId } from './api.js';
import { findDanger } from './safety.js';
import { POINTS, INVITE, WHEEL, SPAM, KINDS, PASS, SEASON, ITEMS, itemById, priceFor, onSale } from './boutique.js';
import { TEAM, partyYear } from './equipe.js';
import { playParty } from './fete.js';

const $ = (id) => document.getElementById(id);
const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;

let me = null;          // { uid, username }
let chats = [];         // mes conversations (amis + demandes)
let openChatId = null;  // conversation ouverte
let people = [];        // tous les membres inscrits (sauf moi)
let peopleByUid = new Map(); // uid -> pseudo (pour les noms dans les groupes)
let serverOffset = 0;   // écart entre l'horloge de l'appareil et celle du serveur
let hasMore = false;    // il reste des messages plus anciens à charger
let avatars = new Map(); // uid -> version de sa photo de profil
let pins = [];          // conversations épinglées (en haut de la liste)
let pushKey = null;     // clé du serveur pour les notifications push
let gifsEnabled = false; // le serveur a une clé GIPHY
let muted = [];         // conversations en silencieux
let blocks = [];        // personnes que j'ai bloquées
let walls = {};         // chatId -> version de mon fond d'écran perso
let stickers = [];      // ma collection de stickers [{ id, w, h }]
let peopleStatus = new Map(); // uid -> humeur ("🎮 en game")
let stars = [];         // ids de mes messages enregistrés ⭐
let archived = [];      // conversations archivées
let nicks = {};         // uid -> surnom que je lui ai donné (moi seul le vois)
let scheduled = [];     // mes messages programmés [{ id, chatId, text, at }]
let invites = [];       // invitations dans des groupes [{ chatId, title, by, members }]
let showArchived = false; // la liste des archivées est dépliée
const noShop = () => ({ points: 0, owned: [], worn: {}, wheel: { left: 0, free: 0 } });
let shop = noShop(); // mes points, mes achats, ce que je porte, et mes tickets pour la roue
let peopleWorn = new Map(); // uid -> ce que la personne porte { cadre, pseudo, bulle, badge }
const serverNow = () => Date.now() + serverOffset;

// ---------- Petits outils ----------
function show(screen) {
  for (const id of ['loading', 'authScreen', 'app']) $(id).hidden = id !== screen;
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}

function setMsg(el, text, ok = false) {
  el.textContent = text || '';
  el.classList.toggle('ok', ok);
}

// Couleur d'avatar stable, calculée à partir du pseudo
function colorFor(name) {
  let h = 0;
  for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 65% 52%)`;
}
// La photo de profil si la personne en a mis une, sinon la première lettre du pseudo
function avatarUrl(uid) {
  if (uid === TEAM.uid) return 'icons/icon-192.png';
  const v = me && uid === me.uid ? me.avatar : avatars.get(uid);
  return uid && v ? `/api/avatar/${uid}?v=${encodeURIComponent(v)}` : null;
}
function paintAvatar(el, name, uid = null, worn = wornOf(uid)) {
  const url = avatarUrl(uid);
  el.dataset.cadre = worn.cadre || '';
  el.textContent = url ? '' : (name || '?').charAt(0);
  // backgroundColor et pas background : le raccourci écraserait le « cover / center » du CSS
  // et on ne verrait plus qu'un coin de la photo
  el.style.backgroundColor = colorFor(name);
  el.style.backgroundImage = url ? `url("${url}")` : '';
  el.classList.toggle('photo', !!url);
}

// Ce que quelqu'un porte (acheté dans la boutique)
function wornOf(uid) { return uid === TEAM.uid ? { team: true } : (me && uid === me.uid ? shop.worn : peopleWorn.get(uid)) || {}; }
// Le pseudo, avec sa couleur et son badge s'il en a
function paintName(el, name, worn) {
  if (worn.team) { // le compte officiel : une coche que personne d'autre ne peut avoir
    const who = mk('span', 'who');
    const check = mk('span', 'official');
    check.title = 'Compte officiel de Papote';
    check.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M7 12.5l3.4 3.4L17 9"/></svg>';
    who.append(mk('span', 'pseudo', name), check);
    el.replaceChildren(who);
    return;
  }
  const badge = itemById(worn.badge);
  if (!worn.pseudo && !badge) { el.textContent = name; return; }
  const who = mk('span', 'who');
  const text = mk('span', 'pseudo', name);
  text.dataset.pseudo = worn.pseudo || '';
  who.append(text);
  if (badge) who.append(badgeEl('badge', badge));
  el.replaceChildren(who);
}

function badgeEl(cls, badge) {
  const b = mk('span', cls, badge.emoji);
  b.dataset.badge = badge.id;
  return b;
}

function toDate(ts) { return typeof ts === 'number' ? new Date(ts) : new Date(); }
function hhmm(d) { return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
function dayLabel(d) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return "Aujourd'hui";
  if (diff === 1) return 'Hier';
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
function shortTime(d) {
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? hhmm(d)
    : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

function friendlyError(err) {
  const code = err?.code || '';
  const map = {
    'email-taken': 'Cet email a déjà un compte. Connecte-toi plutôt.',
    'invalid-email': "Cet email n'est pas valide.",
    'invalid-username': 'Pseudo : 3 à 20 caractères (lettres, chiffres, _ ou .).',
    'username-taken': 'Ce pseudo est déjà pris, choisis-en un autre.',
    'bad-credentials': 'Email ou mot de passe incorrect.',
    'too-many': 'Trop d’essais. Réessaie dans quelques minutes.',
    rules: 'Pour créer ton compte, coche « J’accepte les règles de Papote ».',
    banned: `Ce compte a été suspendu par l’admin de Papote. Raison : ${err?.reason || 'il ne respectait pas les règles'}.`,
    'email-used': 'Cet email a déjà un compte.',
    'admin-email': 'C’est l’email de l’admin : il se change dans les réglages du serveur.',
    network: 'Pas de connexion internet.',
    'already-sent': 'Demande déjà envoyée, attends sa réponse.',
    limited: 'Ton compte a été signalé par plusieurs personnes : tu ne peux plus envoyer de demandes d’ami tant que l’admin n’a pas vérifié. Tu peux contester : Personnaliser → Signalements et décisions.',
    'already-friends': 'Vous êtes déjà amis.',
    'not-found': 'Introuvable.',
    'not-friends': 'Tu ne peux ajouter que tes amis.',
    'too-many-members': '20 personnes maximum dans un groupe.',
    'too-many-pins': '10 conversations épinglées maximum.',
    'too-old': 'Ce message est trop ancien pour être affiché.',
    'bad-reset': 'Ce lien ne marche plus (il a déjà servi, ou il est trop vieux). Redemande-en un.',
    'bad-reset-email': 'Ce n’est pas l’email du compte de ce lien. Vérifie ton email.',
    'no-account': 'Aucun compte Papote avec cet email. Crée-en un avec « Créer un compte ».',
    'email-failed': 'L’email n’a pas pu partir. Réessaie plus tard.',
    'no-email': 'Papote ne peut pas encore envoyer d’emails. Demande à celui qui gère Papote.',
    blocked: 'Impossible : l’un de vous deux a bloqué l’autre.',
    'you-blocked': 'Tu as bloqué cette personne. Débloque-la d’abord.',
    refused: 'Action impossible.',
    'too-many-stickers': '60 stickers maximum. Retires-en un d’abord.',
    'poll-duplicate': 'Deux réponses du sondage sont pareilles.',
    'no-forward-once': 'Une photo à voir une fois ne peut pas être transférée.',
    'too-big': 'Image trop lourde.',
    'too-long': 'C’est trop long.',
    'too-many-stars': '500 messages enregistrés maximum. Retires-en d’abord.',
    'no-pin': 'Ce message ne peut pas être épinglé.',
    'no-forward-game': 'Un ancien jeu ne peut pas être transféré.',
    'bad-time': 'Choisis une heure dans le futur (dans 60 jours maximum).',
    'too-many-scheduled': '30 messages programmés maximum.',
    empty: 'Le message est vide.',
    'already-bought': 'Tu l’as déjà acheté.',
    'not-enough-points': 'Tu n’as pas assez de points.',
    'wheel-done': `Tu as acheté tes ${WHEEL.perDay} tickets du jour. Reviens demain !`,
    'season-over': 'La saison est finie : cet objet n’est plus en vente.',
  };
  return map[code] || 'Oups, une erreur est survenue. Réessaie.';
}

// "Lu jusqu'à" : gardé dans ce navigateur, et aussi sur le serveur
// (chat.reads[uid]) pour que ton ami voie que tu as lu ses messages
function readMs(chat, uid) {
  const t = chat?.reads?.[uid];
  return typeof t === 'number' ? t : 0;
}
function lastRead(chatId) {
  let local = 0;
  try { local = Number(localStorage.getItem(`papote_read_${me.uid}_${chatId}`)) || 0; } catch {}
  return Math.max(local, readMs(chats.find((c) => c.id === chatId), me.uid));
}
function markRead(chatId) {
  try { localStorage.setItem(`papote_read_${me.uid}_${chatId}`, String(serverNow())); } catch {}
}

// ---------- Connexion / inscription ----------
function selectTab(which) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === which);
    t.setAttribute('aria-selected', String(t.dataset.tab === which));
  });
  showAuthForm(which);
}
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
});

// Quelqu'un s'est déjà connecté sur cet appareil : on ouvre directement "Se connecter"
// (sinon on tombe sur "Créer un compte" et on croit que la connexion ne marche pas)
function rememberAccount() { try { localStorage.setItem('papote_has_account', '1'); } catch {} }
function hadAccount() { try { return localStorage.getItem('papote_has_account') === '1'; } catch { return false; } }
// Le dernier email utilisé ici : déjà rempli quand on revient se connecter
function rememberEmail(email) { try { if (email) localStorage.setItem('papote_last_email', email.trim()); } catch {} }
function lastEmail() { try { return localStorage.getItem('papote_last_email') || ''; } catch { return ''; } }
if (hadAccount()) { selectTab('login'); $('loginForm').email.value = lastEmail(); }

// Le petit œil : voir ce qu'on tape dans un mot de passe
const EYE_SVG = '<svg class="eye-on" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'
  + '<svg class="eye-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
function setPasswordVisible(input, visible) {
  input.type = visible ? 'text' : 'password';
  const b = input.parentElement.querySelector('.pw-eye');
  b.setAttribute('aria-pressed', String(visible));
  b.title = b.ariaLabel = visible ? 'Cacher le mot de passe' : 'Voir le mot de passe';
}
document.querySelectorAll('input[type=password]').forEach((input) => {
  // Pas de majuscule ni de correction automatique quand le mot de passe est visible (téléphone)
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('autocorrect', 'off');
  input.spellcheck = false;
  const wrap = document.createElement('span');
  wrap.className = 'pw-field';
  input.replaceWith(wrap);
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'pw-eye';
  b.innerHTML = EYE_SVG;
  wrap.append(input, b);
  setPasswordVisible(input, false);
  b.addEventListener('mousedown', (e) => e.preventDefault()); // le curseur reste dans le champ
  b.addEventListener('click', (e) => {
    e.preventDefault();
    setPasswordVisible(input, input.type === 'password');
    input.focus();
  });
});
// En envoyant le formulaire, on recache (pour que le navigateur propose d'enregistrer le mot de passe)
function hidePasswords(root = document) {
  root.querySelectorAll('.pw-field input').forEach((i) => setPasswordVisible(i, false));
}
document.addEventListener('submit', (e) => hidePasswords(e.target), true);

// Passer à "Se connecter" en gardant l'email déjà tapé
function goToLogin(email, message) {
  selectTab('login');
  if (email) $('loginForm').email.value = email;
  if (message) setMsg($('authMsg'), message);
  $('loginForm')[email ? 'password' : 'email'].focus();
}
function showAuthForm(which) {
  for (const f of ['signup', 'login', 'forgot', 'reset']) $(`${f}Form`).hidden = which !== f;
  document.querySelector('.tabs').hidden = which === 'forgot' || which === 'reset';
  setMsg($('authMsg'), '');
  $('authContest').hidden = true;
  $('invitedBox').hidden = which !== 'signup' || !$('invitedTitle').textContent;
}

$('signupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  const email = f.email.value.trim();
  const username = f.username.value.trim();
  const password = f.password.value;
  // Un email dans "Pseudo" : c'est presque toujours quelqu'un qui a déjà un compte
  if (username.includes('@')) {
    return goToLogin(email || username, 'Tu as déjà un compte ? Connecte-toi ici avec ton email et ton mot de passe. (Pour un nouveau compte, le pseudo ne peut pas être un email.)');
  }
  if (!USERNAME_RE.test(username)) return setMsg($('authMsg'), 'Pseudo : 3 à 20 caractères (lettres, chiffres, _ ou .).');
  if (password.length < 6) return setMsg($('authMsg'), 'Mot de passe trop court (6 caractères minimum).');
  if (!f.rules.checked) return setMsg($('authMsg'), 'Pour créer ton compte, coche « J’accepte les règles de Papote ».');

  btn.disabled = true;
  setMsg($('authMsg'), '');
  try {
    await api.signup(email, username, password, inviteCode());
    forgetInvite();
    rememberEmail(email);
    f.password.value = '';
    startSession();
  } catch (err) {
    if (err.code === 'email-taken') goToLogin(email, 'Cet email a déjà un compte : connecte-toi ici avec ton mot de passe.');
    else setMsg($('authMsg'), friendlyError(err));
    show('authScreen');
  } finally {
    btn.disabled = false;
  }
});

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  const email = f.email.value.trim();
  // Beaucoup tapent leur pseudo : il faut l'email du compte
  if (!email.includes('@')) {
    setMsg($('authMsg'), email ? 'Il faut l’email de ton compte (pas ton pseudo). Ex. : toi@exemple.fr' : 'Écris l’email de ton compte.');
    return f.email.focus();
  }
  if (!f.password.value) { setMsg($('authMsg'), 'Écris ton mot de passe.'); return f.password.focus(); }
  btn.disabled = true;
  setMsg($('authMsg'), '');
  try {
    try {
      await api.login(email, f.password.value);
    } catch (err) {
      if (err.code !== 'bad-credentials') throw err;
      // Peut-être un compte de l'ancienne version de Papote : on le reprend
      const r = await api.migrate(email, f.password.value);
      toast(`Bon retour ${r.username} ! Ton compte de l’ancienne version marche ici aussi ✓`);
    }
    rememberEmail(email);
    f.password.value = '';
    startSession();
  } catch (err) {
    setMsg($('authMsg'), friendlyError(err));
    $('authContest').hidden = err.code !== 'banned';
  } finally {
    btn.disabled = false;
  }
});

// ---------- Mot de passe oublié ----------
// 1. On demande un lien par email  2. Le lien ouvre Papote avec #reset=... pour choisir le nouveau
$('forgotBtn').addEventListener('click', () => {
  showAuthForm('forgot');
  $('forgotForm').email.value = $('loginForm').email.value || lastEmail();
  $('forgotForm').email.focus();
});
document.querySelectorAll('[data-back-login]').forEach((b) => b.addEventListener('click', () => {
  history.replaceState(null, '', location.pathname);
  resetToken = null;
  $('resetForm').email.readOnly = false;
  goToLogin($('loginForm').email.value || lastEmail());
}));

$('forgotForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type=submit]');
  btn.disabled = true;
  setMsg($('authMsg'), '');
  try {
    const r = await api.forgot(e.target.email.value.trim());
    if (r.askAdmin?.length) {
      setMsg($('authMsg'), `Demande à ${r.askAdmin.join(' ou ')} : il peut te créer un lien pour choisir un nouveau mot de passe. Donne-lui ton pseudo.`, true);
      return;
    }
    setMsg($('authMsg'), 'C’est parti ! Si un compte existe avec cet email, tu vas recevoir un email avec un lien dans quelques minutes. Regarde aussi dans les spams !', true);
  } catch (err) {
    setMsg($('authMsg'), friendlyError(err));
  } finally {
    btn.disabled = false;
  }
});

let resetToken = null; // le lien pour changer de mot de passe (#reset=...)
function checkResetLink() {
  const m = location.hash.match(/^#reset=([A-Za-z0-9]{32})$/);
  if (!m) return false;
  resetToken = m[1];
  show('authScreen');
  showAuthForm('reset');
  const f = $('resetForm');
  $('resetIntro').textContent = 'Vérification du lien…';
  api.resetInfo(resetToken).then((r) => {
    // L'email du compte est rempli tout seul (pas besoin de s'en souvenir)
    f.email.value = r.email;
    f.email.readOnly = true;
    $('resetIntro').textContent = `Compte « ${r.username} » : choisis ton nouveau mot de passe. Retiens bien cet email, c'est avec lui que tu te connectes.`;
    f.password.focus();
  }).catch((err) => {
    $('resetIntro').textContent = 'Choisis ton nouveau mot de passe.';
    setMsg($('authMsg'), friendlyError(err));
  });
  return true;
}

// ---------- Lien d'invitation (#invite=...) ----------
// Il reste dans l'adresse jusqu'à l'inscription : on peut recharger la page sans le perdre
function inviteCode() { return location.hash.match(/^#invite=([A-Za-z0-9]{12})$/)?.[1] || null; }
function forgetInvite() {
  if (!inviteCode()) return;
  history.replaceState(null, '', location.pathname);
  $('invitedTitle').textContent = '';
}
async function showInvite() {
  const code = inviteCode();
  if (!code) return;
  selectTab('signup');
  let title, text;
  try {
    const { username } = await api.inviteInfo(code);
    title = `${username} t’invite sur Papote !`;
    text = `Crée ton compte : tu as ${pointsLabel(INVITE.welcome)} offerts, et sa demande d’ami t’attend. ${username} verra ton pseudo et combien de messages tu as envoyés au début, jamais ce que tu écris.`;
  } catch (err) {
    if (err.code !== 'not-found') return; // pas de réseau : le lien sert quand même à l'inscription
    title = 'Ce lien d’invitation ne marche plus.';
    text = 'Tu peux quand même créer ton compte.';
  }
  $('invitedTitle').textContent = title;
  $('invitedText').textContent = text;
  $('invitedBox').hidden = $('signupForm').hidden;
}

// Lien ouvert alors que Papote est déjà ouvert dans cet onglet
window.addEventListener('hashchange', () => { if (inviteCode() || /^#reset=[A-Za-z0-9]{32}$/.test(location.hash)) location.reload(); });

$('resetForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.password.value.length < 6) return setMsg($('authMsg'), 'Mot de passe trop court (6 caractères minimum).');
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  setMsg($('authMsg'), '');
  try {
    const email = f.email.value.trim();
    await api.reset(resetToken, email, f.password.value);
    history.replaceState(null, '', location.pathname);
    resetToken = null;
    rememberEmail(email);
    f.email.readOnly = false;
    f.reset();
    toast('Mot de passe changé ✓');
    startSession();
  } catch (err) {
    setMsg($('authMsg'), friendlyError(err));
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll('[data-logout]').forEach((b) => b.addEventListener('click', async () => {
  await disablePush(true);
  await api.logout();
  cleanup();
  show('authScreen');
  goToLogin(lastEmail());
}));

// ---------- Session ----------
// Au démarrage : déjà connecté ? (le cookie de session est gardé par le navigateur)
async function boot() {
  if (checkResetLink()) return;
  show('loading');
  let who = 'unknown';
  try { who = await api.me(); } catch { /* pas de réseau : on essaie quand même de se connecter */ }
  if (!who) { show('authScreen'); showInvite(); return; }
  startSession();
}

function startSession() {
  rememberAccount();
  show('loading');
  api.connect(onServer);
}

// Tout ce que le serveur nous dit en direct
function onServer(ev) {
  switch (ev.t) {
    case 'ready': onReady(ev); break;
    case 'chat': onChat(ev.chat); break;
    case 'chatGone': onChatGone(ev.id, ev.kicked); break;
    case 'msg': onMsg(ev.chatId, ev.msg); break;
    case 'msgUpd': onMsg(ev.chatId, ev.msg, true); break;
    case 'person': onPerson(ev.person); break;
    case 'status': onStatus(ev); break;
    case 'typing': onTyping(ev.chatId, ev.uid); break;
    case 'invites': onInvites(ev.list || []); break;
    case 'pins': pins = ev.pins || []; renderLists(); paintPinBtn(); break;
    case 'msgGone': onMsgGone(ev.chatId, ev.id); break;
    case 'muted': muted = ev.muted || []; renderLists(); paintChatFlags(); break;
    case 'notif': applyNotifPref(ev.off ? 'off' : 'on'); break;
    case 'blocks': blocks = ev.blocks || []; renderLists(); refreshOpenChat(); break;
    case 'walls': walls = ev.walls || {}; applyChatWall(); break;
    case 'stickers': stickers = ev.stickers || []; renderStickers(); break;
    case 'stars': stars = ev.stars || []; refreshStars(); break;
    case 'archived': archived = ev.archived || []; renderLists(); break;
    case 'nicks': nicks = ev.nicks || {}; onNicks(); break;
    case 'points': onPoints(ev); break;
    case 'spam': onSpam(ev); break;
    case 'shop': onShop(ev.shop); break;
    case 'scheduled': scheduled = ev.list || []; paintChatFlags(); refreshScheduleDialog(); break;
    case 'notice': if (ev.from !== me?.uid && ev.chatId === openChatId) toast(ev.text); break;
    case 'call': onCallSignal(ev); break;
    case 'gcall': onGcall(ev); break;
    case 'reports': onReportCount(ev.count || 0); break;
    case 'offline': setOffline(true); break;
    case 'notices': notices = ev.list || []; showNewNotices(); break;
    case 'why': sanctionWhy = ev.text || ''; break; // la raison, juste avant d'être déconnecté par l'admin
    case 'loggedOut':
      if (deletingMe) break; // c'est moi qui supprime mon compte : openDeleteMe() s'occupe de la suite
      cleanup();
      show('authScreen');
      goToLogin(ev.deleted ? '' : lastEmail(), ev.banned ? friendlyError({ code: 'banned', reason: sanctionWhy })
        : ev.deleted ? `Ce compte a été supprimé par l’admin de Papote.${sanctionWhy ? ` Raison : ${sanctionWhy}.` : ''}` : 'Tu as été déconnecté. Reconnecte-toi.');
      $('authContest').hidden = !(ev.banned || ev.deleted);
      sanctionWhy = '';
      break;
    case 'personGone': onPersonGone(ev.uid); break;
  }
}

function byLast(a, b) { return (b.lastAt || 0) - (a.lastAt || 0); } // plus récentes en haut

// Connecté (au démarrage, ou de nouveau après une coupure) : le serveur envoie tout
function onReady(s) {
  const first = !me || me.uid !== s.me.uid;
  serverOffset = s.now - Date.now();
  // Mon fuseau horaire, pour que Team Papote m'écrive à minuit chez moi. Si l'horloge de l'appareil est fausse,
  // son fuseau l'est sûrement aussi : on ne dit rien, le serveur le devine avec la connexion internet.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && Math.abs(serverOffset) < 5 * 60000) api.call('tz', { tz }).catch(() => {});
  me = { uid: s.me.uid, username: s.me.username, avatar: s.me.avatar || null, status: s.me.status || '' };
  people = s.people;
  peopleStatus = new Map(people.filter((p) => p.status).map((p) => [p.uid, p.status]));
  peopleWorn = new Map(people.map((p) => [p.uid, p.worn]));
  muted = s.muted || [];
  blocks = s.blocks || [];
  walls = s.walls || {};
  stickers = s.stickers || [];
  renderStickers();
  stars = s.stars || [];
  archived = s.archived || [];
  nicks = s.nicks || {};
  scheduled = s.scheduled || [];
  peopleByUid = new Map(people.map((p) => [p.uid, p.username]));
  avatars = new Map(people.filter((p) => p.avatar).map((p) => [p.uid, p.avatar]));
  pins = s.pins || [];
  pushKey = s.pushKey || null;
  // Notifications coupées : le choix est gardé dans le compte (le même sur l'ordi et le téléphone).
  // Avant, il n'était gardé que sur l'appareil : on l'envoie une fois au compte.
  let wasOffHere = false;
  try { wasOffHere = !localStorage.getItem('papote_notif_v2') && localStorage.getItem('papote_notif') === 'off'; localStorage.setItem('papote_notif_v2', '1'); } catch {}
  if (wasOffHere && !s.notifOff) api.call('notif', { off: true }).catch(() => {});
  else {
    saveNotifPref(s.notifOff ? 'off' : 'on');
    refreshNotifUI();
    if (s.notifOff) disablePush(); // coupées depuis un autre appareil
  }
  gifsEnabled = !!s.gifs;
  $('adminBox').hidden = !s.admin;
  $('adminBtn').hidden = !s.admin;
  isAdmin = !!s.admin;
  $('proBtn').hidden = !s.pro;
  if (isInstalled()) $('proBtn').target = '_blank'; // Papote installé : Papote Pro s'ouvre à côté, pas dans sa fenêtre
  setReportCount(s.reports || 0);
  notices = s.notices || [];
  if (s.rulesOk === false) openRules(true);
  else showNewNotices();
  myEmail = s.email || '';
  $('myAccount').textContent = myEmail ? `Tu es connecté avec : ${myEmail}${s.admin ? ' (admin)' : ''}` : '';
  if (s.email) rememberEmail(s.email);
  typingNow.clear();
  // L'onglet est caché : le serveur enverra les notifications push
  if (document.visibilityState !== 'visible') api.call('vis', { hidden: true }).catch(() => {});
  ensurePush();
  friendStatus.clear();
  for (const [uid, st] of Object.entries(s.status || {})) friendStatus.set(uid, st);
  chats = s.chats.sort(byLast);
  invites = s.invites || [];
  gcalls = s.gcalls || {};
  rejoinGroupCall(); // la connexion est revenue pendant un appel de groupe
  // Ce qui est arrivé pendant la coupure (sons et notifications)
  for (const c of chats) noticeChat(c);
  chatsLoaded = true;

  if (first) {
    // Les couleurs choisies sur un autre appareil reviennent avec le compte
    if (s.me.prefs) Theme.set(s.me.prefs);
    refreshSettingsUI();
    show('app');
    refreshNotifUI();
  }
  onShop(s.shop || shop);
  // Clic sur une notification alors que Papote était fermé : #chat=... ouvre la bonne conversation
  const hm = location.hash.match(/^#chat=([A-Za-z0-9_]+)$/);
  if (hm) {
    history.replaceState(null, '', location.pathname);
    if (chats.some((c) => c.id === hm[1])) setTimeout(() => openChat(hm[1]));
  }
  if (inviteCode()) {
    forgetInvite();
    toast('Tu as déjà un compte : ce lien sert à en créer un.');
  }
  setOffline(false);
  renderLists();
  if (openChatId) {
    const c = chats.find((x) => x.id === openChatId);
    if (!c) { closeChat(); toast('Cette conversation a été supprimée.'); }
    else { renderChatState(c); loadMessages(openChatId); }
  }
  if (document.visibilityState !== 'visible') goAwaySoon();
}

// "Connecté" / "Hors ligne…" (ou mon humeur) sous ton pseudo
let isOffline = false;
function setOffline(off) {
  const el = document.querySelector('.side-head .me small');
  isOffline = off;
  if (!el) return;
  el.textContent = off ? 'Hors ligne… reconnexion' : (me?.status || 'Connecté');
  el.classList.toggle('has-status', !off && !!me?.status);
}

function onChat(c) {
  const i = chats.findIndex((x) => x.id === c.id);
  if (i >= 0) chats[i] = c; else chats.push(c);
  chats.sort(byLast);
  noticeChat(c);
  renderLists();
  if (openChatId === c.id) { renderChatState(c); paintSeen(); markSeen(c.id); }
}

function onChatGone(id, kicked = '') {
  const known = chats.some((c) => c.id === id);
  chats = chats.filter((c) => c.id !== id);
  knownLastAt.delete(id);
  delete gcalls[id];
  if (call?.chatId === id) endCall(); // on ne reste pas dans l'appel d'une conversation qu'on n'a plus
  const open = openChatId === id;
  if (open) closeChat();
  if (kicked && known) toast(`L’admin de Papote t’a retiré du groupe « ${kicked} ».`);
  else if (open) toast('Cette conversation a été supprimée.');
  renderLists();
}

// Quelqu'un s'inscrit, ou change sa photo de profil
// Un compte banni ou supprimé disparaît (aussi des résultats de recherche)
function onPersonGone(uid) {
  if (!me || uid === me.uid) return;
  people = people.filter((p) => p.uid !== uid);
  found = found.filter((p) => p.uid !== uid);
  renderLists();
}
function onPerson(p) {
  if (!me) return;
  if (p.uid === me.uid) {
    me.avatar = p.avatar || null;
    me.status = p.status || '';
    paintAvatar($('meAvatar'), me.username, me.uid);
    paintAvatarSettings();
    setOffline(isOffline);
    return;
  }
  if (p.avatar) avatars.set(p.uid, p.avatar); else avatars.delete(p.uid);
  if (p.status) peopleStatus.set(p.uid, p.status); else peopleStatus.delete(p.uid);
  const newLook = JSON.stringify(p.worn || {}) !== JSON.stringify(wornOf(p.uid));
  peopleWorn.set(p.uid, p.worn);
  const known = people.find((x) => x.uid === p.uid);
  if (known) Object.assign(known, p);
  else {
    people.push(p);
    people.sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
  }
  peopleByUid.set(p.uid, p.username);
  renderLists();
  const c = chats.find((x) => x.id === openChatId);
  if (c) { paintChatHead(c); paintChatStatus(); }
  if (newLook) repaintMessagesOf(p.uid);
}

function onStatus({ uid, online, lastSeen }) {
  if (!uid) return;
  friendStatus.set(uid, { online, lastSeen });
  renderLists();
  paintChatStatus();
}

// Un message nouveau (ou modifié : réaction) dans une conversation
function onMsg(chatId, m, update = false) {
  if (m && !update) stopTyping(chatId, m.from); // il a fini d'écrire : le message est là
  if (m && !update && !m.deleted) noteCallMsg(chatId, m);
  if (!m || chatId !== openChatId) return;
  // Message supprimé : on arrête d'y répondre ou de le modifier
  if (m.deleted) {
    if (replyingTo?.id === m.id) cancelReply();
    if (editingId === m.id) cancelEdit();
  }
  const i = currentMsgs.findIndex((x) => x.id === m.id);
  if (i >= 0) {
    const next = [...currentMsgs];
    next[i] = m;
    renderMessages(next);
  } else if (!update) {
    renderMessages([...currentMsgs, m]);
    if (partyYear(m)) openParty(m);
  } else {
    return;
  }
  markRead(chatId);
  markSeen(chatId);
}

function cleanup() {
  stopPresence();
  chatsLoaded = false;
  knownLastAt.clear();
  me = null; chats = []; people = []; peopleByUid = new Map(); openChatId = null;
  currentMsgs = [];
  replyingTo = null;
  editingId = null;
  typingNow.clear();
  closeSearch();
  closeEmojiPanel();
  cancelRecording();
  endCall(null, { silent: true });
  invites = []; muted = []; blocks = []; walls = {}; stickers = []; gcalls = {};
  stars = []; archived = []; nicks = {}; scheduled = []; showArchived = false;
  shop = noShop(); peopleWorn = new Map();
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('replyBar').hidden = true;
  $('peopleList').replaceChildren();
  found = []; foundFor = '';
  $('addForm').username.value = '';
  $('peopleBox').hidden = true;
  $('app').classList.remove('in-chat');
  $('chatInner').hidden = true;
  $('chatEmpty').hidden = false;
  $('adminBox').hidden = true;
  $('adminBtn').hidden = true;
  $('proBtn').hidden = true;
  $('adminResetOut').hidden = true;
  $('adminResetUser').value = '';
}

// ---------- Liste des amis et demandes ----------
// Une conversation est soit entre 2 amis, soit un groupe (group = true)
function isGroup(chat) { return !!chat?.group; }
function isTeam(chat) { return !!chat && !isGroup(chat) && chat.requestedBy === TEAM.uid; } // le compte officiel
function otherUid(chat) { return chat.members.find((u) => u !== me.uid); }
function otherName(chat) { const u = otherUid(chat); return nicks[u] || chat.names?.[u] || '?'; }
function chatTitle(chat) { return isGroup(chat) ? (chat.title || 'Groupe') : otherName(chat); }
function paintChatAvatar(el, chat) {
  paintAvatar(el, chatTitle(chat), isGroup(chat) ? null : otherUid(chat));
  el.classList.toggle('group', isGroup(chat));
}
// En haut de la conversation : le nom et la photo
function paintChatHead(chat) {
  paintName($('chatName'), chatTitle(chat), isGroup(chat) ? {} : wornOf(otherUid(chat)));
  paintChatAvatar($('chatAvatar'), chat);
}
function isPinned(chatId) { return pins.includes(chatId); }

// Le pseudo de n'importe qui (moi, un ami, ou un membre d'un groupe)
function userName(uid) {
  if (me && uid === me.uid) return me.username;
  if (nicks[uid]) return nicks[uid];
  return realName(uid);
}
// Le vrai pseudo (sans surnom)
function realName(uid) {
  if (me && uid === me.uid) return me.username;
  if (peopleByUid.has(uid)) return peopleByUid.get(uid);
  for (const c of chats) if (c.names?.[uid]) return c.names[uid];
  return '?';
}

function renderLists() {
  const reqList = $('requestsList');
  const friendsList = $('friendsList');
  reqList.replaceChildren();
  friendsList.replaceChildren();

  const incoming = chats.filter((c) => !c.accepted && c.requestedBy !== me.uid);
  const outgoing = chats.filter((c) => !c.accepted && c.requestedBy === me.uid);
  // Les conversations épinglées d'abord (dans l'ordre où on les a épinglées), puis les plus récentes
  const allFriends = chats.filter((c) => c.accepted);
  const archivedChats = allFriends.filter((c) => isArchived(c.id)).sort(byLast);
  const friends = allFriends.filter((c) => !isArchived(c.id)).sort((a, b) => {
    const pa = pins.indexOf(a.id);
    const pb = pins.indexOf(b.id);
    if (pa >= 0 || pb >= 0) return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb);
    return byLast(a, b);
  });

  for (const c of incoming) {
    const li = document.createElement('li');
    li.className = 'request';
    const av = document.createElement('span'); av.className = 'avatar'; paintAvatar(av, otherName(c), otherUid(c));
    const info = document.createElement('div'); info.className = 'info';
    const n = document.createElement('strong'); n.textContent = otherName(c);
    const s = document.createElement('small'); s.textContent = 'veut être ton ami';
    info.append(n, s);
    const actions = document.createElement('div'); actions.className = 'actions';
    const yes = document.createElement('button'); yes.className = 'btn primary tiny'; yes.textContent = 'Accepter';
    yes.onclick = () => askAccept(c);
    const no = document.createElement('button'); no.className = 'btn ghost tiny'; no.textContent = 'Refuser';
    no.onclick = () => removeChat(c, false);
    actions.append(yes, no);
    li.append(av, info, actions);
    reqList.append(li);
  }
  for (const c of outgoing) {
    const li = document.createElement('li');
    li.className = 'request';
    const av = document.createElement('span'); av.className = 'avatar'; paintAvatar(av, otherName(c), otherUid(c));
    const info = document.createElement('div'); info.className = 'info';
    const n = document.createElement('strong'); n.textContent = otherName(c);
    const s = document.createElement('small'); s.textContent = 'demande envoyée, en attente…';
    info.append(n, s);
    const cancel = document.createElement('button'); cancel.className = 'btn ghost tiny'; cancel.textContent = 'Annuler';
    cancel.onclick = () => removeChat(c, false);
    li.append(av, info, cancel);
    reqList.append(li);
  }
  for (const inv of invites) {
    const li = mk('li', 'request');
    const av = mk('span', 'avatar'); paintAvatar(av, inv.title);
    const info = mk('div', 'info');
    info.append(mk('strong', '', inv.title), mk('small', '', `${inv.by} t’invite dans ce groupe`));
    const see = mk('button', 'btn primary tiny', 'Voir'); see.type = 'button';
    see.onclick = () => openInvite(inv);
    li.append(av, info, see);
    reqList.append(li);
  }
  $('requestsBox').hidden = incoming.length + outgoing.length + invites.length === 0;

  const shownChats = showArchived ? [...friends, ...archivedChats] : friends;
  shownChats.forEach((c, idx) => {
    // La ligne "Archivées (3)" entre les conversations normales et les archivées
    if (idx === friends.length && showArchived) friendsList.append(archiveRow(archivedChats));
    const li = document.createElement('li');
    li.className = 'friend';
    li.tabIndex = 0;
    li.dataset.chat = c.id;
    if (c.id === openChatId) li.classList.add('active');
    if (isArchived(c.id)) li.classList.add('archived');
    const at = toDate(c.lastAt);
    const unread = isUnread(c);
    const count = unreadCount(c);
    if (unread) li.classList.add('unread');

    const group = isGroup(c);
    const av = document.createElement('span'); av.className = 'avatar'; paintChatAvatar(av, c);
    if (!group && isOnline(otherUid(c))) { av.classList.add('online'); av.title = 'En ligne'; }
    const info = document.createElement('div'); info.className = 'info';
    const name = document.createElement('div'); name.className = 'name';
    const nm = document.createElement('span'); nm.className = 'nm'; paintName(nm, chatTitle(c), group ? {} : wornOf(otherUid(c)));
    const tm = document.createElement('span'); tm.className = 'time'; tm.textContent = c.lastText ? shortTime(at) : '';
    if (isMuted(c.id)) {
      const mu = document.createElement('span');
      mu.className = 'pinned muted-ico';
      mu.title = 'En silencieux';
      mu.innerHTML = ICONS.bellOff;
      tm.prepend(mu);
    }
    if (isPinned(c.id)) {
      const pin = document.createElement('span');
      pin.className = 'pinned';
      pin.title = 'Épinglée';
      pin.innerHTML = ICONS.pin;
      tm.prepend(pin);
    }
    name.append(nm, tm);
    const prev = document.createElement('div'); prev.className = 'preview';
    let who = '';
    if (c.lastFrom === me.uid) who = 'Toi : ';
    else if (group && c.lastFrom) who = `${userName(c.lastFrom)} : `;
    const typers = typingIn(c.id);
    if (typers.length) {
      prev.classList.add('typing');
      prev.textContent = typingLabel(c, typers);
    } else if (draftOf(c.id) && c.id !== openChatId) {
      // Un message commencé mais pas envoyé
      prev.classList.add('draft');
      prev.append(mk('b', '', 'Brouillon : '), draftOf(c.id).replace(/\s+/g, ' '));
    } else {
      prev.textContent = c.lastText
        ? who + c.lastText
        : group ? `Groupe · ${c.members.length} membre${c.members.length > 1 ? 's' : ''}` : 'Dis bonjour !';
    }
    info.append(name, prev);
    li.append(av, info);
    if (unread) {
      const d = mk('span', count ? 'dot count' : 'dot', count ? (count > 99 ? '99+' : String(count)) : null);
      if (count) d.setAttribute('aria-label', `${count} non lu${count > 1 ? 's' : ''}`);
      if (isMuted(c.id)) d.classList.add('quiet');
      li.append(d);
    }
    li.onclick = () => openChat(c.id);
    li.onkeydown = (e) => { if (e.key === 'Enter') openChat(c.id); };
    friendsList.append(li);
  });
  if (archivedChats.length && !showArchived) friendsList.append(archiveRow(archivedChats));
  $('noFriends').hidden = allFriends.some((c) => !isTeam(c));
  const onlineNow = friends.filter((c) => !isGroup(c) && isOnline(otherUid(c))).length;
  $('onlineCount').textContent = onlineNow ? `· ${onlineNow} en ligne` : '';

  // (les conversations archivées ou en silencieux ne comptent pas dans le titre de l'onglet)
  const unreadChats = friends.filter((c) => isUnread(c) && !isMuted(c.id)).length;
  const total = unreadChats + incoming.length + invites.length;
  document.title = (total ? `(${total}) ` : '') + 'Papote — discute avec tes amis';
  // Le petit chiffre sur l'icône de l'appli installée
  try { if (total) navigator.setAppBadge?.(total)?.catch(() => {}); else navigator.clearAppBadge?.()?.catch(() => {}); } catch {}

  renderPeople();
  paintHome();
}

// ---------- L'accueil, quand aucune conversation n'est ouverte ----------
// Ce que j'ai raté (messages, demandes d'amis, invitations), qui est en ligne, et mon objectif dans la boutique.
function paintHome() {
  if (!me || openChatId) return;
  const hour = new Date().getHours();
  paintAvatar($('homeAvatar'), me.username, me.uid);
  $('homeHello').textContent = hour >= 5 && hour < 18 ? 'Bonjour' : 'Bonsoir';
  paintName($('homeName'), me.username, shop.worn);

  // Comme le chiffre de l'onglet : sans les conversations archivées ou en silencieux
  const active = chats.filter((c) => c.accepted && !isArchived(c.id));
  const unread = active.filter((c) => isUnread(c) && !isMuted(c.id)).sort(byLast);
  const asks = chats.filter((c) => !c.accepted && c.requestedBy !== me.uid);
  const rows = [
    ...asks.map((c) => homeRow((av) => paintChatAvatar(av, c), otherName(c), 'veut être ton ami', 'Voir', () => askAccept(c))),
    ...invites.map((inv) => homeRow((av) => paintAvatar(av, inv.title), inv.title, `${inv.by} t’invite dans ce groupe`, 'Voir', () => openInvite(inv))),
    ...unread.map((c) => {
      const n = unreadCount(c);
      const who = isGroup(c) && c.lastFrom ? `${userName(c.lastFrom)} : ` : '';
      return homeRow((av) => paintChatAvatar(av, c), chatTitle(c), who + (c.lastText || ''), n ? (n > 99 ? '99+' : String(n)) : '', () => openChat(c.id));
    }),
  ];
  const shown = rows.slice(0, 5);
  $('homeMissedBox').hidden = !rows.length;
  $('homeMissed').replaceChildren(...shown);
  const more = rows.length - shown.length;
  $('homeMore').hidden = !more;
  $('homeMore').textContent = more ? `Et ${more} de plus dans la liste à gauche.` : '';

  const alone = !asks.length && !active.some((c) => !isTeam(c));
  $('homeAlone').hidden = !alone;
  $('homeLead').textContent = rows.length ? 'Il y a du nouveau.'
    : alone ? 'Ajoute un ami pour commencer à discuter.' : 'Tu as tout lu. Choisis un ami pour discuter.';

  const live = active.filter((c) => !isGroup(c) && !isTeam(c) && isOnline(otherUid(c))).sort(byLast).slice(0, 10);
  $('homeOnlineBox').hidden = !live.length;
  $('homeFriends').replaceChildren(...live.map((c) => {
    const btn = mk('button', 'home-friend');
    btn.type = 'button';
    btn.title = chatTitle(c);
    const av = mk('span', 'avatar online');
    paintChatAvatar(av, c);
    av.setAttribute('aria-hidden', 'true');
    btn.append(av, mk('span', 'home-name', chatTitle(c)));
    btn.onclick = () => openChat(c.id);
    const li = mk('li');
    li.append(btn);
    return li;
  }));
  paintGoal();
}
function homeRow(paint, name, text, tag, go) {
  const btn = mk('button', 'home-row');
  btn.type = 'button';
  const av = mk('span', 'avatar');
  paint(av);
  av.setAttribute('aria-hidden', 'true');
  const info = mk('span', 'info');
  info.append(mk('strong', '', name), mk('small', '', text));
  btn.append(av, info);
  if (tag) btn.append(mk('b', tag === 'Voir' ? 'see' : 'dot count', tag));
  btn.onclick = go;
  const li = mk('li');
  li.append(btn);
  return li;
}
$('homeAdd').addEventListener('click', () => $('addForm').username.focus());
$('homeInvite').addEventListener('click', () => openInvitePage());

// ----- Mon objectif : l'article que je vise (choisi dans la boutique, gardé dans ce navigateur) -----
const goalKey = () => `papote_goal_${me?.uid}`;
function goalItem() {
  const wanted = (it) => !!it && !shop.owned.includes(it.id) && onSale(it, false, serverNow());
  let mine = null;
  try { mine = itemById(localStorage.getItem(goalKey())); } catch {}
  if (wanted(mine)) return mine;
  // Rien de choisi : le prochain article que je ne peux pas encore acheter, sinon le Pass
  const left = ITEMS.filter(wanted).sort((a, b) => a.price - b.price);
  return left.find((it) => it.price > shop.points) || PASS;
}
function setGoal(it) {
  try { localStorage.setItem(goalKey(), it.id); } catch {}
  paintHome();
}
function paintGoal() {
  const box = $('homeGoal');
  const act = mk('button', 'btn ghost small');
  act.type = 'button';
  const info = mk('div', 'info');
  if (hasPass()) { // tout est gratuit : plus besoin d'économiser
    info.append(mk('strong', '', 'Tu as le Pass Boutique'), mk('small', '', 'Tous les objets sont gratuits pour toi.'));
    act.textContent = 'Boutique';
    act.onclick = openShop;
    box.replaceChildren(info, act);
    return;
  }
  const it = goalItem();
  const missing = it.price - shop.points;
  const bar = mk('div', 'goal-bar');
  const fill = mk('i');
  fill.style.width = `${Math.min(100, Math.max(0, (shop.points / it.price) * 100))}%`;
  bar.append(fill);
  const kind = KINDS.find((k) => k.id === it.kind)?.name.replace(/s$/, '');
  info.append(
    mk('strong', '', kind ? `${kind} ${it.name}` : it.name), bar,
    mk('small', '', missing > 0
      ? `${shop.points.toLocaleString('fr-FR')} sur ${pointsLabel(it.price)}, encore ${missing.toLocaleString('fr-FR')}`
      : 'Tu as assez de points !'),
  );
  act.textContent = missing > 0 ? 'Changer' : 'L’acheter';
  if (missing <= 0) act.className = 'btn primary small';
  act.onclick = () => openShopAt(it);
  box.replaceChildren(shopLook(it), info, act);
}

// ---------- Chercher quelqu'un par son pseudo ----------
// La liste de tous les inscrits n'est jamais montrée : pour ajouter quelqu'un,
// il faut connaître son pseudo exact. (Mes amis, eux, sont trouvés avec un bout de leur pseudo.)
function chatIdWith(uid) { return [me.uid, uid].sort().join('_'); }

let found = [];         // résultats de la recherche (venus du serveur)
let foundFor = '';      // ce qui avait été tapé pour ces résultats
let findTimer = null;
function searchText() { return $('addForm').username.value.trim().replace(/^@/, '').toLowerCase(); }

function findPeople() {
  clearTimeout(findTimer);
  const q = searchText();
  if (q.length < 3 || !/^[a-z0-9_.]+$/.test(q)) { found = []; foundFor = q; renderPeople(); return; }
  findTimer = setTimeout(async () => {
    try {
      const res = await api.call('findPeople', { q });
      if (searchText() !== q) return; // on a tapé autre chose entre-temps
      found = res || [];
      foundFor = q;
      for (const p of found) { if (p.avatar) avatars.set(p.uid, p.avatar); peopleWorn.set(p.uid, p.worn); }
      renderPeople();
    } catch (err) {
      console.error(err);
      if (searchText() === q) setMsg($('addMsg'), friendlyError(err));
    }
  }, 250);
}

function renderPeople() {
  const list = $('peopleList');
  if (!me) return;
  list.replaceChildren();
  const search = searchText();
  const box = $('peopleBox');
  box.hidden = !search;
  if (!search) return;
  // Mes amis (un bout du pseudo ou du surnom suffit), puis la personne qui a exactement ce pseudo
  const mine = people.filter((p) => (isBlockedByMe(p.uid) || chats.some((x) => x.id === chatIdWith(p.uid)))
    && (p.username.toLowerCase().includes(search) || (nicks[p.uid] || '').toLowerCase().includes(search))).slice(0, 10);
  const shown = [...mine, ...(foundFor === search ? found.filter((p) => !mine.some((x) => x.uid === p.uid)) : [])];

  for (const p of shown) {
    const c = chats.find((x) => x.id === chatIdWith(p.uid));
    const li = document.createElement('li');
    li.className = 'person';
    const av = document.createElement('span'); av.className = 'avatar'; paintAvatar(av, p.username, p.uid);
    if (c?.accepted && isOnline(p.uid)) { av.classList.add('online'); av.title = 'En ligne'; }
    const info = document.createElement('div'); info.className = 'info'; info.textContent = p.username;
    const st = peopleStatus.get(p.uid) || p.status;
    if (st) info.append(mk('small', 'mood', st));
    li.append(av, info);

    if (isBlockedByMe(p.uid)) {
      const b = document.createElement('button'); b.className = 'btn ghost tiny'; b.textContent = 'Débloquer';
      b.onclick = () => setBlocked(p.uid, false);
      li.append(b);
    } else if (c?.accepted) {
      const b = document.createElement('button'); b.className = 'btn ghost tiny'; b.textContent = 'Discuter';
      b.onclick = () => openChat(c.id);
      li.append(b);
    } else if (c && c.requestedBy === me.uid) {
      const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'Demande envoyée';
      li.append(t);
    } else if (c) {
      const b = document.createElement('button'); b.className = 'btn primary tiny'; b.textContent = 'Accepter';
      b.onclick = () => askAccept(c);
      li.append(b);
    } else {
      const b = document.createElement('button'); b.className = 'btn primary tiny'; b.textContent = 'Ajouter';
      b.onclick = async () => {
        b.disabled = true;
        try {
          await sendRequest(p.uid, p.username);
          toast(`Demande envoyée à ${p.username} !`);
        } catch (err) {
          console.error(err);
          b.disabled = false;
          toast(friendlyError(err));
        }
      };
      li.append(b);
    }
    list.append(li);
  }

  const empty = $('noPeople');
  empty.hidden = shown.length > 0;
  if (search.length < 3) empty.textContent = 'Tape le pseudo exact de ton ami.';
  else if (!/^[a-z0-9_.]+$/.test(search)) empty.textContent = 'Un pseudo n’a que des lettres, des chiffres, _ ou .';
  else if (foundFor !== search) empty.textContent = 'Recherche…';
  else empty.textContent = `Personne ne s’appelle exactement « ${search} ». Demande son pseudo à ton ami.`;
}

$('addForm').username.addEventListener('input', () => { setMsg($('addMsg'), ''); findPeople(); });
$('addForm').username.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.target.value = ''; setMsg($('addMsg'), ''); findPeople(); }
});

// Envoie une demande d'ami (crée la conversation, en attente d'acceptation)
async function sendRequest(uid) {
  return api.call('request', { to: uid });
}

// Ajouter un ami avec son pseudo
$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = e.target.username;
  const name = input.value.trim();
  const msg = $('addMsg');
  setMsg(msg, '');
  if (!USERNAME_RE.test(name)) return setMsg(msg, "Ce pseudo n'est pas valide.");
  if (name.toLowerCase() === me.username.toLowerCase()) return setMsg(msg, "C'est toi ça 😄");

  try {
    const person = [...people, ...found].find((p) => p.username.toLowerCase() === name.toLowerCase());
    if (!person) {
      // Pas dans les résultats : on demande au serveur avec le pseudo exact
      try { await api.call('request', { name }); }
      catch (err) { return setMsg(msg, err?.code === 'not-found' ? `Personne ne s'appelle « ${name} ».` : friendlyError(err)); }
      input.value = ''; findPeople();
      return setMsg(msg, `Demande envoyée à ${name} !`, true);
    }
    const uid = person.uid;
    const chatId = chatIdWith(uid);

    const existing = chats.find((c) => c.id === chatId);
    if (existing) {
      if (existing.accepted) { openChat(chatId); return setMsg(msg, 'Vous êtes déjà amis.', true); }
      if (existing.requestedBy === me.uid) return setMsg(msg, 'Demande déjà envoyée, attends sa réponse.', true);
      input.value = '';
      findPeople();
      return askAccept(existing);
    }

    await sendRequest(uid);
    input.value = '';
    findPeople();
    setMsg(msg, `Demande envoyée à ${person.username} !`, true);
  } catch (err) {
    console.error(err);
    setMsg(msg, friendlyError(err));
  }
});

// Avant d'accepter : est-ce que je connais vraiment cette personne ?
async function askAccept(c) {
  const name = otherName(c);
  const uid = otherUid(c);
  const common = mk('p', 'settings-note', 'Amis en commun : …');
  const body = [
    mk('p', '', `Est-ce que tu connais ${name} en vrai ?`),
    common,
    mk('p', 'settings-note', 'N’importe qui peut mentir sur son nom, sa photo ou son âge. Si tu as un doute, demande-lui en vrai si c’est bien son compte, ou refuse. Personne ne saura pourquoi.'),
  ];
  const block = mk('button', 'btn ghost small danger', 'Bloquer'); block.type = 'button';
  block.onclick = () => { groupDialog.close(); setBlocked(uid, true); };
  const no = mk('button', 'btn ghost small', 'Refuser'); no.type = 'button';
  no.onclick = () => { groupDialog.close(); removeChat(c, false); };
  const yes = mk('button', 'btn primary small', 'Oui, j’accepte'); yes.type = 'button';
  yes.onclick = () => { groupDialog.close(); acceptRequest(c); };
  openGroupDialog(`Demande d’ami de ${name}`, body, [block, no, yes]);
  try {
    const { names } = await api.call('mutual', { chatId: c.id });
    if (names.length) common.textContent = `👥 ${names.length} ami${names.length > 1 ? 's' : ''} en commun : ${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}`;
    else { common.textContent = '⚠️ Vous n’avez aucun ami en commun. Fais bien attention.'; common.classList.add('warn-note'); }
  } catch { common.textContent = 'Amis en commun : impossible de vérifier pour le moment.'; }
}

// Invitations dans un groupe : on voit qui est dedans avant d'accepter
function onInvites(list) {
  const fresh = list.filter((i) => !invites.some((x) => x.chatId === i.chatId));
  invites = list;
  renderLists();
  if (!fresh.length || notifPref() === 'off') return;
  playDing();
  for (const i of fresh) showNotif('Invitation dans un groupe', `${i.by} t’invite dans « ${i.title} »`, null);
}
function openInvite(inv) {
  const friends = new Set(friendChats().map((c) => c.names?.[otherUid(c)]));
  const list = mk('ul', 'list member-list');
  let strangers = 0;
  for (const name of inv.members) {
    const li = mk('li', 'member');
    const av = mk('span', 'avatar'); paintAvatar(av, name);
    li.append(av, mk('div', 'info', name));
    if (friends.has(name)) li.append(mk('span', 'tag', 'ton ami'));
    else strangers++;
    list.append(li);
  }
  const body = [
    mk('p', '', `${inv.by} t’invite dans « ${inv.title} ».`),
    mk('h3', '', `Qui est dedans (${inv.members.length})`), list,
  ];
  if (strangers) body.push(mk('p', 'settings-note warn-note', `⚠️ ${strangers > 1 ? `${strangers} personnes ne sont pas tes amis` : 'Une personne n’est pas ton ami'} : tout le groupe pourra t’écrire.`));
  const msg = mk('p', 'msg'); body.push(msg);
  const answer = (yes) => async () => {
    no.disabled = ok.disabled = true;
    try {
      await api.call('answerInvite', { chatId: inv.chatId, yes });
      groupDialog.close();
      if (yes) openChat(inv.chatId);
    } catch (err) { no.disabled = ok.disabled = false; setMsg(msg, err?.code === 'not-found' ? 'Cette invitation n’existe plus.' : friendlyError(err)); }
  };
  const no = mk('button', 'btn ghost small', 'Refuser'); no.type = 'button';
  const ok = mk('button', 'btn primary small', 'Entrer dans le groupe'); ok.type = 'button';
  no.onclick = answer(false); ok.onclick = answer(true);
  openGroupDialog('Invitation dans un groupe', body, [no, ok]);
}

async function acceptRequest(c) {
  try {
    await api.call('accept', { chatId: c.id });
    toast(`Tu es maintenant ami avec ${otherName(c)} !`);
  } catch (err) {
    console.error(err);
    toast('Impossible d’accepter la demande.');
  }
}

async function removeChat(c, ask = true) {
  if (ask && !confirm(`Retirer ${otherName(c)} de tes amis ? Votre conversation sera supprimée pour vous deux.`)) return;
  try {
    if (openChatId === c.id) closeChat();
    await api.call('remove', { chatId: c.id });
  } catch (err) {
    console.error(err);
    toast('Action impossible pour le moment.');
  }
}

// ---------- Conversation ----------
let chatLoading = null; // les messages de la conversation ouverte arrivent
function openChat(chatId) {
  const c = chats.find((x) => x.id === chatId);
  if (!c) return;
  if (openChatId && !editingId) saveDraft(openChatId);
  setManualUnread(chatId, false);
  openChatId = chatId;
  hasMore = false;
  $('chatEmpty').hidden = true;
  $('chatInner').hidden = false;
  $('app').classList.add('in-chat');
  paintChatHead(c);
  $('messages').replaceChildren();
  mediaCache.clear();
  renderedIds.clear();
  currentMsgs = [];
  closeReactPicker();
  closeSearch();
  closeEmojiPanel();
  cancelRecording();
  replyingTo = null;
  editingId = null;
  // Le brouillon de cette conversation revient
  textarea.value = draftOf(chatId);
  autoGrow();
  stickToBottom = true;
  closeAttachMenu();
  closeMentions();
  applyChatWall();
  renderChatState(c);
  renderLists();

  chatLoading = loadMessages(chatId);

  if (matchMedia('(min-width: 761px)').matches) $('sendForm').text.focus();
}

// Les 50 derniers messages (les nouveaux arrivent ensuite en direct)
async function loadMessages(chatId) {
  try {
    const { msgs, more, oldest } = await api.call('messages', { chatId });
    if (openChatId !== chatId) return;
    // On garde ceux qui sont encore en train de partir
    const sending = currentMsgs.filter((m) => m.pending && !msgs.some((x) => x.id === m.id));
    hasMore = more;
    oldestId = oldest || msgs[0]?.id || null;
    const party = msgs.findLast((m) => partyYear(m) && m.at > lastRead(chatId)); // un message de fête pas encore ouvert
    renderMessages([...msgs, ...sending]);
    markRead(chatId);
    markSeen(chatId);
    if (party) openParty(party);
  } catch (err) {
    console.error(err);
    if (openChatId === chatId && err.code !== 'logged-out') toast('Impossible de charger les messages.');
  }
}

// Bouton "Messages plus anciens" en haut de la conversation
let oldestId = null; // le plus ancien message chargé (même s'il est caché pour moi)
async function loadOlder(btn) {
  const chatId = openChatId;
  const first = oldestId || currentMsgs.find((m) => !m.pending)?.id;
  if (!chatId || !first) return;
  btn.disabled = true;
  try {
    const { msgs, more, oldest } = await api.call('messages', { chatId, before: first });
    if (openChatId !== chatId) return;
    hasMore = more;
    oldestId = oldest || msgs[0]?.id || oldestId;
    for (const m of msgs) renderedIds.add(m.id); // pas d'animation pour les anciens
    const box = $('messages');
    const height = box.scrollHeight;
    const top = box.scrollTop;
    renderMessages([...msgs, ...currentMsgs], { older: true });
    box.scrollTop = top + (box.scrollHeight - height); // on reste au même endroit
  } catch (err) {
    console.error(err);
    btn.disabled = false;
    toast('Impossible de charger les messages.');
  }
}

function closeChat() {
  closeReactPicker();
  closeSearch();
  closeEmojiPanel();
  cancelRecording();
  currentMsgs = [];
  cancelReply();
  cancelEdit();
  if (openChatId) { markRead(openChatId); saveDraft(openChatId); }
  textarea.value = '';
  autoGrow();
  openChatId = null;
  $('app').classList.remove('in-chat');
  $('chatInner').hidden = true;
  $('chatEmpty').hidden = false;
  renderLists();
}

function renderChatState(c) {
  const blocked = chatBlocked(c);
  const team = isTeam(c);
  const note = $('pendingNote');
  note.hidden = !blocked && !team;
  note.replaceChildren();
  if (team) {
    const ask = mk('a', '', 'Écris-nous sur la page Contact');
    ask.href = '/contact';
    ask.target = '_blank';
    ask.rel = 'noopener';
    const text = mk('span', '', 'On ne peut pas répondre à Team Papote. Une question ? ');
    text.append(ask, '.');
    note.append(text);
  } else if (blocked === 'me') {
    note.append(`Tu as bloqué ${otherName(c)}. `);
    const un = mk('button', 'btn ghost tiny', 'Débloquer');
    un.type = 'button';
    un.onclick = () => setBlocked(otherUid(c), false);
    note.append(un);
  } else if (blocked) {
    note.textContent = `Tu ne peux plus écrire à ${otherName(c)}.`;
  }
  $('sendForm').hidden = !c.accepted || !!blocked || team;
  if ($('sendForm').hidden) { closeAttachMenu(); closeMentions(); closeEmojiPanel(); }
  // Le nom du groupe peut changer pendant qu'on discute
  paintChatHead(c);
  $('removeBtn').hidden = true; // (dans le menu ⋮ maintenant)
  const canCall = c.accepted && !blocked && !team && !!window.RTCPeerConnection;
  $('callBtn').hidden = !canCall;
  $('videoBtn').hidden = !canCall;
  $('chatMenuBtn').hidden = !c.accepted;
  paintChatFlags();
  $('groupBtn').hidden = !isGroup(c);
  $('chatHeadInfo').disabled = !c.accepted;
  $('chatHeadInfo').title = isGroup(c) ? 'Infos du groupe' : 'Voir le profil';
  paintPinnedBar();
  paintGcallBar();
  $('searchBtn').hidden = !c.accepted;
  $('pinBtn').hidden = !c.accepted;
  paintPinBtn();
  paintReplyBar();
  paintChatStatus();
  paintComposer();
}

// ---------- Épingler une conversation ----------
function paintPinBtn() {
  const on = !!openChatId && isPinned(openChatId);
  const b = $('pinBtn');
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Désépingler' : 'Épingler en haut de la liste';
}
async function togglePin() {
  const chatId = openChatId;
  if (!chatId) return;
  const pinned = !isPinned(chatId);
  try {
    const r = await api.call('pin', { chatId, pinned });
    pins = r.pins;
    renderLists();
    paintPinBtn();
    toast(pinned ? 'Conversation épinglée 📌' : 'Conversation désépinglée');
  } catch (err) {
    toast(friendlyError(err));
  }
}
$('pinBtn').addEventListener('click', togglePin);

// ---------- "… est en train d'écrire" ----------
const typingNow = new Map(); // chatId -> Map(uid -> fin)
const TYPING_SHOW = 6000;    // l'indication reste 6 s après le dernier signal
const TYPING_EVERY = 3000;   // on prévient au plus toutes les 3 s pendant qu'on tape
let typingSentAt = 0;
let typingSentFor = null;

function onTyping(chatId, uid) {
  if (!uid || uid === me?.uid) return;
  if (!typingNow.has(chatId)) typingNow.set(chatId, new Map());
  typingNow.get(chatId).set(uid, Date.now() + TYPING_SHOW);
  paintTyping(chatId);
  setTimeout(() => paintTyping(chatId), TYPING_SHOW + 50);
}
function stopTyping(chatId, uid) {
  const m = typingNow.get(chatId);
  if (m?.delete(uid)) paintTyping(chatId);
}
function typingIn(chatId) {
  const m = typingNow.get(chatId);
  if (!m) return [];
  const now = Date.now();
  for (const [uid, until] of m) if (until < now) m.delete(uid);
  return [...m.keys()];
}
function typingLabel(c, uids) {
  if (!isGroup(c)) return 'écrit…';
  if (uids.length === 1) return `${userName(uids[0])} écrit…`;
  if (uids.length === 2) return `${userName(uids[0])} et ${userName(uids[1])} écrivent…`;
  return 'Plusieurs personnes écrivent…';
}
function paintTyping(chatId) {
  renderLists();
  if (chatId !== openChatId) return;
  paintChatStatus();
  const box = $('messages');
  box.querySelector('.typing-bubble')?.remove();
  if (!typingIn(chatId).length) return;
  const b = document.createElement('div');
  b.className = 'typing-bubble';
  b.setAttribute('aria-label', 'En train d’écrire');
  b.innerHTML = '<span></span><span></span><span></span>';
  box.append(b);
  keepBottom();
}
// Pendant qu'on tape, on prévient les autres (pas à chaque lettre : toutes les 3 s)
function sendTyping() {
  const c = chats.find((x) => x.id === openChatId);
  if (!c?.accepted || editingId || !textarea.value.trim()) return;
  const now = Date.now();
  if (typingSentFor === c.id && now - typingSentAt < TYPING_EVERY) return;
  typingSentAt = now;
  typingSentFor = c.id;
  api.call('typing', { chatId: c.id }).catch(() => {});
}

// ---------- Photos, vidéos, fichiers ----------
function fileKind(type) {
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  return 'file';
}
function fileLabel(f) {
  const k = fileKind(f.type || '');
  if (k === 'image') return '📷 Photo';
  if (k === 'video') return '🎬 Vidéo';
  if (k === 'audio') return '🎵 Audio';
  const t = '📎 ' + f.name;
  return t.length > 80 ? t.slice(0, 80) + '…' : t;
}
function prettySize(n) {
  if (n < 1024) return `${n} o`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} Ko`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1).replace('.', ',')} Mo`;
  return `${(n / 1024 ** 3).toFixed(1).replace('.', ',')} Go`;
}

function fileCard(f) {
  const a = document.createElement('a');
  a.className = 'file-card';
  a.href = f.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = f.name;
  a.innerHTML = '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M12 12v6M9 15l3 3 3-3"/></svg>';
  const info = document.createElement('span');
  const n = document.createElement('strong'); n.textContent = f.name;
  const s = document.createElement('small'); s.textContent = prettySize(f.size || 0);
  info.append(n, s);
  a.append(info);
  return a;
}

// Les photos/vidéos déjà affichées sont gardées : une vidéo en lecture
// ne s'arrête pas quand un nouveau message arrive.
const mediaCache = new Map();
let stickToBottom = true;
const renderedIds = new Set(); // messages déjà affichés (pour n'animer que les nouveaux)
let currentMsgs = [];          // messages de la conversation ouverte
$('messages').addEventListener('scroll', () => {
  const box = $('messages');
  stickToBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
});
function keepBottom() { if (stickToBottom) $('messages').scrollTop = $('messages').scrollHeight; }

function mediaFor(m) {
  if (m.once) return onceCard(m); // (change quand quelqu'un l'ouvre : pas gardé)
  if (mediaCache.has(m.id)) return mediaCache.get(m.id);
  if (m.sticker) {
    const img = document.createElement('img');
    img.src = m.sticker.url;
    img.alt = 'Sticker';
    img.className = 'sticker-img';
    img.style.aspectRatio = `${m.sticker.w} / ${m.sticker.h}`;
    img.onload = keepBottom;
    mediaCache.set(m.id, img);
    return img;
  }
  if (m.voice) {
    const el = voicePlayer(m.voice);
    mediaCache.set(m.id, el);
    return el;
  }
  if (m.gif) {
    const img = document.createElement('img');
    img.src = m.gif.url;
    img.alt = 'GIF';
    img.className = 'photo gif';
    img.style.aspectRatio = `${m.gif.w} / ${m.gif.h}`;
    img.style.width = `${Math.min(260, m.gif.w * 1.3)}px`;
    img.referrerPolicy = 'no-referrer';
    img.onload = keepBottom;
    mediaCache.set(m.id, img);
    return img;
  }
  if (m.image) {
    // Photo réduite par le site avant l'envoi
    const img = document.createElement('img');
    img.src = m.image.url;
    img.alt = m.image.name || 'Photo';
    img.className = 'photo';
    img.style.aspectRatio = `${m.image.w} / ${m.image.h}`;
    img.style.width = `${Math.min(320, m.image.w)}px`; // une petite image n'est pas agrandie
    img.onload = keepBottom;
    mediaCache.set(m.id, img);
    return img;
  }
  const f = m.file;
  const kind = fileKind(f.type || '');
  let el;
  if (kind === 'image') {
    el = document.createElement('a');
    el.href = f.url; el.target = '_blank'; el.rel = 'noopener';
    const img = document.createElement('img');
    img.src = f.url; img.alt = f.name; img.loading = 'lazy';
    img.onload = keepBottom;
    // Format que le navigateur ne sait pas afficher (ex. HEIC) : on montre le fichier
    img.onerror = () => { const card = fileCard(f); mediaCache.set(m.id, card); el.replaceWith(card); };
    el.append(img);
  } else if (kind === 'video' || kind === 'audio') {
    el = document.createElement(kind);
    el.src = f.url; el.controls = true; el.preload = 'metadata';
    el.playsInline = true;
    el.onloadedmetadata = keepBottom;
    el.onerror = () => { const card = fileCard(f); mediaCache.set(m.id, card); el.replaceWith(card); };
  } else {
    el = fileCard(f);
  }
  mediaCache.set(m.id, el);
  return el;
}

function renderMessages(msgs, { older = false } = {}) {
  currentMsgs = msgs;
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  box.replaceChildren();
  if (hasMore) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'btn ghost tiny load-more';
    more.textContent = 'Voir les messages plus anciens';
    more.onclick = () => loadOlder(more);
    box.append(more);
  }
  const openC = chats.find((x) => x.id === openChatId);
  if (openC?.ephemeral) box.append(mk('div', 'notice-line', `⏱️ Messages éphémères : ils disparaissent ${ttlLabel(openC.ephemeral)} après l’envoi.`));
  if (!msgs.length) {
    const d = document.createElement('div');
    d.className = 'day';
    d.textContent = 'Aucun message pour l’instant. Lance la discussion !';
    box.append(d);
  }
  const group = isGroup(openC);
  // Messages dangereux : repérés ici, sur mon appareil (rien n'est envoyé à l'admin)
  const danger = findDanger(msgs.filter((m) => !m.deleted).map((m) => ({
    id: m.id, from: m.from, at: toDate(m.at).getTime(), text: m.poll ? [m.poll.q, ...(m.poll.opts || []).map((o) => o?.text ?? o)].join(' \n ') : m.text,
  })), me.uid);
  const hints = hiddenHints();
  let lastDay = '';
  let lastFrom = '';
  for (const m of msgs) {
    const at = toDate(m.at);
    const day = at.toDateString();
    if (day !== lastDay) {
      lastDay = day;
      lastFrom = '';
      const d = document.createElement('div');
      d.className = 'day';
      d.textContent = dayLabel(at);
      box.append(d);
    }
    const mine = m.from === me.uid;
    const media = !m.deleted && (m.file || m.image || m.gif || m.voice || m.sticker || m.once);
    const jumbo = !media && !m.deleted && !m.replyTo && !m.poll && !m.game && isJumbo(m.text);
    const b = document.createElement('div');
    b.className = 'bubble' + (mine ? ' me' : '') + (media ? ' media' : '') + (m.voice ? ' voice-msg' : '')
      + (m.deleted ? ' deleted' : '') + (jumbo ? ' jumbo' : '') + (m.sticker ? ' sticker' : '')
      + (m.poll ? ' poll-msg' : '') + (m.once ? ' once-msg' : '') + (mentionsMe(m) ? ' mentioned' : '')
      + (m.game ? ' game-msg' : '');
    // Seuls les nouveaux messages font la petite animation (pas à chaque mise à jour)
    if (!renderedIds.has(m.id)) { b.classList.add('new'); renderedIds.add(m.id); }
    b.dataset.id = m.id;
    b.dataset.at = String(at.getTime());
    // Le style de bulle acheté dans la boutique
    const skin = wornOf(m.from).bulle;
    if (skin && !m.deleted && !jumbo && !m.sticker) b.dataset.bulle = skin;
    // Dans un groupe : le pseudo au-dessus du premier message de chaque personne
    if (group && !mine && m.from !== lastFrom) {
      const who = document.createElement('div');
      who.className = 'sender';
      paintName(who, userName(m.from), wornOf(m.from));
      who.style.color = colorFor(userName(m.from));
      b.append(who);
    }
    lastFrom = m.from;
    if (m.deleted) {
      b.append(document.createTextNode(mine ? 'Tu as supprimé ce message' : 'Message supprimé'));
      const t = document.createElement('time');
      t.textContent = hhmm(at);
      b.append(t);
      const acts = document.createElement('div');
      acts.className = 'msg-actions';
      const mb = document.createElement('button');
      mb.type = 'button';
      mb.className = 'react-btn more-btn';
      mb.title = 'Plus';
      mb.setAttribute('aria-label', 'Supprimer pour moi');
      mb.innerHTML = ICONS.dots;
      acts.append(mb);
      b.append(acts);
      box.append(b);
      continue;
    }
    if (m.fwd) b.append(mk('div', 'fwd-label', '↪️ Transféré'));
    if (m.replyTo) b.append(quoteFor(m.replyTo));
    if (m.poll) {
      b.append(pollCard(m));
    } else if (m.game) {
      b.append(gameCard(m));
    } else if (media) {
      b.append(mediaFor(m));
      if (m.text && !m.once) { const c = document.createElement('div'); c.className = 'caption'; c.append(richText(m.text)); b.append(c); }
    } else if (partyYear(m)) {
      b.classList.add('party-msg');
      b.append(partyCard(m));
    } else {
      b.append(richText(m.text));
    }
    const t = document.createElement('time');
    t.textContent = (stars.includes(m.id) ? '⭐ ' : '') + (m.expires ? '⏱️ ' : '') + (m.edited ? 'modifié · ' : '') + hhmm(at);
    if (m.expires) t.title = `Disparaît le ${toDate(m.expires).toLocaleString('fr-FR')}`;
    if (m.edited) t.title = `Modifié le ${toDate(m.edited).toLocaleString('fr-FR')}`;
    if (mine) {
      // ✓ envoyé, ✓✓ vu (mis à jour par paintSeen)
      b.dataset.pending = m.pending ? '1' : '';
      const ticks = document.createElement('span');
      ticks.className = 'ticks';
      t.append(ticks);
    }
    b.append(t);

    // Boutons pour réagir et répondre (visibles au survol, sur ordinateur)
    const actions = document.createElement('div');
    actions.className = 'msg-actions';
    const rb = document.createElement('button');
    rb.type = 'button';
    rb.className = 'react-btn';
    rb.title = 'Réagir';
    rb.setAttribute('aria-label', 'Réagir avec un emoji');
    rb.innerHTML = ICONS.smile;
    const rp = document.createElement('button');
    rp.type = 'button';
    rp.className = 'reply-btn';
    rp.title = 'Répondre';
    rp.setAttribute('aria-label', 'Répondre à ce message');
    rp.innerHTML = ICONS.reply;
    // ⋯ : le menu complet (modifier, supprimer, copier…)
    const mb = document.createElement('button');
    mb.type = 'button';
    mb.className = 'react-btn more-btn';
    mb.title = mine ? 'Modifier, supprimer…' : 'Plus';
    mb.setAttribute('aria-label', mine ? 'Modifier ou supprimer ce message' : 'Plus d’actions');
    mb.innerHTML = ICONS.dots;
    if (isTeam(openC)) actions.append(rb, mb); else actions.append(rb, rp, mb);
    b.append(actions);

    const pill = reactionsPill(m);
    if (pill) { b.classList.add('has-reacts'); b.append(pill); }
    box.append(b);
    if (danger.has(m.id) && !hints.includes(m.id)) box.append(dangerHint(m, danger.get(m.id)));
  }
  paintSeen();
  if (typingIn(openChatId).length) paintTyping(openChatId);
  if (!older && (nearBottom || msgs.at(-1)?.from === me.uid)) { box.scrollTop = box.scrollHeight; stickToBottom = true; }
}

// ---------- Les messages de fête de Team Papote ----------
function calmMode() { return document.documentElement.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches; }
// Le message lui-même : la première ligne en grand, et un bouton pour revoir l'animation
function partyCard(m) {
  const box = mk('div', 'party-card');
  const [first, ...rest] = m.text.split('\n');
  box.append(mk('strong', '', first));
  for (const part of rest.join('\n').trim().split('\n\n')) box.append(mk('p', part.startsWith('🎁') ? 'party-gift' : '', part));
  const button = (text, act) => {
    const b = mk('button', 'party-btn', text);
    b.type = 'button';
    b.onclick = act;
    box.append(b);
  };
  if (m.text.includes('🎁')) button('Ouvrir la boutique', openShop);
  if (!calmMode()) button('Revoir le feu d’artifice', () => startParty(m));
  return box;
}
// La première fois : on montre le message depuis son début (sur un petit écran, il est plus haut que la conversation)
function openParty(m) {
  const box = $('messages');
  const b = box.querySelector(`.bubble[data-id="${m.id}"]`);
  if (b) {
    stickToBottom = false;
    box.scrollTop += b.getBoundingClientRect().top - box.getBoundingClientRect().top - 10;
  }
  startParty(m);
}
// L'animation part du message. Pas pendant un appel, ni si les animations sont coupées.
function startParty(m) {
  if (calmMode() || call) return;
  if (document.visibilityState !== 'visible') { // la conversation est restée ouverte derrière : on attend le retour
    document.addEventListener('visibilitychange', () => { if (currentMsgs.some((x) => x.id === m.id)) startParty(m); }, { once: true });
    return;
  }
  const r = document.querySelector(`.bubble[data-id="${m.id}"]`)?.getBoundingClientRect();
  playParty({ year: partyYear(m), name: me.username, from: r ? { x: r.left + r.width / 2, y: r.top + 20 } : { x: innerWidth / 2, y: innerHeight } });
}

// ---------- Alerte privée sous un message dangereux (visible par moi seul) ----------
const DANGER_HINTS = {
  enfant: ['Fais attention', 'Personne n’a le droit de te demander des photos intimes ou de garder un secret avec un adulte. Ne réponds pas, n’envoie rien et parles-en à un adulte de confiance.', [['119', 'Enfant en danger'], ['17', 'Police']], 'enfant'],
  detresse: ['Quelqu’un va peut-être très mal', 'Ne reste pas seul avec ça : parles-en à un adulte de confiance. Au 3114, on écoute jour et nuit, gratuitement.', [['3114', 'Prévention du suicide'], ['15', 'Urgence']], 'autre'],
  crime: ['Ce message parle peut-être de quelque chose de dangereux', 'Ne donne ni argent, ni mot de passe, ni adresse. Si on te menace, préviens un adulte de confiance.', [['17', 'Danger immédiat']], 'menace'],
  harcelement: ['Ce message peut être du harcèlement', 'Ce n’est pas ta faute. Tu peux le signaler, bloquer la personne et en parler à un adulte de confiance.', [['3018', 'Harcèlement']], 'harcelement'],
};
const hintsKey = () => `papote_hints_${me.uid}`;
function hiddenHints() { try { return JSON.parse(localStorage.getItem(hintsKey())) || []; } catch { return []; } }
function hideHint(msgId) {
  try { localStorage.setItem(hintsKey(), JSON.stringify([...hiddenHints(), msgId].slice(-300))); } catch {}
  for (const el of document.querySelectorAll('.danger-hint')) if (el.dataset.for === msgId) el.remove();
}
function dangerHint(m, cat) {
  const mine = m.from === me.uid;
  const [title, text, phones, reason] = DANGER_HINTS[cat];
  const el = mk('div', 'danger-hint' + (mine ? ' me' : ''));
  el.setAttribute('role', 'note');
  el.dataset.for = m.id;
  el.append(mk('strong', '', mine ? '💜 Tu n’es pas seul' : `⚠️ ${title}`));
  el.append(mk('p', '', mine ? 'Si tu vas mal, parles-en à quelqu’un de confiance. Au 3114, on t’écoute jour et nuit, gratuitement.' : text));
  const row = mk('div', 'inline-row');
  for (const [num, label] of phones) {
    const a = mk('a', 'btn ghost tiny', `📞 ${num} · ${label}`); a.href = `tel:${num}`;
    row.append(a);
  }
  if (!mine) {
    const rep = mk('button', 'btn primary tiny', 'Signaler'); rep.type = 'button';
    rep.onclick = () => reportMessage(m.id, reason);
    row.append(rep);
    if (!isBlockedByMe(m.from)) {
      const bl = mk('button', 'btn ghost tiny', 'Bloquer'); bl.type = 'button';
      bl.onclick = () => setBlocked(m.from, true);
      row.append(bl);
    }
  }
  const hide = mk('button', 'btn ghost tiny', 'Cacher'); hide.type = 'button';
  hide.onclick = () => hideHint(m.id);
  row.append(hide);
  el.append(row, mk('small', '', 'Toi seul vois cette alerte. Rien n’a été envoyé à l’admin.'));
  return el;
}

// Un message fait seulement d'1 à 3 emojis s'affiche en grand, sans bulle
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|⃣|[#*0-9]️?⃣|\s)+$/u;
function isJumbo(text) {
  if (!text || text.length > 40 || !EMOJI_ONLY.test(text)) return false;
  let n = 0;
  for (const seg of new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(text.trim())) {
    if (seg.segment.trim()) n++;
  }
  return n >= 1 && n <= 3;
}

// ---------- Messages vocaux : le petit lecteur ----------
function fmtDur(s) {
  s = Math.max(0, Math.round(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
let playingAudio = null;
function voicePlayer(v) {
  const wrap = document.createElement('div');
  wrap.className = 'voice';
  const audio = new Audio();
  audio.preload = 'none';
  audio.src = v.url;
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'vplay';
  play.setAttribute('aria-label', 'Écouter le message vocal');
  play.innerHTML = ICONS.play;
  const bar = document.createElement('div');
  bar.className = 'vbar';
  const fill = document.createElement('span');
  bar.append(fill);
  const time = document.createElement('span');
  time.className = 'vtime';
  time.textContent = fmtDur(v.dur);
  wrap.append(play, bar, time);
  // La durée enregistrée par le navigateur n'est pas toujours connue : on garde celle envoyée
  const total = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : v.dur || 0);
  play.onclick = () => {
    if (audio.paused) {
      if (playingAudio && playingAudio !== audio) playingAudio.pause();
      playingAudio = audio;
      audio.play().catch((err) => { console.warn('audio', err); toast('Impossible de lire ce message vocal.'); });
    } else audio.pause();
  };
  audio.onplay = () => { play.innerHTML = ICONS.pause; play.setAttribute('aria-label', 'Pause'); wrap.classList.add('playing'); };
  audio.onpause = () => { play.innerHTML = ICONS.play; play.setAttribute('aria-label', 'Écouter le message vocal'); wrap.classList.remove('playing'); };
  audio.ontimeupdate = () => {
    const d = total();
    fill.style.width = d ? `${Math.min(100, (audio.currentTime / d) * 100)}%` : '0%';
    time.textContent = fmtDur(audio.currentTime || 0);
  };
  audio.onended = () => { fill.style.width = '0%'; time.textContent = fmtDur(v.dur); };
  bar.onclick = (e) => {
    const d = total();
    if (!d) return;
    const r = bar.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(d, ((e.clientX - r.left) / r.width) * d));
    if (audio.paused) play.click();
  };
  return wrap;
}

// ---------- Vu / pas encore vu ----------
const ICONS = {
  dots: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  pending: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/></svg>',
  sent: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  seen: '<svg viewBox="0 0 24 24"><path d="M1.5 12.5l4.5 4.5 9.5-9.5M11 17l9.5-9.5"/></svg>',
  smile: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>',
  reply: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5M9 3h6l-1 6 4 4v2H6v-2l4-4z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  forward: '<svg viewBox="0 0 24 24"><path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M4 22V4M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M17.9 17.9A10 10 0 0 1 12 20c-7 0-10-8-10-8a18 18 0 0 1 4.1-5.9M9.9 4.2A9 9 0 0 1 12 4c7 0 10 8 10 8a18 18 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M2 2l20 20"/></svg>',
  sticker: '<svg viewBox="0 0 24 24"><path d="M21 12V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7z"/><path d="M21 12h-5a4 4 0 0 0-4 4v5M8.5 14.5s1 1.5 3.5 1.5M9 9h.01M15 9h.01"/></svg>',
  bellOff: '<svg viewBox="0 0 24 24"><path d="M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17 17 0 0 1 18 8M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.3-5M2 2l20 20"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
  timer: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>',
  block: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  userX: '<svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M17 8l5 5M22 8l-5 5"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/></svg>',
  archive: '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/></svg>',
  unread: '<svg viewBox="0 0 24 24"><path d="M22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11"/><path d="M2 6l10 7 4-2.8"/><circle cx="19.5" cy="4.5" r="2.5" fill="currentColor"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/></svg>',
};
const TICK_LABEL = { pending: 'Envoi…', sent: 'Envoyé', seen: 'Vu' };

// Met les ✓ / ✓✓ à jour, et "Vu à 14:32" sous ton dernier message
function paintSeen() {
  const c = chats.find((x) => x.id === openChatId);
  const box = $('messages');
  box.querySelector('.seen-label')?.remove();
  if (!c) return;
  // ✓✓ quand tout le monde (les autres membres) a vu le message
  const others = c.members.filter((u) => u !== me.uid);
  const theirRead = others.length ? Math.min(...others.map((u) => readMs(c, u))) : 0;
  box.querySelectorAll('.bubble.me').forEach((b) => {
    const state = b.dataset.pending ? 'pending' : theirRead >= Number(b.dataset.at) ? 'seen' : 'sent';
    const t = b.querySelector('.ticks');
    if (!t || t.dataset.state === state) return;
    t.dataset.state = state;
    t.innerHTML = ICONS[state];
    t.title = TICK_LABEL[state];
  });
  const last = currentMsgs[currentMsgs.length - 1];
  if (isGroup(c)) {
    // Groupe : "Vu par Léa, Tom" (ou "Vu par tout le monde")
    if (!last || last.from !== me.uid || last.pending) return;
    const lastMs = toDate(last.at).getTime();
    const seenBy = others.filter((u) => readMs(c, u) >= lastMs);
    if (!seenBy.length) return;
    const label = document.createElement('div');
    label.className = 'seen-label';
    label.textContent = seenBy.length === others.length && others.length > 1
      ? 'Vu par tout le monde'
      : `Vu par ${seenBy.map(userName).join(', ')}`;
    box.append(label);
    keepBottom();
    return;
  }
  if (last && last.from === me.uid && !last.pending && theirRead >= toDate(last.at).getTime()) {
    const d = new Date(theirRead);
    const label = document.createElement('div');
    label.className = 'seen-label';
    label.textContent = d.toDateString() === new Date().toDateString()
      ? `Vu à ${hhmm(d)}`
      : `Vu ${dayLabel(d).toLowerCase()} à ${hhmm(d)}`;
    box.append(label);
    keepBottom();
  }
}

// Dit à ton ami que tu as vu ses messages (seulement si la page est vraiment affichée)
// On retient le dernier message de l'ami déjà signalé "vu" (par son id, pas par l'heure :
// l'horloge de l'ordi peut être décalée par rapport à celle de Firebase).
const seenWriting = new Set();
const seenUpTo = new Map(); // chatId -> id du dernier message de l'ami signalé "vu"
function markSeen(chatId) {
  if (!chatId || chatId !== openChatId || document.visibilityState !== 'visible') return;
  const c = chats.find((x) => x.id === chatId);
  if (!c?.accepted || seenWriting.has(chatId)) return;
  let lastTheirs = null;
  for (let i = currentMsgs.length - 1; i >= 0; i--) {
    if (currentMsgs[i].from !== me.uid) { lastTheirs = currentMsgs[i]; break; }
  }
  if (!lastTheirs || seenUpTo.get(chatId) === lastTheirs.id) return;
  if (readMs(c, me.uid) >= toDate(lastTheirs.at).getTime()) { seenUpTo.set(chatId, lastTheirs.id); return; }
  seenWriting.add(chatId);
  api.call('seen', { chatId })
    .catch((err) => console.error('vu', err)) // pas de nouvel essai pour ce message (sinon ça tourne en boucle)
    .finally(() => {
      seenUpTo.set(chatId, lastTheirs.id);
      seenWriting.delete(chatId);
      markSeen(chatId); // un message est peut-être arrivé pendant l'envoi
    });
}
document.addEventListener('visibilitychange', () => markSeen(openChatId));
window.addEventListener('focus', () => markSeen(openChatId));

// ---------- Nouvelle version du site ----------
// Si la page reste ouverte longtemps, elle garderait l'ancienne version (sans les
// nouveautés comme "Vu"). On vérifie de temps en temps et on recharge tout seul.
let appVersion = null;
async function fetchAppVersion() {
  try {
    const r = await fetch('app.js', { method: 'HEAD', cache: 'no-store' });
    return r.ok ? (r.headers.get('etag') || r.headers.get('last-modified')) : null;
  } catch { return null; }
}
async function checkForUpdate() {
  const v = await fetchAppVersion();
  if (!v) return;
  if (!appVersion) { appVersion = v; return; }
  if (v === appVersion) return;
  const busy = $('sendForm').text.value.trim() || currentUpload || call;
  if (busy) { toast('Nouvelle version de Papote : recharge la page quand tu as fini.'); appVersion = v; return; }
  location.reload();
}
checkForUpdate();
setInterval(checkForUpdate, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });

// ---------- Réagir à un message avec un emoji ----------
const QUICK_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
const MORE_EMOJIS = [
  '🔥', '🥰', '😍', '😆', '🤣', '😊', '😎', '🤔', '😭', '😱', '🙏', '👏',
  '🎉', '💯', '👀', '🤝', '💀', '🥳', '😴', '🤯', '👌', '✨', '💪', '😅',
];

function nameOfUid(uid) {
  return uid === me.uid ? 'Toi' : userName(uid);
}

// La petite bulle sous le message : ❤️😂 2
function reactionsPill(m) {
  const entries = Object.entries(m.reactions || {}).filter(([, e]) => typeof e === 'string' && e);
  if (!entries.length) return null;
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'reacts' + (m.reactions[me.uid] ? ' mine' : '');
  const distinct = [...new Set(entries.map(([, e]) => e))];
  pill.textContent = distinct.join('') + (entries.length > 1 ? ` ${entries.length}` : '');
  const who = entries.map(([uid, e]) => `${nameOfUid(uid)} : ${e}`).join(', ');
  pill.title = who;
  pill.setAttribute('aria-label', `Réactions — ${who}`);
  return pill;
}

async function react(msgId, emoji) {
  const chatId = openChatId;
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!chatId || !m) return;
  const same = m.reactions?.[me.uid] === emoji;
  try {
    // retoucher le même emoji le retire
    await api.call('react', { chatId, msgId, emoji: same ? null : emoji });
  } catch (err) {
    console.error('réaction', err);
    toast('Réaction pas envoyée. Réessaie.');
  }
}

const reactPicker = document.createElement('div');
reactPicker.className = 'react-picker';
reactPicker.hidden = true;
reactPicker.setAttribute('role', 'dialog');
reactPicker.setAttribute('aria-label', 'Choisis un emoji');
document.body.append(reactPicker);
let pickerMsgId = null;

function emojiButton(e, current) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = e;
  b.setAttribute('aria-label', e);
  b.setAttribute('aria-pressed', String(e === current));
  b.onclick = () => { const id = pickerMsgId; closeReactPicker(); react(id, e); };
  return b;
}

function openReactPicker(bubble) {
  const msgId = bubble.dataset.id;
  const m = currentMsgs.find((x) => x.id === msgId);
  const c = chats.find((x) => x.id === openChatId);
  if (!m || m.pending || !c) return;
  if (m.deleted || !c.accepted) { openHideOnly(bubble, m); return; }
  closeReactPicker();
  pickerMsgId = msgId;
  const current = m.reactions?.[me.uid];
  const row = document.createElement('div');
  row.className = 'row';
  for (const e of QUICK_EMOJIS) row.append(emojiButton(e, current));
  const more = document.createElement('div');
  more.className = 'more';
  more.hidden = true;
  for (const e of MORE_EMOJIS) more.append(emojiButton(e, current));
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'plus';
  plus.title = 'Plus d’emojis';
  plus.setAttribute('aria-label', 'Plus d’emojis');
  plus.setAttribute('aria-expanded', 'false');
  plus.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
  plus.onclick = () => {
    more.hidden = !more.hidden;
    plus.setAttribute('aria-expanded', String(!more.hidden));
    placePicker(bubble);
  };
  row.append(plus);
  // Répondre, copier, et pour ses propres messages : modifier, supprimer
  const actions = document.createElement('div');
  actions.className = 'pick-actions';
  const action = (icon, label, fn, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'reply-action ' + cls;
    b.innerHTML = icon + `<span>${label}</span>`;
    b.onclick = () => { const id = pickerMsgId; closeReactPicker(); fn(id); };
    actions.append(b);
  };
  if (!chatBlocked(c) && !isTeam(c)) action(ICONS.reply, 'Répondre', startReply);
  if (m.text && !m.once) action(ICONS.copy, 'Copier', copyMessage);
  if (!m.once && !m.game) action(ICONS.forward, 'Transférer', openForward);
  if (m.image || (m.gif && false)) action(ICONS.sticker, 'Faire un sticker', stickerFromMessage);
  action(ICONS.star, stars.includes(m.id) ? 'Retirer des favoris' : 'Enregistrer ⭐', toggleStar);
  if (!m.once && !m.expires && !chatBlocked(c)) action(ICONS.pin, c.pinned?.id === m.id ? 'Détacher' : 'Épingler', togglePinMsg);
  if (m.from === me.uid && !m.voice && !m.poll && !m.sticker && !m.once) action(ICONS.edit, 'Modifier', startEdit);
  action(ICONS.eyeOff, 'Supprimer pour moi', hideMessage, 'danger');
  if (m.from !== me.uid && !isTeam(c)) action(ICONS.flag, 'Signaler', reportMessage, 'danger');
  if (m.from === me.uid) action(ICONS.trash, 'Supprimer pour tout le monde', deleteMessage, 'danger');
  reactPicker.replaceChildren(row, more, actions);
  reactPicker.hidden = false;
  placePicker(bubble);
  bubble.classList.add('picking');
  reactPicker.querySelector('button')?.focus({ preventScroll: true });
}

// Place le choix d'emojis juste au-dessus (ou en dessous) du message
function placePicker(bubble) {
  const r = bubble.getBoundingClientRect();
  const w = reactPicker.offsetWidth;
  const h = reactPicker.offsetHeight;
  let top = r.top - h - 8;
  if (top < 8) top = Math.min(r.bottom + 8, innerHeight - h - 8);
  let left = bubble.classList.contains('me') ? r.right - w : r.left;
  left = Math.max(8, Math.min(left, innerWidth - w - 8));
  reactPicker.style.top = `${Math.max(8, top)}px`;
  reactPicker.style.left = `${left}px`;
}

function closeReactPicker() {
  if (reactPicker.hidden) return;
  reactPicker.hidden = true;
  pickerMsgId = null;
  document.querySelectorAll('.bubble.picking').forEach((b) => b.classList.remove('picking'));
}

// ---------- Répondre à un message ----------
// Le message envoyé garde un petit extrait de celui d'origine : replyTo = { id, from, text }
let replyingTo = null;

function snippetOf(m) {
  const label = m.poll ? '📊 ' + m.poll.q : m.game ? gameLabel(m.game) : m.once ? '📷 Photo (à voir une fois)' : m.sticker ? 'Sticker'
    : m.image ? '📷 Photo' : m.voice ? '🎤 Message vocal' : m.gif ? 'GIF' : m.file ? fileLabel(m.file) : '';
  if (m.poll || m.once || m.game) return label.length > 120 ? label.slice(0, 120) + '…' : label;
  const raw = label ? label + (m.text ? ' · ' + m.text : '') : m.text || '';
  const t = raw.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? t.slice(0, 120) + '…' : t;
}

// Le bloc cité en haut de la bulle (le toucher remonte jusqu'au message d'origine)
function quoteFor(r) {
  const q = document.createElement('button');
  q.type = 'button';
  q.className = 'quote';
  q.dataset.target = r.id || '';
  const txt = document.createElement('span');
  txt.className = 'q-text';
  const who = document.createElement('strong');
  who.textContent = nameOfUid(r.from);
  const t = document.createElement('span');
  t.textContent = r.text || 'Message';
  txt.append(who, t);
  q.append(txt);
  // Réponse à une photo : on montre une petite miniature de la photo
  const orig = currentMsgs.find((x) => x.id === r.id);
  if (orig?.image) {
    const th = document.createElement('img');
    th.className = 'q-thumb';
    th.src = orig.image.url;
    th.alt = '';
    q.append(th);
  }
  q.title = 'Voir le message d’origine';
  q.setAttribute('aria-label', `Réponse à ${who.textContent} : ${t.textContent}. Voir le message d’origine`);
  return q;
}

function jumpToMessage(id) {
  const el = id && $('messages').querySelector(`.bubble[data-id="${CSS.escape(id)}"]`);
  if (!el) { toast('Ce message est trop ancien pour être affiché.'); return; }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash');
  void el.offsetWidth; // relance l'animation
  el.classList.add('flash');
}

function startReply(msgId) {
  const m = currentMsgs.find((x) => x.id === msgId);
  const c = chats.find((x) => x.id === openChatId);
  if (!m || m.deleted || !c?.accepted) return;
  cancelEdit();
  replyingTo = { id: m.id, from: m.from, text: snippetOf(m) };
  paintReplyBar();
  textarea.focus();
  keepBottom();
}

function cancelReply() {
  replyingTo = null;
  paintReplyBar();
}

// La barre au-dessus de la zone de texte : "Réponse à …" ou "Modifier ton message"
function paintReplyBar() {
  const bar = $('replyBar');
  const editing = editingId && currentMsgs.find((x) => x.id === editingId);
  bar.hidden = !(replyingTo || editing) || $('sendForm').hidden;
  bar.classList.toggle('editing', !!editing);
  if (bar.hidden) return;
  if (editing) {
    $('replyWho').textContent = 'Modifier ton message';
    $('replyText').textContent = snippetOf(editing);
    $('replyCancel').title = 'Annuler la modification';
    return;
  }
  $('replyCancel').title = 'Annuler la réponse';
  $('replyWho').textContent = replyingTo.from === me.uid ? 'Réponse à ton message' : `Réponse à ${nameOfUid(replyingTo.from)}`;
  $('replyText').textContent = replyingTo.text;
}
$('replyCancel').addEventListener('click', () => {
  if (editingId) cancelEdit(); else cancelReply();
  textarea.focus();
});

// ---------- Modifier / supprimer / copier un message ----------
let editingId = null;
function startEdit(msgId) {
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m || m.from !== me.uid || m.deleted) return;
  replyingTo = null;
  editingId = msgId;
  textarea.value = m.text || '';
  autoGrow();
  paintReplyBar();
  paintComposer();
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}
function cancelEdit() {
  if (!editingId) return;
  editingId = null;
  textarea.value = openChatId ? draftOf(openChatId) : '';
  autoGrow();
  paintReplyBar();
  paintComposer();
}
async function saveEdit(text) {
  const chatId = openChatId;
  const msgId = editingId;
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m) { cancelEdit(); return; }
  if (!text && !(m.image || m.file || m.gif)) { toast('Le message ne peut pas être vide. Supprime-le plutôt.'); return; }
  editingId = null;
  textarea.value = '';
  autoGrow();
  paintReplyBar();
  paintComposer();
  if (text === (m.text || '')) return;
  try {
    const updated = await api.call('editMsg', { chatId, msgId, text });
    onMsg(chatId, updated, true);
  } catch (err) {
    console.error(err);
    toast('Message pas modifié. Réessaie.');
  }
}
async function deleteMessage(msgId) {
  const chatId = openChatId;
  if (!confirm('Supprimer ce message pour tout le monde ?')) return;
  try {
    await api.call('deleteMsg', { chatId, msgId });
  } catch (err) {
    console.error(err);
    toast('Message pas supprimé. Réessaie.');
  }
}
async function copyMessage(msgId) {
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m?.text) return;
  try { await navigator.clipboard.writeText(m.text); toast('Message copié'); } catch { toast('Impossible de copier.'); }
}

const messagesBox = $('messages');
let pressTimer = null;
let pressStart = null;
let suppressClick = false;
let swipe = null; // glisser vers la droite pour répondre (téléphone)

messagesBox.addEventListener('click', (e) => {
  // Après un appui long, on n'ouvre pas la photo / le lien qui était sous le doigt
  if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
  const quote = e.target.closest('.quote');
  if (quote) { e.preventDefault(); jumpToMessage(quote.dataset.target); return; }
  const once = e.target.closest('.once-open');
  if (once) { e.preventDefault(); openOnce(once.closest('.bubble').dataset.id); return; }
  const img = e.target.closest('.bubble img:not(.sticker-img)');
  if (img) { e.preventDefault(); openViewer(img.src, img.alt); return; }
  const reply = e.target.closest('.reply-btn');
  if (reply) { startReply(reply.closest('.bubble').dataset.id); return; }
  const btn = e.target.closest('.react-btn, .reacts');
  if (!btn) return;
  const bubble = btn.closest('.bubble');
  if (pickerMsgId === bubble.dataset.id) closeReactPicker();
  else openReactPicker(bubble);
}, true);

// Sur téléphone : appui long sur un message pour réagir
messagesBox.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') return;
  const bubble = e.target.closest('.bubble');
  if (!bubble || e.target.closest('video, audio, .voice, .reacts, .msg-actions, .poll, .once-card, .game button, a')) return;
  pressStart = { x: e.clientX, y: e.clientY };
  swipe = { bubble, x: e.clientX, y: e.clientY, dx: 0, active: false };
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    pressTimer = null;
    swipe = null;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 600);
    navigator.vibrate?.(12);
    openReactPicker(bubble);
  }, 450);
});
const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
const SWIPE_REPLY = 55; // px à glisser pour répondre

function endSwipe(doReply) {
  const s = swipe;
  swipe = null;
  if (!s?.active) return;
  const b = s.bubble;
  b.classList.add('swipe-back');
  b.classList.remove('swiping', 'swipe-ready');
  b.style.transform = '';
  setTimeout(() => b.classList.remove('swipe-back'), 200);
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 400);
  if (doReply && s.dx >= SWIPE_REPLY) startReply(b.dataset.id);
}

messagesBox.addEventListener('pointerup', () => { cancelPress(); endSwipe(true); });
messagesBox.addEventListener('pointercancel', () => { cancelPress(); endSwipe(false); });
messagesBox.addEventListener('pointermove', (e) => {
  if (pressTimer && pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) cancelPress();
  if (!swipe) return;
  const dx = e.clientX - swipe.x;
  const dy = e.clientY - swipe.y;
  if (!swipe.active) {
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // on fait défiler
    if (dx < 12 || dx < Math.abs(dy) * 1.5) return;
    const c = chats.find((x) => x.id === openChatId);
    if (!c?.accepted || isTeam(c)) { swipe = null; return; }
    swipe.active = true;
    swipe.bubble.classList.add('swiping');
    closeReactPicker();
  }
  swipe.dx = Math.max(0, Math.min(dx, 80));
  swipe.bubble.style.transform = `translateX(${swipe.dx}px)`;
  const ready = swipe.dx >= SWIPE_REPLY;
  if (ready && !swipe.bubble.classList.contains('swipe-ready')) navigator.vibrate?.(8);
  swipe.bubble.classList.toggle('swipe-ready', ready);
});
// Sur téléphone, l'appui long ouvre les emojis au lieu du menu du navigateur.
// Sur ordinateur, le clic droit sur un message ouvre le même menu (sauf sur un lien ou une photo).
messagesBox.addEventListener('contextmenu', (e) => {
  const bubble = e.target.closest('.bubble');
  if (!bubble) return;
  if (matchMedia('(pointer: coarse)').matches) { e.preventDefault(); return; }
  if (e.target.closest('a, img:not(.sticker-img), video, audio, .voice')) return;
  if (getSelection()?.toString()) return; // on laisse copier le texte sélectionné
  e.preventDefault();
  openReactPicker(bubble);
});

document.addEventListener('pointerdown', (e) => {
  if (!reactPicker.hidden && !reactPicker.contains(e.target) && !e.target.closest('.msg-actions, .reacts')) closeReactPicker();
});
messagesBox.addEventListener('scroll', closeReactPicker);
window.addEventListener('resize', closeReactPicker);

// Envoie des photos ou des fichiers : d'abord le fichier, puis un message qui pointe dessus
let currentUpload = null;
let uploadCanceled = false;
const MAX_FILE = 15 * 1024 * 1024; // 15 Mo (pareil que le serveur)

function showUpload(text, pct) {
  $('uploadBar').hidden = false;
  $('uploadLabel').textContent = text;
  if (pct == null) $('uploadProgress').removeAttribute('value'); // barre qui "attend"
  else $('uploadProgress').value = pct;
}

async function sendFiles(files) {
  const list = [...files];
  if (!list.length || !openChatId) return;
  const c = chats.find((x) => x.id === openChatId);
  if (!c?.accepted) return;
  const chatId = openChatId;
  const reply = replyingTo; // la réponse va avec le premier fichier
  cancelReply();
  uploadCanceled = false;
  for (let i = 0; i < list.length && !uploadCanceled; i++) {
    const prefix = list.length > 1 ? `(${i + 1}/${list.length}) ` : '';
    const r = i === 0 ? reply : null;
    // Les photos sont d'abord réduites ; si le navigateur ne sait pas les lire (ex. HEIC), on les envoie en fichier
    if (fileKind(list[i].type || '') === 'image' && await sendPhoto(chatId, list[i], prefix, r)) continue;
    await sendOneFile(chatId, list[i], prefix, r);
  }
  currentUpload = null;
  $('uploadBar').hidden = true;
}

// ---------- Photos ----------
// La photo est réduite (1600 px max, JPEG) : plus rapide à envoyer et à afficher.
const PHOTO_MAX_SIDE = 1600;
const PHOTO_MAX_BYTES = 1500 * 1024;
const GIF_MAX_BYTES = 5 * 1024 * 1024;

function canvasBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

// Renvoie { blob, type, w, h } ou lance une erreur si le navigateur ne sait pas lire l'image (ex. HEIC)
async function shrinkPhoto(file) {
  const bmp = await createImageBitmap(file); // tourne la photo dans le bon sens tout seul
  try {
    // Petit GIF : on le garde tel quel, sinon il ne bougerait plus
    if (file.type === 'image/gif' && file.size <= GIF_MAX_BYTES) {
      return { blob: file, type: 'image/gif', w: bmp.width, h: bmp.height };
    }
    let side = PHOTO_MAX_SIDE;
    let quality = 0.85;
    for (let tries = 0; tries < 8; tries++) {
      const scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; // les parties transparentes deviennent blanches (le JPEG n'a pas de transparence)
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const blob = await canvasBlob(canvas, quality);
      if (blob && blob.size <= PHOTO_MAX_BYTES) return { blob, type: 'image/jpeg', w, h };
      if (quality > 0.6) quality -= 0.1;
      else side = Math.round(side * 0.75);
    }
    throw new Error('photo trop lourde');
  } finally {
    bmp.close?.();
  }
}

// Un message part : il s'affiche tout de suite (avec la petite horloge), puis ✓ quand le
// serveur l'a reçu. Sans réseau, il attend et part tout seul quand la connexion revient.
function sendMessage(chatId, { text = '', blob = null, gif = null, reply = null, preview = null, sticker = null, poll = null, once = false, game = null }) {
  const mid = newId();
  const local = { id: mid, from: me.uid, text, at: serverNow(), pending: true };
  if (reply) local.replyTo = reply;
  if (preview) Object.assign(local, preview);
  if (openChatId === chatId) renderMessages([...currentMsgs, local]);
  return api.call('send', { chatId, mid, text, blob, gif, sticker, poll, once, game, replyTo: reply?.id ?? null }, { retry: true })
    .then((m) => { onMsg(chatId, m); return m; })
    .catch((err) => {
      if (openChatId === chatId) renderMessages(currentMsgs.filter((x) => x.id !== mid));
      throw err;
    });
}

function uploadOne(chatId, blob, meta, label) {
  showUpload(`${label}…`, 0);
  const up = api.upload(chatId, blob, meta, (f) => {
    if (f == null) showUpload(`${label}…`, null);
    else showUpload(`${label}… ${Math.round(f * 100)} %`, f * 100);
  });
  currentUpload = up;
  return up.promise.finally(() => { if (currentUpload === up) currentUpload = null; });
}

function uploadError(err, name) {
  if (err.code === 'canceled') { uploadCanceled = true; toast('Envoi annulé.'); return; }
  console.error(err);
  toast(err.code === 'too-big'
    ? `« ${name} » est trop lourd (15 Mo maximum).`
    : `« ${name} » n’a pas pu être envoyé. Réessaie.`);
}

// Renvoie true si c'est fait (ou si l'erreur a déjà été affichée), false pour essayer en fichier
async function sendPhoto(chatId, file, prefix, reply) {
  let name = (file.name || 'photo').slice(0, 200);
  showUpload(`${prefix}Préparation de la photo…`, null);
  let photo;
  try {
    photo = await shrinkPhoto(file);
  } catch (err) {
    console.warn('photo', err);
    return false; // format inconnu du navigateur : on l'envoie comme un fichier
  }
  if (uploadCanceled) return true;
  if (photo.type === 'image/jpeg') name = name.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
  try {
    const blobId = await uploadOne(chatId, photo.blob, { kind: 'image', name, type: photo.type, w: photo.w, h: photo.h }, `${prefix}Envoi de la photo`);
    const preview = { image: { url: URL.createObjectURL(photo.blob), w: photo.w, h: photo.h, name } };
    await sendMessage(chatId, { blob: blobId, reply, preview });
  } catch (err) {
    uploadError(err, name);
  }
  return true;
}

// ---------- Voir une photo en grand ----------
const viewer = $('viewer');
let viewerOnClose = null;
function openViewer(src, name, { once = false, onClose = null } = {}) {
  $('viewerImg').src = src;
  $('viewerImg').alt = name || 'Photo';
  $('viewerNote').hidden = !once;
  $('viewerSave').hidden = once;
  viewer.classList.toggle('once', once);
  viewerOnClose = onClose;
  const save = $('viewerSave');
  save.href = src;
  save.download = name || 'photo.jpg';
  viewer.showModal();
}
$('viewerClose').addEventListener('click', () => viewer.close());
viewer.addEventListener('click', (e) => { if (e.target === viewer || e.target.id === 'viewerImg') viewer.close(); });
viewer.addEventListener('close', () => {
  $('viewerImg').removeAttribute('src');
  const f = viewerOnClose;
  viewerOnClose = null;
  f?.();
});

// Vidéo, musique, PDF, ... (15 Mo maximum)
async function sendOneFile(chatId, file, prefix, reply) {
  const name = (file.name || 'fichier').slice(0, 200);
  if (file.size > MAX_FILE) { toast(`« ${name} » est trop lourd (15 Mo maximum).`); return; }
  if (!file.size) { toast(`« ${name} » est vide.`); return; }
  const type = file.type || 'application/octet-stream';
  try {
    const blobId = await uploadOne(chatId, file, { kind: 'file', name, type }, `${prefix}Envoi de ${name} (${prettySize(file.size)})`);
    const preview = { file: { url: URL.createObjectURL(file), name, type, size: file.size } };
    await sendMessage(chatId, { blob: blobId, reply, preview });
  } catch (err) {
    uploadError(err, name);
  }
}

$('attachBtn').addEventListener('click', () => { if ($('attachMenu').hidden) openAttachMenu(); else closeAttachMenu(); });
$('fileInput').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = ''; // pour pouvoir renvoyer le même fichier ensuite
  sendFiles(files);
});
$('uploadCancel').addEventListener('click', () => { uploadCanceled = true; currentUpload?.cancel(); });

// Coller une image (Ctrl+V) dans la zone de texte l'envoie
$('sendForm').text.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); sendFiles(files); }
});

// Glisser-déposer des fichiers sur la conversation
let dragDepth = 0;
const chatInner = $('chatInner');
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
chatInner.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || $('sendForm').hidden) return;
  e.preventDefault();
  dragDepth++;
  $('dropHint').hidden = false;
});
chatInner.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
chatInner.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropHint').hidden = true; } });
chatInner.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropHint').hidden = true;
  if (!$('sendForm').hidden) sendFiles(e.dataTransfer.files);
});

// Envoyer un message
const textarea = $('sendForm').text;
function autoGrow() {
  textarea.style.height = 'auto';
  // + la bordure (2 px) ; la barre de défilement seulement quand le texte dépasse la hauteur max
  const h = textarea.scrollHeight + 2;
  textarea.style.height = Math.min(h, 140) + 'px';
  textarea.style.overflowY = h > 140 ? 'auto' : 'hidden';
}
textarea.addEventListener('input', () => { autoGrow(); paintComposer(); sendTyping(); paintMentions(); if (!editingId) saveDraftSoon(); });
// Le micro quand la zone de texte est vide, la flèche "Envoyer" sinon
function paintComposer() {
  const hasText = !!textarea.value.trim() || !!editingId;
  $('sendForm').classList.toggle('has-text', hasText);
  $('micBtn').hidden = hasText || !canRecord;
  $('sendBtn').hidden = !hasText && canRecord;
}
textarea.addEventListener('keydown', (e) => {
  if (mentionKey(e)) return;
  // Flèche du haut dans une zone vide : modifier mon dernier message
  if (e.key === 'ArrowUp' && !textarea.value && !editingId && !e.shiftKey) {
    const last = [...currentMsgs].reverse().find((m) => m.from === me.uid && !m.pending && !m.deleted && !m.voice && !m.poll && !m.sticker && !m.once && !m.game);
    if (last) { e.preventDefault(); startEdit(last.id); }
    return;
  }
  // Entrée = envoyer, Maj+Entrée = nouvelle ligne (sur ordinateur)
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    $('sendForm').requestSubmit();
  }
});

$('sendForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = textarea.value.trim();
  if (text.length > 10000) return toast('Message trop long (10 000 caractères max).');
  if (editingId && openChatId) { saveEdit(text); return; }
  if (!text || !openChatId) return;
  const chatId = openChatId;
  const reply = replyingTo;
  textarea.value = '';
  clearDraft(chatId);
  autoGrow();
  paintComposer();
  typingSentAt = 0;
  closeEmojiPanel();
  closeMentions();
  cancelReply();
  try {
    await sendMessage(chatId, { text, reply });
  } catch (err) {
    console.error(err);
    textarea.value = text;
    autoGrow();
    paintComposer();
    if (reply && openChatId === chatId) { replyingTo = reply; paintReplyBar(); }
    toast('Message pas envoyé. Réessaie.');
  }
});

// ---------- Messages vocaux ----------
const canRecord = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const VOICE_MAX = 3 * 60; // 3 minutes maximum
let rec = null; // { recorder, stream, chunks, start, timer, chatId, canceled }

function pickVoiceType() {
  for (const t of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return '';
}

async function startRecording() {
  const c = chats.find((x) => x.id === openChatId);
  if (!c?.accepted || rec) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    console.warn('micro', err);
    toast(err.name === 'NotAllowedError'
      ? 'Papote n’a pas le droit d’utiliser le micro. Autorise-le avec le cadenas à côté de l’adresse.'
      : 'Pas de micro trouvé.');
    return;
  }
  const type = pickVoiceType();
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  rec = { recorder, stream, chunks: [], start: Date.now(), chatId: c.id, canceled: false, reply: replyingTo };
  recorder.ondataavailable = (e) => { if (e.data.size) rec?.chunks.push(e.data); };
  recorder.onstop = () => finishRecording(rec);
  recorder.start(250);
  closeEmojiPanel();
  $('recordBar').hidden = false;
  $('sendForm').hidden = true;
  $('recordTime').textContent = '0:00';
  rec.timer = setInterval(() => {
    const s = (Date.now() - rec.start) / 1000;
    $('recordTime').textContent = fmtDur(s);
    if (s >= VOICE_MAX) stopRecording(false);
  }, 250);
  navigator.vibrate?.(15);
}

function stopRecording(cancel) {
  if (!rec) return;
  rec.canceled = cancel;
  clearInterval(rec.timer);
  if (rec.recorder.state !== 'inactive') rec.recorder.stop();
  else finishRecording(rec);
}
function cancelRecording() { if (rec) stopRecording(true); }

async function finishRecording(r) {
  if (!r || r.done) return;
  r.done = true;
  r.stream.getTracks().forEach((t) => t.stop());
  if (rec === r) rec = null;
  $('recordBar').hidden = true;
  const c = chats.find((x) => x.id === openChatId);
  $('sendForm').hidden = !c?.accepted;
  if (r.canceled) return;
  const dur = Math.round((Date.now() - r.start) / 1000);
  if (dur < 1) { toast('Message trop court : reste appuyé un peu plus longtemps.'); return; }
  const type = (r.recorder.mimeType || r.chunks[0]?.type || 'audio/webm').split(';')[0];
  const blob = new Blob(r.chunks, { type });
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
  const name = `message-vocal.${ext}`;
  if (blob.size > MAX_FILE) { toast('Message vocal trop long.'); return; }
  try {
    const blobId = await uploadOne(r.chatId, blob, { kind: 'voice', name, type, w: dur }, 'Envoi du message vocal');
    const preview = { voice: { url: URL.createObjectURL(blob), type, size: blob.size, dur } };
    if (r.reply && openChatId === r.chatId) cancelReply();
    await sendMessage(r.chatId, { blob: blobId, reply: r.reply, preview });
  } catch (err) {
    uploadError(err, 'Le message vocal');
  } finally {
    $('uploadBar').hidden = true;
  }
}

$('micBtn').addEventListener('click', startRecording);
$('recordSend').addEventListener('click', () => stopRecording(false));
$('recordCancel').addEventListener('click', () => stopRecording(true));

// ---------- Emojis et GIF ----------
const EMOJI_SETS = [
  ['Smileys', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤗 🤭 🤫 🤔 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖'],
  ['Gestes', '👋 🤚 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪 👀 🫶'],
  ['Cœurs', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 ✨ 🔥 💥 ⭐ 🌟 💫'],
  ['Fête', '🎉 🎊 🎈 🎂 🎁 🏆 🥇 ⚽ 🏀 🎮 🎧 🎵 🎶 📸 🍕 🍔 🍟 🌭 🍿 🍩 🍪 🍫 🍦 ☕ 🧃 🥤'],
  ['Nature', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🦄 🐝 🦋 🐢 🐍 🐙 🐬 🐳 🌸 🌻 🌈 ☀️ 🌙 ⚡ ❄️ ☔'],
];
let gifTimer = null;

function buildEmojiGrid() {
  const grid = $('emojiGrid');
  if (grid.childElementCount) return;
  for (const [title, list] of EMOJI_SETS) {
    grid.append(mk('h4', '', title));
    const row = mk('div', 'emoji-row');
    for (const e of list.split(' ')) {
      const b = mk('button', '', e);
      b.type = 'button';
      b.setAttribute('aria-label', e);
      b.onclick = () => insertEmoji(e);
      row.append(b);
    }
    grid.append(row);
  }
}
function insertEmoji(e) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  textarea.value = textarea.value.slice(0, start) + e + textarea.value.slice(end);
  const pos = start + e.length;
  textarea.setSelectionRange(pos, pos);
  autoGrow();
  paintComposer();
  sendTyping();
  if (matchMedia('(pointer: fine)').matches) textarea.focus();
}
function openEmojiPanel() {
  buildEmojiGrid();
  $('gifTab').hidden = !gifsEnabled;
  showEmojiTab(emojiTab);
  $('emojiPanel').hidden = false;
  $('emojiBtn').setAttribute('aria-expanded', 'true');
  keepBottom();
}
function closeEmojiPanel() {
  $('emojiPanel').hidden = true;
  $('emojiBtn').setAttribute('aria-expanded', 'false');
}
let emojiTab = 'emoji';
function showEmojiTab(which) {
  if (which === 'gif' && !gifsEnabled) which = 'emoji';
  emojiTab = which;
  document.querySelectorAll('#emojiTabs [data-etab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.etab === which)));
  $('emojiGrid').hidden = which !== 'emoji';
  $('gifBox').hidden = which !== 'gif';
  $('stickerBox').hidden = which !== 'sticker';
  if (which === 'gif') {
    loadGifs($('gifSearch').value.trim());
    if (matchMedia('(pointer: fine)').matches) $('gifSearch').focus();
  }
}
$('emojiBtn').addEventListener('click', () => { if ($('emojiPanel').hidden) openEmojiPanel(); else closeEmojiPanel(); });
document.querySelectorAll('#emojiTabs [data-etab]').forEach((b) => b.addEventListener('click', () => showEmojiTab(b.dataset.etab)));
$('gifSearch').addEventListener('input', () => {
  clearTimeout(gifTimer);
  gifTimer = setTimeout(() => loadGifs($('gifSearch').value.trim()), 350);
});
document.addEventListener('pointerdown', (e) => {
  if (!$('emojiPanel').hidden && !e.target.closest('#emojiPanel, #emojiBtn')) closeEmojiPanel();
  if (!$('attachMenu').hidden && !e.target.closest('#attachMenu, #attachBtn')) closeAttachMenu();
  if (!$('mentionBox').hidden && !e.target.closest('#mentionBox, textarea')) closeMentions();
});

let gifQuery = null;
async function loadGifs(q) {
  if (q === gifQuery) return;
  gifQuery = q;
  const grid = $('gifGrid');
  grid.replaceChildren(mk('p', 'settings-note', 'Chargement…'));
  try {
    const gifs = await api.gifs(q);
    if (gifQuery !== q) return;
    grid.replaceChildren();
    if (!gifs.length) grid.append(mk('p', 'settings-note', 'Aucun GIF trouvé.'));
    for (const g of gifs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.title = g.title || 'GIF';
      const img = document.createElement('img');
      img.src = g.url;
      img.alt = g.title || 'GIF';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      b.append(img);
      b.onclick = () => sendGif(g);
      grid.append(b);
    }
  } catch (err) {
    gifQuery = null;
    grid.replaceChildren(mk('p', 'settings-note', 'Impossible de charger les GIF.'));
  }
}
async function sendGif(g) {
  const chatId = openChatId;
  if (!chatId) return;
  closeEmojiPanel();
  const reply = replyingTo;
  cancelReply();
  const gif = { url: g.url, w: g.w, h: g.h };
  try {
    await sendMessage(chatId, { gif, reply, preview: { gif } });
  } catch (err) {
    console.error(err);
    toast('GIF pas envoyé. Réessaie.');
  }
}

// ---------- Chercher dans la conversation ----------
let searchTimer = null;
let searchSeq = 0;
function openSearch() {
  $('searchBar').hidden = false;
  $('searchInput').value = '';
  $('searchResults').hidden = true;
  $('searchInput').focus();
}
function closeSearch() {
  $('searchBar').hidden = true;
  $('searchResults').hidden = true;
  $('searchResults').replaceChildren();
  clearTimeout(searchTimer);
}
$('searchBtn').addEventListener('click', () => { if ($('searchBar').hidden) openSearch(); else closeSearch(); });
$('searchClose').addEventListener('click', closeSearch);
$('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); } });
$('searchInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('searchInput').value.trim();
  if (!q) { $('searchResults').hidden = true; return; }
  searchTimer = setTimeout(() => runSearch(q), 300);
});

async function runSearch(q) {
  const chatId = openChatId;
  const seq = ++searchSeq;
  const box = $('searchResults');
  try {
    const { msgs } = await api.call('search', { chatId, q });
    if (seq !== searchSeq || chatId !== openChatId) return;
    box.replaceChildren();
    box.hidden = false;
    if (!msgs.length) { box.append(mk('p', 'search-empty', `Aucun message avec « ${q} ».`)); return; }
    box.append(mk('p', 'search-count', msgs.length >= 50 ? '50 messages ou plus' : `${msgs.length} message${msgs.length > 1 ? 's' : ''}`));
    for (const m of msgs) {
      const b = mk('button', 'search-hit');
      b.type = 'button';
      const head = mk('span', 'hit-head');
      head.append(mk('strong', '', nameOfUid(m.from)), mk('small', '', `${shortTime(toDate(m.at))}${toDate(m.at).toDateString() === new Date().toDateString() ? '' : ' ' + toDate(m.at).getFullYear()}`));
      b.append(head, highlight(m.text, q));
      b.onclick = () => goToMessage(m.id);
      box.append(b);
    }
  } catch (err) {
    console.error(err);
    if (seq === searchSeq) toast('La recherche n’a pas marché. Réessaie.');
  }
}
// Le mot cherché en surbrillance (sans HTML : on construit les morceaux à la main)
function highlight(text, q) {
  const span = mk('span', 'hit-text');
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  let i = lower.indexOf(ql);
  let start = 0;
  if (i > 40) { start = i - 30; span.append('…'); }
  let pos = start;
  while (i >= 0 && i < start + 200) {
    span.append(text.slice(pos, i), mk('mark', '', text.slice(i, i + q.length)));
    pos = i + q.length;
    i = lower.indexOf(ql, pos);
  }
  span.append(text.slice(pos, start + 200) + (text.length > start + 200 ? '…' : ''));
  return span;
}
// Aller jusqu'au message (en chargeant les plus anciens si besoin)
async function goToMessage(id) {
  closeSearch();
  if ($('messages').querySelector(`.bubble[data-id="${CSS.escape(id)}"]`)) { jumpToMessage(id); return; }
  const chatId = openChatId;
  const first = oldestId || currentMsgs.find((m) => !m.pending)?.id;
  if (!first) return;
  try {
    const { msgs, more, oldest } = await api.call('messages', { chatId, before: first, from: id });
    if (openChatId !== chatId) return;
    hasMore = more;
    oldestId = oldest || oldestId;
    for (const m of msgs) renderedIds.add(m.id);
    renderMessages([...msgs, ...currentMsgs], { older: true });
    jumpToMessage(id);
  } catch (err) {
    toast(friendlyError(err));
  }
}

// ---------- Photo de profil ----------
function paintAvatarSettings() {
  if (!me) return;
  paintAvatar($('avatarPreview'), me.username, me.uid);
  $('avatarRemove').hidden = !me.avatar;
}
$('avatarPick').addEventListener('click', () => $('avatarInput').click());
$('avatarInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let bmp;
  try {
    bmp = await createImageBitmap(file); // tourne la photo dans le bon sens tout seul
  } catch (err) {
    console.error(err);
    toast('Impossible d’utiliser cette photo.');
    return;
  }
  openAvatarCrop(bmp);
});

// Recadrer la photo de profil : on la déplace et on zoome, le rond montre ce que les autres verront
function openAvatarCrop(bmp) {
  const W = bmp.width, H = bmp.height, short = Math.min(W, H), long = Math.max(W, H);
  // zoom 1 = la photo remplit tout le carré ; en dessous on dézoome et on voit le fond autour
  const ZMIN = Math.min(1, short / long) * 0.5, ZMAX = 6;
  let zoom = 1, cx = W / 2, cy = H / 2;
  let fill = 'blur'; // ce qu'on met autour de la photo quand on dézoome
  const stage = mk('div', 'crop-stage');
  const canvas = mk('canvas');
  const ring = mk('div', 'crop-ring');
  stage.append(canvas, ring);
  // La barre de zoom va en échelle « log » : autant de place pour dézoomer que pour zoomer
  const slider = mk('input', 'crop-zoom');
  Object.assign(slider, { type: 'range', min: String(Math.log(ZMIN)), max: String(Math.log(ZMAX)), step: '0.001', value: '0' });
  slider.setAttribute('aria-label', 'Zoom');
  const zoomRow = mk('div', 'crop-zoom-row');
  zoomRow.append(mk('span', '', '−'), slider, mk('span', '', '+'));

  // Boutons rapides : toute la photo / remplir le rond, et la couleur du fond
  const tools = mk('div', 'crop-tools');
  const fitBtn = mk('button', 'btn ghost small', 'Toute la photo');
  fitBtn.type = 'button';
  const fillBtn = mk('button', 'btn ghost small', 'Remplir');
  fillBtn.type = 'button';
  const bgRow = mk('div', 'crop-bg');
  bgRow.append(mk('span', '', 'Fond :'));
  const swatches = [['blur', 'Flou'], ['#ffffff', 'Blanc'], ['#000000', 'Noir']].map(([v, label]) => {
    const b = mk('button', 'crop-swatch');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', 'Fond ' + label.toLowerCase());
    b.dataset.fill = v;
    if (v !== 'blur') b.style.background = v;
    b.onclick = () => { fill = v; paintSwatches(); draw(); };
    bgRow.append(b);
    return b;
  });
  const paintSwatches = () => swatches.forEach((b) => b.classList.toggle('on', b.dataset.fill === fill));
  paintSwatches();
  tools.append(fitBtn, fillBtn, bgRow);
  const note = mk('p', 'settings-note', 'Fais glisser la photo pour la placer dans le rond. Zoome ou dézoome avec la barre, la molette ou deux doigts. Ce qui est dans le rond est exactement ce que les autres verront.');

  const side = () => short / zoom; // taille du carré gardé, en pixels de la photo
  // Si le carré est plus petit que la photo, il reste dedans ; s'il est plus grand, c'est la photo qui reste dans le carré
  const clamp = () => {
    const h = side() / 2;
    cx = Math.min(Math.max(h, W - h), Math.max(Math.min(h, W - h), cx));
    cy = Math.min(Math.max(h, H - h), Math.max(Math.min(h, H - h), cy));
  };
  // Un seul dessin pour l'aperçu et pour la photo envoyée : les deux sont forcément pareils
  const paint = (ctx, size) => {
    const s = side(), k = size / s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (fill === 'blur') {
      // La photo agrandie et floutée derrière
      const c = size / short;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size, size);
      ctx.filter = `blur(${Math.round(size / 18)}px) brightness(0.85)`;
      ctx.drawImage(bmp, (size - W * c) / 2, (size - H * c) / 2, W * c, H * c);
      ctx.filter = 'none';
    } else {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, size, size);
    }
    ctx.setTransform(k, 0, 0, k, -(cx - s / 2) * k, -(cy - s / 2) * k);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };
  const draw = () => {
    const px = stage.clientWidth || 280;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(px * dpr)) canvas.width = canvas.height = Math.round(px * dpr);
    paint(canvas.getContext('2d'), canvas.width);
  };
  const setZoom = (z) => {
    zoom = Math.min(ZMAX, Math.max(ZMIN, z));
    slider.value = String(Math.log(zoom));
    clamp(); draw();
  };
  slider.addEventListener('input', () => setZoom(Math.exp(+slider.value)));
  fitBtn.onclick = () => { cx = W / 2; cy = H / 2; setZoom(short / long); };
  fillBtn.onclick = () => setZoom(1);
  stage.addEventListener('wheel', (ev) => { ev.preventDefault(); setZoom(zoom * Math.exp(-ev.deltaY * 0.0015)); }, { passive: false });

  // Glisser avec un doigt / la souris, pincer avec deux doigts
  const pts = new Map();
  let pinch = null;
  const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  stage.addEventListener('pointerdown', (ev) => {
    stage.setPointerCapture(ev.pointerId);
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pts.size === 2) pinch = { d: gap(), z: zoom };
  });
  stage.addEventListener('pointermove', (ev) => {
    const p = pts.get(ev.pointerId);
    if (!p) return;
    const dx = ev.clientX - p.x, dy = ev.clientY - p.y;
    p.x = ev.clientX; p.y = ev.clientY;
    if (pts.size === 2 && pinch) { setZoom(pinch.z * gap() / pinch.d); return; }
    if (pts.size !== 1) return;
    const k = side() / (stage.clientWidth || 280); // pixels de la photo par pixel à l'écran
    cx -= dx * k; cy -= dy * k;
    clamp(); draw();
  });
  const up = (ev) => { pts.delete(ev.pointerId); if (pts.size < 2) pinch = null; };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);

  let used = false;
  const finish = () => { if (!used) { used = true; bmp.close?.(); } };
  groupDialog.addEventListener('close', finish, { once: true });

  const cancel = mk('button', 'btn ghost', 'Annuler');
  cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const ok = mk('button', 'btn primary', 'Valider');
  ok.type = 'button';
  ok.onclick = async () => {
    ok.disabled = cancel.disabled = true;
    ok.textContent = 'Envoi…';
    const out = document.createElement('canvas');
    out.width = out.height = 400;
    paint(out.getContext('2d'), 400);
    const done = await uploadAvatarCanvas(out);
    if (done) groupDialog.close();
    else { ok.disabled = cancel.disabled = false; ok.textContent = 'Valider'; }
  };

  openGroupDialog('Placer ta photo', [stage, zoomRow, tools, note], [cancel, ok]);
  requestAnimationFrame(draw);
}

async function uploadAvatarCanvas(canvas) {
  const btn = $('avatarPick');
  btn.disabled = true;
  try {
    const blob = await canvasBlob(canvas, 0.86);
    const r = await api.uploadAvatar(blob);
    me.avatar = r.avatar;
    paintAvatar($('meAvatar'), me.username, me.uid);
    paintAvatarSettings();
    toast('Photo de profil changée ✓');
    return true;
  } catch (err) {
    console.error(err);
    toast(err.code === 'too-big' ? 'Photo trop lourde.' : 'Impossible d’utiliser cette photo.');
    return false;
  } finally {
    btn.disabled = false;
  }
}
$('avatarRemove').addEventListener('click', async () => {
  try {
    await api.call('removeAvatar');
    me.avatar = null;
    paintAvatar($('meAvatar'), me.username, me.uid);
    paintAvatarSettings();
  } catch (err) {
    toast(friendlyError(err));
  }
});

// ---------- Groupes : discuter à plusieurs ----------
const groupDialog = $('groupDialog');
const GROUP_MAX = 20;
const ICON_COIN = '<svg class="coin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5"/><path d="M8 7.5h8A1.8 1.8 0 0 1 17.8 9.3v4A1.8 1.8 0 0 1 16 15.1h-3.6L9 17.9v-2.8H8a1.8 1.8 0 0 1-1.8-1.8v-4A1.8 1.8 0 0 1 8 7.5z"/></svg>';
const ICON_USERS = '<svg viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/></svg>';

function friendChats() { return chats.filter((c) => c.accepted && !isGroup(c) && !isTeam(c)); }

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Liste d'amis à cocher (sans ceux qui sont déjà dans le groupe)
function friendPicker(exclude = new Set()) {
  const list = mk('div', 'pick-list');
  const friends = friendChats()
    .map((c) => ({ uid: otherUid(c), name: otherName(c) }))
    .filter((f) => !exclude.has(f.uid))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  for (const f of friends) {
    const row = mk('label', 'pick-row');
    const av = mk('span', 'avatar'); paintAvatar(av, f.name, f.uid);
    if (isOnline(f.uid)) av.classList.add('online');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = f.uid;
    row.append(av, mk('span', 'pick-name', f.name), box);
    list.append(row);
  }
  return { el: list, count: friends.length, selected: () => [...list.querySelectorAll('input:checked')].map((i) => i.value) };
}

function openGroupDialog(title, bodyParts, footParts) {
  $('groupTitle').textContent = title;
  $('groupBody').replaceChildren(...bodyParts);
  $('groupFoot').replaceChildren(...footParts);
  if (!groupDialog.open) groupDialog.showModal();
}

// Créer un nouveau groupe
function openNewGroup() {
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.placeholder = 'ex. Les copains du collège';
  nameInput.setAttribute('aria-label', 'Nom du groupe');
  const picker = friendPicker();
  const msg = mk('p', 'msg');
  const body = [mk('h3', '', 'Nom du groupe'), nameInput, mk('h3', '', 'Qui inviter ?')];
  if (picker.count) body.push(mk('p', 'settings-note', 'Coche les amis à inviter : ils entrent dans le groupe quand ils acceptent. Tu pourras en inviter d’autres plus tard.'), picker.el);
  else body.push(mk('p', 'settings-note', 'Tu n’as pas encore d’amis à ajouter : crée le groupe quand même, et ajoute-les plus tard (cherche d’abord leur pseudo dans la barre de recherche).'));
  body.push(msg);

  const cancel = mk('button', 'btn ghost small', 'Annuler'); cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const create = mk('button', 'btn primary small', 'Créer le groupe'); create.type = 'button';
  create.onclick = async () => {
    const title = nameInput.value.trim().replace(/\s+/g, ' ');
    const uids = picker.selected();
    if (!title) { setMsg(msg, 'Donne un nom au groupe.'); nameInput.focus(); return; }
    if (uids.length + 1 > GROUP_MAX) { setMsg(msg, `${GROUP_MAX} personnes maximum dans un groupe.`); return; }
    create.disabled = true;
    setMsg(msg, '');
    try {
      const { chatId } = await api.call('createGroup', { title, members: uids });
      groupDialog.close();
      openChat(chatId);
      toast(uids.length ? `Groupe « ${title} » créé ! Tes amis ont reçu une invitation.` : `Groupe « ${title} » créé !`);
    } catch (err) {
      console.error(err);
      create.disabled = false;
      setMsg(msg, 'Impossible de créer le groupe. Réessaie.');
    }
  };
  openGroupDialog('Nouveau groupe', body, [cancel, create]);
  nameInput.focus();
}

// Infos d'un groupe : renommer, voir les membres, ajouter des amis, quitter
function openGroupInfo(chatId) {
  const c = chats.find((x) => x.id === chatId);
  if (!isGroup(c)) return;
  const msg = mk('p', 'msg');

  // Renommer
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.value = c.title || '';
  nameInput.setAttribute('aria-label', 'Nom du groupe');
  const rename = mk('button', 'btn ghost small', 'Renommer'); rename.type = 'button';
  rename.onclick = async () => {
    const title = nameInput.value.trim().replace(/\s+/g, ' ');
    if (!title) { setMsg(msg, 'Le nom ne peut pas être vide.'); return; }
    if (title === c.title) return;
    try {
      await api.call('rename', { chatId: c.id, title });
      toast('Groupe renommé.');
    } catch (err) { console.error(err); setMsg(msg, 'Impossible de renommer le groupe.'); }
  };
  nameInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); rename.click(); } };
  const nameRow = mk('div', 'inline-row'); nameRow.append(nameInput, rename);

  // Membres
  const members = mk('ul', 'list member-list');
  const sorted = [...c.members].sort((a, b) => (a === me.uid ? -1 : b === me.uid ? 1 : userName(a).localeCompare(userName(b), 'fr')));
  for (const uid of sorted) {
    const li = mk('li', 'member');
    const av = mk('span', 'avatar'); paintAvatar(av, userName(uid), uid);
    if (uid !== me.uid && isOnline(uid)) av.classList.add('online');
    const info = mk('div', 'info');
    paintName(info, uid === me.uid ? `${me.username} (toi)` : userName(uid), wornOf(uid));
    li.append(av, info);
    if (uid === c.createdBy) li.append(mk('span', 'tag', 'a créé le groupe'));
    members.append(li);
  }
  const invited = c.invited || [];
  for (const p of invited) {
    const li = mk('li', 'member');
    const av = mk('span', 'avatar'); paintAvatar(av, p.username, p.uid);
    li.append(av, mk('div', 'info', p.username), mk('span', 'tag', 'invitation envoyée'));
    members.append(li);
  }

  // Inviter des amis
  const picker = friendPicker(new Set([...c.members, ...invited.map((p) => p.uid)]));
  const add = mk('button', 'btn primary small', 'Inviter dans le groupe'); add.type = 'button';
  add.onclick = async () => {
    const uids = picker.selected();
    if (!uids.length) { setMsg(msg, 'Coche les amis à inviter.'); return; }
    if (c.members.length + invited.length + uids.length > GROUP_MAX) { setMsg(msg, `${GROUP_MAX} personnes maximum dans un groupe.`); return; }
    add.disabled = true;
    try {
      await api.call('addMembers', { chatId: c.id, uids });
      toast(uids.length > 1 ? 'Invitations envoyées !' : 'Invitation envoyée !');
      openGroupInfo(c.id); // on remet la liste à jour
    } catch (err) {
      console.error(err);
      add.disabled = false;
      setMsg(msg, err?.code === 'too-many' ? 'Cet ami a déjà été invité plusieurs fois aujourd’hui.' : 'Impossible d’inviter ces amis.');
    }
  };

  const body = [
    mk('h3', '', 'Nom du groupe'), nameRow,
    mk('h3', '', `Membres (${c.members.length})`), members,
    mk('h3', '', 'Inviter des amis'),
  ];
  if (picker.count) body.push(picker.el, add);
  else body.push(mk('p', 'settings-note', friendChats().length ? 'Tous tes amis sont déjà dans le groupe ou invités.' : 'Ajoute d’abord des amis.'));
  body.push(msg);

  const leave = mk('button', 'btn danger small', 'Quitter le groupe'); leave.type = 'button';
  leave.onclick = () => leaveGroup(c);
  const foot = [leave];
  if (c.createdBy === me.uid) {
    const del = mk('button', 'btn danger small', 'Supprimer le groupe'); del.type = 'button';
    del.onclick = () => deleteGroup(c);
    foot.push(del);
  }
  openGroupDialog(c.title || 'Groupe', body, foot);
}

async function leaveGroup(c) {
  const last = c.members.length <= 1;
  if (!confirm(last
    ? `Quitter « ${chatTitle(c)} » ? Tu es le dernier membre : le groupe sera supprimé.`
    : `Quitter « ${chatTitle(c)} » ? Tu ne verras plus les messages du groupe.`)) return;
  groupDialog.close();
  if (openChatId === c.id) closeChat();
  try {
    await api.call('leave', { chatId: c.id });
    toast(`Tu as quitté « ${chatTitle(c)} ».`);
  } catch (err) {
    console.error(err);
    toast('Impossible de quitter le groupe pour le moment.');
  }
}

async function deleteGroup(c) {
  if (!confirm(`Supprimer « ${chatTitle(c)} » ? Le groupe et ses messages disparaîtront pour tout le monde.`)) return;
  groupDialog.close();
  if (openChatId === c.id) closeChat();
  try {
    await api.call('remove', { chatId: c.id });
    toast('Groupe supprimé.');
  } catch (err) {
    console.error(err);
    toast('Impossible de supprimer le groupe.');
  }
}

$('newGroupBtn').addEventListener('click', openNewGroup);
$('groupBtn').addEventListener('click', () => openGroupInfo(openChatId));
$('chatHeadInfo').addEventListener('click', () => {
  const c = chats.find((x) => x.id === openChatId);
  if (!c) return;
  if (isGroup(c)) openGroupInfo(c.id); else openProfile(otherUid(c));
});
$('groupClose').addEventListener('click', () => groupDialog.close());
groupDialog.addEventListener('click', (e) => { if (e.target === groupDialog) groupDialog.close(); });

$('backBtn').addEventListener('click', closeChat);
$('removeBtn').addEventListener('click', () => {
  const c = chats.find((x) => x.id === openChatId);
  if (c) removeChat(c, true);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!reactPicker.hidden) { closeReactPicker(); return; }
  if (!$('mentionBox').hidden) { closeMentions(); return; }
  if (!$('attachMenu').hidden) { closeAttachMenu(); return; }
  if (call) return;
  if (document.querySelector('dialog[open]')) return; // Échap ferme d'abord la fenêtre ouverte
  if (replyingTo && openChatId) { cancelReply(); return; }
  if (openChatId) closeChat();
});

// ---------- Qui est en ligne ? ----------
// Le serveur le sait tout seul : tu es "en ligne" tant que Papote est ouvert (la connexion en direct).
// Quand l'onglet se ferme ou que le réseau coupe, il te passe "hors ligne" et le dit à tes amis.
let awayTimer = null;
const friendStatus = new Map();    // uid -> { online, lastSeen }

// Onglet caché pendant 2 minutes = plus "en ligne"
function goAwaySoon() {
  clearTimeout(awayTimer);
  awayTimer = setTimeout(() => { if (me) api.call('away').catch(() => {}); }, 2 * 60 * 1000);
}
document.addEventListener('visibilitychange', () => {
  if (!me) return;
  // Le serveur n'envoie les notifications push qu'aux appareils où Papote n'est pas à l'écran
  api.call('vis', { hidden: document.visibilityState !== 'visible' }).catch(() => {});
  if (document.visibilityState === 'visible') { clearTimeout(awayTimer); api.call('back').catch(() => {}); }
  else goAwaySoon();
});

function stopPresence() {
  clearTimeout(awayTimer);
  friendStatus.clear();
}

function isOnline(uid) { return !!friendStatus.get(uid)?.online; }

function statusText(uid) {
  const s = friendStatus.get(uid);
  if (!s) return '';
  if (s.online) return 'En ligne';
  if (!s.lastSeen) return 'Hors ligne';
  const min = Math.floor((Date.now() + serverOffset - s.lastSeen) / 60000);
  if (min < 1) return 'Actif à l’instant';
  if (min < 60) return `Actif il y a ${min} min`;
  const d = new Date(s.lastSeen);
  if (d.toDateString() === new Date().toDateString()) return `Actif aujourd’hui à ${hhmm(d)}`;
  return `Actif ${dayLabel(d).toLowerCase()} à ${hhmm(d)}`;
}

// "En ligne" / "Actif il y a 5 min" sous le nom, en haut de la conversation
function paintChatStatus() {
  const c = chats.find((x) => x.id === openChatId);
  const el = $('chatStatus');
  if (!c) { el.textContent = ''; return; }
  const typers = typingIn(c.id);
  el.classList.toggle('typing', typers.length > 0);
  if (typers.length) {
    el.textContent = typingLabel(c, typers);
    el.classList.remove('online');
    return;
  }
  if (isGroup(c)) {
    // Groupe : la liste des membres (et combien d'amis sont en ligne)
    const others = c.members.filter((u) => u !== me.uid).map(userName).sort((a, b) => a.localeCompare(b, 'fr'));
    const online = c.members.filter((u) => u !== me.uid && isOnline(u)).length;
    el.textContent = (others.length ? others.join(', ') + ' et toi' : 'Juste toi')
      + (online ? ` · ${online} en ligne` : '');
    el.classList.remove('online');
    $('chatAvatar').classList.remove('online');
    return;
  }
  if (isTeam(c)) {
    el.textContent = 'Compte officiel';
    el.classList.remove('online');
    $('chatAvatar').classList.remove('online');
    return;
  }
  const uid = otherUid(c);
  const mood = chatBlocked(c) ? null : peopleStatus.get(uid);
  const st = c.accepted && !chatBlocked(c) ? statusText(uid) : '';
  el.textContent = [st, mood].filter(Boolean).join(' · ');
  el.classList.toggle('online', isOnline(uid));
  $('chatAvatar').classList.toggle('online', isOnline(uid));
}
setInterval(paintChatStatus, 30000);

// ---------- Notifications quand un ami t'écrit ----------
const canNotify = 'Notification' in window;
let swReg = null;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((r) => { swReg = r; }).catch((err) => console.warn('sw', err));
  // Clic sur une notification : le service worker nous dit quelle conversation ouvrir
  navigator.serviceWorker.onmessage = (e) => { if (e.data?.openChat && me) openChat(e.data.openChat); };
}

// Le choix est gardé dans le compte (même réglage sur tous les appareils, téléphone compris).
// Une copie reste sur l'appareil, pour le connaître dès l'ouverture.
function notifPref() { try { return localStorage.getItem('papote_notif') || 'on'; } catch { return 'on'; } }
function saveNotifPref(v) { try { localStorage.setItem('papote_notif', v); } catch {} }
// Le réglage a changé (ici ou sur un autre appareil)
function applyNotifPref(v) {
  saveNotifPref(v);
  refreshNotifUI();
  if (v === 'off') disablePush();
  else ensurePush();
}
function setNotifPref(v) {
  if (v === notifPref()) return;
  applyNotifPref(v);
  api.call('notif', { off: v === 'off' }).catch((err) => {
    console.error('notif', err);
    toast('Pas réussi à enregistrer ton choix. Réessaie.');
  });
}

// ---------- Notifications push (même quand Papote est fermé) ----------
let pushOn = false;
const canPush = 'serviceWorker' in navigator && 'PushManager' in window;
function b64urlBytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function b64urlOf(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function ensurePush() {
  if (!canPush || !me || !pushKey || notifPref() === 'off' || !canNotify || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const key = b64urlBytes(pushKey);
    let sub = await reg.pushManager.getSubscription();
    // Abonnement fait avec une autre clé (ex. autre serveur) : on le refait
    const old = sub?.options?.applicationServerKey;
    if (sub && old && b64urlOf(old) !== pushKey) { await sub.unsubscribe().catch(() => {}); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    await api.call('pushSub', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    pushOn = true;
  } catch (err) {
    console.warn('push', err);
    pushOn = false;
  }
}
// skipServer : on se déconnecte (le serveur oublie déjà cet appareil)
async function disablePush(skipServer = false) {
  pushOn = false;
  if (!canPush) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    if (!skipServer) await api.call('pushUnsub', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  } catch (err) {
    console.warn('push', err);
  }
}
function bannerDismissed() { try { return localStorage.getItem('papote_notif_banner') === 'no'; } catch { return false; } }

function refreshNotifUI() {
  const perm = canNotify ? Notification.permission : 'unsupported';
  const pref = notifPref();
  $('notifBanner').hidden = !(perm === 'default' && pref === 'on' && !bannerDismissed());
  document.querySelectorAll('#notifChoice [data-notif]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.notif === pref)));
  const bell = $('notifToggle');
  const label = pref === 'off' ? 'Remettre les notifications' : 'Couper les notifications';
  bell.classList.toggle('is-off', pref === 'off');
  bell.setAttribute('aria-pressed', String(pref === 'off'));
  bell.title = label;
  bell.setAttribute('aria-label', label);
  let note = canPush
    ? (/iphone|ipad|ipod/i.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches && navigator.standalone !== true
      ? 'Tu es prévenu quand un ami t’écrit, tant que Papote est ouvert. Sur iPhone, installe Papote (écran d’accueil) pour être prévenu même appli fermée.'
      : 'Tu es prévenu quand un ami t’écrit, même quand Papote est fermé.')
    : 'Tu es prévenu quand un ami t’écrit, tant que Papote est ouvert dans un onglet (même caché).';
  if (pref === 'off') note = 'Plus de son ni de notification, sur tous tes appareils (téléphone compris). Les nouveaux messages restent marqués d’un point.';
  else if (perm === 'unsupported') note = 'Ton navigateur ne sait pas afficher de notifications : tu auras un son et un message en bas de l’écran.';
  else if (perm === 'denied') note = 'Ton navigateur bloque les notifications de ce site : autorise-les avec le cadenas à côté de l’adresse.';
  else if (perm === 'default') note = 'Ton navigateur va te demander l’autorisation.';
  $('notifNote').textContent = note;
}

async function askNotifPermission() {
  if (!canNotify) return;
  try { await Notification.requestPermission(); } catch {}
  refreshNotifUI();
  if (Notification.permission === 'granted') { toast('Notifications activées 🔔'); ensurePush(); }
  else if (Notification.permission === 'denied') toast('Notifications refusées. Tu peux changer ça dans les réglages du navigateur.');
}
$('notifEnable').addEventListener('click', askNotifPermission);
$('notifDismiss').addEventListener('click', () => {
  try { localStorage.setItem('papote_notif_banner', 'no'); } catch {}
  refreshNotifUI();
});
$('notifToggle').addEventListener('click', () => {
  const off = notifPref() !== 'off';
  setNotifPref(off ? 'off' : 'on');
  if (off) toast('Notifications coupées 🔕 (sur tous tes appareils)');
  else if (canNotify && Notification.permission === 'default') askNotifPermission();
  else toast('Notifications remises 🔔');
});
document.querySelectorAll('#notifChoice [data-notif]').forEach((b) => b.addEventListener('click', () => {
  setNotifPref(b.dataset.notif);
  if (b.dataset.notif === 'on' && canNotify && Notification.permission === 'default') askNotifPermission();
}));

// Petit "ding" (le navigateur n'autorise le son qu'après un premier clic sur la page)
let audioCtx = null;
function audio() {
  try { audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
document.addEventListener('pointerdown', audio, { once: true });
function playDing() {
  const ctx = audio();
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  for (const [freq, delay] of [[880, 0], [1320, 0.1]]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t + delay);
    g.gain.exponentialRampToValueAtTime(0.12, t + delay + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.25);
    o.connect(g).connect(ctx.destination);
    o.start(t + delay);
    o.stop(t + delay + 0.3);
  }
}

async function showNotif(title, body, chatId) {
  if (notifPref() === 'off') return; // notifications coupées
  const focused = document.visibilityState === 'visible' && document.hasFocus();
  // Onglet caché avec le push : le serveur envoie déjà la notification (pas de doublon)
  if (!focused && document.visibilityState !== 'visible' && pushOn) return;
  if (focused || !canNotify || Notification.permission !== 'granted') { toast(`${title} : ${body}`); return; }
  const opts = { body, tag: chatId || 'papote', renotify: true, data: { chatId } };
  try {
    if (swReg) { await swReg.showNotification(title, opts); return; }
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); if (chatId) openChat(chatId); n.close(); };
  } catch (err) {
    console.warn('notification', err);
    toast(`${title} : ${body}`);
  }
}

// Appelé pour chaque conversation qui arrive ou qui change (son + notification)
let chatsLoaded = false;
const knownLastAt = new Map();
function noticeChat(c) {
  const known = knownLastAt.has(c.id);
  const prev = knownLastAt.get(c.id);
  const at = c.lastAt || 0;
  knownLastAt.set(c.id, at);
  if (!chatsLoaded || notifPref() === 'off') return;

  if (!known && isGroup(c)) {
    return; // je viens de créer le groupe ou d'accepter l'invitation : je le sais déjà
  } else if (!known && !c.accepted && c.requestedBy !== me.uid) {
    playDing();
    showNotif('Nouvelle demande d’ami', `${otherName(c)} veut être ton ami`, null);
  } else if (c.accepted && c.lastText && c.lastFrom && c.lastFrom !== me.uid && known && at > prev) {
    // Pas besoin de prévenir si tu as déjà la conversation sous les yeux
    const watching = openChatId === c.id && document.visibilityState === 'visible' && document.hasFocus();
    if (watching) return;
    // En silencieux : rien, sauf si on parle de moi (@pseudo ou @tous)
    if (isMuted(c.id) && !textMentionsMe(c.lastText)) return;
    playDing();
    if (isGroup(c)) showNotif(chatTitle(c), `${userName(c.lastFrom)} : ${c.lastText}`, c.id);
    else showNotif(otherName(c), c.lastText, c.id);
  }
}

refreshNotifUI();

// ---------- Installer Papote comme une application ----------
// Chrome, Edge (ordi + Android) : le navigateur nous donne un "beforeinstallprompt" qu'on garde
// pour afficher notre propre bouton "Installer". iPhone : il faut passer par Partager > Écran d'accueil.
let installEvt = window.__papoteInstall || null; // attrapé tôt par theme-boot.js
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function isInstalled() {
  return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}
function installBannerDismissed() { try { return localStorage.getItem('papote_install_banner') === 'no'; } catch { return false; } }

// Comment installer à la main, selon le navigateur (quand il ne propose pas encore le bouton)
const UA = navigator.userAgent;
const isAndroid = /android/i.test(UA);
const isFirefox = /firefox|fxios/i.test(UA);
const isSafariMac = !isIOS && /safari/i.test(UA) && !/chrome|chromium|crios|edg|android/i.test(UA);
function installHowTo() {
  if (isIOS) return 'dans Safari, touche Partager (carré avec une flèche) puis « Sur l’écran d’accueil ».';
  if (isFirefox && !isAndroid) return 'ouvre ce site dans Chrome ou Edge : Firefox ne sait pas installer d’applis sur ordinateur.';
  if (isAndroid) return 'menu ⋮ en haut à droite, puis « Installer l’application » (ou « Ajouter à l’écran d’accueil »).';
  if (isSafariMac) return 'menu Fichier, puis « Ajouter au Dock ».';
  return 'clique sur l’icône d’installation à droite de la barre d’adresse, ou menu ⋮ puis « Installer Papote ».';
}

// Les étapes à suivre à la main, selon l'appareil
function installSteps() {
  if (isIOS) return [
    'Ouvre Papote dans Safari (pas dans une autre appli).',
    'Touche le bouton Partager (le carré avec une flèche vers le haut).',
    'Choisis « Sur l’écran d’accueil », puis « Ajouter ».',
  ];
  if (isAndroid) return [
    'Touche le menu ⋮ en haut à droite du navigateur.',
    'Choisis « Installer l’application » ou « Ajouter à l’écran d’accueil ».',
    'Confirme avec « Installer ».',
  ];
  if (isFirefox) return ['Ouvre ce site dans Chrome ou Edge : Firefox ne sait pas installer d’applis sur ordinateur.'];
  if (isSafariMac) return ['Ouvre le menu Fichier de Safari.', 'Choisis « Ajouter au Dock ».'];
  return [
    'Clique sur l’icône d’installation à droite de la barre d’adresse (un écran avec une flèche).',
    'Ou ouvre le menu ⋮ puis « Installer Papote ».',
  ];
}

function refreshInstallUI() {
  const installed = isInstalled();
  const canPrompt = !!installEvt && !installed;
  // Le bandeau s'affiche toujours (sauf si déjà installé ou fermé) : avec le bouton
  // quand le navigateur est prêt, sinon avec les explications pour ce navigateur
  $('installBanner').hidden = installed || installBannerDismissed();
  $('installBannerBtn').hidden = !canPrompt;
  $('installBannerText').textContent = canPrompt
    ? 'Installe Papote sur ton appareil, comme une vraie appli.'
    : 'Pour installer Papote : ' + installHowTo();
  // Dans les réglages, le bouton est toujours là (sauf si c'est déjà installé)
  $('installBtn').hidden = installed;
  if (installed) $('installSteps').hidden = true;
  $('installNote').textContent = installed
    ? 'Papote est déjà sur ton écran d’accueil ✓'
    : 'Une icône Papote sur ton écran, qui s’ouvre en plein écran comme une vraie appli.';
}

async function doInstall() {
  if (!installEvt) return;
  const evt = installEvt;
  installEvt = null; // il ne sert qu'une fois
  evt.prompt();
  try { await evt.userChoice; } catch {}
  refreshInstallUI();
}

// Bouton des réglages : installe direct si le navigateur le permet, sinon montre les étapes
function installFromSettings() {
  if (installEvt) { doInstall(); return; }
  const box = $('installSteps');
  box.replaceChildren(...installSteps().map((t) => {
    const li = document.createElement('li');
    li.textContent = t;
    return li;
  }));
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; refreshInstallUI(); });
window.addEventListener('appinstalled', () => { installEvt = null; toast('Papote est installé ! 🎉'); refreshInstallUI(); });
$('installBtn').addEventListener('click', installFromSettings);
$('installBannerBtn').addEventListener('click', doInstall);
$('installDismiss').addEventListener('click', () => {
  try { localStorage.setItem('papote_install_banner', 'no'); } catch {}
  refreshInstallUI();
});
refreshInstallUI();

// ---------- Personnaliser : mode nuit, couleur, fond, taille, bulles, police, espacement, animations ----------
const Theme = window.PapoteTheme;
const COLORS = [
  ['#6d4aff', 'Violet'], ['#2f6bff', 'Bleu'], ['#0ea5b7', 'Turquoise'], ['#16a34a', 'Vert'],
  ['#eab308', 'Jaune'], ['#f97316', 'Orange'], ['#e5484d', 'Rouge'], ['#ec4899', 'Rose'], ['#475569', 'Gris'],
];

// Construit les pastilles de couleur (+ une pastille "arc-en-ciel" pour choisir n'importe quelle couleur)
const swatchBox = $('swatches');
for (const [hex, name] of COLORS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.dataset.color = hex;
  b.style.setProperty('--c', hex);
  b.title = name;
  b.setAttribute('aria-label', name);
  b.onclick = () => setPrefs({ accent: hex });
  swatchBox.append(b);
}
const custom = document.createElement('label');
custom.className = 'swatch custom';
custom.title = 'Choisir ma couleur';
custom.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const picker = document.createElement('input');
picker.type = 'color';
picker.setAttribute('aria-label', 'Choisir ma propre couleur');
picker.addEventListener('input', () => setPrefs({ accent: picker.value }));
custom.append(picker);
swatchBox.append(custom);

// Met les boutons du panneau à jour (lequel est sélectionné)
function refreshSettingsUI() {
  const p = Theme.get();
  document.querySelectorAll('#themeChoice [data-theme]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === p.theme)));
  document.querySelectorAll('#sizeChoice [data-size]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === p.textSize)));
  document.querySelectorAll('#walls [data-wall]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.wall === p.wallpaper)));
  document.querySelectorAll('#bubbleChoice [data-bubble]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bubble === p.bubble)));
  document.querySelectorAll('#fontChoice [data-font]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.font === p.font)));
  document.querySelectorAll('#densityChoice [data-density]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.density === p.density)));
  document.querySelectorAll('#motionChoice [data-motion]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.motion === p.motion)));
  let known = false;
  swatchBox.querySelectorAll('[data-color]').forEach((b) => {
    const on = b.dataset.color === p.accent;
    if (on) known = true;
    b.setAttribute('aria-pressed', String(on));
  });
  custom.setAttribute('aria-pressed', String(!known));
  picker.value = p.accent;
}

// Sauvegarde dans le compte (attend un peu, pour ne pas écrire à chaque mouvement du sélecteur)
let saveTimer;
function setPrefs(change) {
  const p = Theme.set(change);
  refreshSettingsUI();
  if (!me) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    api.call('prefs', { prefs: p }).catch((err) => console.error('prefs', err));
  }, 600);
}

document.querySelectorAll('#themeChoice [data-theme]').forEach((b) => b.addEventListener('click', () => setPrefs({ theme: b.dataset.theme })));
document.querySelectorAll('#sizeChoice [data-size]').forEach((b) => b.addEventListener('click', () => setPrefs({ textSize: b.dataset.size })));
document.querySelectorAll('#walls [data-wall]').forEach((b) => b.addEventListener('click', () => setPrefs({ wallpaper: b.dataset.wall })));
document.querySelectorAll('#bubbleChoice [data-bubble]').forEach((b) => b.addEventListener('click', () => setPrefs({ bubble: b.dataset.bubble })));
document.querySelectorAll('#fontChoice [data-font]').forEach((b) => b.addEventListener('click', () => setPrefs({ font: b.dataset.font })));
document.querySelectorAll('#densityChoice [data-density]').forEach((b) => b.addEventListener('click', () => setPrefs({ density: b.dataset.density })));
document.querySelectorAll('#motionChoice [data-motion]').forEach((b) => b.addEventListener('click', () => setPrefs({ motion: b.dataset.motion })));
$('resetPrefs').addEventListener('click', () => setPrefs({ ...Theme.DEFAULT }));

// Bouton lune / soleil : passe directement en mode nuit ou jour
document.querySelectorAll('[data-theme-toggle]').forEach((b) => b.addEventListener('click', () => {
  setPrefs({ theme: Theme.isDark() ? 'light' : 'dark' });
}));

const settings = $('settings');
$('settingsBtn').addEventListener('click', () => { refreshSettingsUI(); paintAvatarSettings(); settings.showModal(); });

// Admin : créer un lien "nouveau mot de passe" pour un ami qui a oublié le sien
async function adminCreateResetLink() {
  const name = $('adminResetUser').value.trim().replace(/^@/, '');
  if (!name) return $('adminResetUser').focus();
  const btn = $('adminResetBtn');
  btn.disabled = true;
  try {
    const r = await api.call('adminResetLink', { username: name });
    $('adminResetLink').value = `${location.origin}/#reset=${r.token}`;
    $('adminResetOut').hidden = false;
    $('adminResetNote').textContent = `Lien pour ${r.username} : envoie-le-lui. Il marche une seule fois, pendant 24 heures.`;
    $('adminResetLink').select();
  } catch (err) {
    toast(err.code === 'not-found' ? `Personne ne s’appelle « ${name} ».` : friendlyError(err));
  } finally {
    btn.disabled = false;
  }
}
$('adminResetBtn').addEventListener('click', adminCreateResetLink);

// ---------- Règles de Papote ----------
const RULES = [
  ['🤝', 'Respecte les autres : pas d’insultes, de moqueries, de menaces ni de harcèlement.'],
  ['📵', 'Pas de photo ou de vidéo de quelqu’un sans son accord. Jamais de photo intime ou dénudée, même pour rire.'],
  ['🚫', 'Rien d’illégal : pas de racisme, de haine, de violence, de contenu sexuel, de drogue ni d’arnaque.'],
  ['🎭', 'Ne te fais pas passer pour quelqu’un d’autre.'],
  ['🔒', 'Ne donne pas ton adresse, ton numéro ou ton mot de passe à des gens que tu ne connais pas en vrai.'],
];
function legalLinks() {
  const nav = mk('nav', 'legal-links');
  for (const [href, text] of [['/conditions', 'Conditions d’utilisation'], ['/confidentialite', 'Confidentialité'], ['/contact', 'Contact']]) {
    const a = mk('a', '', text); a.href = href; a.target = '_blank';
    nav.append(a);
  }
  return nav;
}
function rulesBody() {
  const list = mk('ol', 'rules-list');
  for (const [icon, text] of RULES) {
    const li = mk('li');
    li.append(mk('span', 'rules-icon', icon), mk('span', '', text));
    list.append(li);
  }
  return [
    list,
    mk('p', 'settings-note', 'Un message te dérange ? Appuie dessus (ou clic droit) → « Signaler ». L’admin de Papote le verra, avec les messages écrits juste avant et après, et pourra le supprimer. Tu peux aussi bloquer la personne. L’admin ne lit pas les conversations : il ne voit que ce qu’on lui signale.'),
    mk('p', 'settings-note', 'Si un message a l’air dangereux, ton appareil te montre une alerte avec des numéros d’aide. Toi seul la vois : rien n’est envoyé à l’admin tant que tu ne signales pas.'),
    mk('p', 'settings-note', 'Harcèlement : parles-en à un adulte, ou appelle le 3018 (gratuit, anonyme, 7 jours sur 7).'),
    legalLinks(),
  ];
}
// mustAccept : compte créé avant les règles, il faut les accepter pour continuer
function openRules(mustAccept = false) {
  const foot = [];
  if (mustAccept) {
    const ok = mk('button', 'btn primary small', 'J’accepte les règles et les conditions'); ok.type = 'button';
    ok.onclick = async () => {
      ok.disabled = true;
      try { await api.call('acceptRules', {}); groupDialog.close(); toast('Merci ✓'); showNewNotices(); }
      catch (err) { ok.disabled = false; toast(friendlyError(err)); }
    };
    foot.push(ok);
  } else {
    const close = mk('button', 'btn ghost small', 'Fermer'); close.type = 'button';
    close.onclick = () => groupDialog.close();
    foot.push(close);
  }
  const body = rulesBody();
  if (mustAccept) body.unshift(mk('p', 'settings-note', 'Papote a de nouvelles conditions d’utilisation et une page qui explique ce qu’on fait de tes données (liens en bas). Lis-les et accepte-les pour continuer.'));
  openGroupDialog('Les règles de Papote', body, foot);
  groupDialog.classList.toggle('must-accept', mustAccept);
}
// Tant que les règles ne sont pas acceptées, on ne peut pas fermer la fenêtre
groupDialog.addEventListener('cancel', (e) => { if (groupDialog.classList.contains('must-accept')) e.preventDefault(); });
groupDialog.addEventListener('close', () => groupDialog.classList.remove('must-accept'));
$('rulesLink').addEventListener('click', (e) => { e.preventDefault(); openRules(); });
$('rulesBtn').addEventListener('click', () => { settings.close(); openRules(); });

// ---------- Signalements et décisions (messages de l'équipe de Papote) ----------
let notices = [];
let sanctionWhy = '';
// Une décision ou une réponse pas encore vue : on la montre (sauf si une fenêtre est déjà ouverte)
function showNewNotices() {
  const fresh = notices.filter((n) => !n.seen && n.kind !== 'ack');
  $('noticesBtn').textContent = fresh.length ? `Signalements et décisions (${fresh.length})` : 'Signalements et décisions';
  if (!fresh.length) return;
  if (document.querySelector('dialog[open]')) toast('Tu as un message de l’équipe de Papote (Personnaliser → Signalements et décisions).');
  else openNotices(fresh);
}
function openNotices(list = notices) {
  const ICON = { ack: '📨', result: '✅', sanction: '⚠️', info: 'ℹ️', answer: '💬' };
  const body = list.length ? [] : [mk('p', 'settings-note', 'Rien pour le moment. Ici, tu verras les réponses à tes signalements et les décisions de l’admin sur ton compte.')];
  for (const n of list) {
    const card = mk('div', 'notice-card');
    card.append(mk('p', '', `${ICON[n.kind] || 'ℹ️'} ${n.text}`), mk('small', '', new Date(n.at).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })));
    if (n.contested) card.append(mk('small', '', 'Tu as contesté cette décision. Une vraie personne va la relire.'));
    else if (n.kind === 'sanction' || n.kind === 'result') {
      const b = mk('button', 'btn ghost small', 'Contester'); b.type = 'button';
      b.onclick = () => openContest(n);
      card.append(b);
    }
    body.push(card);
  }
  const close = mk('button', 'btn primary small', 'J’ai compris'); close.type = 'button';
  close.onclick = () => groupDialog.close();
  openGroupDialog(list === notices ? 'Signalements et décisions' : 'Message de l’équipe de Papote', body, [close]);
  if (list.some((n) => !n.seen)) {
    for (const n of notices) n.seen = 1;
    $('noticesBtn').textContent = 'Signalements et décisions';
    api.call('noticesSeen', {}).catch(() => {});
  }
}
function openContest(n) {
  const text = document.createElement('textarea');
  text.rows = 5; text.maxLength = 1500; text.placeholder = 'Pourquoi tu n’es pas d’accord ?';
  text.setAttribute('aria-label', 'Pourquoi tu contestes');
  const msg = mk('p', 'msg');
  const back = mk('button', 'btn ghost small', 'Annuler'); back.type = 'button';
  back.onclick = () => openNotices();
  const go = mk('button', 'btn primary small', 'Envoyer'); go.type = 'button';
  go.onclick = async () => {
    if (text.value.trim().length < 10) return setMsg(msg, 'Explique un peu plus (10 lettres minimum).');
    go.disabled = true;
    try {
      await api.call('contest', { noticeId: n.id, text: text.value });
      groupDialog.close();
      toast('C’est envoyé ✓ Tu auras la réponse ici.');
    } catch (err) { go.disabled = false; setMsg(msg, friendlyError(err)); }
  };
  openGroupDialog('Contester la décision', [mk('p', 'settings-note', n.text), text, msg], [back, go]);
  text.focus();
}
$('noticesBtn').addEventListener('click', () => { settings.close(); openNotices(); });

// ---------- Mes données ----------
let myEmail = '';
$('myDataBtn').addEventListener('click', async () => {
  const btn = $('myDataBtn');
  btn.disabled = true;
  try {
    const url = URL.createObjectURL(await api.myData());
    const a = document.createElement('a');
    a.href = url; a.download = 'papote-mes-donnees.json';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('Tes données sont téléchargées ✓ Garde ce fichier pour toi.');
  } catch (err) { toast(friendlyError(err)); }
  btn.disabled = false;
});
function openChangeEmail() {
  const field = (type, auto, label) => {
    const i = document.createElement('input');
    i.type = type; i.autocomplete = auto; i.setAttribute('aria-label', label);
    return i;
  };
  const next = field('email', 'email', 'Nouvel email');
  const pw = field('password', 'current-password', 'Ton mot de passe');
  const msg = mk('p', 'msg');
  const cancel = mk('button', 'btn ghost small', 'Annuler'); cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const go = mk('button', 'btn primary small', 'Changer mon email'); go.type = 'button';
  go.onclick = async () => {
    const email = next.value.trim().toLowerCase();
    if (!next.checkValidity() || !email) { setMsg(msg, 'Écris ton nouvel email.'); return next.focus(); }
    if (!pw.value) { setMsg(msg, 'Écris ton mot de passe.'); return pw.focus(); }
    go.disabled = true;
    try {
      await api.changeEmail(myEmail, email, pw.value);
      myEmail = email;
      $('myAccount').textContent = `Tu es connecté avec : ${email}`;
      rememberEmail(email);
      groupDialog.close();
      toast(`Ton email est maintenant ${email} ✓`);
    } catch (err) {
      go.disabled = false;
      setMsg(msg, err.code === 'bad-credentials' ? 'Mot de passe incorrect : rien n’a changé.' : friendlyError(err));
    }
  };
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
  openGroupDialog('Corriger mon email', [
    mk('p', 'settings-note', `Ton email actuel : ${myEmail}. Tu te connecteras avec le nouveau, et le même mot de passe. Tes autres appareils seront déconnectés.`),
    mk('h3', '', 'Nouvel email'), next, mk('h3', '', 'Mot de passe'), pw, msg,
  ], [cancel, go]);
  next.focus();
}
$('emailBtn').addEventListener('click', () => { settings.close(); openChangeEmail(); });

// ---------- Supprimer mon compte (pour toujours) ----------
// Il faut redonner son email et son mot de passe : un ami qui emprunte le téléphone ne peut pas le faire.
let deletingMe = false; // le serveur va couper la connexion : ce n'est pas l'admin qui a supprimé le compte
function openDeleteMe() {
  const email = document.createElement('input');
  email.type = 'email'; email.autocomplete = 'username'; email.value = lastEmail();
  email.setAttribute('aria-label', 'L’email de ton compte');
  const pw = document.createElement('input');
  pw.type = 'password'; pw.autocomplete = 'current-password';
  pw.setAttribute('aria-label', 'Ton mot de passe');
  const msg = mk('p', 'msg');
  const body = [
    mk('p', 'settings-note', 'Ton compte sera effacé POUR TOUJOURS. On ne pourra pas revenir en arrière.'),
    mk('p', 'settings-note', '• Ton pseudo, ta photo, tes stickers et tes réglages disparaissent.\n'
      + '• Tes conversations seul à seul sont effacées, aussi pour tes amis.\n'
      + '• Tes messages dans les groupes sont effacés.'),
    mk('p', 'settings-note', 'Les messages que quelqu’un a signalés à l’admin sont gardés (1 an pour les photos), au cas où la police en aurait besoin.'),
    mk('p', 'settings-note', 'Tu veux garder une copie ? Télécharge d’abord tes données (Personnaliser → Mon compte).'),
    mk('h3', '', 'Email du compte'), email,
    mk('h3', '', 'Mot de passe'), pw,
    msg,
  ];
  body[1].style.whiteSpace = 'pre-line';
  const cancel = mk('button', 'btn ghost small', 'Annuler'); cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const go = mk('button', 'btn primary small danger', 'Supprimer pour toujours'); go.type = 'button';
  go.onclick = async () => {
    msg.textContent = '';
    if (!email.value.includes('@')) { msg.textContent = 'Écris l’email de ton compte.'; return email.focus(); }
    if (!pw.value) { msg.textContent = 'Écris ton mot de passe.'; return pw.focus(); }
    if (!confirm('Dernière question : supprimer ton compte Papote pour toujours ?')) return;
    go.disabled = true; cancel.disabled = true;
    deletingMe = true;
    try {
      await api.deleteAccount(email.value.trim(), pw.value);
    } catch (err) {
      deletingMe = false;
      go.disabled = false; cancel.disabled = false;
      msg.textContent = err.code === 'bad-credentials' ? 'Email ou mot de passe incorrect : rien n’a été supprimé.' : friendlyError(err);
      return;
    }
    groupDialog.close();
    try { localStorage.removeItem('papote_last_email'); } catch {}
    await disablePush(true).catch(() => {});
    cleanup();
    show('authScreen');
    goToLogin('', 'Ton compte a été supprimé. Au revoir 👋');
    deletingMe = false;
  };
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); } });
  openGroupDialog('Supprimer mon compte', body, [cancel, go]);
  email.value ? pw.focus() : email.focus();
}
$('deleteMeBtn').addEventListener('click', () => { settings.close(); openDeleteMe(); });

// ---------- Signaler un message ----------
const REPORT_REASONS = [
  ['enfant', 'Danger pour un enfant (photos, secret, rencontre avec un inconnu)'],
  ['harcelement', 'Harcèlement, insultes ou moqueries'],
  ['intime', 'Photo intime ou gênante de quelqu’un'],
  ['menace', 'Menace ou violence'],
  ['haine', 'Racisme ou haine'],
  ['autre', 'Autre chose qui ne respecte pas les règles'],
];
function reportMessage(msgId, preset = '') {
  const chatId = openChatId;
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m) return;
  const author = userName(m.from);
  const list = mk('div', 'pick-list');
  for (const [value, label] of REPORT_REASONS) {
    const row = mk('label', 'pick-row');
    const radio = document.createElement('input');
    radio.type = 'radio'; radio.name = 'reportReason'; radio.value = value; radio.checked = value === preset;
    row.append(mk('span', 'pick-name', label), radio);
    list.append(row);
  }
  const note = document.createElement('textarea');
  note.maxLength = 300; note.rows = 2;
  note.placeholder = 'Tu veux en dire plus ? (pas obligatoire)';
  note.setAttribute('aria-label', 'Détails du signalement');
  const blockRow = mk('label', 'pick-row');
  const blockBox = document.createElement('input');
  blockBox.type = 'checkbox';
  blockRow.append(mk('span', 'pick-name', `Bloquer aussi ${author}`), blockBox);
  const msg = mk('p', 'msg');
  const body = [
    mk('p', 'settings-note', `Le message de ${author} sera envoyé à l’admin de Papote, avec les messages écrits juste avant et juste après (le texte seulement, jamais les photos), pour qu’il comprenne ce qui s’est passé. ${author} ne saura pas que c’est toi.`),
    mk('h3', '', 'Pourquoi ?'), list, note,
  ];
  if (!isBlockedByMe(m.from)) body.push(blockRow);
  body.push(msg);
  const cancel = mk('button', 'btn ghost small', 'Annuler'); cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const send = mk('button', 'btn primary small', 'Signaler'); send.type = 'button';
  send.onclick = async () => {
    const reason = list.querySelector('input:checked')?.value;
    if (!reason) return setMsg(msg, 'Choisis une raison.');
    send.disabled = true;
    try {
      const r = await api.call('report', { chatId, msgId, reason, note: note.value });
      hideHint(msgId); // l'alerte dit « rien n'a été envoyé » : ce n'est plus vrai
      groupDialog.close();
      toast(r?.admins === false ? 'Signalé. (Personne n’est encore admin de Papote.)' : 'Merci, ton signalement est bien reçu ✓ Tu auras la réponse ici.');
      if (blockBox.checked) {
        const r2 = await api.call('block', { other: m.from, blocked: true }).catch(() => null);
        if (r2?.blocks) blocks = r2.blocks; else blocks = [...new Set([...blocks, m.from])];
        renderLists(); refreshOpenChat();
      }
    } catch (err) {
      send.disabled = false;
      setMsg(msg, friendlyError(err));
    }
  };
  openGroupDialog('Signaler ce message', body, [cancel, send]);
}

// ---------- Admin : les messages signalés ----------
let isAdmin = false;
let reportCount = 0;
function setReportCount(n) {
  reportCount = n;
  $('adminBarCount').hidden = !(isAdmin && n > 0);
  $('adminBarCount').textContent = n ? `🚩 ${n}` : '';
  $('adminBtn').classList.toggle('hot', isAdmin && n > 0);
  $('adminReportsBtn').textContent = n ? `Voir les messages signalés (${n})` : 'Voir les messages signalés';
}
function onReportCount(n) {
  if (isAdmin && n > reportCount) toast('🚩 Un message vient d’être signalé (Tableau de bord admin, en haut à gauche)');
  setReportCount(n);
}
// Traiter les signalements, bannir, supprimer : tout se fait dans le tableau de bord (/admin.html)
$('adminReportsBtn').addEventListener('click', () => { location.href = '/admin.html#reports'; });

$('adminBannedBtn').addEventListener('click', () => { location.href = '/admin.html#users'; });
$('adminResetUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); adminCreateResetLink(); } });
$('adminResetCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('adminResetLink').value); toast('Lien copié ✓'); }
  catch { $('adminResetLink').select(); toast('Sélectionne le lien et copie-le (Ctrl+C).'); }
});
settings.querySelectorAll('[data-close-settings]').forEach((b) => b.addEventListener('click', () => settings.close()));
// Toucher en dehors du panneau le ferme
settings.addEventListener('click', (e) => { if (e.target === settings) settings.close(); });

// ---------- Supprimer pour moi, transférer ----------
function onMsgGone(chatId, id) {
  if (replyingTo?.id === id) cancelReply();
  if (editingId === id) cancelEdit();
  mediaCache.delete(id);
  if (chatId !== openChatId) return;
  if (pickerMsgId === id) closeReactPicker();
  if (currentMsgs.some((m) => m.id === id)) renderMessages(currentMsgs.filter((m) => m.id !== id));
}

async function hideMessage(msgId) {
  const chatId = openChatId;
  try {
    await api.call('hideMsg', { chatId, msgId });
    onMsgGone(chatId, msgId);
  } catch (err) {
    console.error(err);
    toast(friendlyError(err));
  }
}

// Message supprimé (ou conversation plus active) : seulement "Supprimer pour moi"
function openHideOnly(bubble, m) {
  closeReactPicker();
  pickerMsgId = m.id;
  const actions = mk('div', 'pick-actions');
  const b = mk('button', 'reply-action danger');
  b.type = 'button';
  b.innerHTML = ICONS.eyeOff + '<span>Supprimer pour moi</span>';
  b.onclick = () => { const id = pickerMsgId; closeReactPicker(); hideMessage(id); };
  actions.append(b);
  reactPicker.replaceChildren(actions);
  reactPicker.hidden = false;
  placePicker(bubble);
  bubble.classList.add('picking');
  b.focus({ preventScroll: true });
}

function openForward(msgId) {
  const from = openChatId;
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m) return;
  const list = mk('div', 'pick-list');
  const targets = chats.filter((c) => c.accepted && !chatBlocked(c) && !isTeam(c)).sort(byLast);
  for (const c of targets) {
    const row = mk('button', 'pick-row');
    row.type = 'button';
    const av = mk('span', 'avatar');
    paintChatAvatar(av, c);
    row.append(av, mk('span', 'pick-name', chatTitle(c)));
    row.onclick = async () => {
      row.disabled = true;
      try {
        await api.call('forward', { chatId: from, msgId, to: c.id, mid: newId() });
        groupDialog.close();
        toast(`Transféré à ${chatTitle(c)}`);
      } catch (err) {
        row.disabled = false;
        toast(friendlyError(err));
      }
    };
    list.append(row);
  }
  const body = [mk('p', 'settings-note', `« ${snippetOf(m) || 'Message'} »`), list];
  if (!targets.length) body.push(mk('p', 'settings-note', 'Aucune conversation.'));
  const close = mk('button', 'btn ghost', 'Annuler');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  openGroupDialog('Transférer à…', body, [close]);
}

// ---------- Bloquer, silencieux ----------
function isMuted(chatId) { return muted.includes(chatId); }
function isBlockedByMe(uid) { return blocks.includes(uid); }
// 'me' = je l'ai bloqué, 'them' = il m'a bloqué, null = rien
function chatBlocked(c) {
  if (!c || isGroup(c)) return null;
  const other = otherUid(c);
  if (isBlockedByMe(other) || c.blockedBy?.includes(me.uid)) return 'me';
  if (c.blockedBy?.length) return 'them';
  return null;
}
async function setBlocked(uid, blocked) {
  const name = userName(uid);
  if (blocked && !confirm(`Bloquer ${name} ? Vous ne pourrez plus vous écrire ni vous appeler, et vous ne verrez plus quand l’autre est en ligne.`)) return;
  try {
    const r = await api.call('block', { other: uid, blocked });
    if (r?.blocks) blocks = r.blocks;
    else blocks = blocked ? [...new Set([...blocks, uid])] : blocks.filter((u) => u !== uid);
    renderLists();
    refreshOpenChat();
    toast(blocked ? `${name} est bloqué.` : `${name} est débloqué.`);
  } catch (err) {
    toast(friendlyError(err));
  }
}
function refreshOpenChat() {
  const c = chats.find((x) => x.id === openChatId);
  if (!c) return;
  renderChatState(c);
  paintChatStatus();
}
async function setMuted(chatId, on) {
  try {
    const r = await api.call('mute', { chatId, muted: on });
    muted = r?.muted || muted;
    renderLists();
    paintChatFlags();
    toast(on ? 'Conversation en silencieux 🔕' : 'Notifications réactivées 🔔');
  } catch (err) {
    toast(friendlyError(err));
  }
}

const TTLS = [[0, 'Non'], [3600000, '1 h'], [86400000, '24 h'], [7 * 86400000, '7 jours']];
function ttlLabel(ms) { return TTLS.find(([v]) => v === ms)?.[1] || ''; }

function paintChatFlags() {
  const box = $('chatFlags');
  const c = chats.find((x) => x.id === openChatId);
  box.replaceChildren();
  if (!c || !c.accepted) { box.hidden = true; return; }
  if (isMuted(c.id)) box.append(mk('span', 'flag', '🔕 Silencieux'));
  if (c.ephemeral) box.append(mk('span', 'flag', `⏱️ Messages éphémères · ${ttlLabel(c.ephemeral)}`));
  if (isArchived(c.id)) box.append(mk('span', 'flag', '🗄️ Archivée'));
  const planned = scheduled.filter((x) => x.chatId === c.id).length;
  if (planned) {
    const f = mk('button', 'flag flag-btn', `⏰ ${planned} message${planned > 1 ? 's' : ''} programmé${planned > 1 ? 's' : ''}`);
    f.type = 'button';
    f.onclick = () => openScheduleDialog();
    box.append(f);
  }
  box.hidden = !box.childElementCount;
}

// Le menu ⋮ de la conversation
function openChatMenu() {
  const c = chats.find((x) => x.id === openChatId);
  if (!c?.accepted) return;
  const done = () => groupDialog.close();
  const btn = (icon, label, fn, cls = '') => {
    const b = mk('button', 'menu-row ' + cls);
    b.type = 'button';
    b.innerHTML = icon + '<span></span>';
    b.lastChild.textContent = label;
    b.onclick = () => { done(); fn(); };
    return b;
  };
  const body = [];
  // Sur téléphone, la loupe et l'épingle n'ont pas la place dans l'en-tête : elles sont ici
  if (matchMedia('(max-width: 760px)').matches) {
    body.push(btn(ICONS.search, 'Chercher dans la conversation', openSearch));
    body.push(btn(ICONS.pin, isPinned(c.id) ? 'Désépingler' : 'Épingler en haut de la liste', togglePin));
  }
  body.push(btn(isMuted(c.id) ? ICONS.bell : ICONS.bellOff,
    isMuted(c.id) ? 'Réactiver les notifications' : 'Mettre en silencieux',
    () => setMuted(c.id, !isMuted(c.id))));
  if (isMuted(c.id) && isGroup(c)) body.push(mk('p', 'settings-note', 'Tu es quand même prévenu si quelqu’un écrit @' + me.username + ' ou @tous.'));
  body.push(btn(ICONS.archive, isArchived(c.id) ? 'Désarchiver' : 'Archiver la conversation', () => setArchived(c.id, !isArchived(c.id))));
  body.push(btn(ICONS.unread, 'Marquer comme non lu', () => { setManualUnread(c.id, true); closeChat(); }));
  body.push(btn(ICONS.star, 'Messages enregistrés', () => openStarred(c.id)));
  const team = isTeam(c);
  if (!team) body.push(btn(ICONS.clock, 'Programmer un message', () => openScheduleDialog()));

  const ttl = mk('div', 'segmented');
  for (const [v, label] of TTLS) {
    const b = mk('button', '', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String((c.ephemeral || 0) === v));
    b.onclick = async () => {
      done();
      try { await api.call('setEphemeral', { chatId: c.id, ttl: v }); }
      catch (err) { toast(friendlyError(err)); }
    };
    ttl.append(b);
  }
  if (!team) body.push(mk('h3', '', 'Messages éphémères'), ttl, mk('p', 'settings-note', 'Les nouveaux messages disparaissent pour tout le monde après ce temps.'));

  body.push(mk('h3', '', 'Fond d’écran de cette conversation'));
  const wallRow = mk('div', 'inline-row');
  const pick = mk('button', 'btn ghost small', 'Choisir une photo');
  pick.type = 'button';
  pick.onclick = () => { done(); $('wallInput').click(); };
  wallRow.append(pick);
  if (walls[c.id]) {
    const rm = mk('button', 'btn ghost small', 'Retirer');
    rm.type = 'button';
    rm.onclick = async () => {
      done();
      try { const r = await api.call('removeWall', { chatId: c.id }); walls = r?.walls || walls; applyChatWall(); }
      catch (err) { toast(friendlyError(err)); }
    };
    wallRow.append(rm);
  }
  body.push(wallRow, mk('p', 'settings-note', 'Toi seul le vois.'));

  if (!team) body.push(mk('h3', '', isGroup(c) ? 'Groupe' : otherName(c)));
  if (team) {
    // Tout le monde garde Team Papote : on peut l'archiver ou couper ses notifications, pas le retirer
  } else if (isGroup(c)) {
    body.push(btn(ICON_USERS, 'Infos du groupe', () => openGroupInfo(c.id)));
  } else {
    const other = otherUid(c);
    body.push(btn(ICONS.user, 'Profil et surnom', () => openProfile(other)));
    body.push(btn(ICONS.block, isBlockedByMe(other) ? `Débloquer ${otherName(c)}` : `Bloquer ${otherName(c)}`,
      () => setBlocked(other, !isBlockedByMe(other)), 'danger'));
    body.push(btn(ICONS.userX, 'Retirer cet ami', () => removeChat(c), 'danger'));
  }
  const close = mk('button', 'btn ghost', 'Fermer');
  close.type = 'button';
  close.onclick = done;
  openGroupDialog('Options', body, [close]);
}
$('chatMenuBtn').addEventListener('click', openChatMenu);

// ---------- Images : réduire (stickers, fonds d'écran) ----------
function canvasTo(canvas, type, q) { return new Promise((res) => canvas.toBlob(res, type, q)); }
async function resizeImage(file, { side, maxBytes, alpha }) {
  const bmp = await createImageBitmap(file);
  try {
    let s = side;
    let q = 0.9;
    for (let i = 0; i < 8; i++) {
      const scale = Math.min(1, s / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!alpha) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
      ctx.drawImage(bmp, 0, 0, w, h);
      let blob = await canvasTo(canvas, alpha ? 'image/webp' : 'image/jpeg', q);
      // Safari ne sait pas faire de WebP : PNG à la place (garde la transparence)
      if (alpha && blob && blob.type !== 'image/webp') blob = await canvasTo(canvas, 'image/png');
      if (blob && blob.size <= maxBytes) return { blob, w, h };
      if (q > 0.6) q -= 0.1; else s = Math.round(s * 0.75);
    }
    throw new Error('trop lourd');
  } finally {
    bmp.close?.();
  }
}

// ---------- Fond d'écran perso d'une conversation ----------
function applyChatWall() {
  const box = $('messages');
  const v = openChatId && walls[openChatId];
  box.classList.toggle('custom-wall', !!v);
  if (v) box.style.setProperty('--wall-img', `url("/api/wall/${openChatId}?v=${v}")`);
  else box.style.removeProperty('--wall-img');
}
$('wallInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const chatId = openChatId;
  if (!file || !chatId) return;
  try {
    toast('Envoi du fond d’écran…');
    const { blob } = await resizeImage(file, { side: 1280, maxBytes: 580 * 1024, alpha: false });
    const r = await api.postImage(`/api/wall?chat=${encodeURIComponent(chatId)}`, blob);
    if (r?.walls) walls = r.walls;
    applyChatWall();
    toast('Fond d’écran changé ✨');
  } catch (err) {
    console.error(err);
    toast(err.code ? friendlyError(err) : 'Cette image ne marche pas. Essaie une autre photo.');
  }
});

// ---------- Stickers ----------
function renderStickers() {
  const grid = $('stickerGrid');
  if (!grid) return;
  grid.replaceChildren();
  const add = mk('button', 'sticker-add');
  add.type = 'button';
  add.title = 'Ajouter un sticker';
  add.setAttribute('aria-label', 'Ajouter un sticker depuis une image');
  add.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
  add.onclick = () => $('stickerInput').click();
  grid.append(add);
  for (const s of stickers) {
    const b = mk('button', 'sticker-pick');
    b.type = 'button';
    b.dataset.id = s.id;
    b.title = 'Envoyer (clic droit : retirer)';
    const img = document.createElement('img');
    img.src = `/api/sticker/${s.id}`;
    img.alt = 'Sticker';
    img.loading = 'lazy';
    b.append(img);
    grid.append(b);
  }
  $('stickerNote').hidden = stickers.length > 3;
}
async function addSticker(file) {
  try {
    let out;
    // Petit GIF animé : on le garde tel quel pour qu'il bouge
    if (file.type === 'image/gif' && file.size <= 290 * 1024) {
      const bmp = await createImageBitmap(file);
      out = { blob: file, w: Math.min(1024, bmp.width), h: Math.min(1024, bmp.height) };
      bmp.close?.();
    } else {
      out = await resizeImage(file, { side: 320, maxBytes: 290 * 1024, alpha: true });
    }
    const r = await api.postImage(`/api/sticker?w=${out.w}&h=${out.h}`, out.blob);
    if (r?.stickers) { stickers = r.stickers; renderStickers(); }
    toast('Sticker ajouté 🎉');
  } catch (err) {
    console.error(err);
    toast(err.code ? friendlyError(err) : 'Cette image ne marche pas pour un sticker.');
  }
}
$('stickerInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) addSticker(file);
});
async function stickerFromMessage(msgId) {
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m?.image) return;
  try {
    const r = await fetch(m.image.url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('fetch');
    await addSticker(await r.blob());
  } catch {
    toast('Impossible de faire un sticker avec cette photo.');
  }
}
function sendSticker(id) {
  const chatId = openChatId;
  const s = stickers.find((x) => x.id === id);
  if (!chatId || !s) return;
  closeEmojiPanel();
  const reply = replyingTo;
  cancelReply();
  sendMessage(chatId, { sticker: id, reply, preview: { sticker: { url: `/api/sticker/${id}`, w: s.w, h: s.h, id } } })
    .catch((err) => toast(friendlyError(err)));
}
async function removeSticker(id) {
  if (!confirm('Retirer ce sticker de ta collection ?')) return;
  try {
    const r = await api.call('delSticker', { stickerId: id });
    if (r?.stickers) { stickers = r.stickers; renderStickers(); }
  } catch (err) { toast(friendlyError(err)); }
}
{
  const grid = $('stickerGrid');
  let t = null;
  let longDone = false;
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.sticker-pick');
    if (!b) return;
    if (longDone) { longDone = false; return; }
    sendSticker(b.dataset.id);
  });
  grid.addEventListener('contextmenu', (e) => {
    const b = e.target.closest('.sticker-pick');
    if (!b) return;
    e.preventDefault();
    if (matchMedia('(pointer: coarse)').matches) return; // le téléphone passe par l'appui long
    removeSticker(b.dataset.id);
  });
  grid.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.sticker-pick');
    if (!b || e.pointerType === 'mouse') return;
    clearTimeout(t);
    t = setTimeout(() => { longDone = true; navigator.vibrate?.(12); removeSticker(b.dataset.id); }, 550);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) grid.addEventListener(ev, () => clearTimeout(t));
}

// ---------- Menu + (photo, photo à voir une fois, sondage) ----------
function openAttachMenu() {
  closeEmojiPanel();
  $('attachMenu').hidden = false;
  $('attachBtn').setAttribute('aria-expanded', 'true');
  $('attachMenu').querySelector('button')?.focus({ preventScroll: true });
}
function closeAttachMenu() {
  $('attachMenu').hidden = true;
  $('attachBtn').setAttribute('aria-expanded', 'false');
}
$('attachMenu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-attach]');
  if (!b) return;
  closeAttachMenu();
  if (b.dataset.attach === 'file') $('fileInput').click();
  else if (b.dataset.attach === 'once') $('onceInput').click();
  else if (b.dataset.attach === 'poll') openPollDialog();
  else if (b.dataset.attach === 'schedule') openScheduleDialog();
});

// Photo à voir une fois
$('onceInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const chatId = openChatId;
  if (!file || !chatId) return;
  uploadCanceled = false;
  showUpload('Préparation de la photo…', null);
  let photo;
  try {
    photo = await shrinkPhoto(file);
  } catch {
    currentUpload = null; $('uploadBar').hidden = true;
    toast('Cette image ne marche pas. Essaie une autre photo.');
    return;
  }
  const name = (file.name || 'photo').replace(/\.[a-z0-9]+$/i, '').slice(0, 190) + (photo.type === 'image/gif' ? '.gif' : '.jpg');
  try {
    const blobId = await uploadOne(chatId, photo.blob, { kind: 'image', name, type: photo.type, w: photo.w, h: photo.h }, 'Envoi de la photo');
    await sendMessage(chatId, { blob: blobId, once: true, preview: { once: { views: [] } } });
    toast('Visible une seule fois. Après, Papote la garde cachée 7 jours, au cas où quelqu’un la signale.');
  } catch (err) {
    uploadError(err, name);
  } finally {
    currentUpload = null; $('uploadBar').hidden = true;
  }
});

function onceCard(m) {
  const card = mk('div', 'once-card');
  const c = chats.find((x) => x.id === openChatId);
  const others = (c?.members || []).filter((u) => u !== m.from);
  const seen = m.once.views || [];
  if (m.from === me.uid) {
    card.append(mk('span', 'once-ico', '①'), mk('span', '', 'Photo à voir une fois'));
    let label = m.pending ? 'Envoi…' : seen.length ? 'Ouverte' : 'Pas encore ouverte';
    if (isGroup(c) && seen.length) label = `Ouverte par ${seen.length}/${others.length}`;
    card.append(mk('small', '', label));
  } else if (seen.includes(me.uid)) {
    card.classList.add('opened');
    card.append(mk('span', 'once-ico', '①'), mk('span', '', 'Photo ouverte'));
  } else {
    const b = mk('button', 'once-open');
    b.type = 'button';
    b.append(mk('span', 'once-ico', '①'), mk('span', '', 'Voir la photo'));
    card.append(b, mk('small', '', 'Une seule fois (gardée cachée 7 jours)'));
  }
  return card;
}

async function openOnce(msgId) {
  const m = currentMsgs.find((x) => x.id === msgId);
  if (!m?.once?.url) return;
  try {
    const r = await fetch(m.once.url, { cache: 'no-store', credentials: 'same-origin' });
    if (r.status === 410) { toast('Cette photo a déjà été vue.'); return; }
    if (!r.ok) throw new Error(String(r.status));
    const url = URL.createObjectURL(await r.blob());
    openViewer(url, 'Photo', { once: true, onClose: () => URL.revokeObjectURL(url) });
  } catch (err) {
    console.error(err);
    toast('La photo n’a pas pu s’ouvrir.');
  }
}

// Sondage
function openPollDialog() {
  const chatId = openChatId;
  if (!chatId) return;
  const q = document.createElement('input');
  q.type = 'text';
  q.maxLength = 200;
  q.placeholder = 'ex. On se voit quand ?';
  q.setAttribute('aria-label', 'Question du sondage');
  const opts = mk('div', 'poll-edit');
  const addOpt = (focus = false) => {
    if (opts.childElementCount >= 10) return;
    const i = document.createElement('input');
    i.type = 'text';
    i.maxLength = 80;
    i.placeholder = `Réponse ${opts.childElementCount + 1}`;
    i.setAttribute('aria-label', i.placeholder);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addOpt(true); } });
    opts.append(i);
    more.hidden = opts.childElementCount >= 10;
    if (focus) i.focus();
  };
  const more = mk('button', 'btn ghost tiny', '+ Ajouter une réponse');
  more.type = 'button';
  more.onclick = () => addOpt(true);
  addOpt(); addOpt();
  const msg = mk('p', 'msg');
  const cancel = mk('button', 'btn ghost', 'Annuler');
  cancel.type = 'button';
  cancel.onclick = () => groupDialog.close();
  const send = mk('button', 'btn primary', 'Envoyer le sondage');
  send.type = 'button';
  send.onclick = () => {
    const question = q.value.trim();
    const list = [...opts.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
    if (!question) { setMsg(msg, 'Écris une question.'); q.focus(); return; }
    if (list.length < 2) { setMsg(msg, 'Il faut au moins 2 réponses.'); return; }
    if (new Set(list.map((o) => o.toLowerCase())).size !== list.length) { setMsg(msg, 'Deux réponses sont pareilles.'); return; }
    groupDialog.close();
    const poll = { q: question, opts: list };
    sendMessage(chatId, { poll, preview: { poll: { ...poll, votes: {} } } }).catch((err) => toast(friendlyError(err)));
  };
  openGroupDialog('Nouveau sondage', [mk('h3', '', 'Question'), q, mk('h3', '', 'Réponses'), opts, more, msg], [cancel, send]);
  setTimeout(() => q.focus(), 50);
}

function pollCard(m) {
  const p = m.poll;
  const box = mk('div', 'poll');
  box.append(mk('strong', 'poll-q', p.q));
  const votes = p.votes || {};
  const total = Object.keys(votes).length;
  const mine = votes[me.uid];
  const counts = p.opts.map((_, i) => Object.values(votes).filter((v) => v === i).length);
  p.opts.forEach((o, i) => {
    const b = mk('button', 'poll-opt');
    b.type = 'button';
    b.disabled = !!m.pending;
    b.setAttribute('aria-pressed', String(mine === i));
    const pct = total ? Math.round((counts[i] / total) * 100) : 0;
    const bar = mk('span', 'poll-bar');
    bar.style.width = pct + '%';
    const who = Object.entries(votes).filter(([, v]) => v === i).map(([u]) => (u === me.uid ? 'toi' : nameOfUid(u)));
    if (who.length) b.title = who.join(', ');
    b.append(bar, mk('span', 'poll-label', o), mk('span', 'poll-count', counts[i] ? `${counts[i]}` : ''));
    b.onclick = async (e) => {
      e.stopPropagation();
      try { await api.call('vote', { chatId: openChatId, msgId: m.id, opt: mine === i ? null : i }); }
      catch (err) { toast(friendlyError(err)); }
    };
    box.append(b);
  });
  box.append(mk('small', 'poll-total', total ? `${total} vote${total > 1 ? 's' : ''}` : 'Pas encore de vote'));
  return box;
}

// ---------- @mentions ----------
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function textMentionsMe(text) {
  if (!text || !me || !text.includes('@')) return false;
  return new RegExp(`@${escapeRe(me.username)}(?![A-Za-z0-9_])`, 'i').test(text) || /@(tous|all|everyone)(?![A-Za-z0-9_])/i.test(text);
}
function mentionsMe(m) {
  if (m.from === me.uid || m.deleted) return false;
  return isGroup(chats.find((x) => x.id === openChatId)) && textMentionsMe(m.text);
}
// Le texte d'un message : liens cliquables, @pseudos mis en valeur, et la mise en forme
// *gras*  _italique_  ~barré~  `code`
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
function richText(text) {
  const frag = document.createDocumentFragment();
  if (!text) return frag;
  const c = chats.find((x) => x.id === openChatId);
  const names = isGroup(c) && text.includes('@') ? new Set(Object.values(c.names || {}).map((n) => n.toLowerCase())) : null;
  let last = 0;
  for (const mm of text.matchAll(URL_RE)) {
    // (la ponctuation collée à la fin ne fait pas partie du lien)
    const url = mm[0].replace(/[.,!?;:'»)\]}]+$/, '');
    if (!url || /^www\.?$/i.test(url)) continue;
    addMentions(frag, text.slice(last, mm.index), names);
    const a = mk('a', 'msg-link', url);
    a.href = /^www\./i.test(url) ? 'https://' + url : url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    frag.append(a);
    last = mm.index + url.length;
  }
  addMentions(frag, text.slice(last), names);
  return frag;
}
function addMentions(parent, text, names) {
  if (!names || !text.includes('@')) { addFormatting(parent, text); return; }
  let last = 0;
  for (const mm of text.matchAll(/@([A-Za-z0-9_.]{3,20})/g)) {
    const name = mm[1].replace(/\.+$/, '');
    const lower = name.toLowerCase();
    if (!names.has(lower) && !['tous', 'all', 'everyone'].includes(lower)) continue;
    addFormatting(parent, text.slice(last, mm.index));
    parent.append(mk('span', 'mention' + (lower === me.username.toLowerCase() || ['tous', 'all', 'everyone'].includes(lower) ? ' me' : ''), '@' + name));
    last = mm.index + 1 + name.length;
  }
  addFormatting(parent, text.slice(last));
}
const FORMAT_RE = /(^|[\s([{«"'])([*_~`])(?=[^\s*_~`])([^\n]*?[^\s])\2(?=$|[\s)\]}.,!?;:»"'])/g;
const FORMAT_TAGS = { '*': 'strong', _: 'em', '~': 's', '`': 'code' };
function addFormatting(parent, text) {
  if (!text) return;
  if (!/[*_~`]/.test(text)) { parent.append(text); return; }
  let last = 0;
  for (const mm of text.matchAll(FORMAT_RE)) {
    const start = mm.index + mm[1].length;
    parent.append(text.slice(last, start));
    parent.append(mk(FORMAT_TAGS[mm[2]], 'fmt', mm[3]));
    last = start + mm[3].length + 2;
  }
  parent.append(text.slice(last));
}

let mentionList = [];
let mentionPick = 0;
function closeMentions() {
  $('mentionBox').hidden = true;
  mentionList = [];
}
function paintMentions() {
  const c = chats.find((x) => x.id === openChatId);
  if (!isGroup(c)) { closeMentions(); return; }
  const before = textarea.value.slice(0, textarea.selectionStart);
  const mm = before.match(/(^|\s)@([A-Za-z0-9_.]{0,20})$/);
  if (!mm) { closeMentions(); return; }
  const q = mm[2].toLowerCase();
  const names = c.members.filter((u) => u !== me.uid).map((u) => ({ uid: u, name: c.names?.[u] || userName(u) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  names.push({ uid: null, name: 'tous' });
  mentionList = names.filter((n) => n.name.toLowerCase().startsWith(q)).slice(0, 6);
  if (!mentionList.length) { closeMentions(); return; }
  mentionPick = Math.min(mentionPick, mentionList.length - 1);
  const box = $('mentionBox');
  box.replaceChildren();
  mentionList.forEach((n, i) => {
    const b = mk('button', 'mention-opt');
    b.type = 'button';
    b.setAttribute('aria-selected', String(i === mentionPick));
    const av = mk('span', 'avatar small');
    if (n.uid) paintAvatar(av, n.name, n.uid); else { av.textContent = '@'; }
    b.append(av, mk('span', '', n.uid ? n.name : 'tous (tout le groupe)'));
    b.onpointerdown = (e) => e.preventDefault(); // garder le clavier ouvert
    b.onclick = () => insertMention(n.name);
    box.append(b);
  });
  box.hidden = false;
}
function insertMention(name) {
  const pos = textarea.selectionStart;
  const before = textarea.value.slice(0, pos).replace(/@([A-Za-z0-9_.]{0,20})$/, `@${name} `);
  textarea.value = before + textarea.value.slice(pos);
  textarea.setSelectionRange(before.length, before.length);
  textarea.focus();
  closeMentions();
  autoGrow();
  paintComposer();
}
function mentionKey(e) {
  if ($('mentionBox').hidden || !mentionList.length) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    mentionPick = (mentionPick + (e.key === 'ArrowDown' ? 1 : -1) + mentionList.length) % mentionList.length;
    paintMentions();
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    insertMention(mentionList[mentionPick].name);
    return true;
  }
  return false;
}

// ---------- Mon humeur ----------
const MOODS = ['🎮 en game', '📚 en cours', '📖 je révise', '😴 je dors', '🎧 musique', '⚽ au sport', '🍕 je mange', '🚗 en route'];
{
  const chips = $('statusChips');
  for (const t of MOODS) {
    const b = mk('button', 'chip', t);
    b.type = 'button';
    b.onclick = () => saveStatus(t);
    chips.append(b);
  }
  const clear = mk('button', 'chip ghost', 'Effacer');
  clear.type = 'button';
  clear.onclick = () => saveStatus('');
  chips.append(clear);
  $('statusSave').addEventListener('click', () => saveStatus($('statusInput').value));
  $('statusInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveStatus($('statusInput').value); } });
  $('settingsBtn').addEventListener('click', () => { $('statusInput').value = me?.status || ''; });
}
async function saveStatus(text) {
  try {
    const r = await api.call('setStatus', { status: text });
    me.status = r?.status ?? text.trim();
    $('statusInput').value = me.status;
    setOffline(isOffline);
    toast(me.status ? `Humeur : ${me.status}` : 'Humeur effacée');
  } catch (err) {
    toast(friendlyError(err));
  }
}

// ---------- Appels audio et vidéo (WebRTC, de navigateur à navigateur) ----------
const ICE_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
// Le serveur donne aussi un relais (TURN) : sans lui, le son et l'image ne passent pas
// quand les deux ne sont pas sur le même réseau (4G, box…). Gardé 6 h dans la page.
let iceCache = null; // { at, servers }
async function loadIceServers() {
  if (iceCache && Date.now() - iceCache.at < 6 * 3600e3) return iceCache.servers;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch('/api/turn', { credentials: 'same-origin', signal: ctrl.signal });
    clearTimeout(t);
    const d = await r.json();
    if (!r.ok || !Array.isArray(d.iceServers) || !d.iceServers.length) throw new Error('turn');
    iceCache = { at: Date.now(), servers: d.iceServers };
    return d.iceServers;
  } catch (err) {
    console.warn('ice servers', err);
    return ICE_SERVERS;
  }
}
// Faire jouer le son et l'image de l'autre. Si le navigateur refuse (pas de clic récent),
// on demande de toucher l'écran une fois.
function playRemote(el) {
  const p = el.play?.();
  if (!p?.catch) return;
  p.catch((err) => {
    if (err?.name !== 'NotAllowedError' || !call) return;
    toast('Touche l’écran pour entendre ton ami 🔊');
    const go = () => { removeEventListener('pointerdown', go, true); el.play?.().catch(() => {}); };
    addEventListener('pointerdown', go, true);
  });
}
const RING_EVERY = 4000;
const RING_FOR = 45000;
const NET_FAIL = 'Connexion impossible : le réseau bloque peut-être les appels (essaie en Wi-Fi ou en 4G).';
// Un appel = une connexion par personne (une seule à deux, plusieurs en groupe)
// call : { id, chatId, group, peer, video, role, state, local, peers: Map(uid → P), timers… }
// P : { uid, pc, offerer, state, pendingIce, stream, screen, sharing, cam, tile… }
let call = null;
const endedCalls = new Set();
const canShareScreen = !!navigator.mediaDevices?.getDisplayMedia;
const callScreen = $('callScreen');
let gcalls = {}; // appels de groupe en cours : chatId → { callId, members: [{ uid, video }] }

function callSignal(kind, data = null, c = call) {
  if (!c) return Promise.resolve();
  return api.call('call', { chatId: c.chatId, kind, data, callId: c.id });
}
// Un message pour une personne de l'appel (à deux : pour l'autre)
function signal(c, P, kind, data = null) {
  if (!c.group) return callSignal(kind, data, c);
  return api.call('gcall', { chatId: c.chatId, kind, data, callId: c.id, to: P.uid });
}
function signalAll(c, kind, data = null) {
  if (!c.group) { callSignal(kind, data, c).catch(() => {}); return; }
  for (const P of c.peers.values()) signal(c, P, kind, data).catch(() => {});
}
function newCall(fields) {
  return { peers: new Map(), earlyIce: new Map(), pendingIce: [], ice: loadIceServers(), ...fields };
}

function paintCall() {
  paintGcallBar();
  if (!call) {
    callScreen.hidden = true;
    callScreen.classList.remove('sharing', 'mini', 'group', 'waiting');
    $('sharePill').hidden = true;
    $('soundPill').hidden = true;
    $('soundMenu').hidden = true;
    $('soundPills').replaceChildren();
    $('callGrid').replaceChildren();
    document.body.classList.remove('in-call');
    return;
  }
  const chat = chats.find((x) => x.id === call.chatId);
  const name = call.group ? (chat ? chatTitle(chat) : 'Groupe') : userName(call.peer);
  callScreen.hidden = false;
  // Réduit en vignette : on voit la conversation et on peut écrire, l'appel continue
  if (call.state === 'incoming') call.mini = false;
  callScreen.classList.toggle('mini', !!call.mini);
  callScreen.classList.toggle('group', !!call.group);
  callScreen.classList.toggle('waiting', !!call.group && call.state !== 'incoming' && !call.peers.size);
  callScreen.title = call.mini ? 'Revenir à l’appel' : '';
  document.body.classList.toggle('in-call', !call.mini);
  $('callChat').hidden = call.state === 'incoming' || !!call.mini;
  $('callChatBadge').hidden = !call.unread;
  $('callChatBadge').textContent = call.unread > 9 ? '9+' : String(call.unread || '');
  callScreen.classList.toggle('video', call.video);
  callScreen.classList.toggle('incoming', call.state === 'incoming');
  callScreen.classList.toggle('active', call.state === 'active');
  callScreen.classList.toggle('reconnecting', call.state === 'reconnecting');
  if (call.group && chat) paintChatAvatar($('callAvatar'), chat);
  else { paintAvatar($('callAvatar'), name, call.peer); $('callAvatar').classList.remove('group'); }
  $('callName').textContent = name;
  $('callAccept').hidden = call.state !== 'incoming';
  $('callAccept').title = call.group ? 'Rejoindre' : 'Décrocher';
  $('callAccept').setAttribute('aria-label', $('callAccept').title);
  $('callMute').hidden = call.state === 'incoming';
  $('callCam').hidden = call.state === 'incoming' || !call.video;
  const inCall = call.state === 'active' || call.state === 'reconnecting';
  $('callShare').hidden = !canShareScreen || !inCall;
  $('callShare').setAttribute('aria-pressed', String(!!call.sharing));
  $('callShare').title = call.sharing ? 'Arrêter le partage d’écran' : 'Partager mon écran';
  $('callShare').setAttribute('aria-label', $('callShare').title);
  $('sharePill').hidden = !call.sharing;
  $('callSound').hidden = !inCall;
  $('callSound').setAttribute('aria-pressed', String(!!call.sound));
  $('callSound').title = call.sound ? 'Arrêter le partage du son' : 'Partager un son';
  $('callSound').setAttribute('aria-label', $('callSound').title);
  if (!inCall || call.mini) $('soundMenu').hidden = true;
  paintSound();
  paintScreenShare();
  paintTiles();
  $('callHang').title = call.state === 'incoming' ? (call.group ? 'Ignorer' : 'Refuser') : (call.group ? 'Quitter l’appel' : 'Raccrocher');
  $('callHang').setAttribute('aria-label', $('callHang').title);
  paintCallState();
}
function paintCallState() {
  if (!call) return;
  let t = '';
  const n = call.group ? (gcalls[call.chatId]?.members.length || 0) : 0;
  if (call.state === 'calling') t = call.video ? 'Appel vidéo… ça sonne' : 'Appel… ça sonne';
  else if (call.state === 'incoming' && call.group) {
    t = `${userName(call.from)} lance un appel de groupe${call.video ? ' vidéo' : ''}${n > 1 ? ` · ${n} dans l’appel` : ''}`;
  } else if (call.state === 'incoming') t = call.video ? 'Appel vidéo entrant' : 'Appel audio entrant';
  else if (call.state === 'waiting') t = 'En attente des autres…';
  else if (call.state === 'connecting') t = 'Connexion…';
  else if (call.state === 'reconnecting') t = 'Reconnexion…';
  else if (call.state === 'active') {
    const s = Math.floor((Date.now() - call.started) / 1000);
    t = fmtDur(s);
    if (call.group) t += ` · ${call.peers.size + 1} personnes`;
  }
  $('callState').textContent = t;
}

// Appel de groupe : une case par personne (son image, ou sa photo si pas de caméra)
function paintTiles() {
  const grid = $('callGrid');
  if (!call?.group || call.state === 'incoming') { grid.replaceChildren(); return; }
  const ps = [...call.peers.values()];
  grid.dataset.n = String(ps.length);
  for (const P of ps) {
    if (!P.tile) {
      P.tile = mk('div', 'call-tile');
      P.video = document.createElement('video');
      P.video.autoplay = true;
      P.video.playsInline = true;
      P.av = mk('span', 'avatar');
      P.label = mk('span', 'call-tile-name');
      P.tile.append(P.video, P.av, P.label);
    }
    const name = userName(P.uid);
    paintAvatar(P.av, name, P.uid);
    P.label.textContent = P.state === 'active' ? name : `${name} · connexion…`;
    P.tile.classList.toggle('cam', !!P.stream?.getVideoTracks().length && P.cam !== false);
    if (P.stream && P.video.srcObject !== P.stream) { P.video.srcObject = P.stream; playRemote(P.video); }
    if (P.tile.parentNode !== grid) grid.append(P.tile);
  }
  const keep = new Set(ps.map((P) => P.tile));
  for (const el of [...grid.children]) if (!keep.has(el)) el.remove();
}

// Sonnerie (celui qu'on appelle) et tonalité (celui qui appelle)
function startTone(kind) {
  stopTone();
  const play = () => {
    const ctx = audio();
    if (kind === 'ring') navigator.vibrate?.([300, 200, 300]);
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const notes = kind === 'ring' ? [[660, 0], [880, 0.18], [660, 0.36], [880, 0.54]] : [[440, 0], [440, 0.45]];
    for (const [f, d] of notes) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(kind === 'ring' ? 0.15 : 0.06, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + (kind === 'ring' ? 0.16 : 0.4));
      o.connect(g).connect(ctx.destination);
      o.start(t + d);
      o.stop(t + d + 0.45);
    }
  };
  play();
  call.tone = setInterval(play, kind === 'ring' ? 2000 : 3000);
}
function stopTone() {
  if (call?.tone) { clearInterval(call.tone); call.tone = null; }
  navigator.vibrate?.(0);
}

async function getMedia(video) {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: video ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
  });
}
function mediaError(err) {
  console.warn('media', err);
  if (err?.name === 'NotAllowedError') return 'Autorise le micro (et la caméra) pour appeler.';
  if (err?.name === 'NotFoundError') return 'Pas de micro ou de caméra trouvé.';
  return 'Impossible d’utiliser le micro ou la caméra.';
}
// Micro + caméra ; pas de caméra ? on essaie au moins avec le micro
async function getMediaFor(c) {
  try {
    c.local = await getMedia(c.video);
  } catch (err) {
    if (c.video && err?.name !== 'NotAllowedError') {
      try { c.local = await getMedia(false); c.video = false; paintCall(); } catch {}
    }
    if (!c.local) throw err;
  }
}

// Une connexion directe avec une personne. offerer : c'est moi qui fais la première proposition.
function makePeer(c, uid, servers, offerer) {
  const pc = new RTCPeerConnection({ iceServers: servers || ICE_SERVERS });
  const P = { uid, pc, offerer, state: 'connecting', pendingIce: c.earlyIce.get(uid) || [], cam: true };
  c.earlyIce.delete(uid);
  c.peers.set(uid, P);
  if (c.group && c.tone) stopTone(); // quelqu'un arrive : fin de la tonalité d'attente
  const live = () => call === c && c.peers.get(uid) === P;
  for (const tr of c.local.getTracks()) pc.addTrack(tr, c.local);
  // En groupe, on peut recevoir l'image des autres même sans caméra
  if (c.group && !c.local.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });
  // Je partage déjà mon écran : le nouveau venu le reçoit aussi
  if (c.sharing && c.screenTrack) P.screenSender = pc.addTrack(c.screenTrack, c.screenStream);
  // Pareil pour le son que je partage
  if (c.sound?.track) P.soundSender = pc.addTrack(c.sound.track, c.sound.stream);
  pc.onicecandidate = (e) => { if (e.candidate && live()) signal(c, P, 'ice', e.candidate.toJSON()).catch(() => {}); };
  pc.ontrack = (e) => {
    if (!live()) return;
    const st = e.streams[0] || new MediaStream([e.track]);
    // Le premier flux reçu = micro (+ caméra). Un autre flux ensuite = son écran partagé
    // (image) ou le son qu'il partage (musique, onglet…).
    if (e.streams[0] && P.mainStream && st.id !== P.mainStream) {
      if (e.track.kind === 'audio') {
        P.soundStream = st;
        P.soundEl ||= new Audio();
        P.soundEl.autoplay = true;
        P.soundEl.muted = !!P.soundMuted;
        if (P.soundEl.srcObject !== st) P.soundEl.srcObject = st;
        playRemote(P.soundEl);
        return;
      }
      P.screen = st;
      paintScreenShare();
      return;
    }
    if (e.streams[0]) P.mainStream = st.id;
    P.stream = st;
    if (c.group) { paintTiles(); return; }
    const el = c.video ? $('remoteVideo') : $('remoteAudio');
    if (el.srcObject !== st) el.srcObject = st;
    playRemote(el);
  };
  // Renégociation (ex. : partage d'écran ajouté en cours d'appel), une fois l'appel établi
  pc.onnegotiationneeded = () => {
    if (!live() || !P.negotiated) return;
    sendOffer(c, P).catch((err) => console.warn('renegotiate', err));
  };
  const onState = () => {
    if (!live()) return;
    const s = pc.connectionState || pc.iceConnectionState;
    if (s === 'connected' || s === 'completed') {
      clearTimeout(P.lost);
      if (P.state !== 'active') { P.state = 'active'; peerStateChanged(c); }
    } else if (s === 'disconnected') {
      if (P.state === 'active') { P.state = 'reconnecting'; peerStateChanged(c); }
      clearTimeout(P.lost);
      P.lost = setTimeout(() => { if (live() && P.state === 'reconnecting') peerFailed(c, P, 'La connexion a été coupée.'); }, 15000);
    } else if (s === 'failed') {
      // Une seconde chance : celui qui a proposé relance la recherche de chemin (via le relais si besoin)
      if (!P.restarted && P.negotiated) {
        P.restarted = true;
        if (P.state === 'active') { P.state = 'reconnecting'; peerStateChanged(c); }
        if (P.offerer) {
          if (pc.restartIce) pc.restartIce(); // déclenche onnegotiationneeded -> nouvelle offre
          else sendOffer(c, P, { iceRestart: true }).catch((err) => console.warn('restart', err));
        }
        clearTimeout(P.lost);
        P.lost = setTimeout(() => { if (live() && P.state !== 'active') peerFailed(c, P, NET_FAIL); }, 15000);
        return;
      }
      peerFailed(c, P, NET_FAIL);
    }
  };
  pc.onconnectionstatechange = onState;
  pc.oniceconnectionstatechange = onState;
  // Si ça ne se connecte pas en 30 s, on abandonne
  P.connectTimer = setTimeout(() => { if (live() && P.state === 'connecting') peerFailed(c, P, 'Connexion impossible. Réessaie.'); }, 30000);
  if (!c.group) c.pc = pc;
  return P;
}
// L'état de l'appel suit celui des connexions
function peerStateChanged(c) {
  if (call !== c) return;
  const ps = [...c.peers.values()];
  const was = c.state;
  if (ps.some((p) => p.state === 'active')) c.state = 'active';
  else if (ps.some((p) => p.state === 'reconnecting')) c.state = 'reconnecting';
  else c.state = c.group && !ps.length ? 'waiting' : 'connecting';
  if (c.state === 'active' && !c.clock) {
    c.started ||= Date.now();
    c.clock = setInterval(paintCallState, 1000);
  }
  // Seul dans l'appel de groupe pendant 3 minutes : on le quitte
  if (c.group && c.joined && !ps.length) {
    c.alone ||= setTimeout(() => { if (call === c && !c.peers.size) hangUp('Personne d’autre dans l’appel : tu l’as quitté.'); }, 3 * 60e3);
  } else if (c.alone) { clearTimeout(c.alone); c.alone = null; }
  paintCall();
  // L'image est maintenant visible : on relance la lecture (certains navigateurs l'avaient mise en pause)
  if (!c.group && c.state === 'active' && was !== 'active') playRemote(c.video ? $('remoteVideo') : $('remoteAudio'));
}
function closePeer(c, P) {
  clearTimeout(P.lost);
  clearTimeout(P.connectTimer);
  clearTimeout(P.goneTimer);
  try { P.pc.close(); } catch {}
  if (P.video) P.video.srcObject = null;
  if (P.soundEl) { P.soundEl.pause(); P.soundEl.srcObject = null; }
  P.tile?.remove();
  if (c.peers.get(P.uid) === P) c.peers.delete(P.uid);
}
// À deux : l'appel s'arrête. En groupe : on perd juste cette personne.
function peerFailed(c, P, reason) {
  if (!c.group) { hangUp(reason); return; }
  closePeer(c, P);
  toast(`Connexion perdue avec ${userName(P.uid)}`);
  peerStateChanged(c);
}
async function sendOffer(c, P, opts) {
  const pc = P.pc;
  P.makingOffer = true;
  try {
    await pc.setLocalDescription(await pc.createOffer(opts));
  } finally {
    P.makingOffer = false;
  }
  if (call !== c || c.peers.get(P.uid) !== P) return;
  await signal(c, P, 'offer', { type: pc.localDescription.type, sdp: pc.localDescription.sdp });
}
async function flushIce(P) {
  if (!P?.pc?.remoteDescription) return;
  const list = P.pendingIce.splice(0);
  for (const cand of list) { try { await P.pc.addIceCandidate(cand); } catch (err) { console.warn('ice', err); } }
}
// Ce que le nouveau venu doit savoir : caméra coupée, écran partagé
function sendMyState(c, P) {
  if (!c.group) return;
  if (c.camOff) signal(c, P, 'media', { cam: false }).catch(() => {});
  if (c.sharing) signal(c, P, 'screen', { on: true }).catch(() => {});
  if (c.sound) signal(c, P, 'sound', { on: true, name: c.sound.name }).catch(() => {});
}
function showLocal() {
  const v = $('localVideo');
  v.srcObject = call?.video ? call.local : null;
  v.hidden = !call?.video;
}

// ---------- Appels de groupe ----------
// Je rejoins (ou je lance) l'appel du groupe, puis je me connecte à chacun de ceux qui y sont
async function joinGroupCall(c, rejoin = false) {
  let r;
  try {
    r = await api.call('gcall', { chatId: c.chatId, kind: 'join', callId: c.id, data: { video: c.video, rejoin } });
  } catch (err) {
    if (!rejoin) endCall(err?.code === 'call-full' ? 'L’appel est complet (8 personnes maximum).' : friendlyError(err));
    return;
  }
  if (call !== c) {
    api.call('gcall', { chatId: c.chatId, kind: 'leave', callId: r.callId }).catch(() => {});
    return;
  }
  c.id = r.callId;
  c.joined = true;
  gcalls[c.chatId] = { callId: r.callId, members: r.members, since: r.since };
  const others = r.members.filter((m) => m.uid !== me.uid);
  if (!others.length && !rejoin) startTone('back');
  for (const m of others) {
    if (c.peers.has(m.uid)) continue;
    const P = makePeer(c, m.uid, c.servers, true);
    sendOffer(c, P).then(() => sendMyState(c, P)).catch((err) => console.warn('offer', err));
  }
  peerStateChanged(c);
}
// Le serveur dit qui est dans l'appel d'un de mes groupes
function onGcall(ev) {
  const { chatId, callId, members = [], ring, left } = ev;
  if (members.length) gcalls[chatId] = { callId, members, since: ev.since };
  else delete gcalls[chatId];
  const c = call?.group && call.chatId === chatId ? call : null;
  if (c?.joined && c.id === callId) {
    for (const P of [...c.peers.values()]) {
      if (members.some((m) => m.uid === P.uid)) { clearTimeout(P.goneTimer); P.goneTimer = null; continue; }
      // Il a raccroché : on ferme tout de suite. Sinon (coupure du réseau), on lui laisse un peu de temps.
      if (left === P.uid || P.state !== 'active') {
        closePeer(c, P);
        if (left === P.uid) toast(`${userName(P.uid)} a quitté l’appel`);
      } else if (!P.goneTimer) {
        P.goneTimer = setTimeout(() => {
          if (call !== c || c.peers.get(P.uid) !== P || gcalls[chatId]?.members.some((m) => m.uid === P.uid)) return;
          closePeer(c, P);
          peerStateChanged(c);
        }, 10000);
      }
    }
    peerStateChanged(c);
  } else if (c?.state === 'incoming' && !members.length) {
    // Tout le monde a raccroché avant que je réponde
    endCall(`Appel de groupe manqué : ${chatTitle(chats.find((x) => x.id === chatId) || {})}`);
  } else if (c) paintCall();
  else paintGcallBar();
  if (!ring || ring.from === me?.uid || call || endedCalls.has(callId) || muted.includes(chatId)) return;
  const chat = chats.find((x) => x.id === chatId);
  if (!chat) return;
  // Quelqu'un lance un appel dans le groupe : ça sonne
  const me2 = newCall({ id: callId, chatId, group: true, from: ring.from, video: !!ring.video, role: 'callee', state: 'incoming' });
  call = me2;
  paintCall();
  startTone('ring');
  me2.giveUp = setTimeout(() => { if (call === me2 && me2.state === 'incoming') endCall(`Appel de groupe manqué : ${chatTitle(chat)}`); }, RING_FOR);
  if (document.visibilityState === 'visible' && !document.hasFocus()) {
    showNotif(`📞 ${userName(ring.from)} lance un appel de groupe`, chatTitle(chat), chatId);
  }
}
// Connexion au serveur revenue pendant un appel de groupe : on lui redit qu'on est dedans
function rejoinGroupCall() {
  if (call?.group && call.joined) joinGroupCall(call, true);
}

// Bandeau « Appel en cours · Rejoindre » en haut d'un groupe
const gcallBar = mk('div', 'gcall-bar');
gcallBar.hidden = true;
$('chatFlags').after(gcallBar);
function paintGcallBar() {
  const g = gcalls[openChatId];
  const c = chats.find((x) => x.id === openChatId);
  const inIt = call?.group && call.chatId === openChatId;
  gcallBar.hidden = !g || !c?.accepted || inIt;
  if (gcallBar.hidden) return;
  const n = g.members.length;
  const names = g.members.slice(0, 3).map((m) => userName(m.uid)).join(', ') + (n > 3 ? '…' : '');
  const txt = mk('span', 'gcall-text');
  txt.append(mk('strong', '', '📞 Appel de groupe en cours'), mk('span', '', `${names} · ${n} ${n > 1 ? 'personnes' : 'personne'}`));
  const join = mk('button', 'gcall-join', 'Rejoindre');
  join.type = 'button';
  join.onclick = () => startCall(g.members.some((m) => m.video));
  gcallBar.replaceChildren(txt, join);
}

async function startCall(video) {
  const c = chats.find((x) => x.id === openChatId);
  if (!c || !c.accepted || chatBlocked(c)) return;
  if (call?.group && call.chatId === c.id && call.state === 'incoming') { acceptCall(); return; }
  if (call) { toast('Tu es déjà en appel.'); return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { toast('Ce navigateur ne sait pas faire d’appels.'); return; }
  audio(); // le son de la tonalité (on a cliqué, c'est permis)
  if (isGroup(c)) {
    // On rejoint celui qui est en cours, sinon on en lance un (ça sonne chez les autres)
    const me2 = newCall({ id: gcalls[c.id]?.callId || newId(), chatId: c.id, group: true, video, role: 'caller', state: 'connecting' });
    call = me2;
    paintCall();
    try {
      await getMediaFor(me2);
    } catch (err) {
      endCall(mediaError(err));
      return;
    }
    if (call !== me2) { me2.local.getTracks().forEach((t) => t.stop()); return; }
    showLocal();
    me2.servers = await me2.ice;
    if (call !== me2) return;
    await joinGroupCall(me2);
    return;
  }
  const me2 = newCall({ id: newId(), chatId: c.id, peer: otherUid(c), video, role: 'caller', state: 'calling' });
  call = me2;
  paintCall();
  try {
    me2.local = await getMedia(video);
  } catch (err) {
    endCall(mediaError(err));
    return;
  }
  if (call !== me2) { me2.local.getTracks().forEach((t) => t.stop()); return; }
  showLocal();
  try {
    await callSignal('ring', { video }, me2);
  } catch (err) {
    endCall(friendlyError(err));
    return;
  }
  if (call !== me2) return;
  startTone('back');
  me2.ring = setInterval(() => callSignal('ring', { video, again: true }, me2).catch(() => {}), RING_EVERY);
  me2.giveUp = setTimeout(() => { if (call === me2 && me2.state === 'calling') hangUp('Pas de réponse.'); }, RING_FOR);
}
$('callBtn').addEventListener('click', () => startCall(false));
$('videoBtn').addEventListener('click', () => startCall(true));

async function acceptCall() {
  const me2 = call;
  if (!me2 || me2.state !== 'incoming') return;
  stopTone();
  clearTimeout(me2.giveUp);
  me2.state = 'connecting';
  paintCall();
  try {
    await getMediaFor(me2);
  } catch (err) {
    if (me2.group) api.call('gcall', { chatId: me2.chatId, kind: 'decline', callId: me2.id }).catch(() => {});
    else callSignal('reject', null, me2).catch(() => {});
    endCall(mediaError(err));
    return;
  }
  if (call !== me2) { me2.local.getTracks().forEach((t) => t.stop()); return; }
  showLocal();
  const servers = await me2.ice;
  if (call !== me2) return;
  if (me2.group) {
    me2.servers = servers;
    await joinGroupCall(me2);
    return;
  }
  makePeer(me2, me2.peer, servers, false);
  callSignal('accept', null, me2).catch((err) => endCall(friendlyError(err)));
}
$('callAccept').addEventListener('click', acceptCall);

function hangUp(reason = null) {
  const c = call;
  if (!c) return;
  if (c.group) {
    if (c.joined) api.call('gcall', { chatId: c.chatId, kind: 'leave', callId: c.id }).catch(() => {});
    else if (c.state === 'incoming') api.call('gcall', { chatId: c.chatId, kind: 'decline', callId: c.id }).catch(() => {});
  } else if (c.state === 'incoming') callSignal('reject', null, c).catch(() => {});
  else callSignal('hangup', null, c).catch(() => {});
  endCall(reason);
}
$('callHang').addEventListener('click', () => hangUp());

function endCall(reason = null, { silent = false } = {}) {
  const c = call;
  if (!c) return;
  stopTone();
  for (const t of ['ring', 'clock']) clearInterval(c[t]);
  for (const t of ['giveUp', 'alone']) clearTimeout(c[t]);
  for (const P of [...c.peers.values()]) closePeer(c, P);
  c.local?.getTracks().forEach((t) => t.stop());
  c.screenTrack?.stop();
  stopSoundSource(c);
  $('screenVideo').srcObject = null;
  $('remoteVideo').srcObject = null;
  $('remoteAudio').srcObject = null;
  $('localVideo').srcObject = null;
  $('localVideo').classList.remove('off');
  endedCalls.add(c.id);
  call = null;
  paintCall();
  $('callMute').setAttribute('aria-pressed', 'false');
  $('callCam').setAttribute('aria-pressed', 'false');
  if (reason && !silent) toast(reason);
}

$('callMute').addEventListener('click', () => {
  if (!call?.local) return;
  const off = $('callMute').getAttribute('aria-pressed') !== 'true';
  call.local.getAudioTracks().forEach((t) => { t.enabled = !off; });
  $('callMute').setAttribute('aria-pressed', String(off));
  $('callMute').title = off ? 'Réactiver le micro' : 'Couper le micro';
});
$('callCam').addEventListener('click', () => {
  if (!call?.local) return;
  const off = $('callCam').getAttribute('aria-pressed') !== 'true';
  call.local.getVideoTracks().forEach((t) => { t.enabled = !off; });
  call.camOff = off;
  $('callCam').setAttribute('aria-pressed', String(off));
  $('callCam').title = off ? 'Réactiver la caméra' : 'Couper la caméra';
  $('localVideo').classList.toggle('off', off);
  if (call.group) signalAll(call, 'media', { cam: !off }); // les autres voient ma photo à la place
});

// ---------- Partage d'écran pendant un appel ----------
// L'écran part comme une piste vidéo en plus (la caméra continue). Au premier partage on
// renégocie la connexion ; les fois suivantes on réutilise la même piste (replaceTrack).
function paintScreenShare() {
  const v = $('screenVideo');
  const sharer = call ? [...call.peers.values()].find((P) => P.sharing && P.screen) : null;
  const st = sharer?.screen || null;
  if (v.srcObject !== st) v.srcObject = st || null;
  callScreen.classList.toggle('sharing', !!st);
}

async function startShare() {
  const c = call;
  if (!c?.peers.size || c.sharing || !(c.state === 'active' || c.state === 'reconnecting')) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  } catch (err) {
    // Fenêtre de choix fermée : rien à dire
    if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
      console.warn('share', err);
      toast('Impossible de partager l’écran.');
    }
    return;
  }
  const track = stream.getVideoTracks()[0];
  if (call !== c || !track || c.sharing) { stream.getTracks().forEach((t) => t.stop()); return; }
  if ('contentHint' in track) track.contentHint = 'detail'; // du texte net plutôt que de la fluidité
  // Bouton « Arrêter le partage » du navigateur
  track.addEventListener('ended', () => { if (call === c && c.screenTrack === track) stopShare(); });
  let sent = 0;
  for (const P of c.peers.values()) {
    try {
      if (P.screenSender) await P.screenSender.replaceTrack(track);
      else P.screenSender = P.pc.addTrack(track, stream); // déclenche la renégociation
      sent++;
    } catch (err) {
      console.warn('share', err);
    }
  }
  if (!sent || call !== c) {
    track.stop();
    toast('Impossible de partager l’écran.');
    return;
  }
  c.screenTrack = track;
  c.screenStream = stream;
  c.sharing = true;
  signalAll(c, 'screen', { on: true });
  paintCall();
}

function stopShare() {
  const c = call;
  if (!c?.sharing) return;
  c.sharing = false;
  c.screenTrack?.stop();
  c.screenTrack = null;
  for (const P of c.peers.values()) P.screenSender?.replaceTrack(null).catch(() => {});
  signalAll(c, 'screen', { on: false });
  paintCall();
}

// ---------- Partage de son pendant un appel ----------
// Un fichier audio (musique, vocal…) ou le son d'un onglet / de l'ordi part comme une piste
// audio en plus du micro. Comme pour l'écran : la première fois on renégocie, ensuite replaceTrack.
// Le son d'un onglet : seulement Chrome / Edge sur ordinateur (les autres ne le donnent pas).
const canShareTabSound = canShareScreen && !!navigator.userAgentData && !navigator.userAgentData.mobile;

// Les bulles : « 🎵 ma musique · Pause · Arrêter » pour moi, « 🎵 Léa partage… · Couper » pour les autres
function paintSound() {
  const s = call?.sound;
  $('soundPill').hidden = !s;
  if (s) {
    $('soundPillName').textContent = `🎵 ${s.name}`;
    $('soundPillPause').hidden = s.kind !== 'file';
    $('soundPillPause').textContent = s.el?.paused ? 'Reprendre' : 'Pause';
  }
  const box = $('soundPills');
  const list = call ? [...call.peers.values()].filter((P) => P.soundOn) : [];
  box.replaceChildren(...list.map((P) => {
    const pill = mk('div', `share-pill sound${P.soundMuted ? ' off' : ''}`);
    const label = mk('span', 'sound-name', `🎵 ${userName(P.uid)}${P.soundName ? ` : ${P.soundName}` : ' partage un son'}`);
    const b = mk('button', '', P.soundMuted ? 'Écouter' : 'Couper');
    b.type = 'button';
    b.title = P.soundMuted ? 'Réécouter son son' : 'Ne plus entendre son son (pour toi seulement)';
    b.onclick = () => {
      P.soundMuted = !P.soundMuted;
      if (P.soundEl) { P.soundEl.muted = P.soundMuted; if (!P.soundMuted) playRemote(P.soundEl); }
      paintSound();
    };
    pill.append(label, b);
    return pill;
  }));
}

// Envoie la piste à tout le monde dans l'appel
async function sendSound(c, track, stream, kind, name, extra = {}) {
  let sent = 0;
  for (const P of c.peers.values()) {
    try {
      if (P.soundSender) await P.soundSender.replaceTrack(track);
      else P.soundSender = P.pc.addTrack(track, stream); // déclenche la renégociation
      sent++;
    } catch (err) {
      console.warn('sound', err);
    }
  }
  if (!sent || call !== c) return false;
  c.sound = { kind, name, track, stream, ...extra };
  signalAll(c, 'sound', { on: true, name });
  paintCall();
  return true;
}

// Ferme ce qui produit le son chez moi (fichier en lecture, capture de l'onglet)
function stopSoundSource(c) {
  const s = c?.sound;
  if (!s) return;
  c.sound = null;
  s.track?.stop();
  s.stream?.getTracks().forEach((t) => t.stop());
  if (s.el) { s.el.pause(); s.el.removeAttribute('src'); s.el.load(); }
  try { s.nodes?.forEach((n) => n.disconnect()); } catch {}
  if (s.url) URL.revokeObjectURL(s.url);
}

function stopSound() {
  const c = call;
  if (!c?.sound) return;
  stopSoundSource(c);
  for (const P of c.peers.values()) P.soundSender?.replaceTrack(null).catch(() => {});
  signalAll(c, 'sound', { on: false });
  paintCall();
}

function soundReady(c) {
  return c?.peers.size && !c.sound && (c.state === 'active' || c.state === 'reconnecting');
}

// Un fichier audio de l'appareil : je l'entends aussi (moins fort), les autres le reçoivent
async function startSoundFile(file) {
  const c = call;
  if (!soundReady(c) || !file) return;
  if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|weba|webm)$/i.test(file.name)) {
    toast('Choisis un fichier audio (mp3, m4a, wav…).');
    return;
  }
  const ctx = audio();
  if (!ctx?.createMediaStreamDestination) { toast('Ce navigateur ne sait pas partager un son.'); return; }
  const url = URL.createObjectURL(file);
  const el = new Audio();
  el.src = url;
  let nodes;
  let dest;
  try {
    const src = ctx.createMediaElementSource(el);
    dest = ctx.createMediaStreamDestination();
    const mine = ctx.createGain();
    mine.gain.value = 0.5; // un peu moins fort chez moi, pour ne pas couvrir les voix
    src.connect(dest);
    src.connect(mine).connect(ctx.destination);
    nodes = [src, mine];
    await el.play();
  } catch (err) {
    console.warn('sound', err);
    el.pause();
    URL.revokeObjectURL(url);
    toast('Impossible de lire ce fichier audio.');
    return;
  }
  const track = dest.stream.getAudioTracks()[0];
  const name = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 80) || 'Fichier audio';
  if (call !== c || c.sound || !(await sendSound(c, track, dest.stream, 'file', name, { el, nodes, url }))) {
    el.pause();
    nodes.forEach((n) => n.disconnect());
    URL.revokeObjectURL(url);
    if (call === c && !c.sound) toast('Impossible de partager le son.');
    return;
  }
  el.addEventListener('ended', () => { if (call === c && c.sound?.el === el) stopSound(); });
  el.addEventListener('pause', paintSound);
  el.addEventListener('play', paintSound);
}

// Le son d'un onglet (YouTube, Spotify web…) ou de tout l'ordi
async function startSoundTab() {
  const c = call;
  if (!soundReady(c)) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true, // obligatoire pour le navigateur, on ne garde que le son
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
    });
  } catch (err) {
    if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
      console.warn('sound', err);
      toast('Impossible de partager le son.');
    }
    return;
  }
  const track = stream.getAudioTracks()[0];
  stream.getVideoTracks().forEach((t) => t.stop());
  if (!track) {
    toast('Pas de son : coche « Partager l’audio » dans la fenêtre du navigateur.');
    return;
  }
  if (call !== c || c.sound) { track.stop(); return; }
  const audioOnly = new MediaStream([track]);
  const name = (track.label && !/^(system|tab|screen)/i.test(track.label) ? track.label : 'Son de l’ordi').slice(0, 80);
  if (!(await sendSound(c, track, audioOnly, 'tab', name))) {
    track.stop();
    if (call === c) toast('Impossible de partager le son.');
    return;
  }
  // Bouton « Arrêter le partage » du navigateur
  track.addEventListener('ended', () => { if (call === c && c.sound?.track === track) stopSound(); });
}

$('callSound').addEventListener('click', () => {
  if (!call) return;
  if (call.sound) { stopSound(); return; }
  if (!canShareTabSound) { $('soundFile').click(); return; }
  $('soundMenu').hidden = !$('soundMenu').hidden;
});
$('soundFromFile').addEventListener('click', () => { $('soundMenu').hidden = true; $('soundFile').click(); });
$('soundFromTab').addEventListener('click', () => { $('soundMenu').hidden = true; startSoundTab(); });
$('soundFile').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  startSoundFile(f);
});
$('soundPillStop').addEventListener('click', stopSound);
$('soundPillPause').addEventListener('click', () => {
  const el = call?.sound?.el;
  if (!el) return;
  if (el.paused) el.play().catch(() => {});
  else el.pause();
});
// Un clic ailleurs ferme le petit menu
document.addEventListener('pointerdown', (e) => {
  if (!$('soundMenu').hidden && !e.target.closest('#soundMenu, #callSound')) $('soundMenu').hidden = true;
}, true);

// ---------- Écrire pendant un appel ----------
// L'appel se réduit en vignette au-dessus de la conversation ; un appui dessus le rouvre.
function minimizeCall() {
  if (!call || call.state === 'incoming') return;
  call.mini = true;
  call.unread = 0;
  if (openChatId !== call.chatId) openChat(call.chatId);
  paintCall();
  if (matchMedia('(min-width: 761px)').matches) $('sendForm').text.focus();
}
function expandCall() {
  if (!call?.mini) return;
  call.mini = false;
  paintCall();
}
$('callChat').addEventListener('click', minimizeCall);
callScreen.addEventListener('click', (e) => {
  if (!call?.mini || e.target.closest('button')) return;
  expandCall();
});
// Un message de l'ami arrive pendant l'appel en plein écran : petit compteur sur le bouton
function noteCallMsg(chatId, m) {
  if (!call || call.mini || chatId !== call.chatId || m.from === me?.uid) return;
  call.unread = (call.unread || 0) + 1;
  paintCall();
}

$('callShare').addEventListener('click', () => (call?.sharing ? stopShare() : startShare()));
$('sharePillStop').addEventListener('click', stopShare);
// Double-clic sur l'écran partagé : plein écran
$('screenVideo').addEventListener('dblclick', (e) => {
  const v = e.currentTarget;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  else v.requestFullscreen?.().catch(() => {});
});

// Ce que l'autre navigateur nous envoie (via le serveur)
async function onCallSignal(ev) {
  const { chatId, from, kind, data, callId } = ev;
  const mine = call && call.id === callId && call.chatId === chatId && !!call.group === !!ev.group ? call : null;
  let P = mine ? mine.peers.get(from) : null;
  try {
    switch (kind) {
      case 'ring': {
        if (mine || endedCalls.has(callId)) return; // ça sonne encore : on le sait déjà
        if (call) { api.call('call', { chatId, kind: 'busy', callId }).catch(() => {}); return; }
        const c = chats.find((x) => x.id === chatId);
        if (!c || from === me.uid) return;
        call = newCall({ id: callId, chatId, peer: from, video: !!data?.video, role: 'callee', state: 'incoming' });
        paintCall();
        startTone('ring');
        const me2 = call;
        // L'autre arrête de faire sonner au bout de 45 s : on arrête aussi
        me2.giveUp = setTimeout(() => { if (call === me2 && me2.state === 'incoming') endCall(`Appel manqué de ${userName(from)}`); }, RING_FOR + 8000);
        if (document.visibilityState === 'visible' && !document.hasFocus()) {
          showNotif(`📞 ${userName(from)} t’appelle`, me2.video ? 'Appel vidéo' : 'Appel audio', chatId);
        }
        break;
      }
      case 'accept': {
        if (!mine || mine.group || mine.role !== 'caller' || mine.state !== 'calling') return;
        stopTone();
        clearInterval(mine.ring);
        clearTimeout(mine.giveUp);
        mine.state = 'connecting';
        paintCall();
        const servers = await mine.ice;
        if (call !== mine) return;
        await sendOffer(mine, makePeer(mine, mine.peer, servers, true));
        break;
      }
      case 'offer': {
        if (!mine) return;
        // En groupe : quelqu'un qui vient d'arriver se connecte à moi
        if (!P && mine.group && mine.joined && mine.local) {
          P = makePeer(mine, from, mine.servers, false);
          peerStateChanged(mine);
        }
        if (!P) return;
        // Les deux côtés peuvent proposer (partage d'écran). Si les deux le font en même temps,
        // celui qui a fait la première proposition garde la sienne et l'autre cède.
        const pc = P.pc;
        const collision = P.makingOffer || pc.signalingState !== 'stable';
        if (collision && P.offerer) return;
        const first = !P.negotiated;
        await pc.setRemoteDescription(data);
        await flushIce(P);
        await pc.setLocalDescription(await pc.createAnswer());
        P.negotiated = true;
        if (call !== mine || mine.peers.get(from) !== P) return;
        await signal(mine, P, 'answer', { type: pc.localDescription.type, sdp: pc.localDescription.sdp });
        if (first) sendMyState(mine, P);
        break;
      }
      case 'answer': {
        if (!P || P.pc.signalingState !== 'have-local-offer') return;
        await P.pc.setRemoteDescription(data);
        P.negotiated = true;
        await flushIce(P);
        break;
      }
      case 'screen': {
        if (!P) return;
        P.sharing = !!data?.on;
        paintScreenShare();
        if (P.sharing) toast(`${userName(from)} partage son écran`);
        break;
      }
      case 'sound': {
        if (!P) return;
        const was = P.soundOn;
        P.soundOn = !!data?.on;
        P.soundName = data?.name || '';
        if (P.soundOn && !was) {
          P.soundMuted = false;
          if (P.soundEl) { P.soundEl.muted = false; playRemote(P.soundEl); }
          toast(`🎵 ${userName(from)} partage un son`);
        }
        paintSound();
        break;
      }
      case 'media': {
        if (!P) return;
        P.cam = !!data?.cam;
        paintTiles();
        break;
      }
      case 'ice': {
        if (!mine || !data) return;
        if (P?.pc.remoteDescription) await P.pc.addIceCandidate(data).catch((err) => console.warn('ice', err));
        else if (P) P.pendingIce.push(data);
        else {
          // La connexion avec lui n'existe pas encore : on garde pour plus tard
          const list = mine.earlyIce.get(from) || [];
          if (list.length < 50) list.push(data);
          mine.earlyIce.set(from, list);
        }
        break;
      }
      case 'hangup':
        if (mine) endCall(mine.state === 'incoming' ? `Appel manqué de ${userName(from)}` : 'Appel terminé.');
        else endedCalls.add(callId);
        break;
      case 'reject':
        if (mine && !mine.group && mine.role === 'caller') endCall(`${userName(mine.peer)} a refusé l’appel.`);
        break;
      case 'busy':
        if (mine && !mine.group && mine.role === 'caller') endCall(`${userName(mine.peer)} est déjà en appel.`);
        break;
      case 'answered-elsewhere':
        // J'ai décroché (ou refusé) sur un autre appareil
        if (mine && mine.state === 'incoming') endCall(null, { silent: true });
        else if (!mine) endedCalls.add(callId);
        break;
      case 'replaced':
        // J'ai rejoint le même appel de groupe sur un autre appareil
        if (mine) { mine.joined = false; endCall('Tu as rejoint l’appel sur un autre appareil.'); }
        break;
    }
  } catch (err) {
    console.error('call', kind, err);
    if (!mine || call !== mine) return;
    if (mine.group && P) peerFailed(mine, P, NET_FAIL);
    else if (!mine.group) hangUp('L’appel a échoué. Réessaie.');
  }
}
// On ferme la page pendant un appel : on raccroche proprement
addEventListener('pagehide', () => { if (call) hangUp(); });

// =====================================================================
// Nouveautés : brouillons, non lus, archives, favoris ⭐, message épinglé,
// profil et surnoms, mini-jeux, messages programmés, raccourcis clavier
// =====================================================================

// ---------- Brouillons (gardés dans ce navigateur) ----------
const draftKey = (chatId) => `papote_draft_${me?.uid}_${chatId}`;
function draftOf(chatId) {
  if (!me || !chatId) return '';
  try { return localStorage.getItem(draftKey(chatId)) || ''; } catch { return ''; }
}
function saveDraft(chatId) {
  if (!me || !chatId) return;
  clearTimeout(draftTimer);
  const text = textarea.value;
  try {
    if (text.trim()) localStorage.setItem(draftKey(chatId), text.slice(0, 10000));
    else localStorage.removeItem(draftKey(chatId));
  } catch {}
}
let draftTimer = null;
function saveDraftSoon() {
  const chatId = openChatId;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { if (openChatId === chatId && !editingId) saveDraft(chatId); }, 400);
}
function clearDraft(chatId) {
  clearTimeout(draftTimer);
  try { localStorage.removeItem(draftKey(chatId)); } catch {}
}
// Fermer l'onglet n'efface pas ce qu'on était en train d'écrire
addEventListener('pagehide', () => { if (openChatId && !editingId) saveDraft(openChatId); });

// ---------- Non lus ----------
// "Marquer comme non lu" : seulement pour moi, dans ce navigateur
const manualKey = () => `papote_unread_${me?.uid}`;
function manualUnread() {
  try { const l = JSON.parse(localStorage.getItem(manualKey()) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
}
function setManualUnread(chatId, on) {
  if (!me) return;
  const list = manualUnread().filter((id) => id !== chatId);
  if (on) list.push(chatId);
  try { localStorage.setItem(manualKey(), JSON.stringify(list)); } catch {}
  if (on) renderLists();
}
function isUnread(c) {
  if (c.id === openChatId) return false;
  if (manualUnread().includes(c.id)) return true;
  return !!(c.lastFrom && c.lastFrom !== me.uid && toDate(c.lastAt).getTime() > lastRead(c.id));
}
// Combien de messages pas lus (le serveur compte jusqu'à 100)
function unreadCount(c) {
  if (c.id === openChatId || !isUnread(c)) return 0;
  return c.unread?.[me.uid] || 0;
}

// ---------- Conversations archivées ----------
function isArchived(chatId) { return archived.includes(chatId); }
async function setArchived(chatId, on) {
  try {
    const r = await api.call('archive', { chatId, archived: on });
    archived = r?.archived || archived;
    renderLists();
    paintChatFlags();
    toast(on ? 'Conversation archivée 🗄️' : 'Conversation désarchivée');
  } catch (err) {
    toast(friendlyError(err));
  }
}
function archiveRow(list) {
  const li = mk('li', 'friend archive-row');
  li.tabIndex = 0;
  const ico = mk('span', 'avatar archive-ico');
  ico.innerHTML = ICONS.archive;
  const info = mk('div', 'info');
  const n = mk('div', 'name');
  n.append(mk('span', 'nm', `Archivées (${list.length})`));
  info.append(n, mk('div', 'preview', showArchived ? 'Touche pour les cacher' : 'Touche pour les voir'));
  li.append(ico, info);
  const unread = list.filter(isUnread).length;
  if (unread) li.append(mk('span', 'dot count quiet', String(unread)));
  li.setAttribute('aria-expanded', String(showArchived));
  const toggle = () => { showArchived = !showArchived; renderLists(); };
  li.onclick = toggle;
  li.onkeydown = (e) => { if (e.key === 'Enter') toggle(); };
  return li;
}

// ---------- Messages enregistrés ⭐ ----------
function refreshStars() {
  // Juste l'étoile à côté de l'heure : on redessine la conversation ouverte
  if (openChatId && currentMsgs.length) renderMessages(currentMsgs, { older: true });
}
async function toggleStar(msgId) {
  const chatId = openChatId;
  const on = !stars.includes(msgId);
  try {
    const r = await api.call('star', { chatId, msgId, starred: on });
    stars = r?.stars || stars;
    refreshStars();
    toast(on ? 'Message enregistré ⭐' : 'Retiré des favoris');
  } catch (err) {
    toast(friendlyError(err));
  }
}
// La liste de mes messages enregistrés (tous, ou ceux d'une conversation)
async function openStarred(onlyChat = null) {
  const list = mk('div', 'star-list');
  list.append(mk('p', 'settings-note', 'Chargement…'));
  const close = mk('button', 'btn ghost', 'Fermer');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  const c0 = onlyChat && chats.find((x) => x.id === onlyChat);
  openGroupDialog(c0 ? `⭐ Enregistrés · ${chatTitle(c0)}` : '⭐ Messages enregistrés', [list], [close]);
  try {
    const { msgs } = await api.call('starred');
    list.replaceChildren();
    const shown = msgs.filter((m) => !onlyChat || m.chatId === onlyChat);
    if (!shown.length) {
      list.append(mk('p', 'settings-note', 'Aucun message enregistré. Dans une conversation, ouvre le menu d’un message (clic droit ou appui long) puis « Enregistrer ⭐ ».'));
      return;
    }
    for (const m of shown) {
      const c = chats.find((x) => x.id === m.chatId);
      if (!c) continue;
      const row = mk('div', 'star-row');
      const go = mk('button', 'star-go');
      go.type = 'button';
      const head = mk('span', 'hit-head');
      const where = onlyChat ? nameOfUid(m.from) : `${chatTitle(c)} · ${nameOfUid(m.from)}`;
      head.append(mk('strong', '', where), mk('small', '', `${shortTime(toDate(m.at))} ${toDate(m.at).getFullYear() !== new Date().getFullYear() ? toDate(m.at).getFullYear() : ''}`.trim()));
      go.append(head, mk('span', 'hit-text', snippetOf(m) || 'Message'));
      go.onclick = () => { groupDialog.close(); openChatAt(m.chatId, m.id); };
      const rm = mk('button', 'icon-btn');
      rm.type = 'button';
      rm.title = 'Retirer des favoris';
      rm.setAttribute('aria-label', 'Retirer des favoris');
      rm.innerHTML = '<svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>';
      rm.onclick = async () => {
        try {
          const r = await api.call('star', { chatId: m.chatId, msgId: m.id, starred: false });
          stars = r?.stars || stars;
          row.remove();
          refreshStars();
          if (!list.querySelector('.star-row')) list.append(mk('p', 'settings-note', 'Plus aucun message enregistré.'));
        } catch (err) { toast(friendlyError(err)); }
      };
      row.append(go, rm);
      list.append(row);
    }
  } catch (err) {
    list.replaceChildren(mk('p', 'msg', friendlyError(err)));
  }
}
// Ouvrir une conversation directement sur un message
async function openChatAt(chatId, msgId) {
  if (openChatId !== chatId) openChat(chatId);
  try { await chatLoading; } catch {}
  if (openChatId === chatId) goToMessage(msgId);
}

// ---------- Message épinglé (en haut de la conversation, pour tout le monde) ----------
const pinnedBar = mk('div', 'pinned-bar');
pinnedBar.hidden = true;
$('chatFlags').after(pinnedBar);
function paintPinnedBar() {
  const c = chats.find((x) => x.id === openChatId);
  const p = c?.accepted && c.pinned;
  pinnedBar.hidden = !p;
  pinnedBar.replaceChildren();
  if (!p) return;
  const go = mk('button', 'pinned-go');
  go.type = 'button';
  go.title = 'Voir le message épinglé';
  const ico = mk('span', 'pinned-ico');
  ico.innerHTML = ICONS.pin;
  const txt = mk('span', 'pinned-text');
  txt.append(mk('strong', '', `Épinglé · ${nameOfUid(p.from)}`), mk('span', '', p.text || 'Message'));
  go.append(ico, txt);
  go.onclick = () => goToMessage(p.id);
  const x = mk('button', 'icon-btn');
  x.type = 'button';
  x.title = 'Détacher';
  x.setAttribute('aria-label', 'Détacher le message épinglé');
  x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  x.hidden = !!chatBlocked(c);
  x.onclick = () => togglePinMsg(p.id);
  pinnedBar.append(go, x);
}
async function togglePinMsg(msgId) {
  const c = chats.find((x) => x.id === openChatId);
  if (!c) return;
  const unpin = c.pinned?.id === msgId;
  try {
    await api.call('pinMsg', { chatId: c.id, msgId: unpin ? null : msgId });
    toast(unpin ? 'Message détaché' : 'Message épinglé 📌');
  } catch (err) {
    toast(friendlyError(err));
  }
}

// ---------- Profil d'un ami et surnom ----------
function onNicks() {
  renderLists();
  const c = chats.find((x) => x.id === openChatId);
  if (c) { renderChatState(c); renderMessages(currentMsgs, { older: true }); }
}
function openProfile(uid) {
  const c = chats.find((x) => x.id === chatIdWith(uid));
  const name = realName(uid);
  const box = mk('div', 'profile');
  const av = mk('span', 'avatar big');
  paintAvatar(av, name, uid);
  if (isOnline(uid)) av.classList.add('online');
  const who = mk('div', 'profile-who');
  const title = mk('strong');
  paintName(title, nicks[uid] || name, wornOf(uid));
  who.append(title);
  if (uid === TEAM.uid) {
    who.append(mk('small', '', 'Compte officiel'));
    box.append(av, who);
    const ok = mk('button', 'btn ghost small', 'Fermer'); ok.type = 'button';
    ok.onclick = () => groupDialog.close();
    openGroupDialog('Profil', [box, mk('p', 'settings-note', 'Tout le monde a Team Papote dans ses conversations. Ce compte t’écrit pour les grandes occasions, comme la bonne année. Il ne te demandera jamais ton mot de passe.')], [ok]);
    return;
  }
  if (nicks[uid]) who.append(mk('small', '', `@${name}`));
  const st = peopleStatus.get(uid);
  if (st) who.append(mk('span', 'mood', st));
  const seen = statusText(uid);
  if (seen) who.append(mk('small', isOnline(uid) ? 'online-txt' : '', seen));
  box.append(av, who);
  const body = [box];
  if (c?.accepted) body.push(mk('p', 'settings-note', `Amis depuis le ${toDate(c.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`));

  // Surnom (moi seul le vois)
  body.push(mk('h3', '', 'Surnom'));
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 30;
  input.value = nicks[uid] || '';
  input.placeholder = `ex. ${name} 🦊`;
  input.setAttribute('aria-label', 'Surnom');
  const save = mk('button', 'btn primary small', 'Enregistrer');
  save.type = 'button';
  const msg = mk('p', 'msg');
  const saveNick = async (nick) => {
    save.disabled = true;
    try {
      const r = await api.call('nick', { other: uid, nick });
      nicks = r?.nicks || nicks;
      onNicks();
      toast(nick ? `Surnom enregistré : ${nick}` : 'Surnom retiré');
      openProfile(uid);
    } catch (err) {
      save.disabled = false;
      setMsg(msg, friendlyError(err));
    }
  };
  save.onclick = () => saveNick(input.value.trim());
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } };
  const row = mk('div', 'inline-row');
  row.append(input, save);
  body.push(row, mk('p', 'settings-note', `Toi seul vois ce surnom. ${name} garde son pseudo pour les autres.`));
  if (nicks[uid]) {
    const rm = mk('button', 'btn ghost tiny', 'Retirer le surnom');
    rm.type = 'button';
    rm.onclick = () => saveNick('');
    body.push(rm);
  }
  body.push(msg);

  const foot = [];
  if (c?.accepted) {
    const starsBtn = mk('button', 'btn ghost small', '⭐ Enregistrés');
    starsBtn.type = 'button';
    starsBtn.onclick = () => openStarred(c.id);
    foot.push(starsBtn);
    if (openChatId !== c.id) {
      const talk = mk('button', 'btn primary small', 'Discuter');
      talk.type = 'button';
      talk.onclick = () => { groupDialog.close(); openChat(c.id); };
      foot.push(talk);
    }
  }
  const close = mk('button', 'btn ghost small', 'Fermer');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  foot.push(close);
  openGroupDialog('Profil', body, foot);
}

// ---------- Anciens mini-jeux ----------
// Les jeux ont été retirés : les anciens messages de jeu restent visibles, juste avec leur nom.
const GAME_NAMES = { dice: '🎲 Lancer de dé', coin: '🪙 Pile ou face', ball: '🎱 Boule magique', ttt: '❌⭕ Morpion', rps: '✊ Pierre-feuille-ciseaux' };
function gameLabel(g) { return GAME_NAMES[g?.type] || '🎮 Jeu'; }
function gameCard(m) {
  const box = mk('div', 'game');
  box.append(mk('small', 'game-title', gameLabel(m.game)), mk('div', 'game-gone', 'Les jeux ne sont plus disponibles.'));
  return box;
}

// ---------- Messages programmés ⏰ ----------
let scheduleList = null; // la liste dans la fenêtre ouverte (pour la mettre à jour en direct)
function localInputValue(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function whenLabel(ms) {
  const d = new Date(ms - serverOffset);
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  if (d.toDateString() === today.toDateString()) return `aujourd’hui à ${hhmm(d)}`;
  if (d.toDateString() === tomorrow.toDateString()) return `demain à ${hhmm(d)}`;
  return `le ${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${hhmm(d)}`;
}
function openScheduleDialog() {
  const chatId = openChatId;
  const c = chats.find((x) => x.id === chatId);
  if (!c?.accepted) return;
  const text = document.createElement('textarea');
  text.rows = 3;
  text.maxLength = 10000;
  text.placeholder = 'ex. Joyeux anniversaire ! 🎂';
  text.setAttribute('aria-label', 'Message à programmer');
  text.value = editingId ? '' : textarea.value.trim();
  const fromComposer = !!text.value;

  const when = document.createElement('input');
  when.type = 'datetime-local';
  when.setAttribute('aria-label', 'Date et heure d’envoi');
  const start = new Date(Date.now() + 60 * 60 * 1000);
  start.setMinutes(Math.ceil(start.getMinutes() / 5) * 5, 0, 0);
  when.value = localInputValue(start);
  when.min = localInputValue(new Date(Date.now() + 60 * 1000));

  const chips = mk('div', 'status-chips');
  const chip = (label, d) => {
    const b = mk('button', 'chip', label);
    b.type = 'button';
    b.onclick = () => { when.value = localInputValue(d); };
    chips.append(b);
  };
  const at = (days, h, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d; };
  chip('Dans 1 h', new Date(Date.now() + 60 * 60 * 1000));
  if (new Date().getHours() < 19) chip('Ce soir 20:00', at(0, 20));
  chip('Demain 8:00', at(1, 8));
  chip('Demain 18:00', at(1, 18));

  const msg = mk('p', 'msg');
  const go = mk('button', 'btn primary', 'Programmer ⏰');
  go.type = 'button';
  go.onclick = async () => {
    const t = text.value.trim();
    const local = new Date(when.value).getTime();
    if (!t) { setMsg(msg, 'Écris le message.'); text.focus(); return; }
    if (!Number.isFinite(local)) { setMsg(msg, 'Choisis une date et une heure.'); return; }
    if (local < Date.now() + 30 * 1000) { setMsg(msg, 'Choisis une heure dans le futur.'); return; }
    go.disabled = true;
    try {
      const r = await api.call('schedule', { chatId, text: t, at: Math.round(local + serverOffset) });
      scheduled = r?.list || scheduled;
      if (fromComposer && openChatId === chatId && textarea.value.trim() === t) {
        textarea.value = '';
        clearDraft(chatId);
        autoGrow();
        paintComposer();
      }
      text.value = '';
      setMsg(msg, `C’est noté : envoyé ${whenLabel(Math.round(local + serverOffset))}.`, true);
      paintChatFlags();
      refreshScheduleDialog();
    } catch (err) {
      setMsg(msg, friendlyError(err));
    } finally {
      go.disabled = false;
    }
  };

  scheduleList = mk('div', 'sched-list');
  scheduleList.dataset.chat = chatId;
  const close = mk('button', 'btn ghost', 'Fermer');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  openGroupDialog(`⏰ Programmer · ${chatTitle(c)}`, [
    mk('h3', '', 'Message'), text,
    mk('h3', '', 'Quand ?'), when, chips,
    mk('p', 'settings-note', 'Il part tout seul à l’heure choisie, même si Papote est fermé.'),
    msg,
    mk('h3', '', 'Déjà programmés'), scheduleList,
  ], [close, go]);
  refreshScheduleDialog();
  setTimeout(() => (text.value ? when : text).focus(), 50);
}
function refreshScheduleDialog() {
  if (!scheduleList || !scheduleList.isConnected || !groupDialog.open) { scheduleList = null; return; }
  const chatId = scheduleList.dataset.chat;
  const mine = scheduled.filter((x) => x.chatId === chatId);
  scheduleList.replaceChildren();
  if (!mine.length) { scheduleList.append(mk('p', 'settings-note', 'Aucun message programmé ici.')); return; }
  for (const s of mine) {
    const row = mk('div', 'sched-row');
    const info = mk('div', 'sched-info');
    info.append(mk('small', '', `⏰ ${whenLabel(s.at)}`), mk('span', '', s.text.length > 140 ? s.text.slice(0, 140) + '…' : s.text));
    const now = mk('button', 'btn ghost tiny', 'Envoyer');
    now.type = 'button';
    now.title = 'Envoyer tout de suite';
    now.onclick = async () => {
      now.disabled = true;
      try { await api.call('sendNow', { schedId: s.id }); toast('Message envoyé'); }
      catch (err) { now.disabled = false; toast(friendlyError(err)); }
    };
    const rm = mk('button', 'btn ghost tiny danger-txt', 'Annuler');
    rm.type = 'button';
    rm.onclick = async () => {
      rm.disabled = true;
      try { const r = await api.call('unschedule', { schedId: s.id }); scheduled = r?.list || scheduled; paintChatFlags(); refreshScheduleDialog(); }
      catch (err) { rm.disabled = false; toast(friendlyError(err)); }
    };
    row.append(info, now, rm);
    scheduleList.append(row);
  }
}

// ---------- Points et boutique ----------
// Les règles et les articles sont dans boutique.js. C'est le serveur qui compte les points et qui vend.
const shopDialog = $('shopDialog');
const SHOP_TABS = [{ id: 'boutique', name: 'Boutique' }, { id: 'saison', name: 'Saison' }, { id: 'mes', name: 'Mes objets' }];
let shopTab = SHOP_TABS[0].id; // l'onglet ouvert
let shopKind = KINDS[0].id;    // dans « Boutique » : cadres, pseudos, bulles ou badges
let shopPick = null;           // l'article qu'on essaie
const hasPass = () => shop.owned.includes(PASS.id);

function pointsLabel(n) { return `${n.toLocaleString('fr-FR')} point${n > 1 ? 's' : ''}`; }
function paintPoints() {
  $('shopPoints').textContent = pointsLabel(shop.points);
  $('shopBalance').textContent = pointsLabel(shop.points);
  paintHome();
  $('wheelBalance').textContent = pointsLabel(shop.points);
}
$('shopRules').textContent = `Tu gagnes 1 point tous les ${POINTS.every} messages envoyés, et un bonus de ${POINTS.bonus} points tous les ${POINTS.bonusEvery} messages envoyés à un même ami. Le spam ne compte pas : plus de ${SPAM.max.message} messages ou images qui se ressemblent, plus de ${SPAM.max.emoji} messages avec seulement des emojis, ou plus de ${SPAM.max.gif} fois le même GIF à la suite. Tu gagnes aussi ${INVITE.points} points quand tu fais venir quelqu’un avec « Inviter un ami ». Les points ne s’achètent pas avec de l’argent.`;
// Je viens de gagner des points avec un message
function onPoints({ points, gain, chatId }) {
  if (wheelHold) { wheelHold.points = points; return; } // la roue tourne : on ne montre rien avant la fin
  shop.points = points;
  paintPoints();
  if (shopDialog.open) paintShop();
  if (wheelDialog.open) paintWheel();
  if (chatId !== openChatId) return;
  const up = mk('span', 'gain', `+${gain}`);
  $('sendForm').append(up);
  setTimeout(() => up.remove(), 1200);
}
// J'envoie trop de messages qui se ressemblent : une page dit qu'ils ne comptent pas (une fois par minute au plus)
const spamDialog = $('spamDialog');
const SPAM_WHAT = {
  message: 'messages qui se ressemblent', emoji: 'messages avec seulement des emojis',
  image: 'images qui se ressemblent', file: 'fichiers qui se ressemblent', gif: 'fois le même GIF à la suite',
};
let spamShownAt = 0;
function onSpam({ kind, chatId }) {
  if (chatId !== openChatId || document.hidden || spamDialog.open || Date.now() - spamShownAt < 60_000) return;
  spamShownAt = Date.now();
  const max = SPAM.max[kind];
  $('spamText').textContent = `Tu as envoyé plus de ${max} ${SPAM_WHAT[kind]}. Tout est bien parti, mais après les ${max} premiers envois, ça ne rapporte plus de points.`;
  spamDialog.showModal();
}
$('spamOk').addEventListener('click', () => spamDialog.close());
// Un achat, ou j'ai changé ce que je porte (sur cet appareil ou un autre)
function onShop(s) {
  if (wheelHold) { wheelHold.shop = s; wheelHold.points = null; return; } // la roue tourne : on ne montre rien avant la fin
  shop = s;
  paintPoints();
  paintWheel();
  paintAvatar($('meAvatar'), me.username, me.uid);
  paintName($('meName'), me.username, { pseudo: shop.worn.pseudo }); // sans le badge : il prendrait la place du pseudo
  if (shopDialog.open) paintShop();
  repaintMessagesOf(me.uid);
}
// Les messages déjà affichés de quelqu'un prennent son nouveau style
function repaintMessagesOf(uid) {
  if (!currentMsgs.some((m) => m.from === uid)) return;
  renderMessages(currentMsgs, { older: true });
  keepBottom();
}

function openShop() {
  shopPick = null;
  paintShop();
  shopDialog.showModal();
  $('shopGrid').scrollTop = 0;
}
// La boutique, ouverte directement sur un article
function openShopAt(it) {
  shopTab = it.season ? 'saison' : 'boutique';
  if (!it.season && KINDS.some((k) => k.id === it.kind)) shopKind = it.kind;
  openShop();
  shopPick = it.id;
  paintStage();
  $('shopGrid').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
}
function paintShop() {
  paintShopTabs($('shopTabs'), SHOP_TABS, shopTab, (id) => { shopTab = id; });
  paintShopTabs($('shopKinds'), KINDS, shopKind, (id) => { shopKind = id; });
  $('shopKinds').hidden = shopTab !== 'boutique';
  const grid = $('shopGrid');
  grid.dataset.kind = shopTab === 'boutique' ? shopKind : '';
  if (shopTab === 'saison') grid.replaceChildren(...seasonTiles());
  else if (shopTab === 'mes') grid.replaceChildren(...myTiles());
  else grid.replaceChildren(...(hasPass() ? [] : [passTile()]), ...ITEMS.filter((it) => it.kind === shopKind && !it.season).map(shopTile));
  paintStage();
}
function paintShopTabs(row, list, current, pick) {
  row.replaceChildren(...list.map((t) => {
    const b = mk('button', '', t.name);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(t.id === current));
    b.onclick = () => {
      pick(t.id);
      shopPick = null;
      paintShop();
      $('shopGrid').scrollTop = 0;
      row.querySelector('[aria-pressed="true"]').focus();
    };
    return b;
  }));
}
// Un titre, puis ses articles (rien du tout s'il n'y en a pas)
function shopPart(name, items) {
  return items.length ? [mk('h3', 'shop-part', name), ...items.map(shopTile)] : [];
}
// Onglet « Saison » : les objets collector, tant que la vente est ouverte (ou toujours, avec le Pass)
function seasonTiles() {
  const pass = hasPass();
  const forSale = ITEMS.filter((it) => it.season && onSale(it, pass, serverNow()));
  if (!forSale.length) return [mk('p', 'shop-note', 'La saison est finie. Si tu as acheté des objets collector, ils sont toujours dans « Mes objets ».')];
  const until = new Date(SEASON.until).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const old = forSale.filter((it) => !SEASON.parts.some((p) => p.id === it.season));
  return [
    mk('p', 'shop-note', !pass ? `En vente jusqu’au ${until}. Après, seuls ceux qui les ont les gardent.`
      : forSale.some((it) => onSale(it, false, serverNow())) ? `En vente jusqu’au ${until}. Avec ton Pass, ils sont gratuits, même après.`
        : 'La vente est finie, mais avec ton Pass ils restent gratuits.'),
    ...SEASON.parts.flatMap((p) => shopPart(p.name, forSale.filter((it) => it.season === p.id))),
    ...shopPart('Saisons passées', old),
  ];
}
// Onglet « Mes objets » : tout ce que j'ai acheté, rangé par sorte
function myTiles() {
  const mine = ITEMS.filter((it) => shop.owned.includes(it.id));
  const top = hasPass() ? [passTile()] : [];
  if (!mine.length) return [...top, mk('p', 'shop-note', 'Tu n’as pas encore d’objet. Tout ce que tu achètes arrive ici.')];
  return [
    ...top,
    mk('p', 'shop-note', `Tu as ${mine.length} objet${mine.length > 1 ? 's' : ''} sur ${ITEMS.length}.`),
    ...KINDS.flatMap((k) => shopPart(k.name, mine.filter((it) => it.kind === k.id))),
  ];
}
// Le Pass : un grand ticket, sur toute la largeur
function passTile() {
  const b = mk('button', 'shop-item shop-pass');
  b.type = 'button';
  b.dataset.item = PASS.id;
  const text = mk('span', 'shop-pass-text');
  text.append(mk('strong', '', PASS.name), mk('span', '', `Les ${ITEMS.length} objets gratuits, et tous les prochains`));
  b.append(text, shopState(PASS));
  b.onclick = () => { shopPick = PASS.id; paintStage(); };
  return b;
}
// Le dessin d'un article : moi avec, ou ma bulle, ou l'emoji
function shopLook(it) {
  const worn = { [it.kind]: it.id };
  const look = mk('span', 'shop-look');
  if (it.kind === 'cadre') { const av = mk('span', 'avatar'); paintAvatar(av, me.username, me.uid, worn); look.append(av); }
  if (it.kind === 'pseudo') { const n = mk('strong'); paintName(n, me.username, worn); look.append(n); }
  if (it.kind === 'bulle') { const bub = mk('span', 'bubble', 'Salut !'); bub.dataset.bulle = it.id; look.append(bub); }
  if (it.kind === 'badge') look.append(badgeEl('shop-emoji', it));
  if (it.id === PASS.id) look.append(mk('span', 'shop-emoji', '🎟️'));
  return look;
}
// Un article : son dessin, son nom, et son prix (ou « À toi », « Porté »)
function shopTile(it) {
  const b = mk('button', 'shop-item');
  b.type = 'button';
  b.dataset.item = it.id;
  b.append(shopLook(it), mk('span', 'shop-label', it.name), shopState(it));
  b.onclick = () => { shopPick = it.id; paintStage(); };
  return b;
}
// Son prix, ou « Gratuit » (avec le Pass), « À toi », « Porté »
function shopState(it) {
  const state = mk('span', 'shop-price');
  const price = priceFor(it, hasPass());
  if (shop.worn[it.kind] === it.id) { state.textContent = 'Porté'; state.classList.add('on'); }
  else if (shop.owned.includes(it.id)) { state.textContent = 'À toi'; state.classList.add('mine'); }
  else if (!price) state.textContent = 'Gratuit';
  else {
    state.innerHTML = ICON_COIN;
    state.append(price.toLocaleString('fr-FR'));
    if (price > shop.points) state.classList.add('short');
  }
  return state;
}
// En haut : moi, avec l'article que j'essaie, et le bouton pour l'acheter ou le porter
function paintStage(msg = '') {
  const it = itemById(shopPick);
  const wearable = !!it && it.id !== PASS.id; // le Pass ne se porte pas
  const worn = wearable ? { ...shop.worn, [it.kind]: it.id } : shop.worn;
  paintAvatar($('shopAvatar'), me.username, me.uid, worn);
  paintName($('shopName'), me.username, worn);
  $('shopBubble').dataset.bulle = worn.bulle || '';
  for (const b of $('shopGrid').querySelectorAll('.shop-item')) b.setAttribute('aria-pressed', String(b.dataset.item === shopPick));
  const act = $('shopAct');
  const owned = !!it && shop.owned.includes(it.id);
  act.hidden = !it || (owned && !wearable);
  act.disabled = false;
  if (!it) {
    $('shopMsg').textContent = msg || (shopTab === 'mes' ? 'Touche un objet pour le porter ou l’enlever.' : 'Touche un article pour l’essayer.');
    return;
  }
  const price = priceFor(it, hasPass());
  const missing = price - shop.points;
  $('shopMsg').textContent = msg || (owned ? `${it.name} est à toi.`
    : !price ? `${it.name} : gratuit avec ton Pass.`
      : missing > 0 ? `Il te manque ${pointsLabel(missing)}.` : `${it.name} : ${pointsLabel(price)}.`);
  act.textContent = !owned ? (price ? 'Acheter' : 'Prendre') : shop.worn[it.kind] === it.id ? 'Enlever' : 'Porter';
  if (!owned && missing > 0) {
    act.disabled = true;
    // Trop cher pour l'instant : on peut en faire son objectif (l'accueil ne se voit que sur grand écran)
    if (matchMedia('(min-width: 761px)').matches) {
      const aimed = goalItem().id === it.id;
      act.textContent = aimed ? 'Ton objectif' : 'En faire mon objectif';
      act.disabled = aimed;
    }
  }
}
$('shopAct').addEventListener('click', async () => {
  const it = itemById(shopPick);
  if (!it) return;
  const owned = shop.owned.includes(it.id);
  const on = shop.worn[it.kind] !== it.id;
  $('shopAct').disabled = true;
  if (!owned && priceFor(it, hasPass()) > shop.points) {
    setGoal(it);
    paintStage(`${it.name} est ton objectif. Tu le verras sur l’écran d’accueil.`);
    return;
  }
  try {
    // Le serveur répond avec mes nouveaux points et achats : onShop() a déjà tout remis à jour
    if (owned) await api.call('wear', { item: it.id, on });
    else await api.call('buy', { item: it.id });
    if (!on) shopPick = null;
    paintStage(it.id === PASS.id ? 'Le Pass est à toi ! Maintenant, tout est gratuit.' : !owned ? `${it.name} est à toi ! Tes amis le voient déjà.` : on ? `Tu portes ${it.name}.` : `${it.name} est rangé, il reste à toi.`);
  } catch (err) {
    console.error(err);
    paintStage(friendlyError(err));
  }
});
$('shopBtn').addEventListener('click', openShop);
$('shopClose').addEventListener('click', () => shopDialog.close());
shopDialog.addEventListener('click', (e) => { if (e.target === shopDialog) shopDialog.close(); });

// ---------- La roue de la chance ----------
// Les lots et leurs chances sont dans boutique.js (WHEEL). Le serveur tire le lot, puis la roue tourne jusqu'à lui.
const wheelDialog = $('wheelDialog');
const WHEEL_MS = 5000;  // un tour de roue
const SLICE = 360 / WHEEL.slices.length;
let wheelTurn = 0;      // l'angle de la roue
let wheelHold = null;   // pendant qu'elle tourne : mes nouveaux points, à montrer seulement à la fin
let wheelEnd = null;    // pour l'arrêter tout de suite (on ferme la fenêtre)
let wheelWon = null;    // l'article gagné, qu'on peut porter
function drawWheel() {
  const svg = (tag, attrs, text) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text) e.textContent = text;
    return e;
  };
  const at = (deg, r) => { const a = ((deg - 90) * Math.PI) / 180; return `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`; };
  const parts = WHEEL.slices.map((id, i) => {
    const mid = i * SLICE;
    const g = svg('g', { class: `slice ${id === 'jackpot' ? 'gold' : i % 2 ? 'strong' : 'soft'}` });
    g.append(
      svg('path', { d: `M0 0L${at(mid - SLICE / 2, 96)}A96 96 0 0 1 ${at(mid + SLICE / 2, 96)}z` }),
      svg('text', { x: 83, y: 0, transform: `rotate(${mid - 90})` }, WHEEL.prizes.find((p) => p.id === id).name.replace(' surprise', '')),
    );
    return g;
  });
  const pegs = WHEEL.slices.map((_, i) => {
    const [cx, cy] = at((i + 0.5) * SLICE, 96).split(' ');
    return svg('circle', { class: 'peg', cx, cy, r: 1.9 });
  });
  $('wheelDisc').replaceChildren(...parts, svg('circle', { class: 'rim', cx: 0, cy: 0, r: 96 }), ...pegs);

  // Les chances, de la plus grande à la plus petite
  $('wheelOdds').replaceChildren(...[...WHEEL.prizes].sort((a, b) => b.chance - a.chance).map((p) => {
    const li = mk('li', '', p.name);
    li.append(mk('b', '', `${(p.chance / 10).toLocaleString('fr-FR')} %`));
    return li;
  }));
  const [badge, objet] = ['badge', 'objet'].map((id) => WHEEL.prizes.find((p) => p.id === id).instead);
  $('wheelRules').textContent = `Sur la roue, les parts ont la même taille, mais pas la même chance : les vraies chances sont ici. `
    + `En moyenne, un ticket rapporte un peu moins de points qu’il n’en coûte. Les badges et objets surprises viennent de la boutique, et tu ne les as pas encore. `
    + `Si tu les as tous, ou si tu as le Pass, tu reçois ${badge} points pour un badge et ${objet} pour un objet.`;
}
function paintWheel(msg) {
  const { left, free } = shop.wheel;
  const spinning = !!wheelHold;
  $('wheelBarInfo').textContent = free ? `${free} gratuit${free > 1 ? 's' : ''}` : '';
  const short = !free && left > 0 && shop.points < WHEEL.price;
  $('wheelSpin').textContent = spinning ? 'La roue tourne…' : free ? 'Lancer le tour gratuit' : `Acheter un ticket : ${pointsLabel(WHEEL.price)}`;
  $('wheelSpin').disabled = spinning || short || (!free && !left);
  $('wheelWear').hidden = spinning || !wheelWon || shop.worn[itemById(wheelWon).kind] === wheelWon;
  $('wheelLeft').textContent = [
    free ? `Tu as ${free} tour${free > 1 ? 's' : ''} gratuit${free > 1 ? 's' : ''}.` : '',
    short ? `Il te manque ${pointsLabel(WHEEL.price - shop.points)}.` : '',
    left ? `Encore ${left} ticket${left > 1 ? 's' : ''} à acheter aujourd’hui.` : 'Plus de ticket à acheter aujourd’hui. Reviens demain !',
  ].filter(Boolean).join(' ');
  if (msg != null) $('wheelMsg').textContent = msg;
}
async function openWheel() {
  wheelWon = null;
  paintWheel('Achète un ticket et tente ta chance.');
  wheelDialog.showModal();
  // Papote est peut-être ouvert depuis hier : le serveur sait combien de tickets il me reste
  try {
    const w = await api.call('wheel');
    if (me && !wheelHold) { shop.wheel = w; paintWheel(); }
  } catch (err) { console.error(err); }
}
function wheelText({ prize, points, item }) {
  const p = WHEEL.prizes.find((x) => x.id === prize);
  if (item) {
    const it = itemById(item);
    return `Tu gagnes ${{ cadre: 'le cadre', pseudo: 'le pseudo', bulle: 'la bulle', badge: 'le badge' }[it.kind]} ${it.name} !`;
  }
  if (p.kinds) return `${p.name}, mais tu les as déjà tous : tu gagnes ${pointsLabel(points)} à la place !`;
  if (prize === 'rien') return 'Rien cette fois.';
  if (prize === 'rembourse') return `Remboursé : tu récupères ${pointsLabel(points)}.`;
  if (prize === 'gratuit') return 'Tu gagnes un tour gratuit !';
  if (prize === 'jackpot') return `Jackpot ! Tu gagnes ${pointsLabel(points)} !`;
  return `Tu gagnes ${pointsLabel(points)} !`;
}
// La roue s'arrête : on montre les points et les achats reçus pendant qu'elle tournait
function releaseWheel() {
  const hold = wheelHold;
  wheelHold = null;
  wheelEnd = null;
  if (!me || !hold) return;
  if (hold.shop) onShop(hold.shop);
  if (hold.points != null) onPoints({ points: hold.points, gain: 0, chatId: null });
}
$('wheelSpin').addEventListener('click', async () => {
  if (wheelHold) return;
  const paid = !shop.wheel.free;
  wheelHold = {};
  wheelWon = null;
  $('wheelBox').classList.remove('won');
  paintWheel('');
  let r;
  try { r = await api.call('spin'); } catch (err) {
    console.error(err);
    releaseWheel();
    if (me) paintWheel(friendlyError(err));
    return;
  }
  if (!me) { wheelHold = null; return; } // déconnecté entre-temps
  wheelHold.shop ||= r.shop;
  if (paid) { shop.points -= WHEEL.price; paintPoints(); }

  // Une part au hasard parmi celles de ce lot, et pas toujours pile au milieu
  const same = WHEEL.slices.flatMap((id, i) => (id === r.prize ? [i] : []));
  const slice = same[Math.floor(Math.random() * same.length)];
  const stop = -slice * SLICE + (Math.random() - 0.5) * SLICE * 0.7;
  wheelTurn += 360 * 6 + ((((stop - wheelTurn) % 360) + 360) % 360);
  const calm = calmMode();
  const disc = $('wheelDisc');
  disc.style.transition = calm ? 'none' : `transform ${WHEEL_MS}ms cubic-bezier(.12, .7, .1, 1)`;
  disc.style.transform = `rotate(${wheelTurn}deg)`;

  const timer = setTimeout(() => wheelEnd?.(), calm ? 300 : WHEEL_MS + 150);
  wheelEnd = () => {
    clearTimeout(timer);
    disc.style.transition = 'none';
    releaseWheel();
    if (!me) return;
    const text = wheelText(r);
    if (!wheelDialog.open) { toast(text); return; }
    wheelWon = r.item;
    $('wheelBox').classList.toggle('won', r.prize !== 'rien');
    paintWheel(text);
    $('wheelSpin').focus({ preventScroll: true }); // le bouton était bloqué : il avait perdu le focus
    if (r.prize === 'jackpot' && !calm) {
      const b = $('wheelBox').getBoundingClientRect();
      playParty({ year: String(r.points), text: `Jackpot, ${me.username} !`, from: { x: b.left + b.width / 2, y: b.top + b.height / 2 }, into: wheelDialog });
    }
  };
  if (!wheelDialog.open) wheelEnd(); // fermée avant la réponse du serveur
});
$('wheelWear').addEventListener('click', async () => {
  const it = itemById(wheelWon);
  $('wheelWear').disabled = true;
  try { await api.call('wear', { item: it.id, on: true }); paintWheel(`Tu portes ${it.name}. Tes amis le voient déjà.`); }
  catch (err) { console.error(err); paintWheel(friendlyError(err)); }
  $('wheelWear').disabled = false;
});
$('wheelBtn').addEventListener('click', openWheel);
$('wheelClose').addEventListener('click', () => wheelDialog.close());
wheelDialog.addEventListener('click', (e) => { if (e.target === wheelDialog) wheelDialog.close(); });
wheelDialog.addEventListener('close', () => wheelEnd?.());
drawWheel();

// ---------- Inviter un ami ----------
// Mon lien personnel, et où en sont ceux qui l'ont suivi (les règles sont dans boutique.js : INVITE)
$('inviteGain').textContent = `+${pointsLabel(INVITE.points)}`;
async function openInvitePage() {
  let r;
  try { r = await api.call('myInvites'); } catch (err) { toast(friendlyError(err)); return; }
  const link = mk('input');
  link.type = 'text';
  link.readOnly = true;
  link.value = `${location.origin}/#invite=${r.code}`;
  link.setAttribute('aria-label', 'Ton lien d’invitation');
  link.onfocus = () => link.select();
  const copy = mk('button', 'btn primary small', 'Copier');
  copy.type = 'button';
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link.value); toast('Lien copié ✓'); }
    catch { link.select(); toast('Sélectionné : copie-le avec Ctrl+C.'); }
  };
  const row = mk('div', 'inline-row invite-link');
  row.append(link, copy);

  const list = mk('ul', 'invited-list');
  for (const p of r.list) {
    const li = mk('li');
    const info = mk('div', 'info');
    const left = Math.max(0, INVITE.messages - p.n);
    info.append(mk('strong', '', p.username), mk('small', '', p.paid ? 'discute sur Papote'
      : p.done ? 'discute sur Papote, mais le maximum du mois était déjà atteint'
        : !p.n ? 'inscrit, mais n’a pas encore écrit'
        : left ? `${p.n} message${p.n > 1 ? 's' : ''} sur ${INVITE.messages}, jour ${p.days} sur ${INVITE.days}`
        : 'a assez écrit : il manque un message un autre jour'));
    li.append(info);
    if (p.paid) li.append(mk('b', '', `+${p.paid}`));
    list.append(li);
  }

  const close = mk('button', 'btn ghost', 'Fermer');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  const foot = [close];
  // Sur téléphone : le menu de partage (SMS, WhatsApp…)
  if (navigator.share) {
    const share = mk('button', 'btn primary', 'Partager');
    share.type = 'button';
    share.onclick = () => navigator.share({ title: 'Papote', text: 'Viens discuter avec moi sur Papote !', url: link.value }).catch(() => {});
    foot.push(share);
  }
  openGroupDialog('Inviter un ami', [
    mk('p', 'settings-note', `Envoie ce lien à quelqu’un qui n’a pas encore de compte. Il reçoit ${pointsLabel(INVITE.welcome)} en s’inscrivant. Toi, tu en gagnes ${INVITE.points} quand il a envoyé ${INVITE.messages} messages, sur ${INVITE.days} jours différents (le spam ne compte pas).`),
    row,
    mk('p', 'settings-note', 'Donne-le seulement à des gens que tu connais : il leur envoie aussi ta demande d’ami.'),
    mk('h3', '', 'Tes invités'),
    r.list.length ? list : mk('p', 'settings-note', 'Personne n’a encore utilisé ton lien.'),
    mk('p', 'settings-note', `Ce mois-ci : ${r.paid} sur ${INVITE.perMonth} invités récompensés. Après, tu peux encore inviter, mais sans gagner de points.`),
  ], foot);
}
$('inviteBtn').addEventListener('click', openInvitePage);

// ---------- Raccourcis clavier (ordinateur) ----------
function moveChat(step) {
  const ids = [...$('friendsList').querySelectorAll('li.friend[data-chat]')].map((li) => li.dataset.chat);
  if (!ids.length) return;
  const i = ids.indexOf(openChatId);
  const next = i < 0 ? (step > 0 ? 0 : ids.length - 1) : (i + step + ids.length) % ids.length;
  openChat(ids[next]);
}
function openShortcuts() {
  const rows = [
    ['Ctrl + K', 'Chercher un ami'],
    ['Alt + ↑ / ↓', 'Conversation précédente / suivante'],
    ['Ctrl + F', 'Chercher dans la conversation'],
    ['↑ (zone vide)', 'Modifier ton dernier message'],
    ['Entrée', 'Envoyer'],
    ['Maj + Entrée', 'Aller à la ligne'],
    ['Échap', 'Fermer / annuler'],
    ['?', 'Cette aide'],
  ];
  const table = mk('div', 'keys');
  for (const [k, what] of rows) {
    const r = mk('div', 'key-row');
    const kbd = mk('span', 'kbds');
    k.split(' + ').forEach((part, i) => { if (i) kbd.append(' + '); kbd.append(mk('kbd', '', part)); });
    r.append(kbd, mk('span', '', what));
    table.append(r);
  }
  const fmt = mk('div', 'keys');
  for (const [k, what, tag] of [['*gras*', 'gras', 'strong'], ['_italique_', 'italique', 'em'], ['~barré~', 'barré', 's'], ['`code`', 'code', 'code']]) {
    const r = mk('div', 'key-row');
    r.append(mk('code', 'raw', k), mk(tag, 'fmt', what));
    fmt.append(r);
  }
  const close = mk('button', 'btn ghost', 'Fermer');
  close.type = 'button';
  close.onclick = () => groupDialog.close();
  openGroupDialog('⌨️ Raccourcis', [table, mk('h3', '', 'Mise en forme des messages'), fmt,
    mk('p', 'settings-note', 'Les liens (https://…) deviennent cliquables tout seuls.')], [close]);
}
document.addEventListener('keydown', (e) => {
  if (!me || $('app').hidden || call) return;
  const typing = !!e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && !e.shiftKey && !e.altKey && key === 'k') {
    e.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    if (openChatId && matchMedia('(max-width: 760px)').matches) closeChat();
    const input = $('addForm').username;
    input.focus();
    input.select();
  } else if (e.altKey && !mod && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    moveChat(e.key === 'ArrowDown' ? 1 : -1);
  } else if (mod && !e.shiftKey && !e.altKey && key === 'f' && openChatId && !$('searchBtn').hidden) {
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    openSearch();
  } else if (e.key === '?' && !typing && !mod && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    openShortcuts();
  }
});

// Boutons de la barre du haut
$('starsBtn').addEventListener('click', () => openStarred());
$('keysBtn').addEventListener('click', openShortcuts);
$('keysFromSettings').addEventListener('click', () => { $('settings').close(); openShortcuts(); });

refreshSettingsUI();
boot();
