// La boutique de Papote : combien de points on gagne, et ce qu'on peut acheter avec.
// Ce fichier sert des deux côtés : le serveur (src/index.js) y lit les prix, et l'appli (app.js) l'affiche.
// Pour ajouter un article : une ligne ici, puis son dessin dans style.css (partie « Boutique »).
// Ne change jamais l'id d'un article : ceux qui l'ont déjà acheté le perdraient.

export const POINTS = {
  every: 3,        // 1 point tous les 3 messages envoyés (toutes les conversations ensemble)
  bonusEvery: 50,  // et tous les 50 messages envoyés à un même ami...
  bonus: 10,       // ... on gagne ce bonus
};

// On porte un seul article de chaque sorte à la fois
export const KINDS = [
  { id: 'cadre', name: 'Cadres' },
  { id: 'pseudo', name: 'Pseudos' },
  { id: 'bulle', name: 'Bulles' },
  { id: 'badge', name: 'Badges' },
];

export const ITEMS = [
  // Un cadre autour de la photo de profil
  { id: 'cadre-pointilles', kind: 'cadre', name: 'Pointillés', price: 60 },
  { id: 'cadre-soleil', kind: 'cadre', name: 'Soleil', price: 110 },
  { id: 'cadre-feu', kind: 'cadre', name: 'Feu', price: 150 },
  { id: 'cadre-glace', kind: 'cadre', name: 'Glace', price: 150 },
  { id: 'cadre-or', kind: 'cadre', name: 'Or', price: 350 },
  { id: 'cadre-arcenciel', kind: 'cadre', name: 'Arc-en-ciel', price: 600 },
  // La couleur du pseudo
  { id: 'pseudo-menthe', kind: 'pseudo', name: 'Menthe', price: 60 },
  { id: 'pseudo-lagon', kind: 'pseudo', name: 'Lagon', price: 110 },
  { id: 'pseudo-braise', kind: 'pseudo', name: 'Braise', price: 110 },
  { id: 'pseudo-bonbon', kind: 'pseudo', name: 'Bonbon', price: 120 },
  { id: 'pseudo-or', kind: 'pseudo', name: 'Or', price: 350 },
  { id: 'pseudo-arcenciel', kind: 'pseudo', name: 'Arc-en-ciel', price: 600 },
  // Le style de mes messages, chez moi et chez mes amis
  { id: 'bulle-peche', kind: 'bulle', name: 'Pêche', price: 80 },
  { id: 'bulle-menthe', kind: 'bulle', name: 'Menthe', price: 80 },
  { id: 'bulle-ocean', kind: 'bulle', name: 'Océan', price: 150 },
  { id: 'bulle-cahier', kind: 'bulle', name: 'Cahier', price: 200 },
  { id: 'bulle-hacker', kind: 'bulle', name: 'Hacker', price: 250 },
  { id: 'bulle-galaxie', kind: 'bulle', name: 'Galaxie', price: 450 },
  // Un petit emoji à côté du pseudo
  { id: 'badge-trefle', kind: 'badge', name: 'Trèfle', price: 50, emoji: '🍀' },
  { id: 'badge-ballon', kind: 'badge', name: 'Ballon', price: 70, emoji: '⚽' },
  { id: 'badge-manette', kind: 'badge', name: 'Manette', price: 70, emoji: '🎮' },
  { id: 'badge-chat', kind: 'badge', name: 'Chat', price: 100, emoji: '🐱' },
  { id: 'badge-flamme', kind: 'badge', name: 'Flamme', price: 120, emoji: '🔥' },
  { id: 'badge-fusee', kind: 'badge', name: 'Fusée', price: 200, emoji: '🚀' },
  { id: 'badge-diamant', kind: 'badge', name: 'Diamant', price: 500, emoji: '💎' },
  { id: 'badge-couronne', kind: 'badge', name: 'Couronne', price: 1000, emoji: '👑' },
];

export const itemById = (id) => ITEMS.find((it) => it.id === id) || null;
