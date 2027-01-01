// Team Papote : le compte officiel, que tout le monde a dans ses conversations.
// Il écrit à chaque personne (jamais dans les groupes) : à l'inscription, quand un invité rapporte des points,
// et le 1er janvier à minuit pile.
// Personne ne peut lui répondre, l'appeler ou se connecter avec ce compte.
// Ce fichier sert des deux côtés : le serveur (src/index.js) y lit les textes, et l'appli (app.js) reconnaît le compte.

import { POINTS, INVITE } from './boutique.js';

// Un pseudo normal n'a jamais d'espace : personne ne peut s'appeler exactement pareil.
// Ne change jamais l'uid : les conversations déjà créées ne seraient plus reconnues.
export const TEAM = { uid: 'TeamPapoteOfficiel00', name: 'Team Papote' };

// Un « ! » ne se retrouve jamais tout seul au début d'une ligne
const tidy = (text) => text.replace(/ (?=[!?:])/g, '\u00a0');

// La première ligne sert aussi de notification et d'aperçu dans la liste.
// Le paragraphe qui commence par 🎁 est mis en valeur dans l'appli. Les points sont ajoutés par le serveur (sendWishes).
export const wishText = (year) => tidy(`Bonne année ${year} ! 🎆

Team Papote te souhaite une année pleine de bons moments, de fous rires et de longues discussions avec tes amis.

🎁 Cadeau : ${POINTS.newYear} points gratuits ! Ils sont déjà sur ton compte.

Les points, comment ça marche ?
• Discute : tu gagnes 1 point tous les ${POINTS.every} messages envoyés.
• Tous les ${POINTS.bonusEvery} messages envoyés à un même ami, tu as ${POINTS.bonus} points en plus.
• Dépense-les dans la boutique : cadres, pseudos, bulles et badges, que tes amis voient aussi.
• Ça ne coûte jamais d’argent.

Merci d’être là !`);

// by : celui dont on a suivi le lien d'invitation ; asked : sa demande d'ami attend déjà
export const welcomeText = (name, by = null, asked = false) => tidy(`Bienvenue sur Papote, ${name} ! 👋

Ici, c’est Team Papote, le compte officiel. On t’écrit pour les grandes occasions.
${by ? `
🎁 Cadeau : ${INVITE.welcome} points gratuits, parce que ${by} t’a invité ! Tu peux les dépenser dans la boutique.
` : ''}
${asked ? `Pour commencer, regarde la demande d’ami de ${by}. Tu peux l’accepter ou la refuser.` : 'Pour commencer, ajoute un ami : il te faut juste son pseudo exact.'}`);

// Mon invité discute vraiment : les points arrivent (ajoutés par le serveur, countReferral)
export const invitedText = (name) => tidy(`${INVITE.points} points pour toi ! 🎉

Merci d’avoir invité ${name} sur Papote !

🎁 Cadeau : ${INVITE.points} points gratuits ! Ils sont déjà sur ton compte.`);

// Un message de fête porte une étiquette (« annee-2027 ») : c'est elle qui lance l'animation à l'ouverture.
// Elle est posée par le serveur, un message normal ne peut pas l'avoir.
export const partyTag = (year) => `annee-${year}`;
export const partyYear = (m) => m?.party?.match(/^annee-(\d{4})$/)?.[1] || null;
