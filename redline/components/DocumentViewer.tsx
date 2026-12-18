import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChangeType, DiffSegment, Document } from '../types';
import {
  DocumentSide,
  Mark,
  RunPart,
  changesOnSide,
  marksOnSide,
  segmentRanges,
  sourceTextOf,
  splitRun,
  targetTextOf,
} from '../utils/segmentRanges';
import { PdfSource, PdfTextBox, documentOptions, loadPdfjs } from '../utils/pdfText';
import { FormatRun, styledPieces } from '../utils/richText';
import { Formatted, Segmented, iconButton as iconButtonClass, outlineButton } from './ui';

// Reading view: the comparison shown as the document it came from, one page after
// another, with the changes marked where they happened.
//
// A PDF is rendered by pdf.js onto a canvas — the real pages, as they print — and
// the marks are laid over it, positioned from the geometry recorded while the text
// was extracted. Anything else (a Word document, pasted text) has no pages to
// render, so it is typeset here into a sheet of the same proportions; printing that
// from the browser is what turns a Word document into a PDF.

interface ViewerDocument {
  document: Document;
  /** Present only for a document imported from a PDF and not edited since. */
  pdf?: PdfSource;
}

interface DocumentViewerProps {
  segments: DiffSegment[];
  source: ViewerDocument;
  target: ViewerDocument;
  /** Formatting of the two texts as compared; empty when it is switched off. */
  sourceRuns?: readonly FormatRun[];
  targetRuns?: readonly FormatRun[];
  settings: {
    font: 'sans' | 'serif' | 'mono';
    fontSize: number;
  };
  onExit: () => void;
}

const NO_RUNS: readonly FormatRun[] = [];

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;

const fontClass = { sans: 'font-sans', serif: 'font-serif', mono: 'font-mono' };

/** A4 in CSS pixels at 96 dpi, the sheet a typeset document is laid out on. */
const SHEET_WIDTH = 794;
const SHEET_HEIGHT = 1123;

const markClasses = (type: ChangeType): string => {
  if (type === ChangeType.ADDED) {
    return 'bg-add-soft text-add underline decoration-add-line decoration-2 underline-offset-2';
  }
  if (type === ChangeType.REMOVED) {
    return 'bg-del-soft text-del line-through decoration-del-line decoration-2';
  }
  if (type === ChangeType.MOVED_FROM) {
    return 'bg-move-soft text-move line-through decoration-move-line decoration-double';
  }
  if (type === ChangeType.MOVED_TO) {
    return 'bg-move-soft text-move underline decoration-move-line decoration-double underline-offset-2';
  }
  return 'underline decoration-dotted decoration-case decoration-2 underline-offset-2';
};

/**
 * How a change is drawn over a rendered page. The glyphs themselves come from the
 * canvas underneath, so these only tint and underline — never paint over the text.
 */
const pageMarkStyle = (type: ChangeType): React.CSSProperties => {
  if (type === ChangeType.ADDED) {
    return { backgroundColor: 'rgba(59, 130, 246, 0.26)', boxShadow: 'inset 0 -2px 0 #3b82f6' };
  }
  if (type === ChangeType.REMOVED) {
    return {
      backgroundColor: 'rgba(239, 68, 68, 0.26)',
      backgroundImage: 'linear-gradient(transparent 45%, #ef4444 45%, #ef4444 58%, transparent 58%)',
    };
  }
  if (type === ChangeType.MOVED_FROM || type === ChangeType.MOVED_TO) {
    return { backgroundColor: 'rgba(16, 185, 129, 0.24)', boxShadow: 'inset 0 -3px 0 -1px #10b981' };
  }
  return { boxShadow: 'inset 0 -2px 0 #f59e0b' };
};

// -----------------------------------------------------------------------------
// A single rendered PDF page, drawn when it comes into view
// -----------------------------------------------------------------------------

/** Turns a PDF-space point into a point on the rendered page. */
type ViewportPoint = (x: number, y: number) => number[];

interface PdfPageProxy {
  getViewport: (options: { scale: number }) => {
    width: number;
    height: number;
    convertToViewportPoint: ViewportPoint;
  };
  render: (options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
    promise: Promise<void>;
    cancel: () => void;
  };
  cleanup: () => void;
}

interface PdfDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
}

/**
 * One run of text off a PDF page, laid over the rendered canvas as transparent,
 * selectable text. The horizontal scale is normalised so the run occupies exactly
 * the width the PDF says it does — which is what makes a mark sit on the very
 * characters that changed, rather than drifting along the line as a plain
 * character-by-character estimate does.
 */
const PageTextRun: React.FC<{
  left: number;
  top: number;
  fontSize: number;
  fontFamily: string;
  width: number;
  parts: RunPart[];
  activeId: string | null;
}> = ({ left, top, fontSize, fontFamily, width, parts, activeId }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const text = parts.map(part => part.text).join('');

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !width) return;

    element.style.transform = 'none';
    element.style.wordSpacing = 'normal';
    const natural = element.getBoundingClientRect().width;
    if (natural <= 0) return;

    // A justified line is wider than its words because the PDF widened the gaps
    // between them, not the letters. Widening the gaps here too keeps every word
    // where the page has it; smearing the difference across the glyphs instead
    // walks the later words out of place. Everything else — a font we do not have,
    // so the browser substituted another — is a glyph-width difference, and that
    // is what a horizontal scale is for.
    const spaces = (text.match(/ /g) ?? []).length;
    const residual = width - natural;
    if (spaces > 0 && residual > 0.5) {
      element.style.wordSpacing = `${residual / spaces}px`;
    } else {
      element.style.transform = `scaleX(${width / natural})`;
    }
  }, [left, top, fontSize, fontFamily, width, text]);

  return (
    <span
      ref={ref}
      className="absolute whitespace-pre text-transparent origin-top-left"
      style={{ left, top, fontSize, fontFamily, lineHeight: 1 }}
    >
      {parts.map((part, index) =>
        part.mark ? (
          <span
            key={index}
            id={`view-${part.mark.id}`}
            className={`rounded-sm ${part.mark.id === activeId ? 'outline outline-2 outline-ring' : ''}`}
            style={pageMarkStyle(part.mark.type)}
          >
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </span>
  );
};

const PdfPageView: React.FC<{
  pdf: PdfDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  zoom: number;
  text: string;
  boxes: PdfTextBox[];
  marks: Mark[];
  activeId: string | null;
  /** Draw regardless of where the page is — printing needs all of them. */
  force: boolean;
  /** Called with true once the page is on the canvas, false when it is let go. */
  onDrawn: (pageNumber: number, drawn: boolean) => void;
}> = ({ pdf, pageNumber, width, height, zoom, text, boxes, marks, activeId, force, onDrawn }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const holderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(pageNumber <= 2);
  const [viewport, setViewport] = useState<{ convertToViewportPoint: ViewportPoint } | null>(null);

  // Draw only what is on screen or nearly, and let a page go once it is well out
  // of the way: a hundred-page contract would otherwise draw a hundred canvases
  // before showing anything, and hold every one of them in memory afterwards.
  useEffect(() => {
    const holder = holderRef.current;
    if (!holder || typeof IntersectionObserver !== 'function') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => setVisible(entries.some(entry => entry.isIntersecting)),
      { rootMargin: '1500px 0px' }
    );
    observer.observe(holder);
    return () => observer.disconnect();
  }, []);

  const draw = visible || force;

  useEffect(() => {
    if (draw) return;
    setViewport(null);
    onDrawn(pageNumber, false);
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [draw, pageNumber, onDrawn]);

  useEffect(() => {
    if (!draw) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;

    (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const scale = zoom * Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
      const rendered = page.getViewport({ scale });
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      canvas.width = Math.floor(rendered.width);
      canvas.height = Math.floor(rendered.height);
      const render = page.render({ canvasContext: context, viewport: rendered });
      task = render;
      try {
        await render.promise;
      } catch {
        // A cancelled render is the normal outcome of scrolling or zooming away.
        return;
      }
      if (cancelled) return;
      setViewport(page.getViewport({ scale: zoom }));
      onDrawn(pageNumber, true);
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, zoom, draw]);

  return (
    <div
      ref={holderRef}
      data-page={pageNumber}
      data-drawn={viewport ? 'true' : 'false'}
      className="relative shrink-0 bg-white shadow-md"
      style={{ width: width * zoom, height: height * zoom }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
      {viewport && (
        <div className="absolute inset-0 cursor-text select-text" data-text-layer>
          {boxes.map(box => {
            const runText = text.slice(box.start, box.end);
            if (!runText) return null;
            // The stored y is the baseline; the line of text stands on it.
            const fontSize = (box.height || 10) * zoom;
            const [x, baseline] = viewport.convertToViewportPoint(box.x, box.y);
            return (
              <PageTextRun
                key={box.start}
                left={x}
                top={baseline - fontSize * (box.ascent ?? 0.82)}
                fontSize={fontSize}
                fontFamily={box.fontFamily || 'serif'}
                width={box.width * zoom}
                parts={splitRun(runText, box.start, marks)}
                activeId={activeId}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// The viewer
// -----------------------------------------------------------------------------

const DocumentViewer: React.FC<DocumentViewerProps> = ({
  segments,
  source,
  target,
  sourceRuns = NO_RUNS,
  targetRuns = NO_RUNS,
  settings,
  onExit,
}) => {
  const [side, setSide] = useState<DocumentSide>('target');
  const [zoom, setZoom] = useState(1);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [pdf, setPdf] = useState<PdfDocumentProxy | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const pagesRef = useRef<HTMLDivElement>(null);
  /** Pages currently on a canvas — what printing has to wait for. */
  const drawnPages = useRef<Set<number>>(new Set());
  const notePageDrawn = useCallback((pageNumber: number, drawn: boolean) => {
    if (drawn) drawnPages.current.add(pageNumber);
    else drawnPages.current.delete(pageNumber);
  }, []);

  const shown = side === 'source' ? source : target;

  // The recorded geometry only describes the text as it was imported; once the
  // panel has been edited the pages no longer match, and the typeset sheet is the
  // honest thing to show.
  const pdfSource = shown.pdf && shown.pdf.text === shown.document.text ? shown.pdf : undefined;

  const ranges = useMemo(() => segmentRanges(segments), [segments]);
  const changes = useMemo(() => changesOnSide(ranges, side), [ranges, side]);
  const marks = useMemo(() => marksOnSide(ranges, side), [ranges, side]);

  /** Which page each change is on, for jumping to one that is not drawn yet. */
  const pageOfMark = useMemo(() => {
    const pages = new Map<string, number>();
    for (const mark of marks) {
      const box = pdfSource?.boxes.find(entry => entry.end > mark.start && entry.start < mark.end);
      if (box) pages.set(mark.id, box.page);
    }
    return pages;
  }, [marks, pdfSource]);

  /** The runs of text on each page, so a page only lays out its own. */
  const boxesByPage = useMemo(() => {
    const byPage = new Map<number, PdfTextBox[]>();
    for (const box of pdfSource?.boxes ?? []) {
      const list = byPage.get(box.page);
      if (list) list.push(box);
      else byPage.set(box.page, [box]);
    }
    return byPage;
  }, [pdfSource]);

  // Load (and unload) the rendered document for whichever side is on screen.
  useEffect(() => {
    if (!pdfSource) {
      setPdf(null);
      setPdfError(null);
      return;
    }
    let cancelled = false;
    let task: { promise: Promise<unknown>; destroy: () => Promise<void> } | null = null;
    setPdfError(null);
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        if (cancelled) return;
        task = pdfjs.getDocument(documentOptions(pdfSource.bytes));
        const loaded = (await task.promise) as PdfDocumentProxy;
        if (cancelled) return;
        setPdf(loaded);
      } catch (error) {
        if (!cancelled) {
          setPdf(null);
          setPdfError(error instanceof Error ? error.message : 'PDF se nepodařilo zobrazit.');
        }
      }
    })();
    return () => {
      cancelled = true;
      setPdf(null);
      void task?.destroy().catch(() => undefined);
    };
  }, [pdfSource]);

  /**
   * Pages are only drawn while they are near the screen, which keeps a long
   * document from holding a canvas per page in memory. Paper does not scroll, so
   * printing first draws every page and waits for them — otherwise the pages that
   * happened to be off screen would come out blank.
   */
  const handlePrint = async () => {
    if (!pdfSource) {
      window.print();
      return;
    }
    setPrinting(true);
    try {
      const total = pdfSource.pages.length;
      const deadline = Date.now() + 30000;
      await new Promise<void>(resolve => {
        const check = () => {
          if (drawnPages.current.size >= total || Date.now() > deadline) resolve();
          else window.setTimeout(check, 100);
        };
        window.setTimeout(check, 100);
      });
      window.print();
    } finally {
      setPrinting(false);
    }
  };

  const goToChange = (direction: 1 | -1) => {
    if (!changes.length) return;
    let next = activeIndex + direction;
    if (next >= changes.length) next = 0;
    if (next < 0) next = changes.length - 1;
    setActiveIndex(next);

    const id = changes[next].segment.id;
    const element = document.getElementById(`view-${id}`);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    // The change is on a page far enough away that it has not been drawn. Go to
    // the page first; the mark can be reached once it is there.
    const page = pageOfMark.get(id);
    if (page === undefined) return;
    document
      .querySelector(`[data-page="${page + 1}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => {
      document.getElementById(`view-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 500);
  };

  useEffect(() => setActiveIndex(-1), [side, segments]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        goToChange(event.key === 'ArrowDown' ? 1 : -1);
      }
      if (event.key === 'Escape') onExit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const activeId = activeIndex >= 0 ? changes[activeIndex]?.segment.id ?? null : null;

  const iconButton = iconButtonClass;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-desk print:bg-white">
      {/* Toolbar */}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-card px-3 py-1.5 print:hidden">
        <span className="text-sm font-semibold text-foreground">Dokument</span>

        <Segmented
          label="Která verze"
          value={side}
          onChange={setSide}
          options={[
            ['source', `Původní: ${source.document.name}`],
            ['target', `Upravený: ${target.document.name}`],
          ]}
        />

        <div className="ml-auto flex items-center gap-1">
          <button onClick={() => goToChange(-1)} disabled={!changes.length} className={iconButton} title="Předchozí změna (Alt+↑)" aria-label="Předchozí změna">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          </button>
          <span className="min-w-[3.5rem] text-center text-xs tabular-nums text-muted-foreground">
            {changes.length ? activeIndex + 1 : 0} / {changes.length}
          </span>
          <button onClick={() => goToChange(1)} disabled={!changes.length} className={iconButton} title="Další změna (Alt+↓)" aria-label="Další změna">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>

        <div className="flex items-center rounded-md border border-border">
          <button onClick={() => setZoom(z => Math.max(MIN_ZOOM, Math.round((z - 0.1) * 10) / 10))} disabled={zoom <= MIN_ZOOM} className="h-7 rounded-l-md px-2 text-sm text-muted-foreground hover:bg-accent disabled:opacity-30" aria-label="Zmenšit">−</button>
          <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)} %</span>
          <button onClick={() => setZoom(z => Math.min(MAX_ZOOM, Math.round((z + 0.1) * 10) / 10))} disabled={zoom >= MAX_ZOOM} className="h-7 rounded-r-md px-2 text-sm text-muted-foreground hover:bg-accent disabled:opacity-30" aria-label="Zvětšit">+</button>
        </div>

        <button onClick={handlePrint} className={outlineButton} title="Vytisknout, nebo uložit jako PDF">
          Tisk a PDF
        </button>

        <button onClick={onExit} className={iconButton} title="Zpět na sloupce (Esc)" aria-label="Zpět na sloupce">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
      </div>

      {/* Pages */}
      <div className="flex-1 overflow-auto print:overflow-visible">
        <div
          ref={pagesRef}
          className="flex flex-col items-center gap-4 py-6 print:py-0 print:gap-0"
          data-viewer-pages
        >
          {pdfError && (
            <p className="px-4 py-8 text-[13px] text-del">{pdfError}</p>
          )}

          {pdf && pdfSource
            ? pdfSource.pages.map((page, index) => (
                <PdfPageView
                  key={index}
                  pdf={pdf}
                  pageNumber={index + 1}
                  width={page.width}
                  height={page.height}
                  zoom={zoom}
                  text={pdfSource.text}
                  boxes={boxesByPage.get(index) ?? []}
                  marks={marks}
                  activeId={activeId}
                  force={printing}
                  onDrawn={notePageDrawn}
                />
              ))
            : !pdfError && (
                <TypesetSheet
                  segments={segments}
                  runs={side === 'source' ? sourceRuns : targetRuns}
                  side={side}
                  zoom={zoom}
                  activeId={activeId}
                  settings={settings}
                  isPdfPending={Boolean(pdfSource)}
                />
              )}
        </div>
      </div>

      <div className="flex min-h-7 shrink-0 flex-wrap items-center justify-between gap-x-3 border-t border-border bg-card px-3 text-xs text-muted-foreground print:hidden">
        <span>
          {pdfSource
            ? `${pdfSource.pages.length} ${pdfSource.pages.length === 1 ? 'strana' : pdfSource.pages.length < 5 ? 'strany' : 'stran'}, vykresleno z PDF`
            : shown.pdf
              ? 'Text byl upraven, proto místo původních stran PDF ukazuji vysázený text'
              : 'Vysázeno z textu dokumentu'}
        </span>
        <span>
          {side === 'source' ? 'Škrtnutý text je smazaný' : 'Podtržený text je přidaný'}, tečkovaně velikost písmen
        </span>
      </div>
    </div>
  );
};

// -----------------------------------------------------------------------------
// The sheet a document without pages of its own is typeset onto
// -----------------------------------------------------------------------------

const TypesetSheet: React.FC<{
  segments: DiffSegment[];
  runs: readonly FormatRun[];
  side: DocumentSide;
  zoom: number;
  activeId: string | null;
  settings: DocumentViewerProps['settings'];
  isPdfPending: boolean;
}> = ({ segments, runs, side, zoom, activeId, settings, isPdfPending }) => {
  const pick = side === 'source' ? sourceTextOf : targetTextOf;
  let offset = 0;

  return (
    <div
      className={`shrink-0 bg-sheet shadow-md print:bg-white print:text-black print:shadow-none ${fontClass[settings.font]}`}
      style={{
        width: SHEET_WIDTH * zoom,
        minHeight: SHEET_HEIGHT * zoom,
        padding: `${76 * zoom}px ${76 * zoom}px`,
      }}
    >
      {isPdfPending && (
        <p className="mb-4 text-xs text-muted-foreground print:hidden">Vykresluji strany PDF…</p>
      )}
      <div
        className="whitespace-pre-wrap leading-relaxed text-foreground print:text-black"
        style={{ fontSize: `${settings.fontSize * zoom}px` }}
      >
        {segments.map(segment => {
          const text = pick(segment);
          if (!text) return null;
          const pieces = styledPieces(text, runs, offset);
          offset += text.length;
          if (segment.type === ChangeType.UNCHANGED) {
            return <span key={segment.id}><Formatted pieces={pieces} /></span>;
          }
          return (
            <span
              key={segment.id}
              id={`view-${segment.id}`}
              className={`${markClasses(segment.type)} rounded-sm ${
                segment.id === activeId ? 'ring-2 ring-ring' : ''
              }`}
            >
              <Formatted pieces={pieces} />
            </span>
          );
        })}
      </div>
    </div>
  );
};

export default DocumentViewer;
