import { BOLD, ITALIC, StyledText, SUBSCRIPT, SUPERSCRIPT, UNDERLINE } from './richText';
import { decodeXmlText, walkXml } from './xml';

// Reads the formatting out of the HTML a word processor or a browser puts on the
// clipboard next to the plain text.
//
// Only what survives in a redline is kept: bold, italic, underline, superscript
// and subscript. The markup is scanned by hand rather than handed to the browser,
// so nothing in a pasted fragment is ever loaded or run, and the same code can be
// tested outside a browser.

/** What a rule or an element does to the formatting it inherits. */
interface Effect {
  set: number;
  clear: number;
  hidden?: boolean;
}

const NONE: Effect = { set: 0, clear: 0 };

const TAG_EFFECTS: Record<string, number> = {
  b: BOLD,
  strong: BOLD,
  h1: BOLD,
  h2: BOLD,
  h3: BOLD,
  h4: BOLD,
  h5: BOLD,
  h6: BOLD,
  th: BOLD,
  i: ITALIC,
  em: ITALIC,
  cite: ITALIC,
  var: ITALIC,
  dfn: ITALIC,
  u: UNDERLINE,
  ins: UNDERLINE,
  sup: SUPERSCRIPT,
  sub: SUBSCRIPT,
};

/** Elements that never have content, so never get a closing tag. */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Elements whose text is not part of what the reader sees. */
const SKIPPED_TAGS = new Set(['head', 'title', 'style', 'script', 'noscript', 'template', 'svg', 'math', 'select', 'textarea']);

/** Opening one of these ends a paragraph left open before it. */
const BLOCK_TAGS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'blockquote', 'pre', 'section', 'article',
]);

const HTML_ENTITIES: Record<string, string> = {
  ndash: '–', mdash: '—', hellip: '…', sect: '§', para: '¶', copy: '©', reg: '®', trade: '™', euro: '€',
  deg: '°', times: '×', middot: '·', bull: '•', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', sbquo: '‚',
  ldquo: '“', rdquo: '”', bdquo: '„', prime: '′', Prime: '″', frac12: '½', frac14: '¼', frac34: '¾',
  plusmn: '±', micro: 'µ', pound: '£', yen: '¥', cent: '¢', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ',
  zwnj: '', zwj: '', lrm: '', rlm: '',
};

const decodeHtmlText = (text: string): string =>
  decodeXmlText(text).replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (whole, name: string) => HTML_ENTITIES[name] ?? whole);

/** Reads `font-weight: bold; font-style: italic` and the like. */
const effectOfDeclarations = (css: string): Effect => {
  let set = 0;
  let clear = 0;
  let hidden = false;
  for (const declaration of css.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/!important/i, '').trim().toLowerCase();
    const turn = (bit: number, on: boolean) => {
      if (on) {
        set |= bit;
        clear &= ~bit;
      } else {
        clear |= bit;
        set &= ~bit;
      }
    };
    switch (property) {
      case 'font-weight': {
        const weight = Number.parseInt(value, 10);
        if (value === 'bold' || value === 'bolder' || weight >= 600) turn(BOLD, true);
        else if (value === 'normal' || value === 'lighter' || weight > 0) turn(BOLD, false);
        break;
      }
      case 'font-style':
        if (value === 'italic' || value.startsWith('oblique')) turn(ITALIC, true);
        else if (value === 'normal') turn(ITALIC, false);
        break;
      case 'text-decoration':
      case 'text-decoration-line':
        if (/\bunderline\b/.test(value)) turn(UNDERLINE, true);
        else if (/\bnone\b/.test(value)) turn(UNDERLINE, false);
        break;
      case 'vertical-align':
        if (value === 'super') {
          turn(SUPERSCRIPT, true);
          turn(SUBSCRIPT, false);
        } else if (value === 'sub') {
          turn(SUBSCRIPT, true);
          turn(SUPERSCRIPT, false);
        } else if (value === 'baseline') {
          turn(SUPERSCRIPT, false);
          turn(SUBSCRIPT, false);
        }
        break;
      case 'display':
        if (value === 'none') hidden = true;
        break;
      case 'mso-hide':
        if (value === 'all') hidden = true;
        break;
    }
  }
  return { set, clear, hidden };
};

const combine = (first: Effect, second: Effect): Effect => ({
  set: (first.set & ~second.clear) | second.set,
  clear: (first.clear & ~second.set) | second.clear,
  hidden: first.hidden || second.hidden,
});

/**
 * The rules of the fragment's own style sheet that can be matched without a
 * selector engine: `tag`, `.class` and `tag.class`. That covers what Word writes
 * for its paragraph and character styles.
 */
const parseStyleSheet = (css: string): Map<string, Effect> => {
  const rules = new Map<string, Effect>();
  const clean = css.replace(/<!--|-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = rule.exec(clean))) {
    const effect = effectOfDeclarations(match[2]);
    if (!effect.set && !effect.clear && !effect.hidden) continue;
    for (const selector of match[1].split(',')) {
      const simple = /^([a-z][a-z0-9]*)?(?:\.([\w-]+))?$/i.exec(selector.trim());
      if (!simple || (!simple[1] && !simple[2])) continue;
      const key = `${(simple[1] ?? '').toLowerCase()}.${simple[2] ?? ''}`;
      rules.set(key, combine(rules.get(key) ?? NONE, effect));
    }
  }
  return rules;
};

const attribute = (attributes: string, name: string): string => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attributes);
  return match ? decodeXmlText(match[1] ?? match[2] ?? match[3] ?? '') : '';
};

/**
 * Pulls the text out of an HTML fragment together with how each piece of it is
 * formatted. Whitespace is passed through as it stands in the markup; the caller
 * lines the result up with the plain text (see `projectRuns`).
 */
export const htmlToStyledText = (html: string): StyledText[] => {
  const sheets: string[] = [];
  const body = html
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_whole, css: string) => {
      sheets.push(css);
      return '';
    })
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  const rules = parseStyleSheet(sheets.join('\n'));

  const chunks: StyledText[] = [];
  const stack: { name: string; style: number; hidden: boolean }[] = [];
  const current = () => stack[stack.length - 1] ?? { name: '', style: 0, hidden: false };

  const closeThrough = (name: string) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        stack.length = i;
        return;
      }
    }
  };

  walkXml(
    body,
    tag => {
      const name = tag.name.toLowerCase();
      if (tag.closing) {
        closeThrough(name);
        return;
      }

      // A paragraph that was never closed ends where the next block begins.
      if (BLOCK_TAGS.has(name) && stack.some(entry => entry.name === 'p')) closeThrough('p');

      const parent = current();
      let effect: Effect = { set: TAG_EFFECTS[name] ?? 0, clear: 0 };
      const classes = attribute(tag.attributes, 'class').split(/\s+/).filter(Boolean);
      const matching = [`${name}.`, ...classes.map(c => `.${c}`), ...classes.map(c => `${name}.${c}`)];
      for (const key of matching) {
        const found = rules.get(key);
        if (found) effect = combine(effect, found);
      }
      const inline = attribute(tag.attributes, 'style');
      if (inline) effect = combine(effect, effectOfDeclarations(inline));

      if (tag.selfClosing || VOID_TAGS.has(name)) return;
      stack.push({
        name,
        style: (parent.style & ~effect.clear) | effect.set,
        hidden: parent.hidden || Boolean(effect.hidden) || SKIPPED_TAGS.has(name),
      });
    },
    text => {
      const { style, hidden } = current();
      if (hidden) return;
      const decoded = decodeHtmlText(text);
      if (decoded) chunks.push({ text: decoded, style });
    }
  );

  return chunks;
};

/** True when the fragment carries any formatting worth keeping. */
export const hasFormatting = (chunks: readonly StyledText[]): boolean =>
  chunks.some(chunk => chunk.style !== 0 && /\S/.test(chunk.text));
