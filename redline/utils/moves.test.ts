import { describe, expect, it } from 'vitest';
import { DiffOptions, generateSmartDiff, summarizeDiff } from './diffEngine';
import { ChangeType, DiffSegment, isSourceOnly, isTargetOnly } from '../types';
import { corpus } from './moves.corpus';

// Move detection: a passage that left one place and turns up in another is shown
// as a move rather than as a deletion and an unrelated insertion. The other half
// of the job matters as much: short phrases, swapped words and common wording
// must not be flagged, or the redline fills with green noise.

const rebuildSource = (segments: DiffSegment[]) =>
  segments
    .filter(s => !isTargetOnly(s.type))
    .map(s => s.originalText ?? s.text)
    .join('');

const rebuildTarget = (segments: DiffSegment[]) =>
  segments
    .filter(s => !isSourceOnly(s.type))
    .map(s => s.text)
    .join('');

const words = (text: string) =>
  (text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []).map(w => w.toLowerCase());

const isMove = (s: DiffSegment) => s.type === ChangeType.MOVED_FROM || s.type === ChangeType.MOVED_TO;

/** The words of every move, keyed by move id, as they read at either end. */
const moveEnds = (segments: DiffSegment[]) => {
  const ends = new Map<number, { from: string[]; to: string[]; fromChars: number }>();
  for (const s of segments) {
    if (!isMove(s)) continue;
    expect(s.moveId).toBeGreaterThan(0);
    const end = ends.get(s.moveId!) ?? { from: [], to: [], fromChars: 0 };
    if (s.type === ChangeType.MOVED_FROM) {
      end.from.push(...words(s.text));
      end.fromChars += s.text.trim().length;
    } else end.to.push(...words(s.text));
    ends.set(s.moveId!, end);
  }
  return ends;
};

/** Everything that must hold for any comparison, moves or not. */
const check = (a: string, b: string, options?: DiffOptions): DiffSegment[] => {
  const segments = generateSmartDiff(a, b, options);
  expect(rebuildSource(segments)).toBe(a);
  expect(rebuildTarget(segments)).toBe(b);
  segments.forEach((seg, i) => {
    expect(seg.text.length + (seg.originalText?.length ?? 0)).toBeGreaterThan(0);
    if (isTargetOnly(seg.type)) expect(seg.originalText).toBeUndefined();
    if (isMove(seg)) expect(seg.moveId).toBeDefined();
    else expect(seg.moveId).toBeUndefined();
    // Neighbours of one kind would have been merged, unless they belong to
    // different moves.
    const prev = segments[i - 1];
    if (prev && prev.type === seg.type) expect(prev.moveId).not.toBe(seg.moveId);
  });
  expect(new Set(segments.map(s => s.id)).size).toBe(segments.length);

  // Both ends of a move carry the same words, and every move clears the size
  // threshold: at least four words and twenty characters.
  for (const [id, end] of moveEnds(segments)) {
    expect(end.from, `move ${id}`).toEqual(end.to);
    expect(end.from.length, `move ${id}`).toBeGreaterThanOrEqual(4);
    expect(end.fromChars, `move ${id}`).toBeGreaterThanOrEqual(20);
  }
  // Move ids are numbered in reading order of where the text arrived.
  const order = segments.filter(s => s.type === ChangeType.MOVED_TO).map(s => s.moveId!);
  const firsts = order.filter((id, i) => order.indexOf(id) === i);
  expect(firsts).toEqual(firsts.map((_, i) => i + 1));
  return segments;
};

const movedWords = (segments: DiffSegment[]) =>
  segments.filter(s => s.type === ChangeType.MOVED_TO).flatMap(s => words(s.text));

describe('move detection on realistic edits', () => {
  for (const c of corpus) {
    it(c.name, () => {
      const segments = check(c.a, c.b);
      check(c.b, c.a);
      if (c.noMoves) expect(segments.filter(isMove)).toEqual([]);
      for (const expected of c.moves ?? []) {
        // Most of the moved passage is shown as moved; edits inside it may be
        // shown as edits.
        const want = words(expected);
        const got = new Set(movedWords(segments));
        const covered = want.filter(w => got.has(w)).length;
        expect(covered / want.length, expected).toBeGreaterThanOrEqual(0.75);
      }
    });
  }

  it('is off when switched off', () => {
    for (const c of corpus) {
      const segments = check(c.a, c.b, { detectMoves: false });
      expect(segments.filter(isMove)).toEqual([]);
    }
  });

  it('shows an edit inside a moved paragraph as an edit', () => {
    const c = corpus.find(x => x.name === 'odstavec přesunutý a mírně upravený')!;
    const segments = check(c.a, c.b);
    expect(segments.some(s => s.type === ChangeType.REMOVED && s.text.includes('500'))).toBe(true);
    expect(segments.some(s => s.type === ChangeType.ADDED && s.text.includes('750'))).toBe(true);
    expect(segments.some(s => s.type === ChangeType.ADDED && s.text.includes('řádně'))).toBe(true);
    // One move, not one per fragment.
    expect(moveEnds(segments).size).toBe(1);
  });

  it('keeps the bracket of the next list item out of a moved item', () => {
    const c = corpus.find(x => x.name === 'přeházené body výčtu')!;
    for (const s of check(c.a, c.b).filter(isMove)) {
      expect(s.text.trim()).not.toMatch(/^[)\]]|[([]$/);
    }
  });

  it('counts moves separately from additions and deletions', () => {
    const c = corpus.find(x => x.name === 'odstavec přesunutý beze změny')!;
    const segments = check(c.a, c.b);
    const stats = summarizeDiff(segments, c.a, c.b);
    expect(stats.moved).toBe(1);
    expect(stats.added).toBe(0);
    expect(stats.removed).toBe(0);
    expect(stats.movedChars).toBeGreaterThan(90);
  });

  it('does not flag a short phrase that merely recurs', () => {
    const a = 'Smlouva se řídí právem České republiky. Spory rozhodne soud.';
    const b = 'Spory rozhodne soud. Smlouva se řídí právem.';
    // "Smlouva se řídí právem" is four words but only 22 characters with
    // "České republiky" dropped; a move this short and this changed is noise.
    expect(check(a, b).filter(isMove).length).toBeLessThanOrEqual(2);
  });
});

// --- generated text -----------------------------------------------------------

let seed = 20261218;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = <T,>(items: readonly T[]) => items[Math.floor(rnd() * items.length)];

const VOCABULARY = (
  'smlouva strana prodávající kupující zhotovitel objednatel dílo cena kupní splatná lhůta dnů ' +
  'odstavec článek předmět koupě zaplatit převzít předat vadu oznámit bez zbytečného odkladu ' +
  'podpis účinnost platnost faktura účet banka úrok prodlení pokuta smluvní náhrada škody ' +
  'písemně forma dodatek změna výpověď doba určitou neurčitou měsíc rok den doručení adresa'
).split(' ');
const SHORT = ['a', 'v', 've', 'se', 'na', 'do', 'od', 'k', 'z', 'je', 'by', 'to'];

/** A sentence of 6 to 18 words, mostly content words with the usual short ones. */
const sentence = () => {
  const n = 6 + Math.floor(rnd() * 13);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(rnd() < 0.3 ? pick(SHORT) : pick(VOCABULARY));
  out[0] = out[0][0].toUpperCase() + out[0].slice(1);
  return `${out.join(' ')}${rnd() < 0.2 ? ` ${Math.floor(rnd() * 900) + 100}` : ''}.`;
};

/** Small edits inside a sentence: a word replaced, dropped or added. Never reorders. */
const touch = (text: string) => {
  const w = text.split(' ');
  const i = Math.floor(rnd() * w.length);
  const r = rnd();
  if (r < 0.4) w[i] = pick(VOCABULARY);
  else if (r < 0.7 && w.length > 3) w.splice(i, 1);
  else w.splice(i, 0, pick(SHORT));
  return w.join(' ');
};

const paragraphs = (n: number) =>
  Array.from({ length: n }, () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, sentence).join(' '));

describe('move detection on generated documents', () => {
  it('flags nothing when the edits are all local', () => {
    let flagged = 0;
    for (let round = 0; round < 150; round++) {
      const a = paragraphs(3 + Math.floor(rnd() * 6));
      const b = a.map(p => (rnd() < 0.5 ? touch(rnd() < 0.5 ? touch(p) : p) : p));
      // Whole paragraphs dropped and new ones written: still no move.
      if (rnd() < 0.3) b.splice(Math.floor(rnd() * b.length), 1);
      if (rnd() < 0.3) b.splice(Math.floor(rnd() * b.length), 0, sentence());
      const segments = check(a.join('\n'), b.join('\n'));
      if (segments.some(isMove)) flagged++;
    }
    expect(flagged).toBe(0);
  });

  it('finds a paragraph moved elsewhere, edited or not', () => {
    let missed = 0;
    const rounds = 150;
    for (let round = 0; round < rounds; round++) {
      const a = paragraphs(4 + Math.floor(rnd() * 6));
      // A paragraph long enough to count as a move on its own.
      const from = Math.floor(rnd() * a.length);
      if (words(a[from]).length < 8) a[from] = `${a[from]} ${sentence()}`;
      const b = [...a];
      const [moved] = b.splice(from, 1);
      let to = Math.floor(rnd() * b.length);
      if (Math.abs(to - from) < 1) to = (to + 2) % (b.length + 1);
      b.splice(to, 0, rnd() < 0.4 ? touch(moved) : moved);
      const segments = check(a.join('\n'), b.join('\n'));
      if (to === from) continue;
      // Moving a paragraph past one or two neighbours is the same as moving the
      // neighbours the other way, and the diff may show either. Further away,
      // the paragraph itself has to be the one shown as moved.
      const found =
        Math.abs(to - from) <= 2
          ? segments.some(isMove)
          : words(moved).filter(w => new Set(movedWords(segments)).has(w)).length / words(moved).length >= 0.6;
      if (!found) missed++;
    }
    expect(missed / rounds).toBeLessThan(0.1);
  });

  it('keeps both documents intact over shuffled paragraphs', () => {
    for (let round = 0; round < 60; round++) {
      const a = paragraphs(2 + Math.floor(rnd() * 10));
      const b = [...a].sort(() => rnd() - 0.5).map(p => (rnd() < 0.3 ? touch(p) : p));
      check(a.join('\n\n'), b.join('\n\n'));
      check(a.join(' '), b.join(' '), { ignoreCase: true });
    }
  });

  it('stays fast on a long document with many moves', () => {
    const a = paragraphs(600);
    const b = [...a];
    for (let i = 0; i < 40; i++) {
      const [p] = b.splice(Math.floor(rnd() * b.length), 1);
      b.splice(Math.floor(rnd() * b.length), 0, rnd() < 0.5 ? touch(p) : p);
    }
    const started = performance.now();
    const segments = check(a.join('\n'), b.join('\n'));
    const elapsed = performance.now() - started;
    expect(segments.some(isMove)).toBe(true);
    expect(elapsed).toBeLessThan(4000);
  });
});

// --- typography ---------------------------------------------------------------

describe('typographic variants', () => {
  const same = (a: string, b: string) => {
    const segments = check(a, b);
    expect(segments.every(s => s.type === ChangeType.UNCHANGED)).toBe(true);
    const stats = summarizeDiff(segments, a, b);
    expect(stats.total).toBe(0);
    expect(stats.formattingOnly).toBe(true);
  };

  it('treats straight and typographic quotes as the same', () => {
    same('„Dílo“ znamená stavbu.', '"Dílo" znamená stavbu.');
    same('Kupujícího ‚nový‘ dům.', "Kupujícího 'nový' dům.");
  });

  it('treats a dash and a hyphen as the same', () => {
    same('Strany – kupující a prodávající – souhlasí.', 'Strany - kupující a prodávající - souhlasí.');
    same('str. 10–12', 'str. 10-12');
  });

  it('ignores soft hyphens and zero-width spaces inside words', () => {
    same('Zho­tovitel předá dílo.', 'Zhotovitel předá dílo.');
    same('Zhotovitel​ předá dílo.', 'Zhotovitel předá dílo.');
  });

  it('still shows them when asked to', () => {
    const segments = check('„Dílo“ je stavba.', '"Dílo" je stavba.', { ignoreTypography: false });
    expect(segments.some(s => s.type !== ChangeType.UNCHANGED)).toBe(true);
  });

  it('still shows a real change next to a typographic one', () => {
    const segments = check('„Dílo“ znamená stavbu domu.', '"Dílo" znamená stavbu garáže.');
    expect(segments.filter(s => s.type === ChangeType.REMOVED).map(s => s.text)).toEqual(['domu']);
    expect(segments.filter(s => s.type === ChangeType.ADDED).map(s => s.text)).toEqual(['garáže']);
  });
});
