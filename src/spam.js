// Le spam ne rapporte pas de points : ce fichier dit si un message ressemble trop à ceux d'avant.
// Il compare seulement les derniers messages de la même personne, dans la même conversation.
// Rien n'est enregistré ni envoyé à quelqu'un, et le message part quand même : il ne compte juste pas.
// (Les réglages sont dans public/boutique.js : SPAM.)
import { SPAM } from '../public/boutique.js';

// « Saluuut !! 12 » et « salut 13 » deviennent pareils : sans majuscules, accents, ponctuation ni lettres
// répétées, et tous les nombres se valent (sinon il suffirait de compter : spam 1, spam 2, spam 3…)
function simplify(text) {
  return text.slice(0, 500).normalize('NFD').toLowerCase()
    .replace(/\p{M}+/gu, '').replace(/\p{N}+/gu, '0').replace(/[^\p{L}0]+/gu, ' ').trim()
    .replace(/(\p{L})\1+/gu, '$1');
}
// De 0 (rien en commun) à 1 (pareil) : la part des paires de lettres qu'on retrouve dans les deux textes
function likeness(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map();
  for (let i = 0; i < a.length - 1; i++) { const p = a.slice(i, i + 2); pairs.set(p, (pairs.get(p) || 0) + 1); }
  let same = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const p = b.slice(i, i + 2);
    const n = pairs.get(p) || 0;
    if (n) { same++; pairs.set(p, n - 1); }
  }
  return (2 * same) / (a.length + b.length - 2);
}

// Le numéro d'un GIF chez GIPHY : le reste de son adresse change d'une recherche à l'autre
function gifId(url) {
  return new URL(url).pathname.split('/').at(-2) || url;
}

// Ce qu'on compare dans un message (une ligne de la base)
function shapeOf(m) {
  if (m.gif) return { kind: 'gif', same: gifId(JSON.parse(m.gif).url) };
  if (m.sticker) return { kind: 'image', same: m.sticker };
  if (m.poll) return { kind: 'message', text: simplify(JSON.parse(m.poll).q) };
  if (m.blob_id) {
    if (m.type === 'image/gif') return { kind: 'gif', same: `${m.w} ${m.h} ${m.size}` }; // un GIF envoyé depuis l'appareil
    if (m.kind === 'image' || m.type?.startsWith('image/')) return { kind: 'image', w: m.w, h: m.h, size: m.size };
    return { kind: 'file', same: `${m.type} ${m.size}` };
  }
  // Que des emojis : ils se ressemblent tous
  if (/\p{Extended_Pictographic}|\p{RI}/u.test(m.text) && !/[\p{L}\p{N}]/u.test(m.text)) return { kind: 'emoji' };
  return { kind: 'message', text: simplify(m.text) };
}
function alike(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'emoji') return true;
  if (a.text != null) return likeness(a.text, b.text) >= SPAM.alike;
  if (a.same || b.same) return a.same === b.same;
  // Deux photos : même taille, et presque le même poids
  return a.w === b.w && a.h === b.h && Math.abs(a.size - b.size) <= 0.01 * Math.max(a.size, b.size);
}

// msg : le nouveau message ; before : les derniers de la même personne dans cette conversation (le plus récent d'abord).
// Donne null si tout va bien, sinon la sorte de spam : 'message', 'emoji', 'image', 'gif' ou 'file'
export function spamKind(msg, before) {
  const shape = shapeOf(msg);
  const max = SPAM.max[shape.kind];
  const same = before.map((m) => alike(shape, shapeOf(m)));
  // Un GIF : seulement s'il est répété à la suite. Le reste : même avec d'autres messages entre les deux.
  const spam = shape.kind === 'gif' ? same.length >= max && same.slice(0, max).every(Boolean) : same.filter(Boolean).length >= max;
  return spam ? shape.kind : null;
}
