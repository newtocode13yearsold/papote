// admin.js — le tableau de bord de l'admin de Papote (/admin.html).
// Il utilise la même connexion que Papote (api.js). Le serveur vérifie à chaque action
// que c'est bien l'admin : cette page ne donne aucun pouvoir à quelqu'un d'autre.
import { api } from './api.js';

const $ = (id) => document.getElementById(id);
function mk(tag, cls = '', text = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}

const REASONS = {
  harcelement: 'Harcèlement, insultes ou moqueries',
  intime: 'Photo intime ou gênante de quelqu’un',
  menace: 'Menace ou violence',
  haine: 'Racisme ou haine',
  autre: 'Autre chose qui ne respecte pas les règles',
};
const ERRORS = {
  refused: 'Impossible : on ne peut pas faire ça à soi-même ni à un admin.',
  'not-found': 'Ce compte ou ce message n’existe plus.',
  network: 'Pas de connexion. Réessaie.',
  'too-many': 'Trop d’essais. Attends un peu.',
};
const errText = (err) => ERRORS[err?.code] || 'Ça n’a pas marché. Réessaie.';

let data = null;      // { users, stats }
let reports = [];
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

// ---------- Les actions ----------
async function ban(u, banned) {
  if (banned) {
    const okd = await ask({
      icon: '⛔', title: `Bannir ${u.username} ?`, ok: 'Bannir', danger: true,
      text: [
        `${u.username} sera déconnecté partout et ne pourra plus se reconnecter. On ne peut plus le trouver en cherchant son pseudo.`,
        'Ses messages restent (ils peuvent servir de preuve). Tu pourras le débannir plus tard.',
      ],
    });
    if (!okd) return;
  }
  try {
    await api.call('adminBan', { other: u.uid, banned });
    toast(banned ? `⛔ ${u.username} est banni.` : `✅ ${u.username} n’est plus banni.`, 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
}

async function wipe(u) {
  const okd = await ask({
    icon: '🗑️', title: `Supprimer ${u.username} pour toujours ?`, ok: 'Supprimer pour toujours', danger: true, typeName: u.username,
    text: [
      'Son compte, ses conversations seul à seul, ses messages dans les groupes, sa photo et ses stickers seront effacés.',
      mk('p', 'adm-warn', 'On ne pourra pas revenir en arrière.'),
      'Les signalements et les preuves sont gardés. Dans un cas grave, bannis plutôt : ses messages restent comme preuve.',
    ],
  });
  if (!okd) return;
  try {
    await api.call('adminDelete', { other: u.uid });
    toast(`🗑️ Le compte de ${u.username} est supprimé.`, 'ok');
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

async function moderate(it, action) {
  if (action === 'delete') {
    const okd = await ask({
      icon: '🧹', title: 'Supprimer ce message ?', ok: 'Supprimer le message', danger: true,
      text: `Le message de ${it.author} disparaît pour tout le monde. Le signalement est rangé dans les « traités ».`,
    });
    if (!okd) return;
  }
  try {
    await api.call('adminModerate', { msgId: it.msgId, action });
    toast(action === 'delete' ? '🧹 Message supprimé.' : '✅ Signalement classé.', 'ok');
    await refresh();
  } catch (err) { toast(errText(err), 'bad'); }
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
    ['💬', s.messagesToday, 'messages', 'dans les dernières 24 h'],
    ['👪', s.groups, 'groupes', ''],
    ['🚩', s.reports, 'à traiter', `${s.reportsDone} déjà traités`, () => show('reports'), s.reports ? 'hot' : ''],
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
  for (const t of ['Pseudo', 'Inscrit', 'Vu', 'Signalé', '']) head.append(mk('span', '', t));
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
    row.append(
      who,
      Object.assign(mk('span', 'adm-cell', day(u.createdAt)), { title: 'Inscrit' }),
      Object.assign(mk('span', 'adm-cell' + (u.online ? ' ok' : ''), u.online ? '● en ligne' : ago(u.lastSeen)), { title: 'Vu' }),
      Object.assign(mk('span', 'adm-cell' + (u.reported ? ' warn' : ' none'), u.reported ? plural(u.reported, 'fois', 'fois') : '—'), { title: 'Signalé' }),
      quick,
    );
    return row;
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
    if (it.banned) line.append(mk('span', 'tag bad', 'Banni'));
    if (it.deletedAccount) line.append(mk('span', 'tag', 'Compte supprimé'));
    name.append(line, mk('small', 'adm-muted', `Signalé ${ago(it.at)} par ${it.by.join(', ')}`));
    who.append(avatar(it.author), name);
    top.append(who);
    card.append(top);

    const why = mk('div', 'adm-reasons');
    for (const r of it.reasons) why.append(mk('span', 'tag warn', '🚩 ' + (REASONS[r] || r)));
    card.append(why);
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

function renderCounts() {
  const n = data?.stats.reports || 0;
  $('navReports').hidden = !n;
  $('navReports').textContent = n;
  document.title = (n ? `(${n}) ` : '') + 'Papote — tableau de bord admin';
}

function render() {
  if (!data) return;
  renderCounts();
  if (tab === 'home') renderHome();
  if (tab === 'users') renderUsers();
  if (tab === 'reports') renderReports();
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
  scrollTo(0, 0);
}
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
document.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.filter; renderUsers(); }));
$('userSearch').addEventListener('input', renderUsers);
$('themeBtn').addEventListener('click', () => window.PapoteTheme.set({ theme: window.PapoteTheme.isDark() ? 'light' : 'dark' }));

// ---------- Charger ----------
let loading = null;
async function refresh() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const [o, r] = await Promise.all([api.call('adminOverview'), api.call('adminReports')]);
      data = o; reports = r;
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
    show(['home', 'reports', 'users', 'help'].includes(want) ? want : 'home', false);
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
  setInterval(() => { if (started && !document.hidden) refresh().catch(() => {}); }, 30000);
  document.addEventListener('visibilitychange', () => { if (started && !document.hidden) refresh().catch(() => {}); });
})();
