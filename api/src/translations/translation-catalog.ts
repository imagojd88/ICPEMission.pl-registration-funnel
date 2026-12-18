import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TrCatalog, TrCatalogItem } from '../shared';

/**
 * Katalog fraz systemowych po stronie API. Źródło prawdy = pliki repo w WDROŻONEJ wersji:
 *  1) przy pierwszym użyciu katalog jest budowany z plików (`deploy/translation-catalog.cjs` — na Renderze
 *     usługa startuje w `<repo>/api`, więc `app/src/locales`, źródła maili i `shared/src` leżą obok),
 *  2) zapas: plik `api/translation-catalog.json` zapisany w buildzie (`deploy/build-translation-catalog.cjs`).
 * Błąd nigdy nie zatrzymuje API — wtedy strona tłumacza odpowiada 503.
 */
export interface LoadedCatalog { catalog: TrCatalog; byId: Map<string, TrCatalogItem>; source: string }

const EMPTY: TrCatalog = { version: 1, hash: '', langs: [], groups: {}, items: [], unparsed: [], attention: {}, stats: { total: 0, locale: 0, mail: 0, shared: 0, unparsed: 0 } };

function isCatalog(v: unknown): v is TrCatalog {
  const c = v as TrCatalog | null;
  return !!c && typeof c === 'object' && Array.isArray(c.items) && c.items.length > 0 && typeof c.groups === 'object';
}

export function indexCatalog(catalog: TrCatalog, source: string): LoadedCatalog {
  return { catalog, byId: new Map(catalog.items.map((i) => [i.id, i])), source };
}

export function loadTranslationCatalog(log: (msg: string) => void = () => undefined): LoadedCatalog {
  const cwd = process.cwd();
  const roots = [process.env.ICPE_REPO_ROOT, resolve(cwd, '..'), cwd, resolve(__dirname, '..', '..', '..')].filter((x): x is string => !!x);
  for (const root of roots) {
    const libPath = resolve(root, 'deploy', 'translation-catalog.cjs');
    if (!existsSync(libPath) || !existsSync(resolve(root, 'app', 'src', 'locales', 'en.json'))) continue;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const lib = require(libPath) as { buildCatalog: (root: string) => unknown };
      const cat = lib.buildCatalog(root);
      if (isCatalog(cat)) return indexCatalog(cat, 'repo');
    } catch (e) {
      log(`Katalog tłumaczeń: nie udało się zbudować z plików repo (${(e as Error).message})`);
    }
  }
  for (const file of [resolve(cwd, 'translation-catalog.json'), resolve(cwd, 'api', 'translation-catalog.json'), resolve(__dirname, '..', '..', 'translation-catalog.json')]) {
    if (!existsSync(file)) continue;
    try {
      const cat = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (isCatalog(cat)) return indexCatalog(cat, 'plik z buildu');
    } catch (e) {
      log(`Katalog tłumaczeń: zły plik ${file} (${(e as Error).message})`);
    }
  }
  log('Katalog tłumaczeń: brak plików repo i brak pliku z buildu — strona tłumacza będzie niedostępna.');
  return indexCatalog(EMPTY, 'brak');
}
