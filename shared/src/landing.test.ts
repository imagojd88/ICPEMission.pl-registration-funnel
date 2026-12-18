import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computePrice, pricingAt, priceLevels, DEFAULT_PRICING, type PricingConfig } from './pricing.ts';
import { pricingFor } from './currencies.ts';
import { normalizePaymentPlan, planLabel } from './paymentPlan.ts';
import {
  LANDING_FIELDS, LANDING_LANGS, LANDING_SECTION_TYPES, cleanLText, isLandingImageSrc, landingCta, landingExport, landingPriceTable,
  landingSchedule, landingTexts, missingTranslations, missingTranslationsTotal, normalizeLandingConfig, pickLandingText, publicLandingConfig,
  type LandingConfig, type LandingEngine,
} from './landing.ts';

const ENGINE: LandingEngine = { computePrice, pricingAt, pricingFor, priceLevels };

/** Cennik United In Mission (PLN bazowy + stałe EUR / USD „za pobyt”) — jak w `currencies.test.ts`. */
const UIM: PricingConfig = {
  ...DEFAULT_PRICING, currency: 'PLN', formationFee: 0, mealsFee: 575, nights: 5, discountCodes: {}, options: { transport: 0, bedding: 0 },
  childBrackets: [
    { ltAge: 3, multiplier: 0 },
    { ltAge: 10, multiplier: 1, eventMultiplier: 1, mealsMultiplier: 1, mealsDiscountAmount: 150 },
  ],
  rooms: [
    { id: '1', name: 'Miejsce w pokoju', cap: 8, perPerson: 125 },
    { id: '2', name: 'Pokój dla dwóch osób', cap: 2, perPerson: 250, priceUnit: 'room', stock: 18, depositPct: 50 },
    { id: '3', name: 'Pokój jednoosobowy', cap: 1, perPerson: 365, stock: 4, depositPct: 50 },
    { id: '4', name: 'Domek na wyłączność', cap: 11, perPerson: 1000, priceUnit: 'room', stock: 4, reserved: 1, depositPct: 50 },
  ],
  baseTierName: 'Early bird',
  priceTiers: [
    { id: 'pre', name: 'Pre-Summer', from: '2027-05-01', mealsFee: 625, rooms: { '1': 135, '2': 250, '3': 375, '4': 1110 } },
    { id: 'reg', name: 'Regular', from: '2027-07-01', mealsFee: 650, rooms: { '1': 150, '2': 290, '3': 420, '4': 1300 } },
  ],
  paymentPlan: {
    enabled: true,
    installments: [
      { id: 'a', label: 'Zadatek', pct: 20, due: 'registration' },
      { id: 'b', label: 'II rata', pct: 30, due: '2027-04-20' },
      { id: 'c', label: 'Dopłata', pct: 50, due: '2027-07-31' },
    ],
  },
  currencies: {
    EUR: {
      perStay: true, formationFee: 0, mealsFee: 135, options: { transport: 0, bedding: 0 },
      rooms: { '1': 145, '2': 290, '3': 425, '4': 1165 },
      bracketMealsDiscounts: { '10': 35 },
      tiers: {
        pre: { mealsFee: 150, rooms: { '1': 155, '2': 285, '3': 435, '4': 1295 } },
        reg: { mealsFee: 155, rooms: { '1': 175, '2': 330, '3': 485, '4': 1515 } },
      },
    },
    USD: {
      perStay: true, formationFee: 0, mealsFee: 150, options: { transport: 0, bedding: 0 },
      rooms: { '1': 165, '2': 330, '3': 480, '4': 1300 },
      bracketMealsDiscounts: { '10': 40 },
      tiers: {
        pre: { mealsFee: 165, rooms: { '1': 175, '2': 320, '3': 485, '4': 1445 } },
        reg: { mealsFee: 170, rooms: { '1': 195, '2': 375, '3': 545, '4': 1690 } },
      },
    },
  },
};

test('normalizacja: nieznane typy, niedozwolone pola, złe adresy i obce języki są wycinane; wynik jest stabilny', () => {
  const raw = {
    version: 7,
    cokolwiek: 'x',
    sections: [
      { id: 'hero', type: 'hero', title: { pl: ' Tytuł ', de: 'Titel', en: '' }, faq: [{ q: 'a', a: 'b' }], image: { src: 'javascript:alert(1)' }, email: 'x@y.pl' },
      { type: 'pricing', visible: false, lead: 'Wstęp', facts: [{ value: '200' }], rows: [{ price: 1200 }], prices: { PLN: 1 }, lists: [{ title: 'W cenie', items: ['a', { en: 'b' }, 7, ''] }] },
      { type: 'video', title: 'x' },
      'śmieć',
      { id: 'hero', type: 'venue', gallery: [{ src: '/events/x/a.jpg', w: 1200, h: 800, caption: { pl: 'A' } }, { src: '//evil.example/x.jpg' }, { src: 'https://cdn.example.org/b.jpg', pos: 'center 30%' }, { src: '/a/../../etc/passwd' }] },
      { type: 'travel', mapUrl: 'http://maps.example', address: 'ul. Ochabska 133' },
      { type: 'travel', mapUrl: 'https://www.google.com/maps/search/?api=1&query=Kiczyce' },
      { type: 'contact', email: 'info@icpemission.pl' },
      { type: 'contact', email: 'zły adres' },
    ],
  };
  const { config, problems } = normalizeLandingConfig(raw);
  assert.equal(config.version, 1);
  assert.deepEqual(Object.keys(config), ['version', 'sections']);
  assert.deepEqual(config.sections.map((s) => s.type), ['hero', 'pricing', 'venue', 'travel', 'travel', 'contact', 'contact']);
  assert.deepEqual(config.sections.map((s) => s.id), ['hero', 'pricing', 'venue', 'travel', 'travel-2', 'contact', 'contact-2']);
  const hero = config.sections[0];
  assert.deepEqual(hero.title, { pl: 'Tytuł' });
  assert.equal(hero.faq, undefined);
  assert.equal(hero.email, undefined);
  assert.equal(hero.image, undefined);
  assert.equal(hero.visible, true);
  const pricing = config.sections[1] as unknown as Record<string, unknown>;
  assert.equal(pricing.visible, false);
  assert.deepEqual(Object.keys(pricing).sort(), ['id', 'lead', 'lists', 'type', 'visible']); // żadnych ręcznych cen
  assert.deepEqual(config.sections[1].lists, [{ title: { pl: 'W cenie' }, items: [{ pl: 'a' }, { en: 'b' }] }]);
  assert.deepEqual(config.sections[2].gallery, [
    { src: '/events/x/a.jpg', caption: { pl: 'A' }, w: 1200, h: 800 },
    { src: 'https://cdn.example.org/b.jpg', pos: 'center 30%' },
  ]);
  assert.equal(config.sections[3].mapUrl, undefined);
  assert.deepEqual(config.sections[3].address, { pl: 'ul. Ochabska 133' });
  assert.match(String(config.sections[4].mapUrl), /^https:\/\/www\.google\.com\/maps/);
  assert.equal(config.sections[5].email, 'info@icpemission.pl');
  assert.equal(config.sections[6].email, undefined);
  assert.ok(problems.length >= 6, problems.join(' | '));
  assert.ok(problems.some((p) => p.includes('nieznany typ')));
  assert.ok(problems.some((p) => p.includes('adres zdjęcia')));
  assert.ok(problems.some((p) => p.includes('link do mapy')));
  assert.ok(problems.some((p) => p.includes('e-mail')));
  // drugi przebieg niczego nie zmienia i nie ma uwag
  const again = normalizeLandingConfig(config);
  assert.deepEqual(again.config, config);
  assert.deepEqual(again.problems, []);
});

test('normalizacja: puste / błędne wejście daje pusty landing, limity są pilnowane', () => {
  assert.deepEqual(normalizeLandingConfig(null), { config: { version: 1, sections: [] }, problems: [] });
  assert.deepEqual(normalizeLandingConfig(undefined).config.sections, []);
  assert.equal(normalizeLandingConfig('tekst').problems.length, 1);
  assert.equal(normalizeLandingConfig({ sections: 'x' }).problems.length, 1);
  const many = normalizeLandingConfig({ sections: Array.from({ length: 45 }, () => ({ type: 'note', title: 'x' })) });
  assert.equal(many.config.sections.length, 30);
  assert.equal(new Set(many.config.sections.map((s) => s.id)).size, 30);
  assert.ok(many.problems.some((p) => p.includes('Najwyżej 30')));
  const long = normalizeLandingConfig({ sections: [{ type: 'note', title: 'x'.repeat(1000), body: 'y'.repeat(9000) }] }).config.sections[0];
  assert.equal(long.title?.pl?.length, 300);
  assert.equal(long.body?.pl?.length, 6000);
  // każdy typ ma listę pól, a pola „z systemu” nie mają niczego liczbowego
  for (const t of LANDING_SECTION_TYPES) assert.ok(LANDING_FIELDS[t].length > 0, t);
  for (const t of ['pricing', 'schedule'] as const) for (const f of LANDING_FIELDS[t]) assert.ok(['kicker', 'title', 'lead', 'note', 'lists'].includes(f), `${t}.${f}`);
  // plik eksportu jest przyjmowany jak sama konfiguracja
  const cfg: LandingConfig = { version: 1, sections: [{ id: 'a', type: 'note', visible: true, title: { pl: 'T' } }] };
  const exp = landingExport(cfg, { slug: 'x', exportedAt: '2026-12-17T10:00:00.000Z' });
  assert.equal(exp.kind, 'icpe-landing');
  assert.deepEqual(normalizeLandingConfig(JSON.parse(JSON.stringify(exp))), { config: cfg, problems: [] });
});

test('adresy zdjęć: tylko ścieżka strony albo https', () => {
  for (const ok of ['/events/united-in-mission/main.jpg', '/uploads/a_b-1.webp', 'https://icpe-api.onrender.com/uploads/x.jpg', 'https://pub-1.r2.dev/a/b.png?x=1']) assert.equal(isLandingImageSrc(ok), true, ok);
  for (const bad of ['', 'main.jpg', '//host/x.jpg', 'http://host/x.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAA', '/a b.jpg', '/a/../b.jpg', 'https://host/x.jpg" onerror="x', 'https://host/<x>', 5, null]) assert.equal(isLandingImageSrc(bad), false, String(bad));
});

test('wybór języka z zapasem: język → EN → PL → pierwszy dostępny', () => {
  const t = { pl: 'po polsku', en: 'in English', ko: '한국어' };
  assert.equal(pickLandingText(t, 'pl'), 'po polsku');
  assert.equal(pickLandingText(t, 'ko'), '한국어');
  assert.equal(pickLandingText(t, 'zh'), 'in English');
  assert.equal(pickLandingText(t, 'it'), 'in English');
  assert.equal(pickLandingText(t, 'zh-Hans'), 'in English');
  assert.equal(pickLandingText({ pl: 'tylko PL' }, 'it'), 'tylko PL');
  assert.equal(pickLandingText({ pl: 'PL', en: '   ' }, 'en'), 'PL');
  assert.equal(pickLandingText({ it: 'solo IT' }, 'pl'), 'solo IT');
  assert.equal(pickLandingText({ en: 'EN' }, 'pl'), 'EN'); // PL bez wersji polskiej → EN
  assert.equal(pickLandingText(undefined, 'pl'), '');
  assert.equal(pickLandingText('zwykły tekst', 'en'), 'zwykły tekst');
  assert.deepEqual(cleanLText({ pl: ' a ', en: '', xx: 'b' }), { pl: 'a' });
  assert.equal(cleanLText({ en: '  ' }), undefined);
  assert.deepEqual(cleanLText('x\u0000y\r\nz'), { pl: 'xy\nz' });
});

test('wersja publiczna: ukryte sekcje nie wychodzą, kolejność zostaje', () => {
  const cfg = normalizeLandingConfig({ sections: [
    { id: 'a', type: 'hero', title: 'A' },
    { id: 'b', type: 'faq', visible: false, faq: [{ q: 'tajne pytanie', a: 'tajna odpowiedź' }] },
    { id: 'c', type: 'pricing' },
    { id: 'd', type: 'cta', visible: false },
    { id: 'e', type: 'contact', email: 'info@icpemission.pl' },
  ] }).config;
  const pub = publicLandingConfig(cfg);
  assert.deepEqual(pub.sections.map((s) => s.id), ['a', 'c', 'e']);
  assert.equal(JSON.stringify(pub).includes('tajn'), false);
  assert.equal(cfg.sections.length, 5); // wejście bez zmian
  assert.deepEqual(publicLandingConfig(null).sections, []);
});

test('brakujące tłumaczenia: licznik per język', () => {
  const cfg = normalizeLandingConfig({ sections: [
    { id: 'a', type: 'about', title: { pl: 'T', en: 'T' }, body: { pl: 'B' }, lists: [{ title: { pl: 'L', en: 'L', it: 'L' }, items: [{ pl: 'i' }] }], image: { src: '/a.jpg', alt: { pl: 'alt', en: 'alt' } } },
    { id: 'b', type: 'note', visible: false, title: { pl: 'ukryta' } },
  ] }).config;
  assert.equal(landingTexts(cfg.sections[0]).length, 5);
  assert.deepEqual(missingTranslations(cfg.sections[0], ['pl', 'en', 'it']), { pl: 0, en: 2, it: 4 });
  assert.deepEqual(missingTranslationsTotal(cfg, ['pl', 'en']), { pl: 0, en: 2 });
  assert.deepEqual(missingTranslationsTotal(cfg, ['pl', 'en'], false), { pl: 0, en: 3 });
});

test('przycisk zapisu: odliczanie → formularz → zamknięte; limit dziś nie blokuje', () => {
  const now = Date.parse('2027-01-10T12:00:00Z');
  assert.deepEqual(landingCta({ status: 'OPEN', registrationOpensAt: '2027-01-16T09:00:00.000Z', now }), { kind: 'countdown', opensAt: '2027-01-16T09:00:00.000Z' });
  assert.deepEqual(landingCta({ status: 'OPEN', registrationOpensAt: '2027-01-16T09:00:00.000Z', now: Date.parse('2027-01-16T09:00:00Z') }), { kind: 'register', full: false });
  assert.deepEqual(landingCta({ status: 'OPEN', registrationOpensAt: null, capacity: 200, registeredCount: 199, now }), { kind: 'register', full: false });
  assert.deepEqual(landingCta({ status: 'OPEN', capacity: 200, registeredCount: 200, now }), { kind: 'register', full: true });
  assert.deepEqual(landingCta({ status: 'OPEN', capacity: 0, registeredCount: 50, now }), { kind: 'register', full: false });
  assert.deepEqual(landingCta({ status: 'OPEN', registrationOpensAt: 'nie-data', now }), { kind: 'register', full: false });
  for (const s of ['CLOSED', 'DRAFT', 'ARCHIVED', undefined, null]) assert.deepEqual(landingCta({ status: s, now }), { kind: 'closed' });
});

const DATES = ['2027-01-16', '2027-05-01', '2027-07-01'];
const adult = { type: 'adult' as const, age: 40 };
const direct = (cur: string, date: string, roomId: string, people: Array<{ type: 'adult' | 'child'; age: number }>) =>
  computePrice({ rooms: [{ roomId, participants: people }] }, pricingAt(pricingFor(UIM, cur), date));

/** Kwoty z broszury United In Mission (tabela cen, trzy poziomy). */
const BROCHURE = {
  PLN: { person: [1200, 1300, 1400], two: [2400, 2500, 2750], single: [2400, 2500, 2750], cabin: [5000, 5550, 6500], board: [575, 625, 650], child: [1050, 1150, 1250], from: 1200 },
  EUR: { person: [280, 305, 330], two: [560, 585, 640], single: [560, 585, 640], cabin: [1165, 1295, 1515], board: [135, 150, 155], child: [245, 270, 295], from: 280 },
  USD: { person: [315, 340, 365], two: [630, 650, 715], single: [630, 650, 715], cabin: [1300, 1445, 1690], board: [150, 165, 170], child: [275, 300, 325], from: 315 },
} as const;

for (const cur of ['PLN', 'EUR', 'USD'] as const) {
  test(`cennik landingu ${cur}: wiersze × trzy poziomy = computePrice = broszura`, () => {
    const t = landingPriceTable(UIM, cur, ENGINE, '2027-01-20');
    assert.ok(t);
    const b = BROCHURE[cur];
    assert.equal(t.currency, cur);
    assert.equal(t.free, false);
    assert.equal(t.nights, 5);
    assert.deepEqual(t.levels.map((l) => [l.id, l.name, l.from, l.until, l.active]), [
      ['base', 'Early bird', null, '2027-04-30', true],
      ['pre', 'Pre-Summer', '2027-05-01', '2027-06-30', false],
      ['reg', 'Regular', '2027-07-01', null, false],
    ]);
    const [place, two, single, cabin] = t.rows;
    assert.deepEqual([place.mode, place.people, place.prices], ['person', 1, [...b.person]]);
    assert.deepEqual([two.mode, two.people, two.prices], ['group', 2, [...b.two]]);
    assert.deepEqual([single.mode, single.people, single.prices], ['person', 1, [...b.single]]);
    assert.deepEqual([cabin.mode, cabin.people, cabin.prices, cabin.extraPerPerson], ['whole', 11, [...b.cabin], [...b.board]]);
    // te same kwoty prosto z silnika
    DATES.forEach((d, i) => {
      assert.equal(place.prices[i], direct(cur, d, '1', [adult]).total);
      assert.equal(two.prices[i], direct(cur, d, '2', [adult, adult]).total);
      assert.equal(single.prices[i], direct(cur, d, '3', [adult]).total);
      // domek: 5 dorosłych = domek + 5 × wyżywienie
      assert.equal(cabin.prices[i] + 5 * (cabin.extraPerPerson?.[i] ?? 0), direct(cur, d, '4', [adult, adult, adult, adult, adult]).total);
    });
    // limity puli publicznej (limit − rezerwa) i wyższy zadatek
    assert.deepEqual(t.rows.map((r) => r.stock), [undefined, 18, 4, 3]);
    assert.deepEqual(t.rows.map((r) => r.depositPct), [undefined, 50, 50, 50]);
    // dzieci: do 3 lat bezpłatnie, 3–9 taniej, od 10 lat jak dorosły
    assert.equal(t.childRoomId, '1');
    assert.deepEqual(t.children, [
      { fromAge: 0, ltAge: 3, prices: [0, 0, 0], free: true },
      { fromAge: 3, ltAge: 10, prices: [...b.child], free: false },
    ]);
    assert.equal(t.adultFromAge, 10);
    assert.deepEqual(t.adultPrices, [...b.person]);
    DATES.forEach((d, i) => assert.equal(t.children[1].prices[i], direct(cur, d, '1', [{ type: 'child', age: 5 }]).total));
    assert.equal(t.fromPrice, b.from);
    assert.equal(t.noRoomPrices, undefined);
  });
}

test('cennik landingu: poziom obowiązujący dziś, cena „od”, event bez poziomów / bez pokoi / bezpłatny', () => {
  const pre = landingPriceTable(UIM, 'PLN', ENGINE, '2027-05-15');
  assert.deepEqual(pre?.levels.map((l) => l.active), [false, true, false]);
  assert.equal(pre?.fromPrice, 1300);
  assert.equal(landingPriceTable(UIM, 'EUR', ENGINE, '2027-08-01')?.fromPrice, 330);
  // waluta bez cennika w evencie → cennik bazowy
  const noCur: PricingConfig = { ...UIM, currencies: undefined };
  assert.equal(landingPriceTable(noCur, 'EUR', ENGINE, '2027-01-20')?.currency, 'PLN');
  // bez poziomów: jeden poziom „base”
  const flat = landingPriceTable({ ...UIM, priceTiers: [], currencies: undefined }, 'PLN', ENGINE, '2027-06-01');
  assert.deepEqual(flat?.levels.map((l) => [l.id, l.active]), [['base', true]]);
  assert.deepEqual(flat?.rows[0].prices, [1200]);
  // bez pokoi: cena osoby bez noclegu
  const day = landingPriceTable({ ...DEFAULT_PRICING, rooms: [], nights: 0, formationFee: 50, mealsFee: 80, priceTiers: [] }, 'PLN', ENGINE, '2027-01-01');
  assert.deepEqual(day?.rows, []);
  assert.deepEqual(day?.noRoomPrices, [130]);
  assert.equal(day?.fromPrice, 130);
  assert.deepEqual(day?.children.map((c) => [c.fromAge, c.ltAge, c.prices[0], c.free]), [[0, 4, 0, true], [4, 13, 106, false], [13, 18, 122, false]]);
  const free = landingPriceTable({ ...UIM, free: true }, 'PLN', ENGINE);
  assert.equal(free?.free, true);
  assert.deepEqual(free?.rows, []);
  assert.equal(landingPriceTable(null, 'PLN', ENGINE), null);
});

test('harmonogram landingu: raty z planu eventu, nazwy przez planLabel, wyższy zadatek typów', () => {
  const s = landingSchedule(UIM);
  assert.deepEqual(s?.items, [
    { id: 'a', label: 'Zadatek', pct: 20, due: 'registration' },
    { id: 'b', label: 'II rata', pct: 30, due: '2027-04-20' },
    { id: 'c', label: 'Dopłata', pct: 50, due: '2027-07-31' },
  ]);
  assert.deepEqual(s?.higherDeposits, [{ pct: 50, roomIds: ['2', '3', '4'] }]);
  assert.deepEqual(s?.items.map((i) => planLabel(i.label, 'en')), ['Deposit', 'Second instalment', 'Balance']);
  // kolejność i identyfikatory jak w `normalizePaymentPlan`; ostatnia rata domyka do 100%
  const messy = { enabled: true, installments: [{ id: 'z', label: 'Reszta', pct: 10, due: '2027-07-31' }, { id: 'y', pct: 40, due: '2027-03-01' }, { id: 'x', label: 'Zadatek', pct: 25, due: 'registration' as const }] };
  const m = landingSchedule({ paymentPlan: messy, rooms: [] });
  assert.deepEqual(m?.items.map((i) => i.id), normalizePaymentPlan(messy)?.installments.map((i) => i.id));
  assert.deepEqual(m?.items.map((i) => i.pct), [25, 40, 35]);
  assert.equal(landingSchedule({ ...UIM, paymentPlan: { enabled: false, installments: UIM.paymentPlan!.installments } }), null);
  assert.equal(landingSchedule({ ...UIM, free: true }), null);
  assert.equal(landingSchedule({ ...UIM, paymentPlan: undefined }), null);
  assert.equal(landingSchedule(null), null);
});

// ── Treść startowa United In Mission (plik w repo) ──────────────────────────────────────────

function findRepoFile(rel: string): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const roots = [
    process.env.ICPE_REPO,
    join(here, '..', '..'),
    process.env.HOME ? join(process.env.HOME, 'mnt', 'ICPEMission.pl registration funnel') : undefined,
    '/Users/jacekdudzic/Documents/Claude/Projects/ICPEMission.pl registration funnel',
  ].filter((x): x is string => !!x);
  for (const r of roots) {
    const p = join(r, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

test('treść startowa United In Mission: przechodzi walidację, komplet 5 języków, bez ręcznych cen', () => {
  const path = findRepoFile('docs/22-landing-united-in-mission.json');
  assert.ok(path, 'Nie znaleziono docs/22-landing-united-in-mission.json — uruchom test z ICPE_REPO=<katalog repo>.');
  const text = readFileSync(path, 'utf8');
  const raw = JSON.parse(text);
  assert.equal(raw.kind, 'icpe-landing');
  const { config, problems } = normalizeLandingConfig(raw);
  assert.deepEqual(problems, []);
  // normalizacja niczego nie zmienia (plik jest już w postaci kanonicznej)
  assert.deepEqual(config, raw.landing);
  assert.ok(Buffer.byteLength(JSON.stringify(config)) < 400_000);
  assert.deepEqual(config.sections.map((s) => s.type), ['hero', 'about', 'speakers', 'venue', 'pricing', 'family', 'schedule', 'travel', 'faq', 'note', 'contact', 'cta']);
  assert.ok(config.sections.every((s) => s.visible));
  // komplet pięciu języków w każdym tekście każdej sekcji
  assert.deepEqual(missingTranslationsTotal(config, LANDING_LANGS, false), { pl: 0, en: 0, it: 0, ko: 0, zh: 0 });
  for (const s of config.sections) {
    for (const t of landingTexts(s)) assert.deepEqual(Object.keys(t).sort(), [...LANDING_LANGS].sort(), `${s.id}: ${JSON.stringify(t).slice(0, 80)}`);
    assert.ok(landingTexts(s).length > 0 || s.type === 'contact', s.id);
  }
  assert.deepEqual(Object.keys(config.seo?.title ?? {}).sort(), [...LANDING_LANGS].sort());
  // sekcje „z systemu” nie niosą cen; w całej treści nie ma kwot w żadnej walucie
  assert.equal(/\d[\d\s.,]*\s?(zł|PLN|EUR|USD|€)|[€$]\s?\d|\$\d/.test(text), false, 'w treści startowej jest kwota — ceny mają pochodzić wyłącznie z cennika eventu');
  // kontakt, mapa jako zwykły link, pięciu wykładowców z listy zapasowej
  assert.equal(config.sections.find((s) => s.type === 'contact')?.email, 'info@icpemission.pl');
  assert.match(String(config.sections.find((s) => s.type === 'travel')?.mapUrl), /^https:\/\/www\.google\.com\/maps\//);
  assert.equal(config.sections.find((s) => s.type === 'speakers')?.people?.length, 5);
  // zdjęcia: ścieżki statyczne z wymiarami; pliki istnieją w app/public
  const images = config.sections.flatMap((s) => [...(s.image ? [s.image] : []), ...(s.gallery ?? [])]);
  assert.ok(images.length >= 14);
  for (const im of images) {
    assert.match(im.src, /^\/events\/united-in-mission\/[a-z0-9_-]+\.jpg$/);
    assert.ok(im.w && im.h, im.src);
    assert.ok(findRepoFile(join('app', 'public', im.src)), `brak pliku ${im.src}`);
  }
  for (const p of config.sections.find((s) => s.type === 'speakers')?.people ?? []) assert.ok(p.photo && findRepoFile(join('app', 'public', p.photo)), String(p.photo));
  // kopia pod adresem strony (przycisk „Wczytaj treść startową”) jest identyczna
  const pub = findRepoFile('app/public/events/united-in-mission/landing.json');
  assert.ok(pub);
  assert.equal(readFileSync(pub, 'utf8'), text);
});
