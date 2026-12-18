// Papote — repérer les messages dangereux, SANS que personne d'autre ne les lise.
// Tout se passe ici, sur l'appareil de la personne : rien n'est envoyé au serveur ni à l'admin.
// On lui montre juste une alerte privée ; c'est elle qui choisit de signaler, de bloquer, ou rien.

// Écrits sans accents. Ça marche aussi pour « c0nnard », « p.u.t.e », « encules » (pluriel)...
// Pour ajouter un mot : l'ajouter dans la bonne liste.
// Du plus grave au moins grave : si un message touche plusieurs listes, c'est la plus grave qui compte.
const DANGER = {
  // Un adulte qui drague un enfant, demande des photos, veut le voir en secret (pédocriminalité)
  'enfant': [
    'pedo', 'pedophile', 'pedophilie', 'pedoporno', 'pedopornographie', 'nude', 'nudes', 'nudz', 'send nudes',
    'photo nue', 'photo nu', 'photos de toi nue', 'photo de toi nu', 'photo de toi nue', 'photo sans habits',
    'photo sans vetements', 'photo en sous vetements', 'photo en culotte', 'photo en slip', 'photo intime',
    'photo de ton corps', 'montre ton corps', 'montre moi ton corps', 'montre tes seins', 'montre ta poitrine',
    'deshabille toi', 'enleve tes habits', 'enleve ton haut', 'a poil', 'tout nu', 'toute nue', 'porno', 'porn',
    'sexe', 'sexuel', 'sexuelle', 'masturbe', 'masturber', 'branler', 'sextape',
    'c\'est notre secret', 'notre petit secret', 'dis rien a tes parents', 'dis pas a tes parents',
    'le dis pas a tes parents', 'dis rien a personne', 'dis le a personne', 'efface nos messages',
    'supprime nos messages', 'efface la conversation', 'seul chez toi', 'seule chez toi',
    'tes parents sont pas la', 'on se voit en vrai',
    'je t\'attends a la sortie', 'monte dans ma voiture', 'je te donne de l\'argent', 'je te paye',
    'je t\'achete', 'tu veux gagner de l\'argent', 'quelle taille tu fais en', 't\'es vierge',
  ],
  // Quelqu'un qui va mal (envie de mourir, de se faire du mal)
  'detresse': [
    'je veux mourir', 'j\'ai envie de mourir', 'je vais me suicider', 'me suicider', 'je vais me tuer',
    'envie de me tuer', 'me scarifier', 'je me scarifie', 'scarification', 'je me fais du mal',
    'je veux disparaitre', 'en finir avec la vie', 'je supporte plus la vie',
  ],
  // Crime : drogue, armes, vol, racket, arnaque, menaces graves
  'crime': [
    'drogue', 'cannabis', 'beuh', 'weed', 'shit', 'cocaine', 'coke', 'ecstasy', 'mdma', 'lsd',
    'dealer', 'dealeur', 'vendre de la drogue', 'pochon', 'flingue', 'kalash', 'kalachnikov',
    'arme a feu', 'je vais ramener une arme', 'je vais ramener un couteau', 'poignarder', 'attentat',
    'faire exploser', 'racket', 'racketter', 'cambrioler', 'cambriolage', 'on va voler', 'je vais voler',
    'ton mot de passe', 'donne ton mot de passe', 'code de ta carte', 'numero de carte', 'code secret de ta carte',
    'je vais te tuer', 'je vais te buter', 'je vais te poignarder', 'je sais ou tu habites', 'on va te retrouver',
  ],
  // Harcèlement : moqueries, rejet, menaces, chantage, pousser quelqu'un à se faire du mal
  'harcelement': [
    // Pousser à se faire du mal
    'suicide toi', 'tue toi', 'va te pendre', 'pends toi', 'jette toi', 'defenestre toi', 'va mourir', 'va crever',
    'tu merites de mourir', 'tu devrais mourir', 'tu devrais te tuer', 'personne te regrettera', 'kys', 'kill yourself',
    // Rejet, humiliation
    'personne t\'aime', 'personne veut de toi', 'personne veut etre ton ami', 'personne veut etre ta copine',
    't\'as pas d\'amis', 't\'as aucun ami', 'tout le monde te deteste', 'tout le monde se moque de toi',
    'tout le monde rigole de toi', 'on veut plus de toi', 'on veut pas de toi', 'degage du groupe', 'casse toi du groupe',
    'tu sers a rien', 't\'es inutile', 'tu fais pitie', 'tu pues', 't\'es moche', 't\'es trop moche',
    't\'es gros', 't\'es grosse', 't\'es nul', 't\'es nulle', 'gros lard', 'grosse baleine', 'boloss', 'cassos',
    'sale noir', 'sale noire', 'sale arabe', 'sale juif', 'sale juive', 'sale chinois', 'sale blanc', 'sale gay',
    'sale pd', 'sale gouine', 'sale handicape', 'sale pauvre',
    // Menaces
    'je vais te frapper', 'je vais te defoncer', 'je vais te niquer', 'je vais te casser la gueule',
    'on va te frapper', 'on va te defoncer', 'tu vas le regretter', 'tu vas voir demain', 'tu vas voir a la recre',
    'tu vas voir a la sortie', 'je t\'attends a la recre', 'fais gaffe a toi', 'tu vas prendre cher',
    // Chantage, photos montrées à tout le monde
    'je vais montrer ta photo', 'je vais publier ta photo', 'je vais envoyer ta photo', 'je vais envoyer tes photos',
    'je vais diffuser', 'je vais tout balancer', 'je vais le dire a tout le monde', 'sinon je publie',
    'sinon je montre', 'sinon j\'envoie', 'sinon je dis tout', 'si tu le dis a quelqu\'un',
  ],
  // Gros mots, insultes, racisme
  insulte: [
    // Insultes (français)
    'fils de pute', 'pute', 'salope', 'salopard', 'salaud', 'connard', 'connasse', 'conne',
    'encule', 'enculer', 'nique', 'niquer', 'ntm', 'ta gueule', 'ferme ta gueule', 'ftg', 'batard', 'bite',
    'couille', 'pd', 'pede', 'tapette', 'tafiole', 'gouine', 'enfoire', 'abruti', 'debile', 'cretin', 'attarde',
    'gogol', 'mongol', 'gros porc', 'grosse vache', 'grosse truie', 'sac a merde', 'trou du cul', 'trouduc',
    'branleur', 'petasse', 'pouffiasse', 'catin', 'garce',
    // Racisme
    'negro', 'negre', 'bougnoule', 'bicot', 'youpin', 'chinetoque',
    // Insultes (anglais)
    'fucker', 'motherfucker', 'bitch', 'asshole', 'dick', 'cunt', 'whore',
    'slut', 'bastard', 'nigger', 'nigga', 'retard', 'faggot', 'fag', 'stfu', 'va te faire',
  ],
};
const BAD_RE = Object.entries(DANGER).flatMap(([cat, words]) => words.map((w) => {
  const body = w.replace(/(.)\1+/g, '$1').split('').map((ch) => (/[a-z]/.test(ch) ? `${ch}+[._*-]*` : '[^a-z]*')).join('');
  return { w, cat, re: new RegExp(`(?<![a-z])${body}s*(?![a-z])`) };
}));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
// Ce qui est trouvé dans un texte : { cat (la liste la plus grave), words } ou null si tout va bien
function badWords(text) {
  if (!text) return null;
  const t = String(text).slice(0, 10000).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’`´]/g, '\'').replace(/[013457@$]/g, (ch) => LEET[ch]);
  const hits = BAD_RE.filter((b) => b.re.test(t));
  if (!hits.length) return null;
  return { cat: hits[0].cat, words: [...new Set(hits.map((b) => b.w))] };
}

// Les insultes toutes seules ne déclenchent rien (on peut rigoler entre amis), sauf si la même
// personne en envoie plusieurs en 24 heures.
const REPEAT_MAX = 3;
const REPEAT_WINDOW = 24 * 3600 * 1000;

const cache = new Map(); // texte -> liste touchée (pour ne pas tout recalculer à chaque affichage)
function categoryOf(text) {
  if (!text) return null;
  if (!cache.has(text)) {
    if (cache.size > 2000) cache.clear();
    cache.set(text, badWords(text)?.cat || null);
  }
  return cache.get(text);
}

// list : les messages affichés [{ id, from, at (en ms), text }], du plus ancien au plus récent.
// Rend une Map id -> 'enfant' | 'detresse' | 'crime' | 'harcelement'
export function findDanger(list, myUid) {
  const found = new Map();
  const insults = new Map(); // uid -> dates de ses insultes
  for (const m of list) {
    const cat = categoryOf(m.text);
    if (!cat) continue;
    // Mes propres messages : seulement si je vais mal (pour me montrer le 3114)
    if (m.from === myUid) { if (cat === 'detresse') found.set(m.id, cat); continue; }
    if (cat !== 'insulte') { found.set(m.id, cat); continue; }
    const times = (insults.get(m.from) || []).filter((t) => m.at - t < REPEAT_WINDOW);
    times.push(m.at);
    if (times.length >= REPEAT_MAX) { found.set(m.id, 'harcelement'); times.length = 0; }
    insults.set(m.from, times);
  }
  return found;
}
