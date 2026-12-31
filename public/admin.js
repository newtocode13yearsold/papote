// admin.js — le tableau de bord de l'admin de Papote (/admin.html).
// Il utilise la même connexion que Papote (api.js). Le serveur vérifie à chaque action
// que c'est bien l'admin : cette page ne donne aucun pouvoir à quelqu'un d'autre.
import { api } from './api.js';
import { POINTS } from './boutique.js';

const $ = (id) => document.getElementById(id);
function mk(tag, cls = '', text = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

const REASONS = {
  enfant: '🚨 Danger pour un enfant',
  harcelement: 'Harcèlement, insultes ou moqueries',
  intime: 'Photo intime ou gênante de quelqu’un',
  menace: 'Menace ou violence',
  haine: 'Racisme ou haine',
  autre: 'Autre chose qui ne respecte pas les règles',
  auto: '🤖 Gros mot ou insulte · ancienne alerte du robot',
  'auto-harcelement': '🚨 Harcèlement (moqueries, rejet, menaces, chantage, insultes à répétition) · ancienne alerte du robot',
  'auto-enfant': '🚨 Danger pour un enfant (photos, secret, rencontre…) · ancienne alerte du robot',
  'auto-detresse': '🚨 Quelqu’un va très mal (envie de mourir…) · ancienne alerte du robot',
  'auto-crime': '🚨 Crime ou menace grave (drogue, arme, vol…) · ancienne alerte du robot',
};
// Que faire quand c'est grave
const URGENT_HELP = {
  'auto-enfant': '🚨 Si c’est vrai, c’est très grave : parles-en tout de suite à un adulte de confiance. Ne garde pas et n’envoie à personne les photos. Signale-le à la police (17) ou sur internet-signalement.gouv.fr. Enfant en danger : 119 (gratuit, jour et nuit).',
  'auto-detresse': '🚨 Cette personne a peut-être besoin d’aide tout de suite : parles-en à un adulte de confiance. Numéro national de prévention du suicide : 3114 (gratuit, jour et nuit). Urgence : 15 ou 112.',
  'auto-crime': '🚨 Si c’est sérieux, parles-en à un adulte de confiance. Danger immédiat : police 17 ou 112.',
  'auto-harcelement': '🚨 Harcèlement : regarde toute la conversation. Tu peux supprimer les messages et bannir le compte. Parles-en à la personne harcelée et à un adulte de confiance. Numéro contre le harcèlement : 3018 (gratuit, anonyme, 7 jours sur 7).',
};
URGENT_HELP.enfant = URGENT_HELP['auto-enfant'];
const ERRORS = {
  refused: 'Impossible : on ne peut pas faire ça à soi-même ni à un admin.',
  'not-found': 'Ça n’existe plus (compte, message ou membre du groupe).',
  banned: 'Ce compte est banni. Débannis-le d’abord.',
  network: 'Pas de connexion. Réessaie.',
  'too-many': 'Trop d’essais. Attends un peu.',
};
const errText = (err) => ERRORS[err?.code] || 'Ça n’a pas marché. Réessaie.';

let data = null;      // { users, stats }
let reports = [];
let groups = [];
let contacts = [];
let filter = 'all';
let tab = 'home';

// ---------- Petits outils ----------
function toast(text, kind = '') {
  const t = mk('div', 'adm-toast ' + kind, text);
  $('toasts').append(t);
  setTimeout(() => t.classList.add('out'), 3800);
  setTimeout(() => t.remove(), 4200);
}

const COLORS = ['#6d4aff', '#e5484d', '#1f9d55', '#f5a524', '#0ea5e9', '#d946ef', '#14b8a6', '#f97316'];
function avatar(name, size = '') {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = mk('span', 'adm-avatar ' + size, String(name || '?').slice(0, 1).toUpperCase());
  a.style.background = COLORS[h % COLORS.length];
  return a;
}

function ago(t) {
  if (!t) return 'jamais';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return 'hier';
  if (d < 30) return `il y a ${d} jours`;
  return 'le ' + new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}
const day = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

// ---------- Fenêtre de confirmation ----------
// ask({ title, text, ok, danger, icon, typeName }) -> true / false
function ask({ title, text, ok = 'OK', danger = false, icon = '❓', typeName = null }) {
  const dlg = $('dlg');
  $('dlgIcon').textContent = icon;
  $('dlgTitle').textContent = title;
  const body = $('dlgBody');
  body.replaceChildren(...[].concat(text).map((p) => (typeof p === 'string' ? mk('p', '', p) : p)));
  const okBtn = $('dlgOk');
  okBtn.textContent = ok;
  okBtn.className = 'btn ' + (danger ? 'danger-solid' : 'primary');
  const input = $('dlgInput');
  $('dlgField').hidden = !typeName;
  input.value = '';
  if (typeName) {
    $('dlgFieldLabel').textContent = `Pour confirmer, écris son pseudo : ${typeName}`;
    input.placeholder = typeName;
    okBtn.disabled = true;
    input.oninput = () => { okBtn.disabled = input.value.trim().replace(/^@/, '').toLowerCase() !== typeName.toLowerCase(); };
  } else {
    okBtn.disabled = false;
  }
  return new Promise((resolve) => {
    let answer = false;
    $('dlgForm').onsubmit = (e) => { e.preventDefault(); if (okBtn.disabled) return; answer = true; dlg.close(); };
    $('dlgCancel').onclick = () => dlg.close();
    dlg.onclose = () => resolve(answer);
    dlg.showModal();
    (typeName ? input : $('dlgCancel')).focus();
  });
}

// La raison d'une décision (obligatoire : la personne la voit). Mêmes clés que DECISIONS dans src/index.js
const DECISIONS = [
  ['harcelement', 'Harcèlement, insultes ou moqueries'], ['menace', 'Menace ou violence'], ['haine', 'Racisme ou haine'],
  ['intime', 'Photo intime ou gênante de quelqu’un'], ['enfant', 'Mise en danger d’un enfant'], ['illegal', 'Contenu ou activité illégale'],
  ['usurpation', 'Se fait passer pour quelqu’un d’autre'], ['autre', 'Autre chose qui ne respecte pas les règles'],
];
function noteField(label) {
  const box = mk('label', 'adm-dlg-field');
  const note = mk('textarea'); note.rows = 2; note.maxLength = 300;
  note.placeholder = 'Pas obligatoire. N’écris jamais qui a signalé.';
  box.append(mk('span', '', label), note);
  return { box, value: () => note.value };
}
function reasonField() {
  const wrap = mk('div', 'adm-why');
  const box = mk('label', 'adm-dlg-field');
  const sel = mk('select');
  for (const [v, t] of DECISIONS) { const o = mk('option', '', t); o.value = v; sel.append(o); }
  box.append(mk('span', '', 'Raison (la personne la verra)'), sel);
  const note = noteField('Explique en une phrase');
  wrap.append(box, note.box);
  return { box: wrap, value: () => ({ reason: sel.value, note: note.value() }) };
}

// ---------- Les actions ----------
async function ban(u, banned) {
  const why = reasonField();
  if (banned) {
    const okd = await ask({
      icon: '⛔', title: `Bannir ${u.username} ?`, ok: 'Bannir', danger: true,
      text: [
        `${u.username} sera déconnecté partout et ne pourra plus se reconnecter. On ne peut plus le trouver en cherchant son pseudo.`,
        'Ses messages restent (ils peuvent servir de preuve). Tu pourras le débannir plus tard.',
        why.box,
      ],
    });
    if (!okd) return;
  }
  try {
    await api.call('adminBan', { other: u.uid, banned, ...(banned ? why.value() : {}) });
    toast(banned ? `⛔ ${u.username} est banni.` : `✅ ${u.username} n’est plus banni.`, 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}

async function wipe(u) {
  const why = reasonField();
  const okd = await ask({
    icon: '🗑️', title: `Supprimer ${u.username} pour toujours ?`, ok: 'Supprimer pour toujours', danger: true, typeName: u.username,
    text: [
      'Son compte, ses conversations seul à seul, ses messages dans les groupes, sa photo et ses stickers seront effacés.',
      mk('p', 'adm-warn', 'On ne pourra pas revenir en arrière.'),
      'Les signalements et les preuves sont gardés. Dans un cas grave, bannis plutôt : ses messages restent comme preuve, et la personne peut lire la raison (ici, elle la voit seulement si elle est connectée).',
      why.box,
    ],
  });
  if (!okd) return;
  try {
    await api.call('adminDelete', { other: u.uid, ...why.value() });
    toast(`🗑️ Le compte de ${u.username} est supprimé.`, 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}

// Donner des points de la boutique, à n'importe qui (moi compris)
async function givePoints(u) {
  const box = mk('div', 'adm-give');
  const field = mk('label', 'adm-dlg-field');
  const input = mk('input'); input.type = 'text'; input.inputMode = 'numeric'; input.autocomplete = 'off'; input.placeholder = '500';
  field.append(mk('span', '', 'Combien de points ?'), input);
  const quick = mk('div', 'adm-give-quick');
  const after = mk('p', 'adm-muted'); after.setAttribute('role', 'status');
  const read = () => { const t = input.value.replace(/\s/g, ''); return /^\d{1,9}$/.test(t) ? Number(t) : 0; }; // « 1 000 » marche aussi
  const paint = () => {
    const n = read();
    const ok = n >= 1 && n <= POINTS.giftMax;
    $('dlgOk').disabled = !ok;
    $('dlgOk').textContent = ok ? `Donner ${pl(n, 'point', 'points')}` : 'Donner';
    after.textContent = ok ? `${u.username} aura ${pl(u.points + n, 'point', 'points')}.`
      : input.value.trim() ? `Écris un nombre entre 1 et ${nf(POINTS.giftMax)}.` : `${u.username} a ${pl(u.points, 'point', 'points')} en ce moment.`;
  };
  for (const n of [100, 500, 1000, 10000]) {
    const b = mk('button', 'btn ghost tiny', nf(n)); b.type = 'button';
    b.onclick = () => { input.value = nf(n); paint(); };
    quick.append(b);
  }
  input.oninput = paint;
  box.append(field, quick, after);
  const answer = ask({
    icon: '🎁', title: `Donner des points à ${u.username}`, ok: 'Donner',
    text: [u.me ? 'Ils arrivent tout de suite dans ta boutique.' : `${u.username} les reçoit tout de suite, avec un message de l’équipe de Papote.`, box],
  });
  paint();
  input.focus();
  if (!await answer) return;
  const n = read();
  try {
    const r = await api.call('adminGivePoints', { other: u.uid, points: n });
    toast(`🎁 ${pl(n, 'point donné', 'points donnés')} à ${r.username}.`, 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}

async function resetLink(u) {
  try {
    const r = await api.call('adminResetLink', { username: u.username });
    const link = `${location.origin}/#reset=${r.token}`;
    const box = mk('div', 'adm-copy');
    const input = mk('input'); input.readOnly = true; input.value = link;
    const copy = mk('button', 'btn ghost small', 'Copier'); copy.type = 'button';
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(link); copy.textContent = 'Copié ✓'; } catch { input.select(); }
    };
    box.append(input, copy);
    await ask({
      icon: '🔑', title: `Lien pour ${r.username}`, ok: 'Fini',
      text: [`Envoie ce lien à ${r.username}. Il l’ouvre, écrit l’email de son compte et choisit un nouveau mot de passe.`, box, mk('p', 'adm-muted', 'Il marche une seule fois, pendant 24 heures.')],
    });
  } catch (err) { toast(errText(err), 'bad'); }
}

async function dropMedia(it, c) {
  const okd = await ask({
    icon: '🧹', title: 'Supprimer sans voir ?', ok: 'Supprimer', danger: true,
    text: `Ce que ${c.who} a envoyé disparaît pour tout le monde. C’est gardé 1 an comme preuve, caché : personne ne peut le voir, même pas toi.`,
  });
  if (!okd) return;
  try {
    await api.call('adminDropMedia', { msgId: it.msgId, mediaId: c.id });
    toast('🧹 Supprimé.', 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}
async function dropEvidence(it) {
  const okd = await ask({
    icon: '🔥', title: 'Effacer la preuve pour toujours ?', ok: 'Effacer la preuve', danger: true,
    text: [
      'La photo ou le fichier gardé pour ce signalement sera détruit. La police ne pourra plus le demander.',
      mk('p', 'adm-warn', 'Fais d’abord contacter PHAROS ou la police par un adulte, et suis leur réponse. On ne pourra pas revenir en arrière.'),
    ],
  });
  if (!okd) return;
  try {
    await api.call('adminDropEvidence', { msgId: it.msgId });
    toast('🔥 Preuve effacée.', 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}
async function moderate(it, action) {
  const why = noteField('Un mot pour l’auteur du message');
  if (action === 'delete') {
    const okd = await ask({
      icon: '🧹', title: 'Supprimer ce message ?', ok: 'Supprimer le message', danger: true,
      text: [`Le message de ${it.author} disparaît pour tout le monde. ${it.author} est prévenu avec la raison du signalement, et peut contester. Les personnes qui ont signalé sont prévenues aussi.`, why.box],
    });
    if (!okd) return;
  }
  try {
    await api.call('adminModerate', { msgId: it.msgId, action, note: why.value() });
    toast(action === 'delete' ? '🧹 Message supprimé.' : '✅ Signalement classé.', 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}

async function kick(g, m) {
  const last = g.members.length <= 1;
  const why = reasonField();
  const okd = await ask({
    icon: '👋', title: `Retirer ${m.username} de « ${g.title} » ?`, ok: last ? 'Retirer et supprimer le groupe' : 'Retirer', danger: true,
    text: last
      ? [mk('p', 'adm-warn', `${m.username} est le dernier membre : le groupe et ses messages seront supprimés pour toujours.`), m.me ? '' : why.box]
      : [
        `${m.username} ne verra plus ce groupe ni ses messages. Les messages déjà envoyés restent pour les autres.`,
        'Son compte n’est pas banni. Un ami qui est encore dans le groupe pourra l’y inviter de nouveau.',
        m.me ? '' : why.box,
      ],
  });
  if (!okd) return;
  try {
    await api.call('adminKick', { chatId: g.id, other: m.uid, ...why.value() });
    toast(`👋 ${m.username} n’est plus dans « ${g.title} ».`, 'ok');
  } catch (err) { toast(errText(err), 'bad'); }
  await refresh().catch(() => {});
}

// ---------- Menu ⋯ d'un compte ----------
const menu = $('userMenu');
function openMenu(btn, u) {
  menu.replaceChildren();
  const item = (label, fn, cls = '') => {
    const b = mk('button', 'adm-menu-item ' + cls, label); b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.onclick = () => { closeMenu(); fn(); };
    menu.append(b);
  };
  if (!u.banned) item('🎁  Donner des points', () => givePoints(u));
  item('👪  Voir ses groupes', () => { $('groupSearch').value = u.username; show('groups'); });
  item('🔑  Lien nouveau mot de passe', () => resetLink(u));
  if (!u.admin && !u.me) {
    if (u.banned) item('✅  Débannir', () => ban(u, false));
    else item('⛔  Bannir', () => ban(u, true), 'warn');
    item('🗑️  Supprimer pour toujours', () => wipe(u), 'bad');
  } else {
    menu.append(mk('p', 'adm-menu-note', u.me ? 'C’est toi : tu ne peux pas te bannir.' : 'C’est un admin : on ne peut pas le bannir.'));
  }
  menu.hidden = false;
  const r = btn.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
  menu.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + 'px';
  menu.querySelector('button')?.focus();
}
function closeMenu() { menu.hidden = true; }
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('.adm-more')) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
addEventListener('scroll', closeMenu, true);
addEventListener('resize', closeMenu);

// ---------- Dessiner ----------
function badges(u) {
  const out = [];
  if (u.me) out.push(mk('span', 'tag me', 'Toi'));
  if (u.admin) out.push(mk('span', 'tag admin', 'Admin'));
  if (u.banned) out.push(mk('span', 'tag bad', 'Banni'));
  if (u.reported) out.push(mk('span', 'tag warn', `🚩 ${u.reported}`));
  return out;
}

function userLine(u, extra) {
  const li = mk('li', 'adm-mini-row');
  const who = mk('button', 'adm-mini-who'); who.type = 'button';
  const av = avatar(u.username, 'sm');
  if (u.online) av.classList.add('online');
  who.append(av, mk('span', 'adm-mini-name', u.username));
  who.onclick = () => { $('userSearch').value = u.username; show('users'); };
  li.append(who, mk('span', 'adm-muted', extra));
  return li;
}

function renderHome() {
  const s = data.stats;
  const me = data.users.find((u) => u.me);
  $('hello').textContent = `Salut ${me?.username || ''} 👋`;

  const todo = $('todo');
  todo.replaceChildren();
  if (s.reports) {
    todo.className = 'adm-todo hot';
    const go = mk('button', 'btn danger-solid', 'Voir les signalements'); go.type = 'button';
    go.onclick = () => show('reports');
    todo.append(mk('div', 'adm-todo-icon', '🚩'), mk('div', 'adm-todo-text'), go);
    todo.children[1].append(mk('strong', '', plural(s.reports, 'message signalé à regarder', 'messages signalés à regarder')),
      mk('span', '', 'Quelqu’un a besoin de toi.'));
  } else {
    todo.className = 'adm-todo calm';
    todo.append(mk('div', 'adm-todo-icon', '🎉'), mk('div', 'adm-todo-text'));
    todo.children[1].append(mk('strong', '', 'Rien à traiter'), mk('span', '', 'Aucun message signalé pour le moment.'));
  }

  const cards = [
    ['👥', s.users, 'comptes', `+${s.newWeek} cette semaine`, () => { filter = 'all'; show('users'); }],
    ['🟢', s.online, 'en ligne', 'maintenant', () => { filter = 'online'; show('users'); }],
    ['☀️', s.activeToday, 'actifs', 'dans les dernières 24 h'],
    ['💬', s.messagesToday, 'messages', 'dans les dernières 24 h · voir les stats', () => show('stats')],
    ['👪', s.groups, 'groupes', '', () => { $('groupSearch').value = ''; show('groups'); }],
    ['🛍️', nf(s.spent), 'points dépensés', `par tout le monde · ${nf(s.points)} pas encore dépensés`, () => { filter = 'all'; show('users'); }],
    ['🚩', s.reports, 'à traiter', `${s.reportsDone} déjà traités`, () => show('reports'), s.reports ? 'hot' : ''],
    ['✉️', s.contacts, 'messages reçus', 'sans réponse', () => show('contacts'), s.contacts ? 'hot' : ''],
    ['⛔', s.banned, 'bannis', '', () => { filter = 'banned'; show('users'); }],
  ];
  $('stats').replaceChildren(...cards.map(([icon, n, label, sub, fn, cls]) => {
    const c = mk(fn ? 'button' : 'div', 'adm-stat ' + (cls || ''));
    if (fn) { c.type = 'button'; c.onclick = fn; }
    c.append(mk('span', 'adm-stat-icon', icon), mk('strong', 'adm-stat-n', String(n)), mk('span', 'adm-stat-label', label));
    if (sub) c.append(mk('span', 'adm-stat-sub', sub));
    return c;
  }));

  const fresh = [...data.users].sort((a, b) => b.createdAt - a.createdAt).slice(0, 6);
  $('newUsers').replaceChildren(...fresh.map((u) => userLine(u, ago(u.createdAt))));
  const on = data.users.filter((u) => u.online);
  $('onlineUsers').replaceChildren(...(on.length ? on.map((u) => userLine(u, 'en ligne')) : [mk('li', 'adm-empty-mini', 'Personne pour le moment.')]));
}

function renderUsers() {
  document.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('on', b.dataset.filter === filter));
  const q = $('userSearch').value.trim().replace(/^@/, '').toLowerCase();
  const list = data.users.filter((u) => {
    if (q && !u.username.toLowerCase().includes(q)) return false;
    if (filter === 'online') return u.online;
    if (filter === 'reported') return u.reported > 0;
    if (filter === 'banned') return u.banned;
    return true;
  });
  const table = $('userTable');
  const head = mk('div', 'adm-row adm-row-head');
  for (const t of ['Pseudo', 'Inscrit', 'Vu', 'Points', 'Dépensés', 'Signalé', '']) head.append(mk('span', '', t));
  if (!list.length) {
    table.replaceChildren(head, mk('p', 'adm-empty', q ? `Personne ne s’appelle « ${q} ».` : 'Aucun compte ici.'));
    return;
  }
  table.replaceChildren(head, ...list.map((u) => {
    const row = mk('div', 'adm-row' + (u.banned ? ' banned' : ''));
    row.setAttribute('role', 'row');
    const who = mk('div', 'adm-who');
    const av = avatar(u.username);
    if (u.online) av.classList.add('online');
    const name = mk('div', 'adm-who-text');
    const line = mk('div', 'adm-who-line');
    line.append(mk('strong', '', u.username), ...badges(u));
    name.append(line, mk('small', 'adm-muted', plural(u.chats, 'conversation', 'conversations')));
    who.append(av, name);
    const more = mk('button', 'icon-btn adm-more'); more.type = 'button';
    more.setAttribute('aria-label', `Actions pour ${u.username}`);
    more.textContent = '⋯';
    more.onclick = (e) => { e.stopPropagation(); if (!menu.hidden) return closeMenu(); openMenu(more, u); };
    const quick = mk('div', 'adm-quick');
    if (!u.admin && !u.me) {
      const b = mk('button', 'btn tiny ' + (u.banned ? 'ghost' : 'danger'), u.banned ? 'Débannir' : 'Bannir'); b.type = 'button';
      b.onclick = () => ban(u, !u.banned);
      quick.append(b);
    }
    quick.append(more);
    // Ses points, avec un « + » pour lui en donner
    const points = Object.assign(mk('span', 'adm-cell num', nf(u.points)), { title: 'Points' });
    if (!u.banned) {
      const plus = mk('button', 'adm-plus', '+'); plus.type = 'button'; plus.title = 'Donner des points';
      plus.setAttribute('aria-label', `Donner des points à ${u.username}`);
      plus.onclick = () => givePoints(u);
      points.append(plus);
    }
    row.append(
      who,
      Object.assign(mk('span', 'adm-cell', day(u.createdAt)), { title: 'Inscrit' }),
      Object.assign(mk('span', 'adm-cell' + (u.online ? ' ok' : ''), u.online ? '● en ligne' : ago(u.lastSeen)), { title: 'Vu' }),
      points,
      Object.assign(mk('span', 'adm-cell num', nf(u.spent)), { title: 'Dépensés' }),
      Object.assign(mk('span', 'adm-cell' + (u.reported ? ' warn' : ' none'), u.reported ? plural(u.reported, 'fois', 'fois') : '—'), { title: 'Signalé' }),
      quick,
    );
    return row;
  }));
}

function renderGroups() {
  const q = $('groupSearch').value.trim().replace(/^@/, '').toLowerCase();
  const list = groups.filter((g) => !q || g.title.toLowerCase().includes(q) || g.members.some((m) => m.username.toLowerCase().includes(q)));
  if (!list.length) {
    $('groupList').replaceChildren(mk('p', 'adm-empty', q ? `Aucun groupe trouvé pour « ${q} ».` : 'Aucun groupe pour le moment.'));
    return;
  }
  $('groupList').replaceChildren(...list.map((g) => {
    const card = mk('article', 'adm-panel');
    card.append(mk('h2', 'adm-group-title', g.title),
      mk('p', 'adm-muted adm-group-sub', `${plural(g.members.length, 'membre', 'membres')} · créé le ${day(g.createdAt)}`));
    const ul = mk('ul', 'adm-mini');
    for (const m of g.members) {
      const li = mk('li', 'adm-mini-row adm-group-row');
      const who = mk('div', 'adm-who');
      const line = mk('div', 'adm-who-line');
      line.append(mk('strong', '', m.username), ...badges(m));
      if (m.uid === g.createdBy) line.append(mk('span', 'tag', 'a créé le groupe'));
      who.append(avatar(m.username, 'sm'), line);
      li.append(who);
      if (m.me || !m.admin) {
        const b = mk('button', 'btn tiny danger', 'Retirer'); b.type = 'button';
        b.setAttribute('aria-label', `Retirer ${m.username} de ${g.title}`);
        b.onclick = () => kick(g, m);
        li.append(b);
      }
      ul.append(li);
    }
    card.append(ul);
    return card;
  }));
}

function renderReports() {
  const box = $('reportList');
  if (!reports.length) {
    const empty = mk('div', 'adm-empty-big');
    empty.append(mk('div', 'adm-empty-icon', '🎉'), mk('strong', '', 'Aucun message signalé'), mk('p', 'adm-muted', 'Quand quelqu’un signale un message, il apparaît ici, et tu reçois une alerte dans Papote.'));
    box.replaceChildren(empty);
    return;
  }
  box.replaceChildren(...reports.map((it) => {
    const card = mk('article', 'adm-report');
    const top = mk('header', 'adm-report-top');
    const who = mk('div', 'adm-who');
    const name = mk('div', 'adm-who-text');
    const line = mk('div', 'adm-who-line');
    line.append(mk('strong', '', it.author));
    if (it.pro) line.append(mk('span', 'tag', 'Papote Pro'));
    if (it.banned) line.append(mk('span', 'tag bad', 'Banni'));
    if (it.limited) line.append(mk('span', 'tag warn', 'Demandes d’ami bloquées'));
    if (it.deletedAccount) line.append(mk('span', 'tag', 'Compte supprimé'));
    name.append(line, mk('small', 'adm-muted', `Signalé ${ago(it.at)} par ${it.by.join(', ')}`));
    who.append(avatar(it.author), name);
    top.append(who);
    card.append(top);

    const why = mk('div', 'adm-reasons');
    for (const r of it.reasons) why.append(mk('span', 'tag ' + (URGENT_HELP[r] ? 'bad' : 'warn'), (URGENT_HELP[r] ? '' : '🚩 ') + (REASONS[r] || r)));
    card.append(why);
    for (const r of it.reasons) if (URGENT_HELP[r]) card.append(mk('p', 'adm-info adm-urgent', URGENT_HELP[r]));
    for (const n of it.notes) card.append(mk('blockquote', 'adm-quote', `« ${n} »`));

    // La conversation autour du message signalé
    const conv = mk('div', 'adm-conv');
    const ctx = it.context?.length ? it.context : [{ id: it.msgId, who: it.author, text: it.text }];
    let target = null;
    for (const c of ctx) {
      const isIt = c.id === it.msgId;
      const msg = mk('div', 'adm-msg' + (c.who === it.author ? ' author' : '') + (isIt ? ' reported' : ''));
      msg.append(mk('span', 'adm-msg-who', c.who), mk('span', 'adm-msg-text', c.text || '(vide)'));
      if (isIt) { msg.append(mk('span', 'adm-msg-flag', '🚩 Message signalé')); target = msg; }
      if (c.media && !isIt) {
        const rm = mk('button', 'btn tiny danger', 'Supprimer sans voir'); rm.type = 'button';
        rm.onclick = () => dropMedia(it, c);
        msg.append(rm);
      }
      conv.append(msg);
    }
    if (!ctx.some((c) => c.id === it.msgId)) {
      target = mk('div', 'adm-msg author reported');
      target.append(mk('span', 'adm-msg-who', it.author), mk('span', 'adm-msg-text', it.text || '(vide)'), mk('span', 'adm-msg-flag', '🚩 Message signalé'));
      conv.append(target);
    }
    card.append(conv);
    if (target) requestAnimationFrame(() => { conv.scrollTop = target.offsetTop - conv.clientHeight / 2 + target.offsetHeight / 2; });

    if (it.kept) card.append(mk('p', 'adm-info', '🔒 La photo ou le fichier est gardé 1 an comme preuve. Personne ne peut le voir, même pas toi.'));
    if (it.kept && it.reasons.some((x) => ['enfant', 'intime', 'auto-enfant'].includes(x))) {
      const box = mk('div', 'adm-info adm-urgent');
      const link = mk('a', '', 'internet-signalement.gouv.fr (PHAROS)'); link.href = 'https://www.internet-signalement.gouv.fr'; link.target = '_blank'; link.rel = 'noopener';
      const p = mk('p', '', '⚖️ Si c’est une image sexuelle d’un mineur, la garder peut être interdit par la loi. Un adulte doit contacter vite la police (17) ou ');
      p.append(link, '. Ne regarde pas l’image et ne l’envoie à personne. Garde ce signalement ouvert jusqu’à leur réponse.');
      box.append(p);
      if (it.canDrop) {
        const b = mk('button', 'btn tiny danger', 'Effacer la preuve'); b.type = 'button';
        b.onclick = () => dropEvidence(it);
        box.append(b);
      }
      card.append(box);
    }
    if (it.gone) card.append(mk('p', 'adm-info', 'Ce message a déjà été supprimé.'));

    const acts = mk('footer', 'adm-report-acts');
    const del = mk('button', 'btn danger-solid small', it.gone ? 'Déjà supprimé' : 'Supprimer le message'); del.type = 'button';
    del.disabled = it.gone;
    del.onclick = () => moderate(it, 'delete');
    const ok = mk('button', 'btn ghost small', it.gone ? 'Ranger' : 'Classer (c’est OK)'); ok.type = 'button';
    ok.onclick = () => moderate(it, 'ignore');
    acts.append(del, ok);
    const u = it.authorUid && data.users.find((x) => x.uid === it.authorUid);
    if (u && !u.admin && !u.me) {
      const sep = mk('span', 'adm-sep');
      const b = mk('button', 'btn small ' + (u.banned ? 'ghost' : 'danger'), u.banned ? `Débannir ${u.username}` : `Bannir ${u.username}`); b.type = 'button';
      b.onclick = () => ban(u, !u.banned);
      const w = mk('button', 'btn small danger', 'Supprimer le compte'); w.type = 'button';
      w.onclick = () => wipe(u);
      acts.append(sep, b, w);
    }
    card.append(acts);
    return card;
  }));
}

// ---------- Messages de la page Contact, contestations ----------
const CONTACT_LABEL = { question: '❓ Question', donnees: '🔐 Données personnelles', contester: '⚖️ Contestation', illegal: '🚨 Contenu illégal' };
const drafts = new Map(); // la page se redessine quand ça bouge : on garde les réponses en cours
function renderContacts() {
  const box = $('contactList');
  if (!contacts.length) return box.replaceChildren(mk('p', 'adm-empty', 'Aucun message pour le moment.'));
  box.replaceChildren(...contacts.map((c) => {
    const card = mk('article', 'adm-report');
    const tags = mk('div', 'adm-reasons');
    tags.append(mk('span', 'tag ' + (c.kind === 'illegal' ? 'bad' : 'warn'), CONTACT_LABEL[c.kind] || c.kind));
    if (c.doneAt) tags.append(mk('span', 'tag', 'Répondu'));
    const who = c.username ? `De ${c.username}` : c.name ? `Se présente comme « ${c.name} » (pas vérifié)` : 'Sans pseudo';
    card.append(tags, mk('small', 'adm-muted', `${who} · ${ago(c.at)}`), mk('p', 'adm-contact-text', c.text));
    if (c.doneAt) { card.append(mk('blockquote', 'adm-quote', c.answer)); return card; }
    const label = mk('label', 'adm-dlg-field');
    const text = mk('textarea'); text.rows = 3; text.maxLength = 2000; text.value = drafts.get(c.id) || '';
    text.oninput = () => drafts.set(c.id, text.value);
    label.append(mk('span', '', 'Ta réponse'), text);
    const send = mk('button', 'btn primary small', 'Répondre'); send.type = 'button';
    send.onclick = async () => {
      if (!text.value.trim()) return text.focus();
      send.disabled = true;
      try {
        await api.call('adminAnswer', { contactId: c.id, text: text.value });
        drafts.delete(c.id);
        toast('✅ Réponse envoyée.', 'ok');
        await refresh();
      } catch (err) { send.disabled = false; toast(errText(err), 'bad'); }
    };
    const foot = mk('footer', 'adm-report-acts'); foot.append(send);
    card.append(label, foot);
    return card;
  }));
}

function renderCounts() {
  const n = data?.stats.reports || 0;
  $('navReports').hidden = !n;
  $('navReports').textContent = n;
  const k = data?.stats.contacts || 0;
  $('navContacts').hidden = !k;
  $('navContacts').textContent = k;
  document.title = (n ? `(${n}) ` : '') + 'Papote — tableau de bord admin';
}

function render() {
  if (!data) return;
  renderCounts();
  if (tab === 'home') renderHome();
  if (tab === 'users') renderUsers();
  if (tab === 'groups') renderGroups();
  if (tab === 'reports') renderReports();
  if (tab === 'stats') renderStats();
  // pas pendant qu'on écrit une réponse : le curseur sauterait
  if (tab === 'contacts' && document.activeElement?.tagName !== 'TEXTAREA') renderContacts();
}

// ---------- Statistiques ----------
const HOUR = 3600 * 1000;
const DAYMS = 24 * HOUR;
const nf = (n) => Math.round(n).toLocaleString('fr-FR');
const nf1 = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });
const pl = (n, one, many) => `${nf(n)} ${n > 1 ? many : one}`;
const PERIODS = [
  ['day', 'Aujourd’hui'], ['week', '7 jours'], ['month', '30 jours'], ['year', '12 mois'], ['all', 'Depuis le début'],
];
const KINDS = [
  ['text', '💬', 'Texte'], ['photo', '📷', 'Photos'], ['voice', '🎤', 'Vocaux'], ['file', '📎', 'Fichiers'],
  ['gif', '🎞️', 'GIF'], ['sticker', '🎨', 'Stickers'], ['poll', '📊', 'Sondages'], ['gone', '🗑️', 'Effacés pour tous'],
];
const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
let stats = null;
let period = 'week';
let statsLoading = null;

const midnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
const monthStart = (t, add = 0) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth() + add, 1).getTime(); };
const monthNo = (t) => { const d = new Date(t); return d.getFullYear() * 12 + d.getMonth(); };
const dayNo = (t) => Math.round((midnight(t) - midnight(0)) / DAYMS);
const fmtDay = (t, o = {}) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...o });
const fmtMonth = (t, year) => new Date(t).toLocaleDateString('fr-FR', { month: year ? 'short' : 'long', ...(year ? { year: '2-digit' } : {}) });

function periodFrom(p, now = Date.now()) {
  const today = midnight(now);
  if (p === 'day') return today;
  if (p === 'week') return addDays(today, -6);
  if (p === 'month') return addDays(today, -29);
  if (p === 'year') return monthStart(now, -11);
  return 0;
}

async function loadStats() {
  if (statsLoading) return statsLoading;
  const want = period;
  statsLoading = (async () => {
    try {
      const s = await api.call('adminStats', { from: periodFrom(want) });
      if (want === period) { stats = s; if (tab === 'stats') renderStats(); }
    } finally { statsLoading = null; }
  })();
  return statsLoading;
}

// Une infobulle pour les barres et les cases
const tip = $('tip');
function tipFor(el, text) {
  el.dataset.tip = text;
  el.setAttribute('aria-label', text);
  el.tabIndex = 0;
}
function showTip(el) {
  if (!el?.dataset.tip) { tip.hidden = true; return; }
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  tip.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + 'px';
}
document.addEventListener('pointerover', (e) => showTip(e.target.closest?.('[data-tip]')));
document.addEventListener('focusin', (e) => showTip(e.target.closest?.('[data-tip]')));
addEventListener('scroll', () => { tip.hidden = true; }, true);

function panel(title, sub, ...kids) {
  const p = mk('section', 'adm-panel st-panel');
  const h = mk('div', 'st-panel-head');
  h.append(mk('h2', '', title));
  if (sub) h.append(mk('span', 'adm-muted st-panel-sub', sub));
  p.append(h, ...kids);
  return p;
}

function tile(icon, n, label, sub, cls = '') {
  const c = mk('div', 'adm-stat st-tile ' + cls);
  c.append(mk('span', 'adm-stat-icon', icon), mk('strong', 'adm-stat-n', typeof n === 'number' ? nf(n) : n), mk('span', 'adm-stat-label', label));
  if (sub) c.append(typeof sub === 'string' ? mk('span', 'adm-stat-sub', sub) : sub);
  return c;
}

function trend(now, before) {
  if (!before && !now) return mk('span', 'adm-stat-sub', 'pareil qu’avant');
  if (!before) return mk('span', 'adm-stat-sub st-up', '▲ nouveau');
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return mk('span', 'adm-stat-sub', '= pareil qu’avant');
  return mk('span', 'adm-stat-sub ' + (pct > 0 ? 'st-up' : 'st-down'), `${pct > 0 ? '▲ +' : '▼ '}${pct} % vs avant`);
}

// Un graphique en barres : [{ label, tip, n }]
function barChart(buckets, { every = 1, unit = 'message', units = 'messages' } = {}) {
  const top = Math.max(0, ...buckets.map((b) => b.n));
  const max = Math.max(1, top);
  const wrap = mk('div', 'st-chart');
  const axis = mk('div', 'st-axis');
  axis.append(mk('span', '', top ? nf(max) : ''), mk('span', '', top && max % 2 === 0 ? nf(max / 2) : ''), mk('span', '', '0'));
  const plot = mk('div', 'st-plot');
  plot.style.setProperty('--cols', buckets.length);
  for (const [i, b] of buckets.entries()) {
    const col = mk('div', 'st-col' + (b.now ? ' now' : ''));
    const bar = mk('div', 'st-bar');
    bar.style.height = b.n ? Math.max(2, (b.n / max) * 100) + '%' : '0';
    col.append(bar);
    tipFor(col, `${b.tip} · ${pl(b.n, unit, units)}`);
    const lab = mk('span', 'st-x', i % every === 0 ? b.label : '');
    col.append(lab);
    plot.append(col);
  }
  wrap.append(axis, plot);
  return wrap;
}

function timeline(hours, p, now) {
  const from = periodFrom(p, now);
  let buckets = [];
  let every = 1;
  if (p === 'day') {
    const nowH = new Date(now).getHours();
    buckets = Array.from({ length: 24 }, (_, h) => ({ label: `${h} h`, tip: `De ${h} h à ${h + 1} h`, n: 0, now: h === nowH }));
    for (const [h, n] of hours) if (h * HOUR >= from) buckets[new Date(h * HOUR).getHours()].n += n;
    every = 3;
  } else if (p === 'week' || p === 'month') {
    const days = p === 'week' ? 7 : 30;
    const d0 = dayNo(from);
    buckets = Array.from({ length: days }, (_, i) => {
      const t = addDays(from, i);
      return {
        label: p === 'week' ? new Date(t).toLocaleDateString('fr-FR', { weekday: 'short' }) : fmtDay(t),
        tip: new Date(t).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }),
        n: 0, now: i === days - 1,
      };
    });
    for (const [h, n] of hours) { const i = dayNo(h * HOUR) - d0; if (i >= 0 && i < days) buckets[i].n += n; }
    every = p === 'week' ? 1 : 5;
  } else {
    const start = p === 'year' ? from : monthStart(hours.length ? hours[0][0] * HOUR : now);
    const m0 = monthNo(start);
    const count = monthNo(now) - m0 + 1;
    const showYear = p === 'all' || new Date(start).getFullYear() !== new Date(now).getFullYear();
    buckets = Array.from({ length: count }, (_, i) => {
      const t = monthStart(start, i);
      return { label: fmtMonth(t, showYear), tip: new Date(t).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }), n: 0, now: i === count - 1 };
    });
    for (const [h, n] of hours) { const i = monthNo(h * HOUR) - m0; if (i >= 0 && i < count) buckets[i].n += n; }
    every = count > 14 ? Math.ceil(count / 8) : 1;
  }
  return barChart(buckets, { every });
}

// Jour de la semaine × heure
function heatmap(hours, from) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const [h, n] of hours) {
    if (h * HOUR < from) continue;
    const d = new Date(h * HOUR);
    grid[(d.getDay() + 6) % 7][d.getHours()] += n;
  }
  const max = Math.max(1, ...grid.flat());
  const box = mk('div', 'st-heat');
  box.append(mk('span'));
  for (let h = 0; h < 24; h++) box.append(mk('span', 'st-heat-x', h % 3 === 0 ? `${h}h` : ''));
  grid.forEach((row, d) => {
    box.append(mk('span', 'st-heat-y', WEEKDAYS[d].slice(0, 3) + '.'));
    row.forEach((n, h) => {
      const c = mk('span', 'st-cell');
      const lvl = n ? Math.ceil((n / max) * 5) : 0;
      c.dataset.lvl = lvl;
      tipFor(c, `${WEEKDAYS[d]}, ${h} h – ${h + 1} h · ${pl(n, 'message', 'messages')}`);
      box.append(c);
    });
  });
  const legend = mk('div', 'st-heat-legend');
  legend.append(mk('span', 'adm-muted', 'Moins'));
  for (let l = 0; l <= 5; l++) { const s = mk('span', 'st-cell'); s.dataset.lvl = l; legend.append(s); }
  legend.append(mk('span', 'adm-muted', 'Plus'));
  const wrap = mk('div', 'st-heat-wrap');
  wrap.append(box, legend);
  return wrap;
}

// Barres horizontales : [{ icon, label, n }]
function hbars(rows, total) {
  const list = mk('div', 'st-hbars');
  const max = Math.max(1, ...rows.map((r) => r.n));
  for (const r of rows) {
    const line = mk('div', 'st-hbar');
    const name = mk('span', 'st-hbar-name');
    if (r.icon) name.append(mk('span', 'st-hbar-icon', r.icon));
    name.append(r.label);
    const track = mk('span', 'st-hbar-track');
    const fill = mk('span', 'st-hbar-fill');
    fill.style.width = r.n ? Math.max(1.5, (r.n / max) * 100) + '%' : '0';
    track.append(fill);
    const val = mk('span', 'st-hbar-n', nf(r.n));
    if (total) val.append(mk('small', 'adm-muted', ` ${Math.round((r.n / total) * 100)} %`));
    line.append(name, track, val);
    list.append(line);
  }
  return list;
}

function records(hours, now) {
  if (!hours.length) return mk('p', 'adm-muted', 'Pas encore de messages.');
  const byDay = new Map();
  const byMonth = new Map();
  const byHour = Array(24).fill(0);
  const byWeekday = Array(7).fill(0);
  let total = 0;
  for (const [h, n] of hours) {
    const t = h * HOUR;
    const d = new Date(t);
    total += n;
    const dk = dayNo(t);
    byDay.set(dk, (byDay.get(dk) || 0) + n);
    const mk_ = monthNo(t);
    byMonth.set(mk_, (byMonth.get(mk_) || 0) + n);
    byHour[d.getHours()] += n;
    byWeekday[(d.getDay() + 6) % 7] += n;
  }
  const best = (m) => [...m.entries()].reduce((a, b) => (b[1] > a[1] ? b : a));
  const [bestDay, bestDayN] = best(byDay);
  const [bestMonth, bestMonthN] = best(byMonth);
  const topHour = byHour.indexOf(Math.max(...byHour));
  const topWd = byWeekday.indexOf(Math.max(...byWeekday));
  const days = [...byDay.keys()].sort((a, b) => a - b);
  let longest = 1, run = 1;
  for (let i = 1; i < days.length; i++) {
    run = days[i] === days[i - 1] + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  const today = dayNo(now);
  let current = 0;
  for (let d = byDay.has(today) ? today : today - 1; byDay.has(d); d--) current++;
  const first = hours[0][0] * HOUR;
  const span = Math.max(1, dayNo(now) - dayNo(first) + 1);
  const dayT = (k) => midnight(0) + k * DAYMS + 12 * HOUR; // midi de ce jour-là
  const monthT = (k) => new Date(Math.floor(k / 12), k % 12, 1).getTime();
  const box = mk('div', 'adm-stats st-records');
  box.append(
    tile('🏆', bestDayN, 'record en un jour', fmtDay(dayT(bestDay), { year: 'numeric', weekday: 'long' })),
    tile('📅', bestMonthN, 'record en un mois', new Date(monthT(bestMonth)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })),
    tile('⏰', `${topHour} h`, 'l’heure où on écrit le plus', `${nf(byHour[topHour])} messages entre ${topHour} h et ${topHour + 1} h`),
    tile('🗓️', WEEKDAYS[topWd], 'le jour le plus bavard', `${Math.round((byWeekday[topWd] / total) * 100)} % des messages`),
    tile('🔥', current, current > 1 ? 'jours de suite' : 'jour de suite', current ? 'avec au moins un message (en cours)' : 'personne n’a écrit aujourd’hui ni hier'),
    tile('🥇', longest, 'jours de suite (record)', 'sans un seul jour sans message'),
    tile('📈', nf1(total / span), 'messages par jour', 'en moyenne depuis le début'),
    tile('🐣', fmtDay(first, { year: 'numeric' }), 'premier message', `il y a ${pl(span, 'jour', 'jours')}`),
  );
  return box;
}

function renderStats() {
  const body = $('statsBody');
  if (!stats || !data) { body.replaceChildren(mk('div', 'spinner')); return; }
  const s = stats;
  const now = s.now;
  const hours = s.hours;
  const sumFrom = (a, b = Infinity) => hours.reduce((t, [h, n]) => (h * HOUR >= a && h * HOUR < b ? t + n : t), 0);
  const today = midnight(now);
  const all = sumFrom(0);

  // 1) Les messages, pour chaque durée
  const totals = mk('div', 'adm-stats st-totals');
  const yesterday = sumFrom(addDays(today, -1), today);
  const todayN = sumFrom(today);
  const lastWeek = sumFrom(addDays(today, -6));
  const lastMonth = sumFrom(addDays(today, -29));
  const yearStart = new Date(new Date(now).getFullYear(), 0, 1).getTime();
  totals.append(
    tile('☀️', todayN, 'aujourd’hui', `hier : ${nf(yesterday)}`),
    tile('📆', lastWeek, '7 derniers jours', `${nf1(lastWeek / 7)} par jour`),
    tile('🗓️', lastMonth, '30 derniers jours', `${nf1(lastMonth / 30)} par jour`),
    tile('🎆', sumFrom(yearStart), `en ${new Date(now).getFullYear()}`, 'depuis le 1er janvier'),
    tile('📅', sumFrom(addDays(today, -364)), '12 derniers mois', ''),
    tile('💬', all, 'depuis le début', `${nf(s.all.stored)} encore gardés`, 'st-big'),
  );

  // 2) La période choisie
  const from = periodFrom(period, now);
  const chips = mk('div', 'adm-filters st-periods');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Période');
  for (const [k, label] of PERIODS) {
    const b = mk('button', 'chip' + (k === period ? ' on' : ''), label); b.type = 'button';
    b.setAttribute('aria-pressed', k === period);
    b.onclick = () => { if (period === k) return; period = k; stats = { ...stats, period: null }; renderStats(); loadStats().catch(() => toast(errText({}), 'bad')); };
    chips.append(b);
  }
  const pName = PERIODS.find(([k]) => k === period)[1].toLowerCase();
  const inPeriod = sumFrom(from);
  const daysIn = Math.max(1, Math.ceil((now - (from || midnight(hours[0]?.[0] * HOUR || now))) / DAYMS));
  const prev = from ? sumFrom(from - (now - from), from) : null;
  const newUsers = data.users.filter((u) => u.createdAt >= from).length;
  const prevUsers = from ? data.users.filter((u) => u.createdAt >= from - (now - from) && u.createdAt < from).length : null;
  const p = s.period;
  const kpis = mk('div', 'adm-stats st-kpis');
  kpis.append(
    tile('💬', inPeriod, 'messages', prev == null ? 'depuis le début' : trend(inPeriod, prev)),
    tile('📈', period === 'day' ? nf1(inPeriod / Math.max(1, (now - from) / HOUR)) : nf1(inPeriod / daysIn), period === 'day' ? 'par heure' : 'par jour', 'en moyenne'),
    tile('✍️', p ? p.senders : '…', 'personnes ont écrit', p ? `sur ${nf(data.stats.users)} comptes` : ''),
    tile('🗨️', p ? p.chats : '…', 'conversations actives', 'au moins un message'),
    tile('🐣', newUsers, period === 'all' ? 'comptes créés' : 'nouveaux comptes', prevUsers == null ? '' : trend(newUsers, prevUsers)),
  );

  const parts = [];
  parts.push(panel('Messages envoyés', 'Depuis toujours, y compris les messages effacés ou éphémères', totals));
  const periodHead = mk('div', 'st-period-head');
  periodHead.append(mk('h2', '', 'Sur une période'), chips);
  parts.push(periodHead, kpis);
  parts.push(panel('Messages dans le temps', pName, timeline(hours, period, now)));

  if (p) {
    const kTotal = Object.values(p.kinds).reduce((a, b) => a + b, 0);
    const kindRows = KINDS.map(([k, icon, label]) => ({ icon, label, n: p.kinds[k] || 0 })).filter((r) => r.n || ['text', 'photo'].includes(r.label));
    const split = mk('div', 'st-split');
    const bar = mk('div', 'st-split-bar');
    const g = kTotal ? (p.inGroups / kTotal) * 100 : 0;
    const a = mk('span', 'st-split-a'); a.style.width = (kTotal ? 100 - g : 50) + '%';
    const b2 = mk('span', 'st-split-b'); b2.style.width = (kTotal ? g : 50) + '%';
    tipFor(a, `Seul à seul · ${nf(p.inPrivate)} messages`);
    tipFor(b2, `En groupe · ${nf(p.inGroups)} messages`);
    bar.append(a, b2);
    const leg = mk('div', 'st-legend');
    const li = (cls, label, n) => { const x = mk('span', 'st-leg'); x.append(mk('i', cls), `${label} `, mk('b', '', nf(n)), mk('small', 'adm-muted', kTotal ? ` · ${Math.round((n / kTotal) * 100)} %` : '')); return x; };
    leg.append(li('st-split-a', 'Seul à seul', p.inPrivate), li('st-split-b', 'En groupe', p.inGroups));
    split.append(bar, leg);
    const extra = mk('div', 'st-extra');
    extra.append(
      mk('span', '', `↩️ ${pl(p.replies, 'réponse', 'réponses')} à un message`),
      mk('span', '', `↪️ ${pl(p.fwds, 'message transféré', 'messages transférés')}`),
    );
    const cols = mk('div', 'adm-cols');
    cols.append(
      kTotal ? panel('Sortes de messages', pName, hbars(kindRows, kTotal), split, extra) : panel('Sortes de messages', pName, mk('p', 'adm-muted', 'Aucun message.')),
      panel('Ceux qui écrivent le plus', pName, p.top.length ? topList(p.top) : mk('p', 'adm-muted', 'Personne n’a écrit.')),
    );
    parts.push(cols);
  } else {
    parts.push(mk('div', 'spinner'));
  }
  parts.push(panel('Quand est-ce qu’on écrit ?', `${pName} · chaque case = une heure d’un jour de la semaine`, heatmap(hours, from)));
  parts.push(panel('Records', 'Depuis le début', records(hours, now)));

  // 3) Les comptes
  const users = data.users.filter((u) => !u.banned);
  const seen = (d) => users.filter((u) => u.online || u.lastSeen > now - d * DAYMS).length;
  const acc = mk('div', 'adm-stats');
  acc.append(
    tile('👥', users.length, 'comptes', `${data.stats.banned} banni${data.stats.banned > 1 ? 's' : ''} en plus`),
    tile('🟢', data.stats.online, 'en ligne', 'maintenant'),
    tile('☀️', seen(1), 'venus en 24 h', `${Math.round((seen(1) / Math.max(1, users.length)) * 100)} % des comptes`),
    tile('📆', seen(7), 'venus en 7 jours', `${Math.round((seen(7) / Math.max(1, users.length)) * 100)} % des comptes`),
    tile('🗓️', seen(30), 'venus en 30 jours', ''),
    tile('💤', users.length - seen(30), 'pas venus depuis 30 jours', ''),
    tile('🖼️', s.all.avatars, 'avec une photo de profil', ''),
    tile('💭', s.all.withStatus, 'avec une humeur', ''),
    tile('🔕', s.all.notifOff, 'notifications coupées', `${nf(s.all.devices)} appareils reçoivent les notifs`),
  );
  const m0 = monthStart(now, -11);
  const signups = Array.from({ length: 12 }, (_, i) => {
    const t = monthStart(m0, i);
    return { label: fmtMonth(t, false).slice(0, 4).replace(/\.$/, ''), tip: new Date(t).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }), n: 0, now: i === 11 };
  });
  for (const u of data.users) { const i = monthNo(u.createdAt) - monthNo(m0); if (i >= 0 && i < 12) signups[i].n++; }
  parts.push(panel('Comptes', '', acc, mk('h3', 'st-h3', 'Nouveaux comptes, mois par mois'), barChart(signups, { unit: 'compte créé', units: 'comptes créés' })));

  // 4) Tout le reste
  const misc = mk('div', 'adm-stats');
  const mb = s.all.storage / (1024 * 1024);
  misc.append(
    tile('🤝', s.all.privateChats, 'amitiés', s.all.requests ? `${nf(s.all.requests)} demandes en attente` : 'aucune demande en attente'),
    tile('👪', s.all.groups, 'groupes', s.all.groups ? `${nf1(s.all.groupAvg)} membres en moyenne · max ${s.all.groupMax}` : ''),
    tile('😍', s.all.reactions, 'réactions', ''),
    tile('🗳️', s.all.votes, 'votes aux sondages', ''),
    tile('⭐', s.all.stars, 'messages enregistrés', ''),
    tile('🎨', s.all.stickers, 'stickers créés', ''),
    tile('⏳', s.all.scheduled, 'messages programmés', 'pas encore envoyés'),
    tile('🚫', s.all.blocks, 'blocages', ''),
    tile('💾', mb >= 1024 ? `${nf1(mb / 1024)} Go` : `${nf1(mb)} Mo`, 'de photos et fichiers', `${nf(s.all.files)} fichiers gardés`),
    tile('🚩', s.all.reports, 'messages signalés', `depuis le début · ${nf(data.stats.reports)} à traiter`),
  );
  const morePanels = mk('div', 'adm-cols');
  const emo = mk('div', 'st-emojis');
  for (const e of s.all.emojis) {
    const x = mk('span', 'st-emoji');
    x.append(mk('span', 'st-emoji-e', e.emoji), mk('b', '', nf(e.n)));
    emo.append(x);
  }
  const reasonRows = Object.entries(s.all.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: REASONS[k] || k, n }));
  morePanels.append(
    panel('Réactions préférées', 'Depuis le début', s.all.emojis.length ? emo : mk('p', 'adm-muted', 'Pas encore de réactions.')),
    panel('Pourquoi on signale', 'Depuis le début', reasonRows.length ? hbars(reasonRows, s.all.reports) : mk('p', 'adm-muted', 'Aucun signalement. 🎉')),
  );
  parts.push(panel('Tout le reste', 'En ce moment', misc), morePanels);

  body.replaceChildren(...parts);
}

function topList(top) {
  const list = mk('ol', 'st-top');
  const max = top[0].n;
  top.forEach((t, i) => {
    const li = mk('li', 'st-top-row');
    const rank = mk('span', 'st-rank', i < 3 ? ['🥇', '🥈', '🥉'][i] : String(i + 1));
    const who = mk('button', 'adm-mini-who'); who.type = 'button';
    who.append(avatar(t.username, 'sm'), mk('span', 'adm-mini-name', t.username));
    who.onclick = () => { $('userSearch').value = t.username; show('users'); };
    const track = mk('span', 'st-hbar-track');
    const fill = mk('span', 'st-hbar-fill'); fill.style.width = (t.n / max) * 100 + '%';
    track.append(fill);
    li.append(rank, who, track, mk('span', 'st-hbar-n', nf(t.n)));
    list.append(li);
  });
  return list;
}

// ---------- Onglets ----------
function show(name, push = true) {
  tab = name;
  closeMenu();
  document.querySelectorAll('[data-tab]').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === name);
    b.setAttribute('aria-selected', b.dataset.tab === name);
  });
  document.querySelectorAll('.adm-view').forEach((v) => { v.hidden = v.id !== 'view-' + name; });
  if (push && location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  render();
  if (name === 'groups') refresh().catch(() => toast(errText({}), 'bad')); // les groupes changent sans prévenir cette page
  if (name === 'stats') loadStats().catch(() => toast(errText({}), 'bad'));
  scrollTo(0, 0);
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.filter; renderUsers(); }));
$('userSearch').addEventListener('input', renderUsers);
$('groupSearch').addEventListener('input', renderGroups);
$('themeBtn').addEventListener('click', () => window.PapoteTheme.set({ theme: window.PapoteTheme.isDark() ? 'light' : 'dark' }));

// ---------- Charger ----------
let loading = null;
async function refresh() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const [o, r, g, c] = await Promise.all([api.call('adminOverview'), api.call('adminReports'), api.call('adminGroups'), api.call('adminContacts')]);
      data = o; reports = r; groups = g; contacts = c;
      render();
    } finally { loading = null; }
  })();
  return loading;
}

function gate(title, text) {
  $('gateSpin').hidden = true;
  $('gateTitle').textContent = title;
  $('gateText').textContent = text;
  $('gateMsg').hidden = false;
  $('gate').hidden = false;
  $('app').hidden = true;
}

let started = false;
async function onReady() {
  $('offline').hidden = true;
  try {
    await refresh();
  } catch (err) {
    if (err.code === 'refused') return gate('Réservé à l’admin', 'Cette page est seulement pour l’admin de Papote.');
    if (!started) return gate('Oups', 'Le tableau de bord n’a pas pu charger. Recharge la page.');
    return;
  }
  if (!started) {
    started = true;
    $('gate').hidden = true;
    $('app').hidden = false;
    const want = location.hash.slice(1);
    show(['home', 'stats', 'reports', 'users', 'groups', 'contacts', 'help'].includes(want) ? want : 'home', false);
  }
}

let soon = null;
function refreshSoon() { clearTimeout(soon); soon = setTimeout(() => refresh().catch(() => {}), 400); }

function onServer(ev) {
  switch (ev.t) {
    case 'ready': onReady(); break;
    case 'offline': $('offline').hidden = false; break;
    case 'reports':
      if (data && ev.count > data.stats.reports) toast('🚩 Nouveau message signalé', 'hot');
      refreshSoon();
      break;
    case 'personGone': case 'person': refreshSoon(); break;
    case 'loggedOut':
      gate(ev.banned ? 'Compte suspendu' : 'Déconnecté', 'Reconnecte-toi dans Papote, puis reviens ici.');
      break;
    default: break;
  }
}

(async () => {
  let me = null;
  try { me = await api.me(); } catch { return gate('Pas de connexion', 'Vérifie ton internet, puis recharge la page.'); }
  if (!me) return gate('Connecte-toi d’abord', 'Connecte-toi dans Papote avec ton compte admin, puis reviens ici.');
  api.connect(onServer);
  // « En ligne » et « vu il y a… » restent à jour
  setInterval(() => { if (started && !document.hidden) { refresh().catch(() => {}); if (tab === 'stats') loadStats().catch(() => {}); } }, 30000);
  document.addEventListener('visibilitychange', () => { if (started && !document.hidden) refresh().catch(() => {}); });
})();
