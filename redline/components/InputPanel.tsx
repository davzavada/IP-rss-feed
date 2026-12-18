import React, { useRef, useState } from 'react';
import { Document } from '../types';
import { ACCEPTED_FILE_TYPES, ACCEPTED_HINT, readDocumentFile } from '../utils/fileText';
import { PdfSource } from '../utils/pdfText';
import { hasFormatting, htmlToStyledText } from '../utils/htmlRich';
import { FormatRun, StyledText, editRuns, overlayRuns, projectRuns, replaceRange } from '../utils/richText';
import { card, iconButton, panelLabel } from './ui';

/**
 * Lets the browser paint before we start parsing. A PDF is parsed on this thread
 * (see utils/pdfText.ts), so without this the "Načítám…" state would never show.
 */
const yieldToPaint = () =>
  new Promise<void>(resolve => {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0);
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

interface InputPanelProps {
  label: string;
  roleDescription: string;
  selectedDocId: string;
  documents: Document[];
  onSelectDoc: (id: string) => void;
  /** `runs` is the formatting of the new text; an empty list means it has none. */
  onChangeText: (id: string, text: string, runs: FormatRun[]) => void;
  onRenameDoc: (id: string, newName: string) => void;
  /**
   * Hands over the pages an imported PDF was read from, or null when a document is
   * replaced by something that has no pages of its own.
   */
  onPdfSource?: (id: string, pdf: PdfSource | null) => void;
  onDeleteDoc?: (id: string) => void;
  onAddDoc?: () => void;
  scrollRef?: React.RefObject<HTMLTextAreaElement | null>;
  onScroll?: (e: React.UIEvent<HTMLTextAreaElement>) => void;
  settings: {
    font: 'sans' | 'serif' | 'mono';
    fontSize: number;
    /** Whether formatting is being kept — only changes what the footer says. */
    keepFormatting: boolean;
  };
}

/** A rich paste caught before the browser inserts its plain text. */
interface PendingPaste {
  start: number;
  end: number;
  plain: string;
  chunks: StyledText[];
}

const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n >= 2 && n <= 4 ? few : many;

const InputPanel: React.FC<InputPanelProps> = ({
  label,
  roleDescription,
  selectedDocId,
  documents,
  onSelectDoc,
  onChangeText,
  onRenameDoc,
  onPdfSource,
  onDeleteDoc,
  onAddDoc,
  scrollRef,
  onScroll,
  settings,
}) => {
  const selectedDoc = documents.find(d => d.id === selectedDocId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tempName, setTempName] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingPaste = useRef<PendingPaste | null>(null);

  const importFile = async (file: File | undefined | null) => {
    // One at a time: a second drop mid-parse would race the first to the panel.
    if (!file || !selectedDoc || importing) return;
    setImportError(null);
    setImporting(file.name);
    try {
      await yieldToPaint();
      const { text, runs, name, pdf } = await readDocumentFile(file);
      onChangeText(selectedDoc.id, text, runs ?? []);
      if (name) onRenameDoc(selectedDoc.id, name);
      onPdfSource?.(selectedDoc.id, pdf ?? null);
    } catch (error) {
      // readDocumentFile phrases its failures for the reader; anything else is a
      // bug and should still say something useful rather than nothing.
      setImportError(
        error instanceof Error ? error.message : 'Soubor se nepodařilo přečíst.'
      );
      if (!(error instanceof Error)) console.error('Failed to import file', error);
    } finally {
      setImporting(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    void importFile(e.dataTransfer.files?.[0]);
  };

  /**
   * The text box holds plain text, so the browser pastes the plain version of
   * whatever is on the clipboard. The formatted version next to it is read here
   * and laid over the inserted text once it has arrived (see handleChange).
   */
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    pendingPaste.current = null;
    const html = e.clipboardData.getData('text/html');
    const plain = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!html || !plain) return;
    let chunks: StyledText[];
    try {
      chunks = htmlToStyledText(html);
    } catch (error) {
      console.error('Failed to read clipboard formatting', error);
      return;
    }
    if (!hasFormatting(chunks)) return;
    pendingPaste.current = {
      start: e.currentTarget.selectionStart,
      end: e.currentTarget.selectionEnd,
      plain,
      chunks,
    };
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (!selectedDoc) return;
    const value = e.target.value;
    const before = selectedDoc.text;
    const paste = pendingPaste.current;
    pendingPaste.current = null;

    // Only when the text box now holds exactly the pasted text at exactly the
    // place it was pasted to; otherwise the formatting would land on other words.
    if (
      paste &&
      value.length === before.length - (paste.end - paste.start) + paste.plain.length &&
      value.slice(paste.start, paste.start + paste.plain.length) === paste.plain
    ) {
      const kept = replaceRange(selectedDoc.runs ?? [], paste.start, paste.end, paste.plain.length);
      const pasted = projectRuns(paste.chunks, paste.plain);
      onChangeText(
        selectedDoc.id,
        value,
        overlayRuns(kept, pasted, paste.start, paste.start + paste.plain.length)
      );
      return;
    }
    onChangeText(selectedDoc.id, value, editRuns(selectedDoc.runs, before, value));
  };

  const startEditing = (id: string, currentName: string) => {
    setEditingId(id);
    setTempName(currentName);
  };

  const finishEditing = () => {
    if (editingId && tempName.trim()) {
      onRenameDoc(editingId, tempName.trim());
    }
    setEditingId(null);
  };

  const fontClass = { sans: 'font-sans', serif: 'font-serif', mono: 'font-mono' }[settings.font];
  const words = selectedDoc?.text.split(/\s+/).filter(Boolean).length ?? 0;
  const characters = selectedDoc?.text.length ?? 0;
  const formatted = Boolean(selectedDoc?.runs?.length);

  return (
    <div className={`flex h-full flex-col overflow-hidden ${card}`}>
      <div className="flex shrink-0 flex-col border-b border-border">
        <div className="flex h-10 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className={panelLabel}>{label}</span>
            <span className="truncate text-xs text-muted-foreground">{roleDescription}</span>
          </div>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={iconButton}
              title={`Načíst soubor: ${ACCEPTED_HINT}`}
              aria-label="Načíst soubor"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 16V4m0 0l-4 4m4-4l4 4M5 16v2a2 2 0 002 2h10a2 2 0 002-2v-2" /></svg>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!selectedDoc) return;
                onChangeText(selectedDoc.id, '', []);
                onPdfSource?.(selectedDoc.id, null);
              }}
              disabled={!selectedDoc?.text}
              className={iconButton}
              title="Vymazat text"
              aria-label="Vymazat text"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
            </button>
          </div>
        </div>

        <div className="no-scrollbar flex h-9 items-stretch gap-1 overflow-x-auto px-3 pb-2">
          {documents.map(doc => {
            const isActive = doc.id === selectedDocId;
            const isEditing = editingId === doc.id;

            return (
              <div key={doc.id} className="group relative min-w-[3rem] max-w-[9rem] flex-1 shrink-0">
                {isEditing ? (
                  <input
                    autoFocus
                    className="h-full w-full rounded-md border border-ring bg-card px-2 text-xs font-medium text-foreground"
                    value={tempName}
                    onChange={(e) => setTempName(e.target.value)}
                    onBlur={finishEditing}
                    onKeyDown={(e) => e.key === 'Enter' && finishEditing()}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelectDoc(doc.id)}
                    onDoubleClick={() => startEditing(doc.id, doc.name)}
                    className={`flex h-full w-full items-center justify-center rounded-md border px-2 text-xs transition-colors ${
                      isActive
                        ? 'border-border bg-accent font-medium text-foreground'
                        : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
                    }`}
                    title="Kliknutím vyberte, dvojklikem přejmenujte"
                  >
                    <span className="block truncate">{doc.name}</span>
                  </button>
                )}

                {!isEditing && documents.length > 2 && onDeleteDoc && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteDoc(doc.id);
                    }}
                    className="absolute -right-1 -top-1 z-10 flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground opacity-0 shadow-xs transition-opacity hover:text-del focus-visible:opacity-100 group-hover:opacity-100"
                    title="Zavřít dokument"
                    aria-label={`Zavřít dokument ${doc.name}`}
                  >
                    <svg className="h-2.5 w-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>
                  </button>
                )}
              </div>
            );
          })}

          {onAddDoc && (
            <button
              type="button"
              onClick={onAddDoc}
              disabled={documents.length >= 8}
              className={iconButton}
              title="Přidat další dokument"
              aria-label="Přidat další dokument"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v14m7-7H5" /></svg>
            </button>
          )}
        </div>
      </div>

      <div
        className="relative min-h-0 flex-1"
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
      >
        <textarea
          ref={scrollRef}
          onScroll={onScroll}
          className={`h-full w-full resize-none bg-card p-4 leading-relaxed text-foreground placeholder:text-faint focus:outline-none ${fontClass}`}
          style={{ fontSize: `${settings.fontSize}px` }}
          value={selectedDoc?.text || ''}
          onPaste={handlePaste}
          onChange={handleChange}
          placeholder={`Vložte text, nebo sem přetáhněte soubor: ${ACCEPTED_HINT}.`}
          aria-label={`${label}: ${roleDescription} text`}
          spellCheck={false}
        />

        {isDragging && (
          <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-ring bg-card/85 text-foreground">
            <span className="text-sm font-medium">Pusťte soubor pro načtení</span>
            <span className="text-xs text-muted-foreground">{ACCEPTED_HINT}</span>
          </div>
        )}

        {/* Parsing happens on this thread, so say what is going on before it starts. */}
        {importing && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-card/90 text-muted-foreground">
            <svg className="h-5 w-5 animate-spin text-foreground" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
            </svg>
            <span className="text-[13px]">Načítám {importing}…</span>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_FILE_TYPES}
          className="hidden"
          onChange={(e) => {
            void importFile(e.target.files?.[0]);
            // Reset, so picking the same file twice in a row still fires.
            e.target.value = '';
          }}
        />
      </div>

      <div
        className={`flex h-7 shrink-0 items-center justify-between gap-3 border-t px-3 text-xs ${
          importError ? 'border-del-line bg-del-soft text-del' : 'border-border text-muted-foreground'
        }`}
      >
        {importError ? (
          <>
            <span className="truncate" title={importError}>{importError}</span>
            <button type="button" onClick={() => setImportError(null)} className="shrink-0 font-medium hover:underline">
              Zavřít
            </button>
          </>
        ) : (
          <>
            <span className="truncate">
              {words.toLocaleString('cs-CZ')} {plural(words, 'slovo', 'slova', 'slov')}
              {formatted && (
                <span title={settings.keepFormatting ? 'Text má formátování (tučné, kurzíva, podtržení, indexy), které se přenese do změn a exportu.' : 'Text má formátování, ale jeho zachování je vypnuté.'}>
                  {settings.keepFormatting ? ', s formátováním' : ', formátování vypnuto'}
                </span>
              )}
            </span>
            <span className="shrink-0 tabular-nums">
              {characters.toLocaleString('cs-CZ')} {plural(characters, 'znak', 'znaky', 'znaků')}
            </span>
          </>
        )}
      </div>
    </div>
  );
};

export default InputPanel;
