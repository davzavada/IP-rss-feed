# Redline

Porovnání dvou verzí textu s vyznačením změn. V Owl je to stránka `#redline`
(v rámu), samostatně běží na `/redline/`. Všechno se počítá v prohlížeči, text
se nikam neodesílá.

Owl je statický web bez sestavení, proto je tu zdroj (React, TypeScript, Vite,
Tailwind) a hotové soubory jsou uložené v `docs/redline/`. Po každé změně
zdroje je potřeba je sestavit znovu a uložit obojí:

```
cd redline
npm ci
npm test          # testy
npm run lint      # kontrola typů
npm run build     # zapíše do ../docs/redline/
```

Workflow Testy dělá totéž a spadne, když se `docs/redline/` od zdroje liší.
