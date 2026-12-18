import React, { useMemo, useState } from 'react';
import { ChangeType, DiffSegment } from '../types';
import { Check, Copy, Table } from 'lucide-react';
import { buildRows, formatSegments, redlineHtml, redlinePlain } from '../utils/exportRedline';
import { RichText } from '../utils/richText';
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

  return (
    <div className="relative flex h-full flex-col bg-card">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={`flex-1 overflow-y-auto whitespace-pre-wrap p-4 pb-16 leading-relaxed text-foreground ${fontClass}`}
        style={{ fontSize: `${settings.fontSize}px` }}
      >
        {formatted.map(({ segment, pieces }, i) => {
          if (segment.type === ChangeType.UNCHANGED) {
            return <span key={segment.id}><Formatted pieces={pieces} /></span>;
          }
          return (
            <span
              key={segment.id}
              id={segment.id}
              // Keep the new wording from running straight into the struck-out
              // wording it replaces.
              className={`${MARK_CLASS[segment.type]}${
                segment.type === ChangeType.ADDED && segments[i - 1]?.type === ChangeType.REMOVED ? ' ml-1' : ''
              }`}
              title={
                segment.type === ChangeType.CASE_CHANGED
                  ? `Stejné slovo, jiná velikost písmen. Původně „${segment.originalText ?? ''}“`
                  : undefined
              }
            >
              <Formatted pieces={pieces} />
            </span>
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
