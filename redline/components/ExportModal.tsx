import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Copy, Check } from 'lucide-react';
import { DiffSegment } from '../types';
import {
  RedlinePiece,
  buildRows,
  paragraphsOf,
  redlineParagraphs,
  tableHtml,
  tablePlain,
  visibleRows,
} from '../utils/exportRedline';
import { RichText, StyledText } from '../utils/richText';
import { Formatted, MARK_CLASS, Toggle, iconButton, primaryButton } from './ui';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  sourceName: string;
  targetName: string;
  /** The two documents as they were compared; their runs are empty when formatting is off. */
  source: RichText;
  target: RichText;
  segments: DiffSegment[];
  perParagraph: boolean;
  onPerParagraphChange: (value: boolean) => void;
  keepFormatting: boolean;
  onKeepFormattingChange: (value: boolean) => void;
  /** False when neither document carries any formatting to keep. */
  hasFormatting: boolean;
}

const isRedline = (piece: StyledText | RedlinePiece): piece is RedlinePiece => 'type' in piece;

/** One paragraph of a cell, as it will look after pasting. */
const Line: React.FC<{ pieces: readonly (StyledText | RedlinePiece)[] }> = ({ pieces }) => (
  <>
    {pieces.map((piece, index) =>
      isRedline(piece) && MARK_CLASS[piece.type] ? (
        // No padding here: the preview should space words as the pasted table will.
        <span key={index} className={MARK_CLASS[piece.type].replace('px-0.5', '')}>
          <Formatted pieces={[piece]} />
        </span>
      ) : (
        <Formatted key={index} pieces={[piece]} />
      )
    )}
  </>
);

const Cell: React.FC<{ paragraphs: readonly (readonly (StyledText | RedlinePiece)[])[]; last?: boolean }> = ({ paragraphs, last }) => (
  <td className={`whitespace-pre-wrap break-words px-3 py-2 align-top ${last ? '' : 'border-r border-border'}`}>
    {paragraphs.map((pieces, index) => (
      <p key={index} className="min-h-[1.5em]">
        <Line pieces={pieces} />
      </p>
    ))}
  </td>
);

/** Cuts a row cell at the line breaks it may contain (merged or split paragraphs). */
const cellParagraphs = <T extends StyledText>(pieces: readonly T[]): T[][] => {
  const paragraphs: T[][] = [[]];
  for (const piece of pieces) {
    piece.text.split('\n').forEach((line, index) => {
      if (index > 0) paragraphs.push([]);
      if (line) paragraphs[paragraphs.length - 1].push({ ...piece, text: line });
    });
  }
  return paragraphs;
};

const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  sourceName,
  targetName,
  source,
  target,
  segments,
  perParagraph,
  onPerParagraphChange,
  keepFormatting,
  onKeepFormattingChange,
  hasFormatting,
}) => {
  const [copied, setCopied] = useState(false);
  // The parent passes a new function on every render; the frame messaging below
  // should not be torn down and set up again each time.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const rows = useMemo(
    () => (isOpen ? buildRows(segments, source, target) : []),
    [isOpen, segments, source, target]
  );

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Inside Owl the backdrop below only covers this frame. Owl dims the rest of
  // its page while the dialog is open, and asks for it to close when that
  // dimmed part is clicked.
  useEffect(() => {
    if (!isOpen || window.parent === window) return;
    const tell = (open: boolean) => {
      try {
        window.parent.postMessage({ typ: 'redline-dialog', otevreno: open }, window.location.origin);
      } catch {
        // A parent on another origin gets nothing.
      }
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source === window.parent && e.origin === window.location.origin && e.data?.typ === 'redline-zavrit') {
        closeRef.current();
      }
    };
    tell(true);
    window.addEventListener('message', onMessage);
    return () => {
      tell(false);
      window.removeEventListener('message', onMessage);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const options = { sourceName, targetName, perParagraph };

  const handleCopyTable = async () => {
    const plain = tablePlain(rows, source, target, options);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([tableHtml(rows, source, target, options)], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ]);
    } catch (e) {
      await navigator.clipboard.writeText(plain);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const shown = visibleRows(rows);

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-6">
      <div onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export do tabulky"
        className="relative flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="text-base font-semibold tracking-tight text-foreground">Export do tabulky</h2>
          <button type="button" onClick={onClose} className={iconButton} title="Zavřít (Esc)" aria-label="Zavřít">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-2">
          <Toggle
            pressed={perParagraph}
            onChange={onPerParagraphChange}
            title="Každý odstavec dostane vlastní řádek tabulky, takže zdroj, cíl a změny stojí vedle sebe. Vypnuté: celý text v jednom řádku."
          >
            Řádek na odstavec
          </Toggle>
          <Toggle
            pressed={keepFormatting}
            onChange={onKeepFormattingChange}
            title={
              hasFormatting
                ? 'Přenese tučné písmo, kurzívu, podtržení a horní a dolní index z vložených textů.'
                : 'Vložené texty žádné formátování nemají. Zachová se u textu vloženého z Wordu nebo načteného z .docx.'
            }
          >
            Zachovat formátování
          </Toggle>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          <table
            className="w-full table-fixed border-collapse border border-border text-foreground"
            style={{ fontFamily: 'Arial, sans-serif', fontSize: '10pt' }}
          >
            <thead>
              <tr className="border-b border-border bg-muted text-left">
                <th className="w-1/3 truncate border-r border-border px-3 py-2 font-semibold">{sourceName}</th>
                <th className="w-1/3 truncate border-r border-border px-3 py-2 font-semibold">{targetName}</th>
                <th className="w-1/3 truncate px-3 py-2 font-semibold">Redline</th>
              </tr>
            </thead>
            <tbody>
              {perParagraph ? (
                shown.map((row, index) => (
                  <tr key={index} className="border-b border-border last:border-b-0">
                    <Cell paragraphs={cellParagraphs(row.source)} />
                    <Cell paragraphs={cellParagraphs(row.target)} />
                    <Cell paragraphs={cellParagraphs(row.redline)} last />
                  </tr>
                ))
              ) : (
                <tr>
                  <Cell paragraphs={paragraphsOf(source)} />
                  <Cell paragraphs={paragraphsOf(target)} />
                  <Cell paragraphs={redlineParagraphs(rows)} last />
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">
            {perParagraph
              ? `${shown.length.toLocaleString('cs-CZ')} ${shown.length === 1 ? 'řádek' : shown.length >= 2 && shown.length <= 4 ? 'řádky' : 'řádků'}, písmo Arial 10 b. Vložte do Wordu, Excelu nebo e-mailu.`
              : 'Celý text v jednom řádku, písmo Arial 10 b. Vložte do Wordu, Excelu nebo e-mailu.'}
          </p>
          <button type="button" onClick={handleCopyTable} className={`${primaryButton} min-w-[9.5rem]`}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Zkopírováno' : 'Kopírovat tabulku'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ExportModal;
