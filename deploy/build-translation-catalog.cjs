#!/usr/bin/env node
'use strict';
/**
 * Zapisuje katalog fraz systemowych do pliku JSON (domyślnie api/translation-catalog.json — plik generowany,
 * poza gitem). Uruchamiany w buildzie API (`npm --workspace=api run build`); API i tak buduje katalog przy starcie
 * z plików repo, a ten plik jest zapasem. Build NIGDY nie pada przez ten krok (błąd = ostrzeżenie), chyba że `--strict`.
 *
 *   node deploy/build-translation-catalog.cjs [--out <plik>] [--root <katalog repo>] [--strict] [--stats]
 */
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const strict = args.includes('--strict');
try {
  const lib = require('./translation-catalog.cjs');
  const root = path.resolve(opt('--root') || lib.defaultRoot());
  const out = path.resolve(opt('--out') || path.join(root, 'api', 'translation-catalog.json'));
  const catalog = lib.buildCatalog(root);
  catalog.generatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(catalog)}\n`);
  const s = catalog.stats;
  console.log(`[katalog tłumaczeń] ${s.total} pozycji (locale ${s.locale}, maile ${s.mail}, słowniki ${s.shared}), niesparsowane: ${s.unparsed} → ${path.relative(root, out)}`);
  if (args.includes('--stats')) console.log(JSON.stringify(s, null, 2));
  for (const u of catalog.unparsed) console.warn(`[katalog tłumaczeń] nie sparsowano: ${u.file}:${u.line} (${u.where}) — ${u.reason}`);
} catch (e) {
  console.warn(`[katalog tłumaczeń] nie udało się zbudować katalogu: ${e && e.message ? e.message : e}`);
  if (strict) process.exit(1);
}
