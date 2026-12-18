import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  BOLD,
  FormatRun,
  ITALIC,
  SUBSCRIPT,
  SUPERSCRIPT,
  UNDERLINE,
  collapseMatches,
  editRuns,
  normalizeRuns,
  overlayRuns,
  prepareText,
  projectRuns,
  replaceRange,
  styledPieces,
} from './richText';
import { hasFormatting, htmlToStyledText } from './htmlRich';
import { documentXmlToRich, extractDocx, parseDocxStyles } from './docxText';
import {
  buildRows,
  formatSegments,
  redlineHtml,
  redlinePlain,
  tableHtml,
  tablePlain,
} from './exportRedline';
import { generateSmartDiff } from './diffEngine';
import { ChangeType } from '../types';

/** The text each run covers, so expectations read as words rather than offsets. */
const covered = (text: string, runs: FormatRun[]) =>
  runs.map(run => [text.slice(run.start, run.end), run.style] as const);

const fromHtml = (html: string, plain: string) => covered(plain, projectRuns(htmlToStyledText(html), plain));

describe('format runs', () => {
  it('normalizes: sorts, clips, merges neighbours and drops empties', () => {
    expect(
      normalizeRuns(
        [
          { start: 5, end: 8, style: BOLD },
          { start: 0, end: 3, style: BOLD },
          { start: 3, end: 5, style: BOLD },
          { start: 9, end: 9, style: ITALIC },
          { start: 10, end: 99, style: ITALIC },
          { start: 20, end: 30, style: 0 },
        ],
        12
      )
    ).toEqual([
      { start: 0, end: 8, style: BOLD },
      { start: 10, end: 12, style: ITALIC },
    ]);
  });

  it('cuts a stretch of text into styled pieces', () => {
    const runs = [{ start: 2, end: 5, style: BOLD }];
    expect(styledPieces('abcdefg', runs)).toEqual([
      { text: 'ab', style: 0 },
      { text: 'cde', style: BOLD },
      { text: 'fg', style: 0 },
    ]);
    // A stretch that starts in the middle of the document.
    expect(styledPieces('defg', runs, 3)).toEqual([
      { text: 'de', style: BOLD },
      { text: 'fg', style: 0 },
    ]);
  });

  it('keeps formatting in place when text is typed before, inside and after it', () => {
    const runs = [{ start: 4, end: 8, style: BOLD }];
    expect(replaceRange(runs, 0, 0, 2)).toEqual([{ start: 6, end: 10, style: BOLD }]);
    expect(replaceRange(runs, 6, 6, 3)).toEqual([{ start: 4, end: 11, style: BOLD }]);
    expect(replaceRange(runs, 9, 9, 3)).toEqual([{ start: 4, end: 8, style: BOLD }]);
  });

  it('drops the formatting of deleted text and keeps the rest', () => {
    const runs = [{ start: 4, end: 8, style: BOLD }];
    expect(replaceRange(runs, 2, 6, 0)).toEqual([{ start: 2, end: 4, style: BOLD }]);
    expect(replaceRange(runs, 6, 12, 1)).toEqual([{ start: 4, end: 6, style: BOLD }]);
    expect(replaceRange(runs, 0, 20, 5)).toEqual([]);
  });

  it('follows an edit described only by the text before and after', () => {
    const before = 'Smluvní strany se dohodly.';
    const runs = [{ start: 8, end: 14, style: BOLD }]; // "strany"
    const after = (text: string) => covered(text, editRuns(runs, before, text));
    expect(after('Smluvní strany se dnes dohodly.')).toEqual([['strany', BOLD]]);
    expect(after('Obě smluvní strany se dohodly.')).toEqual([['strany', BOLD]]);
    expect(after('Smluvní stRANy se dohodly.')).toEqual([['stRANy', BOLD]]);
    expect(after('Smluvní  se dohodly.')).toEqual([]);
  });

  it('lays pasted formatting over what was there', () => {
    const runs = [{ start: 0, end: 10, style: ITALIC }];
    expect(overlayRuns(runs, [{ start: 1, end: 3, style: BOLD }], 4, 8)).toEqual([
      { start: 0, end: 4, style: ITALIC },
      { start: 5, end: 7, style: BOLD },
      { start: 8, end: 10, style: ITALIC },
    ]);
  });

  it('moves formatting along when line breaks and spaces are merged', () => {
    const text = 'první\n\ndruhý   třetí';
    const runs = [
      { start: 7, end: 12, style: BOLD }, // "druhý"
      { start: 15, end: 20, style: ITALIC }, // "třetí"
    ];
    const prepared = prepareText(text, runs, { removeLineBreaks: true, removeExtraSpaces: true });
    expect(prepared.text).toBe('první druhý třetí');
    expect(covered(prepared.text, prepared.runs)).toEqual([
      ['druhý', BOLD],
      ['třetí', ITALIC],
    ]);
  });

  it('keeps a run that ends inside merged whitespace', () => {
    const { text, runs } = collapseMatches('a  \n b', [{ start: 0, end: 2, style: UNDERLINE }], /\s{2,}/g);
    expect(text).toBe('a b');
    expect(covered(text, runs)).toEqual([['a ', UNDERLINE]]);
  });
});

describe('formatting from clipboard HTML', () => {
  it('reads tags and inline styles', () => {
    expect(
      fromHtml(
        '<p>Prodávající <b>prodává</b> a <span style="font-style:italic">kupující</span> <u>kupuje</u>.</p>',
        'Prodávající prodává a kupující kupuje.'
      )
    ).toEqual([
      ['prodává', BOLD],
      ['kupující', ITALIC],
      ['kupuje', UNDERLINE],
    ]);
  });

  it('combines nested formats and reads superscript and subscript', () => {
    expect(
      fromHtml('<p><strong><em>obojí</em></strong> m<sup>2</sup> H<sub>2</sub>O</p>', 'obojí m2 H2O')
    ).toEqual([
      ['obojí', BOLD | ITALIC],
      ['2', SUPERSCRIPT],
      ['2', SUBSCRIPT],
    ]);
  });

  it('lets an inline style switch off what a tag switches on (Google Docs)', () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
      '<span style="font-weight:400;">Běžný </span><span style="font-weight:700;">tučný</span></b>';
    expect(fromHtml(html, 'Běžný tučný')).toEqual([['tučný', BOLD]]);
  });

  it('follows the classes of the fragment own style sheet (Word)', () => {
    const html =
      '<html><head><style><!--\n /* Style Definitions */\n h1 {font-weight:bold;}\n' +
      'p.Vyrazne, span.Znak {font-weight:bold; font-style:italic;}\n' +
      '@page WordSection1 {size:595.3pt 841.9pt;}\n--></style></head><body>' +
      '<p class=MsoNormal>Úvod</p><p class=Vyrazne>Důležité <span style=\'font-style:normal\'>ustanovení</span></p>' +
      '<p class=MsoNormal>a <span class=Znak>znak</span></p></body></html>';
    expect(fromHtml(html, 'Úvod\r\nDůležité ustanovení\r\na znak')).toEqual([
      ['Důležité', BOLD | ITALIC],
      [' ustanovení', BOLD],
      ['znak', BOLD | ITALIC],
    ]);
  });

  it('lines up with plain text that is spaced and numbered differently', () => {
    const html =
      '<p style="mso-list:l0 level1 lfo1"><![if !supportLists]><span style="mso-list:Ignore">1.' +
      '<span style="font:7.0pt Times">&nbsp;&nbsp;&nbsp;</span></span><![endif]>Kupní <b>cena</b></p>' +
      '<p><i>Splatnost</i>&nbsp;ceny</p>';
    expect(fromHtml(html, '1.\tKupní cena\r\nSplatnost ceny')).toEqual([
      ['cena', BOLD],
      ['Splatnost', ITALIC],
    ]);
  });

  it('keeps formatting across the spaces of a phrase but not across a line break', () => {
    expect(fromHtml('<p><b>první řádek</b></p><p><b>druhý</b></p>', 'první řádek\ndruhý')).toEqual([
      ['první řádek', BOLD],
      ['druhý', BOLD],
    ]);
  });

  it('skips over text the plain version does not have, and the other way round', () => {
    const html = '<p>Začátek <span style="display:none">skryté</span><b>tučně</b> vložka navíc <i>konec</i></p>';
    expect(fromHtml(html, 'Začátek tučně a něco jiného konec')).toEqual([
      ['tučně', BOLD],
      ['konec', ITALIC],
    ]);
  });

  it('ignores scripts, the head and unknown markup', () => {
    const html =
      '<head><title>Titulek</title></head><script>var b = "<b>ne</b>";</script>' +
      '<o:p></o:p><p>Text <b>tučný</b><br>dál</p>';
    const chunks = htmlToStyledText(html);
    expect(chunks.map(chunk => chunk.text).join('')).toBe('Text tučnýdál');
    expect(hasFormatting(chunks)).toBe(true);
    expect(hasFormatting(htmlToStyledText('<p>Jen text</p>'))).toBe(false);
  });

  it('does not leak the formatting of an unclosed paragraph into the next', () => {
    expect(fromHtml('<p style="font-weight:bold">První<p>Druhý', 'První\nDruhý')).toEqual([['První', BOLD]]);
  });

  it('returns nothing when the two texts have nothing in common', () => {
    expect(projectRuns(htmlToStyledText('<b>úplně jiný text</b>'), 'zcela odlišná slova')).toEqual([]);
  });
});

// --- .docx ------------------------------------------------------------------

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const body = (xml: string) => `<w:document ${W}><w:body>${xml}</w:body></w:document>`;
const run = (text: string, properties = '') =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('formatting from a .docx', () => {
  it('reads bold, italic, underline, superscript and subscript off the runs', () => {
    const rich = documentXmlToRich(
      body(
        `<w:p>${run('Běžný ')}${run('tučný', '<w:b/>')}${run(' ')}${run('kurzíva', '<w:i w:val="true"/>')}` +
          `${run(' ')}${run('podtržený', '<w:u w:val="single"/>')}${run(' m')}` +
          `${run('2', '<w:vertAlign w:val="superscript"/>')}${run(' H')}${run('2', '<w:vertAlign w:val="subscript"/>')}</w:p>`
      )
    );
    expect(rich.text).toBe('Běžný tučný kurzíva podtržený m2 H2');
    expect(covered(rich.text, rich.runs)).toEqual([
      ['tučný', BOLD],
      ['kurzíva', ITALIC],
      ['podtržený', UNDERLINE],
      ['2', SUPERSCRIPT],
      ['2', SUBSCRIPT],
    ]);
  });

  it('honours switched-off toggles and an underline of "none"', () => {
    const rich = documentXmlToRich(
      body(`<w:p>${run('a', '<w:b w:val="0"/><w:i w:val="false"/><w:u w:val="none"/>')}${run('b', '<w:b w:val="1"/>')}</w:p>`)
    );
    expect(covered(rich.text, rich.runs)).toEqual([['b', BOLD]]);
  });

  it('ignores the formatting of the paragraph mark, tab stops and tracked former formatting', () => {
    const rich = documentXmlToRich(
      body(
        '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:rPr><w:b/></w:rPr></w:pPr>' +
          `${run('prostý')}` +
          '<w:r><w:rPr><w:i/><w:rPrChange w:id="1"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr><w:t> kurzíva</w:t></w:r></w:p>'
      )
    );
    expect(rich.text).toBe('prostý kurzíva');
    expect(covered(rich.text, rich.runs)).toEqual([[' kurzíva', ITALIC]]);
  });

  it('resolves paragraph and character styles, including what they are based on', () => {
    const styles = parseDocxStyles(
      `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>` +
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Nadpis"><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Podnadpis"><w:basedOn w:val="Nadpis"/><w:rPr><w:i/></w:rPr></w:style>' +
        '<w:style w:type="character" w:styleId="Zdurazneni"><w:rPr><w:i/></w:rPr></w:style>' +
        '<w:style w:type="table" w:styleId="Tabulka"><w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style>' +
        '</w:styles>'
    );
    expect(styles.byId.get('Podnadpis')).toBe(BOLD | ITALIC);
    expect(styles.byId.get('Tabulka')).toBe(0);

    const rich = documentXmlToRich(
      body(
        `<w:p><w:pPr><w:pStyle w:val="Nadpis"/></w:pPr>${run('Článek I')}${run(' netučně', '<w:b w:val="0"/>')}</w:p>` +
          `<w:p>${run('Text ')}${run('důraz', '<w:rStyle w:val="Zdurazneni"/>')}</w:p>`
      ),
      styles
    );
    expect(rich.text).toBe('Článek I netučně\nText důraz');
    expect(covered(rich.text, rich.runs)).toEqual([
      ['Článek I', BOLD],
      ['důraz', ITALIC],
    ]);
  });

  it('reads the styles out of a real archive', () => {
    const archive = zipSync({
      'word/document.xml': strToU8(
        body(`<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr>${run('Nadpis')}</w:p><w:p>${run('Text')}</w:p>`)
      ),
      'word/styles.xml': strToU8(
        `<w:styles ${W}><w:style w:type="paragraph" w:styleId="H"><w:rPr><w:b/></w:rPr></w:style></w:styles>`
      ),
    });
    const rich = extractDocx(archive.buffer as ArrayBuffer);
    expect(rich.text).toBe('Nadpis\nText');
    expect(covered(rich.text, rich.runs)).toEqual([['Nadpis', BOLD]]);
  });
});

// --- export -----------------------------------------------------------------

const compare = (source: string, target: string, sourceRuns: FormatRun[] = [], targetRuns: FormatRun[] = []) => {
  const segments = generateSmartDiff(source, target);
  const a = { text: source, runs: sourceRuns };
  const b = { text: target, runs: targetRuns };
  return { segments, a, b, rows: buildRows(segments, a, b) };
};

const textOf = (pieces: { text: string }[]) => pieces.map(piece => piece.text).join('');

describe('redline by paragraph', () => {
  it('makes one row per paragraph and keeps the three columns in step', () => {
    const { rows } = compare(
      'Článek 1\nProdávající prodává byt.\nZávěr.',
      'Článek 1\nProdávající prodává dům.\nZávěr.'
    );
    expect(rows.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['Článek 1', 'Článek 1'],
      ['Prodávající prodává byt.', 'Prodávající prodává dům.'],
      ['Závěr.', 'Závěr.'],
    ]);
    expect(rows[1].redline.map(piece => piece.type)).toContain(ChangeType.ADDED);
    expect(rows[1].redline.map(piece => piece.type)).toContain(ChangeType.REMOVED);
    expect(rows[0].redline.every(piece => piece.type === ChangeType.UNCHANGED)).toBe(true);
  });

  it('gives an added paragraph an empty source cell and a removed one an empty target cell', () => {
    const added = compare('První.\nTřetí.', 'První.\nDruhý odstavec je nový.\nTřetí.').rows;
    expect(added.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['První.', 'První.'],
      ['', 'Druhý odstavec je nový.'],
      ['Třetí.', 'Třetí.'],
    ]);

    const removed = compare('První.\nDruhý odstavec zmizí.\nTřetí.', 'První.\nTřetí.').rows;
    expect(removed.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['První.', 'První.'],
      ['Druhý odstavec zmizí.', ''],
      ['Třetí.', 'Třetí.'],
    ]);
  });

  it('rebuilds both documents from the rows whatever changed', () => {
    const source = 'Jedna dva.\n\nTři čtyři pět.\nŠest.\nSedm osm';
    const target = 'Jedna DVA.\nNový řádek.\n\nTři pět.\nŠest a sedm osm\nDevět.';
    const { rows } = compare(source, target);
    const squeezed = (text: string) => text.replace(/\s/g, '');
    expect(squeezed(rows.map(row => textOf(row.target)).join(''))).toBe(squeezed(target));
    expect(squeezed(rows.map(row => textOf(row.source)).join(''))).toBe(squeezed(source));
    expect(squeezed(rows.map(row => textOf(row.redline.filter(p => p.type !== ChangeType.REMOVED))).join(''))).toBe(
      squeezed(target)
    );
  });

  it('gives an added paragraph its own row wherever the comparison puts the full stop', () => {
    const { rows } = compare(
      'Prodávající předá byt bez vad.\nSmlouva se řídí českým právem.',
      'Prodávající předá byt bez vad a nedodělků.\nNový odstavec o smluvní pokutě.\nSmlouva se řídí českým právem.'
    );
    expect(rows.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['Prodávající předá byt bez vad.', 'Prodávající předá byt bez vad a nedodělků.'],
      ['', 'Nový odstavec o smluvní pokutě.'],
      ['Smlouva se řídí českým právem.', 'Smlouva se řídí českým právem.'],
    ]);
  });

  it('gives a removed paragraph its own row the same way', () => {
    const { rows } = compare(
      '(a) první bod;\n(b) druhý bod;\n(c) třetí bod.',
      '(a) první bod;\n(c) třetí bod.'
    );
    expect(rows.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['(a) první bod;', '(a) první bod;'],
      ['(b) druhý bod;', ''],
      ['(c) třetí bod.', '(c) třetí bod.'],
    ]);
  });

  it('keeps merged paragraphs in one row instead of cutting the new one in two', () => {
    const { rows, a, b } = compare('Úvod.\nCena je sto korun\na je splatná ihned.\nZávěr.', 'Úvod.\nCena je sto korun a je splatná ihned.\nZávěr.');
    expect(rows.map(row => [textOf(row.source), textOf(row.target)])).toEqual([
      ['Úvod.', 'Úvod.'],
      ['Cena je sto korun\na je splatná ihned.', 'Cena je sto korun a je splatná ihned.'],
      ['Závěr.', 'Závěr.'],
    ]);
    const html = tableHtml(rows, a, b, { sourceName: 'A', targetName: 'B', perParagraph: true });
    expect(html.match(/<tr>/g)).toHaveLength(4);
    // The source cell of the merged row holds its two paragraphs.
    expect(html).toContain('<p style="margin:0">Cena je sto korun</p><p style="margin:0">a je splatná ihned.</p>');
  });

  it('keeps a split paragraph in one row as well', () => {
    const { rows } = compare('Cena je sto korun a je splatná ihned.', 'Cena je sto korun.\nJe splatná ihned.');
    expect(rows).toHaveLength(1);
    expect(textOf(rows[0].target)).toBe('Cena je sto korun.\nJe splatná ihned.');
    // Copied on its own, the redline still breaks where the new text does.
    expect(redlineHtml(rows).match(/<p /g)).toHaveLength(2);
    expect(redlinePlain(rows).split('\n')).toHaveLength(2);
  });

  it('writes real paragraphs into the copied redline', () => {
    const { rows } = compare('První odstavec.\n\nDruhý odstavec.', 'První odstavec.\n\nDruhý, delší odstavec.');
    const html = redlineHtml(rows);
    expect(html.match(/<p /g)).toHaveLength(3);
    expect(html).toContain('<p style="margin:0">První odstavec.</p>');
    // The blank line between them survives as an empty paragraph.
    expect(html).toContain('<p style="margin:0">&nbsp;</p>');
    expect(html).not.toContain('pre-wrap');
    expect(redlinePlain(rows).split('\n')).toHaveLength(3);
  });

  it('keeps tabs and repeated spaces in a form a word processor does not collapse', () => {
    const html = redlineHtml(compare('a\tb  c', 'a\tb  c').rows);
    expect(html).toContain('mso-tab-count:1');
    expect(html).toContain('b &nbsp;c');
  });

  it('exports a table with a row per paragraph, skipping blank ones', () => {
    const { rows, a, b } = compare('Nadpis\n\nText smlouvy.', 'Nadpis\n\nText dohody.');
    const options = { sourceName: 'v1 <a>', targetName: 'v2', perParagraph: true };
    const html = tableHtml(rows, a, b, options);
    expect(html.match(/<tr>/g)).toHaveLength(3); // header + two paragraphs
    expect(html).toContain('v1 &lt;a&gt;');
    expect(html).toContain('color:#ef4444;text-decoration:line-through');
    expect(html).toContain('color:#3b82f6;text-decoration:underline');

    const plain = tablePlain(rows, a, b, options).split('\n');
    expect(plain).toHaveLength(3);
    expect(plain[0]).toBe('v1 <a>\tv2\tRedline');
    expect(plain[1]).toBe('Nadpis\tNadpis\tNadpis');
    expect(plain[2].split('\t').slice(0, 2)).toEqual(['Text smlouvy.', 'Text dohody.']);
    expect(plain[2]).toMatch(/\[-smlouvy-\]/);
    expect(plain[2]).toMatch(/\[\+dohody\+\]/);
  });

  it('can still put everything in a single row, paragraphs inside the cells', () => {
    const { rows, a, b } = compare('Jedna.\nDvě.', 'Jedna.\nTři.');
    const options = { sourceName: 'A', targetName: 'B', perParagraph: false };
    const html = tableHtml(rows, a, b, options);
    expect(html.match(/<tr>/g)).toHaveLength(2);
    expect(html.match(/<p /g)).toHaveLength(6);
    const plain = tablePlain(rows, a, b, options);
    expect(plain.split('\n')[1].startsWith('"Jedna.')).toBe(true);
  });
});

describe('formatting in the redline', () => {
  it('formats struck-out text as in the source and the rest as in the target', () => {
    const source = 'Cena je vysoká.';
    const target = 'Cena je nízká.';
    const { segments } = compare(source, target);
    const formatted = formatSegments(
      segments,
      [{ start: 8, end: 14, style: BOLD }], // "vysoká"
      [{ start: 0, end: 4, style: ITALIC }, { start: 8, end: 13, style: UNDERLINE }] // "Cena", "nízká"
    );
    const styleOf = (type: ChangeType) =>
      formatted.find(entry => entry.segment.type === type)!.pieces.map(piece => piece.style);
    expect(styleOf(ChangeType.REMOVED)).toEqual([BOLD]);
    expect(styleOf(ChangeType.ADDED)).toEqual([UNDERLINE]);
    expect(formatted[0].pieces[0]).toEqual({ text: 'Cena', style: ITALIC });
    // Nothing is lost or duplicated by the cutting.
    expect(formatted.map(entry => textOf(entry.pieces)).join('')).toBe(segments.map(s => s.text).join(''));
  });

  it('writes formatting into the export and leaves it out when there is none', () => {
    const source = 'Smluvní pokuta činí 5 %.';
    const target = 'Smluvní pokuta činí 10 %.';
    const bold = [{ start: 0, end: 14, style: BOLD }];
    const withFormatting = compare(source, target, bold, bold);
    expect(redlineHtml(withFormatting.rows)).toContain('<b>Smluvní pokuta</b>');
    expect(tableHtml(withFormatting.rows, withFormatting.a, withFormatting.b, {
      sourceName: 'A',
      targetName: 'B',
      perParagraph: true,
    }).match(/<b>Smluvní pokuta<\/b>/g)).toHaveLength(3);

    const without = compare(source, target);
    expect(redlineHtml(without.rows)).not.toContain('<b>');
  });

  it('nests formatting inside the mark of a change', () => {
    const { rows } = compare('a', 'a nový', [], [{ start: 2, end: 6, style: BOLD | ITALIC }]);
    expect(redlineHtml(rows)).toMatch(/<span style="color:#3b82f6;text-decoration:underline">.*<i><b>nový<\/b><\/i><\/span>/);
  });
});
