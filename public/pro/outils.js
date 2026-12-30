// Petits outils d'affichage de Papote Pro : fabriquer la page, les menus, les fenêtres, les dates.

// h('div', { class: 'x', onclick: fn }, 'texte', autreElement) → un élément de la page
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (typeof v !== 'string' && k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  put(el, ...kids);
  if (value !== undefined) el.value = value;
  return el;
}
export function put(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== '')); return el; }
export function fill(el, ...kids) { el.replaceChildren(); return put(el, ...kids); }
export const $ = (id) => document.getElementById(id);

const ICONS = {
  plus: 'M12 5v14M5 12h14', reload: 'M20 12a8 8 0 1 1-2.500-5.800M20 4v5h-5', x: 'M18 6L6 18M6 6l12 12', back: 'M15 18l-6-6 6-6', next: 'M9 18l6-6-6-6', down: 'M6 9l6 6 6-6', check: 'M5 12.5l4.5 4.5L19 7.5',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4', more: 'M5 12h.01M12 12h.01M19 12h.01', send: 'M4 12l16-8-5 16-3.5-6.5z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5',
  at: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM16 8v5a3 3 0 0 0 5 2v-3a9 9 0 1 0-4 7.5', thread: 'M4 5h16v11h-9l-5 4v-4H4zM8 9h8M8 12h5',
  task: 'M4 4h16v16H4zM8 12l3 3 5-6', clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2', file: 'M6 3h8l5 5v13H6zM14 3v5h5', people: 'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM3 20c0-3.5 2.5-5.5 6-5.5s6 2 6 5.5M16 5.5a3.3 3.3 0 0 1 0 6.3M17.500 14.800c2.200.6 3.500 2.300 3.500 5.200',
  hash: 'M9 4L7 20M17 4l-2 16M4 9h16M4 15h16', lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3', bell: 'M18 9a6 6 0 0 0-12 0c0 6-2 8-2 8h16s-2-2-2-8M10.500 20.500a2 2 0 0 0 3 0',
  belloff: 'M18 9a6 6 0 0 0-9.500-4.800M6 9c0 6-2 8-2 8h13M10.500 20.500a2 2 0 0 0 3 0M3 3l18 18', gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M5.600 18.400l2.100-2.100M16.300 7.700l2.100-2.100',
  head: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H5a1 1 0 0 1-1-1zM20 14h-3v6h2a1 1 0 0 0 1-1z', mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3',
  micoff: 'M9 9v2a3 3 0 0 0 5 2.200M15 10V6a3 3 0 0 0-5.700-1.300M5 11a7 7 0 0 0 11 5.700M19 11a7 7 0 0 1-.7 3M12 18v3M3 3l18 18', cam: 'M3 6h12v12H3zM15 11l6-4v10l-6-4z',
  screen: 'M3 4h18v12H3zM8 20h8M12 16v4', hang: 'M3 14c5-5 13-5 18 0l-2.500 3-4-1.800V12.500a12 12 0 0 0-5 0v2.700l-4 1.800z', smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.500 14.500a4.500 4.500 0 0 0 7 0M9 9.500h.01M15 9.500h.01',
  clip: 'M20 11l-8.500 8.500a5 5 0 0 1-7-7L13 4a3.500 3.500 0 0 1 5 5l-8.500 8.500a1.800 1.800 0 0 1-2.500-2.500L14.500 7.500', save: 'M7 3h10v18l-5-4-5 4z', pin: 'M12 16v6M8 3h8l-1 6 3 4v3H6v-3l3-4z',
  edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  flag: 'M5 21V4h13l-2.500 4.500L18 13H5', eye: 'M2 12s3.500-6 10-6 10 6 10 6-3.500 6-10 6S2 12 2 12zM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z', poll: 'M5 20V11M12 20V4M19 20v-6', bold: 'M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z',
  italic: 'M10 4h8M6 20h8M14 4l-4 16', strike: 'M4 12h16M16.500 7.500C16 5.500 14.300 4.500 12 4.500c-3 0-4.500 1.500-4.500 3.500 0 1 .4 1.800 1.200 2.400M7.500 16c.3 2.200 2 3.500 4.700 3.500 2.800 0 4.500-1.500 4.500-3.700', code: 'M8 7l-5 5 5 5M16 7l5 5-5 5', list: 'M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01',
  quote: 'M5 5v14M9 8h11M9 12h11M9 16h6', cal: 'M4 6h16v14H4zM4 10.500h16M8 3v5M16 3v5', image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15.500 9h.01', note: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3', star: 'M12 4l2.400 5 5.600.8-4 3.900.9 5.500L12 16.600l-4.900 2.600.9-5.500-4-3.900 5.600-.8z', out: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9', dl: 'M12 4v11M7.500 11l4.500 4.500 4.500-4.500M5 20h14', box: 'M4 8h16v12H4zM3 4h18v4H3zM10 12h4', phone: 'M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z', wave: 'M4 5h16v11h-9l-5 4v-4H4z', user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.500 21c0-4 3-6.500 7.500-6.500s7.500 2.500 7.500 6.500',
};
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ic');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name] || '');
  svg.append(p);
  return svg;
}
export function iconBtn(name, label, onclick, cls = '', props = {}) {
  return h('button', { type: 'button', class: `ib ${cls}`, title: label, 'aria-label': label, onclick, ...props }, icon(name));
}
export function btn(label, onclick, cls = '', props = {}) { return h('button', { type: 'button', class: `btn ${cls}`, onclick, ...props }, label); }

// ---------- Dates ----------
export const hhmm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function dayName(t, short = false) {
  const d = new Date(t);
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(new Date().setHours(0, 0, 0, 0))) / 864e5);
  if (diff === 0) return 'Aujourd’hui';
  if (diff === -1) return 'Hier';
  if (diff === 1) return 'Demain';
  const year = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {};
  const s = d.toLocaleDateString('fr-FR', short ? { day: 'numeric', month: 'short', ...year } : { weekday: 'long', day: 'numeric', month: 'long', ...year });
  return s[0].toUpperCase() + s.slice(1);
}
export function when(t) { const d = dayName(t, true); return d === 'Aujourd’hui' ? hhmm(t) : `${d} à ${hhmm(t)}`; }
export function ago(t) {
  const m = Math.floor((Date.now() - t) / 6e4);
  if (m < 1) return 'à l’instant';
  if (m < 60) return `il y a ${m} min`;
  if (m < 60 * 24) return `il y a ${Math.floor(m / 60)} h`;
  return dayName(t, true);
}
export const dayStart = (iso) => new Date(`${iso}T00:00:00`).getTime();
// L'heure qu'il est chez quelqu'un, et s'il est dans ses horaires de travail
export function localClock(p) {
  try {
    const f = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: p.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    const min = (Number(f.hour) % 24) * 60 + Number(f.minute);
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(f.weekday) + 1;
    const inHours = p.workStart <= p.workEnd ? min >= p.workStart && min < p.workEnd : min >= p.workStart || min < p.workEnd;
    return { time: `${f.hour}:${f.minute}`, working: p.workDays.includes(String(day)) && inHours };
  } catch { return { time: '', working: true }; }
}
export const minToTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const timeToMin = (s) => { const [a, b] = s.split(':').map(Number); return a * 60 + b; };
export function fileSize(n) { return n < 1024 ? `${n} o` : n < 1048576 ? `${Math.round(n / 1024)} Ko` : `${(n / 1048576).toFixed(1).replace('.', ',')} Mo`; }
export const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const plural = (n, one, many = one + 's') => `${n} ${n > 1 ? many : one}`;

// ---------- Petits messages en haut de l’écran ----------
export function toast(text, action) {
  const box = $('toasts');
  const el = h('div', { class: 'toast', role: 'status' }, h('span', null, text));
  if (action) put(el, h('button', { type: 'button', onclick: () => { el.remove(); action.run(); } }, action.label));
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => el.remove(), action ? 9000 : 4500);
}

// ---------- Menus ----------
let openPop = null;
export function closePop() { const p = openPop; openPop = null; if (p) { p.el.remove(); p.anchor?.setAttribute?.('aria-expanded', 'false'); p.onclose?.(); } }
// Une petite fenêtre collée à un bouton (sur téléphone : en bas de l'écran)
export function pop(anchor, content, { cls = '', onclose, at } = {}) {
  const again = openPop?.anchor === anchor && !at;
  closePop();
  if (again) return null;
  const el = h('div', { class: `pop ${cls}` }, content);
  // Dans une fenêtre <dialog>, il faut rester dedans pour être au-dessus
  (anchor?.closest?.('dialog') || document.body).append(el);
  openPop = { el, anchor, onclose };
  anchor?.setAttribute?.('aria-expanded', 'true');
  if (window.innerWidth > 640) {
    const r = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : anchor.getBoundingClientRect();
    const w = el.offsetWidth, hh = el.offsetHeight;
    const left = Math.max(8, Math.min(r.left + w > innerWidth - 8 ? r.right - w : r.left, innerWidth - w - 8));
    const below = r.bottom + 6 + hh <= innerHeight - 8;
    const top = below ? r.bottom + 6 : Math.max(8, r.top - hh - 6);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  } else el.classList.add('sheet');
  return el;
}
// items : { icon, label, run, danger, hint } ou '-' pour une ligne
export function menu(anchor, items, opts) {
  const list = h('div', { class: 'menu', role: 'menu' }, items.filter(Boolean).map((it) => (it === '-' ? h('hr') : it.title ? h('p', { class: 'menu-title' }, it.title)
    : h('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : it.on ? 'on' : '', onclick: () => { closePop(); it.run(); } },
      it.icon ? icon(it.icon) : null, h('span', null, it.label), it.hint ? h('small', null, it.hint) : null, it.on ? icon('check') : null))));
  const el = pop(anchor, list, opts);
  if (el) {
    const b = [...list.querySelectorAll('button')];
    b[0]?.focus({ preventScroll: true });
    list.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (d) { e.preventDefault(); b[(b.indexOf(document.activeElement) + d + b.length) % b.length]?.focus(); }
    });
  }
  return el;
}
document.addEventListener('pointerdown', (e) => {
  if (openPop && !openPop.el.contains(e.target) && !openPop.anchor?.contains?.(e.target)) closePop();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openPop) { e.preventDefault(); e.stopPropagation(); const a = openPop.anchor; closePop(); a?.focus?.(); }
}, true);
window.addEventListener('resize', () => { if (!openPop?.el.contains(document.activeElement)) closePop(); });

// ---------- Fenêtres ----------
// dialog({ title, body, wide }) → { el, close }. body peut être un <form>.
export function dialog({ title, body, cls = '', onclose }) {
  closePop();
  const el = h('dialog', { class: `dlg ${cls}`, 'aria-label': title });
  const close = () => { if (el.open) el.close(); };
  put(el, h('header', null, h('h2', null, title), iconBtn('x', 'Fermer', close)), h('div', { class: 'dlg-body' }, body));
  el.addEventListener('close', () => { el.remove(); onclose?.(); });
  // Un clic à côté ferme la fenêtre
  let down = false;
  el.addEventListener('pointerdown', (e) => { down = e.target === el; });
  el.addEventListener('click', (e) => { if (down && e.target === el) close(); });
  document.body.append(el);
  el.showModal();
  return { el, close };
}
// Demander « tu es sûr ? » → true / false
export function confirmBox({ title, text, yes, no = 'Annuler', danger = true }) {
  return new Promise((resolve) => {
    let ok = false;
    const d = dialog({
      title, cls: 'small', onclose: () => resolve(ok),
      body: [h('p', null, text), h('div', { class: 'row end' }, btn(no, () => d.close(), 'ghost'), btn(yes, () => { ok = true; d.close(); }, danger ? 'danger' : 'main'))],
    });
  });
}
export function field(label, input, hint) { return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null); }

// ---------- Emojis ----------
const EMOJIS = `👍 oui ok pouce d'accord|👎 non pouce bas|🙏 merci s'il te plait|👏 bravo applaudir|🙌 super hourra|👌 parfait ok|💪 force courage|🤝 accord marché|👋 salut bonjour coucou|✋ stop main lever|🤞 croiser doigts chance|👀 regarde je vois yeux|✅ fait validé coche|☑️ coche case|❌ non annulé croix|⚠️ attention danger|❗ important|❓ question|💯 cent parfait|➕ plus|🔥 feu génial|⭐ étoile|✨ nouveau brille|🎉 fête bravo|🎊 fête|🏆 victoire trophée|🥇 premier médaille|🎯 objectif cible|🚀 lancement fusée|🏁 fini arrivée|💡 idée ampoule|🧠 cerveau réfléchir|📌 épingle important|📎 trombone fichier|📅 calendrier date|⏰ réveil heure|⏳ attente sablier|📈 hausse graphique|📉 baisse graphique|📊 graphique chiffres|📝 note écrire|📣 annonce|📞 téléphone appel|📧 email|💻 ordinateur code|🖨️ imprimante|🔧 réparer outil|🐛 bug insecte|🔒 fermé sécurité|🔑 clé|💰 argent budget|💼 travail valise|🏢 bureau immeuble|🏠 maison télétravail|🚆 train trajet|🚗 voiture trajet|✈️ avion voyage|🌴 vacances|🤒 malade|🍽️ déjeuner manger|☕ café pause|🍕 pizza|🍰 gâteau|🎂 anniversaire|🍻 apéro|😀 sourire content|😁 content|😂 rire mdr|🤣 rire|😅 ouf gêne|😊 content merci|🙂 sourire|😉 clin d'oeil|😍 adore|🥳 fête|😎 cool|🤓 lunettes|🤔 réfléchir hmm|🫡 à tes ordres salut|😮 surpris|😱 choc peur|😬 oups gêne|🙃 envers|😴 dormir fatigué|🥱 fatigué|😕 pas sûr|😢 triste|😭 pleurer|😤 énervé|😡 colère|🤯 explosé|🫠 fondre|🤷 je ne sais pas|🤦 oh non|🙈 oups singe|❤️ coeur rouge|🧡 coeur orange|💛 coeur jaune|💚 coeur vert|💙 coeur bleu|💜 coeur violet|🖤 coeur noir|🌞 soleil|🌧️ pluie|🌈 arc en ciel|🌱 pousse début|🐶 chien|🐱 chat|🦊 renard|🎧 casque concentré musique|🎨 dessin design|🎬 vidéo|📷 photo|🧪 test|📦 colis livraison|🔄 encore refaire|🆘 aide urgence|🟢 vert|🟡 jaune|🔴 rouge`
  .split('|').map((x) => { const i = x.indexOf(' '); return [x.slice(0, i), x.slice(i + 1)]; });
export function emojiPicker(anchor, onpick, opts) {
  const grid = h('div', { class: 'emoji-grid' });
  const paint = (q = '') => fill(grid, EMOJIS.filter(([, k]) => plain(k).includes(plain(q))).map(([e, k]) => h('button', { type: 'button', title: k, onclick: () => { closePop(); onpick(e); } }, e)));
  const input = h('input', { type: 'search', placeholder: 'Chercher : merci, bug, café…', 'aria-label': 'Chercher un emoji', oninput: () => paint(input.value), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); grid.firstChild?.click(); } } });
  paint();
  if (pop(anchor, [input, grid], { cls: 'emoji-pop', ...opts }) && innerWidth > 640) input.focus({ preventScroll: true });
}

export async function copyText(text, said = 'Copié') {
  try { await navigator.clipboard.writeText(text); toast(said); } catch { toast('Impossible de copier. Sélectionne le texte à la main.'); }
}
