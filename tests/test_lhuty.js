// Testy kalkulačky lhůt (docs/lhuty.js): node --test tests/test_lhuty.js
//
// Očekávané dny jsou spočítané ručně z kalendáře, ne funkcemi z lhuty.js.

"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const L = require("../docs/lhuty.js");

const konec = (start, pocet, jednotka) => L.spocitej(start, pocet, jednotka).konec;

test("velikonoční neděle", () => {
  assert.equal(L.velikonocniNedele(2000), "2000-04-23");
  assert.equal(L.velikonocniNedele(2024), "2024-03-31");
  assert.equal(L.velikonocniNedele(2025), "2025-04-20");
  assert.equal(L.velikonocniNedele(2026), "2026-04-05");
  assert.equal(L.velikonocniNedele(2027), "2027-03-28");
  assert.equal(L.velikonocniNedele(2038), "2038-04-25");
});

test("svátky: pevné, Velikonoce a Velký pátek až od 2016", () => {
  assert.equal(L.svatek("2026-12-24"), "Štědrý den");
  assert.equal(L.svatek("2026-11-17"), "Den boje za svobodu a demokracii");
  assert.equal(L.svatek("2026-04-06"), "Velikonoční pondělí");
  assert.equal(L.svatek("2026-04-03"), "Velký pátek");
  assert.equal(L.svatek("2016-03-25"), "Velký pátek");
  assert.equal(L.svatek("2015-04-03"), null);        // Velký pátek 2015 ještě svátkem nebyl
  assert.equal(L.svatek("2015-04-06"), "Velikonoční pondělí");
  assert.equal(L.svatek("2026-12-18"), null);
  assert.equal(Object.keys(L.svatkyRoku(2026)).length, 13);
  assert.equal(Object.keys(L.svatkyRoku(2015)).length, 12);
});

test("nepracovní den: svátek má přednost před sobotou", () => {
  assert.equal(L.nepracovni("2026-12-19"), "sobota");
  assert.equal(L.nepracovni("2026-12-20"), "neděle");
  assert.equal(L.nepracovni("2026-12-26"), "2. svátek vánoční");   // sobota
  assert.equal(L.nepracovni("2026-12-21"), null);
});

test("dny: den rozhodné skutečnosti se nepočítá", () => {
  // pátek 18. 12. 2026 + 3 dny = pondělí 21. 12.
  const r = L.spocitej("2026-12-18", 3, "dny");
  assert.equal(r.prvni, "2026-12-19");
  assert.equal(r.nominalni, "2026-12-21");
  assert.equal(r.konec, "2026-12-21");
  assert.deepEqual(r.preskoceno, []);
});

test("dny: konec v sobotu se posouvá na pondělí", () => {
  // 18. 12. 2026 + 15 dnů = sobota 2. 1. 2027 → pondělí 4. 1. 2027
  const r = L.spocitej("2026-12-18", 15, "dny");
  assert.equal(r.nominalni, "2027-01-02");
  assert.equal(r.konec, "2027-01-04");
  assert.deepEqual(r.preskoceno, [
    { den: "2027-01-02", duvod: "sobota" },
    { den: "2027-01-03", duvod: "neděle" }
  ]);
});

test("dny: konec na Štědrý den se posouvá přes svátky a víkend", () => {
  // 16. 12. 2026 + 8 dnů = čtvrtek 24. 12. → pondělí 28. 12.
  const r = L.spocitej("2026-12-16", 8, "dny");
  assert.equal(r.nominalni, "2026-12-24");
  assert.equal(r.konec, "2026-12-28");
  assert.deepEqual(r.preskoceno.map(p => p.duvod),
    ["Štědrý den", "1. svátek vánoční", "2. svátek vánoční", "neděle"]);
});

test("dny: Velký pátek a Velikonoční pondělí", () => {
  // 11. 3. 2027 + 15 dnů = Velký pátek 26. 3. 2027 → úterý 30. 3.
  assert.equal(konec("2027-03-11", 15, "dny"), "2027-03-30");
  // 19. 3. 2015 + 15 dnů = pátek 3. 4. 2015, tehdy pracovní den
  assert.equal(konec("2015-03-19", 15, "dny"), "2015-04-03");
});

test("týdny: končí stejným dnem v týdnu", () => {
  // pátek 18. 12. 2026 + 2 týdny = pátek 1. 1. 2027 (svátek) → pondělí 4. 1.
  const r = L.spocitej("2026-12-18", 2, "tydny");
  assert.equal(r.nominalni, "2027-01-01");
  assert.equal(r.konec, "2027-01-04");
  // úterý 1. 12. 2026 + 2 týdny = úterý 15. 12.
  assert.equal(konec("2026-12-01", 2, "tydny"), "2026-12-15");
});

test("měsíce: den stejného označení", () => {
  // 18. 12. 2026 + 2 měsíce = čtvrtek 18. 2. 2027
  const r = L.spocitej("2026-12-18", 2, "mesice");
  assert.equal(r.nominalni, "2027-02-18");
  assert.equal(r.konec, "2027-02-18");
  assert.equal(r.chybi, false);
  // 15. 10. 2026 + 3 měsíce = pátek 15. 1. 2027
  assert.equal(konec("2026-10-15", 3, "mesice"), "2027-01-15");
});

test("měsíce: není-li takový den, poslední den měsíce", () => {
  // 31. 12. 2026 + 2 měsíce = neděle 28. 2. 2027 → pondělí 1. 3.
  const r = L.spocitej("2026-12-31", 2, "mesice");
  assert.equal(r.nominalni, "2027-02-28");
  assert.equal(r.chybi, true);
  assert.equal(r.konec, "2027-03-01");
  // 31. 1. 2028 + 1 měsíc = úterý 29. 2. 2028 (přestupný rok)
  assert.equal(konec("2028-01-31", 1, "mesice"), "2028-02-29");
  // 31. 3. 2026 + 1 měsíc = čtvrtek 30. 4. 2026
  assert.equal(konec("2026-03-31", 1, "mesice"), "2026-04-30");
});

test("roky", () => {
  // 18. 12. 2026 + 1 rok = sobota 18. 12. 2027 → pondělí 20. 12.
  assert.equal(konec("2026-12-18", 1, "roky"), "2027-12-20");
  // 29. 2. 2028 + 1 rok = středa 28. 2. 2029
  const r = L.spocitej("2028-02-29", 1, "roky");
  assert.equal(r.konec, "2029-02-28");
  assert.equal(r.chybi, true);
  // 29. 2. 2028 + 4 roky = neděle 29. 2. 2032 → pondělí 1. 3.
  assert.equal(konec("2028-02-29", 4, "roky"), "2032-03-01");
});

test("pracovní dny: přeskakují víkendy a svátky", () => {
  // pátek 18. 12. 2026: 21., 22., 23., (24.–27. volno) 28., 29. 12.
  const r = L.spocitej("2026-12-18", 5, "pracovni");
  assert.equal(r.konec, "2026-12-29");
  assert.deepEqual(r.preskoceno, []);
  // středa 16. 12. 2026 + 1 pracovní den = čtvrtek 17. 12.
  assert.equal(konec("2026-12-16", 1, "pracovni"), "2026-12-17");
  // sobota 19. 12. 2026 + 1 pracovní den = pondělí 21. 12.
  assert.equal(konec("2026-12-19", 1, "pracovni"), "2026-12-21");
});

test("psané datum: české tvary a ISO", () => {
  for (const t of ["18. 12. 2026", "18.12.2026", " 18 . 12 . 2026 ", "18/12/2026", "18-12-2026",
                   "18 12 2026", "18,12,2026", "18122026", "2026-12-18"]) {
    assert.equal(L.ctiDatum(t), "2026-12-18", t);
  }
  assert.equal(L.ctiDatum("1. 2. 2027"), "2027-02-01");
  assert.equal(L.ctiDatum("01.02.2027"), "2027-02-01");
  // rozepsané, nesmyslné a americké pořadí
  for (const t of ["", "18.", "18. 12.", "18. 12. 20", "18. 12. 202", "31. 2. 2026", "12/18/2026",
                   "0. 1. 2026", "1. 13. 2026", "abc", "18. 12. 2026 x", "1812026"]) {
    assert.equal(L.ctiDatum(t), null, t);
  }
  assert.equal(L.pisDatum("2026-12-18"), "18. 12. 2026");
  assert.equal(L.pisDatum("2027-02-01"), "1. 2. 2027");
});

test("chybné vstupy vrací text chyby", () => {
  assert.ok(L.spocitej("", 15, "dny").chyba);
  assert.ok(L.spocitej("2026-02-31", 15, "dny").chyba);
  assert.ok(L.spocitej("2026-12-18", 0, "dny").chyba);
  assert.ok(L.spocitej("2026-12-18", 1.5, "dny").chyba);
  assert.ok(L.spocitej("2026-12-18", 15, "hodiny").chyba);
  assert.ok(L.spocitej("1999-12-18", 15, "dny").chyba);
  assert.ok(L.spocitej("2026-12-18", 100000, "dny").chyba);
});

test("předpisy: úplné údaje a platné předvolby", () => {
  assert.deepEqual(L.PREDPISY.map(p => p.id), ["osr", "srs", "sr", "tr", "dr", "oz"]);
  for (const p of L.PREDPISY) {
    assert.ok(p.zkratka && p.nazev && p.par, p.id);
    assert.match(p.odkaz, /^https:\/\/www\.e-sbirka\.cz\/sb\/\d{4}\/\d+#par_\d+$/, p.id);
    assert.ok(p.pravidla.length >= 3, p.id);
    for (const v of p.predvolby) {
      assert.ok(v.nazev && v.od && v.par, p.id + " " + v.nazev);
      assert.ok(!L.spocitej("2026-12-18", v.pocet, v.jednotka).chyba, p.id + " " + v.nazev);
    }
  }
  assert.equal(L.predpis("srs").zkratka, "SŘS");
  assert.equal(L.predpis("neznamy").id, "osr");
});
