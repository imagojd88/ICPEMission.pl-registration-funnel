import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePrice, pricingAt, priceLevels, DEFAULT_PRICING, type PricingConfig } from './pricing.ts';
import { buildSchedule, type PaymentPlan } from './paymentPlan.ts';
import { onlineProviderFor, onlineProvidersFor, providerSupportsCurrency } from './onlinePayments.ts';
import {
  EUROPE_EUR_COUNTRIES, availableCurrencies, baseCurrency, configuredCurrencies, currencyFor, currencyPricingGaps, preferredCurrency,
  pricingFor, registrationCurrency, transferDetailsFor,
} from './currencies.ts';

/** Szablon cenników United In Mission (PLN bazowy + stałe EUR i USD „za pobyt”). */
export const UIM: PricingConfig = {
  ...DEFAULT_PRICING, currency: 'PLN', formationFee: 0, mealsFee: 575, nights: 5, discountCodes: {}, options: { transport: 0, bedding: 0 },
  childBrackets: [
    { ltAge: 3, multiplier: 0 },
    { ltAge: 10, multiplier: 1, eventMultiplier: 1, mealsMultiplier: 1, mealsDiscountAmount: 150 },
  ],
  rooms: [
    { id: '1', name: 'Miejsce w pokoju', cap: 8, perPerson: 125 },
    { id: '2', name: 'Pokój dla dwóch osób', cap: 2, perPerson: 250, priceUnit: 'room', stock: 18, depositPct: 50 },
    { id: '3', name: 'Pokój jednoosobowy', cap: 1, perPerson: 365, stock: 4 },
    { id: '4', name: 'Domek na wyłączność', cap: 11, perPerson: 1000, priceUnit: 'room', stock: 4 },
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

const adult = { type: 'adult' as const, age: 40 };
const kid = { type: 'child' as const, age: 5 };
const baby = { type: 'child' as const, age: 2 };
type P = typeof adult | typeof kid;
const DATES = ['2027-01-16', '2027-05-01', '2027-07-01']; // Early bird / Pre-Summer / Regular
const quote = (cur: string, date: string, roomId: string, people: P[]) =>
  computePrice({ rooms: [{ roomId, participants: people }] }, pricingAt(pricingFor(UIM, cur), date));
const row = (cur: string, roomId: string, people: P[]) => DATES.map((d) => quote(cur, d, roomId, people).total);

test('reguła waluty: Polska → PLN, Europa → EUR, reszta świata → USD', () => {
  assert.equal(preferredCurrency('PL', 'en'), 'PLN');
  assert.equal(preferredCurrency('Polska', 'en'), 'PLN');
  for (const c of ['IT', 'de', 'GB', 'CH', 'NO', 'MT', 'UA', 'MD', 'RS', 'XK', 'VA', 'IS', 'LI', 'AL', 'IE']) assert.equal(preferredCurrency(c, 'pl'), 'EUR', c);
  for (const c of ['KR', 'US', 'CN', 'PH', 'BR', 'RU', 'BY', 'TR', 'AU', 'IL', 'GE']) assert.equal(preferredCurrency(c, 'pl'), 'USD', c);
  // Rosja, Białoruś i Turcja celowo poza „Europą”
  for (const c of ['RU', 'BY', 'TR']) assert.equal(EUROPE_EUR_COUNTRIES.includes(c), false, c);
  assert.equal(new Set(EUROPE_EUR_COUNTRIES).size, EUROPE_EUR_COUNTRIES.length);
});

test('reguła waluty: brak kraju → język (pl → PLN, en / it → EUR, ko / zh → USD)', () => {
  assert.equal(preferredCurrency(undefined, 'pl'), 'PLN');
  assert.equal(preferredCurrency('', 'pl-PL'), 'PLN');
  assert.equal(preferredCurrency(null, 'en'), 'EUR');
  assert.equal(preferredCurrency('  ', 'it'), 'EUR');
  assert.equal(preferredCurrency(undefined, 'ko'), 'USD');
  assert.equal(preferredCurrency(undefined, 'zh-CN'), 'USD');
  // nazwa kraju inna niż Polska nie jest zgadywana → język
  assert.equal(preferredCurrency('Germany', 'en'), 'EUR');
  assert.equal(preferredCurrency('Germany', 'ko'), 'USD');
});

test('currencyFor: tylko waluty, w których event ma cennik; inaczej waluta bazowa', () => {
  assert.equal(currencyFor('IT', 'it', ['PLN', 'EUR', 'USD'], 'PLN'), 'EUR');
  assert.equal(currencyFor('KR', 'ko', ['PLN', 'EUR', 'USD'], 'PLN'), 'USD');
  assert.equal(currencyFor('KR', 'ko', ['PLN', 'EUR'], 'PLN'), 'PLN');
  assert.equal(currencyFor('IT', 'it', ['PLN'], 'PLN'), 'PLN');
  assert.equal(currencyFor('IT', 'it', null, 'PLN'), 'PLN');
  // event wyceniony bazowo w EUR: Polak bez cennika PLN płaci w EUR
  assert.equal(currencyFor('PL', 'pl', ['EUR'], 'EUR'), 'EUR');
  assert.equal(currencyFor('US', 'en', ['EUR'], 'EUR'), 'EUR');
});

test('registrationCurrency: IT → EUR, KR → USD, PL → PLN, brak kraju + en → EUR', () => {
  assert.deepEqual(availableCurrencies(UIM), ['PLN', 'EUR', 'USD']);
  assert.equal(registrationCurrency(UIM, { countryCode: 'IT' }, 'pl'), 'EUR');
  assert.equal(registrationCurrency(UIM, { countryCode: 'KR' }, 'en'), 'USD');
  assert.equal(registrationCurrency(UIM, { countryCode: 'PL' }, 'en'), 'PLN');
  assert.equal(registrationCurrency(UIM, {}, 'en'), 'EUR');
  assert.equal(registrationCurrency(UIM, null, 'zh'), 'USD');
  // event bez cenników walut działa jak dotąd
  const plain: PricingConfig = { ...UIM, currencies: undefined };
  assert.equal(registrationCurrency(plain, { countryCode: 'IT' }, 'it'), 'PLN');
  assert.equal(pricingFor(plain, 'EUR'), plain);
  assert.equal(pricingFor(UIM, 'PLN'), UIM);
  assert.equal(pricingFor(UIM, undefined), UIM);
  assert.equal(pricingFor(null, 'EUR'), null);
  assert.equal(baseCurrency(UIM), 'PLN');
});

test('United In Mission PLN: cennik bazowy bez zmian przy włączonych walutach', () => {
  assert.deepEqual(row('PLN', '1', [adult]), [1200, 1300, 1400]);
  assert.deepEqual(row('PLN', '1', [kid]), [1050, 1150, 1250]);
  assert.deepEqual(row('PLN', '2', [adult, adult]), [2400, 2500, 2750]);
  assert.deepEqual(row('PLN', '3', [adult]), [2400, 2500, 2750]);
  assert.deepEqual(row('PLN', '4', [adult, adult, kid, kid]), [5000 + 2 * 575 + 2 * 425, 5550 + 2 * 625 + 2 * 475, 6500 + 2 * 650 + 2 * 500]);
  assert.equal(quote('PLN', '2027-01-16', '1', [adult]).currency, 'PLN');
});

test('United In Mission EUR: kwoty z tabeli co do jednostki, wszystkie poziomy', () => {
  assert.deepEqual(row('EUR', '1', [adult]), [280, 305, 330]); // osoba, miejsce w pokoju
  assert.deepEqual(row('EUR', '1', [kid]), [245, 270, 295]); // dziecko 3–9
  assert.deepEqual(row('EUR', '2', [adult, adult]), [560, 585, 640]); // pokój dla dwóch osób (łącznie)
  assert.deepEqual(row('EUR', '3', [adult]), [560, 585, 640]); // pokój jednoosobowy
  // domek na wyłączność: sam domek + wyżywienie od osoby
  assert.deepEqual(DATES.map((d) => quote('EUR', d, '4', [adult]).accommodation), [1165, 1295, 1515]);
  assert.deepEqual(DATES.map((d) => quote('EUR', d, '4', [adult]).meals), [135, 150, 155]);
  // zniżka dziecka 3–9 na wyżywieniu: 35 na każdym poziomie; do 3 lat gratis; 10 lat jak dorosły
  for (const d of DATES) assert.equal(quote('EUR', d, '1', [adult]).total - quote('EUR', d, '1', [kid]).total, 35, d);
  assert.deepEqual(row('EUR', '1', [baby]), [0, 0, 0]);
  assert.deepEqual(row('EUR', '1', [{ type: 'child', age: 10 }]), [280, 305, 330]);
  // rozbicie: nocleg 145 + wyżywienie 135 = 280
  const one = quote('EUR', '2027-01-16', '1', [adult]);
  assert.deepEqual([one.accommodation, one.meals, one.formation, one.currency], [145, 135, 0, 'EUR']);
  const dbl = quote('EUR', '2027-01-16', '2', [adult, adult]);
  assert.deepEqual([dbl.accommodation, dbl.meals], [290, 270]);
  // rodzina z dziećmi na miejscach w pokoju: 2 dorosłych + dziecko 5 lat + maluch 2 lata
  assert.deepEqual(row('EUR', '1', [adult, adult, kid, baby]), [2 * 280 + 245, 2 * 305 + 270, 2 * 330 + 295]);
  // rodzina w domku: domek + 2 × wyżywienie + wyżywienie dziecka; maluch gratis (domek się nie zmienia)
  assert.deepEqual(row('EUR', '4', [adult, adult, kid, baby]), [1165 + 2 * 135 + 100, 1295 + 2 * 150 + 115, 1515 + 2 * 155 + 120]);
  // domek, 5 osób dorosłych
  assert.deepEqual(row('EUR', '4', [adult, adult, adult, adult, adult]), [1165 + 5 * 135, 1295 + 5 * 150, 1515 + 5 * 155]);
  // poziomy cen dla gości: „od” w euro, te same daty i nazwy
  assert.deepEqual(priceLevels(pricingFor(UIM, 'EUR'), '2027-05-15').map((l) => [l.name, l.from, l.until, l.fromPrice, l.active]), [
    ['Early bird', null, '2027-04-30', 280, false],
    ['Pre-Summer', '2027-05-01', '2027-06-30', 305, true],
    ['Regular', '2027-07-01', null, 330, false],
  ]);
});

test('United In Mission USD: kwoty z tabeli co do jednostki, wszystkie poziomy', () => {
  assert.deepEqual(row('USD', '1', [adult]), [315, 340, 365]);
  assert.deepEqual(row('USD', '1', [kid]), [275, 300, 325]);
  assert.deepEqual(row('USD', '2', [adult, adult]), [630, 650, 715]);
  assert.deepEqual(row('USD', '3', [adult]), [630, 650, 715]);
  assert.deepEqual(DATES.map((d) => quote('USD', d, '4', [adult]).accommodation), [1300, 1445, 1690]);
  assert.deepEqual(DATES.map((d) => quote('USD', d, '4', [adult]).meals), [150, 165, 170]);
  for (const d of DATES) assert.equal(quote('USD', d, '1', [adult]).total - quote('USD', d, '1', [kid]).total, 40, d);
  assert.deepEqual(row('USD', '1', [baby]), [0, 0, 0]);
  const one = quote('USD', '2027-01-16', '1', [adult]);
  assert.deepEqual([one.accommodation, one.meals, one.currency], [165, 150, 'USD']);
  assert.deepEqual(row('USD', '1', [adult, adult, kid, baby]), [2 * 315 + 275, 2 * 340 + 300, 2 * 365 + 325]);
  assert.deepEqual(row('USD', '4', [adult, adult, kid, baby]), [1300 + 2 * 150 + 110, 1445 + 2 * 165 + 125, 1690 + 2 * 170 + 130]);
  assert.deepEqual(row('USD', '4', [adult, adult, adult, adult, adult]), [1300 + 5 * 150, 1445 + 5 * 165, 1690 + 5 * 170]);
  assert.deepEqual(priceLevels(pricingFor(UIM, 'USD'), '2027-08-01').map((l) => [l.fromPrice, l.active]), [[315, false], [340, false], [365, true]]);
});

test('pricingFor: wspólne limity, pojemności, progi, daty i harmonogram; kwoty tylko z waluty', () => {
  const eur = pricingFor(UIM, 'EUR');
  assert.equal(eur.currency, 'EUR');
  assert.equal(eur.roomPricePer, 'stay');
  assert.equal(eur.nights, 5);
  assert.equal((eur as { currencies?: unknown }).currencies, undefined);
  assert.deepEqual(eur.rooms.map((r) => [r.id, r.cap, r.stock, r.priceUnit, r.depositPct]), UIM.rooms.map((r) => [r.id, r.cap, r.stock, r.priceUnit, r.depositPct]));
  assert.deepEqual(eur.priceTiers?.map((t) => [t.id, t.name, t.from]), UIM.priceTiers?.map((t) => [t.id, t.name, t.from]));
  assert.deepEqual(eur.childBrackets.map((b) => [b.ltAge, b.multiplier]), UIM.childBrackets.map((b) => [b.ltAge, b.multiplier]));
  assert.equal(eur.paymentPlan, UIM.paymentPlan);
  // wynik w tej samej walucie nie jest przeliczany drugi raz
  assert.equal(pricingFor(eur, 'EUR'), eur);
  // harmonogram 20 / 30 / 50 liczony od kwoty w walucie
  const total = quote('EUR', '2027-01-16', '1', [adult]).total;
  assert.deepEqual(buildSchedule(total, UIM.paymentPlan as PaymentPlan, '2027-01-16').map((i) => [i.cumulativePct, i.amount]), [[20, 56], [50, 84], [100, 140]]);
  const usd = quote('USD', '2027-01-16', '1', [adult]).total;
  assert.deepEqual(buildSchedule(usd, UIM.paymentPlan as PaymentPlan, '2027-01-16').map((i) => i.amount), [63, 94.5, 157.5]);
});

test('cennik „za noc” w walucie obcej (perStay wyłączone) mnoży przez noce jak bazowy', () => {
  const cfg: PricingConfig = {
    ...UIM, priceTiers: [],
    currencies: { EUR: { formationFee: 10, mealsFee: 100, rooms: { '1': 30, '2': 60, '3': 80, '4': 250 }, bracketMealsDiscounts: { '10': 20 } } },
  };
  const p = computePrice({ rooms: [{ roomId: '1', participants: [adult] }] }, pricingFor(cfg, 'EUR'));
  assert.deepEqual([p.accommodation, p.meals, p.formation, p.total], [150, 100, 10, 260]);
});

test('dodatki, transport i pościel w walucie; darowizna i kod procentowy wspólne', () => {
  const cfg: PricingConfig = {
    ...UIM, priceTiers: [], donationEnabled: true, discountCodes: { ICPE10: 0.1 }, options: { transport: 40, bedding: 15 },
    addons: [{ id: 'extra_bed', name: 'Dostawka', limit: 8, price: 100 }],
    currencies: { EUR: { ...UIM.currencies!.EUR, tiers: {}, options: { transport: 10, bedding: 4 }, addons: { extra_bed: 25 } } },
  };
  assert.deepEqual(currencyPricingGaps(cfg, 'EUR'), []);
  const p = computePrice(
    { rooms: [{ roomId: '1', participants: [adult] }], options: { transport: true, bedding: true, addons: { extra_bed: 2 }, donation: 25 }, discountCode: 'icpe10' },
    pricingFor(cfg, 'EUR'),
  );
  assert.equal(p.options, 10 + 4 + 50);
  assert.equal(p.subtotal, 280 + 64);
  assert.equal(p.discount, Math.round(344 * 0.1));
  assert.equal(p.total, 344 - 34 + 25);
});

test('braki w cenniku waluty: lista braków, a niekompletna waluta nie jest oferowana gościom', () => {
  assert.deepEqual(currencyPricingGaps(UIM, 'EUR'), []);
  assert.deepEqual(currencyPricingGaps(UIM, 'USD'), []);
  const broken: PricingConfig = {
    ...UIM,
    currencies: { EUR: { perStay: true, mealsFee: 135, rooms: { '1': 145, '2': 290, '4': 1165 }, tiers: { pre: { rooms: { '1': 155 } } } } },
  };
  const gaps = currencyPricingGaps(broken, 'EUR');
  assert.ok(gaps.some((g) => g.includes('Pokój jednoosobowy')), gaps.join('; '));
  assert.ok(gaps.some((g) => g.includes('zniżka kwotowa')), gaps.join('; '));
  assert.ok(gaps.some((g) => g.includes('Pre-Summer') && g.includes('wyżywienie')), gaps.join('; '));
  assert.ok(gaps.some((g) => g.includes('Regular')), gaps.join('; '));
  assert.deepEqual(configuredCurrencies(broken), ['EUR']);
  assert.deepEqual(availableCurrencies(broken), ['PLN']);
  assert.equal(registrationCurrency(broken, { countryCode: 'IT' }, 'it'), 'PLN');
  assert.deepEqual(currencyPricingGaps(UIM, 'GBP'), ['Nieznana waluta.']);
  assert.deepEqual(currencyPricingGaps({ ...UIM, currencies: {} }, 'USD'), ['Brak cennika USD.']);
  // event bezpłatny: tylko waluta bazowa
  assert.deepEqual(availableCurrencies({ ...UIM, free: true }), ['PLN']);
});

test('dane do przelewu per waluta: nigdy rachunek z innej waluty', () => {
  const info = {
    recipient: 'Fundacja Testowa', account: 'PL00 TEST 0000 FIKCYJNY', swift: 'TESTPLPW', operator: 'Operator',
    byCurrency: { EUR: { recipient: 'Fundacja Testowa EUR', account: 'XX00 TEST EUR FIKCYJNY', swift: 'TESTEUXX', bankName: 'Bank Testowy', bankAddress: 'ul. Testowa 1' }, USD: { recipient: 'Bez rachunku' } },
  };
  assert.deepEqual(transferDetailsFor(info, 'PLN', 'PLN'), { recipient: 'Fundacja Testowa', account: 'PL00 TEST 0000 FIKCYJNY', swift: 'TESTPLPW' });
  assert.deepEqual(transferDetailsFor(info, 'EUR', 'PLN'), { recipient: 'Fundacja Testowa EUR', account: 'XX00 TEST EUR FIKCYJNY', swift: 'TESTEUXX', bankName: 'Bank Testowy', bankAddress: 'ul. Testowa 1' });
  assert.equal(transferDetailsFor(info, 'USD', 'PLN'), null);
  assert.equal(transferDetailsFor({ recipient: 'X' }, 'PLN', 'PLN'), null);
  assert.equal(transferDetailsFor(null, 'EUR', 'PLN'), null);
  // event wyceniony bazowo w EUR: pola główne są rachunkiem EUR
  assert.equal(transferDetailsFor(info, 'EUR', 'EUR')?.account, 'PL00 TEST 0000 FIKCYJNY');
});

test('dostawcy płatności online per waluta: Tpay tylko PLN', () => {
  assert.equal(providerSupportsCurrency('tpay', 'PLN'), true);
  assert.equal(providerSupportsCurrency('tpay', 'pln'), true);
  assert.equal(providerSupportsCurrency('tpay', undefined), true);
  assert.equal(providerSupportsCurrency('tpay', 'EUR'), false);
  assert.equal(onlineProviderFor('PL', 'pl', ['tpay'], 'PLN'), 'tpay');
  assert.equal(onlineProviderFor('PL', 'pl', ['tpay'], 'EUR'), null);
  assert.equal(onlineProviderFor('PL', 'pl', ['tpay']), 'tpay');
  assert.deepEqual(onlineProvidersFor('PL', 'pl', ['tpay'], 'USD'), []);
  assert.deepEqual(onlineProvidersFor('IT', 'it', ['tpay'], 'EUR'), []);
  assert.deepEqual(onlineProvidersFor('PL', 'en', ['tpay'], 'PLN'), ['tpay']);
});
