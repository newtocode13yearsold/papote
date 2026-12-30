// L'adresse de Papote Pro : https://papote-pro.<ton-compte>.workers.dev
// Papote et Papote Pro sont deux applis. À la même adresse, Chrome les prend pour une seule :
// si Papote est installé, il refuse d'installer Papote Pro. Ici, Papote Pro a son adresse à lui.
// Ce relais ne garde rien : il passe chaque demande au serveur de Papote (mêmes comptes, mêmes données).
// Une nouvelle version de Papote arrive donc ici toute seule.
const PAPOTE_SEUL = /^\/(index(\.html)?|admin(\.html)?)?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (PAPOTE_SEUL.test(url.pathname)) {
      // « /?amis » : les liens de Papote Pro vers Papote. Sinon, l'accueil d'ici est Papote Pro.
      const amis = url.searchParams.has('amis') || url.pathname.startsWith('/admin');
      const to = amis ? `${url.protocol}//${url.host.replace(/^papote-pro\./, 'papote.')}${url.pathname}` : `${url.origin}/pro/`;
      if (to !== request.url) return Response.redirect(to, 302);
    }
    return env.PAPOTE.fetch(request);
  },
};
