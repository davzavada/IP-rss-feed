/* Kalkulačka lhůt – výpočet a přehled předpisů. Bez DOM, ať jde testovat
   v Node (tests/test_lhuty.js); stránku kreslí app.js.

   Pravidla počítání jsou ve všech předpisech stejná: den rozhodné skutečnosti
   se nepočítá, lhůta podle týdnů, měsíců a let končí dnem stejného označení
   (není-li v měsíci, jeho posledním dnem) a konec, který padne na sobotu,
   neděli nebo svátek, se posouvá na nejbližší pracovní den. Předpisy se liší
   jen paragrafem, typickými lhůtami a tím, jak se lhůta zachová.

   Znění předpisů a lhůt v předvolbách je opsané z e-Sbírky (stav
   k 18. 12. 2026). Při novele je potřeba projít PREDPISY a svatkyRoku(). */

(function (root) {
"use strict";

/* ---------- Dny ---------- */
// Den je řetězec RRRR-MM-DD; počítá se v UTC, ať do toho nemluví letní čas.

function zIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  // 2026-02-31 by Date tiše převedl na březen.
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null;
}

function naIso(d) {
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0")
    + "-" + String(d.getUTCDate()).padStart(2, "0");
}

// Den, jak ho píše člověk: „18. 12. 2026", „18.12.2026", „18/12/2026",
// „18-12-2026", „18 12 2026", „18,12,2026" (číselná klávesnice telefonu někdy
// tečku nemá), „18122026" nebo ISO „2026-12-18". Rok vždy čtyřmi číslicemi –
// jinak by se při psaní „1. 1. 20…" na chvíli počítalo s rokem 20. Vrací ISO,
// nebo null.
function ctiDatum(text) {
  const t = String(text || "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) m = [null, m[3], m[2], m[1]];
  else m = /^(\d{1,2})\s*[.,\/\- ]\s*(\d{1,2})\s*[.,\/\- ]\s*(\d{4})$/.exec(t) || /^(\d{2})(\d{2})(\d{4})$/.exec(t);
  if (!m) return null;
  const iso = m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  return zIso(iso) ? iso : null;
}

// „18. 12. 2026"
function pisDatum(iso) {
  const d = zIso(iso);
  return d.getUTCDate() + ". " + (d.getUTCMonth() + 1) + ". " + d.getUTCFullYear();
}

function pridejDny(iso, n) {
  const d = zIso(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return naIso(d);
}

function denTydne(iso) {
  return zIso(iso).getUTCDay();   // 0 = neděle
}

function dniMezi(od, do_) {
  return Math.round((zIso(do_) - zIso(od)) / 86400000);
}

function dniVMesici(rok, mesic) {   // mesic 0–11
  return new Date(Date.UTC(rok, mesic + 1, 0)).getUTCDate();
}

/* ---------- Svátky ---------- */
// Velikonoční neděle (gregoriánský výpočet, Meeus/Jones/Butcher).
function velikonocniNedele(rok) {
  const a = rok % 19, b = Math.floor(rok / 100), c = rok % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mesic = Math.floor((h + l - 7 * m + 114) / 31);
  const den = ((h + l - 7 * m + 114) % 31) + 1;
  return rok + "-" + String(mesic).padStart(2, "0") + "-" + String(den).padStart(2, "0");
}

// Státní a ostatní svátky podle § 1 a 2 zákona č. 245/2000 Sb. Dny se od roku
// 2001 neměnily, jen Velký pátek je svátkem až od roku 2016 (novela účinná
// 21. 12. 2015). Starší roky kalkulačka nepočítá (MIN_DEN).
const PEVNE_SVATKY = [
  ["01-01", "Nový rok"],
  ["05-01", "Svátek práce"],
  ["05-08", "Den vítězství"],
  ["07-05", "Den slovanských věrozvěstů Cyrila a Metoděje"],
  ["07-06", "Den upálení mistra Jana Husa"],
  ["09-28", "Den české státnosti"],
  ["10-28", "Den vzniku samostatného československého státu"],
  ["11-17", "Den boje za svobodu a demokracii"],
  ["12-24", "Štědrý den"],
  ["12-25", "1. svátek vánoční"],
  ["12-26", "2. svátek vánoční"]
];
const VELKY_PATEK_OD = 2016;
const MIN_DEN = "2001-01-01";
const MAX_DEN = "2100-12-31";

const svatkyCache = {};
function svatkyRoku(rok) {
  if (svatkyCache[rok]) return svatkyCache[rok];
  const s = {};
  PEVNE_SVATKY.forEach(([den, nazev]) => { s[rok + "-" + den] = nazev; });
  const nedele = velikonocniNedele(rok);
  if (rok >= VELKY_PATEK_OD) s[pridejDny(nedele, -2)] = "Velký pátek";
  s[pridejDny(nedele, 1)] = "Velikonoční pondělí";
  svatkyCache[rok] = s;
  return s;
}

function svatek(iso) {
  return svatkyRoku(+iso.slice(0, 4))[iso] || null;
}

// Proč den není pracovní: "sobota", "neděle", název svátku, nebo null.
// Svátek má přednost – sobota 26. 12. je v rozpisu „2. svátek vánoční".
function nepracovni(iso) {
  const s = svatek(iso);
  if (s) return s;
  const dt = denTydne(iso);
  return dt === 6 ? "sobota" : dt === 0 ? "neděle" : null;
}

/* ---------- Výpočet ---------- */
const JEDNOTKY = ["dny", "pracovni", "tydny", "mesice", "roky"];
const MAX_POCET = { dny: 3660, pracovni: 2600, tydny: 520, mesice: 240, roky: 30 };

// Den stejného označení o `mesicu` měsíců později; chybí-li v cílovém měsíci
// (31. → únor), je to jeho poslední den. `chybi` říká, že se zkracovalo.
function pridejMesice(iso, mesicu) {
  const d = zIso(iso);
  const cil = d.getUTCFullYear() * 12 + d.getUTCMonth() + mesicu;
  const rok = Math.floor(cil / 12), mesic = cil % 12;
  const posledni = dniVMesici(rok, mesic);
  const den = Math.min(d.getUTCDate(), posledni);
  return {
    den: rok + "-" + String(mesic + 1).padStart(2, "0") + "-" + String(den).padStart(2, "0"),
    chybi: d.getUTCDate() > posledni
  };
}

/* Konec lhůty. `start` = den rozhodné skutečnosti (do lhůty se nepočítá),
   `pocet` a `jednotka` = délka. Vrací
     prvni     první den běhu lhůty (den po rozhodné skutečnosti)
     nominalni den, na který konec vychází před posunem
     chybi     true, když den stejného označení v měsíci není (konec měsíce)
     preskoceno dny mezi nominálním a skutečným koncem: [{ den, duvod }]
     konec     poslední den lhůty
   nebo { chyba } s textem pro uživatele. */
function spocitej(start, pocet, jednotka) {
  if (!zIso(start)) return { chyba: "Vyplňte den rozhodné skutečnosti." };
  if (start < MIN_DEN || start > MAX_DEN) {
    return { chyba: "Kalkulačka počítá se svátky podle zákona č. 245/2000 Sb., proto jen od roku 2001." };
  }
  if (JEDNOTKY.indexOf(jednotka) < 0) return { chyba: "Neznámá jednotka lhůty." };
  if (!Number.isInteger(pocet) || pocet < 1) return { chyba: "Vyplňte délku lhůty (celé číslo od 1)." };
  if (pocet > MAX_POCET[jednotka]) return { chyba: "Tak dlouhou lhůtu kalkulačka nepočítá." };

  const prvni = pridejDny(start, 1);
  let nominalni, chybi = false;
  if (jednotka === "dny") nominalni = pridejDny(start, pocet);
  else if (jednotka === "tydny") nominalni = pridejDny(start, 7 * pocet);
  else if (jednotka === "mesice" || jednotka === "roky") {
    const r = pridejMesice(start, jednotka === "roky" ? 12 * pocet : pocet);
    nominalni = r.den;
    chybi = r.chybi;
  } else {
    // Pracovní dny: počítají se jen pracovní dny po dni rozhodné skutečnosti,
    // konec je tedy pracovní den a neposouvá se.
    let den = start, zbyva = pocet;
    while (zbyva > 0) {
      den = pridejDny(den, 1);
      if (!nepracovni(den)) zbyva--;
    }
    nominalni = den;
  }

  const preskoceno = [];
  let konec = nominalni;
  for (let duvod = nepracovni(konec); duvod; duvod = nepracovni(konec)) {
    preskoceno.push({ den: konec, duvod });
    konec = pridejDny(konec, 1);
  }
  return { prvni, nominalni, chybi, preskoceno, konec };
}

/* ---------- Předpisy ---------- */
// pravidla: jak se podle předpisu počítá (věta + odstavec, ze kterého je).
// predvolby: typické lhůty – název, délka, od čeho běží a ustanovení.
//   pm = jak se opravný prostředek jmenuje ve větě o právní moci („nepodá-li
//   nikdo odvolání"). Jen tam, kde marným uplynutím lhůty nastává právní moc
//   (§ 159 OSŘ, § 73 a § 150 odst. 3 správního řádu, § 139, § 140 a § 314g
//   odst. 2 trestního řádu, § 103 odst. 1 daňového řádu).
const ESB = "https://www.e-sbirka.cz/sb/";

const PREDPISY = [
  {
    id: "osr", zkratka: "OSŘ", nazev: "Občanský soudní řád", par: "§ 57",
    odkaz: ESB + "1963/99#par_57",
    pravidla: [
      ["Den, kdy došlo ke skutečnosti určující počátek lhůty, se do lhůty nezapočítává.", "odst. 1"],
      ["Lhůta podle týdnů, měsíců nebo let končí dnem, který se označením shoduje se dnem rozhodné skutečnosti. Není-li v měsíci, končí posledním dnem měsíce.", "odst. 2"],
      ["Připadne-li konec lhůty na sobotu, neděli nebo svátek, je posledním dnem nejblíže následující pracovní den.", "odst. 2"],
      ["Lhůta je zachována, je-li posledního dne učiněn úkon u soudu nebo podání odevzdáno orgánu, který má povinnost je doručit.", "odst. 3"]
    ],
    predvolby: [
      { nazev: "Odvolání", pocet: 15, jednotka: "dny", od: "od doručení písemného vyhotovení rozhodnutí", par: "§ 204 odst. 1 OSŘ", pm: "odvolání" },
      { nazev: "Odpor proti platebnímu rozkazu", pocet: 15, jednotka: "dny", od: "od doručení platebního rozkazu", par: "§ 172 odst. 1 OSŘ" },
      { nazev: "Dovolání", pocet: 2, jednotka: "mesice", od: "od doručení rozhodnutí odvolacího soudu", par: "§ 240 odst. 1 OSŘ" },
      { nazev: "Žaloba pro zmatečnost", pocet: 3, jednotka: "mesice", od: "od doručení napadeného rozhodnutí, není-li stanoveno jinak", par: "§ 234 odst. 1 OSŘ" },
      { nazev: "Ústavní stížnost", pocet: 2, jednotka: "mesice", od: "od doručení rozhodnutí o posledním procesním prostředku k ochraně práva", par: "§ 72 odst. 3 zákona o Ústavním soudu; OSŘ se použije přiměřeně podle § 63" }
    ]
  },
  {
    id: "srs", zkratka: "SŘS", nazev: "Soudní řád správní", par: "§ 40",
    odkaz: ESB + "2002/150#par_40",
    pravidla: [
      ["Lhůta počíná běžet počátkem dne následujícího poté, kdy došlo ke skutečnosti určující její počátek.", "odst. 1"],
      ["Lhůta podle týdnů, měsíců nebo roků končí uplynutím dne, který se označením shoduje s dnem, který určil počátek lhůty. Není-li v měsíci, končí posledním dnem měsíce.", "odst. 2"],
      ["Připadne-li poslední den lhůty na sobotu, neděli nebo svátek, je posledním dnem nejblíže následující pracovní den.", "odst. 3"],
      ["Lhůta je zachována, bylo-li podání v poslední den lhůty předáno soudu, zasláno mu poštou nebo předáno orgánu, který má povinnost je doručit.", "odst. 4"]
    ],
    predvolby: [
      { nazev: "Žaloba proti rozhodnutí", pocet: 2, jednotka: "mesice", od: "poté, kdy bylo rozhodnutí žalobci oznámeno, nestanoví-li zvláštní zákon lhůtu jinou", par: "§ 72 odst. 1 SŘS" },
      { nazev: "Kasační stížnost", pocet: 2, jednotka: "tydny", od: "po doručení rozhodnutí", par: "§ 106 odst. 2 SŘS" },
      { nazev: "Žaloba proti zásahu", pocet: 2, jednotka: "mesice", od: "ode dne, kdy se žalobce dozvěděl o nezákonném zásahu, nejpozději do dvou let od zásahu", par: "§ 84 odst. 1 SŘS" }
    ]
  },
  {
    id: "sr", zkratka: "SŘ", nazev: "Správní řád", par: "§ 40",
    odkaz: ESB + "2004/500#par_40",
    pravidla: [
      ["Den, kdy došlo ke skutečnosti určující počátek lhůty, se do lhůty nezapočítává.", "odst. 1 písm. a)"],
      ["Lhůta podle týdnů, měsíců nebo let končí dnem, který se označením shoduje se dnem rozhodné skutečnosti. Není-li v měsíci, končí posledním dnem měsíce.", "odst. 1 písm. b)"],
      ["Připadne-li konec lhůty na sobotu, neděli nebo svátek, je posledním dnem nejbližší příští pracovní den.", "odst. 1 písm. c)"],
      ["Lhůta je zachována, je-li posledního dne učiněno podání u příslušného správního orgánu nebo podána poštovní zásilka, která je mu adresována.", "odst. 1 písm. d)"]
    ],
    predvolby: [
      { nazev: "Odvolání", pocet: 15, jednotka: "dny", od: "ode dne oznámení rozhodnutí, pokud zvláštní zákon nestanoví jinak", par: "§ 83 odst. 1 správního řádu", pm: "odvolání" },
      { nazev: "Odpor proti příkazu", pocet: 8, jednotka: "dny", od: "ode dne oznámení příkazu", par: "§ 150 odst. 3 správního řádu", pm: "odpor" },
      { nazev: "Rozklad u ÚPV (známky)", pocet: 1, jednotka: "mesice", od: "ode dne doručení rozhodnutí Úřadu", par: "§ 42 odst. 1 zákona o ochranných známkách; správní řád platí podle § 45 odst. 1", pm: "rozklad" },
      { nazev: "Námitky proti přihlášce známky", pocet: 3, jednotka: "mesice", od: "od zveřejnění přihlášky", par: "§ 25 odst. 1 zákona o ochranných známkách; správní řád platí podle § 45 odst. 1" }
    ]
  },
  {
    id: "tr", zkratka: "TŘ", nazev: "Trestní řád", par: "§ 60",
    odkaz: ESB + "1961/141#par_60",
    pravidla: [
      ["Do lhůty určené podle dní se nezapočítává den, kdy se stala událost určující počátek lhůty.", "odst. 1"],
      ["Lhůta podle týdnů, měsíců nebo let končí dnem, který jménem nebo číselným označením odpovídá dni události. Chybí-li v posledním měsíci lhůty, končí jeho posledním dnem.", "odst. 2"],
      ["Připadne-li konec lhůty na den pracovního klidu nebo pracovního volna, je posledním dnem nejbližší příští pracovní den.", "odst. 3"],
      ["Lhůta je zachována i tehdy, bylo-li podání ve lhůtě podáno jako poštovní zásilka adresovaná orgánu, u něhož má být podáno nebo který má ve věci rozhodnout.", "odst. 4"]
    ],
    predvolby: [
      { nazev: "Odvolání", pocet: 8, jednotka: "dny", od: "od doručení opisu rozsudku", par: "§ 248 odst. 1 trestního řádu", pm: "odvolání" },
      { nazev: "Stížnost", pocet: 3, jednotka: "dny", od: "od oznámení usnesení", par: "§ 143 odst. 1 trestního řádu", pm: "stížnost" },
      { nazev: "Odpor proti trestnímu příkazu", pocet: 8, jednotka: "dny", od: "od doručení trestního příkazu", par: "§ 314g odst. 1 trestního řádu", pm: "odpor" },
      { nazev: "Dovolání", pocet: 2, jednotka: "mesice", od: "od doručení rozhodnutí, proti kterému dovolání směřuje", par: "§ 265e odst. 1 trestního řádu" }
    ]
  },
  {
    id: "dr", zkratka: "DŘ", nazev: "Daňový řád", par: "§ 33",
    odkaz: ESB + "2009/280#par_33",
    pravidla: [
      ["Lhůta podle dní počíná běžet dnem, který následuje po dni, kdy došlo ke skutečnosti určující počátek běhu lhůty.", "odst. 2"],
      ["Lhůta podle týdnů, měsíců nebo let končí dnem, který se pojmenováním nebo číselným označením shoduje se dnem rozhodné skutečnosti. Není-li v měsíci, připadne poslední den lhůty na jeho poslední den.", "odst. 1"],
      ["Připadne-li poslední den lhůty na sobotu, neděli nebo svátek, je posledním dnem nejblíže následující pracovní den.", "odst. 4"],
      ["Lhůta je zachována, je-li nejpozději poslední den učiněn úkon u správce daně, podána poštovní zásilka nebo datová zpráva.", "§ 35 odst. 1"]
    ],
    predvolby: [
      { nazev: "Odvolání", pocet: 30, jednotka: "dny", od: "ode dne doručení rozhodnutí", par: "§ 109 odst. 4 daňového řádu", pm: "odvolání" }
    ]
  },
  {
    id: "oz", zkratka: "OZ", nazev: "Občanský zákoník", par: "§ 605 až 607",
    odkaz: ESB + "2012/89#par_605",
    pravidla: [
      ["Lhůta nebo doba určená podle dnů počíná dnem, který následuje po skutečnosti rozhodné pro její počátek.", "§ 605 odst. 1"],
      ["Konec lhůty nebo doby podle týdnů, měsíců nebo let připadá na den, který se pojmenováním nebo číslem shoduje se dnem rozhodné skutečnosti. Není-li v posledním měsíci, připadne na jeho poslední den.", "§ 605 odst. 2"],
      ["Připadne-li poslední den lhůty na sobotu, neděli nebo svátek, je posledním dnem lhůty pracovní den nejblíže následující. Ustanovení mluví jen o lhůtě, ne o době.", "§ 607"]
    ],
    predvolby: []
  }
];

function predpis(id) {
  return PREDPISY.find(p => p.id === id) || PREDPISY[0];
}

const api = {
  spocitej, svatek, nepracovni, velikonocniNedele, svatkyRoku, pridejDny, denTydne, dniMezi, zIso, ctiDatum, pisDatum,
  predpis, PREDPISY, JEDNOTKY, MAX_POCET, MIN_DEN, MAX_DEN
};
if (typeof module !== "undefined" && module.exports) module.exports = api;
else root.Lhuty = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
