import React, { useMemo, useState } from 'react';
import { ChangeType, DiffSegment, isTargetOnly } from '../types';
import { Check, Copy, Table } from 'lucide-react';
import { buildRows, formatSegments, redlineHtml, redlinePlain } from '../utils/exportRedline';
import { RichText, StyledText } from '../utils/richText';
import { Formatted, MARK_CLASS, outlineButton, primaryButton } from './ui';

interface RedlineViewerProps {
  segments: DiffSegment[];
  /** The two documents as they were compared; their runs are empty when formatting is off. */
  source: RichText;
  target: RichText;
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: (e: React.UIEvent<HTMLDivElement>) => void;
  onOpenExport?: () => void;
  settings: {
    font: 'sans' | 'serif' | 'mono';
    fontSize: number;
  };
}

/** The pieces covering characters [from, to) of their joined text. */
const slicePieces = (pieces: readonly StyledText[], from: number, to: number): StyledText[] => {
  const out: StyledText[] = [];
  let at = 0;
  for (const piece of pieces) {
    const start = Math.max(from, at);
    const end = Math.min(to, at + piece.text.length);
    if (start < end) out.push({ ...piece, text: piece.text.slice(start - at, end - at) });
    at += piece.text.length;
  }
  return out;
};

/**
 * Splits off line breaks at either edge of a change. Inside the mark they would
 * draw its background and ring as a sliver on an otherwise empty line.
 */
const splitBreaks = (pieces: readonly StyledText[]) => {
  const text = pieces.map(p => p.text).join('');
  const lead = /^\s+/.exec(text)?.[0] ?? '';
  const trail = /\s+$/.exec(text)?.[0] ?? '';
  const before = lead.includes('\n') ? lead.length : 0;
  const after = trail.includes('\n') ? trail.length : 0;
  if ((!before && !after) || before + after >= text.length) return null;
  return {
    before: slicePieces(pieces, 0, before),
    body: slicePieces(pieces, before, text.length - after),
    after: slicePieces(pieces, text.length - after, text.length),
  };
};

const RedlineViewer: React.FC<RedlineViewerProps> = ({ segments, source, target, scrollRef, onScroll, onOpenExport, settings }) => {
  const [copied, setCopied] = useState(false);
  const formatted = useMemo(
    () => formatSegments(segments, source.runs, target.runs),
    [segments, source.runs, target.runs]
  );

  const handleCopyRedline = async () => {
    // One paragraph per line of the text, so a word processor receives
    // paragraphs rather than a single block.
    const rows = buildRows(segments, source, target);
    const plainText = redlinePlain(rows);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([redlineHtml(rows)], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
        }),
      ]);
    } catch (e) {
      await navigator.clipboard.writeText(plainText);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (segments.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-[13px] text-muted-foreground">
        <p>Vložte text do obou sloupců a změny se ukážou tady.</p>
      </div>
    );
  }

  const fontClass = { sans: 'font-sans', serif: 'font-serif', mono: 'font-mono' }[settings.font];

  // A click on moved wording brings its other end into view and lights up both.
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-move]');
    const container = e.currentTarget;
    if (!mark) return;
    const parts: HTMLElement[] = Array.from(container.querySelectorAll<HTMLElement>(`[data-move="${mark.dataset.move}"]`));
    const other = parts.find(part => part.dataset.side !== mark.dataset.side);
    if (!other) return;
    other.scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const part of parts) part.classList.add('ring-2', 'ring-move-line');
    setTimeout(() => {
      for (const part of parts) part.classList.remove('ring-2', 'ring-move-line');
    }, 2000);
  };

  return (
    <div className="relative flex h-full flex-col bg-card">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onClick={handleClick}
        className={`flex-1 overflow-y-auto whitespace-pre-wrap p-4 pb-16 leading-relaxed text-foreground ${fontClass}`}
        style={{ fontSize: `${settings.fontSize}px` }}
      >
        {formatted.map(({ segment, pieces }, i) => {
          if (segment.type === ChangeType.UNCHANGED) {
            return <span key={segment.id}><Formatted pieces={pieces} /></span>;
          }
          const moved = segment.moveId !== undefined;
          const split = splitBreaks(pieces);
          return (
            <React.Fragment key={segment.id}>
              {split && <Formatted pieces={split.before} />}
              <span
                key={segment.id}
                id={segment.id}
                data-move={moved ? segment.moveId : undefined}
                data-side={moved ? (isTargetOnly(segment.type) ? 'to' : 'from') : undefined}
                // Keep the new wording from running straight into the struck-out
                // wording it replaces.
                className={`${MARK_CLASS[segment.type]}${
                  segment.type === ChangeType.ADDED && segments[i - 1]?.type === ChangeType.REMOVED ? ' ml-1' : ''
                }${moved ? ' cursor-pointer' : ''}`}
                title={
                  segment.type === ChangeType.CASE_CHANGED
                    ? `Stejné slovo, jiná velikost písmen. Původně „${segment.originalText ?? ''}“`
                    : segment.type === ChangeType.MOVED_FROM
                      ? 'Přesunuto odsud. Kliknutím ukážete, kam.'
                      : segment.type === ChangeType.MOVED_TO
                        ? 'Přesunuto sem. Kliknutím ukážete, odkud.'
                        : undefined
                }
              >
                <Formatted pieces={split ? split.body : pieces} />
              </span>
              {split && <Formatted pieces={split.after} />}
            </React.Fragment>
          );
        })}
      </div>

      <div className="absolute bottom-3 right-3 flex items-center gap-2">
        <button type="button" onClick={onOpenExport} className={`${outlineButton} shadow-sm`} title="Zdroj, cíl a změny vedle sebe jako tabulka">
          <Table className="h-4 w-4" />
          Tabulka
        </button>
        <button type="button" onClick={handleCopyRedline} className={`${primaryButton} shadow-sm`} title="Zkopíruje změny po odstavcích, vhodné pro vložení do Wordu">
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {copied ? 'Zkopírováno' : 'Kopírovat'}
        </button>
      </div>
    </div>
  );
};

export default RedlineViewer;
