// L'état de Papote Pro : ce que le serveur nous a dit, et ce qui est affiché.
import { api } from '../api.js';
import { h, toast } from './outils.js';

export const S = {
  me: null, people: {}, spaces: [], huddles: {}, saved: new Set(), reminders: [], scheduled: [], invites: [], pushKey: null, rulesOk: true,
  msgs: {},   // canal → { list, older, newer, ready }
  tasks: {},  // espace → [tâches]
  typing: {}, // canal → { uid: jusqu'à quand }
  // Où on est : espace, vue (today, activity, threads, tasks, later, files, people ou chan), canal, ce qu'on regarde du canal (msgs, note, pins, files, tasks), panneau de droite
  at: { spaceId: null, view: 'today', channelId: null, tab: 'msgs', pane: null },
};
// Les actions partagées entre les fichiers (remplies par app.js)
export const A = {};

const ERRORS = {
  network: 'Pas de connexion internet.', refused: 'Tu n’as pas le droit de faire ça.', 'not-found': 'Introuvable : ça a peut-être été supprimé.',
  'not-joined': 'Rejoins d’abord le canal.', 'not-friend': 'Vous n’êtes pas amis sur Papote. Envoie plutôt le lien.', 'already-in': 'Cette personne est déjà dans l’espace.', 'already-asked': 'Cette personne a déjà une invitation.', archived: 'Ce canal est archivé : on peut le lire, mais plus y écrire.', name: 'Ce nom ne va pas : 2 lettres minimum.',
  'name-taken': 'Un canal porte déjà ce nom.', phone: 'Ce numéro ne va pas. Exemple : 06 12 34 56 78.', 'too-long': 'C’est trop long.', empty: 'C’est vide.',
  'too-many': 'Trop d’un coup ! Réessaie un peu plus tard.', 'too-many-spaces': '20 espaces maximum.', full: 'Cet espace est complet (200 personnes).',
  owner: 'Tu es propriétaire : donne d’abord ce rôle à quelqu’un d’autre (Réglages → Membres).', 'too-big': 'Fichier trop lourd : 15 Mo maximum.',
  'bad-time': 'Choisis une heure dans le futur.', invalid: 'Il y a quelque chose qui ne va pas dans ce que tu as rempli.', 'call-full': 'La réunion est complète (8 personnes maximum).',
};
export const errorText = (err) => ERRORS[err?.code] || 'Oups, ça n’a pas marché. Réessaie.';
// Demander quelque chose au serveur ; s'il refuse, on affiche pourquoi (et on renvoie undefined)
export async function ask(op, data, opts) {
  try { return await api.call(op, data, opts); } catch (err) { if (err?.code !== 'logged-out') toast(errorText(err)); return undefined; }
}
// Pareil, mais true / false : l'action a-t-elle marché ?
export async function did(op, data) { return (await ask(op, data)) !== undefined; }

export const space = (id = S.at.spaceId) => S.spaces.find((s) => s.id === id) || null;
export function chan(id = S.at.channelId) { for (const s of S.spaces) { const c = s.channels.find((x) => x.id === id); if (c) return c; } return null; }
// Une personne, telle qu'on la connaît dans l'espace ouvert : son poste et son entreprise peuvent changer d'un espace à l'autre
export function person(uid) {
  const p = S.people[uid];
  if (!p) return { uid, name: 'Compte supprimé', username: '', left: true };
  const m = space()?.members.find((x) => x.uid === uid);
  return m && (m.title || m.company) ? { ...p, title: m.title || p.title, company: m.company || p.company } : p;
}
export const nameOf = (uid) => (uid === S.me?.uid ? S.me.name : person(uid).name);
export const isBoss = (s = space()) => !!s && s.role !== 'member';
export const canPost = (c) => c.joined && !c.archived;
export function dmOthers(c) { return c.with.filter((u) => u !== S.me.uid); }
export function chanName(c) {
  if (!c) return '';
  if (c.kind !== 'dm') return c.name;
  const o = dmOthers(c);
  return o.length ? o.map(nameOf).join(', ') : `${S.me.name} (toi)`;
}
export const chanLabel = (c) => (c && c.kind !== 'dm' ? `#${c.name}` : chanName(c));
export function initials(name) { const w = name.trim().split(/\s+/); return ((w[0]?.[0] || '?') + (w.length > 1 ? w.at(-1)[0] : '')).toUpperCase(); }

const TINTS = ['#2f6f63', '#a4502f', '#8a6a1c', '#3a5f95', '#7b4474', '#66752c', '#566573', '#a03d63'];
// Le logo d'un espace (ou d'une invitation), sinon ses initiales
export const logoOf = (s) => (s.logo ? h('img', { class: 'logo', src: `/api/pro/logo/${s.spaceId || s.id}?v=${s.logo}`, alt: '' }) : initials(s.name));
export const avatar = (uid, cls = '', dot = false) => face(uid === S.me?.uid ? { ...person(uid), ...S.me } : person(uid), cls, dot);
export function face(p, cls = '', dot = false) {
  const uid = p.uid;
  const el = h('span', { class: `av ${cls}`, 'aria-hidden': 'true', 'data-uid': uid });
  if (p.avatar) el.append(h('img', { src: `/api/avatar/${uid}?v=${p.avatar}`, alt: '', loading: 'lazy' }));
  else { let n = 0; for (const ch of uid) n = (n * 31 + ch.charCodeAt(0)) >>> 0; el.style.background = TINTS[n % TINTS.length]; el.append(initials(p.name)); }
  if (dot && !p.left) el.append(h('i', { class: dotClass(p) }));
  return el;
}
const dotClass = (p) => `dot ${p.dndUntil > Date.now() ? 'dnd' : p.online ? 'on' : ''}`;
// Quelqu'un arrive ou part : ses pastilles déjà à l'écran changent, sans rien redessiner d'autre
export function paintDots(uid) { for (const i of document.querySelectorAll(`.av[data-uid="${uid}"] > .dot`)) i.className = dotClass(person(uid)); }
export function rememberPeople(more) { for (const [uid, p] of Object.entries(more || {})) S.people[uid] ||= p; }
