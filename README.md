# Papote

Un petit site pour discuter avec ses amis :

1. Crée ton compte avec ton **email**, un **pseudo** et un mot de passe.
2. Ajoute tes amis avec leur pseudo exact (ils doivent accepter ta demande).
3. Discute avec eux en direct, seul à seul ou en groupe (3 à 20 personnes).

Dans une conversation : photos et fichiers, **messages vocaux** (bouton micro), emojis et **GIF**,
réactions, répondre à un message, **modifier ou supprimer** ses messages, « … écrit » quand l'autre tape,
**chercher** un mot, **épingler** la conversation en haut de la liste. Chacun peut mettre une
**photo de profil** (Personnaliser). Les **notifications** arrivent même quand Papote est fermé.

Et aussi :

- **Mise en forme** : `*gras*`, `_italique_`, `~barré~`, `` `code` ``, et les liens deviennent cliquables.
- **Brouillons** : ce que tu commences à écrire reste là quand tu changes de conversation.
- **Non lus** : le nombre de messages pas lus s'affiche à côté de chaque conversation ;
  on peut aussi « Marquer comme non lu » (menu ⋮).
- **Archiver** une conversation pour ranger la liste (elle revient dans « Archivées »).
- **Messages enregistrés ⭐** : garde un message pour le retrouver plus tard (bouton étoile en haut).
- **Épingler un message** en haut de la conversation, pour tout le monde.
- **Profil et surnom** : touche le nom en haut de la conversation pour voir le profil d'un ami
  et lui donner un surnom que toi seul vois.
- **Messages programmés ⏰** (menu +) : choisis l'heure, le message part tout seul, même Papote fermé.
- **Règles et signalement 🚩** : on accepte les règles de Papote en créant son compte (les anciens comptes
  les acceptent à leur prochaine connexion). Un message gênant → clic droit / appui long → « Signaler ».
  L'admin le voit dans *Personnaliser → Messages signalés* et peut le supprimer pour tout le monde
  (les photos signalées ne lui sont jamais montrées, seulement le texte).
- **Bannir** : l'admin peut bannir un compte (tableau de bord admin → *Comptes*, ou depuis un message signalé).
  Le compte est déconnecté partout et ne peut plus se reconnecter.
- **Retirer quelqu'un d'un groupe** : dans le tableau de bord admin → *Groupes*, l'admin voit les groupes et
  leurs membres (jamais les messages) et peut retirer quelqu'un. Ses messages restent, son compte aussi.
- **Supprimer un compte pour toujours** : l'admin peut aussi effacer un compte (il faut retaper le pseudo
  pour confirmer). Son compte, ses conversations seul à seul et ses messages dans les groupes disparaissent ;
  les signalements et les preuves restent.
- **Supprimer son propre compte** : chacun peut effacer son compte (*Personnaliser → Mon compte*), en redonnant
  son email et son mot de passe (pour qu'un ami qui emprunte le téléphone ne puisse pas le faire).
  Même effacement que par l'admin : compte, conversations seul à seul, messages dans les groupes, photo, stickers.
  Les signalements et les preuves restent.
- **Contexte des signalements** : avec le message signalé, l'admin voit les 10 messages d'avant et les 10
  d'après (texte seulement). L'admin ne peut jamais lire une conversation qu'on ne lui a pas signalée
  (le secret des correspondances l'interdit).
- **Messages dangereux** : repérés sur l'appareil de la personne qui les reçoit (`public/safety.js`), jamais par
  le serveur. Elle seule voit une alerte avec les numéros d'aide (119, 3018, 3114, 17) et les boutons
  « Signaler » et « Bloquer ». Rien ne part chez l'admin sans un vrai signalement.
- **Contre les inconnus** : on ne trouve quelqu'un qu'avec son pseudo exact ; avant d'accepter un ami, Papote
  montre les amis en commun ; on entre dans un groupe seulement après avoir accepté l'invitation ; un compte
  signalé par 2 personnes ne peut plus envoyer de demandes d'ami tant que l'admin n'a pas traité les signalements.
- **Preuves** : la photo ou le fichier d'un message signalé est gardé 1 an, même si le message est effacé,
  pour la police si besoin (personne ne peut le voir dans Papote). Les photos « à voir une fois » restent
  encore 7 jours cachées après avoir été vues, pour pouvoir les signaler.
- **Pages légales** (lisibles sans compte) : `/conditions`, `/confidentialite`, `/mentions-legales` et `/contact`.
  La page Contact marche sans email : on reçoit un code secret pour lire la réponse. L'admin répond dans
  tableau de bord → *Messages*.
- **Modération juste (DSA)** : celui qui signale reçoit une confirmation puis la décision ; la personne
  sanctionnée est prévenue avec la raison et peut contester pendant 6 mois (*Personnaliser → Signalements et
  décisions*, ou page Contact si le compte est suspendu). On ne dit jamais qui a signalé.
- **Mes données (RGPD)** : *Personnaliser → Mon compte* → télécharger ses données (JSON) ou corriger son email.
- **Durées de conservation** : les constantes `KEEP_…` en haut de `src/index.js` (signalement traité 1 an,
  jamais traité 6 mois, preuve 1 an, décisions 6 mois). Elles sont écrites aussi dans `confidentialite.html` :
  change les deux. Le ménage passe au moins une fois par jour.
- **Image sexuelle d'un mineur** : le tableau de bord dit de contacter PHAROS ou la police, et l'admin peut
  effacer la preuve pour de bon (sans la voir) quand ils ont répondu.
- **Sécurité** : `public/_headers` ajoute les en-têtes de sécurité (CSP, anti-iframe…) à toutes les pages,
  et un cookie ne marche plus du tout après une déconnexion, un nouveau mot de passe ou un bannissement.
- **Points et boutique 🛍️** : on gagne 1 point tous les 3 messages envoyés, et un bonus de 10 points tous les
  50 messages envoyés à un même ami. Pas de maximum par jour.
  Le spam ne compte pas : au-delà de 5 messages ou images qui se ressemblent, ou de 4 messages avec seulement des emojis
  (parmi ses 10 derniers messages dans la conversation, en 10 minutes), ou de 2 fois le même GIF à la suite, le message part mais ne rapporte rien, et une page le dit (`src/spam.js`).
  Avec ses points, on achète un cadre de photo, une couleur de pseudo, un style de bulle ou un badge, que tous ses amis voient.
  Un article acheté reste à soi : on peut le porter ou l'enlever quand on veut. Les points ne s'achètent pas avec de l'argent.
  L'admin voit les points de chacun, et combien il en a dépensé, dans le tableau de bord admin → *Comptes*.
  Il peut aussi donner des points à qui il veut (bouton « + » à côté des points) : la personne est prévenue.
  Trois onglets : *Boutique*, *Saison* (objets collector de Noël et du Nouvel An, en vente jusqu'au 31 janvier 2027 ;
  ceux qui les ont les gardent) et *Mes objets* (tout ce qu'on a acheté, pour le porter ou l'enlever).
  Le **Pass Boutique** coûte 10 000 points : après, tout est gratuit, même les objets de saison dont la vente est finie.
  Les règles, les articles, les prix et la date de fin de saison sont dans `public/boutique.js` ; leurs dessins, à la fin de `public/style.css`.
- **Roue de la chance 🎡** : un ticket coûte 20 points, et la roue donne un lot au hasard : rien, des points (de 5 à 100),
  le ticket remboursé, un tour gratuit, un badge ou un objet de la boutique qu'on n'a pas encore, ou le jackpot de 500 points.
  Au plus 5 tickets par jour (minuit, heure de Paris), et la chance de chaque lot est affichée sous la roue.
  C'est le serveur qui tire au sort, l'appli ne fait que tourner. En moyenne on perd un peu de points : la roue ne remplace pas les discussions.
  Le prix, le maximum, les lots et leurs chances sont dans `public/boutique.js` (`WHEEL`).
- **Inviter un ami** : le bouton sous la boutique donne un lien personnel (`/#invite=…`) pour quelqu'un qui n'a pas de compte.
  Le nouveau reçoit **20 points** à l'inscription et trouve la demande d'ami de celui qui l'invite (il l'accepte ou non).
  Celui qui invite gagne **100 points** quand le nouveau a envoyé 10 messages sur 2 jours différents (heure de Paris, sans le spam) :
  Papote ne vérifie pas les emails, et c'est ce qui rend les faux comptes peu rentables. Au plus 5 invités récompensés par mois.
  Le même bouton montre où en est chaque invité. Les règles sont dans `public/boutique.js` (`INVITE`).
- **Team Papote 🎆** : le compte officiel, que tout le monde a dans ses conversations (seul à seul, jamais dans les groupes).
  Il souhaite la bienvenue aux nouveaux comptes, et la bonne année à chacun le 1er janvier, **à minuit pile chez lui**
  (son appareil dit son fuseau horaire ; si son horloge est fausse, on se fie à sa connexion internet ; et si on ne sait rien,
  on prend l'heure de Paris). Ça repart tout seul chaque année.
  Ce message offre **50 points** à chacun et explique comment marchent les points (le nombre est dans `public/boutique.js`).
  À la première ouverture du message, un feu d'artifice écrit l'année ; un bouton permet de le revoir.
  Personne ne peut lui répondre, le bloquer ou se connecter avec ce compte, et il ne compte pas dans les chiffres de l'admin.
  Les textes sont dans `public/equipe.js`, l'animation dans `public/fete.js`.
- **Accueil** : sur ordinateur, quand aucune conversation n'est ouverte, on voit ce qu'on a raté (messages pas lus,
  demandes d'amis, invitations), qui est en ligne, et son **objectif** : un article de la boutique avec les points qui manquent.
  On choisit son objectif dans la boutique (bouton « En faire mon objectif » sur un article trop cher) ; il est gardé dans le navigateur.
- **Raccourcis clavier** (touche `?`) : Ctrl+K pour chercher un ami, Alt+↑/↓ pour changer de conversation,
  ↑ pour modifier ton dernier message.

## Papote Pro : travailler en équipe

À l'adresse **`/pro/`** du même site (`https://papote.<ton-compte>.workers.dev/pro/`). C'est le **même compte** que Papote,
avec un profil en plus : nom complet, poste, entreprise, téléphone, horaires et fuseau horaire.
Le poste et l'entreprise peuvent être différents dans chaque espace.
Les amis de Papote ne voient pas ce profil, et les messages des deux côtés ne se mélangent pas.

- **Espaces de travail** : un par équipe, chacun avec sa couleur et son logo. On invite ses amis Papote en un clic
  (l'invitation arrive dans la conversation Papote), ou n'importe qui avec un lien. Rôles : propriétaire, admin, membre.
- **Canaux** ouverts ou privés, **messages directs** à 9 maximum, favoris, sourdine par canal.
- **Fils** de réponses, @mentions (`@canal`, `@ici`), réactions, fichiers, messages épinglés, gardés ou programmés.
- **Sondages** : on choisit parmi des réponses, ou chacun écrit la sienne directement sur la carte (« Réponse libre »), une seule ou plusieurs.
- **Tâches** : tableau « À faire / En cours / Fini », avec une personne, une date, une priorité et des étapes à cocher.
  On filtre par personne. Un message peut devenir une tâche. Le bouton **Répartir** partage les tâches sans personne
  (et celles qu'on ajoute, une par ligne) entre les gens choisis, en donnant d'abord à ceux qui en ont le moins.
- **Note partagée** dans chaque canal, **rappels**, recherche (Ctrl+K), page « Aujourd'hui »
  avec les réunions, les messages à lire, mes tâches, puis le calendrier de l'équipe sur 12 mois.
- **Réunions** audio, vidéo et partage d'écran, à 8 maximum. On peut les **prévoir** (une fois, tous les jours de travail
  ou chaque semaine) : le canal reçoit l'invitation, chacun dit s'il vient, et un rappel part 10 minutes avant.
- **Statut**, pause des notifications, et pas de notification hors des horaires de travail (si on veut).
- Commandes : `/tache`, `/rappel`, `/sondage`, `/reunion`, `/statut`, `/sujet`, `/inviter`.

Le code : `public/pro/` (l'interface) et `src/pro.js` (le serveur, un Durable Object à part avec sa propre base).
`src/outils.js` contient ce que les deux parties partagent. Les signalements arrivent dans le même tableau de bord admin.

**Son adresse** : `https://papote-pro.<ton-compte>.workers.dev`. Deux applis à la même adresse, Chrome les prend pour une seule :
avec Papote déjà installé, il refusait d'installer Papote Pro. `relais-pro/` est un tout petit Worker qui passe
chaque demande au serveur de Papote (mêmes comptes, mêmes données). On s'y connecte une fois, avec le même email et le même
mot de passe. L'ancienne adresse `/pro/` renvoie vers la nouvelle, et une nouvelle version de Papote suffit pour les deux.

**Depuis Papote** : l'admin voit un bouton « Papote Pro » en haut de sa liste de discussions. Pour le montrer à d'autres,
mets leurs pseudos (séparés par des virgules) dans un secret : `npx wrangler secret put PRO_PSEUDOS`. Les autres ne voient rien.

## Comment ça marche

Tout tourne sur **Cloudflare** (Workers + Durable Objects), sans Firebase.

- **public/** : le site (pas besoin de build).
  - `index.html`, `style.css`, `app.js` : l'interface.
  - `api.js` : parle au serveur. Les comptes passent par `/api/signup`, `/api/login` et `/api/logout`
    (un cookie garde la session 60 jours). Tout le reste passe par **une seule connexion en direct**
    (WebSocket `/api/ws`) : messages, amis, groupes, réactions, « vu », qui est en ligne.
    Si le réseau coupe, l'appli se reconnecte toute seule et les messages en attente partent dès que ça revient.
  - `safety.js` : repère les messages dangereux, sur l'appareil seulement.
  - `boutique.js` : les points et les articles de la boutique (le serveur y lit aussi les prix).
  - `equipe.js` et `fete.js` : Team Papote, ses messages (le serveur les lit aussi) et son animation.
  - `sw.js` + `manifest.webmanifest` + `icons/` : notifications et **installer Papote comme une application**.
- **src/index.js** : le serveur.
  - Le Worker vérifie le cookie, puis passe la main aux Durable Objects.
  - `Papote` (un Durable Object avec une base SQLite) range les comptes, les amitiés, les groupes
    et les messages, et envoie les nouveautés en direct à chacun.
  - `BlobStore` (un Durable Object par conversation) range les photos et fichiers (15 Mo max par fichier).
    Seuls les membres de la conversation peuvent les voir.
- **Mots de passe** : ils ne quittent jamais l'appareil. Le navigateur en tire une empreinte
  (PBKDF2, 200 000 tours) et le serveur la hache encore une fois avant de la ranger.
- L'email n'est jamais montré aux autres, seulement le pseudo.

## Tester sur son ordi

```bash
npm install
npm run dev
```

Puis ouvre http://localhost:8787. Les données locales sont dans `.wrangler/` (efface ce dossier pour repartir de zéro).

## Mettre en ligne

Il faut un compte Cloudflare (gratuit).

```bash
npx wrangler login
npm run deploy
```

Le site sera sur `https://papote.<ton-compte>.workers.dev`, et Papote Pro sur `https://papote-pro.<ton-compte>.workers.dev`.

### En option

- **GIF** : crée une clé gratuite sur https://developers.giphy.com, puis
  `npx wrangler secret put GIPHY_KEY`. Sans clé, l'onglet GIF est simplement caché.
- **Mot de passe oublié** : l'admin de Papote crée le lien. Mets ton email dans un secret :
  `npx wrangler secret put ADMIN_EMAILS` (plusieurs admins : séparés par des virgules).
  Ton compte voit alors *Personnaliser → Mot de passe d'un ami* : tu écris le pseudo de l'ami,
  tu copies le lien et tu le lui envoies (il marche une fois, pendant 24 heures).
  Quand quelqu'un clique sur « Mot de passe oublié ? », Papote lui dit de te le demander.
  Avec ton propre nom de domaine sur Cloudflare, le lien peut plutôt partir tout seul par email :
  `npx wrangler email sending enable mondomaine.fr`, puis mets l'adresse d'envoi dans `wrangler.jsonc`
  (`"MAIL_FROM": "papote@mondomaine.fr"`) et redéploie.
  Pour tester sur son ordi : mets `MAIL_FROM="papote@example.com"` dans un fichier `.dev.vars` ;
  l'email n'est pas vraiment envoyé, son contenu s'affiche dans le terminal.
- **Notifications quand Papote est fermé** : rien à faire, la clé est créée toute seule au premier lancement.
  Sur iPhone, il faut d'abord installer Papote sur l'écran d'accueil (iOS 16.4 ou plus).

## Limites (offre gratuite Cloudflare)

- 100 000 requêtes par jour vers les Durable Objects (les messages WebSocket comptent 20 fois moins),
  5 Go de stockage en tout. C'est large pour une classe ou un groupe d'amis.
- Messages vocaux : 3 minutes maximum. Photo de profil : 300 Ko (réduite automatiquement).
- Les anciens comptes et messages Firebase n'ont pas été copiés : tout le monde se réinscrit.
