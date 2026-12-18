import * as Diff from 'diff';
import { ChangeType } from '../types';

// =============================================================================
// Moves
// =============================================================================
// A diff only knows "deleted here" and "inserted there". When a paragraph, a
// sentence or a list item is moved, the reader sees it struck out at its old
// place and as brand new text at the new one, and has to compare the two by eye
// to find out whether anything in it changed.
//
// This pass runs on the finished redline. It looks for a deleted passage and an
// inserted one that say the same thing and pairs them as the two ends of a move.
// A moved passage that was also edited is still a move: what matches is marked
// as moved, the words that differ stay ordinary deletions (at the old place) and
// insertions (at the new one), so each document can still be read off the
// segments exactly.
//
// What it does not do is flag every coincidence. Short phrases ("v souladu se
// zákonem", "kupní cenu"), text that occurs more than once, and a stray shared
// phrase inside two otherwise unrelated rewrites are all left as they were;
// see the thresholds below.

/** A segment as the engine builds it, before ids are handed out. */
export interface MoveSegment {
  type: ChangeType;
  /** Target wording (source wording for deletions). */
  text: string;
  /** Source wording; '' where the segment is not in the source. */
  source: string;
  moveId?: number;
}

export interface MoveOptions {
  tokenize: (text: string) => string[];
  isWhitespace: (token: string) => boolean;
  /** Comparison key of a non-whitespace token (case and typography folded). */
  key: (token: string) => string;
  /** Whitespace-only leftovers are reported as unchanged, as the engine does. */
  ignoreWhitespace: boolean;
  /** Absolute time after which no more work is started. */
  deadline: number;
}

// --- thresholds ---------------------------------------------------------------

/** A move carries at least this many words… */
export const MIN_MOVE_WORDS = 4;
/** …and this many letters and digits, so four short words do not qualify. */
export const MIN_MOVE_CHARS = 20;
/**
 * The moved text must make up at least this share of the deletion or of the
 * insertion it was found in. A phrase shared by two unrelated rewrites is a
 * small part of both, and is not a move.
 */
const MIN_COVERAGE = 0.5;
/** A passage this long is a move wherever it sits. */
const LONG_MOVE_WORDS = 12;
/** Exact matches are found from runs of this many tokens. */
const SHINGLE = 4;
/** A run of tokens occurring more often than this is boilerplate, not a lead. */
const MAX_POSTINGS = 12;
/** Inside a moved passage, edits of up to this many tokens (per side) are bridged. */
const MAX_GAP = 5;
/** …as long as the matching text still makes up this much of either end. */
const MIN_DENSITY = 0.6;

const WORD_RE = /[\p{L}\p{N}]/u;
const OPENING = new Set(['(', '[', '{']);
const CLOSING = new Set([')', ']', '}']);
const CHARS_RE = /[\p{L}\p{N}]/gu;

// --- blocks -------------------------------------------------------------------

/** A deletion or an insertion, cut into tokens. */
interface Block {
  segment: number;
  tokens: string[];
  /** Index into `tokens` of each non-whitespace token. */
  at: number[];
  /** Comparison keys of the non-whitespace tokens. */
  keys: string[];
  /** For each non-whitespace token: the move it belongs to (0 = none). */
  move: Int32Array;
  /** For each non-whitespace token: 1 if it is moved text, 0 if an edit inside a move. */
  moved: Uint8Array;
  /** Which run of changes the block is in: blocks with no unchanged word between them share it. */
  region: number;
}

const makeBlock = (segment: number, text: string, region: number, opts: MoveOptions): Block => {
  const tokens = opts.tokenize(text);
  const at: number[] = [];
  const keys: string[] = [];
  tokens.forEach((token, i) => {
    if (opts.isWhitespace(token)) return;
    at.push(i);
    keys.push(opts.key(token));
  });
  return {
    segment,
    tokens,
    at,
    keys,
    move: new Int32Array(keys.length),
    moved: new Uint8Array(keys.length),
    region,
  };
};

const SEP = '\u0001';

/** Where every run of SHINGLE keys starts, over a set of blocks. */
const indexShingles = (blocks: Block[]): Map<string, [number, number][]> => {
  const index = new Map<string, [number, number][]>();
  blocks.forEach((block, b) => {
    for (let i = 0; i + SHINGLE <= block.keys.length; i++) {
      const shingle = block.keys.slice(i, i + SHINGLE).join(SEP);
      const postings = index.get(shingle);
      if (!postings) index.set(shingle, [[b, i]]);
      else if (postings.length <= MAX_POSTINGS) postings.push([b, i]);
    }
  });
  return index;
};

/** How many times `keys[from, from + length)` occurs across the blocks. */
const occurrences = (
  index: Map<string, [number, number][]>,
  blocks: Block[],
  keys: string[],
  from: number,
  length: number
): number => {
  const postings = index.get(keys.slice(from, from + SHINGLE).join(SEP));
  if (!postings) return 0;
  if (postings.length > MAX_POSTINGS) return Infinity;
  let count = 0;
  for (const [b, i] of postings) {
    const other = blocks[b].keys;
    if (i + length > other.length) continue;
    let k = SHINGLE;
    while (k < length && other[i + k] === keys[from + k]) k++;
    if (k === length) count++;
  }
  return count;
};

// --- matching -----------------------------------------------------------------

interface Candidate {
  del: number;
  delAt: number;
  ins: number;
  insAt: number;
  length: number;
}

/** A pair of equal token ranges, [delFrom, delFrom + length) ~ [insFrom, insFrom + length). */
interface Match {
  delFrom: number;
  insFrom: number;
  length: number;
}

const words = (keys: string[], from: number, to: number) => {
  let n = 0;
  for (let i = from; i < to; i++) if (WORD_RE.test(keys[i])) n++;
  return n;
};

const chars = (keys: string[], from: number, to: number) => {
  let n = 0;
  for (let i = from; i < to; i++) n += keys[i].match(CHARS_RE)?.length ?? 0;
  return n;
};

/** Whether a line break separates non-whitespace token k from the one before it. */
const lineBreakBefore = (block: Block, k: number): boolean => {
  if (k <= 0) return false;
  for (let t = block.at[k - 1] + 1; t < block.at[k]; t++) if (block.tokens[t].includes('\n')) return true;
  return false;
};

/**
 * Punctuation at the end of `[from, to)` that belongs to what follows: an opening
 * bracket, or anything after the last line break ("včas;\n(" — the "(" starts
 * the next list item). Returns how many tokens to leave out.
 */
const trailingStray = (block: Block, from: number, to: number): number => {
  let lastWord = to - 1;
  while (lastWord >= from && !WORD_RE.test(block.keys[lastWord])) lastWord--;
  for (let k = lastWord + 1; k < to; k++) if (lineBreakBefore(block, k)) return to - k;
  let drop = 0;
  while (to - drop - 1 > lastWord && OPENING.has(block.keys[to - drop - 1])) drop++;
  return drop;
};

/** The same at the start: a closing bracket, or anything before the first line break. */
const leadingStray = (block: Block, from: number, to: number): number => {
  let firstWord = from;
  while (firstWord < to && !WORD_RE.test(block.keys[firstWord])) firstWord++;
  for (let k = firstWord; k > from; k--) if (lineBreakBefore(block, k)) return k - from;
  let drop = 0;
  while (from + drop < firstWord && CLOSING.has(block.keys[from + drop])) drop++;
  return drop;
};

/** The longest stretch around `at` not yet claimed by another move. */
const freeSpan = (block: Block, from: number, to: number): [number, number] => {
  let lo = from;
  while (lo > 0 && block.move[lo - 1] === 0) lo--;
  let hi = to;
  while (hi < block.keys.length && block.move[hi] === 0) hi++;
  return [lo, hi];
};

type DiffPiece = { kind: 'equal' | 'del' | 'ins'; delFrom: number; insFrom: number; count: number };

/** A word diff of two key ranges, as pieces with absolute positions. */
const diffRange = (
  del: Block,
  delFrom: number,
  delTo: number,
  ins: Block,
  insFrom: number,
  insTo: number,
  opts: MoveOptions
): DiffPiece[] | null => {
  if (delFrom >= delTo || insFrom >= insTo) return [];
  const budget = opts.deadline - Date.now();
  if (budget <= 0) return null;
  const changes = Diff.diffArrays(del.keys.slice(delFrom, delTo), ins.keys.slice(insFrom, insTo), {
    timeout: Math.min(budget, 100),
  });
  if (!changes) return null;
  const pieces: DiffPiece[] = [];
  let d = delFrom;
  let i = insFrom;
  for (const change of changes) {
    const kind = change.added ? 'ins' : change.removed ? 'del' : 'equal';
    pieces.push({ kind, delFrom: d, insFrom: i, count: change.count });
    if (kind !== 'ins') d += change.count;
    if (kind !== 'del') i += change.count;
  }
  return pieces;
};

/**
 * Walks outward from the exact match through `pieces` (ordered from the match
 * outwards), taking in further matching text across small edits. Returns the
 * matches taken in.
 */
const extend = (pieces: DiffPiece[], keys: string[]): Match[] => {
  const taken: Match[] = [];
  let gapDel = 0;
  let gapIns = 0;
  for (const piece of pieces) {
    if (piece.kind === 'del') gapDel += piece.count;
    else if (piece.kind === 'ins') gapIns += piece.count;
    if (gapDel > MAX_GAP || gapIns > MAX_GAP) break;
    if (piece.kind !== 'equal') continue;
    const gap = Math.max(gapDel, gapIns);
    const found = words(keys, piece.delFrom, piece.delFrom + piece.count);
    // Right next to the match anything goes (the full stop after a moved
    // sentence); across an edit only real words do, so that a lone "a" on the
    // far side of an unrelated insertion does not get pulled in.
    if (gap > 0 && !(found >= 2 || (found >= 1 && gap <= 2))) break;
    taken.push({ delFrom: piece.delFrom, insFrom: piece.insFrom, length: piece.count });
    gapDel = 0;
    gapIns = 0;
  }
  return taken;
};

/**
 * Pairs deletions with insertions that hold the same text and marks both ends as
 * a move. Returns the segments with every move split out; segments that take no
 * part in a move come back as they were.
 */
export const detectMoves = (segments: MoveSegment[], opts: MoveOptions): MoveSegment[] => {
  const dels: Block[] = [];
  const inss: Block[] = [];
  let region = 0;
  segments.forEach((segment, i) => {
    if (segment.type === ChangeType.REMOVED) dels.push(makeBlock(i, segment.text, region, opts));
    else if (segment.type === ChangeType.ADDED) inss.push(makeBlock(i, segment.text, region, opts));
    else if (WORD_RE.test(segment.text)) region++;
  });
  if (!dels.length || !inss.length) return segments;

  const delIndex = indexShingles(dels);
  const insIndex = indexShingles(inss);

  // Every maximal exact run a deletion shares with an insertion.
  const candidates: Candidate[] = [];
  dels.forEach((del, d) => {
    for (let p = 0; p + SHINGLE <= del.keys.length; p++) {
      const postings = insIndex.get(del.keys.slice(p, p + SHINGLE).join(SEP));
      if (!postings || postings.length > MAX_POSTINGS) continue;
      for (const [b, q] of postings) {
        const ins = inss[b];
        // Text deleted and inserted in one run of changes stayed where it was:
        // the comparison either gave up on aligning it (a time limit) or chose
        // to show a rewrite whole. Neither is a move.
        if (ins.region === del.region) continue;
        // Not the start of the run: it was found from where it starts.
        if (p > 0 && q > 0 && del.keys[p - 1] === ins.keys[q - 1]) continue;
        let length = SHINGLE;
        while (p + length < del.keys.length && q + length < ins.keys.length && del.keys[p + length] === ins.keys[q + length]) {
          length++;
        }
        candidates.push({ del: d, delAt: p, ins: b, insAt: q, length });
      }
    }
  });
  if (!candidates.length) return segments;

  // Longest first: a whole moved paragraph claims its text before any phrase in it.
  candidates.sort((a, b) => b.length - a.length || a.del - b.del || a.delAt - b.delAt);

  let nextId = 1;
  for (const c of candidates) {
    if (Date.now() > opts.deadline) break;
    const del = dels[c.del];
    const ins = inss[c.ins];
    let clash = false;
    for (let k = 0; k < c.length && !clash; k++) {
      clash = del.move[c.delAt + k] !== 0 || ins.move[c.insAt + k] !== 0;
    }
    if (clash) continue;

    // The same text deleted twice, or inserted twice: no telling which went where.
    if (occurrences(delIndex, dels, del.keys, c.delAt, c.length) !== 1) continue;
    if (occurrences(insIndex, inss, del.keys, c.delAt, c.length) !== 1) continue;

    // Take in the rest of the passage across small edits.
    const [delLo, delHi] = freeSpan(del, c.delAt, c.delAt + c.length);
    const [insLo, insHi] = freeSpan(ins, c.insAt, c.insAt + c.length);
    const before = diffRange(del, delLo, c.delAt, ins, insLo, c.insAt, opts);
    const after = diffRange(del, c.delAt + c.length, delHi, ins, c.insAt + c.length, insHi, opts);
    let matches: Match[] = [{ delFrom: c.delAt, insFrom: c.insAt, length: c.length }];
    if (before && after) {
      const grown = [
        ...extend(before.slice().reverse(), del.keys).reverse(),
        ...matches,
        ...extend(after, del.keys),
      ];
      const first = grown[0];
      const last = grown[grown.length - 1];
      const same = grown.reduce((n, m) => n + m.length, 0);
      const delSpan = last.delFrom + last.length - first.delFrom;
      const insSpan = last.insFrom + last.length - first.insFrom;
      if (same >= MIN_DENSITY * delSpan && same >= MIN_DENSITY * insSpan) matches = grown;
    }

    // A move starts and ends with its own text, not with the bracket of the
    // list item next to it.
    {
      const head = matches[0];
      const cut = Math.min(
        head.length,
        Math.max(
          leadingStray(del, head.delFrom, head.delFrom + head.length),
          leadingStray(ins, head.insFrom, head.insFrom + head.length)
        )
      );
      if (cut) matches[0] = { delFrom: head.delFrom + cut, insFrom: head.insFrom + cut, length: head.length - cut };
      const tail = matches[matches.length - 1];
      const drop = Math.min(
        tail.length,
        Math.max(
          trailingStray(del, tail.delFrom, tail.delFrom + tail.length),
          trailingStray(ins, tail.insFrom, tail.insFrom + tail.length)
        )
      );
      if (drop) matches[matches.length - 1] = { ...tail, length: tail.length - drop };
      matches = matches.filter(m => m.length > 0);
      if (!matches.length) continue;
    }

    const first = matches[0];
    const last = matches[matches.length - 1];
    const delFrom = first.delFrom;
    const delTo = last.delFrom + last.length;
    const insFrom = first.insFrom;
    const insTo = last.insFrom + last.length;

    // Enough text to be worth calling a move?
    let movedWords = 0;
    let movedChars = 0;
    for (const m of matches) {
      movedWords += words(del.keys, m.delFrom, m.delFrom + m.length);
      movedChars += chars(del.keys, m.delFrom, m.delFrom + m.length);
    }
    if (movedWords < MIN_MOVE_WORDS || movedChars < MIN_MOVE_CHARS) continue;
    const coverage = Math.max((delTo - delFrom) / del.keys.length, (insTo - insFrom) / ins.keys.length);
    if (coverage < MIN_COVERAGE && movedWords < LONG_MOVE_WORDS) continue;

    const id = nextId++;
    for (let k = delFrom; k < delTo; k++) del.move[k] = id;
    for (let k = insFrom; k < insTo; k++) ins.move[k] = id;
    for (const m of matches) {
      for (let k = 0; k < m.length; k++) {
        del.moved[m.delFrom + k] = 1;
        ins.moved[m.insFrom + k] = 1;
      }
    }
  }
  if (nextId === 1) return segments;

  const byIndex = new Map<number, Block>();
  for (const block of [...dels, ...inss]) if (block.move.some(Boolean)) byIndex.set(block.segment, block);

  const out: MoveSegment[] = [];
  segments.forEach((segment, i) => {
    const block = byIndex.get(i);
    if (!block) out.push(segment);
    else splitBlock(segment, block, opts, out);
  });

  // Number the moves in reading order of where the text arrived.
  const renumber = new Map<number, number>();
  for (const segment of out) {
    if (segment.type === ChangeType.MOVED_TO && segment.moveId && !renumber.has(segment.moveId)) {
      renumber.set(segment.moveId, renumber.size + 1);
    }
  }
  return out.map(segment => (segment.moveId ? { ...segment, moveId: renumber.get(segment.moveId) } : segment));
};

/** Cuts a deletion or an insertion into its moved and its ordinary parts. */
const splitBlock = (segment: MoveSegment, block: Block, opts: MoveOptions, out: MoveSegment[]) => {
  const removed = segment.type === ChangeType.REMOVED;
  // The move each token belongs to as moved text, or 0 where it stays an
  // ordinary deletion or insertion.
  const label = new Int32Array(block.tokens.length);
  block.at.forEach((token, k) => {
    label[token] = block.moved[k] ? block.move[k] : 0;
  });
  // Whitespace goes with the moved text only inside a move: between two tokens
  // of the same move, at least one of them moved.
  for (let k = 1; k < block.at.length; k++) {
    const id = block.move[k];
    if (!id || block.move[k - 1] !== id || !(block.moved[k - 1] || block.moved[k])) continue;
    for (let t = block.at[k - 1] + 1; t < block.at[k]; t++) label[t] = id;
  }
  // Spacing at either edge of the deletion or insertion stays with moved text
  // next to it, so a moved paragraph keeps its line break.
  const lastKey = block.at.length - 1;
  if (lastKey >= 0) {
    if (block.moved[0]) for (let t = 0; t < block.at[0]; t++) label[t] = block.move[0];
    if (block.moved[lastKey]) {
      for (let t = block.at[lastKey] + 1; t < block.tokens.length; t++) label[t] = block.move[lastKey];
    }
  }

  const push = (moveId: number, text: string) => {
    if (!text) return;
    let piece: MoveSegment;
    if (moveId) {
      piece = removed
        ? { type: ChangeType.MOVED_FROM, text, source: text, moveId }
        : { type: ChangeType.MOVED_TO, text, source: '', moveId };
    } else if (opts.ignoreWhitespace && opts.isWhitespace(text)) {
      // Spacing left over at the edge of a move: not an edit of its own.
      piece = removed
        ? { type: ChangeType.UNCHANGED, text: '', source: text }
        : { type: ChangeType.UNCHANGED, text, source: '' };
    } else {
      piece = removed
        ? { type: ChangeType.REMOVED, text, source: text }
        : { type: ChangeType.ADDED, text, source: '' };
    }
    out.push(piece);
  };

  let start = 0;
  for (let t = 1; t <= block.tokens.length; t++) {
    if (t === block.tokens.length || label[t] !== label[start]) {
      push(label[start], block.tokens.slice(start, t).join(''));
      start = t;
    }
  }
};
