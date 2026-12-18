import type { FormatRun } from './utils/richText';

export enum ChangeType {
  UNCHANGED = 'UNCHANGED',
  ADDED = 'ADDED',
  REMOVED = 'REMOVED',
  /**
   * The same word on both sides, written with different letter case
   * (e.g. "smlouva" → "SMLOUVA"). Not a replacement — it is flagged, not
   * struck out and re-inserted.
   */
  CASE_CHANGED = 'CASE_CHANGED',
  /**
   * Text taken out here and put back elsewhere: the place it left. Exists only
   * in the source, like REMOVED. Its other end has the same `moveId`.
   */
  MOVED_FROM = 'MOVED_FROM',
  /** The place moved text arrived at. Exists only in the target, like ADDED. */
  MOVED_TO = 'MOVED_TO'
}

export interface Document {
  id: string;
  name: string;
  text: string;
  /**
   * Where the text is bold, italic, underlined, raised or lowered — picked up
   * from a pasted or imported document and carried along as the text is edited.
   */
  runs?: FormatRun[];
}

export interface DiffSegment {
  id: string;
  /**
   * The text as it reads in the target document. For REMOVED segments (which
   * exist only in the source) this is the source text.
   */
  text: string;
  type: ChangeType;
  /**
   * The source-document wording, set only when it differs from `text` — i.e. on
   * CASE_CHANGED segments and on UNCHANGED segments whose whitespace was
   * reflowed. Lets a consumer rebuild the source text exactly:
   * `segments.filter(s => s.type !== ADDED).map(s => s.originalText ?? s.text)`.
   */
  originalText?: string;
  /** Pairs the two ends of a move: set on MOVED_FROM and MOVED_TO only. */
  moveId?: number;
}

/** Text that is in the source document only: deleted, or moved away. */
export const isSourceOnly = (type: ChangeType): boolean =>
  type === ChangeType.REMOVED || type === ChangeType.MOVED_FROM;

/** Text that is in the target document only: inserted, or moved in. */
export const isTargetOnly = (type: ChangeType): boolean =>
  type === ChangeType.ADDED || type === ChangeType.MOVED_TO;
