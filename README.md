# Papote

Un petit site pour discuter avec ses amis :

1. Crée ton compte avec ton **email**, un **pseudo** et un mot de passe.
2. Ajoute tes amis avec leur pseudo, ou choisis-les dans la liste « Tout le monde » (ils doivent accepter ta demande).
3. Discute avec eux en direct, seul à seul ou en groupe (3 à 20 personnes).

## Comment ça marche

Tout tourne sur **Cloudflare** (Workers + Durable Objects), sans Firebase.

- **public/** : le site (pas besoin de build).
  - `index.html`, `style.css`, `app.js` : l'interface.
  - `api.js` : parle au serveur. Les comptes passent par `/api/signup`, `/api/login` et `/api/logout`
    (un cookie garde la session 60 jours). Tout le reste passe par **une seule connexion en direct**
    (WebSocket `/api/ws`) : messages, amis, groupes, réactions, « vu », qui est en ligne.
    Si le réseau coupe, l'appli se reconnecte toute seule et les messages en attente partent dès que ça revient.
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

Le site sera sur `https://papote.<ton-compte>.workers.dev`.

## Limites (offre gratuite Cloudflare)

- 100 000 requêtes par jour vers les Durable Objects (les messages WebSocket comptent 20 fois moins),
  5 Go de stockage en tout. C'est large pour une classe ou un groupe d'amis.
- « Mot de passe oublié » n'existe pas encore (il faudrait pouvoir envoyer des emails).
- Les anciens comptes et messages Firebase n'ont pas été copiés : tout le monde se réinscrit.
