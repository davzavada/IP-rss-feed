/* Owl – skript stránky. Čte hotové soubory vedle sebe (data/judikatura/*.json,
   data/casopisy.json, data/oblasti.json, digest.json,
   hearings.json, hearings.ics) a vykresluje je; nic nepočítá, co si už
   spočítaly scrapery. Přihlášení (Clerk) slouží jen k vlastnímu výběru –
   bez něj web ukazuje výchozí výběr. */

/* ========== Pomocné ========== */

/* Hodnoty z feedů escapujeme, aby zvláštní znaky (&, <, >, uvozovky)
   nerozbily stránku a nedal se přes ně vložit cizí HTML kód. */
function esc(s) {
  return String(s).replace(/[&<>"']/g, ch => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

// Do href pustíme jen http(s) odkazy (žádné javascript: apod.).
function safeHref(url) {
  return /^https?:\/\//i.test(url) ? esc(url) : "";
}

/* Položky ze všech zdrojů (JSON) převádíme na jednotné objekty, ať buňky
   tabulek nemusí rozlišovat zdroje:
     title, link, doc (PDF), heslo, shrnuti, poznamka, datum, nove, autori
   u judikatury navíc oblasti, senat, druh, procesni, u časopisů casopis a tag. */

// Novinky na úvodní stránce = úlovek posledního nočního sběru. Nepočítá se
// od hodin prohlížeče („24 h od teď“): sběr GitHub spouští o hodiny později
// než v plánovaný čas a na web se dostane až po commitu na konci běhu, takže by
// včerejší úlovek ráno zmizel dřív, než přijde dnešní. Počítá se proto od
// nejnovějšího prvního výskytu ve všech zdrojích (first_seen = začátek běhu,
// který položku našel): nové je, co přibylo nejvýš NOVE_OKNO_MS před ním –
// judikatura i časopisy téže noci (běží zvlášť, hodinu dvě od sebe), včetně
// ručního běhu přes den, ale už ne předchozí noc (ta je ~24 h před ním).
// Když poslední sběr nic nenašel, Novinky jsou prázdné: workflow po každém
// úspěšném sběru zapíše jeho začátek (data/beh-*.json) a počítá se i od něj.
// Starý úlovek je tak vidět jen do dalšího sběru; nejdéle NOVE_MAX_MS
// (vynechaný běh), pak už nový není.
const NOVE_OKNO_MS = 16 * 60 * 60 * 1000;
const NOVE_MAX_MS = 48 * 60 * 60 * 1000;
const BEHY = ["data/beh-judikatura.json", "data/beh-casopisy.json"];

// Označí nové položky (item.nove) ve výsledcích Promise.allSettled všech zdrojů;
// behy = časy začátku posledních sběrů (ms).
function oznacNove(results, behy) {
  let posledni = Math.max(0, ...(behy || []));
  results.forEach(r => {
    if (r.status === "fulfilled") r.value.forEach(i => { if (i.prvni > posledni) posledni = i.prvni; });
  });
  const od = Math.max(posledni - NOVE_OKNO_MS, Date.now() - NOVE_MAX_MS);
  results.forEach(r => {
    if (r.status === "fulfilled") r.value.forEach(i => { i.nove = i.prvni > 0 && i.prvni >= od; });
  });
}

function zJson(r) {
  const prvni = Date.parse(r.first_seen || "");
  return {
    title: r.spz || r.nazev || "",
    spz: r.spz || "",
    // Populární název (u ÚS) jde pod značku; bez značky je sám titulkem.
    vec: r.spz && r.nazev ? r.nazev : "",
    link: r.url || "",
    doc: r.pdf && r.pdf !== r.url ? r.pdf : "",
    heslo: r.heslo || "",
    shrnuti: r.shrnuti || "",
    poznamka: r.poznamka || "",
    // Raná předběžná otázka z ipcuria ještě zveřejněná není – datum podání.
    datum: r.zverejneno || r.datum || r.first_seen || "",
    prvni: isNaN(prvni) ? 0 : prvni,
    nove: false,                  // doplní oznacNove()
    autori: "",
    oblasti: r.oblasti || [],
    sdeu: /^sdeu:/.test(r.id || ""),
    stav: r.stav_shrnuti || "",
    senat: r.senat,
    druh: r.druh || "",
    procesni: !!r.procesni,
    // Známková věc Tribunálu (žaloba proti EUIPO) – jde ve výběru vypnout.
    znamka: !!r.znamka
  };
}

// Časopisy (data/casopisy.json): štítek je zkratka časopisu z registru.
let CASOPISY = [];                // [{id, zkratka, nazev, vydavatel}]

function zkratkaCasopisu(id) {
  const c = CASOPISY.find(x => x.id === id);
  return c ? c.zkratka : "";
}

function zCasopisu(r) {
  const prvni = Date.parse(r.first_seen || "");
  return {
    title: r.nazev || "",
    link: r.url || "",
    doc: "",
    heslo: r.heslo || "",
    shrnuti: r.shrnuti || "",
    poznamka: r.poznamka || "",
    datum: r.datum || r.first_seen || "",
    prvni: isNaN(prvni) ? 0 : prvni,
    nove: false,                  // doplní oznacNove()
    autori: r.autori || "",
    casopis: r.casopis || "",
    tag: zkratkaCasopisu(r.casopis)
  };
}

// „1. 9. 2026" – z ISO data (bez posunu přes UTC, který by ukrojil den)
// i z čehokoli, co přečte Date (pubDate z RSS, časová značka z JSONu).
function czDate(value) {
  const s = String(value || "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return +m[3] + ". " + +m[2] + ". " + m[1];
  const d = new Date(s);
  return isNaN(d) ? "" : d.toLocaleDateString("cs-CZ");
}

function fetchJson(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  });
}

function failed(containerId) {
  document.getElementById(containerId).innerHTML = '<p class="feed-empty">Nepodařilo se načíst feed.</p>';
}

/* ========== Seznamy položek ========== */

// Vyhledávač NSS posílá PDF ke stažení; na webu na Vercelu ho proto
// odkaz otevře přes náhled (api/pdf.js), který ho prohlížeči předá
// k zobrazení. Jméno souboru na konci adresy je spisová značka – ukáže se
// v titulku karty. Lokálně (bez funkcí Vercelu) vede odkaz rovnou na NSS;
// PDF Nejvyššího soudu prohlížeč ukáže sám.
const NAHLED_PDF = /(^|\.)davidzavada\.cz$|\.vercel\.app$/.test(location.hostname);
const NSS_PDF_RE = /^https:\/\/vyhledavac\.nssoud\.cz\/DokumentOriginal\/Index\/(\d+)$/;

function pdfHref(item) {
  const nss = NAHLED_PDF && NSS_PDF_RE.exec(item.doc || "");
  if (!nss) return safeHref(item.doc);
  const jmeno = item.title.replace(/[/\\]+/g, "-").replace(/[^\p{L}\p{N} ._-]+/gu, "")
    .replace(/\s+/g, " ").trim() || "rozhodnuti";
  return "/pdf/nss/" + nss[1] + "/" + encodeURIComponent(jmeno + ".pdf");
}

// Položka ze zdroje (už převedená přes zJson / zCasopisu) jako řádek
// seznamu. Pořadí čtení: značka · druh · název věci → heslo jako titulek
// s ikonkami → shrnutí → oblasti; datum stojí stranou.
function velkym(s) {
  s = String(s || "");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

// Popisek odkazu na zdroj podle toho, kam vede.
function zdrojLabel(url) {
  if (/^https?:\/\/eur-lex\.europa\.eu\//i.test(url)) return "EUR-Lex";
  if (/^https?:\/\/curia\.europa\.eu\//i.test(url)) return "Curia";
  return "Zdroj";
}

// Doplní k položce, co potřebuje řádek: značku, druh, titulek, název věci
// pod ním a štítky. U judikatury je titulkem heslo (značka jde nad něj),
// u článků název článku a heslo je štítek.
function pripravPolozku(item, key) {
  item._src = key;
  if (key === "journals") {
    // „IIC · Liliia Oprysk" – autoři patří ke zkratce časopisu.
    item.ident = [item.tag, item.autori].filter(Boolean).join(" · ");
    item.druhText = "";
    item.titul = item.title.replace(/^\[[^\]]+\]\s*/, "");
    item.vecText = "";
    item.stitky = item.heslo ? [item.heslo] : [];
  } else {
    item.ident = item.spz || "";
    item.druhText = velkym(item.druh);
    item.titul = item.heslo || item.vec || item.title;
    item.vecText = item.vec && item.vec !== item.titul ? item.vec : "";
    if (item.titul === item.ident) item.ident = "";
    item.stitky = bezDuplicit((item.oblasti || []).map(o => OBLASTI[ALIAS_OBLASTI[o] || o]).filter(Boolean));
  }
  return item;
}

const TECKA = '<span aria-hidden="true">·</span>';

// Barevný štítek pro typy, které je dobré rozlišit na první pohled
// (hlavně u SDEU): předběžná otázka, rozsudek, stanovisko GA.
function druhTrida(druh) {
  const s = String(druh || "").toLowerCase();
  if (/předběžn|otázk/.test(s)) return "druh-stitek druh-otazka";
  if (/rozsud/.test(s)) return "druh-stitek druh-rozsudek";
  if (/stanovisk|\bga$|\bag$/.test(s)) return "druh-stitek druh-stanovisko";
  return "";
}

// Ikonky za titulkem: PDF rozhodnutí a otevřít u zdroje. Stojí uvnitř
// titulku za nezlomitelnou mezerou, takže u víceřádkového názvu zůstanou
// na posledním řádku. Že shrnutí píše AI, říká jiskra u nadpisu stránky.
const IKONA_AI = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0l1.6 4.4L14 6 9.6 7.6 8 12 6.4 7.6 2 6l4.4-1.6zM13 10l.8 2.2L16 13l-2.2.8L13 16l-.8-2.2L10 13l2.2-.8z"/></svg>';
const IKONA_OTEVRIT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>';
const IKONA_PDF = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M4 1.75h5.5L12.5 4.75v9.5H4z"/><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M9.25 1.75v3.25h3.25M6 8.5h4.5M6 11h3"/></svg>';

function ikonyHtml(p) {
  const doc = pdfHref(p);
  const zdroj = safeHref(p.link);
  let html = "";
  if (doc) {
    html += '<a class="ikona-odkaz" href="' + doc + '" target="_blank" rel="noopener" title="PDF" aria-label="PDF">' +
      IKONA_PDF + "</a>";
  }
  if (zdroj) {
    const kde = zdrojLabel(p.link);
    const popis = kde === "Zdroj" ? "Otevřít u zdroje" : "Otevřít v " + kde;
    html += '<a class="ikona-odkaz" href="' + zdroj + '" target="_blank" rel="noopener" title="' + popis +
      '" aria-label="' + popis + '">' + IKONA_OTEVRIT + "</a>";
  }
  return html;
}

// Vysvětlení jiskry u nadpisu, pod seznamem – ikona sama nic neříká
// a na telefonu se na ni nedá najet.
function aiPoznamkaHtml(items) {
  if (!items.some(i => i.shrnuti)) return "";
  return '<p class="ai-poznamka">' + IKONA_AI + " Všechna shrnutí tu píše automaticky AI (model Gemini). Před zveřejněním je nekontroluji, " +
    "takže můžou obsahovat chyby. :)</p>";
}

function polozkaHtml(p) {
  const meta = [];
  if (p.ident) meta.push('<span class="polozka-ident">' + esc(p.ident) + "</span>");
  if (p.druhText) {
    const trida = druhTrida(p.druhText);
    meta.push("<span" + (trida ? ' class="' + trida + '"' : "") + ">" + esc(p.druhText) + "</span>");
  }
  let html = '<article class="polozka"><div class="polozka-meta">' + meta.join(TECKA);
  if (p.vecText) {
    html += '<span class="meta-vec">' + (meta.length ? TECKA : "") + "<span>" + esc(p.vecText) + "</span></span>";
  }
  html += '<span class="polozka-datum">' + esc(czDate(p.datum)) + "</span></div>";
  // Titulek vede na zdroj, za ním ikonky (PDF, otevřít, AI). Vše se
  // otevře v nové kartě, ať čtenář nepřijde o místo.
  const zdroj = safeHref(p.link);
  const titul = zdroj
    ? '<a class="titul-odkaz" href="' + zdroj + '" target="_blank" rel="noopener">' + esc(p.titul) + "</a>"
    : esc(p.titul);
  const ikony = ikonyHtml(p);
  html += '<div class="polozka-hlava"><h3 class="polozka-titul">' + titul +
    (ikony ? '&nbsp;<span class="polozka-ikony">' + ikony + "</span>" : "") + "</h3></div>";
  if (p.vecText) html += '<div class="polozka-vec">' + esc(p.vecText) + "</div>";
  // Bez shrnutí ještě může být poznámka, proč žádné není – třeba že u žádosti
  // o předběžnou otázku zatím nejsou zveřejněné otázky.
  // ai-disclosure: strojově čitelné označení AI textu (čl. 50 AI Act), návrh
  // atributu z W3C AI Content Disclosure CG; viditelně to říká ai-poznamka.
  if (p.shrnuti) html += '<p class="polozka-shrnuti" ai-disclosure="ai-generated">' + esc(p.shrnuti) + "</p>";
  else if (p.poznamka) html += '<p class="polozka-shrnuti note">' + esc(p.poznamka) + "</p>";
  html += "</article>";
  return html;
}

/* ========== Oblasti a výběr (výchozí, nebo uložený u účtu) ========== */
// Seznam oblastí a senátů NS čte stránka z data/ (stejné soubory jako AI).
// Nepřihlášený vidí výchozí výběr (IP a IT); přihlášený svůj, uložený
// v Clerku jako user.unsafeMetadata.owl:
//   {"v":1,"ns":{"oblasti":[…],"senaty":[23]},"nss":{"oblasti":[…]},
//    "us":{…},"sdeu":{"oblasti":[…],"znamky_tribunalu":true},"skryte_casopisy":[]}
// `znamky_tribunalu` false = bez rozhodnutí Tribunálu o ochranných známkách.
// (Dřívější „skryt_procesni" se ignoruje – procesní rozhodnutí jsou vidět vždy.)
let OBLASTI = {};                 // id -> název
let OBLASTI_SEZNAM = [];          // oblasti v pořadí seznamu (se skupinou)
let ALIAS_OBLASTI = {};           // přejmenované id -> nové
let VYCHOZI_OBLASTI = [];
let VYCHOZI_SENATY_NS = [23];
let SENATY_NS = [];               // [{senat, kolegium, popis}]

// Soudy, u kterých se filtruje podle oblastí. Výběr je uložený u každého
// soudu zvlášť, ale stránka Můj výběr ho zatím nastavuje všem stejně.
// `nazev2` je 2. pád do vět.
const SOUDY_VYBERU = [
  { soud: "ns", zkratka: "NS", nazev: "Nejvyšší soud", nazev2: "Nejvyššího soudu" },
  { soud: "nss", zkratka: "NSS", nazev: "Nejvyšší správní soud", nazev2: "Nejvyššího správního soudu" },
  { soud: "us", zkratka: "ÚS", nazev: "Ústavní soud", nazev2: "Ústavního soudu" },
  { soud: "sdeu", zkratka: "SDEU", nazev: "Soudní dvůr EU", nazev2: "Soudního dvora EU" }
];

let vyber = null;                 // platný výběr (výchozí nebo z účtu)

function nastavVyber(oblasti, senaty) {
  if (oblasti && Array.isArray(oblasti.oblasti)) {
    OBLASTI = {};
    OBLASTI_SEZNAM = oblasti.oblasti;
    oblasti.oblasti.forEach(o => { OBLASTI[o.id] = o.nazev; });
    ALIAS_OBLASTI = oblasti.alias || {};
    VYCHOZI_OBLASTI = oblasti.oblasti.filter(o => o.vychozi).map(o => o.id);
  }
  if (senaty) {
    if (Array.isArray(senaty.vychozi)) VYCHOZI_SENATY_NS = senaty.vychozi;
    if (Array.isArray(senaty.senaty)) SENATY_NS = senaty.senaty;
  }
  vyber = vychoziVyber();
}

function vychoziVyber() {
  const v = { v: 1, skryte_casopisy: [] };
  SOUDY_VYBERU.forEach(s => { v[s.soud] = { oblasti: VYCHOZI_OBLASTI.slice() }; });
  v.ns.senaty = VYCHOZI_SENATY_NS.slice();
  v.sdeu.znamky_tribunalu = true;
  return v;
}

function bezDuplicit(seznam) {
  return seznam.filter((x, i) => seznam.indexOf(x) === i);
}

// Uložený výběr projde přes známá id (přejmenované oblasti přes alias);
// co v něm chybí, doplní výchozí – účet tak přežije i nové soudy a oblasti.
function normalizujVyber(ulozeny) {
  const v = vychoziVyber();
  if (!ulozeny || typeof ulozeny !== "object") return v;
  SOUDY_VYBERU.forEach(s => {
    const u = ulozeny[s.soud];
    if (!u || !Array.isArray(u.oblasti)) return;
    v[s.soud].oblasti = bezDuplicit(u.oblasti.map(o => ALIAS_OBLASTI[o] || o).filter(o => OBLASTI[o]));
  });
  if (ulozeny.ns && Array.isArray(ulozeny.ns.senaty)) {
    v.ns.senaty = bezDuplicit(ulozeny.ns.senaty.map(Number).filter(n => Number.isInteger(n) && n > 0));
  }
  if (ulozeny.sdeu && ulozeny.sdeu.znamky_tribunalu === false) v.sdeu.znamky_tribunalu = false;
  if (Array.isArray(ulozeny.skryte_casopisy)) {
    // Starší výběry ukládaly zkratku („GRUR Int"), teď se ukládá id z registru.
    const idCasopisu = c => (CASOPISY.find(x => x.zkratka === c) || {}).id || c;
    v.skryte_casopisy = bezDuplicit(ulozeny.skryte_casopisy.filter(c => typeof c === "string")
      .map(idCasopisu));
  }
  return seradVyber(v);
}

function jeVychozi(v) {
  return JSON.stringify(v) === JSON.stringify(vychoziVyber());
}

// Rozhodnutí NS je vidět, když je z vybraného senátu, nebo když spadá do
// některé z vybraných oblastí.
function vidiNS(item) {
  const v = vyber || vychoziVyber();
  if (v.ns.senaty.indexOf(item.senat) >= 0) return true;
  return (item.oblasti || []).some(o => v.ns.oblasti.indexOf(o) >= 0);
}

// NSS a ÚS: rozhodnutí je vidět, když spadá do některé z oblastí vybraných
// u jeho soudu (dokud ho AI nezařadí, platí oblasti podle úředních údajů).
function vidiPodleOblasti(soud) {
  return item => {
    const v = vyber || vychoziVyber();
    return (item.oblasti || []).some(o => v[soud].oblasti.indexOf(o) >= 0);
  };
}

// SDEU: podle oblastí jako NSS a ÚS; rozhodnutí Tribunálu o ochranných
// známkách (příznak `znamka` z oznámení o žalobě) jdou navíc vypnout celá –
// je jich desítky měsíčně a jinak by spadla do průmyslových práv.
function vidiSDEU(item) {
  const v = vyber || vychoziVyber();
  if (item.znamka && !v.sdeu.znamky_tribunalu) return false;
  return (item.oblasti || []).some(o => v.sdeu.oblasti.indexOf(o) >= 0);
}

function vidiCasopis(item) {
  const v = vyber || vychoziVyber();
  return v.skryte_casopisy.indexOf(item.casopis) < 0;
}

// Zdroje stránky: okna judikatury (data/judikatura/) a časopisy
// (data/casopisy.json); `filtr` je výběr, co z okna ukázat. `nazev`
// a `ikona` jsou do nadpisu skupiny v Novinkách.
const FEEDS = [
  { key: "nsoud",    label: "NS",      nazev: "Nejvyšší soud", ikona: "icon-court",
    json: "data/judikatura/ns.json", starsi: "data/judikatura/ns-starsi.json",
    containerId: "feed-nsoud", filtr: vidiNS, stavId: "stav-nsoud" },
  { key: "nss",      label: "NSS",     nazev: "Nejvyšší správní soud", ikona: "icon-scale",
    json: "data/judikatura/nss.json", starsi: "data/judikatura/nss-starsi.json",
    containerId: "feed-nss", filtr: vidiPodleOblasti("nss"), stavId: "stav-nss" },
  { key: "us",       label: "ÚS",      nazev: "Ústavní soud", ikona: "icon-shield",
    json: "data/judikatura/us.json", starsi: "data/judikatura/us-starsi.json",
    containerId: "feed-us", filtr: vidiPodleOblasti("us"), stavId: "stav-us" },
  { key: "sdeu",     label: "SDEU",    nazev: "Soudní dvůr EU", ikona: "icon-eu",
    json: "data/judikatura/sdeu.json", starsi: "data/judikatura/sdeu-starsi.json",
    containerId: "feed-sdeu", filtr: vidiSDEU, stavId: "stav-sdeu" },
  { key: "journals", label: "Časopis", nazev: "Právní časopisy", ikona: "icon-book",
    json: "data/casopisy.json", prevod: zCasopisu, starsi: "data/casopisy-starsi.json",
    containerId: "feed-journals", filtr: vidiCasopis }
];

// Stránka zdroje v navigaci (časopisy mají stránku #casopisy).
const STRANKA_ZDROJE = { journals: "casopisy" };

// Okno všech zdrojů je tento a celý minulý měsíc (okno_od v JSON = 1. den
// minulého měsíce). Do věty za „za".
const OKNO_ZA = "tento a minulý měsíc";

// Pod nadpisem stránky zdroje, odkud okno začíná („od 1. 10. 2026").
// Období je v navigaci jen jednou, v nadpisu skupiny („Archiv
// · tento a minulý měsíc"), a je v index.html napevno.
function ukazOkna() {
  FEEDS.forEach(f => {
    const popis = document.getElementById("popis-" + f.key);
    if (!popis || !f.oknoOd) return;
    const od = " za " + OKNO_ZA + " (od " + czDate(f.oknoOd) + ")";
    popis.textContent = f.key === "journals"
      ? "Nová čísla a články" + od + ", po měsících."
      : "Rozhodnutí zveřejněná" + od + ", po měsících, nejnovější nahoře.";
  });
}

// Názvy měsíců do oddělovačů na stránce zdroje.
const MESICE_NAZVY = ["Leden", "Únor", "Březen", "Duben", "Květen", "Červen", "Červenec",
                      "Srpen", "Září", "Říjen", "Listopad", "Prosinec"];

// „2026-10" z data položky; "" když datum nejde přečíst. Holé datum se
// bere, jak je (bez posunu přes UTC), časová značka podle místního času.
function mesicKlic(value) {
  const s = String(value || "");
  const m = /^(\d{4})-(\d{2})(-\d{2})?$/.exec(s);
  if (m) return m[1] + "-" + m[2];
  const d = new Date(s);
  return isNaN(d) ? "" : d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
}

// Měsíce okna od nejnovějšího: od dnešního měsíce zpět po měsíc okno_od
// (bez okno_od jen dnešní měsíc a minulý).
function mesiceOkna(oknoOd) {
  const dnes = new Date();
  let r = dnes.getFullYear(), m = dnes.getMonth() + 1;
  const konec = /^\d{4}-\d{2}/.test(oknoOd || "") ? oknoOd.slice(0, 7) : null;
  const out = [];
  for (;;) {
    const klic = r + "-" + String(m).padStart(2, "0");
    out.push(klic);
    if (konec ? klic <= konec : out.length >= 2) break;
    if (out.length >= 12) break;            // pojistka proti nesmyslnému okno_od
    m -= 1;
    if (m === 0) { m = 12; r -= 1; }
  }
  return out;
}

// Položky (už seřazené od nejnovější) rozdělené po měsících okna. Co
// má datum starší než okno (vyšlo dřív, ve feedu přibylo až v okně) nebo
// nečitelné, patří do nejstaršího měsíce; datum dopředu do dnešního.
// S rozbaleným starším měsícem (`hlavniOd` = začátek běžného okna) zůstávají
// takové položky okna v jeho nejstarším měsíci, ať se rozbalením nepřesunou.
function poMesicich(items, oknoOd, hlavniOd) {
  const mesice = mesiceOkna(oknoOd);
  const skupiny = mesice.map(klic => ({ klic: klic, items: [] }));
  const hlavni = hlavniOd ? mesice.indexOf(String(hlavniOd).slice(0, 7)) : -1;
  items.forEach(i => {
    const k = mesicKlic(i.datum);
    let idx = mesice.indexOf(k);
    if (idx < 0) idx = k && k > mesice[0] ? 0 : (!i._starsi && hlavni >= 0 ? hlavni : mesice.length - 1);
    skupiny[idx].items.push(i);
  });
  return skupiny;
}

function mesicHlavaHtml(skupina, prvni) {
  const [r, m] = skupina.klic.split("-");
  return '<div class="zdroj-hlava mesic-hlava"><span class="zdroj-nazev">' + MESICE_NAZVY[+m - 1] + " " + r +
    (prvni ? '<span class="mesic-zatim"> · zatím</span>' : "") + '</span><span class="zdroj-pocet">' +
    skupina.items.length + "</span></div>";
}

// Položky zdroje jako objekty; u zdroje si poznamená, kdy byl aktualizován.
function nactiZdroj(f) {
  return fetchJson(f.json).then(d => {
    f.aktualizovano = d.generated || "";
    f.oknoOd = d.okno_od || "";
    if (Array.isArray(d.casopisy)) nastavCasopisy(d.casopisy);
    return (d.polozky || []).map(r => pripravPolozku((f.prevod || zJson)(r), f.key));
  });
}

// Nejnovější nahoře; položky bez čitelného data na konec.
function podleData(a, b) {
  const t = x => { const d = Date.parse(x.datum || ""); return isNaN(d) ? 0 : d; };
  return t(b) - t(a);
}

// Stránka zdroje je seznam za celé okno (tento a celý minulý měsíc),
// nejnovější nahoře, rozdělený po měsících. Přepínač nad ním ukazuje buď
// jen váš výběr, nebo všechno.
const archivVse = {};             // klíč zdroje -> true, když je zapnuté „Vše"

// Můj výběr má jen přihlášený. Nepřihlášenému je přepínač zašedlý a vidí
// všechno – zúžit si to může filtrem podle zaměření (ikonka vedle).
function maVyber() {
  return !!prihlaseny;
}

function vseVidet(key) {
  if (!maVyber()) return true;
  return key === "today" ? novinkyVse : !!archivVse[key];
}

function titulNedostupnehoVyberu() {
  return clerkStav === "nedostupny"
    ? "Přihlášení teď není k dispozici, vlastní výběr nejde nastavit."
    : "Vlastní výběr si nastavíte po přihlášení.";
}

// Filtr podle zaměření (oblasti) nad „Vše" – platí pro judikaturu na všech
// stránkách soudů i v Novinkách, časopisů se netýká. Jen do zavření stránky.
const KARTY_S_FILTREM = ["nsoud", "nss", "us", "sdeu", "today"];
let filtrOblasti = [];            // id oblastí; prázdné = bez filtru

function bereFiltrOblasti(item) {
  if (!filtrOblasti.length || item._src === "journals") return true;
  return (item.oblasti || []).some(o => filtrOblasti.indexOf(ALIAS_OBLASTI[o] || o) >= 0);
}

// Ikonka filtru je vidět jen u „Vše"; s aktivním filtrem nese počet oblastí.
function vykresliFiltrOblastiBtn(key, viditelne) {
  const b = document.querySelector('button[data-filtr-oblasti="' + key + '"]');
  if (!b) return;
  b.hidden = !viditelne || !OBLASTI_SEZNAM.length;
  b.classList.toggle("aktivni", filtrOblasti.length > 0);
  const n = b.querySelector(".filtr-oblasti-pocet");
  if (n) {
    n.textContent = filtrOblasti.length || "";
    n.hidden = !filtrOblasti.length;
  }
  b.title = filtrOblasti.length
    ? "Filtr podle zaměření: " + filtrOblasti.map(o => OBLASTI[o]).filter(Boolean).join(", ")
    : "Filtr podle zaměření";
}

function prazdnyFiltrHtml() {
  return '<p class="feed-empty feed-empty-box">Ve vybraném zaměření tu nic není. ' +
    '<button type="button" class="odkaz-tlacitko" data-filtr-zrusit="1">Zrušit filtr.</button></p>';
}

// Měsíc před oknem (…-starsi.json) se stahuje, až když si ho čtenář pod
// seznamem rozbalí. Položky se drží u zdroje zvlášť – do Novinek ani do
// počtu čekajících na AI nepatří – a seznam je ukáže jako další měsíc.
function starsiTlacitkoHtml(f) {
  if (!f.starsi || f.starsiPolozky) return "";
  if (f.starsiStav === "chyba") {
    return '<p class="feed-empty starsi-lista">Starší měsíc se nepodařilo načíst. ' +
      '<button type="button" class="odkaz-tlacitko" data-starsi="' + f.key + '">Zkusit znovu.</button></p>';
  }
  const nacita = f.starsiStav === "nacitam";
  return '<p class="feed-empty starsi-lista"><button type="button" class="odkaz-tlacitko" data-starsi="' + f.key + '"' +
    (nacita ? " disabled" : "") + ">" + (nacita ? "Načítám…" : "Ukázat i předchozí měsíc") + "</button></p>";
}

function prekresliArchiv(f) {
  const r = zdrojeVysledky && zdrojeVysledky[FEEDS.indexOf(f)];
  if (!r || r.status !== "fulfilled") return;
  renderArchiv(f, r.value);
  pripojVychozi(document.getElementById(f.containerId), f.key);
}

function nactiStarsi(f) {
  if (!f.starsi || f.starsiPolozky || f.starsiStav === "nacitam") return;
  f.starsiStav = "nacitam";
  prekresliArchiv(f);
  fetchJson(f.starsi).then(d => {
    f.starsiPolozky = (d.polozky || []).map(r => pripravPolozku((f.prevod || zJson)(r), f.key));
    f.starsiPolozky.forEach(i => { i._starsi = true; });
    f.starsiOd = d.okno_od || "";
    f.starsiStav = "";
  }, e => {
    console.warn("Starší měsíc " + f.key + ":", e);
    f.starsiStav = "chyba";
  }).then(() => prekresliArchiv(f));
}

function renderArchiv(f, vsechny) {
  const container = document.getElementById(f.containerId);
  if (f.starsiPolozky) vsechny = vsechny.concat(f.starsiPolozky);
  const oknoOd = f.starsiPolozky && f.starsiOd ? f.starsiOd : f.oknoOd;
  const mine = f.filtr ? vsechny.filter(f.filtr) : vsechny;
  const vse = vseVidet(f.key);
  const sFiltrem = KARTY_S_FILTREM.indexOf(f.key) >= 0;
  const vsechnyF = sFiltrem ? vsechny.filter(bereFiltrOblasti) : vsechny;
  const prepinac = document.getElementById("prepinac-" + f.key);
  if (prepinac) {
    prepinac.hidden = false;
    const bezVyberu = !maVyber();
    prepinac.innerHTML = [["", "Můj výběr", bezVyberu ? "" : mine.length], ["1", "Vše", vsechnyF.length]].map(([k, label, n]) =>
      '<button type="button" data-archiv="' + f.key + '" data-vse="' + k + '" aria-pressed="' + (!!k === vse) + '"' +
      (!k && bezVyberu ? ' disabled title="' + esc(titulNedostupnehoVyberu()) + '"' : "") +
      '><span>' + label + "</span>" + (n === "" ? "" : '<span class="segment-pocet">' + n + "</span>") +
      "</button>").join("");
  }
  if (sFiltrem) vykresliFiltrOblastiBtn(f.key, vse);
  const items = (vse ? vsechnyF : mine).slice().sort(podleData);
  if (items.length) {
    container.innerHTML = poMesicich(items, oknoOd, f.oknoOd).map((g, i) =>
      '<section class="zdroj" aria-label="' + esc(MESICE_NAZVY[+g.klic.slice(5) - 1] + " " + g.klic.slice(0, 4)) + '">' +
      mesicHlavaHtml(g, i === 0) +
      (g.items.length ? g.items.map(polozkaHtml).join("")
        : '<p class="feed-empty mesic-prazdny">' + (i === 0 ? "Tento měsíc zatím nic." : "V tomto měsíci nic.") + "</p>") +
      "</section>").join("") + aiPoznamkaHtml(items);
  } else if (vse && vsechny.length) {
    container.innerHTML = prazdnyFiltrHtml();
  } else if (!vse && vsechny.length) {
    container.innerHTML = '<p class="feed-empty feed-empty-box">Za sledované období tu podle vašeho výběru nic není. ' +
      '<button type="button" class="odkaz-tlacitko" data-archiv="' + f.key + '" data-vse="1">Přepněte na Vše.</button></p>';
  } else {
    container.innerHTML = '<p class="feed-empty feed-empty-box">Za sledované období tu nic není.</p>';
  }
  container.insertAdjacentHTML("beforeend", starsiTlacitkoHtml(f));
}

function initArchivPrepinac() {
  document.addEventListener("click", e => {
    const starsi = e.target.closest("button[data-starsi]");
    if (starsi) {
      const zdroj = FEEDS.find(f => f.key === starsi.dataset.starsi);
      if (zdroj) nactiStarsi(zdroj);
      return;
    }
    const b = e.target.closest("button[data-archiv]");
    if (!b || !zdrojeVysledky) return;
    const key = b.dataset.archiv;
    archivVse[key] = !!b.dataset.vse;
    // Přepínač mění jen seznam svého zdroje – ostatní se nepřekreslují.
    const idx = FEEDS.findIndex(f => f.key === key);
    const r = zdrojeVysledky[idx];
    if (!r || r.status !== "fulfilled") return;
    renderArchiv(FEEDS[idx], r.value);
    pripojVychozi(document.getElementById(FEEDS[idx].containerId), key);
    const znovu = document.querySelector("#prepinac-" + key + ' [data-vse="' + b.dataset.vse + '"]');
    if (znovu) znovu.focus();
  });
}

/* ========== Novinky: úlovek posledního sběru ========== */
// Seskupené podle zdroje (v pořadí FEEDS), nad nimi přepínač Vše /
// Judikatura / Časopisy s počty.
const FILTRY_NOVINEK = [
  { k: "vse", label: "Vše", bere: () => true },
  { k: "jud", label: "Judikatura", bere: i => i._src !== "journals" },
  { k: "cas", label: "Časopisy", bere: i => i._src === "journals" }
];
let novinkyFiltr = "vse";
let novinkyVse = false;           // true = i mimo můj výběr (přepínač Můj výběr / Vše)

// Vykreslí úlovek posledního sběru ze stažených zdrojů (zdrojeVysledky).
function renderToday() {
  const results = zdrojeVysledky;
  const container = document.getElementById("feed-today");
  const prepinac = document.getElementById("novinky-filtr");
  const pocet = document.getElementById("nav-pocet");
  // Když selžou všechny feedy, není to „nic nového", ale chyba načítání.
  if (results.every(r => r.status === "rejected")) {
    failed("feed-today");
    return;
  }
  const vsechny = [], mine = [];
  results.forEach((r, idx) => {
    if (r.status !== "fulfilled") return;
    const filtr = FEEDS[idx].filtr;
    r.value.forEach(item => {
      if (!item.nove) return;
      vsechny.push(item);
      if (!filtr || filtr(item)) mine.push(item);
    });
  });
  const vse = vseVidet("today");
  const polozky = vse ? vsechny.filter(bereFiltrOblasti) : mine;
  if (pocet) pocet.textContent = (maVyber() ? mine.length : vsechny.length) || "";
  vykresliRozsahNovinek(vsechny.length > 0);
  vykresliFiltrOblastiBtn("today", vse && vsechny.length > 0);
  if (prepinac) {
    prepinac.hidden = polozky.length === 0;
    prepinac.innerHTML = FILTRY_NOVINEK.map(f =>
      '<button type="button" data-filtr="' + f.k + '" aria-pressed="' + (f.k === novinkyFiltr) + '"><span>' +
      f.label + '</span><span class="segment-pocet">' + polozky.filter(f.bere).length + "</span></button>").join("");
  }
  if (polozky.length === 0) {
    container.innerHTML = vse && vsechny.length ? prazdnyFiltrHtml() : vsechny.length
      ? '<p class="feed-empty feed-empty-box">Podle vašeho výběru poslední sběr nic nového nepřinesl. ' +
        '<button type="button" class="odkaz-tlacitko" data-novinky-vse="1">Přepněte na Vše.</button></p>'
      : '<p class="feed-empty">Poslední sběr nic nového nepřinesl. ' +
        "Sběr běží jednou denně brzy ráno.</p>";
    return;
  }
  const filtr = FILTRY_NOVINEK.find(f => f.k === novinkyFiltr) || FILTRY_NOVINEK[0];
  const html = FEEDS.map(f => {
    const skupina = polozky.filter(i => i._src === f.key && filtr.bere(i))
      .sort((a, b) => new Date(b.datum) - new Date(a.datum));
    if (!skupina.length) return "";
    return '<section class="zdroj" aria-label="' + esc(f.nazev) + '"><div class="zdroj-hlava">' +
      '<svg class="nav-ico ico-' + f.key + '" aria-hidden="true"><use href="#' + f.ikona + '"></use></svg>' +
      '<span class="zdroj-nazev">' + esc(f.nazev) + '</span><span class="zdroj-pocet">' + skupina.length +
      "</span></div>" + skupina.map(polozkaHtml).join("") + "</section>";
  }).join("");
  container.innerHTML = html
    ? html + aiPoznamkaHtml(polozky.filter(filtr.bere))
    : '<p class="feed-empty">V téhle části poslední sběr nic nového nepřinesl.</p>';
}

function prekresliNovinky() {
  renderToday();
  pripojVychozi(document.getElementById("feed-today"), "today");
}

function initNovinkyFiltr() {
  const prepinac = document.getElementById("novinky-filtr");
  if (prepinac) prepinac.addEventListener("click", e => {
    const b = e.target.closest("button[data-filtr]");
    if (!b || !zdrojeVysledky) return;
    novinkyFiltr = b.dataset.filtr;
    prekresliNovinky();
    const znovu = prepinac.querySelector('[data-filtr="' + novinkyFiltr + '"]');
    if (znovu) znovu.focus();
  });
  // Přepínač Můj výběr / Vše i „Přepněte na Vše." pod prázdným seznamem.
  document.addEventListener("click", e => {
    const b = e.target.closest("button[data-novinky-vse]");
    if (!b || !zdrojeVysledky) return;
    novinkyVse = !!b.dataset.novinkyVse;
    prekresliNovinky();
    const znovu = document.querySelector('#novinky-rozsah [data-novinky-vse="' + b.dataset.novinkyVse + '"]');
    if (znovu) znovu.focus();
  });
  const upravit = document.getElementById("novinky-upravit");
  if (upravit) upravit.addEventListener("click", otevriVyber);
}

// Přepínač „Můj výběr | Vše" vedle filtru Novinek. Ikonka vedle
// otevře Můj výběr; bez Clerku se nedá nic změnit, tak není. Dokud se Clerk
// načítá, je vidět (výchozí výběr) – stránka se na Clerk u nepřihlášeného
// nečeká a ikonka by se jinak objevila až po odkrytí.
function vykresliRozsahNovinek(jeCo) {
  const obal = document.getElementById("novinky-rozsah-obal");
  const el = document.getElementById("novinky-rozsah");
  const upravit = document.getElementById("novinky-upravit");
  if (!obal || !el) return;
  obal.hidden = !jeCo || !vyber;
  if (obal.hidden) return;
  const vse = vseVidet("today");
  const bezVyberu = !maVyber();
  el.innerHTML = [["", "Můj výběr"], ["1", "Vše"]].map(([k, label]) =>
    '<button type="button" data-novinky-vse="' + k + '" aria-pressed="' + (!!k === vse) + '"' +
    (!k && bezVyberu ? ' disabled title="' + esc(titulNedostupnehoVyberu()) + '"' : "") + ">" +
    esc(label) + "</button>").join("");
  if (upravit) upravit.hidden = clerkStav === "nedostupny";
}

// Stažené položky zdrojů (výsledky Promise.allSettled). Při změně výběru se
// jen znovu profiltrují a vykreslí – nic se znovu nestahuje.
let zdrojeVysledky = null;

// Nad kartou judikatury: kolik rozhodnutí z celého okna (ne jen z výběru)
// ještě nemá shrnutí. Rozhodnutí bez oblasti se do výběru podle oblastí
// dostanou až po AI, tak ať je jasné, že ještě přibudou. (U NSS a ÚS má
// většina oblast už podle údajů soudu.)
function stavShrnutiText(polozky) {
  const cekajici = polozky.filter(i => i.stav === "pripravuje");
  const bezOblasti = cekajici.filter(i => !(i.oblasti || []).length).length;
  const bezTextu = polozky.filter(i => i.stav === "ceka_na_text").length;
  const casti = [];
  if (cekajici.length) {
    casti.push("AI ještě zpracovává " + cekajici.length + " z " + polozky.length + " rozhodnutí" +
      " za " + OKNO_ZA + ". Shrnutí a oblasti doplní " +
      "při nočním sběru" +
      (bezOblasti === cekajici.length
        ? ", do výběru podle oblastí se tato rozhodnutí dostanou až potom."
        : bezOblasti
          ? "; " + bezOblasti + " z nich zatím " +
            (bezOblasti >= 2 && bezOblasti <= 4
              ? "nemají oblast a do výběru podle oblastí se dostanou až potom."
              : "nemá oblast a do výběru podle oblastí se dostane až potom.")
          : ", do té doby jsou zařazená podle údajů soudu."));
  }
  if (bezTextu) casti.push("U " + bezTextu + " rozhodnutí soud ještě nezveřejnil text.");
  return casti.join(" ");
}

function vykresliStavShrnuti() {
  FEEDS.forEach((f, idx) => {
    const el = f.stavId && document.getElementById(f.stavId);
    if (!el) return;
    const r = zdrojeVysledky[idx];
    const text = r.status === "fulfilled" ? stavShrnutiText(r.value) : "";
    el.innerHTML = text ? '<svg class="nav-ico" aria-hidden="true"><use href="#icon-info"></use></svg>' +
      "<span>" + esc(text) + "</span>" : "";
    el.hidden = !text;
  });
}

function vykresliZdroje() {
  if (!zdrojeVysledky) return;
  vykresliStavShrnuti();
  FEEDS.forEach((f, idx) => {
    const r = zdrojeVysledky[idx];
    if (r.status === "rejected") {
      failed(f.containerId);
      return;
    }
    // Stránka zdroje je úplný výpis za okno feedu – nové položky z ní
    // nevynecháváme, na jednu stránku se položky nedostanou dvakrát.
    renderArchiv(f, r.value);
    pripojVychozi(document.getElementById(f.containerId), f.key);
  });
  prekresliNovinky();
  vykresliUvod();
  // „Moje oblasti" v Kalendáři akcí se řídí týmž výběrem.
  akPrekresli();
}

// Nepřihlášený vidí výchozí výběr – pod tabulkou judikatury mu to řekneme
// a nabídneme přihlášení. Bez Clerku (výpadek) nic, přihlásit se nejde.
const KARTY_S_VYBEREM = ["nsoud", "nss", "us", "sdeu", "today"];

function pripojVychozi(el, key) {
  if (!el || clerkStav !== "pripraven" || prihlaseny || KARTY_S_VYBEREM.indexOf(key) < 0) return;
  el.insertAdjacentHTML("beforeend", '<p class="vychozi-pozn">Ukazují se všechna rozhodnutí, zúžit je můžete ' +
    'filtrem podle zaměření. Chcete-li vlastní výběr, který si stránka zapamatuje, ' +
    '<a href="#nastaveni">přihlaste se</a> a nastavte si ho.</p>');
}

/* ========== Filtr podle zaměření (bublina u ikonky) ========== */
let filtrPopKey = null;           // u které ikonky je bublina otevřená

function filtrPopHtml() {
  return '<div class="filtr-pop-hlava"><span class="filtr-pop-nazev">Zaměření</span>' +
    (filtrOblasti.length ? '<button type="button" class="odkaz-tlacitko" data-filtr-zrusit="1">Zrušit filtr</button>' : "") +
    '</div><div class="filtr-pop-volby">' +
    OBLASTI_SEZNAM.map(o => volbaHtml({ "data-filtr-oblast": o.id }, filtrOblasti.indexOf(o.id) >= 0,
      '<span class="volba-nazev">' + esc(o.nazev) + "</span>")).join("") + "</div>";
}

function zavriFiltrPop(vratitFokus) {
  const pop = document.getElementById("filtr-pop");
  if (pop) pop.hidden = true;
  const b = filtrPopKey && document.querySelector('button[data-filtr-oblasti="' + filtrPopKey + '"]');
  if (b) {
    b.setAttribute("aria-expanded", "false");
    if (vratitFokus) b.focus();
  }
  filtrPopKey = null;
}

function umistiFiltrPop(b) {
  const pop = document.getElementById("filtr-pop");
  const r = b.getBoundingClientRect();
  const sirka = pop.offsetWidth;
  const vlevo = Math.max(16, Math.min(r.left, document.documentElement.clientWidth - sirka - 16));
  pop.style.left = (vlevo + window.scrollX) + "px";
  pop.style.top = (r.bottom + 6 + window.scrollY) + "px";
}

function otevriFiltrPop(b) {
  let pop = document.getElementById("filtr-pop");
  if (!pop) {
    pop = document.createElement("div");
    pop.id = "filtr-pop";
    pop.className = "filtr-pop";
    pop.setAttribute("role", "group");
    pop.setAttribute("aria-label", "Filtr podle zaměření");
    document.body.appendChild(pop);
  }
  filtrPopKey = b.dataset.filtrOblasti;
  b.setAttribute("aria-expanded", "true");
  pop.innerHTML = filtrPopHtml();
  pop.hidden = false;
  umistiFiltrPop(b);
  const prvni = pop.querySelector("button");
  if (prvni) prvni.focus();
}

// Po změně filtru se překreslí všechny seznamy (filtr je společný) a bublina
// zůstane otevřená u své ikonky.
function zmenFiltrOblasti(novy) {
  filtrOblasti = novy;
  const key = filtrPopKey;
  vykresliZdroje();
  const pop = document.getElementById("filtr-pop");
  const b = key && document.querySelector('button[data-filtr-oblasti="' + key + '"]');
  if (pop && !pop.hidden && b && !b.hidden) {
    b.setAttribute("aria-expanded", "true");
    const fokus = document.activeElement && document.activeElement.dataset
      ? document.activeElement.dataset.filtrOblast : null;
    pop.innerHTML = filtrPopHtml();
    umistiFiltrPop(b);
    const znovu = fokus && pop.querySelector('[data-filtr-oblast="' + fokus + '"]');
    (znovu || pop.querySelector("button") || b).focus();
  } else if (pop && !pop.hidden) {
    zavriFiltrPop(false);
  }
}

function initFiltrOblasti() {
  document.addEventListener("click", e => {
    const ikona = e.target.closest("button[data-filtr-oblasti]");
    if (ikona) {
      const otevreno = filtrPopKey === ikona.dataset.filtrOblasti;
      zavriFiltrPop(false);
      if (!otevreno) otevriFiltrPop(ikona);
      return;
    }
    const volba = e.target.closest("button[data-filtr-oblast]");
    if (volba) {
      const id = volba.dataset.filtrOblast;
      zmenFiltrOblasti(filtrOblasti.indexOf(id) >= 0
        ? filtrOblasti.filter(o => o !== id)
        : OBLASTI_SEZNAM.map(o => o.id).filter(o => o === id || filtrOblasti.indexOf(o) >= 0));
      return;
    }
    if (e.target.closest("button[data-filtr-zrusit]")) {
      zmenFiltrOblasti([]);
      return;
    }
    if (filtrPopKey && !e.target.closest("#filtr-pop")) zavriFiltrPop(false);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && filtrPopKey) zavriFiltrPop(true);
  });
  window.addEventListener("resize", () => { if (filtrPopKey) zavriFiltrPop(false); });
  window.addEventListener("hashchange", () => { if (filtrPopKey) zavriFiltrPop(false); });
}

/* ========== Měsíc v IP a IT (digest.json) ========== */

// Klíč zdroje pouštíme do class jen z uzavřeného seznamu – ať se přes data
// z JSONu nedá do stránky propašovat cizí třída.
const SRC_KEYS = FEEDS.map(f => f.key);

// Zdroj tématu jako štítek: barevná zkratka soudu (u článků zkratka
// časopisu, IIC, GRUR Int…), název a šipka ven.
function digestSource(s) {
  const key = SRC_KEYS.indexOf(s.src) >= 0 ? s.src : "";
  const label = key === "journals" && s.tag ? s.tag : s.label;
  const inner = '<span class="digest-source-label' + (key ? " ico-" + key : "") + '">' + esc(label || "") + "</span>" +
    '<span class="digest-source-titul">' + esc(s.title || "") + "</span>";
  const href = safeHref(s.link || "");
  return href
    ? '<a class="digest-source" href="' + href + '" target="_blank" rel="noopener">' + inner +
      '<span class="digest-source-sipka" aria-hidden="true">↗</span></a>'
    : '<span class="digest-source">' + inner + "</span>";
}

function renderDigest(data) {
  const container = document.getElementById("feed-digest");
  if (!data || !Array.isArray(data.blocks) || data.blocks.length === 0) {
    container.innerHTML = '<p class="feed-empty">Přehled zatím není k dispozici.</p>';
    return;
  }
  // Nad tématy období přehledu a z kolika položek vybíral; na telefonu
  // je období místo popisu stránky.
  const from = czDate(data.from), to = czDate(data.to);
  const obdobi = from && to ? from + " – " + to : "";
  const meta = document.getElementById("digest-meta");
  if (meta) {
    const casti = [];
    if (obdobi) casti.push('<span class="digest-obdobi">' + esc(obdobi) + "</span>");
    if (data.total) {
      casti.push("<span>z " + data.total + (data.total === 1 ? " položky" : " položek") +
        (data.covered ? ", " + data.covered + " v přehledu" : "") + "</span>");
    }
    meta.innerHTML = casti.join(TECKA);
    meta.hidden = !casti.length;
  }
  const obdobiM = document.getElementById("digest-obdobi-m");
  if (obdobiM) obdobiM.textContent = obdobi;
  // Přehled celý píše AI – řekne to hned nahoře, i na telefonu.
  let html = '<p class="ai-poznamka ai-poznamka-nahore">' + IKONA_AI + " Přehled napsal automaticky model " +
    "Gemini ze shrnutí rozhodnutí a článků. Před zveřejněním ho nekontroluji, takže může obsahovat chyby.</p>";
  html += '<div class="digest-bloky" ai-disclosure="ai-generated">';
  data.blocks.forEach(b => {
    html += '<div class="digest-block">';
    html += '<h3 class="digest-title">' + esc(b.title || "") + "</h3>";
    html += '<p class="digest-text">' + esc(b.text || "") + "</p>";
    const sources = Array.isArray(b.sources) ? b.sources : [];
    if (sources.length) {
      html += '<div class="digest-sources">' + sources.map(digestSource).join("") + "</div>";
    }
    html += "</div>";
  });
  html += "</div>";
  container.innerHTML = html;
}

/* ========== Kalendář jednání (hearings.json) ========== */
// Jednání MS a VS Praha v agendě duševního vlastnictví. Dva pohledy:
// „3 týdny" (mřížka ve stylu Google Kalendáře, detail jako bublina vedle
// štítku) a „Seznam" nadcházejících jednání po dnech. Na telefonu je
// vidět jen seznam.
const CAL_DOWS = ["Po", "Út", "St", "Čt", "Pá"];
const DNY = ["Neděle", "Pondělí", "Úterý", "Středa", "Čtvrtek", "Pátek", "Sobota"];
const MESICE = ["ledna", "února", "března", "dubna", "května", "června", "července",
                "srpna", "září", "října", "listopadu", "prosince"];
// Kalendář neukazuje měsíc, ale okno tří týdnů, které začíná tímhle
// týdnem: minulé týdny už si nikdo nevypisuje a soudy stejně vypisují
// jednání jen zhruba na dva týdny dopředu. Šipky posouvají o týden,
// takže do minulosti se dá dojít, když je potřeba.
const CAL_TYDNU = 3;
const CAL_POSUN_DNU = 7;

let calData = null;      // obsah hearings.json
let calStart = null;     // pondělí prvního zobrazeného týdne (Date)
let calPohled = "mesic"; // mesic | seznam
let calSoudy = { MS: true, VS: true };
let calPopKey = null;    // co je rozkliknuté: "datum#idx"
let calJenSledovana = false; // filtr „Sledovaná“ v liště kalendáře

// ISO datum z lokálního Date – toISOString by přes UTC ukrajovalo den.
function isoOf(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}

// Pondělí týdne, do kterého datum spadá.
function mondayOf(d) {
  const p = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  p.setDate(p.getDate() - ((p.getDay() + 6) % 7));
  return p;
}


// Výchozí okno: začíná pondělím tohoto týdne.
function calDefaultStart() {
  return mondayOf(new Date());
}

// „21. 9. – 9. 10. 2026"; rok u začátku jen tehdy, když se okno láme přes něj.
function calRangeLabel(od, do_) {
  const den = d => d.getDate() + ". " + (d.getMonth() + 1) + ".";
  const zacatek = den(od) + (od.getFullYear() === do_.getFullYear()
    ? "" : " " + od.getFullYear());
  return zacatek + " – " + den(do_) + " " + do_.getFullYear();
}

// Datum z ISO řetězce v místním čase (new Date("2026-09-29") by bralo UTC).
function dateOf(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(y, m - 1, d);
}

// „Úterý 29. září"
function denNazev(iso) {
  const d = dateOf(iso);
  return DNY[d.getDay()] + " " + d.getDate() + ". " + MESICE[d.getMonth()];
}

// „dnes", „zítra", „za 4 dny"
function zaKolik(iso) {
  const dny = Math.round((dateOf(iso) - dateOf(isoOf(new Date()))) / 864e5);
  if (dny === 0) return "dnes";
  if (dny === 1) return "zítra";
  return "za " + tvar(dny, "den", "dny", "dní");
}

// „9:30" vs „10:00" se řetězcově řadí špatně (dokumenty píšou i jednocifernou
// hodinu), proto porovnáváme minuty od půlnoci; jednání bez času jdou na konec.
function minutesOf(hodina) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hodina || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : 24 * 60 + 1;
}


// Jednání po aplikaci filtrů, seskupená podle ISO data.
function calEventsByDay() {
  const byDay = {};
  (calData.jednani || []).forEach(j => {
    if (!j || !j.datum || !calSoudy[j.soud] || !j.ip) return;
    if (calJenSledovana && !jeSledovane(j)) return;
    (byDay[j.datum] = byDay[j.datum] || []).push(j);
  });
  Object.values(byDay).forEach(list => list.sort(
    (a, b) => minutesOf(a.hodina) - minutesOf(b.hodina) ||
      String(a.spz || "").localeCompare(String(b.spz || ""), "cs")));
  return byDay;
}

// Jméno sporu („OSA v. BH Drink") počítá scraper; starší data ho nemají,
// tak padáme zpátky na spisovou značku.
function caseName(j) {
  return j.nazev || j.spz || "Jednání";
}

function infosoudUrl(j) {
  const court = (calData.courts || {})[j.soud] || {};
  // Rejstřík musí jít malými písmeny (druhVeci=co), jinak InfoSoud řízení
  // nenajde.
  return "https://infosoud.gov.cz/InfoSoud/detail-rizeni?typOrganizace=VSECHNY_KRAJE" +
    "&druhOrganizace=" + encodeURIComponent(court.infosoud_org || "") +
    "&cisloSenatu=" + encodeURIComponent(j.cislo_senatu) +
    "&druhVeci=" + encodeURIComponent(String(j.rejstrik || "").toLowerCase()) +
    "&bcVec=" + encodeURIComponent(j.bc) +
    "&rocnik=" + encodeURIComponent(j.rocnik);
}


function courtName(j) {
  const court = (calData.courts || {})[j.soud] || {};
  return court.nazev || j.soud;
}

// Štítek v mřížce: barevná tečka soudu, čas a jméno sporu bez „a další"
// (celé je v title a v bublině).
function chipHtml(j, iso, idx) {
  const chip = j.soud === "MS" ? "cal-chip-ms" : "cal-chip-vs";
  return '<button type="button" class="cal-chip ' + chip +
    '" data-date="' + iso + '" data-idx="' + idx + '" aria-expanded="false" title="' +
    esc(caseName(j) + (j.spz ? " · " + j.spz : "")) + '">' +
    '<span class="cal-dot"></span>' +
    (j.hodina ? '<span class="cal-chip-time">' + esc(j.hodina) + "</span>" : "") +
    '<span class="cal-chip-name">' + esc(caseName(j).replace(/ a další$/, "")) + "</span></button>";
}

function renderCalGrid() {
  const byDay = calEventsByDay();
  const start = new Date(calStart);
  const todayIso = isoOf(new Date());

  // Víkendy soudy nezasedají – mřížka má jen pracovní dny.
  let html = CAL_DOWS.map(d => '<div class="cal-dow">' + d + "</div>").join("");
  for (let w = 0; w < CAL_TYDNU; w++) {
    for (let i = 0; i < 5; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + w * 7 + i);
      const iso = isoOf(d);
      const cls = ["cal-day"];
      if (iso === todayIso) cls.push("today");
      else if (iso < todayIso) cls.push("past");
      // U prvního dne v měsíci patří k číslu i měsíc – jinak by „1" nešlo zařadit.
      const cislo = d.getDate() === 1 ? "1. " + (d.getMonth() + 1) + "." : d.getDate();
      html += '<div class="' + cls.join(" ") + '" data-sloupec="' + i + '" data-tyden="' + w + '">' +
        '<div class="cal-daynum"><span' + (iso === todayIso ? ' aria-label="dnes ' + cislo + '"' : "") + ">" +
        cislo + "</span></div>" +
        (byDay[iso] || []).map((j, idx) => chipHtml(j, iso, idx)).join("") + "</div>";
    }
  }
  const konec = new Date(start);
  konec.setDate(start.getDate() + (CAL_TYDNU - 1) * 7 + 4);
  document.getElementById("cal-grid").innerHTML = html;
  document.getElementById("cal-title").textContent = calRangeLabel(start, konec);
  document.getElementById("cal-today").hidden = isoOf(calStart) === isoOf(calDefaultStart());
}

// Dokdy soudy zveřejnily přehled: konec nejpozdějšího období ze
// staženích přehledů, bez něj datum posledního jednání.
function zverejnenoDo() {
  let konec = "";
  Object.values(calData.courts || {}).forEach(c => {
    Object.values(c.useky || {}).forEach(u => {
      if (u && u.obdobi && u.obdobi.do > konec) konec = u.obdobi.do;
    });
  });
  if (!konec) (calData.jednani || []).forEach(j => { if (j.datum > konec) konec = j.datum; });
  return konec;
}

// Seznam jen nadcházejících jednání (proběhlá jsou v pohledu 3 týdny).
function renderCalSeznam() {
  const byDay = calEventsByDay();
  const todayIso = isoOf(new Date());
  const dny = Object.keys(byDay).sort().filter(d => d >= todayIso);
  let html = dny.map(iso => '<div class="cal-den"><div class="cal-den-hlava">' +
    '<span class="cal-den-nazev">' + esc(denNazev(iso)) + "</span>" +
    '<span class="cal-den-rel">' + esc(zaKolik(iso) + " · " + byDay[iso].length + " jednání") + "</span></div>" +
    byDay[iso].map((j, idx) => {
      const soud = j.soud === "MS" ? "ms" : "vs";
      const url = esc(infosoudUrl(j));
      const meta = ['<span class="cal-soud cal-soud-' + soud + '" title="' + esc(courtName(j)) + '">' + esc(j.soud) + "</span>"];
      if (j.spz) meta.push('<span class="cal-spz">' + esc(j.spz) + "</span>");
      if (j.predseda) meta.push('<span class="cal-predseda" aria-hidden="true">·</span><span class="cal-predseda">' + esc(j.predseda) + "</span>");
      if (j.sin) meta.push('<span aria-hidden="true">·</span><span>síň ' + esc(j.sin) + "</span>");
      return '<div class="cal-radek"><span class="cal-radek-cas">' + esc(j.hodina || "–") + "</span>" +
        '<div class="cal-radek-telo"><div class="cal-radek-nazev">' + esc(caseName(j)) + "</div>" +
        '<div class="cal-radek-meta">' + meta.join("") + "</div></div>" +
        '<div class="cal-radek-akce"><a class="odkaz" href="' + url + '" target="_blank" rel="noopener">InfoSoud ↗</a>' +
        (j.uid ? '<button type="button" class="odkaz cal-ics" data-date="' + iso + '" data-idx="' + idx +
          '" title="Uložit tohle jednání jako událost do vlastního kalendáře">.ics</button>' : "") +
        pinHtml(j, "cal-pin") + "</div>" +
        '<a class="cal-radek-ikona" href="' + url + '" target="_blank" rel="noopener" title="Otevřít v InfoSoudu" ' +
        'aria-label="Otevřít v InfoSoudu"><svg class="nav-ico" aria-hidden="true"><use href="#icon-court"></use></svg></a></div>';
    }).join("") + "</div>").join("");
  if (!dny.length) html = '<p class="feed-empty">Žádná nadcházející jednání soudy zatím nezveřejnily.</p>';
  const doKdy = zverejnenoDo();
  if (doKdy) {
    const d = dateOf(doKdy);
    html += '<div class="cal-pozn">Soudy zatím zveřejnily jednání do ' + d.getDate() + ". " + (d.getMonth() + 1) +
      ". Přehled na další dny přibude, až ho vydají.</div>";
  }
  document.getElementById("cal-seznam").innerHTML = html;
}

// Počty nadcházejících jednání u štítků soudů (bez ohledu na filtr).
function renderCalPocty() {
  const todayIso = isoOf(new Date());
  ["MS", "VS"].forEach(s => {
    const el = document.getElementById("cal-pocet-" + s);
    if (el) el.textContent = (calData.jednani || []).filter(j => j && j.ip && j.soud === s && j.datum >= todayIso).length;
  });
}

// Co se s jednáním stalo od minulého přehledu. Scraper porovnává každý
// nový přehled s tím, co už má, a změny i s popisem ukládá do hearings.json.
function zmenaText(z) {
  const popis = z.popis || z.typ;
  if (z.typ === "presun") return popis + " z " + czDate(z.z);
  if (z.typ === "cas" || z.typ === "sin") return popis + " (dřív " + z.z + ")";
  return popis;
}

function zmenyJednani(j) {
  return (calData.zmeny || []).filter(z =>
    z.soud === j.soud && z.spz === j.spz && z.datum === j.datum);
}

/* ========== Sledovaná řízení ========== */
// Řízení si člověk připne špendlíkem u jednání nebo přidá podle spisové
// značky (i když zatím nemá nařízené jednání). Seznam je uložený v Clerku
// vedle výběru jako user.unsafeMetadata.owl_rizeni:
// [{"soud":"MS","spz":"9 C 10/2024","nazev":"Intergram – vysílání"}]; vlastní
// název je nepovinný, bez něj se řízení jmenuje podle sporu z přehledu soudu.
// Lišta u kalendáře ukazuje u každého řízení další jednání z hearings.json
// a průběh řízení z InfoSoudu (přes api/infosoud.js – prohlížeč se na
// InfoSoud zeptat nemůže): zahájení, „…" a poslední tři události.
const SLED_SOUDY = ["MS", "VS"];
const SPZ_RE = /^(\d{1,4}) ([A-Za-z]{1,6}) (\d{1,6})\/(\d{4})$/;
const SLED_NAHORE = 3;            // kolik posledních událostí je vidět vždy

let sledovana = [];               // [{soud, spz}], nejnověji přidané nahoře
let sledChyba = "";               // nepovedené uložení
let sledRozbalene = {};           // klíč -> true, když je vidět celá historie
let sledPrejmenovava = null;      // klíč řízení, kterému se právě píše název
const SLED_NAZEV_MAX = 80;
const sledHistorie = {};          // klíč -> {stav: "nacitam"|"ok"|"chyba", data}

function klicRizeni(o) {
  return o.soud + "|" + o.spz;
}

function jeSledovane(j) {
  return sledovana.some(s => s.soud === j.soud && s.spz === j.spz);
}

// „9  c 10 / 2024" -> „9 C 10/2024"; null, když to značka není. Rejstřík
// se píše jako v přehledech soudu (C, Cm, Cmo, Nc…).
function normalizujSpz(text) {
  const t = String(text || "").trim().replace(/\s*\/\s*/, "/").replace(/\s+/g, " ");
  const m = SPZ_RE.exec(t);
  if (!m) return null;
  const r = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
  return Number(m[1]) + " " + r + " " + Number(m[3]) + "/" + m[4];
}

function nactiSledovana(user) {
  const ulozene = user && (user.unsafeMetadata || {}).owl_rizeni;
  if (!Array.isArray(ulozene)) return [];
  const vysledek = [];
  ulozene.forEach(s => {
    const spz = s && normalizujSpz(s.spz);
    if (!spz || SLED_SOUDY.indexOf(s.soud) < 0) return;
    if (vysledek.some(x => x.soud === s.soud && x.spz === spz)) return;
    const nazev = typeof s.nazev === "string" ? s.nazev.trim().slice(0, SLED_NAZEV_MAX) : "";
    vysledek.push(nazev ? { soud: s.soud, spz, nazev } : { soud: s.soud, spz });
  });
  return vysledek;
}

// Uloží seznam do účtu. Web se změní hned; když uložení selže, vrátí se
// předchozí stav a lišta řekne proč.
function ulozSledovana(novy) {
  const user = clerk && clerk.user;
  if (!user) return;
  const predtim = sledovana;
  sledovana = novy;
  sledChyba = "";
  prekresliSledovani();
  const meta = Object.assign({}, user.unsafeMetadata);
  if (novy.length) meta.owl_rizeni = novy;
  else delete meta.owl_rizeni;
  user.update({ unsafeMetadata: meta }).catch(() => {
    sledovana = predtim;
    sledChyba = "Nepodařilo se uložit – zkuste to znovu.";
    prekresliSledovani();
  });
}

function prepniSledovani(soud, spz) {
  const k = soud + "|" + spz;
  if (sledovana.some(s => klicRizeni(s) === k)) ulozSledovana(sledovana.filter(s => klicRizeni(s) !== k));
  else ulozSledovana([{ soud, spz }].concat(sledovana));
}

// Po změně seznamu: lišta, špendlíky a při filtru „Sledovaná" i kalendář.
// Bez filtru se mřížka nepřekresluje, ať nezmizí otevřená bublina.
function prekresliSledovani() {
  if (!calData) return;
  if (calJenSledovana) redrawCal();
  else {
    renderCalSeznam();
    document.querySelectorAll("#cal-pop .cal-pin").forEach(b => {
      const [soud, spz] = b.dataset.pin.split("|");
      nastavPin(b, sledovana.some(s => s.soud === soud && s.spz === spz));
    });
  }
  renderSled();
}

function nastavPin(b, zapnuto) {
  b.setAttribute("aria-pressed", String(zapnuto));
  b.title = zapnuto ? "Přestat sledovat řízení" : "Sledovat řízení";
}

function pinHtml(j, trida) {
  if (!j.spz) return "";
  const zapnuto = jeSledovane(j);
  return '<button type="button" class="' + trida + '" data-pin="' + esc(klicRizeni(j)) + '" aria-pressed="' + zapnuto +
    '" aria-label="Sledovat řízení" title="' + (zapnuto ? "Přestat sledovat řízení" : "Sledovat řízení") + '">' +
    '<svg class="nav-ico" aria-hidden="true"><use href="#icon-pripinacek"></use></svg></button>';
}

// Jednání sledovaného řízení z hearings.json (bez ohledu na filtry).
function jednaniRizeni(s) {
  return (calData.jednani || []).filter(j => j && j.soud === s.soud && j.spz === s.spz && j.datum)
    .sort((a, b) => a.datum.localeCompare(b.datum) || minutesOf(a.hodina) - minutesOf(b.hodina));
}

// Údaje pro odkaz na InfoSoud i u řízení, které v hearings.json není.
function rizeniProOdkaz(s) {
  const m = SPZ_RE.exec(s.spz);
  return { soud: s.soud, cislo_senatu: m[1], rejstrik: m[2], bc: m[3], rocnik: m[4] };
}

function nactiHistorii(s) {
  const k = klicRizeni(s);
  if (sledHistorie[k]) return;
  sledHistorie[k] = { stav: "nacitam" };
  fetch("/api/infosoud?soud=" + encodeURIComponent(s.soud) + "&spz=" + encodeURIComponent(s.spz))
    .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(data => { sledHistorie[k] = { stav: "ok", data }; },
          e => { console.warn("InfoSoud " + k + ":", e); sledHistorie[k] = { stav: "chyba" }; })
    .then(() => { if (sledovana.some(x => klicRizeni(x) === k)) renderSled(); });
}

// „15. 3." v letošním roce, jinak „15. 3. 2021".
function kratkeDatum(iso) {
  const d = dateOf(iso);
  return d.getDate() + ". " + (d.getMonth() + 1) + "." +
    (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "");
}

// Průběh řízení: události z InfoSoudu a jednání z přehledů soudu.
// Delší historie se zkrátí na první položku, „…" a poslední tři.
function historieHtml(s) {
  const k = klicRizeni(s);
  const h = sledHistorie[k];
  if (!h || h.stav === "nacitam") return '<p class="sled-pozn">Načítám průběh z InfoSoudu…</p>';
  if (h.stav === "chyba") return '<p class="sled-pozn">Průběh řízení se z InfoSoudu teď nepodařilo načíst.</p>';
  const dnes = isoOf(new Date());
  const polozky = (h.data.udalosti || []).map(u => ({ datum: u.datum, text: u.nazev, zruseno: u.zruseno }));
  // Nařízení jednání v InfoSoudu nese den, kdy ho soud nařídil; samo
  // jednání (den a čas) je z přehledu soudu.
  jednaniRizeni(s).forEach(j => polozky.push({ datum: j.datum, text: "Jednání" + (j.hodina ? " v " + j.hodina : "") }));
  polozky.sort((a, b) => a.datum.localeCompare(b.datum));
  if (!polozky.length) {
    return '<p class="sled-pozn">' + (h.data.nalezeno ? "InfoSoud k řízení zatím nemá žádné události."
      : "InfoSoud řízení s touto značkou nenašel.") + "</p>";
  }
  const li = p => '<li class="' + (p.datum >= dnes ? "sled-bude" : "") + (p.zruseno ? " sled-zruseno" : "") + '">' +
    '<span class="sled-datum">' + esc(kratkeDatum(p.datum)) + "</span> " + esc(p.text) + "</li>";
  let html;
  const skryto = polozky.length - 1 - SLED_NAHORE;
  if (skryto <= 0) html = polozky.map(li).join("");
  else if (sledRozbalene[k]) {
    html = polozky.map(li).join("") + '<li class="sled-vic"><button type="button" data-rozbal="' + esc(k) +
      '">Sbalit historii</button></li>';
  } else {
    html = li(polozky[0]) + '<li class="sled-vic"><button type="button" data-rozbal="' + esc(k) +
      '" title="Zobrazit celou historii">… ' + esc(tvar(skryto, "další úkon", "další úkony", "dalších úkonů")) +
      "</button></li>" + polozky.slice(-SLED_NAHORE).map(li).join("");
  }
  return '<ul class="sled-historie">' + html + "</ul>";
}

function sledKartaHtml(s) {
  const k = klicRizeni(s);
  const jednani = jednaniRizeni(s);
  const posledni = jednani[jednani.length - 1];
  const dnes = isoOf(new Date());
  const dalsi = jednani.find(j => j.datum >= dnes);
  const url = infosoudUrl(posledni || rizeniProOdkaz(s));
  const puvodni = posledni ? caseName(posledni) : "Řízení " + s.spz;
  // Při přejmenování je místo názvu pole; Enter nebo odchod z pole uloží,
  // Esc vrátí původní, prázdné pole vrátí název podle sporu.
  const nazev = sledPrejmenovava === k
    ? '<form class="sled-jmeno" data-jmeno="' + esc(k) + '"><input class="sled-jmeno-pole" maxlength="' + SLED_NAZEV_MAX +
      '" value="' + esc(s.nazev || "") + '" placeholder="' + esc(puvodni) + '" aria-label="Vlastní název řízení"></form>'
    : '<a class="sled-nazev" href="' + esc(url) + '" target="_blank" rel="noopener" title="' +
      esc(s.nazev ? puvodni + " – otevřít v InfoSoudu" : "Otevřít v InfoSoudu") + '">' + esc(s.nazev || puvodni) + "</a>";
  let html = '<div class="sled-karta" data-k="' + esc(k) + '"><div class="sled-karta-hlava">' +
    '<button type="button" class="sled-uchop" data-uchop="' + esc(k) + '" aria-label="Přesunout (šipky nahoru a dolů)" ' +
    'title="Přetažením změníte pořadí"><svg class="nav-ico" aria-hidden="true"><use href="#icon-grip"></use></svg></button>' +
    "<div>" + nazev +
    '<div class="cal-radek-meta"><span class="cal-soud cal-soud-' + s.soud.toLowerCase() + '">' + esc(s.soud) + "</span>" +
    '<span class="cal-spz">' + esc(s.spz) + "</span>" +
    "</div></div>" +
    '<button type="button" class="sled-ikona" data-prejmenuj="' + esc(k) + '" aria-label="Přejmenovat" title="Přejmenovat">' +
    '<svg class="nav-ico" aria-hidden="true"><use href="#icon-pencil"></use></svg></button>' +
    '<button type="button" class="sled-ikona" data-pin="' + esc(k) + '" aria-label="Přestat sledovat" title="Přestat sledovat">' +
    '<svg class="nav-ico" aria-hidden="true"><use href="#icon-x"></use></svg></button></div>';
  if (dalsi) {
    const zmena = zmenyJednani(dalsi).some(z => z.typ !== "nove");
    html += '<div class="sled-dalsi"><span class="sled-kdy">' + esc(kratkeDatum(dalsi.datum) + (dalsi.hodina ? " " + dalsi.hodina : "")) +
      '</span><span class="sled-rel">' + esc(zaKolik(dalsi.datum) + (dalsi.sin ? " · síň " + dalsi.sin : "")) + "</span>" +
      (zmena ? '<span class="cal-zmena">změna</span>' : "") + "</div>";
  }
  return html + historieHtml(s) + "</div>";
}

// Kostra lišty – vkládá ji renderKalendar, obsah plní renderSled.
function sledHtml() {
  return '<aside class="sled" id="sled" aria-labelledby="sled-titul">' +
    '<div class="sled-hlava"><h3 class="sled-titul" id="sled-titul">' +
      '<svg class="nav-ico" aria-hidden="true"><use href="#icon-pripinacek"></use></svg>Sledovaná řízení' +
      '<span class="sled-pocet" id="sled-pocet"></span></h3>' +
      '<button type="button" class="sled-plus" id="sled-plus" aria-expanded="false" aria-controls="sled-pridat" ' +
        'aria-label="Přidat řízení" title="Sledovat řízení podle spisové značky">' +
        '<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"></path>' +
        '<path class="sled-plus-svisla" d="M12 5v14"></path></svg></button></div>' +
    '<form class="sled-pridat" id="sled-pridat" hidden>' +
      '<div class="sled-pridat-radek">' +
        '<span class="sled-select"><select id="sled-soud" aria-label="Soud">' +
          SLED_SOUDY.map(s => "<option>" + s + "</option>").join("") + "</select></span>" +
        '<input id="sled-spz" placeholder="41 Cm 12/2026" autocomplete="off" aria-label="Spisová značka">' +
        '<button type="submit" class="btn btn-hlavni">Přidat</button></div>' +
      '<p class="sled-pozn" id="sled-hlaska" hidden></p></form>' +
    '<div class="sled-seznam" id="sled-seznam"></div></aside>';
}

function renderSled() {
  const el = document.getElementById("sled-seznam");
  if (!el) return;
  // Během přetahování se nepřekresluje (karta by zmizela pod prstem);
  // co mezitím přišlo, se vykreslí po puštění.
  if (sledTah) { sledTah.prekreslit = true; return; }
  document.getElementById("sled-pocet").textContent = sledovana.length || "";
  sledovana.forEach(nactiHistorii);
  let html = sledChyba ? '<p class="sled-chyba">' + esc(sledChyba) + "</p>" : "";
  html += sledovana.length ? sledovana.map(sledKartaHtml).join("")
    : '<p class="sled-prazdno">Zatím nic nesledujete. Připněte jednání špendlíkem, nebo přidejte řízení podle spisové značky tlačítkem +.</p>';
  // Rozepsaný název přežije překreslení (např. když dorazí historie).
  const pole = el.querySelector(".sled-jmeno-pole");
  const rozepsano = pole && sledPrejmenovava ? { text: pole.value, aktivni: document.activeElement === pole } : null;
  el.innerHTML = html;
  const nove = rozepsano && el.querySelector(".sled-jmeno-pole");
  if (nove) {
    nove.value = rozepsano.text;
    if (rozepsano.aktivni) nove.focus();
  }
}

function sledFormular(otevrit) {
  const form = document.getElementById("sled-pridat");
  form.hidden = !otevrit;
  document.getElementById("sled-plus").setAttribute("aria-expanded", String(otevrit));
  document.getElementById("sled-hlaska").hidden = true;
  if (otevrit) document.getElementById("sled-spz").focus();
}

function sledPridej(e) {
  e.preventDefault();
  const pole = document.getElementById("sled-spz");
  const hlaska = document.getElementById("sled-hlaska");
  const spz = normalizujSpz(pole.value);
  if (!spz) {
    hlaska.textContent = "Zadejte značku ve tvaru 41 Cm 12/2026.";
    hlaska.hidden = false;
    pole.focus();
    return;
  }
  const soud = document.getElementById("sled-soud").value;
  if (!sledovana.some(s => s.soud === soud && s.spz === spz)) ulozSledovana([{ soud, spz }].concat(sledovana));
  pole.value = "";
  sledFormular(false);
}

// Uloží vlastní název (prázdný = zpět na název podle sporu).
function sledPrejmenuj(k, text) {
  if (sledPrejmenovava !== k) return;
  sledPrejmenovava = null;
  const nazev = String(text || "").trim().slice(0, SLED_NAZEV_MAX);
  const s = sledovana.find(x => klicRizeni(x) === k);
  if (!s || (s.nazev || "") === nazev) { renderSled(); return; }
  ulozSledovana(sledovana.map(x => {
    if (x !== s) return x;
    return nazev ? { soud: x.soud, spz: x.spz, nazev } : { soud: x.soud, spz: x.spz };
  }));
}

/* Pořadí: kartu jde přetáhnout za úchyt (myší i prstem – pointer events,
   HTML5 drag and drop na dotykových displejích nefunguje), nebo úchyt
   vybrat a posouvat šipkami. Karty se přeskládávají rovnou v DOM, nové
   pořadí se uloží po puštění. */
let sledTah = null;               // {karta, id, prekreslit}

function sledPoradiZDom() {
  const klice = Array.from(document.querySelectorAll("#sled-seznam .sled-karta")).map(k => k.dataset.k);
  const nove = klice.map(k => sledovana.find(s => klicRizeni(s) === k)).filter(Boolean);
  if (nove.length !== sledovana.length) return;
  if (nove.some((s, i) => s !== sledovana[i])) ulozSledovana(nove);
}

function sledTahPosun(e) {
  if (!sledTah || e.pointerId !== sledTah.id) return;
  const karta = sledTah.karta;
  const ostatni = Array.from(karta.parentNode.querySelectorAll(".sled-karta")).filter(k => k !== karta);
  // Karta jde před první, jejíž střed je pod ukazatelem; jinak na konec.
  const pred = ostatni.find(k => {
    const r = k.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2;
  });
  if (pred) { if (karta.nextElementSibling !== pred) karta.parentNode.insertBefore(karta, pred); }
  else if (ostatni.length && karta !== karta.parentNode.lastElementChild) karta.parentNode.appendChild(karta);
}

function sledTahKonec(e) {
  if (!sledTah || e.pointerId !== sledTah.id) return;
  const { karta, prekreslit } = sledTah;
  sledTah = null;
  karta.classList.remove("sled-tazena");
  sledPoradiZDom();
  if (prekreslit) renderSled();
}

function sledPosluchaci() {
  const el = document.getElementById("sled-seznam");
  el.addEventListener("pointerdown", e => {
    const uchop = e.target.closest("[data-uchop]");
    if (!uchop || e.button !== 0 || sledovana.length < 2) return;
    e.preventDefault();
    uchop.setPointerCapture(e.pointerId);
    sledTah = { karta: uchop.closest(".sled-karta"), id: e.pointerId, prekreslit: false };
    sledTah.karta.classList.add("sled-tazena");
  });
  el.addEventListener("pointermove", sledTahPosun);
  el.addEventListener("pointerup", sledTahKonec);
  el.addEventListener("pointercancel", sledTahKonec);
  el.addEventListener("keydown", e => {
    const uchop = e.target.closest("[data-uchop]");
    if (!uchop || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const k = uchop.dataset.uchop;
    const i = sledovana.findIndex(s => klicRizeni(s) === k);
    const j = i + (e.key === "ArrowUp" ? -1 : 1);
    if (i < 0 || j < 0 || j >= sledovana.length) return;
    const nove = sledovana.slice();
    [nove[i], nove[j]] = [nove[j], nove[i]];
    ulozSledovana(nove);
    const znovu = el.querySelector('[data-uchop="' + CSS.escape(k) + '"]');
    if (znovu) znovu.focus();
  });
  el.addEventListener("submit", e => {
    const f = e.target.closest("[data-jmeno]");
    if (!f) return;
    e.preventDefault();
    sledPrejmenuj(f.dataset.jmeno, f.querySelector("input").value);
  });
  el.addEventListener("focusout", e => {
    const f = e.target.closest("[data-jmeno]");
    if (f) sledPrejmenuj(f.dataset.jmeno, e.target.value);
  });
  el.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !e.target.closest("[data-jmeno]")) return;
    // Esc nesmí zavřít i bublinu kalendáře.
    e.stopPropagation();
    sledPrejmenovava = null;
    renderSled();
  });
}

// Kliky ve sledování (špendlíky, lišta); true = klik vyřízený.
function sledKlik(e) {
  const pin = e.target.closest("[data-pin]");
  if (pin) {
    const i = pin.dataset.pin.indexOf("|");
    prepniSledovani(pin.dataset.pin.slice(0, i), pin.dataset.pin.slice(i + 1));
    return true;
  }
  const prejmenuj = e.target.closest("[data-prejmenuj]");
  if (prejmenuj) {
    sledPrejmenovava = prejmenuj.dataset.prejmenuj;
    renderSled();
    const pole = document.querySelector("#sled-seznam .sled-jmeno-pole");
    if (pole) { pole.focus(); pole.select(); }
    return true;
  }
  const rozbal = e.target.closest("[data-rozbal]");
  if (rozbal) {
    sledRozbalene[rozbal.dataset.rozbal] = !sledRozbalene[rozbal.dataset.rozbal];
    renderSled();
    return true;
  }
  if (e.target.closest("#sled-plus")) {
    sledFormular(document.getElementById("sled-pridat").hidden);
    return true;
  }
  return false;
}

/* ========== Jedno jednání jako .ics ========== */
// Celý kalendář se dá přihlásit z hearings.ics; tohle je pro jedno jednání,
// které si člověk chce prostě jen jednou hodit do svého kalendáře. Událost
// se vyřízne z hotového hearings.ics podle uid (scraper ho ukládá i do
// hearings.json), takže stažená událost je do písmene ta, kterou má
// přihlášený kalendář – a nic se tu neskládá podruhé.
// Stejně se z akce.ics vyřezávají jednotlivé akce (akStahniIcs).
const icsPromise = {};            // soubor -> promise s textem, stahuje se jednou

function fetchIcs(soubor) {
  if (!icsPromise[soubor]) {
    icsPromise[soubor] = fetch(soubor).then(r => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    });
  }
  return icsPromise[soubor];
}

// Vlastnosti celého kalendáře (jméno, popis, interval obnovy) do jedné
// události nepatří – klient by si podle nich založil nový kalendář.
const ICS_DROP_RE = /^(X-WR-CALNAME|X-WR-CALDESC|REFRESH-INTERVAL|X-PUBLISHED-TTL)/;

// Z textu kalendáře vyřízne jednu událost podle UID (to začíná `uid`
// a za ním je „@…“) i s hlavičkou kalendáře, ať jde otevřít samostatně.
function vyrizniUdalost(ics, uid) {
  const lines = ics.split(/\r?\n/);
  const uidAt = lines.findIndex(l => l.startsWith("UID:" + uid + "@"));
  if (uidAt < 0) throw new Error("událost " + uid + " v kalendáři není");
  let od = uidAt, do_ = uidAt;
  while (od > 0 && lines[od] !== "BEGIN:VEVENT") od--;
  while (do_ < lines.length && lines[do_] !== "END:VEVENT") do_++;

  // Hlavička = vše před první událostí, bez vlastností celého kalendáře
  // (i s jejich zalomenými pokračováními, která začínají mezerou).
  const head = [];
  let drop = false;
  for (const line of lines.slice(0, lines.indexOf("BEGIN:VEVENT"))) {
    if (line.startsWith(" ")) { if (!drop) head.push(line); continue; }
    drop = ICS_DROP_RE.test(line);
    if (!drop) head.push(line);
  }
  return head.concat(lines.slice(od, do_ + 1), ["END:VCALENDAR"]).join("\r\n") + "\r\n";
}

function icsForEvent(j) {
  return fetchIcs("hearings.ics").then(ics => vyrizniUdalost(ics, j.uid));
}

// „jednani-3-cmo-25-2026-2026-08-17.ics" – bez diakritiky a mezer, ať se
// jméno souboru přenese i tam, kde na ně nejsou zvyklí.
function icsFileName(j) {
  const zaklad = (j.spz || caseName(j)) + " " + (j.datum || "");
  return "jednani-" + zaklad.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^0-9A-Za-z]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() + ".ics";
}

function stahniIcs(j) {
  icsForEvent(j).then(text => {
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/calendar;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = icsFileName(j);
    // Kliknutí na pomocný odkaz nesmí probublat na dokument – tam ho čeká
    // posluchač, který zavírá bublinu s detailem, a ta by po stažení zmizela.
    a.addEventListener("click", e => e.stopPropagation());
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Odkaz na blob se ruší až po kliknutí, jinak by stahování nedoběhlo.
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }).catch(e => {
    console.error("Stažení .ics selhalo:", e);
    // Když jednotlivá událost nejde vyříznout, ať člověk dostane aspoň celý kalendář.
    window.open("hearings.ics", "_blank");
  });
}

// Jméno úseku z metadat soudu (scraper ho ukládá vedle období a zdroje
// přehledu). Civilní a obchodní úsek (MSPH ho od 16. 12. 2026 vydává
// zvlášť) jsou většina kalendáře a nepopisují se; správní soudnictví se
// ukáže, ať je jasné, proč je v IP kalendáři senát „15 A" – je to žaloba
// proti Úřadu průmyslového vlastnictví.
function usekNazev(j) {
  if (!j.usek || j.usek === "civilni" || j.usek === "obchodni") return "";
  const court = (calData.courts || {})[j.soud] || {};
  const meta = (court.useky || {})[j.usek] || {};
  return meta.nazev || j.usek;
}


// Detail jednání do bubliny (ve stylu Google Kalendáře): barva soudu,
// název sporu a kdy, pod tím soud se značkou, síň, předseda a účastníci.
// `datum` a `idx` nese tlačítko na stažení .ics – podle nich si ho
// posluchač zase najde.
function calPopHtml(j, datum, idx) {
  const soud = j.soud === "MS" ? "ms" : "vs";
  const ikona = id => '<svg class="nav-ico" aria-hidden="true"><use href="#' + id + '"></use></svg>';
  let html = '<div class="cal-pop-lista"><button type="button" class="cal-pop-close" aria-label="Zavřít" title="Zavřít">' +
    ikona("icon-x") + "</button></div>" +
    '<div class="cal-pop-hlava"><span class="cal-pop-barva cal-barva-' + soud + '"></span><div>' +
    '<h3 class="cal-pop-titul">' + esc(caseName(j)) + "</h3>" +
    '<div class="cal-pop-kdy">' + esc(denNazev(datum) + (j.hodina ? " · " + j.hodina : "")) + "</div></div></div>";

  const usek = usekNazev(j);
  const sub = [j.spz, usek].filter(Boolean).join(" · ");
  html += '<div class="cal-pop-radky">' + ikona("icon-court") +
    "<div><div>" + esc(courtName(j)) + "</div>" + (sub ? '<div class="cal-pop-sub">' + esc(sub) + "</div>" : "") + "</div>";
  if (j.sin) html += ikona("icon-pin") + "<div>Jednací síň " + esc(j.sin) + "</div>";
  if (j.predseda) html += ikona("icon-user") + "<div>" + esc(j.predseda) + "</div>";
  // Účastníci z dat; starší data je nemají, tak se rozdělí jméno sporu.
  let strany = (j.ucastnici || []).filter(Boolean);
  if (!strany.length && / v\. /.test(j.nazev || "") && !/ a další$/.test(j.nazev)) strany = j.nazev.split(" v. ");
  if (strany.length) html += ikona("icon-users") + "<div>" + strany.map(esc).join("<br>") + "</div>";
  html += "</div>";

  // „Nové jednání" se neukazuje – nové je v kalendáři skoro všechno;
  // zajímavé jsou jen přesuny a změny času nebo síně.
  const zmeny = zmenyJednani(j).filter(z => z.typ !== "nove");
  if (zmeny.length) {
    html += '<div class="cal-pop-zmeny">' + zmeny.map(z =>
      '<span class="cal-zmena">' + esc(zmenaText(z)) + "</span>").join("") + "</div>";
  }
  html += '<div class="cal-pop-akce"><a class="btn btn-hlavni" href="' + esc(infosoudUrl(j)) +
    '" target="_blank" rel="noopener">Otevřít v InfoSoudu ↗</a>';
  // Bez uid (starší data) není co vyříznout – tlačítko se nenabídne.
  if (j.uid) {
    html += '<button type="button" class="btn cal-ics" data-date="' + esc(datum) + '" data-idx="' + idx +
      '" title="Uložit tohle jednání jako událost do vlastního kalendáře">Stáhnout .ics</button>';
  }
  html += pinHtml(j, "cal-pin cal-pin-pop");
  return html + "</div>";
}

function closeCalPop() {
  calPopKey = null;
  const box = document.getElementById("cal-pop");
  if (box) { box.hidden = true; box.innerHTML = ""; }
  document.querySelectorAll(".cal-chip.is-open").forEach(el => {
    el.classList.remove("is-open");
    el.setAttribute("aria-expanded", "false");
  });
}

// Bublina stojí vedle dne: u pondělí až středy vpravo, u čtvrtka a pátku
// vlevo; v prvních dvou týdnech lícuje nahoře se štítkem, v posledním
// dole (roste nahoru). Do okna ji pak ještě dorovnáme.
function placeCalPop(anchor) {
  const box = document.getElementById("cal-pop");
  const den = anchor.closest(".cal-day");
  const s = document.getElementById("cal-shell").getBoundingClientRect();
  const a = anchor.getBoundingClientRect();
  const d = den.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const vpravo = Number(den.dataset.sloupec) < 3;
  let left = vpravo ? d.right - s.left + 8 : d.left - s.left - 8 - w;
  // V úzkém okně by vedle dne nezbylo místo – pak přes mřížku, ale v okně.
  const okno = document.documentElement.clientWidth;
  left = Math.max(8 - s.left, Math.min(left, okno - 8 - s.left - w));
  const nahoru = Number(den.dataset.tyden) >= CAL_TYDNU - 1;
  const top = nahoru ? a.bottom - s.top + 8 - h : a.top - s.top - 8;
  box.style.left = left + "px";
  box.style.top = top + "px";
}

function openCalPop(anchor) {
  const datum = anchor.dataset.date;
  const idx = Number(anchor.dataset.idx);
  const j = (calEventsByDay()[datum] || [])[idx];
  if (!j) return;
  closeCalPop();
  const box = document.getElementById("cal-pop");
  box.innerHTML = calPopHtml(j, datum, idx);
  box.hidden = false;
  placeCalPop(anchor);
  anchor.classList.add("is-open");
  anchor.setAttribute("aria-expanded", "true");
  calPopKey = datum + "#" + idx;
}

function redrawCal() {
  // Překreslením zmizí štítek, ke kterému byla bublina přišpendlená.
  closeCalPop();
  document.getElementById("cal-mesic").hidden = calPohled !== "mesic";
  document.getElementById("cal-seznam").hidden = calPohled !== "seznam";
  document.querySelectorAll("#cal-pohled button").forEach(b =>
    b.setAttribute("aria-pressed", String(b.dataset.pohled === calPohled)));
  renderCalGrid();
  renderCalSeznam();
}

function calShiftDays(delta) {
  const p = new Date(calStart);
  p.setDate(p.getDate() + delta);
  calStart = p;
  redrawCal();
}

function renderKalendar(data) {
  const container = document.getElementById("feed-kalendar");
  if (!data || !Array.isArray(data.jednani)) {
    container.innerHTML = '<p class="feed-empty">Kalendář jednání zatím není k dispozici.</p>';
    return;
  }
  calData = data;
  calStart = calDefaultStart();

  const stitek = (s, nazev) => '<button type="button" class="cal-key cal-key-' + s.toLowerCase() +
    '" data-soud="' + s + '" aria-pressed="true" title="Skrýt nebo zobrazit jednání ' + nazev + '">' +
    '<span class="cal-key-dot"></span><span>' + s + '</span><span class="cal-key-pocet" id="cal-pocet-' + s +
    '"></span></button>';
  // Vedle kalendáře lišta se sledovanými řízeními (v užším okně nad ním).
  container.innerHTML = '<div class="cal-rozlozeni"><div class="cal-hlavni">' +
    '<div class="cal-toolbar">' +
      '<div class="segment" id="cal-pohled" role="group" aria-label="Zobrazení">' +
        '<button type="button" data-pohled="mesic" aria-pressed="true">3 týdny</button>' +
        '<button type="button" data-pohled="seznam" aria-pressed="false">Seznam</button>' +
      "</div>" +
      // Klikací barevné štítky – legenda mřížky a filtr v jednom.
      stitek("MS", "Městského soudu v Praze") + stitek("VS", "Vrchního soudu v Praze") +
      '<button type="button" class="cal-key cal-key-sled" id="cal-jen-sled" aria-pressed="false" ' +
        'title="Ukázat jen jednání ve sledovaných řízeních">' +
        '<svg class="nav-ico" aria-hidden="true"><use href="#icon-pripinacek"></use></svg><span>Sledovaná</span></button>' +
    "</div>" +
    '<div class="cal-mesic" id="cal-mesic">' +
      '<div class="cal-nav">' +
        '<button type="button" id="cal-prev" aria-label="O týden zpět">‹</button>' +
        '<button type="button" id="cal-next" aria-label="O týden vpřed">›</button>' +
        '<span class="cal-title" id="cal-title"></span>' +
        '<button type="button" id="cal-today">Dnes</button>' +
      "</div>" +
      '<div class="cal-shell" id="cal-shell">' +
        '<div class="cal-grid" id="cal-grid"></div>' +
        '<div class="cal-pop" id="cal-pop" role="dialog" aria-label="Detail jednání" hidden></div>' +
      "</div>" +
    "</div>" +
    '<div class="cal-seznam" id="cal-seznam"></div></div>' +
    sledHtml() + "</div>";

  // Na telefonu není poznámka pod seznamem – dokdy soudy jednání
  // zveřejnily, stojí v popisu stránky.
  const info = document.getElementById("cal-info-m");
  const doKdy = zverejnenoDo();
  if (info && doKdy) {
    const d = dateOf(doKdy);
    info.textContent = " Zveřejněno do " + d.getDate() + ". " + (d.getMonth() + 1) + ".";
  }

  document.getElementById("cal-prev")
    .addEventListener("click", () => calShiftDays(-CAL_POSUN_DNU));
  document.getElementById("cal-next")
    .addEventListener("click", () => calShiftDays(CAL_POSUN_DNU));
  document.getElementById("cal-today").addEventListener("click", () => {
    calStart = calDefaultStart();
    redrawCal();
  });
  document.getElementById("cal-pohled").addEventListener("click", e => {
    const b = e.target.closest("button[data-pohled]");
    if (!b) return;
    calPohled = b.dataset.pohled;
    redrawCal();
  });
  document.getElementById("cal-jen-sled").addEventListener("click", e => {
    calJenSledovana = !calJenSledovana;
    e.currentTarget.setAttribute("aria-pressed", String(calJenSledovana));
    redrawCal();
  });
  container.querySelectorAll(".cal-key[data-soud]").forEach(el => {
    el.addEventListener("click", () => {
      calSoudy[el.dataset.soud] = !calSoudy[el.dataset.soud];
      el.setAttribute("aria-pressed", String(calSoudy[el.dataset.soud]));
      redrawCal();
    });
  });
  container.addEventListener("click", e => {
    if (sledKlik(e)) return;
    const chip = e.target.closest(".cal-chip");
    if (chip) {
      const key = chip.dataset.date + "#" + chip.dataset.idx;
      // Druhý klik na týž štítek bublinu zavře.
      if (calPopKey === key) closeCalPop();
      else openCalPop(chip);
      return;
    }
    if (e.target.closest(".cal-pop-close")) { closeCalPop(); return; }
    const ics = e.target.closest(".cal-ics");
    if (!ics) return;
    const j = (calEventsByDay()[ics.dataset.date] || [])[Number(ics.dataset.idx)];
    if (j) stahniIcs(j);
  });
  // Klik jinam a Esc bublinu zavřou; při změně velikosti okna by stála
  // mimo štítek, tak ji taky zavřeme.
  document.addEventListener("click", e => {
    if (calPopKey && !e.target.closest("#cal-pop, .cal-chip")) closeCalPop();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && calPopKey) closeCalPop();
  });
  window.addEventListener("resize", () => { if (calPopKey) closeCalPop(); });

  document.getElementById("sled-pridat").addEventListener("submit", sledPridej);
  sledPosluchaci();

  renderCalPocty();
  redrawCal();
  renderSled();
}

/* ========== Kalendář akcí ========== */
// Semináře, webináře a konference pořadatelů (akce.json ze scraper_akce.py).
// Stejné pohledy jako Kalendář jednání – „3 týdny" s bublinou a „Seznam" –
// jen se barví podle pořadatele a filtruje i podle oblastí z Můj výběr.
// Akce bývají i o víkendu – mřížka pak dostane sobotu a neděli, jinak má
// jen pracovní dny jako u jednání.
let akData = null;       // obsah akce.json
let akStart = null;      // pondělí prvního zobrazeného týdne
let akPohled = "mesic";  // mesic | seznam
let akVse = false;       // false = jen akce z mých oblastí
let akVypnute = {};      // pořadatel -> true, když je skrytý
let akPopKey = null;

function akPoradatel(a) {
  return ((akData && akData.poradatele) || {})[a.poradatel] || { zkratka: a.poradatel, nazev: a.poradatel };
}

// Barva pořadatele jde do CSS proměnné; štítky si z ní míchají pozadí.
function akBarva(a) {
  const b = akPoradatel(a).barva;
  return /^#[0-9a-f]{3,8}$/i.test(b || "") ? ' style="--org: ' + b + '"' : "";
}

function mojeOblasti() {
  const v = vyber || vychoziVyber();
  return bezDuplicit(SOUDY_VYBERU.reduce((acc, x) => acc.concat(v[x.soud].oblasti), []));
}

function akVidi(a) {
  if (akVse) return true;
  const moje = mojeOblasti();
  return (a.oblasti || []).some(o => moje.indexOf(ALIAS_OBLASTI[o] || o) >= 0);
}

// Akce po filtrech, seskupené podle dne. Vícedenní akce (konference) je
// v každém svém dni; dlouhý kurz (přes týden, třeba celý semestr) jen v den
// začátku – jinak by zaplnil celou mřížku.
const AK_MAX_ROZPETI = 7;

function akPodleDne(sFiltrem) {
  const byDay = {};
  (akData.akce || []).forEach(a => {
    if (!a || !a.datum) return;
    if (sFiltrem !== false && (akVypnute[a.poradatel] || !akVidi(a))) return;
    const d = dateOf(a.datum);
    let konec = dateOf(a.datum_do || a.datum);
    if ((konec - d) / 864e5 > AK_MAX_ROZPETI) konec = dateOf(a.datum);
    for (let i = 0; d <= konec; i++) {
      const iso = isoOf(d);
      (byDay[iso] = byDay[iso] || []).push(a);
      d.setDate(d.getDate() + 1);
    }
  });
  Object.values(byDay).forEach(list => list.sort((a, b) =>
    minutesOf(a.zacatek) - minutesOf(b.zacatek) || String(a.nazev).localeCompare(String(b.nazev), "cs")));
  return byDay;
}

function akCas(a) {
  if (!a.zacatek) return "";
  return a.zacatek + (a.konec ? "–" + a.konec : "");
}

function akKdy(a) {
  if (a.datum_do && a.datum_do !== a.datum) {
    const od = dateOf(a.datum), dd = dateOf(a.datum_do);
    return od.getDate() + ". " + (od.getMonth() + 1) + ". – " + dd.getDate() + ". " + (dd.getMonth() + 1) +
      ". " + dd.getFullYear() + (akCas(a) ? " · " + akCas(a) : "");
  }
  return denNazev(a.datum) + (akCas(a) ? " · " + akCas(a) : "");
}

function akOdkaz(a) {
  return safeHref(a.url) || safeHref(akPoradatel(a).url) || "";
}

function akOblasti(a) {
  return bezDuplicit((a.oblasti || []).map(o => OBLASTI[ALIAS_OBLASTI[o] || o]).filter(Boolean));
}

function akChipHtml(a, iso, idx) {
  return '<button type="button" class="cal-chip ak-chip" data-date="' + iso + '" data-idx="' + idx +
    '" aria-expanded="false"' + akBarva(a) + ' title="' + esc(akPoradatel(a).zkratka + ": " + a.nazev) + '">' +
    '<span class="cal-dot"></span>' +
    (a.zacatek ? '<span class="cal-chip-time">' + esc(a.zacatek) + "</span>" : "") +
    '<span class="cal-chip-name">' + esc(a.nazev) + "</span></button>";
}

function akGrid() {
  const byDay = akPodleDne();
  const start = new Date(akStart);
  const todayIso = isoOf(new Date());
  // Víkend se ukáže, jen když na něj v okně nějaká akce připadá.
  let vikend = false;
  for (let w = 0; w < CAL_TYDNU && !vikend; w++) for (let i = 5; i < 7; i++) {
    const d = new Date(start); d.setDate(start.getDate() + w * 7 + i);
    if (byDay[isoOf(d)]) vikend = true;
  }
  const dnu = vikend ? 7 : 5;
  const grid = document.getElementById("ak-grid");
  grid.classList.toggle("cal-grid-7", vikend);
  let html = CAL_DOWS.concat(vikend ? ["So", "Ne"] : []).map(d => '<div class="cal-dow">' + d + "</div>").join("");
  for (let w = 0; w < CAL_TYDNU; w++) {
    for (let i = 0; i < dnu; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + w * 7 + i);
      const iso = isoOf(d);
      const cls = ["cal-day"];
      if (iso === todayIso) cls.push("today");
      else if (iso < todayIso) cls.push("past");
      const cislo = d.getDate() === 1 ? "1. " + (d.getMonth() + 1) + "." : d.getDate();
      html += '<div class="' + cls.join(" ") + '" data-sloupec="' + i + '" data-dnu="' + dnu + '" data-tyden="' + w + '">' +
        '<div class="cal-daynum"><span>' + cislo + "</span></div>" +
        (byDay[iso] || []).map((a, idx) => akChipHtml(a, iso, idx)).join("") + "</div>";
    }
  }
  const konec = new Date(start);
  konec.setDate(start.getDate() + (CAL_TYDNU - 1) * 7 + dnu - 1);
  grid.innerHTML = html;
  document.getElementById("ak-title").textContent = calRangeLabel(start, konec);
  document.getElementById("ak-today").hidden = isoOf(akStart) === isoOf(calDefaultStart());
}

function akSeznam() {
  const byDay = akPodleDne();
  const todayIso = isoOf(new Date());
  const dny = Object.keys(byDay).sort().filter(d => d >= todayIso);
  let html = dny.map(iso => '<div class="cal-den"><div class="cal-den-hlava">' +
    '<span class="cal-den-nazev">' + esc(denNazev(iso)) + "</span>" +
    '<span class="cal-den-rel">' + esc(zaKolik(iso) + " · " + tvar(byDay[iso].length, "akce", "akce", "akcí")) + "</span></div>" +
    byDay[iso].map(a => {
      const p = akPoradatel(a);
      const url = esc(akOdkaz(a));
      const meta = ['<span class="cal-soud ak-org"' + akBarva(a) + ' title="' + esc(p.nazev) + '">' + esc(p.zkratka) + "</span>"];
      if (a.forma) meta.push("<span>" + esc(((akData.formy || {})[a.forma]) || a.forma) + "</span>");
      if (a.misto && a.forma !== "online") meta.push('<span aria-hidden="true">·</span><span class="ak-misto">' + esc(a.misto) + "</span>");
      const obl = akOblasti(a);
      return '<div class="cal-radek"><span class="cal-radek-cas">' + esc(a.zacatek || "–") + "</span>" +
        '<div class="cal-radek-telo"><div class="cal-radek-nazev">' +
          (url ? '<a class="ak-titul" href="' + url + '" target="_blank" rel="noopener">' + esc(a.nazev) + "</a>" : esc(a.nazev)) +
        "</div>" +
        '<div class="cal-radek-meta">' + meta.join("") + "</div>" +
        (obl.length ? '<div class="ak-oblasti">' + obl.map(o => '<span class="ak-oblast">' + esc(o) + "</span>").join("") + "</div>" : "") +
        "</div>" +
        '<div class="cal-radek-akce">' + (url ? '<a class="odkaz" href="' + url + '" target="_blank" rel="noopener">Přihláška ↗</a>' : "") + "</div>" +
        (url ? '<a class="cal-radek-ikona" href="' + url + '" target="_blank" rel="noopener" title="Přihláška u pořadatele" ' +
          'aria-label="Přihláška u pořadatele"><svg class="nav-ico" aria-hidden="true"><use href="#icon-ticket"></use></svg></a>' : "") +
        "</div>";
    }).join("") + "</div>").join("");
  if (!dny.length) {
    html = '<p class="feed-empty">' + (akVse ? "Žádné nadcházející akce." :
      'Ve vašich oblastech teď žádná akce není. <button type="button" class="odkaz-tlacitko" id="ak-na-vse">Ukázat všechny.</button>') + "</p>";
  }
  document.getElementById("ak-seznam").innerHTML = html;
}

function akPopHtml(a, datum, idx) {
  const p = akPoradatel(a);
  const ikona = id => '<svg class="nav-ico" aria-hidden="true"><use href="#' + id + '"></use></svg>';
  let html = '<div class="cal-pop-lista"><button type="button" class="cal-pop-close" aria-label="Zavřít" title="Zavřít">' +
    ikona("icon-x") + "</button></div>" +
    '<div class="cal-pop-hlava"><span class="cal-pop-barva ak-barva"' + akBarva(a) + "></span><div>" +
    '<h3 class="cal-pop-titul">' + esc(a.nazev) + "</h3>" +
    '<div class="cal-pop-kdy">' + esc(akKdy(a)) + "</div></div></div>";
  const obl = akOblasti(a);
  html += '<div class="cal-pop-radky">' + ikona("icon-court") + "<div><div>" + esc(p.nazev) + "</div>" +
    (obl.length ? '<div class="cal-pop-sub">' + esc(obl.join(" · ")) + "</div>" : "") + "</div>";
  const forma = ((akData.formy || {})[a.forma]) || "";
  const kde = [a.forma === "online" ? "" : a.misto, forma].filter(Boolean).join(" · ");
  if (kde) html += ikona("icon-pin") + "<div>" + esc(kde) + "</div>";
  const kdo = [(a.lektori || []).join(", "), a.cena].filter(Boolean).join(" · ");
  if (kdo) html += ikona("icon-user") + "<div>" + esc(kdo) + "</div>";
  if (a.anotace) html += ikona("icon-info") + '<div class="cal-pop-sub">' + esc(a.anotace) + "</div>";
  html += "</div>";
  const url = akOdkaz(a);
  html += '<div class="cal-pop-akce">' +
    (url ? '<a class="btn btn-hlavni" href="' + esc(url) + '" target="_blank" rel="noopener">Přihláška u pořadatele ↗</a>' : "") +
    '<button type="button" class="btn ak-ics" data-date="' + esc(datum) + '" data-idx="' + idx +
    '" title="Uložit akci jako událost do vlastního kalendáře">Stáhnout .ics</button></div>';
  return html;
}

function akZavriPop() {
  akPopKey = null;
  const box = document.getElementById("ak-pop");
  if (box) { box.hidden = true; box.innerHTML = ""; }
  document.querySelectorAll(".ak-chip.is-open").forEach(el => {
    el.classList.remove("is-open");
    el.setAttribute("aria-expanded", "false");
  });
}

function akOtevriPop(anchor) {
  const datum = anchor.dataset.date, idx = Number(anchor.dataset.idx);
  const a = (akPodleDne()[datum] || [])[idx];
  if (!a) return;
  akZavriPop();
  const box = document.getElementById("ak-pop");
  box.innerHTML = akPopHtml(a, datum, idx);
  box.hidden = false;
  // Stejné umístění jako u jednání: vpravo od prvních tří sloupců, jinak
  // vlevo; v posledním týdnu nahoru.
  const den = anchor.closest(".cal-day");
  const s = document.getElementById("ak-shell").getBoundingClientRect();
  const r = anchor.getBoundingClientRect(), d = den.getBoundingClientRect();
  const w = box.offsetWidth, h = box.offsetHeight;
  const vpravo = Number(den.dataset.sloupec) < Math.ceil(Number(den.dataset.dnu) / 2);
  let left = vpravo ? d.right - s.left + 8 : d.left - s.left - 8 - w;
  const okno = document.documentElement.clientWidth;
  left = Math.max(8 - s.left, Math.min(left, okno - 8 - s.left - w));
  const nahoru = Number(den.dataset.tyden) >= CAL_TYDNU - 1;
  box.style.left = left + "px";
  box.style.top = (nahoru ? r.bottom - s.top + 8 - h : r.top - s.top - 8) + "px";
  anchor.classList.add("is-open");
  anchor.setAttribute("aria-expanded", "true");
  akPopKey = datum + "#" + idx;
}

// Jedna akce jako .ics: vyřízne se z hotového akce.ics podle id.
function akStahniIcs(a) {
  fetchIcs("akce.ics").then(ics => {
    const text = vyrizniUdalost(ics, "akce-" + a.id);
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
    const odkaz = document.createElement("a");
    odkaz.href = url;
    odkaz.download = "akce-" + String(a.nazev + " " + a.datum).normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^0-9A-Za-z]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 80) + ".ics";
    odkaz.addEventListener("click", e => e.stopPropagation());
    document.body.appendChild(odkaz);
    odkaz.click();
    odkaz.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }).catch(e => {
    console.error("Stažení .ics selhalo:", e);
    window.open("akce.ics", "_blank");
  });
}

// Nadcházející = akce, které Seznam ukáže (den ode dneška v akPodleDne, bez
// filtrů). Dlouhý kurz, který už začal, v seznamu není, a tak se nepočítá.
function akPocty() {
  const todayIso = isoOf(new Date());
  const byDay = akPodleDne(false);
  const nadchazejici = [];
  Object.keys(byDay).forEach(d => {
    if (d >= todayIso) byDay[d].forEach(a => { if (nadchazejici.indexOf(a) < 0) nadchazejici.push(a); });
  });
  document.querySelectorAll("#ak-poradatele .cal-key").forEach(el => {
    const n = nadchazejici.filter(a => a.poradatel === el.dataset.org && akVidi(a)).length;
    el.querySelector(".cal-key-pocet").textContent = n;
  });
  const moje = akVse; akVse = false;
  const mojeN = nadchazejici.filter(akVidi).length;
  akVse = moje;
  document.querySelectorAll("#ak-rozsah button").forEach(b => {
    b.setAttribute("aria-pressed", String((b.dataset.vse === "1") === akVse));
    b.querySelector(".segment-pocet").textContent = b.dataset.vse === "1" ? nadchazejici.length : mojeN;
  });
}

function akPrekresli() {
  if (!akData) return;
  akZavriPop();
  document.getElementById("ak-mesic").hidden = akPohled !== "mesic";
  document.getElementById("ak-seznam").hidden = akPohled !== "seznam";
  document.querySelectorAll("#ak-pohled button").forEach(b =>
    b.setAttribute("aria-pressed", String(b.dataset.pohled === akPohled)));
  akPocty();
  akGrid();
  akSeznam();
}

function renderAkce(data) {
  const container = document.getElementById("feed-akce");
  if (!container) return;
  if (!data || !Array.isArray(data.akce)) {
    container.innerHTML = '<p class="feed-empty">Kalendář akcí zatím není k dispozici – první akce přibudou po nočním sběru.</p>';
    return;
  }
  akData = data;
  akStart = calDefaultStart();
  const stitky = Object.keys(data.poradatele || {}).map(k => {
    const p = data.poradatele[k];
    const barva = /^#[0-9a-f]{3,8}$/i.test(p.barva || "") ? ' style="--org: ' + p.barva + '"' : "";
    return '<button type="button" class="cal-key ak-key" data-org="' + esc(k) + '" aria-pressed="true"' + barva +
      ' title="' + esc(p.nazev) + ' – skrýt nebo zobrazit"><span class="cal-key-dot"></span><span>' + esc(p.zkratka) +
      '</span><span class="cal-key-pocet"></span></button>';
  }).join("");
  container.innerHTML =
    '<div class="cal-toolbar">' +
      '<div class="segment" id="ak-pohled" role="group" aria-label="Zobrazení">' +
        '<button type="button" data-pohled="mesic" aria-pressed="true">3 týdny</button>' +
        '<button type="button" data-pohled="seznam" aria-pressed="false">Seznam</button>' +
      "</div>" +
      '<div class="segment ak-rozsah" id="ak-rozsah" role="group" aria-label="Které akce">' +
        '<button type="button" data-vse="0" aria-pressed="true">Moje oblasti <span class="segment-pocet"></span></button>' +
        '<button type="button" data-vse="1" aria-pressed="false">Vše <span class="segment-pocet"></span></button>' +
      "</div>" +
    "</div>" +
    '<div class="ak-poradatele" id="ak-poradatele">' + stitky + "</div>" +
    '<div class="cal-mesic" id="ak-mesic">' +
      '<div class="cal-nav">' +
        '<button type="button" id="ak-prev" aria-label="O týden zpět">‹</button>' +
        '<button type="button" id="ak-next" aria-label="O týden vpřed">›</button>' +
        '<span class="cal-title" id="ak-title"></span>' +
        '<button type="button" id="ak-today">Dnes</button>' +
      "</div>" +
      '<div class="cal-shell" id="ak-shell">' +
        '<div class="cal-grid" id="ak-grid"></div>' +
        '<div class="cal-pop" id="ak-pop" role="dialog" aria-label="Detail akce" hidden></div>' +
      "</div>" +
    "</div>" +
    '<div class="cal-seznam" id="ak-seznam"></div>';

  const posun = dny => { const p = new Date(akStart); p.setDate(p.getDate() + dny); akStart = p; akPrekresli(); };
  document.getElementById("ak-prev").addEventListener("click", () => posun(-CAL_POSUN_DNU));
  document.getElementById("ak-next").addEventListener("click", () => posun(CAL_POSUN_DNU));
  document.getElementById("ak-today").addEventListener("click", () => { akStart = calDefaultStart(); akPrekresli(); });
  container.addEventListener("click", e => {
    const pohled = e.target.closest("#ak-pohled button");
    if (pohled) { akPohled = pohled.dataset.pohled; akPrekresli(); return; }
    const rozsah = e.target.closest("#ak-rozsah button");
    if (rozsah) { akVse = rozsah.dataset.vse === "1"; akPrekresli(); return; }
    if (e.target.closest("#ak-na-vse")) { akVse = true; akPrekresli(); return; }
    const key = e.target.closest(".ak-key");
    if (key) {
      akVypnute[key.dataset.org] = !akVypnute[key.dataset.org];
      key.setAttribute("aria-pressed", String(!akVypnute[key.dataset.org]));
      akPrekresli();
      return;
    }
    const chip = e.target.closest(".ak-chip");
    if (chip) {
      if (akPopKey === chip.dataset.date + "#" + chip.dataset.idx) akZavriPop();
      else akOtevriPop(chip);
      return;
    }
    if (e.target.closest("#ak-pop .cal-pop-close")) { akZavriPop(); return; }
    const ics = e.target.closest(".ak-ics");
    if (ics) {
      const a = (akPodleDne()[ics.dataset.date] || [])[Number(ics.dataset.idx)];
      if (a) akStahniIcs(a);
    }
  });
  document.addEventListener("click", e => {
    if (akPopKey && !e.target.closest("#ak-pop, .ak-chip")) akZavriPop();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && akPopKey) akZavriPop(); });
  window.addEventListener("resize", () => { if (akPopKey) akZavriPop(); });
  akPrekresli();
}

/* ========== Přihlášení (Clerk) ========== */
// Skripty Clerku se stahují souběžně s feedy. Na přihlášení web při načtení
// čeká (nejvýš CLERK_CEKANI_MS) jen tehdy, když tu byl minule někdo
// přihlášený (příznak v localStorage); nepřihlášenému se stránka ukáže hned
// a Clerk doběhne za ní. Při výpadku Clerku (nebo zablokovaném skriptu)
// web běží dál ve výchozím výběru.
// Publishable key je veřejný a patří do stránky – podle hostitele se volí
// instance. Tajný klíč sem nikdy nepatří (je jen v GitHub secrets).
const CLERK_KLICE = {
  "owl.davidzavada.cz": "pk_live_Y2xlcmsub3dsLmRhdmlkemF2YWRhLmN6JA",  // produkce
  "*": "pk_test_cHJvdmVuLWpheS0zOTI5LmNsZXJrLmFjY291bnRzLmRldiQ"        // náhledy, localhost
};
// Clerk JS (v6) a jeho komponenty (@clerk/ui) z Frontend API instance.
const CLERK_JS = "@clerk/clerk-js@6/dist/clerk.browser.js";
const CLERK_UI = "@clerk/ui@1/dist/ui.browser.js";

let clerk = null;              // načtený Clerk
let clerkStav = "nacitam";     // nacitam | pripraven | nedostupny
let prihlaseny = null;         // id přihlášeného uživatele

function clerkKlic() {
  return CLERK_KLICE[location.hostname] || CLERK_KLICE["*"];
}

// Frontend API instance je v klíči: pk_live_/pk_test_<base64("host$")>.
function clerkFrontendApi(klic) {
  try {
    const host = atob(String(klic).split("_").slice(2).join("_")).replace(/\$$/, "");
    return /^[a-z0-9.-]+$/i.test(host) ? host : "";
  } catch (e) {
    return "";
  }
}

function nactiSkript(src, atributy) {
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    Object.keys(atributy || {}).forEach(k => el.setAttribute(k, atributy[k]));
    el.src = src;
    el.async = true;
    el.onload = resolve;
    el.onerror = () => reject(new Error("Nenačetl se " + src));
    document.head.appendChild(el);
  });
}

// Skripty Clerku se stahují hned při startu, souběžně s feedy.
function nactiClerkSkripty() {
  const klic = clerkKlic();
  const host = clerkFrontendApi(klic);
  if (!host) return Promise.reject(new Error("neplatný klíč Clerku"));
  const cdn = "https://" + host + "/npm/";
  return Promise.all([
    nactiSkript("vendor/clerk-cs-CZ.js"),
    nactiSkript(cdn + CLERK_UI, { crossorigin: "anonymous" }),
    nactiSkript(cdn + CLERK_JS, { crossorigin: "anonymous", "data-clerk-publishable-key": klic })
  ]);
}

// Spustí se až po načtení oblastí a časopisů – uložený výběr se podle nich
// normalizuje. Promise se splní, jakmile je jasné, kdo je přihlášený (nebo
// že Clerk nejde); nikdy neselže.
function initClerk(skripty) {
  return skripty
    .then(() => window.Clerk.load({
      ui: { ClerkUI: window.__internal_ClerkUICtor },
      localization: window.clerkCsCZ
    }))
    .then(() => {
      clerk = window.Clerk;
      clerkStav = "pripraven";
      // Clerk by posluchače zavolal hned při registraci – první stav ale
      // vykreslí zmenaUctu(…, true) níž, jinak by se vše vykreslilo dvakrát
      // (a druhé vykreslení by zavřelo uvítací dialog nového účtu).
      clerk.addListener(({ user }) => zmenaUctu(user), { skipInitialEmit: true });
      zmenaUctu(clerk.user, true);
      // Stránka otevřená s kotvou #nastaveni: dialog, jakmile je znám účet.
      if (vyberZKotvy) {
        vyberZKotvy = false;
        if (prihlaseny) otevriVyber();
      }
    })
    .catch(clerkNedostupny);
}

// Jak dlouho nejvýš stránka při načtení čeká na Clerk, než se ukáže. Pak
// už se ukáže ve výchozím výběru a přihlášení doběhne za ní.
const CLERK_CEKANI_MS = 3000;

function clerkNedostupny(e) {
  console.warn("Přihlášení není k dispozici:", e);
  clerkStav = "nedostupny";
  vykresliZdroje();               // zašedlý Můj výběr dostane jiný popisek
  vykresliUcet();
  vykresliNastaveni();
  // Bez Clerku zmizí ikonka Upravit výběr vedle přepínače Novinek.
  if (zdrojeVysledky) prekresliNovinky();
}

// Výběr se přepíná jen při přihlášení a odhlášení (jiný účet). Změny
// výběru dělá tahle stránka sama, takže pozdější ozvěny od Clerku po
// uložení nic nepřepisují. `vzdy` = první stav po načtení Clerku.
// Stránky jen pro vybrané účty (podle e-mailu v Clerku). Jen schování na
// webu: data (hearings.json, hearings.ics) zůstávají veřejná na své adrese.
const JEN_PRO = { kalendar: ["davzavada@gmail.com"] };

function emailyUctu(user) {
  return ((user && user.emailAddresses) || [])
    .map(e => String(e.emailAddress || "").toLowerCase()).filter(Boolean);
}

function smiVidet(stranka) {
  const povoleno = JEN_PRO[stranka];
  if (!povoleno) return true;
  const user = clerk && clerk.user;
  return emailyUctu(user).some(e => povoleno.indexOf(e) >= 0);
}

// Příznak v localStorage, že tu minule byl někdo přihlášený, a seznam
// stránek z JEN_PRO, které jeho účet smí vidět (např. ["kalendar"]). Podle
// něj se při načtení čeká na Clerk a předem stahují data těch stránek.
const PRIZNAK_UCTU = "owl:prihlasen";

function zapisPriznakUctu(user) {
  try {
    if (user) localStorage.setItem(PRIZNAK_UCTU, JSON.stringify(Object.keys(JEN_PRO).filter(smiVidet)));
    else localStorage.removeItem(PRIZNAK_UCTU);
  } catch (e) { /* bez úložiště se čeká pokaždé (viz priznakUctu) */ }
}

// null = nikdo přihlášený nebyl; bez úložiště raději čekat jako dřív.
function priznakUctu() {
  try {
    const s = localStorage.getItem(PRIZNAK_UCTU);
    if (s === null) return null;
    const stranky = JSON.parse(s);
    return Array.isArray(stranky) ? stranky : [];
  } catch (e) {
    return [];
  }
}

// Kalendář jednání vidí jen účty z JEN_PRO – ostatním se hearings.json
// nestahuje ani nevykresluje. Stáhne se, až smiVidet("kalendar") platí
// (po načtení Clerku nebo po přihlášení), podle příznaku i dřív; vykreslí
// se jen jednou (renderKalendar přidává posluchače na document).
let kalendarData = null;          // promise s obsahem hearings.json
let kalendarVykreslen = false;

function nactiKalendar() {
  if (!kalendarData) kalendarData = fetchJson("hearings.json").catch(() => null);
  return kalendarData;
}

function vykresliKalendarJednou() {
  if (kalendarVykreslen) return;
  kalendarVykreslen = true;
  nactiKalendar().then(renderKalendar);
}

// Třída na <html> odkryje položky navigace a stránky s data-jen="…".
function nastavViditelnost() {
  Object.keys(JEN_PRO).forEach(stranka =>
    document.documentElement.classList.toggle("smi-" + stranka, smiVidet(stranka)));
  if (smiVidet("kalendar")) vykresliKalendarJednou();
  // Když někdo stojí na stránce, kterou už (nebo ještě) nesmí vidět, nebo se
  // naopak přihlásil a adresa míří na jeho stránku, přepočítá se to.
  const cil = pageOf(location.hash);
  if (cil !== currentPage) navigate(location.hash, false);
}

function zmenaUctu(user, vzdy) {
  const id = user ? user.id : null;
  nastavViditelnost();
  zapisPriznakUctu(user);
  if (vzdy || id !== prihlaseny) {
    prihlaseny = id;
    vyber = user ? normalizujVyber((user.unsafeMetadata || {}).owl) : vychoziVyber();
    sledovana = nactiSledovana(user);
    sledChyba = "";
    prekresliSledovani();
    // Nový účet začíná na první záložce a bez rozpracovaných změn.
    vyberTab = "oblasti";
    koncept = null;
    stavUlozeni = "";
    const dialog = document.getElementById("vyber-dialog");
    if (dialog && dialog.open) dialog.close();
    vykresliZdroje();
    vykresliNastaveni();
    if (user) uvitatNovy(user);
  }
  vykresliUcet();
}

// Po registraci se Můj výběr otevře sám – jen u čerstvě založeného účtu bez
// uloženého výběru a jen jednou (příznak v localStorage). Průvodce není
// potřeba: stačí okno s výchozím výběrem a jednou větou nahoře.
const UVITANI_MIN = 15;

function uvitatNovy(user) {
  if ((user.unsafeMetadata || {}).owl) return;
  const zalozen = user.createdAt ? new Date(user.createdAt).getTime() : NaN;
  if (!(Date.now() - zalozen < UVITANI_MIN * 60 * 1000)) return;
  const klic = "owl:uvitani:" + user.id;
  try {
    if (localStorage.getItem(klic)) return;
    localStorage.setItem(klic, "1");
  } catch (e) { /* bez úložiště se okno otevře, jen si to nezapamatuje */ }
  uvitani = true;
  vyberTab = "oblasti";
  otevriVyber();
}

function prihlasit(registrace) {
  if (!clerk) return;
  const zpet = { fallbackRedirectUrl: location.href };
  if (registrace) clerk.openSignUp(zpet);
  else clerk.openSignIn(zpet);
}

// Úvod nad Novinkami pro nepřihlášeného: pár vět, co Owl je, a vedle
// ukázka jedné položky – soud, datum a značka čerstvého rozhodnutí, místo
// titulku a shrnutí šedé pruhy (kostra bez animace; jen ozdoba, nikam
// nevede). Kdo tu byl minule
// přihlášený, tomu se úvod neukáže, dokud Clerk nepotvrdí, že přihlášený
// není – jinak by problikl. Křížek ho schová natrvalo.
const UVOD_SKRYT = "owl:uvod-skryt";
let uvodChceRegistraci = false;   // klik na registraci dřív, než se načetl Clerk

function uvodViditelny() {
  if (prihlaseny) return false;
  if (clerkStav === "nacitam" && priznakUctu() !== null) return false;
  try { if (localStorage.getItem(UVOD_SKRYT)) return false; } catch (e) { /* bez úložiště se ukazuje vždy */ }
  return true;
}

// Položka do ukázky: nejnovější rozhodnutí s heslem a shrnutím z výchozího
// výběru (IP a IT) – nejdřív u Nejvyššího soudu, pak u dalších soudů podle
// pořadí FEEDS. Když ve výběru žádné není, nejnovější bez ohledu na výběr.
function uvodPolozka() {
  if (!zdrojeVysledky) return null;
  const najdi = jenVyber => {
    for (let idx = 0; idx < FEEDS.length; idx++) {
      const f = FEEDS[idx], r = zdrojeVysledky[idx];
      if (f.key === "journals" || r.status !== "fulfilled") continue;
      const p = r.value.filter(i => i.heslo && i.shrnuti && (!jenVyber || f.filtr(i)))
        .sort((x, y) => String(y.datum).localeCompare(String(x.datum)))[0];
      if (p) return { f, p };
    }
    return null;
  };
  return najdi(true) || najdi(false);
}

function uvodNahledHtml() {
  const u = uvodPolozka();
  if (!u) return "";
  const { f, p } = u;
  const meta = [];
  if (p.ident) meta.push('<span class="polozka-ident">' + esc(p.ident) + "</span>");
  if (p.druhText) {
    const trida = druhTrida(p.druhText);
    meta.push("<span" + (trida ? ' class="' + trida + '"' : "") + ">" + esc(p.druhText) + "</span>");
  }
  return '<span class="uvod-nahled-hlava"><span class="uvod-nahled-nazev"><svg class="nav-ico ico-' + f.key +
    '" aria-hidden="true"><use href="#' + f.ikona + '"></use></svg>' + esc(f.nazev) + "</span>" +
    "<span>" + esc(czDate(p.datum)) + "</span></span>" +
    '<span class="uvod-nahled-telo">' +
    (meta.length ? '<span class="uvod-nahled-meta">' + meta.join(TECKA) + "</span>" : "") +
    '<span class="uvod-nahled-titul">' + "<i></i>".repeat(2) + "</span>" +
    '<span class="uvod-nahled-text">' + "<i></i>".repeat(6) + "</span></span>";
}

function vykresliUvod() {
  const el = document.getElementById("uvod");
  if (!el) return;
  el.hidden = !uvodViditelny();
  if (el.hidden) return;
  const nahled = document.getElementById("uvod-nahled");
  const html = uvodNahledHtml();
  nahled.innerHTML = html;
  nahled.hidden = !html;
  // Bez Clerku se zaregistrovat nedá.
  document.getElementById("uvod-registrace").hidden = clerkStav === "nedostupny";
  if (uvodChceRegistraci && clerkStav === "pripraven") {
    uvodChceRegistraci = false;
    prihlasit(true);
  }
}

function initUvod() {
  const el = document.getElementById("uvod");
  if (!el) return;
  el.addEventListener("click", e => {
    if (e.target.closest("#uvod-zavrit")) {
      try { localStorage.setItem(UVOD_SKRYT, "1"); } catch (err) { /* schová se jen pro tuhle návštěvu */ }
      el.hidden = true;
    } else if (e.target.closest("#uvod-registrace")) {
      if (clerkStav === "pripraven") prihlasit(true);
      else uvodChceRegistraci = clerkStav === "nacitam";
    } else if (e.target.closest("#uvod-novinky")) {
      const cil = document.getElementById("dnesni");
      if (cil) cil.scrollIntoView({ block: "start" });
    }
  });
}

// Hlavička: nepřihlášený má „Přihlásit se" a „Registrace", přihlášený
// odkaz na svůj výběr a tlačítko účtu od Clerku.
function vykresliUcet() {
  vykresliUvod();
  const el = document.getElementById("ucet");
  if (!el) return;
  if (clerkStav !== "pripraven") {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const tlacitko = el.querySelector(".ucet-user");
  if (prihlaseny) {
    if (tlacitko) return;
    el.innerHTML = '<span class="ucet-user"></span>';
    // Můj výběr je první položka nabídky účtu (před správou účtu a odhlášením).
    clerk.mountUserButton(el.querySelector(".ucet-user"), {
      customMenuItems: [
        { label: "Můj výběr", onClick: otevriVyber,
          mountIcon: node => { node.innerHTML = '<svg class="nav-ico ucet-menu-ico" aria-hidden="true">' +
            '<use href="#icon-sliders"></use></svg>'; },
          unmountIcon: node => { if (node) node.innerHTML = ""; } },
        { label: "manageAccount" },
        { label: "signOut" }
      ]
    });
  } else if (!el.querySelector(".ucet-prihlasit")) {
    if (tlacitko) clerk.unmountUserButton(tlacitko);
    el.innerHTML = '<button type="button" class="ucet-btn ucet-prihlasit">Přihlásit se</button>' +
      '<button type="button" class="ucet-btn ucet-btn-hlavni ucet-registrace">Registrace</button>';
  }
}

/* ========== Nastavení výběru (#nastaveni) ========== */

const KOLEGIA = { civilni: "Občanskoprávní a obchodní kolegium", trestni: "Trestní kolegium" };

// Senáty NS k výběru: ze seznamu a navíc ty, které jsou v datech nebo ve
// výběru a v seznamu chybí (aspoň s číslem).
function senatyKVyberu(v) {
  const znam = SENATY_NS.map(s => s.senat);
  const r = zdrojeVysledky && zdrojeVysledky[FEEDS.findIndex(f => f.key === "nsoud")];
  const vDatech = r && r.status === "fulfilled" ? r.value.map(i => i.senat) : [];
  const navic = bezDuplicit(vDatech.concat((v || vyber).ns.senaty))
    .filter(n => Number.isInteger(n) && znam.indexOf(n) < 0)
    .sort((a, b) => a - b)
    .map(n => ({ senat: n, kolegium: "ostatni", popis: "" }));
  return SENATY_NS.concat(navic);
}

// Registr časopisů z data/casopisy.json: zkratky u článků a volby v nastavení.
function nastavCasopisy(seznam) {
  CASOPISY = seznam.filter(c => c && c.id && c.zkratka);
}

// Časopisy k výběru: všechny z registru (id, zkratka, název).
function casopisyKVyberu() {
  return CASOPISY.slice();
}


// Dialog výběru. Vlevo záložky (na telefonu přepínač nahoře) se souhrnem
// toho, co je v nich vybrané; vpravo seznam se zaškrtávacími poli. Změny
// se sbírají v konceptu a platí – na webu i v účtu – až po „Uložit".
let vyberTab = "oblasti";         // oblasti | senaty | sdeu | casopisy
let uvitani = false;              // dialog otevřený po registraci – nahoře uvítací věta
let otevrenoZ = null;             // prvek, na který se po zavření vrátí fokus
let koncept = null;               // rozpracovaný výběr; null = stejný jako uložený
let stavUlozeni = "";             // „Ukládám…", chyba
let ukladam = false;

function kopie(v) {
  return JSON.parse(JSON.stringify(v));
}

function rozpracovano() {
  return !!koncept && JSON.stringify(koncept) !== JSON.stringify(vyber);
}


// Zaškrtávací pole: celý řádek je tlačítko s role="checkbox". Stav
// „mixed" zbyde jen po dřívějším výběru oblastí zvlášť pro jednotlivé soudy.
function volbaHtml(atributy, stav, obsah, title, trida) {
  const attrs = Object.keys(atributy).map(k => " " + k + '="' + esc(atributy[k]) + '"').join("");
  return '<button type="button" role="checkbox" class="volba' + (trida ? " " + trida : "") + '"' + attrs +
    ' aria-checked="' + stav + '"' + (title ? ' title="' + esc(title) + '"' : "") +
    '><span class="volba-box" aria-hidden="true"><svg><use href="#icon-check"></use></svg></span>' + obsah + "</button>";
}

// Skupina voleb: nadpis, počet vybraných a vpravo „Vybrat vše / Zrušit vše".
function skupinaHtml(nazev, pocet, tlacitko, obsah, trida) {
  return '<div class="vyber-skupina"><div class="vyber-skupina-hlava' + (trida ? " " + trida : "") + '">' +
    '<span class="vyber-skupina-nazev">' + esc(nazev) + "</span>" +
    (pocet ? '<span class="vyber-skupina-pocet">' + pocet + "</span>" : "") + (tlacitko || "") + "</div>" +
    obsah + "</div>";
}

function vseHtml(atributy, vse) {
  const attrs = Object.keys(atributy).map(k => " " + k + '="' + esc(atributy[k]) + '"').join("");
  return '<button type="button" class="vyber-vse"' + attrs + ">" + (vse ? "Zrušit vše" : "Vybrat vše") + "</button>";
}

function skupinyOblasti() {
  const skupiny = [];
  OBLASTI_SEZNAM.forEach(o => {
    let sk = skupiny.find(x => x.nazev === o.skupina);
    if (!sk) skupiny.push(sk = { nazev: o.skupina, oblasti: [] });
    sk.oblasti.push(o);
  });
  return skupiny;
}

function soudyOblasti(v, id) {
  return SOUDY_VYBERU.filter(s => v[s.soud].oblasti.indexOf(id) >= 0);
}

// Oblast se vybírá pro všechny soudy najednou. „mixed" zbyde jen po
// dřívějším výběru zvlášť pro jednotlivé soudy.
function stavOblasti(v, id) {
  const n = soudyOblasti(v, id).length;
  return n === SOUDY_VYBERU.length ? "true" : n ? "mixed" : "false";
}


function oblastiHtml(v) {
  return '<p class="vyber-uvod">Platí pro všechny soudy. Rozhodnutí se ukáže, když ho AI zařadí aspoň do ' +
    "jedné z vybraných oblastí.</p>" +
    skupinyOblasti().map((sk, i) => {
      const vybrano = sk.oblasti.filter(o => stavOblasti(v, o.id) === "true").length;
      return skupinaHtml(sk.nazev, vybrano + " z " + sk.oblasti.length,
        vseHtml({ "data-skupina": i }, vybrano === sk.oblasti.length),
        '<div class="volby">' + sk.oblasti.map(o => {
          const stav = stavOblasti(v, o.id);
          const title = stav === "mixed"
            ? "Vybráno jen u některých soudů (" + soudyOblasti(v, o.id).map(s => s.zkratka).join(", ") +
              "), kliknutím u všech"
            : o.popis;
          return volbaHtml({ "data-oblast": o.id }, stav, '<span class="volba-nazev">' + esc(o.nazev) + "</span>", title);
        }).join("") + "</div>");
    }).join("");
}

// Senáty NS. Občanskoprávní jednotlivě; trestní kolegium jediným
// vypínačem pro všechny jeho senáty. Senát, který je v datech a v seznamu
// chybí, se nabídne aspoň s číslem.
function senatyHtml(v) {
  const skupiny = {};
  senatyKVyberu(v).forEach(s => { (skupiny[s.kolegium] = skupiny[s.kolegium] || []).push(s); });
  const volba = s => volbaHtml({ "data-senat": s.senat }, String(v.ns.senaty.indexOf(s.senat) >= 0),
    '<span class="volba-cislo">' + s.senat + '</span><span class="volba-popis">' + esc(s.popis || "") + "</span>",
    "", "volba-senat");
  let html = '<p class="vyber-uvod">Z vybraných senátů Nejvyššího soudu se ukáže všechno, bez ohledu na oblast. ' +
    "Z ostatních jen to, co spadá do vašich oblastí.</p>";
  if (skupiny.civilni) {
    const vybrane = skupiny.civilni.filter(s => v.ns.senaty.indexOf(s.senat) >= 0).length;
    html += skupinaHtml(KOLEGIA.civilni, vybrane + " z " + skupiny.civilni.length, "",
      '<div class="volby">' + skupiny.civilni.map(volba).join("") + "</div>", "bez-hlavy-m");
  }
  const trestni = senatyKolegia("trestni");
  if (trestni.length) {
    html += skupinaHtml(KOLEGIA.trestni, "", "",
      '<button type="button" class="volba-prepinac" role="switch" aria-checked="' + celeKolegium(v, "trestni") +
      '" data-kolegium="trestni"><span class="volba-text">' +
      '<span class="volba-titul"><span class="jen-d">Všechna rozhodnutí trestních senátů</span>' +
      '<span class="jen-m">Trestní kolegium</span></span>' +
      '<span class="volba-popis"><span class="jen-d">' + esc((trestni.length > 1 ? "senáty " : "senát ") + seznamCisel(trestni)) +
      '</span><span class="jen-m">všechna rozhodnutí trestních senátů</span></span></span>' +
      '<span class="switch" aria-hidden="true"></span></button>', "bez-hlavy-m");
  }
  if (skupiny.ostatni) {
    html += skupinaHtml("Další senáty", "", "", '<div class="volby">' + skupiny.ostatni.map(volba).join("") + "</div>");
  }
  return html;
}

function souhrnSenatu(v) {
  const trestni = celeKolegium(v, "trestni") ? senatyKolegia("trestni") : [];
  const cisla = v.ns.senaty.filter(n => trestni.indexOf(n) < 0).sort((a, b) => a - b);
  let text = cisla.length ? (cisla.length === 1 ? "senát " : "senáty ") + cisla.join(", ") : "";
  if (trestni.length) text += (text ? " + " : "") + "trestní";
  return text || "žádný senát";
}

// Soudní dvůr EU: vypínač pro rozhodnutí Tribunálu o ochranných známkách.
function sdeuHtml(v) {
  return '<p class="vyber-uvod">Tribunál rozhoduje každý měsíc desítky žalob proti rozhodnutím EUIPO ' +
    "o ochranných známkách. Když je vypnete, ostatní rozhodnutí Soudního dvora EU se dál řídí vašimi oblastmi – " +
    "i průmyslové vzory a odrůdy u Tribunálu a známkové věci u Soudního dvora.</p>" +
    skupinaHtml("Tribunál", "", "",
      '<button type="button" class="volba-prepinac" role="switch" aria-checked="' + v.sdeu.znamky_tribunalu +
      '" data-prepinac="znamky_tribunalu"><span class="volba-text">' +
      '<span class="volba-titul"><span class="jen-d">Rozhodnutí Tribunálu o ochranných známkách</span>' +
      '<span class="jen-m">Známkové věci Tribunálu</span></span>' +
      '<span class="volba-popis">žaloby proti rozhodnutím EUIPO; vzorů a odrůd se netýká</span></span>' +
      '<span class="switch" aria-hidden="true"></span></button>', "bez-hlavy-m");
}

function souhrnSdeu(v) {
  return v.sdeu.znamky_tribunalu ? "vše podle oblastí" : "bez známek Tribunálu";
}

// Časopisy: vybraný se ukazuje (ukládá se, které jsou skryté).
function casopisyHtml(v, casopisy) {
  const vybrane = casopisy.filter(c => v.skryte_casopisy.indexOf(c.id) < 0).length;
  return '<p class="vyber-uvod">Nová čísla a články za tento a minulý měsíc z vybraných časopisů.</p>' +
    skupinaHtml("Časopisy", vybrane + " z " + casopisy.length,
      vseHtml({ "data-vse": "casopisy" }, vybrane === casopisy.length),
      '<div class="volby">' + casopisy.map(c => volbaHtml({ "data-casopis": c.id },
        String(v.skryte_casopisy.indexOf(c.id) < 0), '<span class="volba-nazev">' + esc(c.nazev || c.zkratka) + "</span>",
        c.zkratka !== c.nazev ? c.zkratka : "", "volba-casopis")).join("") + "</div>");
}

function tvar(n, jeden, dva, pet) {
  return n + " " + (n === 1 ? jeden : n >= 2 && n <= 4 ? dva : pet);
}

function souhrnOblasti(v) {
  const vse = OBLASTI_SEZNAM.filter(o => stavOblasti(v, o.id) === "true").length;
  const cast = OBLASTI_SEZNAM.filter(o => stavOblasti(v, o.id) === "mixed").length;
  if (!vse && !cast) return "žádná";
  return vse + " z " + OBLASTI_SEZNAM.length + (cast ? ", " + cast + " jen u některých soudů" : "");
}

// Senáty NS. Občanskoprávní jednotlivě, pod sebou (ve sloupcích shora
// dolů); trestní kolegium jediným vypínačem pro všechny jeho senáty.
// Senát, který je v datech a v seznamu chybí, se nabídne čipem.
function senatyKolegia(k) {
  return SENATY_NS.filter(s => s.kolegium === k).map(s => s.senat);
}

function celeKolegium(v, k) {
  const senaty = senatyKolegia(k);
  return senaty.length > 0 && senaty.every(n => v.ns.senaty.indexOf(n) >= 0);
}

function seznamCisel(cisla) {
  return cisla.length > 1 ? cisla.slice(0, -1).join(", ") + " a " + cisla[cisla.length - 1] : String(cisla[0]);
}

function souhrnCasopisu(v, casopisy) {
  const skryte = casopisy.filter(c => v.skryte_casopisy.indexOf(c.id) >= 0);
  if (!skryte.length) return "všech " + casopisy.length;
  if (skryte.length === casopisy.length) return "žádný";
  return (casopisy.length - skryte.length) + " z " + casopisy.length;
}


function akceHtml() {
  const zmeny = rozpracovano();
  return '<div class="vyber-akce" id="vyber-akce">' +
    '<button type="button" class="btn" id="vyber-vychozi">Obnovit výchozí</button>' +
    '<span class="vyber-stav" id="vyber-stav" role="status">' +
    esc(stavUlozeni || (zmeny ? "Neuložené změny" : "")) + "</span>" +
    '<button type="button" class="btn" id="vyber-zrusit">Zrušit</button>' +
    '<button type="button" class="btn btn-hlavni" id="vyber-ulozit"' +
    (zmeny && !ukladam ? "" : " disabled") + ">Uložit</button></div>";
}

function vykresliNastaveni() {
  const el = document.getElementById("nastaveni-obsah");
  if (!el) return;
  // Dialog se otevírá jen přihlášenému (z nabídky účtu); jinak je prázdný.
  if (clerkStav !== "pripraven" || !prihlaseny) {
    el.innerHTML = "";
    return;
  }
  if (!koncept) koncept = kopie(vyber);
  const v = koncept;
  const casopisy = casopisyKVyberu();
  const taby = [
    ["oblasti", "Oblasti práva", "Oblasti", souhrnOblasti(v)],
    ["senaty", "Senáty NS", "Senáty", souhrnSenatu(v)],
    ["sdeu", "Soudní dvůr EU", "SDEU", souhrnSdeu(v)]
  ];
  if (casopisy.length) taby.push(["casopisy", "Časopisy", "Časopisy", souhrnCasopisu(v, casopisy)]);
  if (!taby.some(t => t[0] === vyberTab)) vyberTab = "oblasti";
  const panel = vyberTab === "senaty" ? senatyHtml(v)
    : vyberTab === "sdeu" ? sdeuHtml(v)
    : vyberTab === "casopisy" ? casopisyHtml(v, casopisy) : oblastiHtml(v);
  // Posunutí seznamu přežije překreslení po kliknutí na volbu.
  const staryObsah = el.querySelector(".vyber-obsah");
  const posun = staryObsah && staryObsah.dataset.tab === vyberTab ? staryObsah.scrollTop : 0;
  el.innerHTML = '<div class="nastaveni"><div class="vyber-taby-lista">' +
    '<div class="vyber-taby" role="tablist" aria-label="Části výběru">' +
    taby.map(([k, label, kratce, souhrn]) => {
      const vybrana = k === vyberTab;
      return '<button type="button" role="tab" class="vyber-tab" id="tab-' + k + '" data-tab="' + k +
        '" aria-selected="' + vybrana + '" aria-controls="vyber-obsah" tabindex="' + (vybrana ? 0 : -1) + '">' +
        '<span class="tab-label">' + label + '</span><span class="tab-souhrn">' + esc(souhrn) + "</span>" +
        '<span class="tab-short" aria-hidden="true">' + kratce + "</span></button>";
    }).join("") + "</div></div>" +
    '<div class="vyber-obsah" id="vyber-obsah" role="tabpanel" aria-labelledby="tab-' + vyberTab +
    '" data-tab="' + vyberTab + '" tabindex="-1">' +
    (uvitani && vyberTab === "oblasti" ? '<p class="nastaveni-uvitani">Vítejte v Owl. Vyberte si, co chcete ' +
      "sledovat – výchozí je IP a IT. Výběr kdykoli změníte v nabídce účtu.</p>" : "") +
    panel + "</div>" + akceHtml() + "</div>";
  el.querySelector(".vyber-obsah").scrollTop = posun;
  hlidejOdchod();
}

// Jen lišta s tlačítky (stav ukládání) – zbytek stránky se nemění.
function obnovAkce() {
  const lista = document.getElementById("vyber-akce");
  if (lista) lista.outerHTML = akceHtml();
  hlidejOdchod();
}

// Neuložené změny by zavřením nebo obnovením stránky zmizely. Posluchač
// beforeunload visí jen, když nějaké jsou – stálý by prohlížeči bránil
// uložit stránku pro návrat zpět (bfcache).
let strazAktivni = false;

function strazOdchodu(e) {
  e.preventDefault();
  e.returnValue = "";
}

function hlidejOdchod() {
  const treba = rozpracovano();
  if (treba === strazAktivni) return;
  strazAktivni = treba;
  if (treba) window.addEventListener("beforeunload", strazOdchodu);
  else window.removeEventListener("beforeunload", strazOdchodu);
}

// Seznamy ve výběru drží stálé pořadí (oblasti podle seznamu, senáty podle
// čísla, časopisy podle registru) – výběr, který se proklikáním vrátí
// k uloženému nebo výchozímu, se pak jako takový i pozná.
function seradVyber(v) {
  const poradi = (seznam, klic) => (a, b) =>
    seznam.findIndex(x => x[klic] === a) - seznam.findIndex(x => x[klic] === b);
  SOUDY_VYBERU.forEach(s => v[s.soud].oblasti.sort(poradi(OBLASTI_SEZNAM, "id")));
  v.ns.senaty.sort((a, b) => a - b);
  v.skryte_casopisy.sort(poradi(CASOPISY, "id"));
  return v;
}

function nastavPolozku(seznam, x, zapnout) {
  const i = seznam.indexOf(x);
  if (zapnout && i < 0) seznam.push(x);
  else if (!zapnout && i >= 0) seznam.splice(i, 1);
}

function prepniOblasti(v, ids) {
  const zapnout = !ids.every(id => stavOblasti(v, id) === "true");
  ids.forEach(id => SOUDY_VYBERU.forEach(s => nastavPolozku(v[s.soud].oblasti, id, zapnout)));
}

// Uložení: koncept se zapíše do účtu a teprve po úspěchu začne platit na
// webu. Výchozí výběr se neukládá – z účtu se `owl` smaže.
function ulozVyber() {
  const user = clerk && clerk.user;
  if (!user || !koncept || ukladam) return;
  const novy = kopie(koncept);
  const meta = Object.assign({}, user.unsafeMetadata);
  if (jeVychozi(novy)) delete meta.owl;
  else meta.owl = novy;
  ukladam = true;
  stavUlozeni = "Ukládám…";
  obnovAkce();
  user.update({ unsafeMetadata: meta }).then(() => {
    ukladam = false;
    vyber = novy;
    koncept = null;
    stavUlozeni = "";
    vykresliZdroje();
    const dialog = document.getElementById("vyber-dialog");
    if (dialog && dialog.open) dialog.close();
  }, () => {
    ukladam = false;
    stavUlozeni = "Nepodařilo se uložit – zkuste to znovu.";
    obnovAkce();
  });
}


// Po změně se dialog vykreslí znovu (souhrny, stavy voleb, lišta);
// fokus zůstane na prvku, na který se klikalo.
function prekresli(el, t) {
  const klic = ["tab", "oblast", "skupina", "senat", "kolegium", "prepinac", "casopis", "vse"].find(k => t.dataset[k] !== undefined);
  const selektor = klic ? "[data-" + klic + '="' + CSS.escape(t.dataset[klic]) + '"]' : (t.id ? "#" + t.id : "");
  vykresliNastaveni();
  const cil = selektor && el.querySelector(selektor);
  if (cil && !cil.disabled && !cil.hidden) cil.focus({ preventScroll: true });
}

// Dialog Můj výběr: otevře se s uloženým výběrem; nepřihlášenému nabídne
// přihlášení. Zavřít s neuloženými změnami jde až po potvrzení.
function otevriVyber() {
  const dialog = document.getElementById("vyber-dialog");
  if (!dialog) return;
  if (clerkStav !== "pripraven") return;
  if (!prihlaseny) {
    prihlasit(false);
    return;
  }
  koncept = null;
  stavUlozeni = "";
  vykresliNastaveni();
  if (!dialog.open) {
    otevrenoZ = document.activeElement;
    dialog.showModal();
    // Fokus na seznam, ne na křížek – ten by jinak svítil rámečkem.
    const obsah = dialog.querySelector(".vyber-obsah");
    if (obsah) obsah.focus({ preventScroll: true });
  }
}

function zavriVyber() {
  const dialog = document.getElementById("vyber-dialog");
  if (!dialog || !dialog.open) return;
  if (rozpracovano() && !window.confirm("Výběr má neuložené změny. Zavřít bez uložení?")) return;
  koncept = null;
  stavUlozeni = "";
  dialog.close();
}


// „Zrušit" zahodí rozpracované změny bez ptaní – je to výslovná volba.
function zrusVyber() {
  const dialog = document.getElementById("vyber-dialog");
  koncept = null;
  stavUlozeni = "";
  if (dialog && dialog.open) dialog.close();
}

function initNastaveni() {
  const el = document.getElementById("nastaveni-obsah");
  const dialog = document.getElementById("vyber-dialog");
  document.addEventListener("click", e => {
    if (e.target.closest(".ucet-prihlasit")) prihlasit(false);
    else if (e.target.closest(".ucet-registrace")) prihlasit(true);
    else if (e.target.closest('a[href="#nastaveni"]')) {
      e.preventDefault();
      otevriVyber();
    }
  });
  if (dialog) {
    // Esc, křížek i klik vedle dialogu (na jeho pozadí) zavírají stejně.
    dialog.addEventListener("cancel", e => { e.preventDefault(); zavriVyber(); });
    dialog.addEventListener("click", e => { if (e.target === dialog) zavriVyber(); });
    const zavrit = document.getElementById("vyber-zavrit");
    if (zavrit) zavrit.addEventListener("click", zavriVyber);
    // Po zavření fokus tam, odkud se dialog otevřel; položka z nabídky účtu
    // mezitím zmizí, pak na tlačítko účtu.
    dialog.addEventListener("close", () => {
      uvitani = false;
      koncept = null;
      hlidejOdchod();
      const videt = x => x && x.isConnected && x !== document.body && x.getClientRects().length > 0;
      const cil = videt(otevrenoZ) ? otevrenoZ
        : document.querySelector("#ucet .cl-userButtonTrigger, #ucet button");
      otevrenoZ = null;
      if (cil && typeof cil.focus === "function") cil.focus();
    });
  }
  if (!el) return;
  // Záložky se přepínají i šipkami (vzor ARIA Tabs).
  el.addEventListener("keydown", e => {
    const tab = e.target.closest && e.target.closest(".vyber-tab");
    if (!tab) return;
    const vsechny = Array.from(el.querySelectorAll(".vyber-tab"));
    const i = vsechny.indexOf(tab);
    const krok = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    let cil = null;
    if (krok) cil = vsechny[(i + krok + vsechny.length) % vsechny.length];
    else if (e.key === "Home") cil = vsechny[0];
    else if (e.key === "End") cil = vsechny[vsechny.length - 1];
    if (!cil) return;
    e.preventDefault();
    vyberTab = cil.dataset.tab;
    prekresli(el, cil);
  });
  el.addEventListener("click", e => {
    const t = e.target.closest("button");
    if (!t || !el.contains(t) || !koncept) return;
    const d = t.dataset;
    if (d.tab) {
      vyberTab = d.tab;
      prekresli(el, t);
      return;
    }
    if (t.id === "vyber-ulozit") {
      ulozVyber();
      return;
    }
    if (t.id === "vyber-zrusit") {
      zrusVyber();
      return;
    }
    if (ukladam) return;
    if (t.id === "vyber-vychozi") koncept = vychoziVyber();
    else if (d.oblast) prepniOblasti(koncept, [d.oblast]);
    else if (d.skupina !== undefined) {
      prepniOblasti(koncept, skupinyOblasti()[Number(d.skupina)].oblasti.map(o => o.id));
    } else if (d.senat) {
      const n = Number(d.senat);
      nastavPolozku(koncept.ns.senaty, n, koncept.ns.senaty.indexOf(n) < 0);
    } else if (d.casopis) {
      nastavPolozku(koncept.skryte_casopisy, d.casopis, koncept.skryte_casopisy.indexOf(d.casopis) < 0);
    } else if (d.vse === "casopisy") {
      const ids = casopisyKVyberu().map(c => c.id);
      const vse = ids.every(id => koncept.skryte_casopisy.indexOf(id) < 0);
      koncept.skryte_casopisy = vse ? ids : [];
    } else if (d.kolegium) {
      const zapnout = !celeKolegium(koncept, d.kolegium);
      senatyKolegia(d.kolegium).forEach(n => nastavPolozku(koncept.ns.senaty, n, zapnout));
    } else if (d.prepinac === "znamky_tribunalu") {
      koncept.sdeu.znamky_tribunalu = !koncept.sdeu.znamky_tribunalu;
    } else return;
    seradVyber(koncept);
    stavUlozeni = "";
    prekresli(el, t);
  });
}

/* ========== Kalkulačka lhůt ========== */
// Počítá docs/lhuty.js (window.Lhuty) – tady je jen formulář a rozpis výsledku.
// Stránka je pro všechny a nic neukládá ani neposílá.

const LH_JEDNOTKY = {
  dny:      { volba: "dnů",            tvary: ["den", "dny", "dnů"],                               gen: ["dne", "dnů"] },
  pracovni: { volba: "pracovních dnů", tvary: ["pracovní den", "pracovní dny", "pracovních dnů"], gen: ["pracovního dne", "pracovních dnů"] },
  tydny:    { volba: "týdnů",          tvary: ["týden", "týdny", "týdnů"],                         gen: ["týdne", "týdnů"] },
  mesice:   { volba: "měsíců",         tvary: ["měsíc", "měsíce", "měsíců"],                       gen: ["měsíce", "měsíců"] },
  roky:     { volba: "let",            tvary: ["rok", "roky", "let"],                              gen: ["roku", "let"] }
};
const LH_MESICE_V = ["lednu", "únoru", "březnu", "dubnu", "květnu", "červnu", "červenci",
                     "srpnu", "září", "říjnu", "listopadu", "prosinci"];

let lhPredpis = "osr";
let lhVysledek = null;   // poslední platný výsledek (pro kopírování)
let lhVybrana = null;    // předvolba, které odpovídá zadaná lhůta

// „15 dnů", „2 měsíce"
function lhDelka(pocet, jednotka) {
  const t = LH_JEDNOTKY[jednotka].tvary;
  return tvar(pocet, t[0], t[1], t[2]);
}

// „pátek 18. 12. 2026"; bez roku „pátek 18. 12.". Uvnitř data jsou pevné
// mezery, ať se na konci řádku neroztrhne.
function lhDen(iso, bezRoku) {
  const d = dateOf(iso);
  return DNY[d.getDay()].toLowerCase() + " " + d.getDate() + ".\u00a0" + (d.getMonth() + 1) + "."
    + (bezRoku ? "" : "\u00a0" + d.getFullYear());
}

// „pondělí 4. ledna 2027"
function lhDenSlovy(iso) {
  const d = dateOf(iso);
  return DNY[d.getDay()].toLowerCase() + " " + d.getDate() + ".\u00a0" + MESICE[d.getMonth()] + " " + d.getFullYear();
}

// Den s předložkou: „v pátek 18. 12. 2026", „ve středu…", „od soboty…"
function lhVDen(iso) {
  const i = dateOf(iso).getDay();
  const tvary = ["v neděli", "v pondělí", "v úterý", "ve středu", "ve čtvrtek", "v pátek", "v sobotu"];
  return tvary[i] + lhDen(iso).slice(DNY[i].length);
}
function lhOdDne(iso) {
  const i = dateOf(iso).getDay();
  const tvary = ["od neděle", "od pondělí", "od úterý", "od středy", "od čtvrtka", "od pátku", "od soboty"];
  return tvary[i] + lhDen(iso).slice(DNY[i].length);
}

function lhVelke(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// „a, b a c"
function lhVycet(casti) {
  if (casti.length < 2) return casti.join("");
  return casti.slice(0, -1).join(", ") + " a " + casti[casti.length - 1];
}

// „dnes", „zítra", „za 17 dní", „uplynula včera", „uplynula před 5 dny"
function lhZaKolik(iso) {
  const dny = Lhuty.dniMezi(isoOf(new Date()), iso);
  if (dny >= 0) return "Lhůta končí " + zaKolik(iso) + ".";
  if (dny === -1) return "Lhůta uplynula včera.";
  return "Lhůta uplynula před " + (-dny) + " dny.";
}

// Věty, jak se k výsledku došlo.
function lhKroky(v) {
  const j = LH_JEDNOTKY[v.jednotka];
  const kroky = ["Rozhodná skutečnost nastala " + lhVDen(v.start) + ". Tento den se nepočítá, lhůta běží "
    + lhOdDne(v.prvni) + "."];
  if (v.jednotka === "dny") {
    kroky.push(v.pocet + ". den lhůty je " + lhDen(v.nominalni) + ".");
  } else if (v.jednotka === "pracovni") {
    kroky.push(v.pocet + ". pracovní den je " + lhDen(v.nominalni) + ". Soboty, neděle a svátky se nepočítají.");
  } else if (v.chybi) {
    const d = dateOf(v.nominalni);
    kroky.push("V " + LH_MESICE_V[d.getMonth()] + " " + d.getFullYear() + " není den s číslem "
      + dateOf(v.start).getDate() + ", lhůta proto končí posledním dnem měsíce: " + lhDen(v.nominalni) + ".");
  } else {
    kroky.push("Lhůta " + v.pocet + " " + j.gen[v.pocet === 1 ? 0 : 1]
      + " končí dnem, který se označením shoduje se dnem rozhodné skutečnosti: " + lhDen(v.nominalni) + ".");
  }
  if (v.preskoceno.length) {
    const dny = v.preskoceno.map(p => lhDen(p.den, true)
      + (p.duvod === "sobota" || p.duvod === "neděle" ? "" : " (" + p.duvod + ")"));
    kroky.push(lhVelke(lhVycet(dny)) + (dny.length === 1 ? " není pracovní den" : " nejsou pracovní dny")
      + ", posledním dnem lhůty je proto nejbližší pracovní den: " + lhDen(v.konec) + "."
      + (v.predpis.id === "oz" ? " U doby se konec neposouvá, § 607 mluví jen o lhůtě." : ""));
  }
  return kroky;
}

// Přepíše obsah jen při změně – stejné HTML nechá být, ať se tlačítka pod
// myší (předvolby, Kopírovat) zbytečně nevyměňují za nová.
const lhHtml = new WeakMap();
function lhNastavHtml(el, html) {
  if (lhHtml.get(el) === html) return;
  lhHtml.set(el, html);
  el.innerHTML = html;
}

// denText a pocetText = co je v polích napsáno; start = den jako ISO (nebo
// null, když ho z textu nejde přečíst).
function lhVstupy() {
  const denText = document.getElementById("lh-den").value.trim();
  const pocetText = document.getElementById("lh-pocet").value.trim();
  return {
    denText, pocetText,
    start: Lhuty.ctiDatum(denText),
    pocet: /^\d+$/.test(pocetText) ? Number(pocetText) : NaN,
    jednotka: document.getElementById("lh-jednotka").value
  };
}

function lhVykresliVysledek() {
  const el = document.getElementById("lh-vysledek");
  const vstup = lhVstupy();
  const p = Lhuty.predpis(lhPredpis);
  const r = !vstup.denText && !vstup.pocetText ? { chyba: "Zadejte den rozhodné skutečnosti a délku lhůty." }
    : vstup.denText && !vstup.start ? { chyba: "Den napište jako 18. 12. 2026." }
    : Lhuty.spocitej(vstup.start, vstup.pocet, vstup.jednotka);
  if (r.chyba) {
    lhVysledek = null;
    lhNastavHtml(el, '<p class="lh-v-prazdno">' + esc(r.chyba) + "</p>");
    return;
  }
  const v = lhVysledek = Object.assign({ predpis: p }, vstup, r);
  const po = Lhuty.pridejDny(v.konec, 1);
  lhNastavHtml(el,
    '<p class="lh-v-stitek">Poslední den lhůty</p>' +
    '<p class="lh-v-den">' + esc(lhDenSlovy(v.konec)) + "</p>" +
    '<p class="lh-v-za">' + esc(lhZaKolik(v.konec)) + "</p>" +
    '<ol class="lh-kroky">' + lhKroky(v).map(k => "<li>" + esc(k) + "</li>").join("") + "</ol>" +
    (lhVybrana && lhVybrana.pm ? '<p class="lh-v-pm">Nepodá-li nikdo z oprávněných ' + esc(lhVybrana.pm)
      + " a lhůta uplyne všem, nabývá rozhodnutí právní moci následující den: " + esc(lhDen(po)) + ".</p>" : "") +
    '<div class="lh-v-akce">' +
      '<button type="button" class="btn" id="lh-kopie">Kopírovat</button>' +
    "</div>");
}

// Text výsledku do schránky (s obyčejnými mezerami):
// „Lhůta 15 dnů od 18. 12. 2026 končí v pondělí 4. 1. 2027 (§ 57 OSŘ)."
function lhText(v) {
  const d = dateOf(v.start);
  return ("Lhůta " + v.pocet + " " + LH_JEDNOTKY[v.jednotka].gen[v.pocet === 1 ? 0 : 1] + " od "
    + d.getDate() + ". " + (d.getMonth() + 1) + ". " + d.getFullYear() + " končí " + lhVDen(v.konec)
    + " (" + lhParagraf(v.predpis) + ").").replace(/\u00a0/g, " ");
}

// „§ 57 OSŘ", „§ 605 až 607 OZ"
function lhParagraf(p) {
  return p.par + " " + p.zkratka;
}

// Předvolba je jen pomůcka: vybraná je ta, na kterou uživatel klikl, a jen
// dokud jí odpovídá délka lhůty ve formuláři (druhé kliknutí ji zase zruší).
// Sama od sebe se nevybírá, ani když lhůtě odpovídá.
let lhKliknuta = null;

function lhVykresliPredvolby() {
  const p = Lhuty.predpis(lhPredpis);
  const vstup = lhVstupy();
  const sedi = v => v.pocet === vstup.pocet && v.jednotka === vstup.jednotka;
  if (lhKliknuta && !sedi(lhKliknuta)) lhKliknuta = null;
  const vybrana = lhVybrana = lhKliknuta;
  const el = document.getElementById("lh-predvolby");
  el.hidden = !p.predvolby.length;
  lhNastavHtml(el, p.predvolby.map((v, i) =>
    '<button type="button" class="lh-predvolba" data-lh-predvolba="' + i + '" aria-pressed="' + (v === vybrana) + '">'
      + esc(v.nazev) + '<span class="lh-predvolba-delka">' + esc(lhDelka(v.pocet, v.jednotka)) + "</span></button>").join(""));
  const popis = document.getElementById("lh-predvolba-popis");
  popis.hidden = !vybrana;
  if (vybrana) {
    popis.textContent = vybrana.nazev + ": " + lhDelka(vybrana.pocet, vybrana.jednotka) + " "
      + vybrana.od + " (" + vybrana.par + ").";
  }
}

function lhVykresliPredpis() {
  const p = Lhuty.predpis(lhPredpis);
  Array.from(document.getElementById("lh-predpis").children).forEach(b =>
    b.setAttribute("aria-pressed", String(b.dataset.lhPredpis === p.id)));
  // Rozbalovací blok je v HTML napořád, mění se jen obsah – po přepnutí
  // předpisu zůstane otevřený, pokud ho uživatel otevřel.
  document.getElementById("lh-pravidla-nadpis").textContent = "Jak se počítá podle " + p.par + " " + nazevPredpisu2p(p);
  document.getElementById("lh-pravidla-telo").innerHTML =
    "<ul>" + p.pravidla.map(([veta, odst]) =>
      "<li>" + esc(veta) + ' <span class="lh-odst">' + esc(odst) + "</span></li>").join("") + "</ul>" +
    '<p class="lh-pravidla-pozn"><a href="' + safeHref(p.odkaz) + '" target="_blank" rel="noopener">Znění v e-Sbírce</a>. Svátky podle § 1 a 2 zákona č. 245/2000 Sb. Lhůty určené podle hodin kalkulačka nepočítá. Výsledek je pomůcka: nezohledňuje stavení ani přerušení lhůty a den rozhodné skutečnosti (například doručení fikcí) musíte určit sami.</p>';
}

// Název předpisu ve 2. pádě pro nadpis „Jak se počítá podle § 57 občanského soudního řádu".
function nazevPredpisu2p(p) {
  return { osr: "občanského soudního řádu", srs: "soudního řádu správního", sr: "správního řádu",
           tr: "trestního řádu", dr: "daňového řádu", oz: "občanského zákoníku" }[p.id] || p.nazev;
}

function lhPrekresli() {
  lhVykresliPredvolby();
  lhVykresliVysledek();
}

// Redline běží v rámu, takže jeho dialog (export do tabulky) ztmaví jen
// plochu rámu. Rám o otevřeném dialogu dá vědět zprávou a Owl ztmaví
// zbytek stránky stejným odstínem; klepnutí do ztmavené plochy nebo Esc
// dialog zavře.
function initRedlineRam() {
  const okno = document.getElementById("redline-okno");
  if (!okno) return;
  const clona = document.createElement("div");
  clona.className = "redline-clona";
  clona.hidden = true;
  document.body.appendChild(clona);
  const zavri = () => {
    if (okno.contentWindow) okno.contentWindow.postMessage({ typ: "redline-zavrit" }, location.origin);
  };
  clona.addEventListener("click", zavri);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !clona.hidden) zavri();
  });
  window.addEventListener("message", e => {
    if (e.origin !== location.origin || e.source !== okno.contentWindow) return;
    const zprava = e.data;
    if (!zprava || zprava.typ !== "redline-dialog") return;
    clona.hidden = !zprava.otevreno;
    okno.classList.toggle("nad-clonou", Boolean(zprava.otevreno));
  });
}

function initLhuty() {
  const stranka = document.getElementById("lhuty");
  if (!stranka || typeof Lhuty === "undefined") return;
  const den = document.getElementById("lh-den");
  const pocet = document.getElementById("lh-pocet");
  const jednotka = document.getElementById("lh-jednotka");

  document.getElementById("lh-predpis").innerHTML = Lhuty.PREDPISY.map(p =>
    '<button type="button" data-lh-predpis="' + p.id + '" title="' + esc(p.nazev) + '">' + esc(p.zkratka) + "</button>").join("");
  jednotka.innerHTML = Lhuty.JEDNOTKY.map(j =>
    '<option value="' + j + '">' + esc(LH_JEDNOTKY[j].volba) + "</option>").join("");
  const vyber = document.getElementById("lh-den-vyber");
  vyber.min = Lhuty.MIN_DEN;
  vyber.max = Lhuty.MAX_DEN;
  // Formulář začíná prázdný – den, lhůtu i případnou předvolbu volí uživatel.

  stranka.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.lhPredpis) {
      lhPredpis = b.dataset.lhPredpis;
      lhKliknuta = null;
      lhVykresliPredpis();
      lhPrekresli();
    } else if (b.dataset.lhPredvolba) {
      const v = Lhuty.predpis(lhPredpis).predvolby[Number(b.dataset.lhPredvolba)];
      if (lhKliknuta === v) {
        lhKliknuta = null;
        pocet.value = "";
      } else {
        lhKliknuta = v;
        pocet.value = v.pocet;
        jednotka.value = v.jednotka;
      }
      lhPrekresli();
    } else if (b.id === "lh-den-kalendar") {
      // Sem se dojde jen z klávesnice (myš i prst trefí pole nad ikonkou).
      otevriKalendar();
    } else if (b.id === "lh-kopie" && lhVysledek && navigator.clipboard) {
      navigator.clipboard.writeText(lhText(lhVysledek)).then(() => {
        b.textContent = "Zkopírováno";
        setTimeout(() => { b.textContent = "Kopírovat"; }, 1500);
      }).catch(() => {});
    }
  });
  // Jen input, ne change: change přichází až s opuštěním pole, tedy uprostřed
  // kliknutí na předvolbu nebo Kopírovat, a překreslení by tlačítko pod myší
  // vyměnilo za nové (kliknutí by se ztratilo).
  [den, pocet, jednotka].forEach(pole => pole.addEventListener("input", lhPrekresli));
  // Den z kalendáře se propíše do pole; napsaný se po opuštění pole srovná
  // do jednoho tvaru (18.12.2026 → 18. 12. 2026).
  const prevezmi = () => {
    if (!vyber.value) return;
    den.value = Lhuty.pisDatum(vyber.value);
    lhPrekresli();
  };
  vyber.addEventListener("change", prevezmi);
  vyber.addEventListener("input", prevezmi);
  // Kalendář se otevře na napsaném dni. Na telefonu ho otevře samo klepnutí
  // do pole; počítač s myší potřebuje showPicker (Chrome jinak jen označí
  // část data). Bez showPicker zůstává psaní.
  const naplnVyber = () => { vyber.value = Lhuty.ctiDatum(den.value) || ""; };
  const otevriKalendar = () => {
    naplnVyber();
    try { vyber.showPicker(); } catch (err) { den.focus(); }
  };
  vyber.addEventListener("pointerdown", naplnVyber);
  vyber.addEventListener("click", e => {
    if (!matchMedia("(pointer: fine)").matches) return;
    e.preventDefault();
    otevriKalendar();
  });
  den.addEventListener("blur", () => {
    const iso = Lhuty.ctiDatum(den.value);
    if (iso) den.value = Lhuty.pisDatum(iso);
  });

  lhVykresliPredpis();
  lhPrekresli();
}

/* ========== Stránky a navigace ========== */
// Obsah je rozdělený na stránky; přepíná se podle adresy (#kotva).
// Kotvy sekcí zůstávají platné – odkaz na #dnesni otevře Novinky.
// Měsíční přehled i každý zdroj mají vlastní stránku.
const PAGES = [
  { id: "prehled",  sections: ["dnesni"] },
  { id: "mesic",    sections: [] },
  { id: "nsoud",    sections: [] },
  { id: "nss",      sections: [] },
  { id: "us",       sections: [] },
  { id: "sdeu",     sections: [] },
  { id: "casopisy", sections: [] },
  { id: "kalendar", sections: ["jednani"] },
  { id: "akce",     sections: [] },
  { id: "lhuty",    sections: [] },
  { id: "redline",  sections: [] }
];
// Kotvy z uložených odkazů: dřív byly všechny zdroje na jedné stránce
// „Všechno nové" a SDEU se jmenoval cjeu. Můj výběr byl stránkou #nastaveni –
// teď je to dialog, kotva ho otevře nad Novinkami. Dvoutýdenní přehled
// (#dvatydny) nahradil Měsíc v IP a IT.
const STARE_KOTVY = { recentni: "nsoud", cjeu: "sdeu", nastaveni: "prehled", dvatydny: "mesic" };
let vyberZKotvy = false;

let currentPage = PAGES[0];
let updateNav = function () {};

function pageOf(hash) {
  const id = String(hash || "").replace(/^#/, "");
  const page = PAGES.find(p => p.id === id || p.sections.indexOf(id) >= 0) || PAGES[0];
  // Stránka jen pro vybrané účty se ostatním neotevře ani z odkazu.
  return smiVidet(page.id) ? page : PAGES[0];
}

// Přepne na stránku a odscrolluje – buď na sekci, nebo na začátek stránky.
function navigate(hash, push) {
  let id = String(hash || "").replace(/^#/, "");
  if (id === "nastaveni") {
    // Dialog potřebuje Clerk – když ještě není, otevře se po přihlášení.
    if (clerkStav === "pripraven") otevriVyber();
    else vyberZKotvy = true;
  }
  if (STARE_KOTVY[id]) {
    id = STARE_KOTVY[id];
    history.replaceState(null, "", "#" + id);
  }
  const page = pageOf(id);
  currentPage = page;
  PAGES.forEach(p => {
    const el = document.getElementById(p.id);
    if (el) el.hidden = (p !== page);
  });
  // Redline se načte až při prvním otevření své stránky, ne s každým Owl.
  if (page.id === "redline") {
    const okno = document.getElementById("redline-okno");
    if (okno && !okno.getAttribute("src")) okno.src = okno.dataset.src;
  }

  // Skok bez animace (html má scroll-behavior: smooth) – jinak by se nová
  // stránka ukázala na pozici té staré a teprve pak odrolovala nahoru.
  const section = page.sections.indexOf(id) >= 0 ? document.getElementById(id) : null;
  if (section) section.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: 0, behavior: "instant" });

  if (push) {
    history.pushState(null, "", "#" + (id || page.id));
    const nadpis = document.querySelector("#" + page.id + " .page-title");
    if (nadpis) {
      nadpis.setAttribute("tabindex", "-1");
      nadpis.focus({ preventScroll: true });
    }
  }
  updateNav();
}

// Tlačítko v hlavičce (shadcn SidebarTrigger): na širokém okně navigaci
// sbalí na ikony a zase rozbalí (pamatuje si to prohlížeč), na úzkém ji
// vysune jako list přes stránku – ten zavře odkaz, závěs nebo Esc.
function initPrepinacNavigace(links) {
  const root = document.documentElement;
  const btn = document.getElementById("nav-prepinac");
  if (!btn) return;
  const uzke = window.matchMedia("(max-width: 1023px)");
  const zavri = () => root.classList.remove("nav-otevrena");
  btn.addEventListener("click", () => {
    if (uzke.matches) { root.classList.toggle("nav-otevrena"); return; }
    const sbalena = root.classList.toggle("nav-sbalena");
    try { localStorage.setItem("owl-nav", sbalena ? "sbalena" : "otevrena"); } catch (e) { /* bez úložiště */ }
  });
  links.forEach(a => a.addEventListener("click", zavri));
  const zaves = document.getElementById("nav-zaves");
  if (zaves) zaves.addEventListener("click", zavri);
  document.addEventListener("keydown", e => { if (e.key === "Escape") zavri(); });
  uzke.addEventListener("change", zavri);
}

function initNav() {
  const links = Array.from(document.querySelectorAll("#sidenav a"));

  // Zvýrazněná je aktuální stránka (volá navigate). Na sekce uvnitř stránky
  // navigace neodkazuje, takže na posunu nezáleží.
  function update() {
    links.forEach(a => {
      const on = String(a.getAttribute("href") || "").replace(/^#/, "") === currentPage.id;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  links.forEach(a => a.addEventListener("click", e => {
    // Skok si řešíme sami – cílová sekce může být na skryté stránce.
    e.preventDefault();
    navigate(a.getAttribute("href"), true);
  }));
  // Logo vede na Novinky (na začátek stránky); když už tam jsme,
  // nový záznam do historie nepřidá.
  const znacka = document.querySelector(".znacka");
  if (znacka) znacka.addEventListener("click", e => {
    e.preventDefault();
    navigate("#prehled", location.hash !== "#prehled");
  });
  window.addEventListener("popstate", () => navigate(location.hash, false));
  updateNav = update;
  initPrepinacNavigace(links);
}

// Indikátor dnešního sběru: zelená = dnes (podle hodin prohlížeče) doběhla
// judikatura i časopisy, jinak oranžová. Workflow zapíše data/beh-*.json jen
// po úspěšném sběru a commitne ho až na konci běhu, takže dnešní datum v něm
// = doběhlo. Čas = začátek posledního sběru (`generated` ve zdrojích se bez
// novinek nemění, proto ne ten).
function showUpdated(behy) {
  const casy = (behy || []).filter(t => t > 0);
  if (!casy.length) return;
  const dnes = isoOf(new Date());
  const hotovo = casy.length === BEHY.length && casy.every(t => isoOf(new Date(t)) === dnes);
  const posledni = new Date(Math.max(...casy));
  const cas = posledni.getHours() + ":" + String(posledni.getMinutes()).padStart(2, "0");
  const kdy = isoOf(posledni) === dnes ? "dnes " + cas
    : posledni.getDate() + ". " + (posledni.getMonth() + 1) + ". " + cas;
  const text = (hotovo ? "Dnešní sběr doběhl" : "Dnešní sběr ještě nedoběhl") + ", naposledy " + kdy;
  const stav = hotovo ? "hotovo" : "ceka";
  const el = document.getElementById("updated");
  el.textContent = text;
  el.dataset.stav = stav;
  el.title = hotovo ? "Judikatura i časopisy se dnes aktualizovaly."
    : "Sběr běží brzy ráno, GitHub ho ale někdy pustí o pár hodin později.";
  // Na telefonu hlavička indikátor nemá – je v popisu Novinek.
  const m = document.getElementById("updated-m");
  if (m) { m.textContent = text + "."; m.dataset.stav = stav; }
}

function initApp() {
  // Prohlížeč se po refreshi snaží obnovit pozici scrollu, jenže obsah tu
  // dorazí až po fetchi – stránka by se pod ním nafoukla a poskočila.
  // Necháme si scroll pod kontrolou a začínáme nahoře.
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";

  // Každý zdroj stáhneme jen jednou a sdílíme mezi sekcemi (všechno / nové).
  // Výchozí výběr (oblasti, senáty NS) se musí znát dřív, než se filtruje.
  const vyberPromise = Promise.all([
    fetchJson("data/oblasti.json").catch(() => null),
    fetchJson("data/ns_senaty.json").catch(() => null)
  ]).then(([oblasti, senaty]) => nastavVyber(oblasti, senaty));
  // Filtruje se až při vykreslení (vykresliZdroje) – výběr se po přihlášení
  // může změnit a data se kvůli tomu znovu nestahují.
  const feedPromises = FEEDS.map(f => vyberPromise.then(() => nactiZdroj(f)));
  // Měsíční přehled a kalendář akcí se generují zvlášť – když chybí, jen
  // se nevykreslí; zbytek stránky na ně nečeká déle než na feedy.
  const digestPromise = fetchJson("digest.json").catch(() => null);
  const clerkSkripty = nactiClerkSkripty();
  clerkSkripty.catch(() => {});   // chybu vyřeší initClerk()
  const akcePromise = fetchJson("akce.json").catch(() => null);
  const behyPromise = Promise.all(BEHY.map(u => fetchJson(u)
    .then(d => Date.parse(d && d.beh || "") || 0).catch(() => 0)));
  // Kdo tu minule byl přihlášený, na toho se počká (viz níž); smí-li vidět
  // Kalendář jednání, jeho data se stahují hned (vykreslí se po Clerku).
  const priznak = priznakUctu();
  if (priznak && priznak.indexOf("kalendar") >= 0) nactiKalendar();
  initNav();
  initNovinkyFiltr();
  initUvod();
  initArchivPrepinac();
  initFiltrOblasti();
  initNastaveni();
  initLhuty();
  initRedlineRam();

  // Vykreslíme až všechny feedy dorazí (stahují se paralelně, jsou ze
  // stejného původu). Jedno překreslení místo tří – stránka při načítání
  // neposkakuje. Selhání jednoho feedu ostatní nezdrží.
  // Čekáme i na fonty, ať text po odkrytí nepřeskočí na jiné písmo. Jen na
  // řezy Geistu, ne na document.fonts.ready – to čeká na načtení celého
  // dokumentu včetně skriptů Clerku. Nejdéle ale CLERK_CEKANI_MS.
  const fontsReady = Promise.race([
    document.fonts
      ? Promise.all(["400", "500", "600"].map(w => document.fonts.load(w + " 1em Geist"))).catch(() => {})
      : Promise.resolve(),
    new Promise(ok => setTimeout(ok, CLERK_CEKANI_MS))
  ]);
  Promise.all([Promise.allSettled(feedPromises), digestPromise, fontsReady, akcePromise, behyPromise])
    .then(([results, digest, , akce, behy]) => {
      zdrojeVysledky = results;
      oznacNove(results, behy);
      ukazOkna();
      vykresliZdroje();
      vykresliNastaveni();
      renderDigest(digest);
      renderAkce(akce);
      const clerkHotovo = initClerk(clerkSkripty);
      // Kdo tu minule byl přihlášený, tomu stránku odkryjeme, až je známý
      // účet – jinak by mu probliknul výchozí výběr a hlavička bez účtu. Na
      // Clerk ale čekáme jen chvíli; když nestihne, doběhne až po odkrytí.
      // Nepřihlášený nečeká vůbec: Clerk mu jen doplní tlačítka v hlavičce
      // a poznámky pod seznamy.
      if (!priznak) return;
      const cekani = new Promise(ok => setTimeout(ok, CLERK_CEKANI_MS));
      return Promise.race([clerkHotovo, cekani]);
    })
    .then(() => {
      // Až teď je jasná výška stránky – otevřeme kotvu z adresy (a přepočítáme
      // zvýraznění) ještě než stránku odkryjeme, ať nic nepřeskočí.
      navigate(location.hash, false);
      document.documentElement.classList.remove("is-loading");
    });

  Promise.all([Promise.allSettled(feedPromises), behyPromise])
    .then(([, behy]) => showUpdated(behy));
}

initApp();