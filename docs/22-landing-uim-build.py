#!/usr/bin/env python3
"""
Buduje treść startową „Strony wydarzenia” (landing page) United In Mission 2027 z treści broszury
(`docs/22-tresc-broszury-uim-content.py`) — pięć języków: pl / en / it / ko / zh.

Wynik (dwa identyczne pliki):
  docs/22-landing-united-in-mission.json                  — do importu w panelu („Importuj JSON”)
  app/public/events/united-in-mission/landing.json        — to samo pod adresem strony („Wczytaj treść startową”)

Uruchomienie (z katalogu repo):  python3 docs/22-landing-uim-build.py

Zasady: żadnych cen, rat ani liczb spoza broszury — tabela cen, ceny dzieci i harmonogram wpłat są na stronie
liczone z cennika eventu. Tłumaczenia nagłówków i treści pochodzą z broszury; podpisy zdjęć oznaczone
niżej jako CAPTIONS dopisano przy budowie landingu (słownictwo z broszury) — do przejrzenia przez osobę znającą język.
"""
import json, os, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ns = {}
exec(open(os.path.join(ROOT, 'docs', '22-tresc-broszury-uim-content.py'), encoding='utf-8').read(), ns)
C = ns['C']
LANGS = ['pl', 'en', 'it', 'ko', 'zh']
PARENT = {'en': 'pl', 'it': 'en', 'ko': 'en', 'zh': 'en'}
IMG_DIR = os.path.join(ROOT, 'app', 'public', 'events', 'united-in-mission')
IMG_URL = '/events/united-in-mission/'


def own(lang, get):
    """Wartość w języku `lang` albo None, gdy język jej nie tłumaczy (odziedziczona z języka-rodzica)."""
    try:
        v = get(C[lang])
    except (KeyError, IndexError):
        return None
    if lang != 'pl':
        try:
            if get(C[PARENT[lang]]) == v:
                # ten sam tekst co w języku-rodzicu: zostawiamy tylko, gdy rodzic też go ma „własny” i tekst jest neutralny
                return None
        except (KeyError, IndexError):
            pass
    return v if isinstance(v, str) and v.strip() else None


def L(get, neutral=False):
    """Mapa językowa. `neutral=True`: tekst niezależny od języka (nazwa własna) — zostaje także wtedy, gdy jest taki sam jak w języku-rodzicu."""
    out = {}
    for l in LANGS:
        v = get(C[l]) if neutral else own(l, get)
        if v:
            out[l] = v
    return out


def K(key):
    return L(lambda d: d[key])


def items(key):
    n = len(C['pl'][key])
    return [L(lambda d, i=i: d[key][i]) for i in range(n)]


def joined(key, sep='\n', numbered=False):
    out = {}
    for l in LANGS:
        own_items = [own(l, lambda d, i=i: d[key][i]) for i in range(len(C['pl'][key]))]
        if all(own_items):
            out[l] = sep.join((f'{i + 1}. {t}' if numbered else t) for i, t in enumerate(own_items))
    return out


def same(text):
    return {l: text for l in LANGS}


# 17.12.2026: sposoby płatności online wymienione wprost (decyzja Jacka) — nadpisuje `pay_lead` z broszury.
PAY_LEAD = {
    "pl": "Rejestracja jest ważna po wpłacie zadatku. Zapłacisz online kartą Visa lub Mastercard, przez Apple Pay lub Google Pay, a także BLIKIEM lub szybkim przelewem. Możesz też wybrać zwykły przelew; dane otrzymasz po wysłaniu zgłoszenia.",
    "en": "Your registration is valid once the deposit is paid. You can pay online by card (Visa, Mastercard), Apple Pay or Google Pay, or by bank transfer; bank details, including those for international transfers, are provided after you submit the form.",
    "it": "L'iscrizione è valida dopo il versamento della caparra. Puoi pagare online con carta (Visa, Mastercard), Apple Pay o Google Pay, oppure con bonifico; i dati bancari, anche per i bonifici dall'estero, ti vengono comunicati dopo l'invio del modulo.",
    "ko": "계약금을 납부하면 신청이 확정됩니다. 온라인으로 카드(Visa, Mastercard), Apple Pay 또는 Google Pay로 결제하거나 계좌 이체로 납부할 수 있습니다. 해외 송금용 계좌 정보는 신청서를 제출한 뒤 안내해 드립니다.",
    "zh": "支付订金后报名才生效。可在线使用银行卡（Visa、Mastercard）、Apple Pay 或 Google Pay 付款，也可通过银行转账；国际汇款所需的账户信息将在提交报名表后提供。"
}


def img(name, alt=None, caption=None, pos=None):
    w, h = Image.open(os.path.join(IMG_DIR, name)).size
    o = {'src': IMG_URL + name, 'w': w, 'h': h}
    if alt:
        o['alt'] = alt
    if caption:
        o['caption'] = caption
    if pos:
        o['pos'] = pos
    return o


def cap(key, extra):
    """Podpis z broszury (PL + języki, które go mają) uzupełniony tłumaczeniami dopisanymi przy budowie landingu."""
    out = dict(extra)
    out.update(K(key))
    return {l: out[l] for l in LANGS if l in out}


# Podpisy zdjęć: PL z broszury (cap_*), pozostałe języki dopisane tutaj słownictwem z broszury.
CAPTIONS = {
    'cabins': cap('cap_cabins', {'en': 'Cabins among the trees', 'it': 'Casette tra gli alberi', 'ko': '나무 사이의 오두막', 'zh': '树林间的小木屋'}),
    'lake': cap('cap_lake', {'en': 'The lake by the centre', 'it': 'Il lago accanto al centro', 'ko': '센터 옆 호수', 'zh': '中心旁的湖'}),
    'hall': cap('cap_hall', {'en': 'Conference hall', 'it': 'Sala conferenze', 'ko': '회의장', 'zh': '会议厅'}),
    'rest': cap('cap_rest', {'en': 'Restaurant', 'it': 'Ristorante', 'ko': '식당', 'zh': '餐厅'}),
    'gazebo': cap('cap_gazebo', {'en': 'Gazebo on the pier', 'it': 'Gazebo sul pontile', 'ko': '선착장의 정자', 'zh': '栈道上的凉亭'}),
    'playground': {'pl': 'Plac zabaw', 'en': 'Playground', 'it': 'Parco giochi', 'ko': '놀이터', 'zh': '游乐场'},
    'playroom': {'pl': 'Sala zabaw dla dzieci', 'en': 'Indoor playroom for children', 'it': 'Sala giochi per bambini', 'ko': '어린이 실내 놀이방', 'zh': '儿童室内游戏室'},
    'dining': {'pl': 'Jadalnia', 'en': 'Dining room', 'it': 'Sala da pranzo', 'ko': '식당 내부', 'zh': '餐厅内景'},
    'park': {'pl': 'Teren nad jeziorem', 'en': 'The grounds by the lake', 'it': "L'area verde sul lago", 'ko': '호숫가 부지', 'zh': '湖畔园区'},
}

TITLE = 'United In Mission 2027'
ADDRESS = {'pl': 'Ośrodek h2o, ul. Ochabska 133, 43-430 Kiczyce, Polska', 'en': 'h2o centre, ul. Ochabska 133, 43-430 Kiczyce, Poland',
           'it': 'Centro h2o, ul. Ochabska 133, 43-430 Kiczyce, Polonia', 'ko': 'h2o 센터, ul. Ochabska 133, 43-430 Kiczyce, Poland', 'zh': 'h2o 中心，ul. Ochabska 133, 43-430 Kiczyce, Poland'}


def when_where():
    out = {}
    for l in LANGS:
        w, p = own(l, lambda d: d['when']), own(l, lambda d: d['where'])
        if w and p:
            out[l] = f'{w} · {p}'
    return out


def option_notes():
    """Opisy czterech opcji zakwaterowania z tabeli cen broszury (bez kwot): „Nazwa — opis”."""
    out = []
    for i in range(len(C['pl']['price_rows'])):
        t = {}
        for l in LANGS:
            row = C[l]['price_rows'][i]
            t[l] = f'{row[0]} — {row[1]}'
        out.append(t)
    return out


guests = []
for i, g in enumerate(C['pl']['guests']):
    guests.append({'name': L(lambda d, i=i: d['guests'][i][0], neutral=True), 'bio': L(lambda d, i=i: d['guests'][i][1]), 'photo': IMG_URL + g[3]})

sections = [
    {'id': 'hero', 'type': 'hero', 'visible': True,
     'kicker': K('over'), 'title': same(TITLE), 'dateText': K('when'), 'placeText': K('where'), 'lead': K('about_lead'),
     'image': img('hero-aerial.jpg', alt=K('cap_main'), pos='center 50%'), 'showCountdown': True, 'showSpots': False},
    {'id': 'about', 'type': 'about', 'visible': True,
     'kicker': K('k_about'), 'title': K('h_about'),
     'body': {l: '\n\n'.join(C[l]['about'][:2]) for l in LANGS},
     'facts': [{'value': L(lambda d, i=i: d['facts'][i][0], neutral=True), 'label': L(lambda d, i=i: d['facts'][i][1])} for i in range(4)],
     'image': img('lake1.jpg', alt=CAPTIONS['lake'])},
    {'id': 'speakers', 'type': 'speakers', 'visible': True,
     'title': K('h_guests'), 'note': K('more'), 'people': guests},
    {'id': 'venue', 'type': 'venue', 'visible': True,
     'kicker': K('k_place'), 'title': K('h_place'), 'lead': K('place_lead'),
     'gallery': [
         img('main.jpg', caption=K('cap_main')),
         img('cabins.jpg', caption=CAPTIONS['cabins']),
         img('lake2.jpg', caption=CAPTIONS['lake']),
         img('hall.jpg', caption=CAPTIONS['hall']),
         img('restaurant.jpg', caption=CAPTIONS['rest']),
         img('gazebo.jpg', caption=CAPTIONS['gazebo']),
         img('hotel2.jpg', caption=K('cap_r1')),
         img('twin.jpg', caption=K('cap_r2')),
         img('hostel.jpg', caption=K('cap_r3')),
         img('hotel1.jpg', caption=K('cap_r4')),
         img('playground.jpg', caption=CAPTIONS['playground']),
         img('dining.jpg', caption=CAPTIONS['dining']),
         img('park.jpg', caption=CAPTIONS['park']),
     ],
     'lists': [{'title': K('h_onsite'), 'items': items('onsite')}, {'title': K('h_stay'), 'items': items('stay')}]},
    {'id': 'pricing', 'type': 'pricing', 'visible': True,
     'kicker': K('k_prices'), 'title': K('h_prices'), 'lead': K('prices_lead'),
     'lists': [{'title': K('h_included'), 'items': items('included')}, {'items': option_notes()}]},
    {'id': 'family', 'type': 'family', 'visible': True,
     'kicker': K('k_family'), 'title': K('h_family'), 'lead': K('family_lead'),
     'image': img('playroom.jpg', alt=CAPTIONS['playroom']),
     'lists': [{'title': K('h_fam_stay'), 'items': items('fam_stay')}, {'title': K('h_diets'), 'items': items('diets')}]},
    {'id': 'schedule', 'type': 'schedule', 'visible': True,
     'kicker': K('k_pay'), 'title': K('h_pay'), 'lead': PAY_LEAD,
     # pay_rules[0] („zadatek 50% przy pokoju dla dwóch osób…”) pomijamy: strona wylicza to zdanie z cennika eventu.
     'lists': [{'items': items('pay_rules')[1:]}]},
    {'id': 'travel', 'type': 'travel', 'visible': True,
     'title': K('h_travel'), 'address': ADDRESS,
     'mapUrl': 'https://www.google.com/maps/search/?api=1&query=O%C5%9Brodek+h2o+Ochabska+133+43-430+Kiczyce',
     'lists': [{'items': items('travel')}]},
    {'id': 'faq', 'type': 'faq', 'visible': True,
     'faq': [
         {'q': K('h_how'), 'a': joined('how', numbered=True)},
         {'q': K('h_rooms'), 'a': joined('rooms', sep='\n\n')},
         {'q': K('h_dates'), 'a': joined('dates')},
     ]},
    {'id': 'mission', 'type': 'note', 'visible': True, 'title': K('h_after'), 'body': K('after')},
    {'id': 'contact', 'type': 'contact', 'visible': True, 'title': K('h_contact'), 'email': 'info@icpemission.pl'},
    {'id': 'cta', 'type': 'cta', 'visible': True, 'title': same(TITLE), 'lead': when_where()},
]

doc = {
    'kind': 'icpe-landing', 'version': 1, 'slug': 'united-in-mission',
    'landing': {
        'version': 1,
        'sections': sections,
        'seo': {'title': {l: f"{TITLE} · {C[l]['over']}" for l in LANGS}, 'description': K('about_lead'), 'image': IMG_URL + 'og.jpg'},  # og.jpg = kadr 1200 × 630 do podglądu linku
    },
}

text = json.dumps(doc, ensure_ascii=False, indent=2) + '\n'
for path in (os.path.join(ROOT, 'docs', '22-landing-united-in-mission.json'), os.path.join(IMG_DIR, 'landing.json')):
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)
    print('zapisano', os.path.relpath(path, ROOT), len(text.encode('utf-8')), 'bajtów')

# Kontrola: komplet pięciu języków w każdym tekście.
missing = []
def walk(o, path):
    if isinstance(o, dict):
        if o and set(o.keys()) <= set(LANGS) and all(isinstance(v, str) for v in o.values()):
            for l in LANGS:
                if l not in o:
                    missing.append((path, l))
            return
        for k, v in o.items():
            walk(v, f'{path}.{k}')
    elif isinstance(o, list):
        for i, v in enumerate(o):
            walk(v, f'{path}[{i}]')
walk(doc['landing'], 'landing')
if missing:
    print('BRAKI TŁUMACZEŃ:')
    for m in missing:
        print('  ', *m)
    sys.exit(1)
print('komplet 5 języków: tak')
