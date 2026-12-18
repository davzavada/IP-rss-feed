// Realistic contract edits the move detection is judged on: the ones a reader
// would call a move, and the ones that only look like one to a naive matcher.
// Used by moves.test.ts.

export interface Case {
  name: string;
  a: string;
  b: string;
  /** Moves we expect flagged (the moved wording, roughly). */
  moves?: string[];
  /** True when nothing should be flagged as a move. */
  noMoves?: boolean;
}

const art = (n: number, title: string, body: string) => `Článek ${n}\n${title}\n${body}`;

const P1 = 'Prodávající se zavazuje odevzdat kupujícímu předmět koupě a umožnit mu nabýt k němu vlastnické právo.';
const P2 = 'Kupující se zavazuje předmět koupě převzít a zaplatit prodávajícímu kupní cenu ve výši 2 500 000 Kč.';
const P3 = 'Kupní cena je splatná do 30 dnů ode dne podpisu této smlouvy na účet prodávajícího uvedený v záhlaví.';
const P4 = 'Nebezpečí škody na předmětu koupě přechází na kupujícího okamžikem jeho převzetí.';
const P5 = 'Tato smlouva nabývá platnosti a účinnosti dnem jejího podpisu oběma smluvními stranami.';

export const corpus: Case[] = [
  {
    name: 'slovo přesunuté v rámci věty',
    a: 'Kupující zaplatí kupní cenu ihned po podpisu smlouvy.',
    b: 'Kupující ihned po podpisu smlouvy zaplatí kupní cenu.',
    noMoves: true,
  },
  {
    name: 'dvě slova prohozená',
    a: 'Kupující a prodávající prohlašují, že smlouvu uzavírají svobodně.',
    b: 'Prodávající a kupující prohlašují, že smlouvu uzavírají svobodně.',
    noMoves: true,
  },
  {
    name: 'věta přesunutá v odstavci',
    a: `${P1} ${P2} ${P3}`,
    b: `${P2} ${P1} ${P3}`,
    moves: [P1],
  },
  {
    name: 'odstavec přesunutý beze změny',
    a: [P1, P2, P3, P4, P5].join('\n'),
    b: [P1, P3, P4, P2, P5].join('\n'),
    moves: [P2],
  },
  {
    name: 'odstavec přesunutý a mírně upravený',
    a: [P1, P2, P3, P4, P5].join('\n'),
    b: [P1, P3, P4, P2.replace('2 500 000 Kč', '2 750 000 Kč').replace('převzít a ', 'řádně převzít a '), P5].join('\n'),
    moves: [P2],
  },
  {
    name: 'prohozené články s přečíslováním',
    a: [art(1, 'Předmět smlouvy', P1), art(2, 'Kupní cena', `${P2} ${P3}`), art(3, 'Přechod nebezpečí', P4)].join('\n\n'),
    b: [art(1, 'Předmět smlouvy', P1), art(2, 'Přechod nebezpečí', P4), art(3, 'Kupní cena', `${P2} ${P3}`)].join('\n\n'),
    moves: [P4],
  },
  {
    name: 'přeházené body výčtu',
    a: 'Kupující je povinen:\n(a) převzít předmět koupě v místě plnění;\n(b) zaplatit kupní cenu řádně a včas;\n(c) oznámit prodávajícímu zjištěné vady bez zbytečného odkladu;\n(d) poskytnout prodávajícímu nezbytnou součinnost.',
    b: 'Kupující je povinen:\n(a) zaplatit kupní cenu řádně a včas;\n(b) převzít předmět koupě v místě plnění;\n(c) poskytnout prodávajícímu nezbytnou součinnost;\n(d) oznámit prodávajícímu zjištěné vady bez zbytečného odkladu.',
    // Two swapped pairs. Either item of a pair can be the one shown as moved;
    // the diff keeps the longer one in place.
    moves: ['zaplatit kupní cenu řádně a včas', 'poskytnout prodávajícímu nezbytnou součinnost'],
  },
  {
    name: 'běžný přepis bez přesunu',
    a: 'Smluvní pokuta za prodlení činí 0,05 % z dlužné částky za každý den prodlení.',
    b: 'Smluvní pokuta za prodlení činí 0,1 % z dlužné částky za každý započatý den prodlení, nejvýše však 10 % kupní ceny.',
    noMoves: true,
  },
  {
    name: 'společná krátká slova na různých místech',
    a: 'Prodávající prohlašuje, že na předmětu koupě neváznou žádné dluhy a že není v insolvenci.\nKupující se s technickým stavem seznámil.',
    b: 'Prodávající prohlašuje, že na předmětu koupě neváznou žádné dluhy.\nKupující se s technickým stavem předmětu koupě a že není v insolvenci seznámil.',
    // A real move of a short clause; flag only if it clears the size threshold.
  },
  {
    name: 'běžná fráze smazaná jinde a přidaná jinde',
    a: 'Strany postupují v souladu se zákonem. Prodávající předá dokumentaci do 5 dnů.',
    b: 'Strany postupují podle této smlouvy. Prodávající předá dokumentaci do 5 dnů v souladu se zákonem.',
    noMoves: true,
  },
  {
    name: 'přepsaný odstavec vedle vloženého',
    a: [P1, P3, P5].join('\n'),
    b: [P1, 'Kupní cena bude uhrazena prostřednictvím úschovy u notáře, a to do 10 dnů od podpisu.', P5].join('\n'),
    noMoves: true,
  },
  {
    name: 'velký přesun přes několik odstavců s dalšími úpravami',
    a: [P1, P2, P3, P4, P5].join('\n\n'),
    b: [P3.replace('30 dnů', '14 dnů'), P1, P2, P4.replace('okamžikem jeho převzetí', 'podpisem předávacího protokolu'), P5].join('\n\n'),
    moves: [P3],
  },
  {
    name: 'přesunutá definice',
    a: '„Dílo“ znamená stavbu rodinného domu podle projektové dokumentace.\n„Cena“ znamená cenu díla podle článku 4.\n„Den“ znamená kalendářní den.',
    b: '„Cena“ znamená cenu díla podle článku 4.\n„Den“ znamená kalendářní den.\n„Dílo“ znamená stavbu rodinného domu podle projektové dokumentace.',
    moves: ['„Dílo“ znamená stavbu rodinného domu podle projektové dokumentace.'],
  },
  {
    name: 'opakovaný text (nejednoznačný)',
    a: 'Lhůta činí 15 dnů. Doručuje se na adresu sídla. Lhůta činí 15 dnů.',
    b: 'Doručuje se na adresu sídla. Lhůta činí 15 dnů. Lhůta činí 15 dnů.',
  },
];
