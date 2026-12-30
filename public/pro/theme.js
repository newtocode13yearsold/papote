// Mode jour / nuit de Papote Pro : chargé AVANT la page pour éviter un "flash" de la mauvaise couleur.
(function () {
  // Papote Pro a sa propre adresse (relais-pro/), sinon Chrome ne veut pas l'installer à côté de Papote.
  // Qui arrive par l'ancienne (papote.….workers.dev/pro/) est envoyé à la nouvelle, invitation comprise.
  var old = /^papote\.(.+\.workers\.dev)$/.exec(location.hostname);
  if (old) {
    window.__proMoved = true;
    var go = function () { location.replace('https://papote-pro.' + old[1] + location.pathname + location.search + location.hash); };
    // L'ancien service worker s'en va avec ses notifications : sinon elles arriveraient en double
    if (navigator.serviceWorker) navigator.serviceWorker.getRegistration('/pro/').then(function (r) { return r && r.unregister(); }).then(go, go);
    else go();
  }
  var KEY = 'papote_pro_theme';
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  function read() { try { return localStorage.getItem(KEY) || 'auto'; } catch (e) { return 'auto'; } }
  function apply() {
    var t = read();
    var dark = t === 'dark' || (t !== 'light' && mq.matches);
    document.documentElement.setAttribute('data-mode', dark ? 'dark' : 'light');
  }
  apply();
  if (mq.addEventListener) mq.addEventListener('change', apply); else mq.addListener(apply);
  window.ProTheme = {
    get: read,
    set: function (t) { try { localStorage.setItem(KEY, t); } catch (e) {} apply(); },
  };
  // Le navigateur peut proposer d'installer l'appli avant que app.js soit chargé : on garde ça de côté
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); window.__proInstall = e; });
})();
