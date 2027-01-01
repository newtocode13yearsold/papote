// La boutique de Papote : combien de points on gagne, et ce qu'on peut acheter avec.
// Ce fichier sert des deux côtés : le serveur (src/index.js) y lit les prix, et l'appli (app.js) l'affiche.
// Pour ajouter un article : une ligne ici, puis son dessin dans style.css (partie « Boutique »).
// Ne change jamais l'id d'un article : ceux qui l'ont déjà acheté le perdraient.

export const POINTS = {
  every: 3,        // 1 point tous les 3 messages envoyés (toutes les conversations ensemble)
  bonusEvery: 50,  // et tous les 50 messages envoyés à un même ami...
  bonus: 10,       // ... on gagne ce bonus
  giftMax: 100000, // l'admin peut donner jusqu'à ce nombre de points en une fois
  newYear: 50,     // offerts par Team Papote avec le message de bonne année (equipe.js)
};

// Inviter quelqu'un qui n'a pas encore de compte, avec son lien personnel
export const INVITE = {
  points: 100,   // pour celui qui invite, quand son invité discute vraiment :
  messages: 10,  // ... il a envoyé ce nombre de messages (sans compter le spam)
  days: 2,       // ... sur ce nombre de jours différents
  perMonth: 5,   // au plus ce nombre d'invités récompensés par mois
  welcome: 20,   // pour le nouveau, dès son inscription
};

// La roue de la chance : on achète un ticket avec ses points, et c'est le serveur qui tire le lot au sort.
// « chance » : sur 1000 (le total doit faire 1000). Les chances sont affichées sous la roue.
// En moyenne, un ticket rapporte un peu moins de points qu'il n'en coûte : sinon, la roue donnerait des points sans discuter.
export const WHEEL = {
  price: 20,  // un ticket
  perDay: 5,  // tickets qu'on peut acheter par jour (minuit, heure de Paris) ; les tours gratuits ne comptent pas
  prizes: [
    { id: 'rien', name: 'Rien', chance: 285 },
    { id: 'p5', name: '5 points', chance: 150, points: 5 },
    { id: 'p10', name: '10 points', chance: 140, points: 10 },
    { id: 'rembourse', name: 'Remboursé', chance: 140, points: 20 }, // comme le prix du ticket
    { id: 'gratuit', name: 'Tour gratuit', chance: 80, free: 1 },
    { id: 'p30', name: '30 points', chance: 80, points: 30 },
    { id: 'p50', name: '50 points', chance: 50, points: 50 },
    // Un article de la boutique qu'on n'a pas encore. Si on les a tous (ou le Pass) : « instead » points à la place
    { id: 'badge', name: 'Badge surprise', chance: 30, kinds: ['badge'], instead: 50 },
    { id: 'p100', name: '100 points', chance: 25, points: 100 },
    { id: 'objet', name: 'Objet surprise', chance: 15, kinds: ['cadre', 'pseudo', 'bulle'], instead: 100 },
    { id: 'jackpot', name: 'Jackpot 500', chance: 5, points: 500 },
  ],
  // Les parts du dessin, dans l'ordre (toutes de la même taille)
  slices: ['rien', 'p5', 'badge', 'p30', 'rembourse', 'p100', 'rien', 'p10', 'objet', 'gratuit', 'p50', 'jackpot'],
};
// Le lot qui correspond à un nombre tiré entre 0 et 999
export const prizeAt = (n) => WHEEL.prizes.find((p) => (n -= p.chance) < 0);

// Le spam ne compte pas pour les points (le message part quand même). C'est du spam quand on a déjà envoyé
// « max » messages, emojis ou images qui se ressemblent, parmi ses derniers messages dans la conversation.
// Pour les GIF, c'est à la suite : le même GIF peut revenir plus tard, après un autre message.
export const SPAM = {
  max: { message: 5, emoji: 4, image: 5, file: 5, gif: 2 }, // ceux-là comptent, pas les suivants
  among: 10,            // on regarde ses 10 derniers messages...
  within: 10 * 60_000,  // ... s'ils ont moins de 10 minutes
  alike: 0.8,           // à partir de 80 % de ressemblance, deux textes sont « similaires »
};

// On porte un seul article de chaque sorte à la fois
export const KINDS = [
  { id: 'cadre', name: 'Cadres' },
  { id: 'pseudo', name: 'Pseudos' },
  { id: 'bulle', name: 'Bulles' },
  { id: 'badge', name: 'Badges' },
];

// Le Pass : l'article le plus cher. Quand on l'a, tout le reste est gratuit, même les objets de saison
// (les prochains aussi, et ceux dont la vente est finie). Il ne se porte pas.
export const PASS = { id: 'pass-boutique', kind: 'pass', name: 'Pass Boutique', price: 10000 };

// L'onglet « Saison » : des objets collector, vendus jusqu'au soir de cette date (à minuit, heure universelle).
// Après, on ne peut plus les acheter, mais ceux qui les ont les gardent pour toujours.
// Prochaine saison : change la date et les parties, et ajoute des articles avec leur « season » (sans effacer les anciens).
export const SEASON = {
  until: '2027-01-31',
  parts: [
    { id: 'noel', name: 'Noël collector' },
    { id: 'nouvelan', name: 'Nouvel An 2027' },
  ],
};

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

  // ----- Saison : Noël collector -----
  { id: 'cadre-sucredorge', kind: 'cadre', name: 'Sucre d’orge', price: 200, season: 'noel' },
  { id: 'cadre-houx', kind: 'cadre', name: 'Houx', price: 350, season: 'noel' },
  { id: 'cadre-guirlande', kind: 'cadre', name: 'Guirlande', price: 700, season: 'noel' },
  { id: 'pseudo-lutin', kind: 'pseudo', name: 'Lutin', price: 200, season: 'noel' },
  { id: 'bulle-pull', kind: 'bulle', name: 'Pull de Noël', price: 350, season: 'noel' },
  { id: 'bulle-neige', kind: 'bulle', name: 'Neige', price: 450, season: 'noel' },
  { id: 'badge-sapin', kind: 'badge', name: 'Sapin', price: 90, emoji: '🎄', season: 'noel' },
  { id: 'badge-cadeau', kind: 'badge', name: 'Cadeau', price: 90, emoji: '🎁', season: 'noel' },
  { id: 'badge-bonhomme', kind: 'badge', name: 'Bonhomme', price: 150, emoji: '⛄', season: 'noel' },
  { id: 'badge-perenoel', kind: 'badge', name: 'Père Noël', price: 400, emoji: '🎅', season: 'noel' },
  // ----- Saison : Nouvel An 2027 -----
  { id: 'cadre-minuit', kind: 'cadre', name: 'Minuit', price: 500, season: 'nouvelan' },
  { id: 'cadre-artifice', kind: 'cadre', name: 'Feu d’artifice', price: 900, season: 'nouvelan' },
  { id: 'pseudo-paillettes', kind: 'pseudo', name: 'Paillettes', price: 600, season: 'nouvelan' },
  { id: 'bulle-confettis', kind: 'bulle', name: 'Confettis', price: 300, season: 'nouvelan' },
  { id: 'bulle-artifice', kind: 'bulle', name: 'Bouquet final', price: 600, season: 'nouvelan' },
  { id: 'badge-fete', kind: 'badge', name: 'Fête', price: 90, emoji: '🎉', season: 'nouvelan' },
  { id: 'badge-etincelles', kind: 'badge', name: 'Étincelles', price: 150, emoji: '✨', season: 'nouvelan' },
  { id: 'badge-artifice', kind: 'badge', name: 'Fusées', price: 250, emoji: '🎆', season: 'nouvelan' },
  { id: 'badge-2027', kind: 'badge', name: 'An 2027', price: 1000, emoji: '2027', season: 'nouvelan' }, // pas un emoji : une petite plaque dorée
];

export const itemById = (id) => (id === PASS.id ? PASS : ITEMS.find((it) => it.id === id) || null);

// Ce que coûte un article pour quelqu'un, avec ou sans le Pass
export const priceFor = (it, hasPass) => (hasPass ? 0 : it.price);
// Peut-on l'avoir en ce moment ? Les objets de saison seulement avant la date de fin, sauf avec le Pass
export const onSale = (it, hasPass, now) => !it.season || hasPass
  || (SEASON.parts.some((p) => p.id === it.season) && now < Date.parse(SEASON.until) + 86400000);
