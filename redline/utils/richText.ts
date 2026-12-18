// Character formatting carried alongside the plain text of a document.
//
// The comparison itself runs on plain text. Formatting is kept beside it as a
// list of runs — "characters 12 to 20 are bold" — so that it can be put back
// when the result is shown or copied out, and ignored entirely when the reader
// switches it off.

export const BOLD = 1;
export const ITALIC = 2;
export const UNDERLINE = 4;
export const SUPERSCRIPT = 8;
export const SUBSCRIPT = 16;

/** A stretch of text, `[start, end)`, sharing one combination of formats. */
export interface FormatRun {
  start: number;
  end: number;
  /** Bitwise OR of BOLD, ITALIC, UNDERLINE, SUPERSCRIPT, SUBSCRIPT. */
  style: number;
}

/** Text with the style it is to be drawn in. */
export interface StyledText {
  text: string;
  style: number;
}

/**
 * Sorts runs, clips them to the text, drops the empty and the unstyled, and joins
 * neighbours that carry the same style. Runs are expected not to overlap; where
 * they do, the later one wins from where it starts.
 */
export const normalizeRuns = (runs: readonly FormatRun[], length = Infinity): FormatRun[] => {
  const sorted = runs
    .map(run => ({
      start: Math.max(0, Math.min(run.start, length)),
      end: Math.max(0, Math.min(run.end, length)),
      style: run.style,
    }))
    .filter(run => run.end > run.start && run.style)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out: FormatRun[] = [];
  for (const run of sorted) {
    const last = out[out.length - 1];
    if (last && run.start < last.end) {
      // Overlap: cut the earlier run short.
      if (run.end <= last.end && run.style === last.style) continue;
      const tailEnd = last.end;
      const tailStyle = last.style;
      last.end = run.start;
      if (last.end <= last.start) out.pop();
      out.push({ ...run });
      if (tailEnd > run.end) out.push({ start: run.end, end: tailEnd, style: tailStyle });
      continue;
    }
    if (last && last.end === run.start && last.style === run.style) {
      last.end = run.end;
      continue;
    }
    out.push({ ...run });
  }
  return out;
};

/** Turns one style per character into runs. */
export const runsFromStyles = (styles: ArrayLike<number>): FormatRun[] => {
  const runs: FormatRun[] = [];
  let start = 0;
  for (let i = 1; i <= styles.length; i++) {
    if (i === styles.length || styles[i] !== styles[start]) {
      if (styles[start]) runs.push({ start, end: i, style: styles[start] });
      start = i;
    }
  }
  return runs;
};

/** The runs inside `[start, end)`, renumbered from the start of that stretch. */
export const sliceRuns = (runs: readonly FormatRun[], start: number, end: number): FormatRun[] => {
  const out: FormatRun[] = [];
  for (const run of runs) {
    if (run.end <= start) continue;
    if (run.start >= end) break;
    out.push({
      start: Math.max(run.start, start) - start,
      end: Math.min(run.end, end) - start,
      style: run.style,
    });
  }
  return out;
};

/** Cuts `text` (which sits at `offset` in its document) into styled pieces. */
export const styledPieces = (
  text: string,
  runs: readonly FormatRun[],
  offset = 0
): StyledText[] => {
  if (!text) return [];
  const pieces: StyledText[] = [];
  let cursor = 0;
  for (const run of sliceRuns(runs, offset, offset + text.length)) {
    if (run.start > cursor) pieces.push({ text: text.slice(cursor, run.start), style: 0 });
    pieces.push({ text: text.slice(run.start, run.end), style: run.style });
    cursor = run.end;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), style: 0 });
  return pieces;
};

/**
 * Carries runs through an edit that replaced `[start, end)` with `inserted`
 * characters. Formatting on either side stays where it was; text typed in the
 * middle of a formatted stretch takes that formatting on.
 */
export const replaceRange = (
  runs: readonly FormatRun[],
  start: number,
  end: number,
  inserted: number
): FormatRun[] => {
  const delta = inserted - (end - start);
  const out: FormatRun[] = [];
  for (const run of runs) {
    if (run.end <= start) {
      out.push({ ...run });
    } else if (run.start >= end) {
      out.push({ start: run.start + delta, end: run.end + delta, style: run.style });
    } else if (run.start < start && run.end > end) {
      out.push({ start: run.start, end: run.end + delta, style: run.style });
    } else {
      if (run.start < start) out.push({ start: run.start, end: start, style: run.style });
      if (run.end > end) out.push({ start: end + delta, end: run.end + delta, style: run.style });
    }
  }
  return normalizeRuns(out);
};

/** The stretch that differs between two versions of a text. */
export const changedRange = (before: string, after: string) => {
  const limit = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix++;
  }
  return { start: prefix, end: before.length - suffix, inserted: after.length - suffix - prefix };
};

/** Carries runs through whatever edit turned `before` into `after`. */
export const editRuns = (
  runs: readonly FormatRun[] | undefined,
  before: string,
  after: string
): FormatRun[] => {
  if (!runs?.length) return [];
  if (before === after) return normalizeRuns(runs, after.length);
  const { start, end, inserted } = changedRange(before, after);
  return normalizeRuns(replaceRange(runs, start, end, inserted), after.length);
};

/** Replaces the formatting of `[start, end)` with `overlay` (numbered from `start`). */
export const overlayRuns = (
  runs: readonly FormatRun[],
  overlay: readonly FormatRun[],
  start: number,
  end: number
): FormatRun[] => {
  const out: FormatRun[] = [];
  for (const run of runs) {
    if (run.end <= start || run.start >= end) {
      out.push({ ...run });
      continue;
    }
    if (run.start < start) out.push({ start: run.start, end: start, style: run.style });
    if (run.end > end) out.push({ start: end, end: run.end, style: run.style });
  }
  for (const run of overlay) {
    out.push({
      start: Math.min(run.start + start, end),
      end: Math.min(run.end + start, end),
      style: run.style,
    });
  }
  return normalizeRuns(out);
};

/**
 * Replaces every match of `pattern` with a single space and moves the runs along,
 * so formatting still sits on the words it belonged to.
 */
export const collapseMatches = (
  text: string,
  runs: readonly FormatRun[],
  pattern: RegExp
): { text: string; runs: FormatRun[] } => {
  const matches: { start: number; end: number; removedBefore: number }[] = [];
  let removed = 0;
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const collapsed = text.replace(global, (match: string, ...rest: unknown[]) => {
    // The offset is the first number after the capture groups.
    const offset = rest.find(value => typeof value === 'number') as number;
    matches.push({ start: offset, end: offset + match.length, removedBefore: removed });
    removed += match.length - 1;
    return ' ';
  });
  if (!matches.length || !runs.length) return { text: collapsed, runs: normalizeRuns(runs, collapsed.length) };

  const map = (position: number, isEnd: boolean): number => {
    // Last match starting at or before the position.
    let low = 0;
    let high = matches.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (matches[middle].start <= position) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (found < 0) return position;
    const match = matches[found];
    const replacement = match.start - match.removedBefore;
    if (position >= match.end) return position - match.removedBefore - (match.end - match.start - 1);
    return isEnd && position > match.start ? replacement + 1 : replacement;
  };

  return {
    text: collapsed,
    runs: normalizeRuns(
      runs.map(run => ({ start: map(run.start, false), end: map(run.end, true), style: run.style })),
      collapsed.length
    ),
  };
};

export interface PrepareOptions {
  removeLineBreaks?: boolean;
  removeExtraSpaces?: boolean;
}

/** A document as it goes into the comparison: its text and where that is formatted. */
export interface RichText {
  text: string;
  runs: FormatRun[];
}

/** Applies the "ignore line breaks" and "merge spaces" switches before comparing. */
export const prepareText = (
  text: string,
  runs: readonly FormatRun[] | undefined,
  options: PrepareOptions
): RichText => {
  let current: RichText = { text, runs: normalizeRuns(runs ?? [], text.length) };
  if (options.removeLineBreaks) current = collapseMatches(current.text, current.runs, /[\r\n]+/g);
  if (options.removeExtraSpaces) current = collapseMatches(current.text, current.runs, /[ \t]{2,}/g);
  return current;
};

const isSpace = (char: string) => /[\s ​⁠﻿]/.test(char);

/** How far ahead to look for the two texts to fall back in step. */
const RESYNC_WINDOW = 80;
/** How many characters in a row must agree for that to count. */
const RESYNC_AGREE = 4;

/**
 * Lays the formatting of `chunks` — styled text in reading order, as it comes
 * out of a rich clipboard — onto `plain`, the text that was actually inserted.
 *
 * The two say the same thing but space it differently (line breaks, tabs, list
 * numbering), so they are matched on everything except whitespace. Where they
 * disagree for a stretch, the matching skips ahead; where they part ways for
 * good, the rest is left unformatted rather than formatted wrongly.
 */
export const projectRuns = (chunks: readonly StyledText[], plain: string): FormatRun[] => {
  const richChars: string[] = [];
  const richStyles: number[] = [];
  for (const chunk of chunks) {
    for (const char of chunk.text) {
      // Compared by UTF-16 unit below, so split astral characters the same way.
      for (let i = 0; i < char.length; i++) {
        if (isSpace(char)) continue;
        richChars.push(char[i]);
        richStyles.push(chunk.style);
      }
    }
  }
  if (!richStyles.some(Boolean)) return [];

  const plainPositions: number[] = [];
  for (let i = 0; i < plain.length; i++) if (!isSpace(plain[i])) plainPositions.push(i);

  const styles = new Uint8Array(plain.length);
  const known = new Uint8Array(plain.length);
  const agree = (p: number, r: number) => {
    for (let k = 0; k < RESYNC_AGREE; k++) {
      const plainAt = plainPositions[p + k];
      // Near the end there is less to go on: accept only tails that end together.
      if (plainAt === undefined || r + k >= richChars.length) {
        return k > 0 && plainAt === undefined && r + k >= richChars.length;
      }
      if (plain[plainAt] !== richChars[r + k]) return false;
    }
    return true;
  };

  let p = 0;
  let r = 0;
  while (p < plainPositions.length && r < richChars.length) {
    if (plain[plainPositions[p]] === richChars[r]) {
      styles[plainPositions[p]] = richStyles[r];
      known[plainPositions[p]] = 1;
      p++;
      r++;
      continue;
    }
    // Out of step: find the nearest point where both agree again.
    let found = false;
    for (let distance = 1; distance <= RESYNC_WINDOW && !found; distance++) {
      for (let skipPlain = 0; skipPlain <= distance; skipPlain++) {
        const skipRich = distance - skipPlain;
        if (agree(p + skipPlain, r + skipRich)) {
          p += skipPlain;
          r += skipRich;
          found = true;
          break;
        }
      }
    }
    if (!found) break;
  }

  // Whitespace between two words formatted alike is formatted like them, so an
  // underlined phrase is not broken at every space.
  let previous = 0;
  let i = 0;
  while (i < plain.length) {
    if (!isSpace(plain[i])) {
      previous = known[i] ? styles[i] : 0;
      i++;
      continue;
    }
    let j = i;
    while (j < plain.length && isSpace(plain[j])) j++;
    const next = j < plain.length && known[j] ? styles[j] : 0;
    // A line break ends a formatted stretch; only inline spacing joins it.
    const gap = plain.slice(i, j);
    const style = /[\r\n]/.test(gap) ? 0 : previous & next;
    for (let k = i; k < j; k++) styles[k] = style;
    i = j;
  }

  return runsFromStyles(styles);
};
