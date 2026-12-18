import React, { useState, useEffect, useRef } from 'react';
import { Document, DiffSegment, ChangeType } from './types';
import InputPanel from './components/InputPanel';
import RedlineViewer from './components/RedlineViewer';
import ExportModal from './components/ExportModal';
import DocumentViewer from './components/DocumentViewer';
import { Segmented, Toggle, card, iconButton, outlineButton, panelLabel } from './components/ui';
import { DiffStats, generateSmartDiff, summarizeDiff } from './utils/diffEngine';
import { PdfSource } from './utils/pdfText';
import { FormatRun, RichText, normalizeRuns, prepareText } from './utils/richText';
import { ArrowLeftRight, FileText, RotateCcw, Settings as SettingsIcon } from 'lucide-react';

const DEMO_ORIGINAL = `Příliš žluťoučký kůň úpěl ďábelské ódy.`;

const DEMO_MODIFIED = `Příliš žluťoučký kůň úpěl ďábelské ódy na měsíci.`;

interface Settings {
  font: 'sans' | 'serif' | 'mono';
  fontSize: number;
  removeLineBreaks: boolean;
  removeExtraSpaces: boolean;
  /** 'columns' edits the two texts side by side, 'viewer' reads the result. */
  view?: 'columns' | 'viewer';
  /** What the change summary counts: the edits themselves, or their characters. */
  countUnit?: 'changes' | 'chars';
  /** Carry bold, italic and the like from the documents into the result. On unless switched off. */
  keepFormatting?: boolean;
  /** Table export: a row per paragraph rather than everything in one row. On unless switched off. */
  tablePerParagraph?: boolean;
  /** Mark longer passages that moved elsewhere as moves. On unless switched off. */
  detectMoves?: boolean;
}

const DEFAULT_SETTINGS: Settings = {
  font: 'sans',
  fontSize: 14,
  removeLineBreaks: false,
  removeExtraSpaces: false,
  view: 'columns',
};

/** Shown inside Owl (in a frame) rather than opened on its own. */
const isEmbedded = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

const SETTINGS_KEY = 'redline-settings';
const WORKSPACE_KEY = 'redline-workspace';

// Czech pluralization helper: 1 → one, 2–4 → few, 0 & 5+ → many
const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n >= 2 && n <= 4 ? few : many;

interface Workspace {
  documents: Document[];
  leftDocId: string;
  rightDocId: string;
}

const loadWorkspace = (): Workspace | null => {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (!raw) return null;
    const ws = JSON.parse(raw);
    if (
      Array.isArray(ws.documents) &&
      ws.documents.length >= 2 &&
      ws.documents.every((d: Document) => d && typeof d.id === 'string' && typeof d.text === 'string')
    ) {
      return {
        ...ws,
        documents: ws.documents.map((d: Document) => ({
          ...d,
          runs: Array.isArray(d.runs) ? normalizeRuns(d.runs, d.text.length) : undefined,
        })),
      };
    }
  } catch (e) {
    console.error('Failed to parse workspace', e);
  }
  return null;
};

const savedWorkspace = loadWorkspace();

const App: React.FC = () => {
  const [documents, setDocuments] = useState<Document[]>(() => {
    return savedWorkspace?.documents ?? [
      { id: '1', name: '1', text: DEMO_ORIGINAL },
      { id: '2', name: '2', text: DEMO_MODIFIED },
    ];
  });

  const [leftDocId, setLeftDocId] = useState(() => {
    const id = savedWorkspace?.leftDocId;
    return id && savedWorkspace!.documents.some(d => d.id === id) ? id : (savedWorkspace?.documents[0]?.id ?? '1');
  });
  const [rightDocId, setRightDocId] = useState(() => {
    const id = savedWorkspace?.rightDocId;
    return id && savedWorkspace!.documents.some(d => d.id === id) ? id : (savedWorkspace?.documents[1]?.id ?? '2');
  });
  const [diffSegments, setDiffSegments] = useState<DiffSegment[]>([]);
  const [diffStats, setDiffStats] = useState<DiffStats>({
    added: 0,
    removed: 0,
    caseChanged: 0,
    total: 0,
    addedChars: 0,
    removedChars: 0,
    caseChangedChars: 0,
    formattingOnly: false,
  });
  /** The two texts exactly as they went into the comparison, with their formatting. */
  const [compared, setCompared] = useState<{ source: RichText; target: RichText }>({
    source: { text: '', runs: [] },
    target: { text: '', runs: [] },
  });

  // Navigation State
  const [activeChangeIndex, setActiveChangeIndex] = useState(-1);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);

  const [settings, setSettings] = useState<Settings>(() => {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) {
      try {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(saved) };
      } catch (e) {
        console.error('Failed to parse settings', e);
      }
    }
    return DEFAULT_SETTINGS;
  });

  /**
   * The pages of every document imported from a PDF, so the viewer can render
   * them. Kept in memory only: the workspace that survives a reload holds text,
   * and megabytes of file would not fit in it anyway.
   */
  const [pdfSources, setPdfSources] = useState<Record<string, PdfSource>>({});
  const handlePdfSource = (id: string, pdf: PdfSource | null) => {
    setPdfSources(previous => {
      if (!pdf) {
        if (!(id in previous)) return previous;
        const { [id]: _dropped, ...rest } = previous;
        return rest;
      }
      return { ...previous, [id]: pdf };
    });
  };

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  // Persist workspace (debounced) so a refresh never loses work
  useEffect(() => {
    const handler = setTimeout(() => {
      try {
        localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ documents, leftDocId, rightDocId }));
      } catch (e) {
        console.error('Failed to save workspace', e);
      }
    }, 300);
    return () => clearTimeout(handler);
  }, [documents, leftDocId, rightDocId]);

  // Close settings popover on outside click
  useEffect(() => {
    if (!isSettingsOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (settingsPopoverRef.current && !settingsPopoverRef.current.contains(e.target as Node)) {
        setIsSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [isSettingsOpen]);

  // Sync Scroll Refs
  const leftRef = useRef<HTMLTextAreaElement>(null);
  const rightRef = useRef<HTMLTextAreaElement>(null);
  const redlineRef = useRef<HTMLDivElement>(null);
  const isSyncing = useRef(false);

  const leftDoc = documents.find(d => d.id === leftDocId) || documents[0];
  const rightDoc = documents.find(d => d.id === rightDocId) || documents[1] || documents[0];

  useEffect(() => {
    const handler = setTimeout(() => {
      if (leftDoc && rightDoc) {
        const options = {
          removeLineBreaks: settings.removeLineBreaks,
          removeExtraSpaces: settings.removeExtraSpaces,
        };
        const source = prepareText(leftDoc.text, leftDoc.runs, options);
        const target = prepareText(rightDoc.text, rightDoc.runs, options);

        const segments = generateSmartDiff(source.text, target.text, { detectMoves: settings.detectMoves !== false });
        setDiffSegments(segments);
        setDiffStats(summarizeDiff(segments, source.text, target.text));
        setCompared({ source, target });
        setActiveChangeIndex(-1);
      }
    }, 200);
    return () => clearTimeout(handler);
  }, [leftDoc, rightDoc, settings.removeLineBreaks, settings.removeExtraSpaces, settings.detectMoves]);

  // Synchronized Scrolling Logic
  const handleScroll = (e: React.UIEvent<HTMLElement>) => {
    if (isSyncing.current) return;
    isSyncing.current = true;
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    const scrollable = scrollHeight - clientHeight;
    const ratio = scrollable > 0 ? scrollTop / scrollable : 0;

    const targets = [leftRef.current, rightRef.current, redlineRef.current];
    targets.forEach(target => {
      if (target && target !== e.currentTarget) {
        target.scrollTop = ratio * (target.scrollHeight - target.clientHeight);
      }
    });

    setTimeout(() => { isSyncing.current = false; }, 50);
  };

  const handleUpdateText = (id: string, newText: string, runs: FormatRun[]) => {
    setDocuments(prev =>
      prev.map(doc => (doc.id === id ? { ...doc, text: newText, runs: runs.length ? runs : undefined } : doc))
    );
  };

  const handleRenameDoc = (id: string, newName: string) => {
    setDocuments(prev => prev.map(doc => doc.id === id ? { ...doc, name: newName } : doc));
  };

  const handleSwapPanels = () => {
    const temp = leftDocId;
    setLeftDocId(rightDocId);
    setRightDocId(temp);
  };

  const handleReset = () => {
    if (window.confirm('Opravdu chcete resetovat pracovní prostor? Tímto vymažete veškerý text a dokumenty.')) {
      setDocuments([
        { id: '1', name: '1', text: '' },
        { id: '2', name: '2', text: '' }
      ]);
      setLeftDocId('1');
      setRightDocId('2');
      setPdfSources({});
      setActiveChangeIndex(-1);
    }
  };

  const navigateChange = (direction: 'next' | 'prev') => {
    const changes = diffSegments.filter(s => s.type !== ChangeType.UNCHANGED);
    if (changes.length === 0) return;

    let nextIndex = direction === 'next' ? activeChangeIndex + 1 : activeChangeIndex - 1;
    if (nextIndex >= changes.length) nextIndex = 0;
    if (nextIndex < 0) nextIndex = changes.length - 1;

    setActiveChangeIndex(nextIndex);
    const element = document.getElementById(changes[nextIndex].id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element.classList.add('ring-2', 'ring-ring');
      setTimeout(() => element.classList.remove('ring-2', 'ring-ring'), 2000);
    }
  };

  // Keyboard shortcuts: Alt+↓ / Alt+↑ steps through changes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The document view has its own stepper, over its own marks.
      if (settings.view === 'viewer') return;
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        navigateChange(e.key === 'ArrowDown' ? 'next' : 'prev');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [diffSegments, activeChangeIndex, settings.view]);

  const handleAddDocument = () => {
    if (documents.length >= 8) return;
    const newId = Date.now().toString();

    // Find next available number
    const existingNames = new Set(documents.map(d => d.name));
    let nextNum = 1;
    while (existingNames.has(nextNum.toString())) {
      nextNum++;
    }

    const newDoc: Document = {
      id: newId,
      name: nextNum.toString(),
      text: ''
    };
    setDocuments([...documents, newDoc]);
    setRightDocId(newId);
  };

  const handleDeleteDocument = (id: string) => {
    if (documents.length <= 2) return;
    const remaining = documents.filter(d => d.id !== id);
    setDocuments(remaining);
    if (leftDocId === id) setLeftDocId(remaining[0].id);
    if (rightDocId === id) setRightDocId(remaining[1]?.id || remaining[0].id);
  };

  const { added: addedCount, removed: removedCount, caseChanged: caseCount, total: changesCount } = diffStats;

  // The summary counts either the edits or the characters they touch; the
  // navigator always steps through edits.
  const countsChars = settings.countUnit === 'chars';
  const shownAdded = countsChars ? diffStats.addedChars : addedCount;
  const shownRemoved = countsChars ? diffStats.removedChars : removedCount;
  const shownCase = countsChars ? diffStats.caseChangedChars : caseCount;
  const shownMoved = countsChars ? diffStats.movedChars : diffStats.moved;
  const changedChars = diffStats.addedChars + diffStats.removedChars + diffStats.caseChangedChars;
  const formatChars = (n: number) => `${n.toLocaleString('cs-CZ')} ${plural(n, 'znak', 'znaky', 'znaků')}`;

  const keepFormatting = settings.keepFormatting !== false;
  const hasFormatting = compared.source.runs.length > 0 || compared.target.runs.length > 0;
  // With formatting switched off the documents are handed on as bare text.
  const shownSource = keepFormatting ? compared.source : { text: compared.source.text, runs: [] };
  const shownTarget = keepFormatting ? compared.target : { text: compared.target.text, runs: [] };

  const isViewer = settings.view === 'viewer';
  // Inside Owl the page around the frame supplies the margins; a hair of padding
  // keeps shadows and focus rings from being cut off at the frame's edge.
  const shell = `flex h-full flex-col overflow-hidden bg-background font-sans text-foreground ${isEmbedded ? 'p-1' : 'p-3 sm:p-4'}`;

  if (isViewer) {
    return (
      <div className={shell}>
        <div className={`flex min-h-0 flex-1 flex-col overflow-hidden print:rounded-none print:border-0 print:shadow-none ${card}`}>
          <DocumentViewer
            segments={diffSegments}
            source={{ document: leftDoc, pdf: pdfSources[leftDoc?.id] }}
            target={{ document: rightDoc, pdf: pdfSources[rightDoc?.id] }}
            sourceRuns={shownSource.runs}
            targetRuns={shownTarget.runs}
            settings={settings}
            onExit={() => setSettings(s => ({ ...s, view: 'columns' }))}
          />
        </div>
      </div>
    );
  }

  const legend = [
    ['bg-add', 'Přidáno', shownAdded, undefined],
    ['bg-del', 'Smazáno', shownRemoved, undefined],
    ['bg-case', 'Velikost', shownCase, 'Stejné slovo, jiná velikost písmen: jen podtrženo'],
    // Only when something moved, so the row stays short in a narrow column.
    ...(shownMoved > 0
      ? ([['bg-move', 'Přesunuto', shownMoved, 'Delší pasáž přesunutá jinam: kliknutím na ni ukážete druhý konec']] as const)
      : []),
  ] as const;

  return (
    <div className={shell}>
      {!isEmbedded && (
        <header className="mb-3 flex shrink-0 items-baseline gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Redline</h1>
          <p className="hidden text-[13px] text-muted-foreground sm:block">
            Porovná dvě verze textu a vyznačí změny. Vše se počítá v prohlížeči, text se nikam neodesílá.
          </p>
          <a href="../#redline" className="ml-auto shrink-0 text-[13px] font-medium underline decoration-ring underline-offset-4">
            Otevřít v Owl
          </a>
        </header>
      )}

      <div className="mb-3 flex shrink-0 flex-wrap items-center gap-x-1 gap-y-2">
        <Toggle
          pressed={settings.removeLineBreaks}
          onChange={value => setSettings(s => ({ ...s, removeLineBreaks: value }))}
          title="Spojí odstavce do jednoho bloku, takže se jiné zalomení řádků nepočítá jako změna"
        >
          Ignorovat odřádkování
        </Toggle>
        <Toggle
          pressed={settings.removeExtraSpaces}
          onChange={value => setSettings(s => ({ ...s, removeExtraSpaces: value }))}
          title="Vícenásobné mezery a tabulátory bere jako jednu mezeru"
        >
          Slučovat mezery
        </Toggle>
        <Toggle
          pressed={keepFormatting}
          onChange={value => setSettings(s => ({ ...s, keepFormatting: value }))}
          title="Zachová tučné písmo, kurzívu, podtržení a horní a dolní index z textu vloženého z Wordu nebo načteného z .docx. Ukáže se ve změnách a v exportu."
        >
          Zachovat formátování
        </Toggle>
        <Toggle
          pressed={settings.detectMoves !== false}
          onChange={value => setSettings(s => ({ ...s, detectMoves: value }))}
          title="Delší pasáž, která se jen přesunula jinam (aspoň čtyři slova), vyznačí zeleně jako přesun místo smazání a přidání"
        >
          Hledat přesuny
        </Toggle>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSettings(s => ({ ...s, view: 'viewer' }))}
            className={outlineButton}
            title="Zobrazit porovnání jako dokument: strany PDF, tisk a uložení do PDF"
            aria-label="Dokument"
          >
            <FileText className="h-4 w-4" />
            {/* On a phone the label would push the row onto a third line. */}
            <span className="hidden sm:inline">Dokument</span>
          </button>
          <button type="button" onClick={handleSwapPanels} className={iconButton} title="Prohodit zdroj a cíl" aria-label="Prohodit zdroj a cíl">
            <ArrowLeftRight className="h-4 w-4" />
          </button>
          <button type="button" onClick={handleReset} className={iconButton} title="Vymazat vše a začít znovu" aria-label="Vymazat vše a začít znovu">
            <RotateCcw className="h-4 w-4" />
          </button>

          <div className="relative" ref={settingsPopoverRef}>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(o => !o)}
              className={`${iconButton} ${isSettingsOpen ? 'bg-accent text-foreground' : ''}`}
              title="Písmo a velikost textu"
              aria-label="Písmo a velikost textu"
              aria-expanded={isSettingsOpen}
            >
              <SettingsIcon className="h-4 w-4" />
            </button>

            {isSettingsOpen && (
              <div className="absolute right-0 top-9 z-50 flex w-56 flex-col gap-3 rounded-lg border border-border bg-card p-3 shadow-lg">
                <div>
                  <div className="mb-1.5 text-xs font-medium text-muted-foreground">Písmo textu</div>
                  <div className="flex rounded-md bg-muted p-0.5">
                    {([['sans', 'Bezpatkové', 'font-sans'], ['serif', 'Patkové', 'font-serif'], ['mono', 'Mono', 'font-mono']] as const).map(([id, lbl, cls]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={settings.font === id}
                        onClick={() => setSettings(s => ({ ...s, font: id }))}
                        className={`flex-1 rounded-[5px] px-1 py-1 text-xs transition-colors ${cls} ${
                          settings.font === id ? 'bg-raised font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-medium text-muted-foreground">Velikost textu</div>
                  <div className="flex items-center justify-between rounded-md border border-border">
                    <button
                      type="button"
                      onClick={() => setSettings(s => ({ ...s, fontSize: Math.max(11, s.fontSize - 1) }))}
                      disabled={settings.fontSize <= 11}
                      className="rounded-l-md px-3 py-1 text-sm text-muted-foreground hover:bg-accent disabled:opacity-30"
                      aria-label="Zmenšit text"
                    >−</button>
                    <span className="text-xs tabular-nums text-muted-foreground">{settings.fontSize} px</span>
                    <button
                      type="button"
                      onClick={() => setSettings(s => ({ ...s, fontSize: Math.min(20, s.fontSize + 1) }))}
                      disabled={settings.fontSize >= 20}
                      className="rounded-r-md px-3 py-1 text-sm text-muted-foreground hover:bg-accent disabled:opacity-30"
                      aria-label="Zvětšit text"
                    >+</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Three sheets side by side; stacked and scrolled through on a phone. */}
      <main className="grid min-h-0 flex-1 auto-rows-[72dvh] grid-cols-1 gap-3 overflow-y-auto md:auto-rows-[minmax(0,1fr)] md:grid-cols-3 md:overflow-hidden">
        <InputPanel
          label="Zdroj"
          roleDescription="původní"
          selectedDocId={leftDocId}
          documents={documents}
          onSelectDoc={setLeftDocId}
          onChangeText={handleUpdateText}
          onRenameDoc={handleRenameDoc}
          onPdfSource={handlePdfSource}
          onDeleteDoc={handleDeleteDocument}
          onAddDoc={handleAddDocument}
          scrollRef={leftRef}
          onScroll={handleScroll}
          settings={{ font: settings.font, fontSize: settings.fontSize, keepFormatting }}
        />

        <InputPanel
          label="Cíl"
          roleDescription="upravený"
          selectedDocId={rightDocId}
          documents={documents}
          onSelectDoc={setRightDocId}
          onChangeText={handleUpdateText}
          onRenameDoc={handleRenameDoc}
          onPdfSource={handlePdfSource}
          onDeleteDoc={handleDeleteDocument}
          onAddDoc={handleAddDocument}
          scrollRef={rightRef}
          onScroll={handleScroll}
          settings={{ font: settings.font, fontSize: settings.fontSize, keepFormatting }}
        />

        <div className={`flex h-full flex-col overflow-hidden ${card}`}>
          <div className="flex shrink-0 flex-col border-b border-border">
            <div className="flex h-10 items-center gap-2 px-3">
              <span className={`${panelLabel} mr-auto`}>Změny</span>
              <Segmented
                label="Počítat"
                value={settings.countUnit ?? 'changes'}
                onChange={value => setSettings(s => ({ ...s, countUnit: value }))}
                options={[
                  ['changes', 'Úpravy', 'Počítat úpravy'],
                  ['chars', 'Znaky', 'Počítat znaky přidaného, smazaného a změněného textu (včetně mezer)'],
                ]}
              />
              <div className="flex items-center rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => navigateChange('prev')}
                  disabled={changesCount === 0}
                  title="Předchozí změna (Alt+↑)"
                  aria-label="Předchozí změna"
                  className="flex h-6 w-6 items-center justify-center rounded-l-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                >
                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                </button>
                <div className="min-w-[3.25rem] border-x border-border px-2 text-center text-xs tabular-nums text-muted-foreground">
                  {changesCount > 0 ? activeChangeIndex + 1 : 0} / {changesCount}
                </div>
                <button
                  type="button"
                  onClick={() => navigateChange('next')}
                  disabled={changesCount === 0}
                  title="Další změna (Alt+↓)"
                  aria-label="Další změna"
                  className="flex h-6 w-6 items-center justify-center rounded-r-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                >
                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                </button>
              </div>
            </div>

            <div className="flex h-9 items-center gap-x-3 overflow-hidden px-3 pb-2 text-xs text-muted-foreground">
              {legend.map(([dot, name, count, tip]) => (
                <span key={name} className="flex items-center gap-1.5 whitespace-nowrap" title={tip}>
                  <span className={`h-1.5 w-1.5 rounded-full ${dot}`}></span>
                  {name} <span className="font-medium tabular-nums text-foreground">{count.toLocaleString('cs-CZ')}</span>
                </span>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            <RedlineViewer
              segments={diffSegments}
              source={shownSource}
              target={shownTarget}
              scrollRef={redlineRef}
              onScroll={handleScroll}
              onOpenExport={() => setIsExportOpen(true)}
              settings={{ font: settings.font, fontSize: settings.fontSize }}
            />
          </div>

          <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-border px-3 text-xs text-muted-foreground">
            <span className="truncate">
              {changesCount === 0
                ? (diffStats.formattingOnly ? 'Beze změn, liší se jen mezery, zalomení nebo uvozovky a pomlčky' : 'Beze změn')
                : `${changesCount.toLocaleString('cs-CZ')} ${plural(changesCount, 'změna', 'změny', 'změn')}`}
            </span>
            {changesCount > 0 && (
              <span className="shrink-0 tabular-nums" title="Znaky přidaného, smazaného a změněného textu včetně mezer">
                {formatChars(changedChars)} (+{diffStats.addedChars.toLocaleString('cs-CZ')} / −{diffStats.removedChars.toLocaleString('cs-CZ')})
              </span>
            )}
          </div>
        </div>
      </main>

      <ExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        sourceName={leftDoc.name}
        targetName={rightDoc.name}
        source={shownSource}
        target={shownTarget}
        segments={diffSegments}
        perParagraph={settings.tablePerParagraph !== false}
        onPerParagraphChange={value => setSettings(s => ({ ...s, tablePerParagraph: value }))}
        keepFormatting={keepFormatting}
        onKeepFormattingChange={value => setSettings(s => ({ ...s, keepFormatting: value }))}
        hasFormatting={hasFormatting}
      />
    </div>
  );
};

export default App;
