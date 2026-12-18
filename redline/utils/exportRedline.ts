import { ChangeType, DiffSegment, isSourceOnly } from '../types';
import { escapeHtml } from './html';
import {
  BOLD,
  FormatRun,
  ITALIC,
  RichText,
  StyledText,
  SUBSCRIPT,
  SUPERSCRIPT,
  UNDERLINE,
  styledPieces,
} from './richText';
import { sourceTextOf, targetTextOf } from './segmentRanges';

// Turns a comparison into something that can be shown and copied out paragraph
// by paragraph.
//
// The redline is one stream of text: what stayed, what was struck out and what
// was added, in reading order. Its line breaks end rows, and for each row we also
// know which stretch of the source and which stretch of the target it covers — so
// the three can sit side by side in a table, a paragraph to a row, and a word
// processor receives real paragraphs instead of one block.
//
// A row never cuts a paragraph of either document in two. Where two paragraphs
// were merged into one, or one was split, the row holds both and the line break
// stays inside its cells.

/** A piece of the redline: its text, how it changed and how it is formatted. */
export interface RedlinePiece extends StyledText {
  type: ChangeType;
}

/** A segment of the comparison cut up by formatting, for the on-screen view. */
export interface FormattedSegment {
  segment: DiffSegment;
  pieces: StyledText[];
}

/** One row of the comparison: the redline with the source and target wording it covers. */
export interface RedlineRow {
  source: StyledText[];
  target: StyledText[];
  redline: RedlinePiece[];
}

/**
 * Cuts every segment into pieces of uniform formatting. What was struck out is
 * formatted as it was in the source; everything else as it is in the target.
 */
export const formatSegments = (
  segments: readonly DiffSegment[],
  sourceRuns: readonly FormatRun[],
  targetRuns: readonly FormatRun[]
): FormattedSegment[] => {
  let source = 0;
  let target = 0;
  return segments.map(segment => {
    const pieces =
      isSourceOnly(segment.type)
        ? styledPieces(segment.text, sourceRuns, source)
        : styledPieces(segment.text, targetRuns, target);
    source += sourceTextOf(segment).length;
    target += targetTextOf(segment).length;
    return { segment, pieces };
  });
};

const isBlank = (char: string) => /\s/.test(char);

/**
 * Where a cut at `index` of `text` falls in `original`, a text that reads the
 * same but is spaced differently: the end of the word before the cut and the
 * start of the word after it.
 */
const alignCut = (text: string, original: string, index: number): [number, number] => {
  let words = 0;
  for (let i = 0; i < index; i++) if (!isBlank(text[i])) words++;
  let end = 0;
  let seen = 0;
  while (end < original.length && seen < words) {
    if (!isBlank(original[end])) seen++;
    end++;
  }
  let next = end;
  while (next < original.length && isBlank(original[next])) next++;
  return [end, next];
};

const WORD = /[\p{L}\p{N}]/u;

/**
 * Where a row can end in `text` near `position` without cutting a paragraph in
 * two: the start or the end of the paragraph `position` is in, whichever has no
 * words between it and the position. Returns -1 inside a paragraph.
 *
 * Punctuation may sit in between. A comparison is free to say that the full stop
 * after an added sentence is the old one and the new one came before it; the
 * paragraph was added whole all the same.
 */
const paragraphEdgeNear = (text: string, position: number): number => {
  const start = position > 0 ? text.lastIndexOf('\n', position - 1) + 1 : 0;
  if (!WORD.test(text.slice(start, position))) return start;
  const found = text.indexOf('\n', position);
  const end = found < 0 ? text.length : found;
  if (!WORD.test(text.slice(position, end))) return end;
  return -1;
};

/** Splits a comparison into rows, one per paragraph wherever the two documents allow. */
export const buildRows = (
  segments: readonly DiffSegment[],
  source: RichText,
  target: RichText
): RedlineRow[] => {
  const rows: RedlineRow[] = [];
  let redline: RedlinePiece[] = [];
  let sourcePos = 0;
  let targetPos = 0;
  let sourceRowStart = 0;
  let targetRowStart = 0;

  const endRow = (sourceEnd: number, sourceNext: number, targetEnd: number, targetNext: number) => {
    rows.push({
      source: styledPieces(source.text.slice(sourceRowStart, sourceEnd), source.runs, sourceRowStart),
      target: styledPieces(target.text.slice(targetRowStart, targetEnd), target.runs, targetRowStart),
      redline,
    });
    redline = [];
    sourceRowStart = sourceNext;
    targetRowStart = targetNext;
  };

  for (const segment of segments) {
    const inSource = sourceTextOf(segment);
    const inTarget = targetTextOf(segment);
    const removed = isSourceOnly(segment.type);
    const runs = removed ? source.runs : target.runs;
    const base = removed ? sourcePos : targetPos;
    const text = segment.text;

    let from = 0;
    for (;;) {
      const cut = text.indexOf('\n', from);
      const to = cut < 0 ? text.length : cut;
      for (const piece of styledPieces(text.slice(from, to), runs, base + from)) {
        redline.push({ ...piece, type: segment.type });
      }
      if (cut < 0) break;

      // Where the break falls in each document, as [end of this row, start of
      // the next]. A document that has the break loses the character itself.
      let sourceCut: [number, number] = [sourcePos, sourcePos];
      let targetCut: [number, number] = [targetPos, targetPos];
      let sourceHasBreak = false;
      if (inSource === text) {
        sourceCut = [sourcePos + cut, sourcePos + cut + 1];
        sourceHasBreak = true;
      } else if (inSource) {
        const [end, next] = alignCut(text, inSource, cut);
        sourceCut = [sourcePos + end, sourcePos + next];
        // Spaced differently: the source may only have a space here.
        sourceHasBreak = inSource.slice(end, next).includes('\n');
      }
      if (inTarget) targetCut = [targetPos + cut, targetPos + cut + 1];

      // A line break only one document has ends the row only where the other
      // document has a paragraph boundary too; otherwise it stays in the row.
      let edge = 0;
      if (!sourceHasBreak) {
        edge = paragraphEdgeNear(source.text, sourceCut[0]);
        const at = Math.max(edge, sourceRowStart);
        sourceCut = [at, at];
      } else if (!inTarget) {
        edge = paragraphEdgeNear(target.text, targetPos);
        const at = Math.max(edge, targetRowStart);
        targetCut = [at, at];
      }
      if (edge < 0) {
        redline.push({ text: '\n', style: 0, type: segment.type });
        from = cut + 1;
        continue;
      }

      endRow(sourceCut[0], sourceCut[1], targetCut[0], targetCut[1]);
      from = cut + 1;
    }

    sourcePos += inSource.length;
    targetPos += inTarget.length;
  }

  endRow(source.text.length, source.text.length, target.text.length, target.text.length);
  return rows;
};

/** The paragraphs of one document, each cut up by formatting. */
export const paragraphsOf = (rich: RichText): StyledText[][] => {
  const paragraphs: StyledText[][] = [];
  let start = 0;
  for (;;) {
    const end = rich.text.indexOf('\n', start);
    const stop = end < 0 ? rich.text.length : end;
    paragraphs.push(styledPieces(rich.text.slice(start, stop), rich.runs, start));
    if (end < 0) break;
    start = end + 1;
  }
  return paragraphs;
};

const piecesText = (pieces: readonly StyledText[]) => pieces.map(piece => piece.text).join('');

const isEmptyRow = (row: RedlineRow) =>
  !piecesText(row.source).trim() && !piecesText(row.target).trim() && !piecesText(row.redline).trim();

// --- HTML -------------------------------------------------------------------

const FORMAT_TAGS: [number, string][] = [
  [BOLD, 'b'],
  [ITALIC, 'i'],
  [UNDERLINE, 'u'],
  [SUPERSCRIPT, 'sup'],
  [SUBSCRIPT, 'sub'],
];

/** How each kind of change is written into exported markup. */
const MARK_STYLES: Partial<Record<ChangeType, string>> = {
  [ChangeType.ADDED]: 'color:#3b82f6;text-decoration:underline',
  [ChangeType.REMOVED]: 'color:#ef4444;text-decoration:line-through',
  // Same word, different case: underlined in the body colour so it does not read
  // as new wording, dotted where the receiving program knows how.
  [ChangeType.CASE_CHANGED]: 'text-decoration:underline;text-decoration-style:dotted;text-underline:dotted',
  // Moved wording: green, doubled lines, as Word marks a move.
  [ChangeType.MOVED_FROM]: 'color:#059669;text-decoration:line-through;text-decoration-style:double',
  [ChangeType.MOVED_TO]: 'color:#059669;text-decoration:underline;text-decoration-style:double;text-underline:double',
};

/**
 * Escapes text for a paragraph. A word processor collapses runs of spaces and
 * drops tabs in pasted HTML, so both are written in the form it keeps.
 */
const textHtml = (text: string): string =>
  escapeHtml(text.replace(/\r/g, ''))
    .replace(/ {2,}/g, spaces => ` ${'&nbsp;'.repeat(spaces.length - 1)}`)
    .replace(/\t/g, '<span style="mso-tab-count:1;white-space:pre">&#9;</span>')
    .replace(/\n/g, '<br>');

const formatHtml = (piece: StyledText): string => {
  let html = textHtml(piece.text);
  for (const [bit, tag] of FORMAT_TAGS) if (piece.style & bit) html = `<${tag}>${html}</${tag}>`;
  return html;
};

const pieceHtml = (piece: StyledText | RedlinePiece): string => {
  const html = formatHtml(piece);
  const mark = 'type' in piece ? MARK_STYLES[piece.type] : undefined;
  return mark ? `<span style="${mark}">${html}</span>` : html;
};

/** Cuts pieces into paragraphs at the line breaks they contain. */
const splitParagraphs = <T extends StyledText>(pieces: readonly T[]): T[][] => {
  const paragraphs: T[][] = [[]];
  for (const piece of pieces) {
    const lines = piece.text.split('\n');
    lines.forEach((line, index) => {
      if (index > 0) paragraphs.push([]);
      if (line) paragraphs[paragraphs.length - 1].push({ ...piece, text: line });
    });
  }
  return paragraphs;
};

/** Every paragraph of the redline, whichever row it ended up in. */
export const redlineParagraphs = (rows: readonly RedlineRow[]): RedlinePiece[][] =>
  rows.flatMap(row => splitParagraphs(row.redline));

/** The inside of one paragraph. Empty paragraphs keep their line. */
const inlineHtml = (pieces: readonly (StyledText | RedlinePiece)[]): string => {
  const html = pieces
    .filter(piece => piece.text)
    .map(pieceHtml)
    .join('')
    // A paragraph that opens with a space would lose it.
    .replace(/^ /, '&nbsp;');
  return html || '&nbsp;';
};

const BODY_FONT = 'font-family:Arial,sans-serif;font-size:10pt';
const PARAGRAPH = '<p style="margin:0">';

const paragraphsHtml = (paragraphs: readonly (readonly (StyledText | RedlinePiece)[])[]): string =>
  paragraphs.map(pieces => `${PARAGRAPH}${inlineHtml(pieces)}</p>`).join('');

/** A table cell: bare text for a single paragraph, real paragraphs for several. */
const cellHtml = (pieces: readonly (StyledText | RedlinePiece)[]): string => {
  const paragraphs = splitParagraphs(pieces);
  return paragraphs.length === 1 ? inlineHtml(paragraphs[0]) : paragraphsHtml(paragraphs);
};

/** The redline alone, one paragraph per line of the text. */
export const redlineHtml = (rows: readonly RedlineRow[]): string =>
  `<div style="${BODY_FONT}">${paragraphsHtml(redlineParagraphs(rows))}</div>`;

export interface TableOptions {
  sourceName: string;
  targetName: string;
  /** One table row per paragraph (the default), or everything in a single row. */
  perParagraph: boolean;
}

const CELL = 'padding:4pt 6pt;vertical-align:top;text-align:left';

/** Source, target and redline side by side. */
export const tableHtml = (
  rows: readonly RedlineRow[],
  source: RichText,
  target: RichText,
  options: TableOptions
): string => {
  const head = [options.sourceName, options.targetName, 'Redline']
    .map(name => `<th style="${CELL};background-color:#eeeeee">${escapeHtml(name)}</th>`)
    .join('');

  const body = options.perParagraph
    ? rows
        .filter(row => !isEmptyRow(row))
        .map(
          row =>
            `<tr>${[row.source, row.target, row.redline]
              .map(cell => `<td style="${CELL}">${cellHtml(cell)}</td>`)
              .join('')}</tr>`
        )
        .join('')
    : `<tr>${[paragraphsOf(source), paragraphsOf(target), redlineParagraphs(rows)]
        .map(cell => `<td style="${CELL}">${paragraphsHtml(cell)}</td>`)
        .join('')}</tr>`;

  return (
    `<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse;${BODY_FONT}">` +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
  );
};

// --- plain text -------------------------------------------------------------

const PLAIN_MARKS: Partial<Record<ChangeType, [string, string]>> = {
  [ChangeType.ADDED]: ['[+', '+]'],
  [ChangeType.REMOVED]: ['[-', '-]'],
  [ChangeType.CASE_CHANGED]: ['[~', '~]'],
  [ChangeType.MOVED_FROM]: ['[«', '«]'],
  [ChangeType.MOVED_TO]: ['[»', '»]'],
};

const redlineLine = (pieces: readonly RedlinePiece[]): string => {
  let line = '';
  let open: ChangeType | null = null;
  const close = () => {
    if (open !== null) line += PLAIN_MARKS[open]?.[1] ?? '';
    open = null;
  };
  for (const piece of pieces) {
    if (!piece.text) continue;
    if (piece.text === '\n') {
      // A line break inside a row: close the bracket before it, reopen after.
      close();
      line += '\n';
      continue;
    }
    if (piece.type !== open) {
      close();
      line += PLAIN_MARKS[piece.type]?.[0] ?? '';
      open = piece.type;
    }
    line += piece.text;
  }
  close();
  return line;
};

/** The redline as plain text, with changes in brackets. */
export const redlinePlain = (rows: readonly RedlineRow[]): string =>
  rows.map(row => redlineLine(row.redline)).join('\n');

/** A table cell the way a spreadsheet expects it on the clipboard. */
const tsvCell = (text: string): string =>
  /[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

export const tablePlain = (
  rows: readonly RedlineRow[],
  source: RichText,
  target: RichText,
  options: TableOptions
): string => {
  const lines = [[options.sourceName, options.targetName, 'Redline']];
  if (options.perParagraph) {
    for (const row of rows) {
      if (isEmptyRow(row)) continue;
      lines.push([piecesText(row.source), piecesText(row.target), redlineLine(row.redline)]);
    }
  } else {
    lines.push([source.text, target.text, redlinePlain(rows)]);
  }
  return lines.map(cells => cells.map(cell => tsvCell(cell.replace(/\r/g, ''))).join('\t')).join('\n');
};

/** Rows worth showing in a per-paragraph table. */
export const visibleRows = (rows: readonly RedlineRow[]): RedlineRow[] => rows.filter(row => !isEmptyRow(row));
