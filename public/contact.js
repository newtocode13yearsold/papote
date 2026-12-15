// contact.js — la page Contact (marche sans compte). La réponse se lit avec un code secret.
const $ = (id) => document.getElementById(id);
const HELP = {
  question: '',
  contester: 'Dis quelle décision tu contestes et pourquoi. Tu as 6 mois pour le faire.',
  donnees: 'Dis ce que tu veux : voir, corriger ou effacer tes données. Avec un compte, c’est plus rapide dans Papote → Personnaliser → Mon compte.',
  illegal: 'Dis ce que c’est, pourquoi c’est illégal, qui l’a envoyé (pseudo) et quand. N’envoie jamais de photo intime. Tu peux aussi prévenir la police : internet-signalement.gouv.fr.',
};
const ERRORS = {
  'too-many': 'Trop de messages envoyés. Réessaie plus tard.',
  empty: 'Ton message est trop court : 10 lettres minimum.',
  'too-long': 'Ton message est trop long.',
  'not-found': 'Aucun message avec ce code. Vérifie les majuscules et les minuscules.',
};
async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(ERRORS[d.error] || 'Ça n’a pas marché. Réessaie.');
  return d;
}
const why = (err) => (err instanceof TypeError ? 'Pas de connexion internet.' : err.message);

const kind = $('kind');
const help = () => { $('kindHelp').textContent = HELP[kind.value]; };
const want = new URLSearchParams(location.search).get('motif');
if (Object.hasOwn(HELP, want)) kind.value = want;
kind.addEventListener('change', help);
help();

$('contactForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button');
  btn.disabled = true;
  $('contactMsg').textContent = '';
  try {
    const { code } = await post('/api/contact', { kind: f.kind.value, name: f.elements.name.value, text: f.text.value });
    $('codeOut').textContent = code;
    $('codeBox').hidden = false;
    f.hidden = true;
    $('codeBox').scrollIntoView({ block: 'center' });
  } catch (err) { $('contactMsg').textContent = why(err); }
  btn.disabled = false;
});
$('codeCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('codeOut').textContent); $('codeCopy').textContent = 'Copié ✓'; } catch { /* le code reste affiché */ }
});

$('answerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('answerOut');
  const line = (cls, text) => { const p = document.createElement('p'); p.className = cls; p.textContent = text; return p; };
  try {
    const r = await post('/api/contact-answer', { code: e.target.code.value });
    out.replaceChildren(
      line('legal-date', `Ton message du ${new Date(r.at).toLocaleDateString('fr-FR')} : « ${r.text} »`),
      line('legal-answer', r.answer || 'Pas encore de réponse. Reviens plus tard avec le même code.'),
    );
  } catch (err) { out.replaceChildren(line('msg', why(err))); }
});
