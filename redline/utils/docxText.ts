import { unzipSync } from 'fflate';
import {
  BOLD,
  FormatRun,
  ITALIC,
  RichText,
  StyledText,
  SUBSCRIPT,
  SUPERSCRIPT,
  UNDERLINE,
  normalizeRuns,
} from './richText';
import { decodeXmlText, walkXml } from './xml';

// A .docx is a zip; the body text lives in word/document.xml as WordprocessingML.
// Everything happens in the browser — the file is never uploaded anywhere.

/** Element whose text belongs to the machinery, not to the document. */
const SKIPPED_ELEMENTS = new Set([
  'w:instrText', // field codes, e.g. the PAGE in a footer
  'w:delText', // text struck out by a tracked change: no longer part of the document
  'w:delInstrText',
]);

const utf8 = new TextDecoder('utf-8');

/** What a style or a run's own properties do to the formatting they inherit. */
interface Effect {
  set: number;
  clear: number;
}

const apply = (style: number, effect: Effect): number => (style & ~effect.clear) | effect.set;

const attributeOf = (attributes: string, name: string): string | null => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return match ? match[1] ?? match[2] ?? '' : null;
};

const TOGGLES: Record<string, number> = { 'w:b': BOLD, 'w:i': ITALIC };

/**
 * Folds one run property (`<w:b/>`, `<w:u w:val="single"/>`, …) into `effect`.
 * Returns false for properties that say nothing about what we keep.
 */
const readRunProperty = (name: string, attributes: string, effect: Effect): boolean => {
  const turn = (bit: number, on: boolean) => {
    if (on) {
      effect.set |= bit;
      effect.clear &= ~bit;
    } else {
      effect.clear |= bit;
      effect.set &= ~bit;
    }
  };
  const value = attributeOf(attributes, 'w:val');
  if (name in TOGGLES) {
    turn(TOGGLES[name], value === null || !/^(0|false|off)$/i.test(value));
    return true;
  }
  if (name === 'w:u') {
    turn(UNDERLINE, value !== 'none');
    return true;
  }
  if (name === 'w:vertAlign') {
    turn(SUPERSCRIPT, value === 'superscript');
    turn(SUBSCRIPT, value === 'subscript');
    return true;
  }
  return false;
};

/** The formatting each named style of a document stands for. */
export interface DocxStyles {
  /** Resolved formatting by style id, base styles already folded in. */
  byId: Map<string, number>;
  /** What a paragraph with no style of its own starts from. */
  defaultParagraph: number;
}

const NO_STYLES: DocxStyles = { byId: new Map(), defaultParagraph: 0 };

/** Reads word/styles.xml: which styles are bold, italic and so on. */
export const parseDocxStyles = (xml: string): DocxStyles => {
  const raw = new Map<string, { basedOn?: string; effect: Effect }>();
  const defaults: Effect = { set: 0, clear: 0 };
  let defaultParagraphId: string | null = null;
  let current: { basedOn?: string; effect: Effect } | null = null;
  let inRunProperties = false;
  let inDefaults = false;
  // Table styles carry conditional formatting (first row, banding…) that does
  // not apply to text in general.
  let conditionalDepth = 0;

  walkXml(
    xml,
    tag => {
      switch (tag.name) {
        case 'w:rPrDefault':
          inDefaults = !tag.closing && !tag.selfClosing;
          return;
        case 'w:tblStylePr':
          if (tag.closing) conditionalDepth = Math.max(0, conditionalDepth - 1);
          else if (!tag.selfClosing) conditionalDepth++;
          return;
        case 'w:style':
          if (tag.closing || tag.selfClosing) {
            current = null;
            return;
          }
          current = { effect: { set: 0, clear: 0 } };
          {
            const id = attributeOf(tag.attributes, 'w:styleId');
            if (id !== null) raw.set(id, current);
            if (
              id !== null &&
              attributeOf(tag.attributes, 'w:type') === 'paragraph' &&
              /^(1|true|on)$/i.test(attributeOf(tag.attributes, 'w:default') ?? '')
            ) {
              defaultParagraphId = id;
            }
          }
          return;
        case 'w:basedOn':
          if (current && !tag.closing) current.basedOn = attributeOf(tag.attributes, 'w:val') ?? undefined;
          return;
        case 'w:rPr':
          inRunProperties = !tag.closing && !tag.selfClosing;
          return;
      }
      if (!inRunProperties || tag.closing || conditionalDepth > 0) return;
      if (inDefaults) readRunProperty(tag.name, tag.attributes, defaults);
      else if (current) readRunProperty(tag.name, tag.attributes, current.effect);
    },
    () => {}
  );

  const byId = new Map<string, number>();
  const resolve = (id: string, depth = 0): number => {
    const known = byId.get(id);
    if (known !== undefined) return known;
    const style = raw.get(id);
    if (!style) return apply(0, defaults);
    const base = style.basedOn && depth < 20 ? resolve(style.basedOn, depth + 1) : apply(0, defaults);
    const resolved = apply(base, style.effect);
    byId.set(id, resolved);
    return resolved;
  };
  for (const id of raw.keys()) resolve(id);

  return {
    byId,
    defaultParagraph: defaultParagraphId !== null ? byId.get(defaultParagraphId) ?? 0 : apply(0, defaults),
  };
};

/**
 * Pulls the readable text out of WordprocessingML, one line per paragraph — the
 * same shape you would get by copying the document into a text box, so a pasted
 * version and an imported one compare cleanly — together with where that text is
 * bold, italic, underlined, raised or lowered.
 */
export const documentXmlToRich = (xml: string, styles: DocxStyles = NO_STYLES): RichText => {
  const parts: StyledText[] = [];
  let skipDepth = 0;
  let cellPending = false;

  // Formatting state: the paragraph's style, then the run's own on top of it.
  let paragraphStyle = styles.defaultParagraph;
  let runStyle = paragraphStyle;
  let inRun = false;
  let inParagraphProperties = false;
  let inRunProperties = false;
  // <w:rPrChange> and <w:pPrChange> hold the formatting as it was before a
  // tracked change — not the formatting the text has now.
  let formerDepth = 0;
  let runEffect: Effect = { set: 0, clear: 0 };
  let runStyleId: string | null = null;

  const append = (text: string, style = runStyle) => {
    if (!text) return;
    if (cellPending) {
      parts.push({ text: '\t', style: 0 });
      cellPending = false;
    }
    parts.push({ text, style });
  };
  const breakLine = () => parts.push({ text: '\n', style: 0 });

  walkXml(
    xml,
    tag => {
      if (SKIPPED_ELEMENTS.has(tag.name)) {
        if (tag.closing) skipDepth = Math.max(0, skipDepth - 1);
        else if (!tag.selfClosing) skipDepth++;
        return;
      }
      if (skipDepth > 0) return;

      if (tag.name === 'w:rPrChange' || tag.name === 'w:pPrChange') {
        if (tag.closing) formerDepth = Math.max(0, formerDepth - 1);
        else if (!tag.selfClosing) formerDepth++;
        return;
      }
      if (formerDepth > 0) return;

      switch (tag.name) {
        case 'w:pPr':
          inParagraphProperties = !tag.closing && !tag.selfClosing;
          return;
        case 'w:pStyle':
          if (inParagraphProperties && !tag.closing) {
            const id = attributeOf(tag.attributes, 'w:val');
            paragraphStyle =
              id !== null && styles.byId.has(id) ? styles.byId.get(id)! : styles.defaultParagraph;
          }
          return;
        case 'w:r':
          if (tag.closing || tag.selfClosing) {
            inRun = false;
            runStyle = paragraphStyle;
          } else {
            inRun = true;
            runStyle = paragraphStyle;
            runEffect = { set: 0, clear: 0 };
            runStyleId = null;
          }
          return;
        case 'w:rPr':
          // Inside <w:pPr> this formats the paragraph mark, not the text.
          if (inParagraphProperties || !inRun) return;
          if (tag.closing) {
            inRunProperties = false;
            const fromStyle = runStyleId !== null ? styles.byId.get(runStyleId) : undefined;
            // A character style adds to the paragraph's formatting.
            runStyle = apply(paragraphStyle | (fromStyle ?? 0), runEffect);
          } else if (!tag.selfClosing) {
            inRunProperties = true;
          }
          return;
        case 'w:rStyle':
          if (inRunProperties && !tag.closing) runStyleId = attributeOf(tag.attributes, 'w:val');
          return;
        case 'w:tab':
          // <w:tab> also appears in <w:tabs> as a tab stop definition.
          if (!tag.closing && !inParagraphProperties) append('\t');
          return;
        case 'w:br':
        case 'w:cr':
          if (!tag.closing) append('\n', 0);
          return;
        case 'w:p':
          if (tag.closing || tag.selfClosing) {
            // Paragraph end. A paragraph holding no text still ends a line, which
            // is how an empty paragraph becomes the blank line it looks like.
            cellPending = false;
            breakLine();
          }
          if (!tag.closing) {
            paragraphStyle = styles.defaultParagraph;
            runStyle = paragraphStyle;
          }
          return;
        case 'w:tc':
          // Cells are separated by a tab, but only once the next one has content,
          // so a row never ends in a dangling tab.
          if (tag.closing) {
            while (parts.length && parts[parts.length - 1].text === '\n') parts.pop();
            cellPending = true;
          }
          return;
        case 'w:tr':
          if (tag.closing) {
            cellPending = false;
            breakLine();
          }
          return;
      }

      if (inRunProperties && !tag.closing) readRunProperty(tag.name, tag.attributes, runEffect);
    },
    text => {
      if (skipDepth > 0 || formerDepth > 0) return;
      append(decodeXmlText(text));
    }
  );

  const text = parts.map(part => part.text).join('').replace(/\n$/, '');
  const runs: FormatRun[] = [];
  let offset = 0;
  for (const part of parts) {
    if (part.style) runs.push({ start: offset, end: offset + part.text.length, style: part.style });
    offset += part.text.length;
  }
  return { text, runs: normalizeRuns(runs, text.length) };
};

export const documentXmlToText = (xml: string): string => documentXmlToRich(xml).text;

/** Raised when the file is not a .docx we can read; the message is user-facing. */
export class DocxError extends Error {}

/** The text of a .docx and where it is formatted. */
export const extractDocx = (data: ArrayBuffer): RichText => {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data), {
      filter: file => file.name === 'word/document.xml' || file.name === 'word/styles.xml',
    });
  } catch {
    throw new DocxError('Soubor .docx se nepodařilo otevřít — může být poškozený.');
  }

  const document = files['word/document.xml'];
  if (!document) {
    throw new DocxError(
      'V souboru chybí word/document.xml. Jde skutečně o dokument .docx? Starší .doc je nutné uložit jako .docx.'
    );
  }
  const styleSheet = files['word/styles.xml'];
  let styles: DocxStyles | undefined;
  try {
    styles = styleSheet ? parseDocxStyles(utf8.decode(styleSheet)) : undefined;
  } catch {
    // Formatting is a nicety; the text must still come through.
    styles = undefined;
  }
  return documentXmlToRich(utf8.decode(document), styles);
};

export const extractDocxText = (data: ArrayBuffer): string => extractDocx(data).text;
