// Les fenêtres de Papote Pro : profil, statut, invitations, réglages de l'espace, canaux, rappels, recherche…
// et les panneaux de droite (infos du canal, profil d'une personne).
import { api } from '../api.js';
import { S, A, ask, did, chan, space, person, nameOf, avatar, face, isBoss, canPost, chanName, chanLabel, dmOthers, rememberPeople, errorText, logoOf } from './etat.js';
import { h, put, fill, icon, iconBtn, btn, when, toast, menu, dialog, confirmBox, field, emojiPicker, copyText, plain, plural, localClock, minToTime, timeToMin, isoDay, dayStart } from './outils.js';
import { sendMsg, renderMsg } from './messages.js';
import { workText, openDm, loadTasks } from './vues.js';
import { meetsOf, meetEnd, openMeet } from './agenda.js';

const submitBtn = (label) => h('button', { class: 'btn main', type: 'submit' }, label);
// Un formulaire dans une fenêtre. onsave renvoie true quand c'est bon (la fenêtre se ferme).
function formDialog({ title, cls, fields, save, onsave, extra }) {
  const b = submitBtn(save);
  const form = h('form', { class: 'form', onsubmit: async (e) => { e.preventDefault(); b.disabled = true; const ok = await onsave(); b.disabled = false; if (ok) d.close(); } }, fields, h('div', { class: 'row end' }, extra, b));
  const d = dialog({ title, cls, body: form });
  form.querySelector('input:not([type=checkbox]):not([type=radio]):not([hidden]),textarea')?.focus();
  return d;
}
const text = (value = '', max = 80, props = {}) => h('input', { type: 'text', value, maxlength: String(max), ...props });

// ---------- Mon profil pro ----------
// here : l'espace dont on veut changer le poste (on arrive directement sur sa ligne)
export function profileForm(onsaved, label, here = null) {
  const p = S.me;
  let zones = [];
  try { zones = Intl.supportedValuesOf('timeZone'); } catch {}
  const tzHere = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris';
  const tzNow = p.needsProfile ? tzHere : p.tz;
  zones = [...new Set([tzNow, tzHere, ...zones])];
  const f = {
    name: text(p.needsProfile ? '' : p.name, 60, { required: true, minlength: '2', autocomplete: 'name', placeholder: 'Camille Martin' }),
    title: text(p.title, 80, { autocomplete: 'organization-title', placeholder: 'Graphiste, cheffe de projet, élève…' }),
    company: text(p.company, 80, { autocomplete: 'organization', placeholder: 'Entreprise, école, association…' }),
    phone: h('input', { type: 'tel', value: p.phone, maxlength: '30', autocomplete: 'tel', placeholder: '06 12 34 56 78' }),
    bio: h('textarea', { rows: '3', maxlength: '500', value: p.bio, placeholder: 'Sur quoi on peut te demander de l’aide' }),
    tz: h('select', null, zones.map((z) => h('option', { value: z, selected: z === tzNow }, z.replace(/_/g, ' ')))),
    start: h('input', { type: 'time', value: minToTime(p.workStart), required: true }), end: h('input', { type: 'time', value: minToTime(p.workEnd), required: true }),
    quiet: h('input', { type: 'checkbox', checked: p.quiet }),
    rules: h('input', { type: 'checkbox', required: true }),
  };
  const days = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d, i) => {
    const c = h('input', { type: 'checkbox', checked: p.workDays.includes(String(i + 1)), value: String(i + 1) });
    return h('label', { class: 'day1', title: ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'][i] }, c, h('span', null, d));
  });
  // Plusieurs espaces : un poste et une entreprise pour chacun. Une case vide montre en gris ce qui sera affiché.
  const jobs = S.spaces.length > 1 ? S.spaces.map((s) => {
    const m = s.members.find((x) => x.uid === p.uid) || {};
    return { s, title: text(m.title, 80, { autocomplete: 'off' }), company: text(m.company, 80, { autocomplete: 'off' }) };
  }) : [];
  const usual = () => { for (const j of jobs) { j.title.placeholder = f.title.value.trim() || 'Ton poste ici'; j.company.placeholder = f.company.value.trim() || 'Pour qui tu travailles ici'; } };
  f.title.addEventListener('input', usual); f.company.addEventListener('input', usual); usual();
  if (here) setTimeout(() => { const j = jobs.find((x) => x.s.id === here); (j?.title || f.title).focus({ preventScroll: true });
    // Seul le contenu de la fenêtre défile : son titre reste en haut
    const card = j?.title.closest('.jobcard'), body = card?.closest('.dlg-body');
    if (body) body.scrollTop += card.getBoundingClientRect().top - body.getBoundingClientRect().top - 70;
  });
  const save = submitBtn(label);
  return h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    save.disabled = true;
    if (!S.rulesOk && await did('acceptRules')) S.rulesOk = true;
    const ok = S.rulesOk && await did('saveProfile', { profile: {
      name: f.name.value, title: f.title.value, company: f.company.value, phone: f.phone.value, bio: f.bio.value, tz: f.tz.value,
      workStart: timeToMin(f.start.value), workEnd: timeToMin(f.end.value), workDays: days.map((l) => l.firstChild).filter((c) => c.checked).map((c) => c.value).join(''), quiet: f.quiet.checked,
    }, jobs: jobs.map((j) => ({ spaceId: j.s.id, title: j.title.value, company: j.company.value })) });
    save.disabled = false;
    if (ok) onsaved();
  } },
  field('Nom complet', f.name, 'C’est le nom que tes collègues voient, à la place de ton pseudo.'),
  h('div', { class: 'two' }, field('Poste ou rôle', f.title), field('Entreprise ou organisation', f.company)),
  jobs.length ? h('fieldset', null, h('legend', null, 'Dans chaque espace'), h('p', { class: 'mute' }, 'Ton poste ou ton entreprise change selon le projet ? Écris-les ici : seuls les membres de cet espace les voient. Une case vide garde ce que tu as mis au-dessus.'),
    jobs.map((j) => h('div', { class: 'jobcard', 'data-color': j.s.color, role: 'group', 'aria-label': j.s.name }, h('b', null, j.s.name), h('div', { class: 'two' }, field('Poste ou rôle', j.title), field('Entreprise ou organisation', j.company)))))
    : h('p', { class: 'mute' }, 'Quand tu seras dans plusieurs espaces, tu pourras mettre un poste et une entreprise différents dans chacun.'),
  h('div', { class: 'two' }, field('Téléphone (si tu veux)', f.phone), field('Fuseau horaire', f.tz)),
  h('fieldset', null, h('legend', null, 'Quand tu travailles'), h('div', { class: 'row wrap' }, h('div', { class: 'days' }, days), h('span', { class: 'row' }, 'de', f.start, 'à', f.end)),
    h('label', { class: 'check' }, f.quiet, h('span', null, 'Pas de notification en dehors de ces horaires'))),
  field('À propos', f.bio),
  h('p', { class: 'mute' }, 'Seuls les membres de tes espaces de travail voient ce profil. Tes amis de Papote ne le voient pas.'),
  S.rulesOk ? null : h('label', { class: 'check' }, f.rules, h('span', null, 'J’accepte ', h('a', { href: '/conditions', target: '_blank' }, 'les conditions d’utilisation'), ' de Papote.')),
  h('div', { class: 'row end' }, save));
}
export function profileDialog(here = null) {
  const d = dialog({ title: 'Mon profil pro', body: [
    h('div', { class: 'row idline' }, avatar(S.me.uid, 'l'), h('span', null, h('strong', null, `@${S.me.username}`), h('small', null, 'Ta photo, ton pseudo et ton mot de passe se changent dans ', h('a', { href: '/?amis' }, 'Papote'), '.'))),
    profileForm(() => { d.close(); toast('Profil enregistré'); }, 'Enregistrer', here),
  ] });
}

export function statusDialog() {
  let emoji = S.me.emoji;
  const face = h('button', { type: 'button', class: 'face', 'aria-label': 'Choisir un emoji', onclick: () => emojiPicker(face, (e) => { emoji = e; face.textContent = e; }) }, emoji || '🙂');
  const input = text(S.me.status, 80, { placeholder: 'Qu’est-ce que tu fais ?', 'aria-label': 'Statut' });
  const until = h('select', { 'aria-label': 'Effacer le statut' }, [['0', 'Ne pas effacer'], ['30', 'Dans 30 minutes'], ['60', 'Dans 1 heure'], ['240', 'Dans 4 heures'], ['day', 'Ce soir'], ['week', 'Dimanche soir']].map(([v, l]) => h('option', { value: v }, l)));
  const preset = (e, t, u) => h('button', { type: 'button', onclick: () => { emoji = e; face.textContent = e; input.value = t; until.value = u; } }, h('span', null, e), t);
  const end = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59).getTime();
  const getUntil = () => (until.value === '0' ? null : until.value === 'day' ? end(new Date()) : until.value === 'week' ? end(new Date(Date.now() + ((7 - new Date().getDay()) % 7) * 864e5)) : Date.now() + Number(until.value) * 6e4);
  const d = formDialog({
    title: 'Mon statut', cls: 'small', save: 'Enregistrer',
    fields: [h('div', { class: 'row' }, face, input), h('div', { class: 'presets' }, preset('📅', 'En rendez-vous', '60'), preset('🎧', 'Concentré, réponse plus tard', '240'), preset('🍽️', 'Pause déjeuner', '60'), preset('🏠', 'En télétravail', 'day'), preset('🤒', 'Malade', 'day'), preset('🌴', 'En congé', 'week')), field('Effacer', until)],
    extra: S.me.status || S.me.emoji ? btn('Retirer le statut', async () => { if (await did('setStatus', { emoji: '', status: '' })) d.close(); }, 'ghost left') : null,
    onsave: () => did('setStatus', { emoji: input.value.trim() || emoji !== '🙂' ? emoji || '💬' : '', status: input.value, until: getUntil() }),
  });
}

// ---------- Notifications sur cet appareil ----------
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export async function pushOn(askFirst = false) {
  if (!canPush || !S.pushKey) return false;
  if (Notification.permission === 'default' && askFirst) await Notification.requestPermission();
  if (Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(S.pushKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    const old = sub?.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey);
    if (sub && (!old || old.some((b, i) => b !== key[i]))) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    await api.call('pushSub', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    return true;
  } catch (err) { console.warn('push', err); return false; }
}
function notifItems() {
  const dnd = S.me.dndUntil > Date.now();
  const pause = (at) => did('setNotif', { dndUntil: at });
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.getTime(); };
  return [
    { title: dnd ? `En pause jusqu’à ${when(S.me.dndUntil)}` : 'Mettre les notifications en pause' },
    dnd ? { icon: 'bell', label: 'Arrêter la pause', run: () => pause(0) } : null,
    { icon: 'clock', label: '30 minutes', run: () => pause(Date.now() + 18e5) }, { icon: 'clock', label: '2 heures', run: () => pause(Date.now() + 72e5) }, { icon: 'clock', label: 'Jusqu’à demain matin', run: () => pause(tomorrow()) },
    '-',
    canPush && Notification.permission !== 'granted' && { icon: 'bell', label: 'Activer sur cet appareil', run: async () => toast(await pushOn(true) ? 'Notifications activées sur cet appareil' : 'Ton navigateur bloque les notifications : autorise-les dans ses réglages.') },
    { icon: S.me.notifOff ? 'bell' : 'belloff', label: S.me.notifOff ? 'Rallumer les notifications' : 'Tout couper, partout', run: () => did('setNotif', { off: !S.me.notifOff }) },
  ];
}
// ---------- L'appli : l'installer, et la recharger pour avoir la dernière version ----------
export const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// Le navigateur propose souvent d'installer d'un clic. Sinon (iPhone, Firefox, appli déjà installée…), on montre comment faire.
export function installApp() {
  const ready = window.__proInstall;
  if (ready) { window.__proInstall = null; ready.prompt(); return; }
  const ua = navigator.userAgent;
  const url = `${location.origin}/pro/`;
  const steps = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
    ? ['Ouvre ce lien dans Safari.', 'Touche le bouton Partager (un carré avec une flèche vers le haut).', 'Choisis « Sur l’écran d’accueil », puis « Ajouter ».']
    : /android/i.test(ua) ? ['Ouvre ce lien dans Chrome.', 'Touche le menu ⋮ en haut à droite.', 'Choisis « Ajouter à l’écran d’accueil », puis « Installer ».']
      : /firefox/i.test(ua) ? ['Ouvre ce lien dans Chrome ou Edge : Firefox ne sait pas installer d’applis sur ordinateur.']
        : /edg\//i.test(ua) ? ['Ouvre le menu … en haut à droite.', 'Choisis « Applications », puis « Installer ce site en tant qu’application ».']
          : ['Ouvre le menu ⋮ en haut à droite.', 'Choisis « Caster, enregistrer et partager », puis « Installer la page en tant qu’application ».'];
  // Chrome attend un clic et une trentaine de secondes avant de proposer l'installation : le bouton arrive dès que c'est prêt
  const now = h('div', { class: 'row', hidden: true }, btn('Installer maintenant', () => { d.close(); installApp(); }, 'main'));
  const how = h('ol', { class: 'howto' }, steps.map((t) => h('li', null, t)));
  const ready1 = () => { now.hidden = false; how.hidden = true; };
  window.addEventListener('beforeinstallprompt', ready1, { once: true });
  const d = dialog({ title: 'Installer Papote Pro', cls: 'small', body: [now, how,
    h('div', { class: 'row' }, h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Lien de Papote Pro', onfocus: (e) => e.target.select() }), btn('Copier le lien', () => copyText(url), 'main')),
    h('p', { class: 'mute' }, 'Tu l’installes une seule fois. Pour avoir les nouveautés, il suffit de recharger la page.')] });
}
export function meMenu(anchor) {
  menu(anchor, [
    { title: `@${S.me.username}` },
    { icon: 'smile', label: S.me.status || S.me.emoji ? `${S.me.emoji} ${S.me.status}` : 'Choisir un statut', run: statusDialog },
    { icon: 'user', label: 'Mon profil pro', run: () => profileDialog() },
    { icon: 'bell', label: 'Notifications', hint: S.me.notifOff ? 'coupées' : S.me.dndUntil > Date.now() ? 'en pause' : '', run: () => setTimeout(() => menu(anchor, notifItems())) },
    { icon: 'sun', label: 'Mode jour ou nuit', hint: { auto: 'auto', light: 'jour', dark: 'nuit' }[window.ProTheme.get()], run: () => setTimeout(() => menu(anchor, [['auto', 'Comme l’appareil'], ['light', 'Jour'], ['dark', 'Nuit']].map(([v, l]) => ({ label: l, on: window.ProTheme.get() === v, run: () => window.ProTheme.set(v) })))) },
    !installed() && { icon: 'dl', label: 'Installer l’appli', run: installApp },
    { icon: 'reload', label: 'Recharger', hint: 'dernière version', run: () => location.reload() },
    '-',
    { icon: 'wave', label: 'Aller sur Papote (amis)', run: () => { location.href = '/?amis'; } },
    { icon: 'out', label: 'Se déconnecter', danger: true, run: A.logout },
  ]);
}

// ---------- Espaces ----------
export const COLORS = [['sapin', 'Vert sapin'], ['marine', 'Bleu marine'], ['prune', 'Prune'], ['framboise', 'Framboise'], ['brique', 'Brique'], ['ocre', 'Ocre'], ['olive', 'Olive'], ['ardoise', 'Ardoise']];
function colorPick(value) {
  const box = h('div', { class: 'colors', role: 'radiogroup', 'aria-label': 'Couleur' }, COLORS.map(([c, l]) => h('label', { title: l, 'data-color': c }, h('input', { type: 'radio', name: 'color', value: c, checked: c === value, 'aria-label': l }), h('span'))));
  return { box, get: () => box.querySelector(':checked').value };
}
export function newSpaceDialog() {
  const name = text('', 50, { required: true, minlength: '2', placeholder: 'Studio Martin, Club robotique…' });
  const about = text('', 200, { placeholder: 'À quoi sert cet espace ?' });
  const used = S.spaces.map((s) => s.color);
  const color = colorPick(COLORS.map(([c]) => c).find((c) => !used.includes(c)) || 'sapin');
  formDialog({ title: 'Nouvel espace de travail', cls: 'small', save: 'Créer l’espace', fields: [field('Nom', name), field('Description', about), h('div', { class: 'field' }, h('span', null, 'Couleur de la chemise'), color.box)], onsave: async () => {
    const r = await ask('createSpace', { name: name.value, about: about.value, color: color.get() });
    if (r) { A.go({ spaceId: r.id, view: 'today' }); setTimeout(inviteDialog, 250); } // un espace vide ne sert à rien : on propose tout de suite d'inviter
    return !!r;
  } });
}
const inviteUrl = (s) => `${location.origin}/pro/#rejoindre=${s.code}`;
export function inviteDialog() {
  const s = space();
  if (!s.code) { toast(s.invite === 'off' ? 'Les invitations sont fermées dans cet espace.' : 'Seuls les admins peuvent inviter ici.'); return; }
  const url = inviteUrl(s);
  dialog({ title: `Inviter dans ${s.name}`, cls: 'small', body: [
    h('section', { class: 'part' }, h('h3', null, 'Tes amis Papote'), friendList(s)),
    h('section', { class: 'part' }, h('h3', null, 'Quelqu’un d’autre'),
    h('p', { class: 'mute' }, 'Envoie ce lien. La personne se connecte avec son compte Papote, ou en crée un.'),
    h('div', { class: 'row' }, h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Lien d’invitation', onfocus: (e) => e.target.select() }), btn('Copier le lien', () => copyText(url, 'Lien copié'), 'main')),
    navigator.share ? btn('Partager autrement', () => navigator.share({ title: s.name, text: `Rejoins ${s.name} sur Papote Pro`, url }).catch(() => {}), 'ghost') : null,
    h('p', { class: 'mute' }, 'Toute personne qui a ce lien peut entrer.', isBoss(s) ? ' S’il se retrouve au mauvais endroit, crée-en un nouveau : l’ancien ne marchera plus.' : ''),
    isBoss(s) ? btn('Créer un nouveau lien', async () => { if (await did('newCode', { spaceId: s.id })) { document.querySelector('dialog[open]')?.close(); setTimeout(inviteDialog, 150); } }, 'ghost small') : null),
  ] });
}
// Mes amis de Papote, avec un bouton pour chacun. L'invitation part dans notre conversation Papote.
function friendList(s) {
  const box = h('div', { class: 'load' });
  let list = [];
  const input = h('input', { type: 'search', placeholder: 'Chercher un ami', 'aria-label': 'Chercher un ami', oninput: () => paint() });
  const rows = h('div', { class: 'picklist friends' });
  const paint = () => {
    const inside = new Set((space(s.id)?.members || []).map((m) => m.uid));
    const found = list.filter((f) => plain(f.username).includes(plain(input.value)));
    fill(rows, found.length ? found.map((f) => {
      const state = inside.has(f.uid) ? 'in' : f.state;
      return h('div', { class: 'line' }, face({ ...f, name: f.username }), h('span', { class: 'grow' }, h('strong', null, f.username), state ? h('small', null, state === 'in' ? 'Déjà dans l’espace' : 'Invitation envoyée') : null),
        state === 'in' ? icon('check') : state === 'asked' ? (f.mayCancel ? btn('Annuler', (e) => act(e, f, 'cancelInvite', ''), 'ghost small', { 'aria-label': `Annuler l’invitation de ${f.username}` }) : null)
          : btn('Inviter', (e) => act(e, f, 'inviteFriend', 'asked'), 'main small', { 'aria-label': `Inviter ${f.username}` }));
    }) : h('p', { class: 'mute' }, 'Aucun ami avec ce pseudo.'));
  };
  const act = async (e, f, op, state) => {
    e.currentTarget.disabled = true;
    if (await did(op, { spaceId: s.id, other: f.uid })) { f.state = state; f.mayCancel = true; if (state) toast(`${f.username} a reçu ton invitation dans Papote`); }
    paint();
  };
  ask('friends', { spaceId: s.id }).then((l) => {
    list = (l || []).sort((a, b) => (a.state === 'in') - (b.state === 'in'));
    box.className = 'pickbox';
    if (!list.length) { fill(box, h('p', { class: 'mute' }, l ? 'Tu n’as pas encore d’amis sur Papote. Utilise le lien juste en dessous.' : 'La liste ne s’est pas chargée. Ferme cette fenêtre et réessaie.')); return; }
    fill(box, h('p', { class: 'mute' }, 'Ton invitation arrive dans votre conversation Papote.'), list.length > 6 ? input : null, rows);
    paint();
  });
  return box;
}
// Les invitations que j'ai reçues
export function inviteCards() {
  return h('div', { class: 'invites' }, S.invites.map((i) => h('div', { class: 'invite', 'data-color': i.color },
    h('small', null, `${i.by} t’invite dans`), h('strong', null, i.name), i.about ? h('p', null, i.about) : null, h('small', null, plural(i.count, 'membre')),
    h('div', { class: 'row' }, btn('Rejoindre', async (e) => { const b = e.currentTarget; b.disabled = true; const r = await ask('joinSpace', { code: i.code }); if (r) A.go({ spaceId: r.id, view: 'today' }); else b.disabled = false; }, 'mark'),
      btn('Refuser', async () => { if (await confirmBox({ title: `Refuser d’entrer dans ${i.name} ?`, text: `${i.by} pourra t’inviter à nouveau.`, yes: 'Refuser' })) did('refuseInvite', { code: i.code }); }, 'clear')))));
}
export function joinDialog(code) {
  const box = h('div', { class: 'load' });
  const d = dialog({ title: 'Rejoindre un espace', cls: 'small', body: box });
  const start = () => {
    const input = text('', 200, { placeholder: 'Colle le lien d’invitation', required: true });
    box.className = 'form';
    fill(box, h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); look(input.value.trim().split('rejoindre=').pop().slice(0, 40)); } }, field('Lien d’invitation', input, 'Demande-le à quelqu’un de l’équipe.'), h('div', { class: 'row end' }, submitBtn('Continuer'))));
    input.focus();
  };
  const look = async (c) => {
    let p;
    try { p = await api.call('invitePreview', { code: c }); } catch (err) { toast(err.code === 'not-found' ? 'Ce lien ne marche plus, ou il est réservé à quelqu’un d’autre. Demandes-en un nouveau.' : errorText(err)); start(); return; }
    if (p.member) { d.close(); A.go({ spaceId: p.id, view: 'today' }); return; }
    box.className = 'form';
    fill(box, h('div', { class: 'invite', 'data-color': p.color }, h('strong', null, p.name), p.about ? h('p', null, p.about) : null, h('small', null, `Créé par ${p.by}, ${plural(p.count, 'membre')}`)),
      h('p', { class: 'mute' }, 'Les membres verront ton profil pro (nom, poste, téléphone si tu l’as mis).'),
      h('div', { class: 'row end' }, btn('Annuler', () => d.close(), 'ghost'), btn(`Entrer dans ${p.name}`, async (e) => { e.target.disabled = true; const r = await ask('joinSpace', { code: c }); if (r) { d.close(); A.go({ spaceId: r.id, view: 'today' }); } else e.target.disabled = false; }, 'main')));
  };
  if (code) look(code); else start();
}
// Le logo de l'espace : réduit ici, puis enregistré tout de suite
async function smallImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 192, hh = img.naturalHeight || 192, k = Math.min(1, 192 / Math.max(w, hh));
    const canvas = h('canvas', { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(hh * k)) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}
function logoField(id) {
  const box = h('div', { class: 'row wrap' });
  const paint = (logo = space(id).logo) => fill(box, h('span', { class: 'spdemo' }, logoOf({ ...space(id), logo })), btn(logo ? 'Changer l’image' : 'Choisir une image', () => input.click(), 'ghost small'), logo ? btn('Retirer', async () => { if (await did('dropLogo', { spaceId: id })) paint(null); }, 'ghost small') : null);
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    let blob;
    try { blob = await smallImage(file); } catch { return toast('Cette image ne s’ouvre pas. Essaie un fichier PNG ou JPG.'); }
    try { paint((await api.postImage(`/api/pro/logo/${id}`, blob)).logo); toast('Logo enregistré'); } catch (err) { toast(errorText(err)); }
  } });
  paint();
  return h('div', { class: 'field' }, h('span', null, 'Logo'), box, input);
}
export function spaceDialog(tab = 'infos') {
  const s = space();
  const boss = isBoss(s);
  const body = h('div');
  const tabs = h('div', { class: 'seg' });
  const d = dialog({ title: s.name, body: [tabs, body] });
  const show = (t) => {
    const cur = space(s.id);
    if (!cur) return d.close();
    fill(tabs, [['infos', 'Réglages'], ['membres', 'Membres']].map(([k, l]) => h('button', { type: 'button', 'aria-pressed': String(k === t), onclick: () => show(k) }, l)));
    if (t === 'membres') {
      const names = { owner: 'Propriétaire', admin: 'Admin', member: 'Membre' };
      fill(body, h('p', { class: 'mute' }, 'Un admin peut gérer les canaux, supprimer des messages et retirer des membres. Un propriétaire peut aussi choisir les rôles et supprimer l’espace.'),
        cur.members.map((m) => {
          const p = person(m.uid);
          const later = () => setTimeout(() => show('membres'), 250);
          return h('div', { class: 'line' }, avatar(m.uid, '', true), h('span', { class: 'grow' }, h('strong', null, nameOf(m.uid)), h('small', null, p.title || `@${p.username}`)),
            cur.role === 'owner' && m.uid !== S.me.uid ? h('select', { 'aria-label': `Rôle de ${p.name}`, onchange: async (e) => { await did('setRole', { spaceId: s.id, other: m.uid, role: e.target.value }); later(); } }, Object.entries(names).map(([v, l]) => h('option', { value: v, selected: v === m.role }, l))) : h('small', null, names[m.role]),
            boss && m.uid !== S.me.uid && m.role !== 'owner' && !(cur.role === 'admin' && m.role === 'admin') ? btn('Retirer', async () => { if (await confirmBox({ title: `Retirer ${p.name} ?`, text: 'Cette personne ne pourra plus voir l’espace. Ses messages restent. Le lien d’invitation change aussi, pour qu’elle ne revienne pas avec l’ancien.', yes: 'Retirer' }) && await did('kickMember', { spaceId: s.id, other: m.uid })) later(); }, 'ghost danger small') : null);
        }));
      return;
    }
    const name = text(cur.name, 50, { required: true, minlength: '2', disabled: !boss });
    const about = text(cur.about, 200, { disabled: !boss });
    const color = colorPick(cur.color);
    const invite = h('select', { disabled: !boss }, [['all', 'Tous les membres'], ['admins', 'Seulement les admins'], ['off', 'Personne (invitations fermées)']].map(([v, l]) => h('option', { value: v, selected: v === cur.invite }, l)));
    fill(body, h('form', { class: 'form', onsubmit: async (e) => { e.preventDefault(); if (await did('editSpace', { spaceId: s.id, name: name.value, about: about.value, color: color.get(), invite: invite.value })) { d.close(); toast('Espace enregistré'); } } },
      boss ? logoField(s.id) : null, field('Nom', name), field('Description', about), boss ? h('div', { class: 'field' }, h('span', null, 'Couleur de la chemise'), color.box) : null, field('Qui peut inviter', invite), boss ? h('div', { class: 'row end' }, submitBtn('Enregistrer')) : null),
    h('hr'), h('div', { class: 'row wrap' },
      btn('Quitter l’espace', async () => { if (await confirmBox({ title: `Quitter ${s.name} ?`, text: 'Tu ne verras plus ses canaux. Il faudra une nouvelle invitation pour revenir.', yes: 'Quitter' }) && await did('leaveSpace', { spaceId: s.id })) d.close(); }, 'ghost danger'),
      cur.role === 'owner' ? btn('Supprimer l’espace…', () => {
        const check = text('', 50, { required: true, autocomplete: 'off' });
        formDialog({ title: `Supprimer ${s.name}`, cls: 'small', save: 'Supprimer pour toujours', fields: [h('p', null, 'Tous les canaux, messages, fichiers, notes et tâches seront effacés pour tout le monde. On ne peut pas revenir en arrière.'), field(`Écris « ${cur.name} » pour confirmer`, check)], onsave: async () => {
          if (check.value.trim() !== cur.name) { toast('Le nom n’est pas le bon.'); return false; }
          const ok = await did('deleteSpace', { spaceId: s.id, name: check.value });
          if (ok) d.close();
          return ok;
        } });
      }, 'ghost danger') : null));
  };
  show(tab);
}

// ---------- Canaux ----------
// Choisir des personnes (avec un champ pour chercher) ; renvoie { box, get() }
function peoplePick(uids, onchange) {
  const chosen = new Set();
  const chips = h('div', { class: 'chips' });
  const list = h('div', { class: 'picklist' });
  const paint = () => {
    const q = plain(input.value);
    fill(chips, [...chosen].map((u) => h('span', { class: 'chip' }, nameOf(u), iconBtn('x', `Retirer ${nameOf(u)}`, () => { chosen.delete(u); paint(); }))));
    const found = uids.map(person).filter((p) => !chosen.has(p.uid) && plain(`${p.name} ${p.username} ${p.title}`).includes(q)).sort((a, b) => a.name.localeCompare(b.name, 'fr')).slice(0, 30);
    fill(list, found.length ? found.map((p) => h('button', { type: 'button', class: 'line', onclick: () => { chosen.add(p.uid); input.value = ''; paint(); input.focus(); } }, avatar(p.uid, 'xs', true), h('strong', null, p.name), h('small', null, p.title || `@${p.username}`))) : h('p', { class: 'mute' }, uids.length ? 'Personne d’autre.' : 'Il n’y a encore personne à ajouter : invite d’abord ton équipe.'));
    onchange?.(chosen.size);
  };
  const input = h('input', { type: 'text', placeholder: 'Chercher un nom', 'aria-label': 'Chercher une personne', oninput: paint, onkeydown: (e) => { if (e.key === 'Enter' && input.value) { e.preventDefault(); list.querySelector('button')?.click(); } } });
  paint();
  return { box: h('div', { class: 'pickbox' }, chips, input, list), get: () => [...chosen] };
}
const others = (s = space()) => s.members.map((m) => m.uid).filter((u) => u !== S.me.uid);
export function newChanDialog() {
  const s = space();
  const name = text('', 40, { required: true, placeholder: 'site-web, clients, idées…' });
  const topic = text('', 250, { placeholder: 'De quoi on parle ici ?' });
  const secret = h('input', { type: 'checkbox' });
  const pick = peoplePick(others(s));
  formDialog({ title: 'Nouveau canal', save: 'Créer le canal', fields: [field('Nom', name, 'Les espaces deviennent des tirets.'), field('Sujet', topic), h('label', { class: 'check' }, secret, h('span', null, 'Canal privé : seules les personnes ajoutées le voient')), h('div', { class: 'field' }, h('span', null, 'Ajouter des personnes'), pick.box)], onsave: async () => {
    const r = await ask('createChan', { spaceId: s.id, name: name.value, topic: topic.value, secret: secret.checked, uids: pick.get() });
    if (r) A.go({ view: 'chan', channelId: r.id });
    return !!r;
  } });
}
export function browseDialog() {
  const s = space();
  const out = h('div');
  const paint = () => {
    const q = plain(input.value);
    const list = space(s.id).channels.filter((c) => c.kind !== 'dm' && plain(`${c.name} ${c.topic}`).includes(q)).sort((a, b) => a.archived - b.archived || a.name.localeCompare(b.name, 'fr'));
    fill(out, list.map((c) => h('div', { class: 'line' }, icon(c.archived ? 'box' : c.kind === 'private' ? 'lock' : 'hash'), h('button', { type: 'button', class: 'plainbtn grow', onclick: () => { d.close(); A.go({ view: 'chan', channelId: c.id }); } }, h('strong', null, c.name), h('small', null, `${plural(c.members.length, 'membre')}${c.archived ? ', archivé' : ''}${c.topic ? ` : ${c.topic}` : ''}`)),
      c.joined || c.archived ? null : btn('Rejoindre', async () => { if (await did('joinChan', { channelId: c.id })) { d.close(); A.go({ view: 'chan', channelId: c.id }); } }, 'ghost small'))));
  };
  const input = h('input', { type: 'search', placeholder: 'Chercher un canal', 'aria-label': 'Chercher un canal', oninput: paint });
  const d = dialog({ title: 'Tous les canaux', body: [h('div', { class: 'row' }, input, btn('Nouveau canal', () => { d.close(); newChanDialog(); }, 'main')), out] });
  paint();
}
export function newDmDialog() {
  const pick = peoplePick(others());
  formDialog({ title: 'Nouveau message direct', cls: 'small', save: 'Ouvrir', fields: [h('p', { class: 'mute' }, 'Choisis une personne, ou jusqu’à 8 pour discuter à plusieurs. Sans personne : une conversation avec toi, pour tes notes.'), pick.box], onsave: async () => { await openDm(pick.get()); return true; } });
}
export function addPeopleDialog(c) {
  const pick = peoplePick(others().filter((u) => !c.members.includes(u)));
  formDialog({ title: `Ajouter à #${c.name}`, cls: 'small', save: 'Ajouter', fields: [pick.box], onsave: async () => (pick.get().length ? did('addToChan', { channelId: c.id, uids: pick.get() }) : true) });
}
export function editChanDialog(c) {
  const mayName = isBoss() || c.createdBy === S.me.uid;
  const name = text(c.name, 40, { required: true, disabled: !mayName });
  const topic = text(c.topic, 250);
  formDialog({ title: `Modifier #${c.name}`, cls: 'small', save: 'Enregistrer', fields: [field('Nom', name, mayName ? null : 'Seul un admin ou la personne qui a créé le canal peut changer son nom.'), field('Sujet', topic)], onsave: () => did('editChan', { channelId: c.id, topic: topic.value, ...(mayName ? { name: name.value } : {}) }) });
}

// ---------- Panneau de droite ----------
// Ce qu'on peut ouvrir d'un canal, à part ses messages
export const CHAN_PAGES = [['note', 'Note partagée', 'note'], ['pins', 'Messages épinglés', 'pin'], ['files', 'Fichiers', 'file'], ['tasks', 'Tâches', 'task']];
export function infoPane(pane, c) {
  const mayManage = isBoss() || c.createdBy === S.me.uid;
  const members = c.members.map(person).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name, 'fr'));
  const notif = h('select', { onchange: () => did('chanPrefs', { channelId: c.id, notif: notif.value }) }, [['all', 'Tous les messages'], ['mentions', 'Seulement si on me mentionne'], ['none', 'Rien (silencieux)']].map(([v, l]) => h('option', { value: v, selected: v === c.notif }, l)));
  fill(pane, h('header', { class: 'phead' }, h('h2', null, chanLabel(c)), iconBtn('x', 'Fermer', () => A.pane(null))), h('div', { class: 'pbody' },
    c.kind === 'dm' ? null : h('section', null, h('h3', null, 'Sujet'), h('p', null, c.topic || 'Pas encore de sujet.'), h('p', { class: 'mute' }, `${c.kind === 'private' ? 'Canal privé' : 'Canal ouvert à tout l’espace'}, créé par ${nameOf(c.createdBy)} le ${new Date(c.createdAt).toLocaleDateString('fr-FR')}.`), canPost(c) ? btn('Modifier', () => editChanDialog(c), 'ghost small') : null),
    c.joined ? h('section', null, field('Me prévenir pour', notif), btn(c.starred ? 'Retirer des favoris' : 'Mettre en favori', () => did('chanPrefs', { channelId: c.id, starred: !c.starred }), 'ghost small')) : null,
    h('section', null, h('h3', null, c.kind === 'dm' ? 'Dans cette conversation' : 'Dans ce canal'), h('div', { class: 'gotos' }, CHAN_PAGES.map(([t, l, i]) => h('button', { type: 'button', class: 'line', onclick: () => A.go({ channelId: c.id, tab: t }) }, icon(i), h('span', { class: 'grow' }, l))))),
    h('section', null, h('h3', null, plural(c.members.length, 'membre')), canPost(c) && c.kind !== 'dm' ? btn('Ajouter des personnes', () => addPeopleDialog(c), 'ghost small') : null,
      members.map((p) => h('div', { class: 'line' }, h('button', { type: 'button', class: 'plainbtn row grow', onclick: () => A.pane({ type: 'person', uid: p.uid }) }, avatar(p.uid, '', true), h('span', null, h('strong', null, nameOf(p.uid)), h('small', null, p.title || `@${p.username}`))),
        c.kind !== 'dm' && !c.home && mayManage && p.uid !== S.me.uid && canPost(c) ? iconBtn('x', `Retirer ${p.name} du canal`, async () => { if (await confirmBox({ title: `Retirer ${p.name} de #${c.name} ?`, text: 'Ses messages restent dans le canal.', yes: 'Retirer' })) did('leaveChan', { channelId: c.id, other: p.uid }); }) : null))),
    c.kind !== 'dm' && c.joined && !c.home ? h('section', { class: 'row wrap' }, btn('Quitter le canal', async () => {
      if (await confirmBox({ title: `Quitter #${c.name} ?`, text: c.kind === 'private' ? 'Il faudra qu’on t’ajoute pour revenir. Si tu es la dernière personne, le canal est supprimé.' : 'Tu pourras revenir quand tu veux.', yes: 'Quitter' }) && await did('leaveChan', { channelId: c.id })) A.go({ view: 'today' });
    }, 'ghost danger small'), mayManage ? btn(c.archived ? 'Rouvrir le canal' : 'Archiver le canal', async () => {
      if (c.archived || await confirmBox({ title: `Archiver #${c.name} ?`, text: 'On peut toujours le lire et chercher dedans, mais plus y écrire. Tu peux le rouvrir.', yes: 'Archiver', danger: false })) did('archiveChan', { channelId: c.id, archived: !c.archived });
    }, 'ghost small') : null) : null));
}
export function personPane(pane, uid) {
  const p = person(uid);
  const role = space()?.members.find((m) => m.uid === uid)?.role;
  const t = p.tz && localClock(p);
  const row = (k, v) => (v ? [h('dt', null, k), h('dd', null, v)] : null);
  fill(pane, h('header', { class: 'phead' }, h('h2', null, 'Profil'), iconBtn('x', 'Fermer', () => A.pane(null))), h('div', { class: 'pbody who1' }, avatar(uid, 'xl', true), h('h3', null, p.name), p.title ? h('p', null, p.title) : null,
    p.emoji || p.status ? h('p', { class: 'statusline' }, `${p.emoji || ''} ${p.status || ''}`) : null,
    p.left ? h('p', { class: 'mute' }, 'Cette personne n’est plus dans l’espace.') : [
      uid === S.me.uid ? btn('Modifier mon profil', () => profileDialog(S.at.spaceId), 'main') : btn('Envoyer un message', () => openDm([uid]), 'main'),
      h('dl', null, row('Pseudo', `@${p.username}`), row('Entreprise', p.company), row('Téléphone', p.phone && h('a', { href: `tel:${p.phone.replace(/[^+\d]/g, '')}` }, p.phone)), row('Heure locale', `${t.time}${t.working ? '' : ' (hors de ses horaires)'}`), row('Horaires', workText(p)),
        row('En ligne', p.dndUntil > Date.now() ? 'Ne pas déranger' : p.online ? 'Oui' : p.lastSeen ? `Vu ${when(p.lastSeen)}` : 'Pas encore venu'), row('Rôle', { owner: 'Propriétaire', admin: 'Admin' }[role])),
      p.bio ? h('section', null, h('h3', null, 'À propos'), h('p', { class: 'pre' }, p.bio)) : null]));
}

// ---------- Rappels, messages programmés, sondages ----------
function whenPick() {
  const at = (days, hour) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.getTime(); };
  const monday = ((8 - new Date().getDay()) % 7) || 7;
  const list = [['Dans 20 minutes', () => Date.now() + 12e5], ['Dans 1 heure', () => Date.now() + 36e5], ['Dans 3 heures', () => Date.now() + 108e5], ['Demain à 9 h', () => at(1, 9)], ['Lundi à 9 h', () => at(monday, 9)]];
  const def = new Date(Date.now() + 36e5);
  const custom = h('input', { type: 'datetime-local', value: `${isoDay(def)}T${String(def.getHours()).padStart(2, '0')}:${String(def.getMinutes()).padStart(2, '0')}`, 'aria-label': 'Date et heure', onfocus: () => { box.querySelector('[value=custom]').checked = true; } });
  const box = h('div', { class: 'whens' }, list.map(([l], i) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'when', value: String(i), checked: i === 1 }), h('span', null, l))), h('label', { class: 'check' }, h('input', { type: 'radio', name: 'when', value: 'custom' }), custom));
  return { box, get: () => { const v = box.querySelector(':checked').value; return v === 'custom' ? new Date(custom.value).getTime() : list[v][1](); } };
}
export function remindDialog(m, words = '') {
  const w = whenPick();
  const input = text(words, 300, { required: true, placeholder: 'Rappeler le client, préparer la réunion…' });
  formDialog({ title: m ? 'Me rappeler ce message' : 'Nouveau rappel', cls: 'small', save: 'Créer le rappel', fields: [m ? h('blockquote', { class: 'mute' }, (m.text || 'Un fichier').slice(0, 200)) : field('Quoi', input), w.box], onsave: async () => {
    const at = w.get();
    const ok = await did('remind', { spaceId: S.at.spaceId, msgId: m?.id || null, text: input.value, at });
    if (ok) toast(`Rappel prévu : ${when(at)}`);
    return ok;
  } });
}
export function scheduleDialog(c, words, done) {
  const w = whenPick();
  formDialog({ title: 'Envoyer plus tard', cls: 'small', save: 'Programmer', fields: [h('blockquote', { class: 'mute' }, words.slice(0, 200)), w.box, h('p', { class: 'mute' }, 'Le message part tout seul, même si Papote Pro est fermé.')], onsave: async () => {
    const at = w.get();
    const ok = await did('schedule', { channelId: c.id, text: words, at });
    if (ok) { done(); toast(`Le message partira : ${when(at)}`, { label: 'Voir', run: () => A.go({ view: 'later' }) }); }
    return ok;
  } });
}
// Deux sortes : on choisit parmi des réponses, ou chacun écrit la sienne
export function pollDialog(c, q = '') {
  const ask1 = text(q, 300, { required: true, placeholder: 'On se voit quel jour ?' });
  const opts = h('div', { class: 'form' });
  const add = (focus) => { if (opts.children.length >= 10) return; const i = text('', 100, { placeholder: `Réponse ${opts.children.length + 1}`, 'aria-label': `Réponse ${opts.children.length + 1}` }); opts.append(i); if (focus) i.focus(); };
  add(); add(); add();
  const multi = h('input', { type: 'checkbox' });
  let open = false;
  const choices = h('div', { class: 'form' }, opts, btn('Ajouter une réponse', () => add(true), 'ghost small'));
  const several = h('span', null, 'On peut choisir plusieurs réponses');
  const free = h('p', { class: 'mute', hidden: true }, 'Chacun écrit sa propre réponse, directement sur le sondage. Tout le monde voit les réponses et qui les a écrites.');
  const kinds = h('div', { class: 'seg', role: 'group', 'aria-label': 'Type de réponses' }, [[false, 'Réponses à choisir'], [true, 'Réponse libre']].map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(v === open), onclick: (e) => {
    open = v;
    for (const b of kinds.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
    choices.hidden = open; free.hidden = !open;
    several.textContent = open ? 'On peut écrire plusieurs réponses' : 'On peut choisir plusieurs réponses';
    ask1.placeholder = open ? 'Quel nom pour le projet ?' : 'On se voit quel jour ?';
  } }, l)));
  formDialog({ title: 'Nouveau sondage', cls: 'small', save: 'Envoyer le sondage', fields: [field('Question', ask1), kinds, choices, free, h('label', { class: 'check' }, multi, several)], onsave: async () => {
    if (open) { sendMsg(c, { poll: { q: ask1.value.trim(), open, options: [], multi: multi.checked } }); return true; }
    const options = [...new Set([...opts.children].map((i) => i.value.trim()).filter(Boolean))];
    if (options.length < 2) { toast('Il faut au moins 2 réponses différentes.'); return false; }
    sendMsg(c, { poll: { q: ask1.value.trim(), options, multi: multi.checked } });
    return true;
  } });
}

// ---------- Signaler (à l'équipe de Papote) ----------
// a : une réponse écrite dans le sondage m
export function reportDialog(m, a = null) {
  const reasons = [['harcelement', 'Harcèlement, insultes ou moqueries'], ['menace', 'Menace ou violence'], ['haine', 'Racisme ou haine'], ['intime', 'Photo intime ou gênante de quelqu’un'], ['enfant', 'Un enfant ou un ado est en danger'], ['autre', 'Autre chose']];
  const box = h('div', { class: 'whens' }, reasons.map(([v, l]) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'why', value: v, required: true }), h('span', null, l))));
  const note = h('textarea', { rows: '2', maxlength: '300', placeholder: 'Si tu veux ajouter quelque chose' });
  formDialog({ title: a ? 'Signaler cette réponse' : 'Signaler ce message', cls: 'small', save: 'Signaler', fields: [box, field('Précisions', note),
    h('p', { class: 'mute' }, `L’admin de Papote lira ${a ? 'cette réponse, la question' : 'ce message'} et les 10 messages avant et après. ${nameOf((a || m).uid)} ne saura pas que c’est toi. La réponse arrive dans Papote.`), h('p', null, h('strong', null, 'Danger maintenant : 17 ou 112.'), ' Harcèlement : 3018. Enfant en danger : 119.')], onsave: async () => {
    const ok = await did('report', { msgId: m.id, answerId: a?.id, reason: box.querySelector(':checked').value, note: note.value });
    if (ok) toast('Signalement envoyé. Merci.');
    return ok;
  } });
}

// ---------- Chercher ou aller quelque part (Ctrl+K) ----------
export function searchDialog(start = '', channelId = null) {
  const s = space();
  const out = h('div', { class: 'results' });
  let mode = 'go', run = 0, pick = 0;
  const from = h('select', { 'aria-label': 'De qui' }, h('option', { value: '' }, 'De tout le monde'), s.members.map((m) => h('option', { value: m.uid }, nameOf(m.uid))));
  const where = h('select', { 'aria-label': 'Où' }, h('option', { value: '' }, 'Partout'), s.channels.filter((c) => c.joined || c.kind === 'public').map((c) => h('option', { value: c.id, selected: c.id === channelId }, chanLabel(c))));
  const withFile = h('input', { type: 'checkbox' });
  const filters = h('div', { class: 'row wrap filters', hidden: true }, from, where, h('label', { class: 'check' }, withFile, h('span', null, 'Avec un fichier')));
  const input = h('input', { type: 'search', value: start, placeholder: 'Un canal, une personne, une tâche, ou un mot dans les messages', 'aria-label': 'Chercher', maxlength: '100' });
  const d = dialog({ title: `Chercher dans ${s.name}`, cls: 'search', body: [input, filters, out] });
  const options = () => [...out.querySelectorAll('button.line')];
  const mark = () => options().forEach((b, i) => { b.classList.toggle('on', i === pick); if (i === pick) b.scrollIntoView({ block: 'nearest' }); });

  function paintGo() {
    mode = 'go'; filters.hidden = true; pick = 0;
    const q = plain(input.value.trim());
    const chans = space(s.id).channels.filter((c) => (c.joined || c.kind === 'public') && plain(chanName(c)).includes(q) && (c.kind !== 'dm' || c.lastAt)).sort((a, b) => b.mentions - a.mentions || (b.unread > 0) - (a.unread > 0) || b.lastAt - a.lastAt).slice(0, 7);
    const folk = q ? s.members.map((m) => person(m.uid)).filter((p) => plain(`${p.name} ${p.username} ${p.title}`).includes(q)).slice(0, 5) : [];
    const todo = q ? (S.tasks[s.id] || []).filter((t) => plain(t.title).includes(q)).sort((a, b) => (a.state === 'done') - (b.state === 'done')).slice(0, 4) : [];
    const meets = q ? meetsOf(space(s.id)).filter((m) => plain(m.title).includes(q) && meetEnd(m) > Date.now()).slice(0, 3) : [];
    const row = (ic, label, hint, go) => h('button', { type: 'button', class: 'line', onclick: () => { d.close(); go(); } }, icon(ic), h('span', { class: 'grow' }, label), h('small', null, hint));
    fill(out, q ? h('button', { type: 'button', class: 'line', onclick: find }, icon('search'), h('span', { class: 'grow' }, 'Chercher ', h('b', null, `« ${input.value.trim()} »`), ' dans les messages'), h('kbd', null, 'Entrée')) : h('p', { class: 'mute' }, 'Récents'),
      chans.map((c) => h('button', { type: 'button', class: 'line', onclick: () => { d.close(); A.go({ view: 'chan', channelId: c.id }); } }, c.kind === 'dm' ? avatar(dmOthers(c)[0] || S.me.uid, 'xs', true) : icon(c.kind === 'private' ? 'lock' : 'hash'), h('span', { class: 'grow' }, chanName(c)), c.unread ? h('small', null, `${c.unread} non lus`) : null)),
      folk.map((p) => h('button', { type: 'button', class: 'line', onclick: () => { d.close(); A.pane({ type: 'person', uid: p.uid }); } }, avatar(p.uid, 'xs', true), h('span', { class: 'grow' }, p.name), h('small', null, p.title || `@${p.username}`))),
      meets.map((m) => row('cal', m.title, when(m.at), () => openMeet(m.id))), todo.map((t) => row('task', t.title, { todo: 'À faire', doing: 'En cours', done: 'Fini' }[t.state], () => A.taskDialog({ task: t }))));
    // Une personne ou un canal qui porte exactement ce nom passe avant la recherche dans les messages
    const exact = options().findIndex((b, i) => i && plain(b.querySelector('.grow').textContent).startsWith(q) && q);
    if (exact > 0) pick = exact;
    mark();
  }
  async function find() {
    mode = 'find'; filters.hidden = false;
    const n = ++run;
    const q = input.value.trim();
    if (!q && !from.value && !where.value && !withFile.checked) return paintGo();
    const r = await ask('search', { spaceId: s.id, q, from: from.value || null, channelId: where.value || null, hasFile: withFile.checked });
    if (!r || n !== run) return;
    rememberPeople(r.people);
    fill(out, h('p', { class: 'mute' }, r.list.length ? (r.list.length === 60 ? 'Les 60 plus récents' : plural(r.list.length, 'message trouvé', 'messages trouvés')) : 'Aucun message trouvé. Essaie un autre mot, ou enlève un filtre.'),
      r.list.map((m) => { const el = h('div', { class: 'found' }, h('small', null, chanLabel(chan(m.channelId))), renderMsg(m, { where: 'list' })); el.addEventListener('click', (e) => { if (!e.target.closest('a,button')) d.close(); }); return el; }));
  }
  let timer;
  input.addEventListener('input', () => { clearTimeout(timer); if (mode === 'find') timer = setTimeout(find, 300); else paintGo(); });
  input.addEventListener('keydown', (e) => {
    const list = options();
    const k = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (k && list.length) { e.preventDefault(); pick = (pick + k + list.length) % list.length; mark(); }
    if (e.key === 'Enter') { e.preventDefault(); if (mode === 'find') find(); else list[pick]?.click(); }
  });
  for (const el of [from, where, withFile]) el.addEventListener('change', find);
  if (!S.tasks[s.id]) loadTasks(s.id).then(() => { if (mode === 'go') paintGo(); });
  if (channelId) { filters.hidden = false; mode = 'find'; fill(out, h('p', { class: 'mute' }, `Écris un mot pour chercher dans ${chanLabel(chan(channelId))}.`)); } else paintGo();
  input.focus();
}
