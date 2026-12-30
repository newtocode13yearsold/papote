// La mise en forme des messages : *gras*, _italique_, ~barré~, `code`, blocs ```, > citation, - liste,
// liens, @pseudo et #canal. On fabrique des éléments un par un : jamais de HTML venu d'un message.
import { h } from './outils.js';

const WORD = /[\p{L}\p{N}]/u;
const TOKEN = /`([^`\n]+)`|((?:https?:\/\/|www\.)[^\s<>"]+)|@([\p{L}\p{N}_.]{3,20})|#([\p{L}\p{N}_-]{2,40})|\*\*([^\n]+?)\*\*|\*([^\s*](?:[^\n*]*[^\s*])?)\*|_([^\s_](?:[^\n]*?[^\s_])?)_|~([^\s~](?:[^\n~]*[^\s~])?)~/gu;

// ctx : { mention(nom) → élément ou null, channel(nom) → élément ou null }
export function inline(out, text, ctx) {
  const re = new RegExp(TOKEN.source, 'gu');
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const alone = !WORD.test(text[m.index - 1] || ' ');
    const closed = !WORD.test(text[m.index + m[0].length] || ' ');
    const wrap = (tag, s) => { const el = h(tag); inline(el, s, ctx); return el; };
    let node = null;
    let len = m[0].length;
    if (m[1]) node = h('code', null, m[1]);
    else if (m[2] && alone) {
      // La ponctuation collée à la fin ne fait pas partie du lien
      const url = m[2].replace(/[.,!?;:'»)\]}*_~]+$/, '');
      if (url.length > 8) { len = url.length; node = h('a', { href: url.startsWith('www.') ? `https://${url}` : url, target: '_blank', rel: 'noopener noreferrer' }, url); }
    } else if (m[3] && alone) {
      const name = m[3].replace(/\.+$/, '');
      node = ctx.mention?.(m[3]) || ctx.mention?.(name);
      if (node) len = 1 + (ctx.mention(m[3]) ? m[3] : name).length;
    } else if (m[4] && alone) node = ctx.channel?.(m[4]);
    else if (m[5]) node = wrap('strong', m[5]);
    else if (m[6] && alone && closed) node = wrap('strong', m[6]);
    else if (m[7] && alone && closed) node = wrap('em', m[7]);
    else if (m[8] && alone && closed) node = wrap('s', m[8]);
    if (!node) { re.lastIndex = m.index + 1; continue; }
    out.append(text.slice(last, m.index), node);
    last = re.lastIndex = m.index + len;
  }
  out.append(text.slice(last));
  return out;
}

export function rich(text, ctx = {}) {
  const box = document.createDocumentFragment();
  // Les blocs de code d'abord : rien n'est mis en forme dedans
  text.split(/```(?:[a-z]*\n)?([\s\S]*?)```/).forEach((part, i) => {
    if (i % 2) { box.append(h('pre', null, h('code', null, part.replace(/\n$/, '')))); return; }
    let block = null; // { tag, el } : la liste ou la citation en cours
    let para = null;
    for (const line of part.replace(/^\n|\n$/g, '').split('\n')) {
      const li = line.match(/^\s*(?:[-•]|(\d{1,3})[.)])\s+(.*)$/);
      const qt = line.match(/^>\s?(.*)$/);
      if (li || qt) {
        para = null;
        const tag = qt ? 'blockquote' : li[1] ? 'ol' : 'ul';
        if (block?.tag !== tag) { block = { tag, el: h(tag, li?.[1] ? { start: li[1] } : null) }; box.append(block.el); }
        block.el.append(inline(h(qt ? 'div' : 'li'), qt ? qt[1] : li[2], ctx));
        continue;
      }
      block = null;
      if (para) para.append('\n'); else if (line || part.trim()) { para = h('p'); box.append(para); } else continue;
      inline(para, line, ctx);
    }
  });
  return box;
}
// Une ligne sans mise en forme (aperçus)
export const flat = (text) => String(text || '').replace(/```/g, '').replace(/\s+/g, ' ').trim();
export const onlyEmoji = (t) => t.length < 24 && /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\s)+$/u.test(t);
