import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLandingConfig, publicLandingConfig, type LandingConfig } from './landing.ts';
import {
  applyLinkPreview, buildLinkPreview, clipText, escapeHtml, genericLinkPreview, imageInfo, isPreviewImageSrc, isPreviewSlug,
  linkPreviewDateRange, linkPreviewDescription, linkPreviewEventLangs, linkPreviewHead, linkPreviewImageCandidates, linkPreviewLang,
  linkPreviewSignature, linkPreviewSitemap, linkPreviewSkipReason, linkPreviewTitle, plainText,
  LINK_PREVIEW_ATTR, LINK_PREVIEW_DEFAULT_IMAGE, LINK_PREVIEW_DESCRIPTION_MAX, LINK_PREVIEW_IMAGE_SPEC, type LinkPreviewEvent,
} from './linkPreview.ts';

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

const INDEX = `<!DOCTYPE html>
<html lang="pl">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
${linkPreviewHead(genericLinkPreview())}
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <script type="module" crossorigin src="/assets/index-AbC123.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-XyZ.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const landing = (seo?: LandingConfig['seo']): LandingConfig => ({
  version: 1,
  sections: [
    { id: 'hero', type: 'hero', visible: true, title: { pl: 'Rekolekcje 2027', en: 'Retreat 2027' }, lead: { pl: 'Pięć dni uwielbienia. Cały ośrodek dla nas.', en: 'Five days of worship. The whole centre is ours.' }, image: { src: '/events/rek/main.jpg', w: 1200, h: 800, alt: { pl: 'Budynek główny', en: 'Main building' } } },
    { id: 'about', type: 'about', visible: true, lead: { pl: 'Wstęp o wydarzeniu.' } },
  ],
  ...(seo ? { seo } : {}),
});
const EV: LinkPreviewEvent = {
  slug: 'rek', title: { pl: 'Rekolekcje letnie', en: 'Summer retreat' }, description: { pl: 'Opis eventu.' },
  startsAt: '2027-08-22T13:00:00.000Z', endsAt: '2027-08-27T10:00:00.000Z', location: 'Kiczyce', locales: ['pl', 'en', 'it'],
  type: 'ONE_TIME', status: 'OPEN', unlisted: false, theme: { heroImageUrl: 'https://cdn.example.org/hero.jpg' },
};

test('kodowanie HTML: cudzysłowy, apostrof, znaczniki, ampersand', () => {
  assert.equal(escapeHtml(`"A" & 'B' <c>`), '&quot;A&quot; &amp; &#39;B&#39; &lt;c&gt;');
  assert.equal(plainText('  a\n\tb <b>c</b>\u0000 d  '), 'a b c d');
});

test('skracanie: koniec zdania w drugiej połowie, inaczej granica słowa z wielokropkiem; znaki spoza BMP', () => {
  assert.equal(clipText('Krótki tekst.', 160), 'Krótki tekst.');
  assert.equal(clipText('Pierwsze zdanie jest dość długie i mieści się. Drugie już się nie zmieści w limicie.', 60), 'Pierwsze zdanie jest dość długie i mieści się.');
  const cut = clipText('jedno bardzo długie zdanie bez żadnej kropki które ciągnie się i ciągnie bez końca', 40);
  assert.ok(cut.endsWith('…') && Array.from(cut).length <= 40 && !cut.includes('  '), cut);
  assert.ok(Array.from(clipText('😀'.repeat(50), 10)).length <= 10);
  assert.equal(clipText('五天的赞美。整个湖畔中心只供我们使用，还有很多很多很多很多内容', 12), '五天的赞美。');
});

test('slug dopuszczalny jako katalog: bez kropek, ukośników, spacji i znaków spoza ASCII', () => {
  for (const ok of ['united-in-mission', 'a', 'Rek_2027', 'x1']) assert.equal(isPreviewSlug(ok), true, ok);
  for (const bad of ['', '..', '../x', 'a/b', 'a b', 'zażółć', 'a.html', '-a', 'a-', 'a%2Fb', 'a"b', '<x>', 'x'.repeat(101), null, 5]) assert.equal(isPreviewSlug(bad), false, String(bad));
});

test('język podglądu: wybrany w panelu, gdy włączony w evencie; inaczej pierwszy język eventu', () => {
  assert.deepEqual(linkPreviewEventLangs(['en', 'pl', 'xx', 'EN', 7]), ['en', 'pl']);
  assert.deepEqual(linkPreviewEventLangs(undefined), ['pl']);
  assert.equal(linkPreviewLang(EV), 'pl');
  assert.equal(linkPreviewLang({ ...EV, locales: ['en', 'pl'] }), 'en');
  assert.equal(linkPreviewLang({ ...EV, landing: landing({ lang: 'en' }) }), 'en');
  assert.equal(linkPreviewLang({ ...EV, landing: landing({ lang: 'ko' }) }), 'pl', 'koreański nie jest włączony w evencie');
  // normalizacja landingu zachowuje poprawny język i wycina nieznany
  assert.equal(normalizeLandingConfig({ sections: [], seo: { lang: 'en' } }).config.seo?.lang, 'en');
  assert.equal(normalizeLandingConfig({ sections: [], seo: { lang: 'de' } }).config.seo, undefined);
});

test('zakres dat w czasie polskim', () => {
  assert.equal(linkPreviewDateRange('2027-08-22T13:00:00Z', '2027-08-27T10:00:00Z', 'pl'), '22–27 sierpnia 2027');
  assert.equal(linkPreviewDateRange('2027-08-22T13:00:00Z', '2027-08-27T10:00:00Z', 'en'), '22–27 August 2027');
  assert.equal(linkPreviewDateRange('2027-08-22T13:00:00Z', '2027-08-27T10:00:00Z', 'it'), '22–27 agosto 2027');
  assert.equal(linkPreviewDateRange('2027-08-30', '2027-09-02', 'pl'), '30 sierpnia – 2 września 2027');
  assert.equal(linkPreviewDateRange('2027-12-30', '2028-01-02', 'en'), '30 December 2027 – 2 January 2028');
  assert.equal(linkPreviewDateRange('2027-08-22', '2027-08-22', 'pl'), '22 sierpnia 2027');
  // 23:30 UTC 21 sierpnia = 22 sierpnia w Polsce
  assert.equal(linkPreviewDateRange('2027-08-21T23:30:00Z', null, 'pl'), '22 sierpnia 2027');
  assert.ok(linkPreviewDateRange('2027-08-22', '2027-08-27', 'ko').includes('2027'));
  assert.equal(linkPreviewDateRange('nie-data', null, 'pl'), '');
  assert.equal(linkPreviewDateRange(null, null, 'pl'), '');
});

test('tytuł i opis: event bez landingu', () => {
  assert.equal(linkPreviewTitle(EV), 'Rekolekcje letnie');
  assert.equal(linkPreviewDescription(EV), '22–27 sierpnia 2027 · Kiczyce. Opis eventu.');
  assert.equal(linkPreviewTitle({ ...EV, locales: ['en'] }), 'Summer retreat');
  assert.equal(linkPreviewTitle({ ...EV, title: 'Zwykły tekst' }), 'Zwykły tekst');
});

test('tytuł i opis: landing — nagłówek, pola „Podgląd linku”, data i miejsce zawsze w opisie', () => {
  const withLanding = { ...EV, landing: landing() };
  assert.equal(linkPreviewTitle(withLanding), 'Rekolekcje 2027');
  assert.equal(linkPreviewDescription(withLanding), '22–27 sierpnia 2027 · Kiczyce. Pięć dni uwielbienia. Cały ośrodek dla nas.');
  const own = { ...EV, landing: landing({ title: { pl: 'Mój tytuł' }, description: { pl: 'Mój opis.' }, lang: 'pl' }) };
  assert.equal(linkPreviewTitle(own), 'Mój tytuł');
  assert.equal(linkPreviewDescription(own), '22–27 sierpnia 2027 · Kiczyce. Mój opis.');
  // tekst z panelu już zawiera datę i miejsce → bez powtórzenia
  const full = { ...EV, landing: landing({ description: { pl: 'Zapraszamy 22–27 sierpnia 2027 do ośrodka w Kiczyce.' } }) };
  assert.equal(linkPreviewDescription(full), 'Zapraszamy 22–27 sierpnia 2027 do ośrodka w Kiczyce.');
  // własny tekst daty / miejsca z nagłówka
  const c = landing();
  c.sections[0].dateText = { pl: 'koniec sierpnia 2027' };
  c.sections[0].placeText = { pl: 'h2o Kiczyce' };
  assert.equal(linkPreviewDescription({ ...EV, landing: c }), 'koniec sierpnia 2027 · h2o Kiczyce. Pięć dni uwielbienia. Cały ośrodek dla nas.');
  // język podglądu EN → teksty angielskie
  const en = { ...EV, landing: landing({ lang: 'en' }) };
  assert.equal(linkPreviewTitle(en), 'Retreat 2027');
  assert.equal(linkPreviewDescription(en), '22–27 August 2027 · Kiczyce. Five days of worship. The whole centre is ours.');
  // długi opis mieści się w limicie
  const long = { ...EV, landing: landing({ description: { pl: 'Słowo '.repeat(80) } }) };
  assert.ok(Array.from(linkPreviewDescription(long)).length <= LINK_PREVIEW_DESCRIPTION_MAX);
  // ukryty nagłówek nie jest źródłem
  const hidden = landing();
  hidden.sections[0].visible = false;
  assert.equal(linkPreviewTitle({ ...EV, landing: hidden }), 'Rekolekcje letnie');
});

test('kandydaci na obraz: własny adres, kadr og.jpg, nagłówek, stara strona, domyślny', () => {
  assert.deepEqual(linkPreviewImageCandidates(EV).map((c) => c.src), ['/events/rek/og.jpg', 'https://cdn.example.org/hero.jpg', LINK_PREVIEW_DEFAULT_IMAGE]);
  assert.deepEqual(linkPreviewImageCandidates({ ...EV, landing: landing({ image: 'https://img.example.org/a.jpg' }) }).map((c) => c.src),
    ['https://img.example.org/a.jpg', '/events/rek/og.jpg', '/events/rek/main.jpg', 'https://cdn.example.org/hero.jpg', LINK_PREVIEW_DEFAULT_IMAGE]);
  // ten sam plik co zdjęcie nagłówka nie jest osobnym wyborem → pierwszeństwo ma gotowy kadr
  const same = linkPreviewImageCandidates({ ...EV, landing: landing({ image: '/events/rek/main.jpg' }) });
  assert.deepEqual(same.map((c) => c.src), ['/events/rek/og.jpg', '/events/rek/main.jpg', 'https://cdn.example.org/hero.jpg', LINK_PREVIEW_DEFAULT_IMAGE]);
  assert.deepEqual([same[1].w, same[1].h, same[1].alt], [1200, 800, 'Budynek główny']);
  // niebezpieczne adresy odpadają
  for (const bad of ['javascript:alert(1)', 'http://x.org/a.jpg', '//x.org/a.jpg', 'data:image/png;base64,AAA', '/a b.jpg', '/a".jpg', 'https://x.org']) assert.equal(isPreviewImageSrc(bad), false, bad);
  assert.equal(linkPreviewImageCandidates({ ...EV, theme: { heroImageUrl: 'javascript:alert(1)' } }).some((c) => c.src.startsWith('javascript')), false);
  const all = linkPreviewImageCandidates(EV);
  const last = all[all.length - 1];
  assert.deepEqual([last?.w, last?.h], [LINK_PREVIEW_IMAGE_SPEC.w, LINK_PREVIEW_IMAGE_SPEC.h]);
});

test('kto nie dostaje własnego podglądu: ukryte, RSVP, na zaproszenie, zamknięte, archiwalne, zły slug', () => {
  assert.equal(linkPreviewSkipReason(EV), null);
  assert.match(String(linkPreviewSkipReason({ ...EV, unlisted: true })), /ukryty/);
  assert.match(String(linkPreviewSkipReason({ ...EV, type: 'STANDALONE' })), /RSVP/);
  assert.match(String(linkPreviewSkipReason({ ...EV, type: 'INVITE' })), /zaproszenie/);
  for (const status of ['DRAFT', 'CLOSED', 'ARCHIVED']) assert.match(String(linkPreviewSkipReason({ ...EV, status })), /status/);
  assert.match(String(linkPreviewSkipReason({ ...EV, slug: '../admin' })), /slug/);
  assert.match(String(linkPreviewSkipReason({ ...EV, title: {} })), /tytuł/);
  assert.ok(linkPreviewSkipReason(null));
});

test('znaczniki: komplet, bezwzględne adresy https, znaki specjalne zakodowane', () => {
  const p = buildLinkPreview({ ...EV, title: { pl: 'Rekolekcje „Ogień” <2027> & "przyjaciele" \'x\'' } }, { image: { src: '/events/rek/og.jpg', w: 1200, h: 630, type: 'image/jpeg' } });
  const head = linkPreviewHead(p);
  assert.ok(head.includes('<title>Rekolekcje „Ogień” &lt;2027&gt; &amp; &quot;przyjaciele&quot; &#39;x&#39;</title>'));
  assert.ok(head.includes('<meta property="og:title" content="Rekolekcje „Ogień” &lt;2027&gt; &amp; &quot;przyjaciele&quot; &#39;x&#39;" data-lp-static="1" />'));
  for (const key of ['name="description"', 'rel="canonical"', 'og:type', 'og:site_name', 'og:url', 'og:title', 'og:description', 'og:locale"', 'og:locale:alternate', 'og:image"', 'og:image:width', 'og:image:height', 'og:image:alt', 'og:image:type', 'twitter:card', 'twitter:title', 'twitter:image"']) {
    assert.ok(head.includes(key), key);
  }
  assert.ok(head.includes('<link rel="canonical" href="https://rejestracja.icpemission.pl/r/rek" data-lp-static="1" />'));
  assert.ok(head.includes('<meta property="og:image" content="https://rejestracja.icpemission.pl/events/rek/og.jpg"'));
  assert.ok(head.includes('<meta property="og:image:width" content="1200"') && head.includes('<meta property="og:image:height" content="630"'));
  assert.ok(head.includes('<meta name="twitter:card" content="summary_large_image"'));
  assert.ok(head.includes('<meta property="og:locale" content="pl_PL"'));
  assert.equal((head.match(/og:locale:alternate/g) ?? []).length, 2);
  // każda linia poza tytułem jest oznaczona; żadnego niezakodowanego cudzysłowu w wartości
  for (const line of head.split('\n').slice(1)) {
    assert.ok(line.includes(`${LINK_PREVIEW_ATTR}="1"`), line);
    const m = /(?:content|href)="([^"]*)"/.exec(line);
    assert.ok(m && !/[<>]/.test(m[1]), line);
  }
  // wszystkie adresy bezwzględne https
  for (const m of head.matchAll(/(?:og:url|og:image|og:image:secure_url|twitter:image)" content="([^"]+)"/g)) assert.match(m[1], /^https:\/\//);
  // bez obrazu → mała karta, bez znaczników obrazu
  const noImg = linkPreviewHead(buildLinkPreview(EV, { image: null }));
  assert.ok(noImg.includes('content="summary"') && !noImg.includes('og:image'));
  // podgląd ogólny: bez og:url i canonical (zapasowy index.html obsługuje wiele adresów)
  const gen = linkPreviewHead(genericLinkPreview());
  assert.ok(!gen.includes('og:url') && !gen.includes('canonical') && gen.includes('og-default.jpg'));
});

test('podmiana w index.html: stare znaczniki znikają, skrypty i style bez zmian, znak $ w tytule', () => {
  const p = buildLinkPreview({ ...EV, title: { pl: 'Cena $& $1 $$ "x" </title><script>alert(1)</script>' } }, { image: { src: '/events/rek/og.jpg', w: 1200, h: 630, type: 'image/jpeg' } });
  const out = applyLinkPreview(INDEX, p);
  assert.ok(out);
  assert.equal((out.match(/<title\b/g) ?? []).length, 1);
  assert.equal((out.match(/<\/title>/g) ?? []).length, 1);
  assert.ok(out.includes('<title>Cena $&amp; $1 $$ &quot;x&quot; alert(1)</title>'), out.slice(0, 600));
  assert.equal(out.includes('<script>alert'), false);
  assert.equal((out.match(/<script\b/g) ?? []).length, 1);
  assert.equal((out.match(/property="og:title"/g) ?? []).length, 1);
  assert.equal((out.match(/name="description"/g) ?? []).length, 1);
  assert.equal(out.includes('og-default.jpg'), false);
  assert.equal(out.includes('ICPE Mission — Event registration'), false);
  for (const keep of ['<meta charset="UTF-8" />', '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />', '<link rel="preconnect" href="https://fonts.googleapis.com" />', '<script type="module" crossorigin src="/assets/index-AbC123.js"></script>', '<link rel="stylesheet" crossorigin href="/assets/index-XyZ.css">', '<div id="root"></div>']) {
    assert.ok(out.includes(keep), keep);
  }
  // wszystko poza znacznikami podglądu jest identyczne z index.html
  const strip = (h: string) => h.split('\n').filter((l) => !l.includes(LINK_PREVIEW_ATTR) && !/<title\b/.test(l)).join('\n');
  assert.equal(strip(out), strip(INDEX));
  // ponowne zastosowanie daje ten sam wynik
  assert.equal(applyLinkPreview(out, p), out);
  // dokument bez <title> → wstawienie przed </head>; bez <head> → null
  const noTitle = applyLinkPreview('<html><head><meta charset="UTF-8" /></head><body></body></html>', p);
  assert.ok(noTitle && noTitle.indexOf('og:title') < noTitle.indexOf('</head>'));
  assert.equal(applyLinkPreview('<html><body></body></html>', p), null);
});

test('sitemap i odcisk podglądu', () => {
  const xml = linkPreviewSitemap(['rek', '../x', 'a&b']);
  assert.ok(xml.includes('<loc>https://rejestracja.icpemission.pl/</loc>') && xml.includes('<loc>https://rejestracja.icpemission.pl/r/rek</loc>'));
  assert.equal((xml.match(/<url>/g) ?? []).length, 2);
  const a = landing({ title: { pl: 'A' } });
  assert.equal(linkPreviewSignature(false, a), 'off');
  assert.equal(linkPreviewSignature(true, a), linkPreviewSignature(true, JSON.parse(JSON.stringify(a))));
  assert.notEqual(linkPreviewSignature(true, a), linkPreviewSignature(true, landing({ title: { pl: 'B' } })));
  // zmiana treści sekcji, od której podgląd nie zależy, nie zmienia odcisku
  const b = landing({ title: { pl: 'A' } });
  b.sections.push({ id: 'faq', type: 'faq', visible: true, faq: [{ q: { pl: 'Pytanie?' }, a: { pl: 'Odpowiedź.' } }] });
  assert.equal(linkPreviewSignature(true, a), linkPreviewSignature(true, b));
  const c = landing({ title: { pl: 'A' } });
  c.sections[0].lead = { pl: 'Inne hasło.' };
  assert.notEqual(linkPreviewSignature(true, a), linkPreviewSignature(true, c));
});

test('wymiary obrazu z nagłówka pliku: PNG, GIF, JPEG; śmieci → null', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x04, 0xb0, 0, 0, 0x02, 0x76, 8, 2, 0, 0, 0]);
  assert.deepEqual(imageInfo(png), { w: 1200, h: 630, type: 'image/png' });
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0xb0, 0x04, 0x76, 0x02, 0, 0]);
  assert.deepEqual(imageInfo(gif), { w: 1200, h: 630, type: 'image/gif' });
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc2, 0, 17, 8, 0x02, 0x76, 0x04, 0xb0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  assert.deepEqual(imageInfo(jpg), { w: 1200, h: 630, type: 'image/jpeg' });
  assert.equal(imageInfo(new TextEncoder().encode('<!DOCTYPE html><html><head></head></html>')), null);
  assert.equal(imageInfo(new Uint8Array(0)), null);
});

test('pliki w repozytorium: obrazy 1200 × 630 poniżej limitu, index.html z aktualnym podglądem ogólnym, United In Mission', () => {
  const og = findRepoFile('app/public/events/united-in-mission/og.jpg');
  assert.ok(og, 'Nie znaleziono app/public/events/united-in-mission/og.jpg — uruchom test z ICPE_REPO=<katalog repo>.');
  for (const rel of ['app/public/events/united-in-mission/og.jpg', 'app/public/og-default.jpg']) {
    const path = findRepoFile(rel);
    assert.ok(path, rel);
    const bytes = readFileSync(path);
    assert.deepEqual(imageInfo(bytes), { w: LINK_PREVIEW_IMAGE_SPEC.w, h: LINK_PREVIEW_IMAGE_SPEC.h, type: 'image/jpeg' }, rel);
    assert.ok(bytes.length < LINK_PREVIEW_IMAGE_SPEC.maxBytes, `${rel}: ${bytes.length} B`);
  }
  const indexPath = findRepoFile('app/index.html');
  assert.ok(indexPath);
  const index = readFileSync(indexPath, 'utf8');
  assert.ok(index.includes(linkPreviewHead(genericLinkPreview())), 'app/index.html: blok podglądu ogólnego różni się od linkPreviewHead(genericLinkPreview())');
  assert.ok(index.includes('<script type="module" src="/src/main.tsx"></script>'));
  // treść startowa United In Mission → podgląd z kadrem og.jpg, datą i miejscem
  const docPath = findRepoFile('docs/22-landing-united-in-mission.json');
  assert.ok(docPath);
  const config = publicLandingConfig(normalizeLandingConfig(JSON.parse(readFileSync(docPath, 'utf8'))).config);
  const uim: LinkPreviewEvent = { slug: 'united-in-mission', title: { pl: 'United In Mission 2027', en: 'United In Mission 2027' }, startsAt: '2027-08-22T13:00:00Z', endsAt: '2027-08-27T10:00:00Z', location: 'Kiczyce', locales: ['pl', 'en', 'it', 'ko'], type: 'ONE_TIME', status: 'OPEN', landing: config };
  assert.equal(linkPreviewSkipReason(uim), null);
  assert.equal(linkPreviewImageCandidates(uim)[0].src, '/events/united-in-mission/og.jpg');
  const p = buildLinkPreview(uim);
  assert.equal(p.lang, 'pl');
  assert.equal(p.title, 'United In Mission 2027 · Międzynarodowe Rekolekcje ICPE Mission');
  assert.ok(p.description.startsWith('22–27 sierpnia 2027 · ') && p.description.includes('Kiczyce'), p.description);
  assert.ok(Array.from(p.description).length <= LINK_PREVIEW_DESCRIPTION_MAX, p.description);
  assert.equal(/\d\s?(zł|PLN|EUR|USD|€|\$)/.test(p.description), false);
  assert.equal(p.image, 'https://rejestracja.icpemission.pl/events/united-in-mission/og.jpg');
  assert.deepEqual(p.altLangs, ['en', 'it', 'ko']);
  const en = buildLinkPreview({ ...uim, landing: { ...config, seo: { ...config.seo, lang: 'en' } } });
  assert.equal(en.lang, 'en');
  assert.ok(en.description.startsWith('22–27 August 2027 · '), en.description);
  // test wypisuje gotowe teksty (do raportu)
  console.log(`UIM pl: ${p.title} | ${p.description}`);
  console.log(`UIM en: ${en.title} | ${en.description}`);
});
