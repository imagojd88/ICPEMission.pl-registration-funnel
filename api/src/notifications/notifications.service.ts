import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { formatMoney, leaderDepositSplit, planLabel, mailLangOf as sharedMailLangOf, type MailLang as SharedMailLang } from '../shared';

/** Podsumowanie noclegu w mailach (dane przekazywane przez RegistrationsService). */
export interface MailAccommodation {
  /** event oferuje noclegi (są pokoje i co najmniej 1 noc) */
  offered: boolean;
  /** wybrane pokoje: nazwa (w języku gościa) + liczba osób */
  rooms: Array<{ name: string; people: number }>;
  /** ile osób bez noclegu */
  withoutRoom: number;
  /** liczba nocy */
  nights: number;
}

/**
 * Język maili do gości: PL, EN, IT (włoski, forma „tu”), KO (koreański), ZH (chiński uproszczony).
 * Pozostałe języki gościa dostają wersję angielską. `it` w `L(...)` jest opcjonalne (brak → EN),
 * ale każdy mail gościa ma je wpisane — pilnuje tego test `mailLang.test.ts`.
 * Terminologia katolicka: KO — 하느님/주님, 미사, 피정, 본당; ZH — 天主, 弥撒, 避静, 堂区.
 */
type MailLang = SharedMailLang;
/** Język maili gościa wg `locale` zgłoszenia (pl / en / it / ko / zh; inny → en; brak → pl) — reguła w `shared/src/mailLang.ts`. */
const mailLangOf = (locale: string | undefined | null): MailLang => sharedMailLangOf(locale);
/** Maile tylko PL/EN (np. formacja online): każdy język poza PL → angielski. */
const mailEn = (locale: string | undefined | null): boolean => !!locale && locale !== 'pl';

/** Podpis maila w danym języku. */
function signature(lang: MailLang): string[] {
  switch (lang) {
    case 'en': return ['God bless,', 'ICPE Mission Poland'];
    case 'it': return ['Un saluto nel Signore,', 'ICPE Mission Polonia'];
    case 'ko': return ['주님의 축복을 빕니다.', 'ICPE Mission 폴란드'];
    case 'zh': return ['愿天主祝福您！', 'ICPE Mission 波兰'];
    default: return ['Szczęść Boże,', 'ICPE Mission Polska'];
  }
}

/** Powitanie: KO po katolicku „찬미 예수님!” (z imieniem: „길동님, 찬미 예수님!”). */
function greetingLine(lang: MailLang, name = ''): string {
  const n = name.trim();
  switch (lang) {
    case 'en': return n ? `${n},` : 'Hello,';
    case 'it': return n ? `${n},` : 'Buongiorno,';
    case 'ko': return n ? `${n}님, 찬미 예수님!` : '찬미 예수님!';
    case 'zh': return n ? `${n}，您好！` : '您好！';
    default: return n ? `${n},` : 'Dzień dobry,';
  }
}

/** Wybór tekstu wg języka maila. */
/* L_IT_OPTIONAL */
const L = <T,>(lang: MailLang, v: Record<Exclude<MailLang, 'it'>, T> & { it?: T }): T => (lang === 'it' ? (v.it ?? v.en) : v[lang]);

/**
 * Czym można zapłacić online — dopisek w polskich mailach. Brak listy albo sam Tpay → dotychczasowe
 * „BLIK · szybki przelew”; Tpay i Stripe → „BLIK · szybki przelew albo karta”; sam Stripe → „karta”.
 */
function onlineKinds(providers: unknown, _lang: 'pl'): string {
  const list = Array.isArray(providers) ? providers.map(String) : [];
  const tpay = list.length === 0 || list.includes('tpay');
  const card = list.includes('stripe');
  return tpay && card ? 'BLIK · szybki przelew albo karta' : card ? 'karta' : 'BLIK · szybki przelew';
}

/** Wiersz „Dodatki” w potwierdzeniu (zamówione dodatki z limitem, np. dostawka); pusty, gdy ich nie ma. */
function addonMailLines(addons: unknown, lang: MailLang): string[] {
  const list = (Array.isArray(addons) ? addons : []) as Array<{ name?: unknown; qty?: unknown }>;
  const items = list
    .filter((a) => a && typeof a.name === 'string' && a.name && Number(a.qty) > 0)
    .map((a) => (Number(a.qty) > 1 ? `${a.name} × ${Number(a.qty)}` : String(a.name)));
  if (!items.length) return [];
  const joined = items.join(lang === 'zh' ? '，' : ', ');
  return [L(lang, {
    pl: `Dodatki: ${joined}. Liczba sztuk jest ograniczona — organizator potwierdzi je po przydziale pokoi.`,
    en: `Extras: ${joined}. Availability is limited — the organiser will confirm them once rooms have been allocated.`,
    it: `Extra: ${joined}. La disponibilità è limitata — l'organizzatore li confermerà dopo l'assegnazione delle camere.`,
    ko: `추가 항목: ${joined}. 수량이 한정되어 있어 객실 배정 후 주최 측에서 확정해 드립니다.`,
    zh: `附加项目：${joined}。数量有限，主办方将在分配房间后予以确认。`,
  })];
}

/**
 * Linia „deklaracji udziału” w potwierdzeniu (np. ewangelizacja po rekolekcjach): kto zadeklarował + gdzie to zmienić.
 * Gdy nikt nie zadeklarował, a event ma deklaracje — samo zdanie, że można to zrobić później na stronie zgłoszenia.
 * Event bez deklaracji (brak pola `declarationsLink`) → nic.
 */
function declarationMailLines(declarations: unknown, link: unknown, lang: MailLang): string[] {
  const href = typeof link === 'string' ? link : '';
  if (!href) return [];
  const list = (Array.isArray(declarations) ? declarations : []) as Array<{ label?: unknown; names?: unknown }>;
  const sep = lang === 'zh' ? '、' : ', ';
  const rows = list
    .filter((d) => d && typeof d.label === 'string' && d.label && Array.isArray(d.names) && d.names.length > 0)
    .map((d) => `${String(d.label)}: ${(d.names as unknown[]).map(String).join(sep)}`);
  if (rows.length) {
    return ['', ...rows.map((r) => L(lang, { pl: `Deklaracja udziału — ${r}.`, en: `Declared interest — ${r}.`, it: `Interesse dichiarato — ${r}.`, ko: `참여 의사 — ${r}.`, zh: `参加意向 — ${r}。` })), L(lang, {
      pl: `Deklaracja jest niezobowiązująca — możesz ją zmienić na stronie zgłoszenia: ${href}`,
      en: `This is non-binding — you can change it on your registration page: ${href}`,
      it: `Non è vincolante — puoi modificarlo nella pagina della tua iscrizione: ${href}`,
      ko: `이 의사 표시는 의무가 아니며, 신청 페이지에서 변경하실 수 있습니다: ${href}`,
      zh: `此意向不具约束力，您可以在报名页面更改：${href}`,
    })];
  }
  return ['', L(lang, {
    pl: `Udział w wydarzeniu towarzyszącym możesz zadeklarować także później — na stronie zgłoszenia: ${href}`,
    en: `You can also sign up for the accompanying event later — on your registration page: ${href}`,
    it: `Puoi dichiarare la partecipazione all'evento collegato anche più tardi — nella pagina della tua iscrizione: ${href}`,
    ko: `부대 행사 참여 의사는 나중에 신청 페이지에서도 표시하실 수 있습니다: ${href}`,
    zh: `您也可以稍后在报名页面表达参加附属活动的意向：${href}`,
  })];
}

/** Linie o noclegu do maila (puste, gdy event nie oferuje noclegów). */
function accommodationLines(acc: MailAccommodation | undefined, lang: MailLang): string[] {
  if (!acc || !acc.offered) return [];
  if (acc.rooms.length === 0) {
    return [L(lang, { pl: 'Nocleg: bez noclegu.', en: 'Accommodation: not needed.', it: 'Alloggio: non necessario.', ko: '숙박: 필요 없음.', zh: '住宿：不需要。' })];
  }
  const people = (n: number) =>
    L(lang, { pl: `${n} os.`, en: `${n} ${n === 1 ? 'person' : 'people'}`, it: `${n} ${n === 1 ? 'persona' : 'persone'}`, ko: `${n}명`, zh: `${n}人` });
  const k = acc.nights;
  const nights = L(lang, {
    pl: `${k} ${k === 1 ? 'noc' : k < 5 ? 'noce' : 'nocy'}`,
    en: `${k} ${k === 1 ? 'night' : 'nights'}`,
    it: `${k} ${k === 1 ? 'notte' : 'notti'}`,
    ko: `${k}박`,
    zh: `${k}晚`,
  });
  const list = acc.rooms
    .map((r) => (lang === 'zh' ? `${r.name}（${people(r.people)}）` : `${r.name} (${people(r.people)})`))
    .join(lang === 'zh' ? '，' : ', ');
  const lines = [L(lang, {
    pl: `Nocleg (${nights}): ${list}.`,
    en: `Accommodation (${nights}): ${list}.`,
    it: `Alloggio (${nights}): ${list}.`,
    ko: `숙박 (${nights}): ${list}.`,
    zh: `住宿（${nights}）：${list}。`,
  })];
  if (acc.withoutRoom > 0) {
    const w = people(acc.withoutRoom);
    lines.push(L(lang, { pl: `Bez noclegu: ${w}`, en: `Without accommodation: ${w}.`, it: `Senza alloggio: ${w}.`, ko: `숙박 없음: ${w}.`, zh: `不住宿：${w}。` }));
  }
  return lines;
}

/** Akapit o płatności: przy gotówce — kwota, którą trzeba mieć przy sobie na rejestracji. */
function paymentLines(method: unknown, amount: string, lang: MailLang, total: number, currency = 'PLN', leaderPct?: number): string[] {
  if (total <= 0) return [];
  const amountLine = L(lang, { pl: `Kwota: ${amount}.`, en: `Amount: ${amount}.`, it: `Importo: ${amount}.`, ko: `금액: ${amount}.`, zh: `金额：${amount}。` });
  if (method === 'LEADER_DEPOSIT') {
    // Zaliczka u lidera wspólnoty + reszta gotówką przy rejestracji.
    const sp = leaderDepositSplit(total, { leaderDepositPct: leaderPct });
    const f = (n: number) => formatMoney(n, currency as 'PLN' | 'EUR' | 'USD', lang);
    return [amountLine, ...L(lang, {
      pl: [`Płatność: zaliczkę ${f(sp.deposit)} (${sp.pct}%) przekaż liderowi swojej wspólnoty.`, `Pozostałe ${f(sp.rest)} prosimy mieć przy sobie gotówką przy rejestracji na miejscu.`],
      en: [`Payment: please hand a deposit of ${f(sp.deposit)} (${sp.pct}%) to your community leader.`, `Please bring the remaining ${f(sp.rest)} in cash to the registration desk.`],
      it: [`Pagamento: consegna un acconto di ${f(sp.deposit)} (${sp.pct}%) al responsabile della tua comunità.`, `Il saldo di ${f(sp.rest)} va pagato in contanti alla registrazione sul posto.`],
      ko: [`결제: 예약금 ${f(sp.deposit)}(${sp.pct}%)를 공동체 리더에게 전달해 주세요.`, `나머지 ${f(sp.rest)}는 현장 접수처에서 현금으로 결제해 주세요.`],
      zh: [`付款方式：请将定金 ${f(sp.deposit)}（${sp.pct}%）交给您的团体负责人。`, `其余 ${f(sp.rest)} 请在现场报到处以现金支付。`],
    })];
  }
  if (method === 'CASH') {
    return L(lang, {
      pl: [`Płatność: gotówką przy rejestracji na miejscu.`, `Prosimy mieć przy sobie ${amount} gotówką (najlepiej odliczoną kwotę).`],
      en: [`Payment: cash at registration desk.`, `Please bring ${amount} in cash (the exact amount if possible).`],
      it: [`Pagamento: in contanti alla registrazione sul posto.`, `Ti preghiamo di portare ${amount} in contanti (possibilmente l'importo esatto).`],
      ko: ['결제: 현장 접수 시 현금 결제.', `준비하실 현금: ${amount} (가능하면 정확한 금액으로).`],
      zh: ['付款方式：现场报到时以现金支付。', `请携带现金 ${amount}（最好是正好的金额）。`],
    });
  }
  if (method === 'BANK_TRANSFER') {
    return [amountLine, L(lang, {
      pl: 'Płatność: przelew bankowy — prosimy o dokonanie przelewu w podanym terminie.',
      en: 'Payment: bank transfer — please make the transfer by the given date.',
      it: 'Pagamento: bonifico bancario — ti preghiamo di effettuare il bonifico entro il termine indicato.',
      ko: '결제: 계좌 이체 — 기한 내에 이체해 주세요.',
      zh: '付款方式：银行转账——请在规定期限内完成转账。',
    })];
  }
  return [amountLine, L(lang, {
    pl: 'Płatność: online — zostanie potwierdzona automatycznie.',
    en: 'Payment: online — it will be confirmed automatically.',
    it: 'Pagamento: online — verrà confermato automaticamente.',
    ko: '결제: 온라인 — 자동으로 확인됩니다.',
    zh: '付款方式：在线支付——将自动确认。',
  })];
}

/** Data `YYYY-MM-DD` → zapis czytelny w języku maila (bez przesunięć stref czasowych). */
function mailDate(date: string, lang: MailLang): string {
  const [y, m, d] = String(date).split('-').map(Number);
  if (!y || !m || !d) return String(date);
  const locale = lang === 'pl' ? 'pl-PL' : lang === 'it' ? 'it-IT' : lang === 'ko' ? 'ko-KR' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Harmonogram wpłat w mailu potwierdzającym (gdy event ma plan rat). */
function scheduleLines(schedule: unknown, currency: string, lang: MailLang): string[] {
  const items = (Array.isArray(schedule) ? schedule : []) as Array<{ label?: string; dueDate: string; amount: number; atRegistration?: boolean }>;
  if (items.length === 0) return [];
  const f = (n: number) => formatMoney(n, currency as 'PLN' | 'EUR' | 'USD', lang);
  return [
    '',
    L(lang, { pl: 'Harmonogram wpłat:', en: 'Payment schedule:', it: 'Scadenze dei pagamenti:', ko: '납부 일정:', zh: '付款时间表：' }),
    ...items.map((it) => {
      // zh: dwukropek pełnej szerokości bez spacji („定金：PLN 480 — 报名时”)
      const name = it.label ? `${planLabel(it.label, lang)}${lang === 'zh' ? '：' : ': '}` : '';
      return it.atRegistration
        ? L(lang, {
            pl: `• ${name}${f(it.amount)} — przy rejestracji`,
            en: `• ${name}${f(it.amount)} — on registration`,
            it: `• ${name}${f(it.amount)} — all'iscrizione`,
            ko: `• ${name}${f(it.amount)} — 신청 시`,
            zh: `• ${name}${f(it.amount)} — 报名时`,
          })
        : L(lang, {
            pl: `• ${name}${f(it.amount)} — do ${mailDate(it.dueDate, lang)}`,
            en: `• ${name}${f(it.amount)} — by ${mailDate(it.dueDate, lang)}`,
            it: `• ${name}${f(it.amount)} — entro il ${mailDate(it.dueDate, lang)}`,
            ko: `• ${name}${f(it.amount)} — ${mailDate(it.dueDate, lang)}까지`,
            zh: `• ${name}${f(it.amount)} — ${mailDate(it.dueDate, lang)}前`,
          });
    }),
  ];
}

function buttonMail(intro: string[], button: { label: string; href: string } | null, outro: string[], lang: MailLang = 'pl'): { text: string; html: string } {
  const text = [...intro, ...(button ? [button.href, ''] : []), ...outro].join('\n');
  const p = (l: string) => (l === '' ? '<br/>' : `<p style="margin:0 0 6px">${esc(l)}</p>`);
  const btn = button
    ? `<p style="margin:18px 0"><a href="${esc(button.href)}" style="display:inline-block;background:#C0603C;color:#fff;text-decoration:none;padding:12px 22px;border-radius:12px;font-weight:600">${esc(button.label)}</a></p>
        <p style="margin:0 0 14px;font-size:12px;color:#6b7280">${esc(L(lang, {
          pl: 'Gdyby przycisk nie działał, skopiuj link:',
          en: "If the button doesn't work, copy this link:",
          it: 'Se il pulsante non funziona, copia questo link:',
          ko: '버튼이 작동하지 않으면 이 링크를 복사해 주세요:',
          zh: '如果按钮无法使用，请复制此链接：',
        }))} ${esc(button.href)}</p>`
    : '';
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2937">
        ${intro.map(p).join('')}
        ${btn}
        ${outro.map(p).join('')}
      </div>`;
  return { text, html };
}

const SIGNATURE = ['Szczęść Boże,', 'ICPE Mission Polska'];

/**
 * Mail z zaproszeniem — wspólny dla zaproszeń od admina (INVITATION) i od uczestnika
 * (GUEST_INVITATION). Personalizacja z panelu (pola zaproszenia):
 *  - `salutation` — własny zwrot zamiast „Imię,", np. „Szanowny Księże Biskupie,",
 *  - `note` — dodatkowe akapity od organizatora (wstawiane po terminie i miejscu),
 *  - `subject` — własny temat,
 *  - `formal` — forma grzecznościowa (bez „Ty"/„Cię") dla ważnych gości.
 * `mode`: CONFIRM (event na zaproszenie) albo REGISTER (zwykły event — rejestracja w lejku).
 */
function inviteEmail(d: Record<string, unknown>, guest: boolean, lang: MailLang = 'pl'): { subject: string; text: string; html: string } {
  const title = String(d.eventTitle ?? L(lang, {
    pl: 'wydarzenie',
    en: 'the event',
    it: `l'evento`,
    ko: '행사',
    zh: '活动',
  }));
  const name = String(d.firstName ?? '').trim();
  const when = String(d.when ?? '');
  const where = String(d.location ?? '');
  const inviter = String(d.inviterName ?? '').trim() || L(lang, {
    pl: 'Uczestnik',
    en: 'A participant',
    it: 'Un partecipante',
    ko: '참가자',
    zh: '一位参加者',
  });
  const register = d.mode === 'REGISTER';
  const formal = d.formal === true;
  const salutation = String(d.salutation ?? '').trim();
  const note = String(d.note ?? '').replace(/\r\n/g, '\n').trim();
  const customSubject = String(d.subject ?? '').trim();

  const greeting = salutation || (name
    ? greetingLine(lang, name)
    : formal
      ? L(lang, {
        pl: 'Szanowni Państwo,',
        en: 'Dear Sir or Madam,',
        it: 'Gentili Signori,',
        ko: '찬미 예수님!',
        zh: '尊敬的女士 / 先生：',
      })
      : greetingLine(lang));
  const inviteLine = guest
    ? formal
      ? L(lang, {
        pl: `${inviter} ma przyjemność zaprosić na: ${title}.`,
        en: `${inviter} has the pleasure of inviting you to: ${title}.`,
        it: `${inviter} ha il piacere di invitarLa a: ${title}.`,
        ko: `${inviter} 님이 다음 행사에 정중히 초대합니다: ${title}.`,
        zh: `${inviter} 诚挚邀请您参加：${title}。`,
      })
      : L(lang, {
        pl: `${inviter} zaprasza Cię na: ${title}.`,
        en: `${inviter} invites you to: ${title}.`,
        it: `${inviter} ti invita a: ${title}.`,
        ko: `${inviter} 님이 다음 행사에 초대합니다: ${title}.`,
        zh: `${inviter} 邀请您参加：${title}。`,
      })
    : formal
      ? L(lang, {
        pl: `mamy zaszczyt zaprosić na: ${title}.`,
        en: `we have the honour of inviting you to: ${title}.`,
        it: `abbiamo l'onore di invitarLa a: ${title}.`,
        ko: `다음 행사에 정중히 초대합니다: ${title}.`,
        zh: `我们荣幸地邀请您莅临：${title}。`,
      })
      : L(lang, {
        pl: `zapraszamy Cię na: ${title}.`,
        en: `we would like to invite you to: ${title}.`,
        it: `ti invitiamo a: ${title}.`,
        ko: `다음 행사에 초대합니다: ${title}.`,
        zh: `我们诚挚邀请您参加：${title}。`,
      });
  const instruction = register
    ? formal
      ? L(lang, {
        pl: 'Rejestracja odbywa się przez osobisty link — dane są już wpisane w formularz:',
        en: 'Registration is by personal link — the details are already filled in:',
        it: `L'iscrizione avviene tramite link personale — i dati sono già inseriti nel modulo:`,
        ko: '개인 링크를 통해 신청하실 수 있으며, 정보는 이미 신청서에 입력되어 있습니다:',
        zh: '请通过个人链接报名——信息已预先填入报名表：',
      })
      : L(lang, {
        pl: 'Zarejestrujesz się swoim osobistym linkiem — Twoje dane są już wpisane w formularz:',
        en: 'You can register with your personal link — your details are already filled in:',
        it: 'Puoi iscriverti con il tuo link personale — i tuoi dati sono già inseriti nel modulo:',
        ko: '개인 링크로 신청하실 수 있습니다. 정보는 이미 신청서에 입력되어 있습니다:',
        zh: '请通过您的个人链接报名——您的信息已预先填入报名表：',
      })
    : formal
      ? L(lang, {
        pl: 'Wydarzenie ma charakter zamknięty. Udział prosimy potwierdzić za pomocą osobistego linku:',
        en: 'This is a closed event. Please confirm your attendance using your personal link:',
        it: `L'evento è riservato. La preghiamo di confermare la partecipazione tramite il link personale:`,
        ko: '본 행사는 초대받은 분만 참석하실 수 있습니다. 개인 링크로 참석 여부를 확인해 주시기 바랍니다:',
        zh: '本活动不对外开放。敬请通过个人链接确认出席：',
      })
      : guest
        ? L(lang, {
          pl: 'Udział potwierdzisz swoim osobistym linkiem:',
          en: 'Please confirm your attendance with your personal link:',
          it: 'Conferma la tua partecipazione con il tuo link personale:',
          ko: '개인 링크로 참석을 확인해 주세요:',
          zh: '请通过您的个人链接确认出席：',
        })
        : L(lang, {
          pl: 'To wydarzenie tylko dla zaproszonych gości. Udział potwierdzisz swoim osobistym linkiem:',
          en: 'This event is for invited guests only. Please confirm your attendance with your personal link:',
          it: 'Questo evento è riservato agli ospiti invitati. Conferma la tua partecipazione con il tuo link personale:',
          ko: '이 행사는 초대받은 분들만을 위한 행사입니다. 개인 링크로 참석을 확인해 주세요:',
          zh: '本活动仅限受邀嘉宾参加。请通过您的个人链接确认出席：',
        });
  const outro = [
    formal
      ? L(lang, {
        pl: 'Link jest imienny — prosimy go nie przekazywać.',
        en: 'The link is personal — please do not forward it.',
        it: 'Il link è personale — La preghiamo di non inoltrarlo.',
        ko: '이 링크는 본인 전용이므로 다른 분께 전달하지 말아 주시기 바랍니다.',
        zh: '此链接为专属链接，敬请勿转发。',
      })
      : L(lang, {
        pl: 'Prosimy nie przekazywać linku dalej — jest przypisany do Ciebie.',
        en: 'Please do not forward this link — it is assigned to you.',
        it: 'Ti preghiamo di non inoltrare il link — è assegnato a te.',
        ko: '이 링크는 본인 전용이니 다른 분께 전달하지 말아 주세요.',
        zh: '此链接仅供您本人使用，请勿转发。',
      }),
    ...(guest
      ? [formal
          ? L(lang, {
            pl: 'Jeśli wiadomość trafiła do Państwa przez pomyłkę, prosimy ją zignorować.',
            en: 'If this message has reached you by mistake, please ignore it.',
            it: 'Se ha ricevuto questo messaggio per errore, La preghiamo di ignorarlo.',
            ko: '이 메일을 잘못 받으셨다면 무시해 주시기 바랍니다.',
            zh: '如果您误收到此邮件，请忽略。',
          })
          : L(lang, {
            pl: 'Jeśli nie znasz osoby zapraszającej, zignoruj tę wiadomość.',
            en: 'If you do not know the person who invited you, please ignore this message.',
            it: 'Se non conosci la persona che ti ha invitato, ignora questo messaggio.',
            ko: '초대하신 분을 모르신다면 이 메일을 무시해 주세요.',
            zh: '如果您不认识邀请人，请忽略此邮件。',
          })]
      : []),
    '',
    ...signature(lang),
  ];

  const intro = [greeting, '', inviteLine];
  if (when) intro.push(L(lang, {
    pl: `Termin: ${when}.`,
    en: `Date: ${when}.`,
    it: `Data: ${when}.`,
    ko: `일시: ${when}.`,
    zh: `时间：${when}。`,
  }));
  if (where) intro.push(L(lang, {
    pl: `Miejsce: ${where}.`,
    en: `Venue: ${where}.`,
    it: `Luogo: ${where}.`,
    ko: `장소: ${where}.`,
    zh: `地点：${where}。`,
  }));
  if (note) intro.push('', ...note.split('\n').map((l) => l.trim()));
  intro.push('', instruction);

  const subject =
    customSubject || (guest && !formal
      ? L(lang, {
        pl: `${inviter} zaprasza Cię — ${title}`,
        en: `${inviter} invites you — ${title}`,
        it: `${inviter} ti invita — ${title}`,
        ko: `${inviter} 님의 초대 — ${title}`,
        zh: `${inviter} 邀请您参加 — ${title}`,
      })
      : L(lang, {
        pl: `Zaproszenie — ${title}`,
        en: `Invitation — ${title}`,
        it: `Invito — ${title}`,
        ko: `초대장 — ${title}`,
        zh: `邀请函 — ${title}`,
      }));
  const { text, html } = buttonMail(
    // Podwójne puste linie (np. z notatki) zwijamy do jednej — w HTML dawałyby dziurę.
    intro.filter((l, i, arr) => l !== '' || arr[i - 1] !== ''),
    {
      label: register
        ? L(lang, {
          pl: 'Zarejestruj się',
          en: 'Register',
          it: 'Iscriviti',
          ko: '신청하기',
          zh: '立即报名',
        })
        : L(lang, {
          pl: 'Potwierdzam udział',
          en: 'Confirm attendance',
          it: 'Conferma la partecipazione',
          ko: '참석 확인',
          zh: '确认出席',
        }),
      href: String(d.link ?? ''),
    },
    outro,
    lang,
  );
  return { subject, text, html };
}

/** „1 rok", „2 lata", „5 lat", „12 lat", „22 lata" — polska odmiana wieku. */
export function lat(n: number): string {
  const v = Math.abs(Math.round(n));
  if (v === 1) return '1 rok';
  const d = v % 10;
  const dd = v % 100;
  if (d >= 2 && d <= 4 && !(dd >= 12 && dd <= 14)) return `${v} lata`;
  return `${v} lat`;
}

/**
 * Mail „udział potwierdzony" dla osób/rodzin dodanych przez organizatora (INVITE_PRECONFIRMED).
 * Trzy warianty gramatyczne: Ty (jedna osoba), Wy (małżeństwo/rodzina), Państwo (forma grzecznościowa).
 * `reminder` — wariant „Przypomnij o diecie". Personalizacja z panelu jak w zaproszeniu.
 * W mailu NIE ma linków zmieniających dane (skanery poczty klikają linki) — tylko link do strony /i/:token.
 */
function preconfirmedEmail(d: Record<string, unknown>, lang: MailLang = 'pl'): { subject: string; text: string; html: string } {
  const title = String(d.eventTitle ?? L(lang, {
    pl: 'wydarzenie',
    en: 'the event',
    it: `l'evento`,
    ko: '행사',
    zh: '活动',
  }));
  const name = String(d.firstName ?? '').trim();
  const spouseName = String(d.spouseFirstName ?? '').trim();
  const when = String(d.when ?? '');
  const where = String(d.location ?? '');
  const formal = d.formal === true;
  const household = d.household === true;
  const reminder = d.reminder === true;
  const salutation = String(d.salutation ?? '').trim();
  const note = String(d.note ?? '').replace(/\r\n/g, '\n').trim();
  const customSubject = String(d.subject ?? '').trim();
  const guestLink = String(d.guestInviteLink ?? '').trim();
  const maxGuests = Number(d.maxGuests ?? 0);
  const privacyUrl = String(d.privacyUrl ?? '').trim();
  const people = (Array.isArray(d.people) ? d.people : []) as Array<{ name?: string; age?: number }>;
  // Forma: P = Państwo, W = Wy, T = Ty (rozróżnienie w PL i IT; EN / KO / ZH mają jedną formę).
  const f: 'P' | 'W' | 'T' = formal ? 'P' : household ? 'W' : 'T';
  const pick = (t: string, w: string, p: string) => (f === 'P' ? p : f === 'W' ? w : t);

  const greeting =
    salutation ||
    (f === 'P'
      ? household
        ? L(lang, {
            pl: 'Szanowni Państwo,',
            en: 'Dear Sir or Madam,',
            it: 'Gentili Signori,',
            ko: '찬미 예수님!',
            zh: '尊敬的女士 / 先生：',
          })
        : greetingLine(lang)
      : name
        ? spouseName
          ? L(lang, {
              pl: `${name} i ${spouseName},`,
              en: `${name} and ${spouseName},`,
              it: `${name} e ${spouseName},`,
              ko: `${name}님, ${spouseName}님, 찬미 예수님!`,
              zh: `${name}、${spouseName}，您好！`,
            })
          : greetingLine(lang, name)
        : greetingLine(lang));

  const firstLine = reminder
    ? pick(
      L(lang, {
        pl: `przypominamy, że Twój udział w: ${title} jest potwierdzony.`,
        en: `a reminder that your attendance at: ${title} is confirmed.`,
        it: `ti ricordiamo che la tua partecipazione a: ${title} è confermata.`,
        ko: `${title} 참석이 확정되었음을 다시 알려 드립니다.`,
        zh: `提醒您：您出席“${title}”一事已确认。`,
      }),
      L(lang, {
        pl: `przypominamy, że Wasz udział w: ${title} jest potwierdzony.`,
        en: `a reminder that your attendance at: ${title} is confirmed.`,
        it: `vi ricordiamo che la vostra partecipazione a: ${title} è confermata.`,
        ko: `${title} 참석이 확정되었음을 다시 알려 드립니다.`,
        zh: `提醒您：您出席“${title}”一事已确认。`,
      }),
      L(lang, {
        pl: `uprzejmie przypominamy, że udział w: ${title} jest potwierdzony.`,
        en: `a reminder that your attendance at: ${title} is confirmed.`,
        it: `Le ricordiamo cortesemente che la partecipazione a: ${title} è confermata.`,
        ko: `${title} 참석이 확정되었음을 다시 알려 드립니다.`,
        zh: `提醒您：您出席“${title}”一事已确认。`,
      }),
    )
    : pick(
      L(lang, {
        pl: `z radością potwierdzamy Twój udział w: ${title}.`,
        en: `we are delighted to confirm your attendance at: ${title}.`,
        it: `siamo lieti di confermare la tua partecipazione a: ${title}.`,
        ko: `${title} 참석이 확정되었음을 기쁜 마음으로 알려 드립니다.`,
        zh: `我们很高兴地确认您出席：${title}。`,
      }),
      L(lang, {
        pl: `z radością potwierdzamy Wasz udział w: ${title}.`,
        en: `we are delighted to confirm your attendance at: ${title}.`,
        it: `siamo lieti di confermare la vostra partecipazione a: ${title}.`,
        ko: `${title} 참석이 확정되었음을 기쁜 마음으로 알려 드립니다.`,
        zh: `我们很高兴地确认您出席：${title}。`,
      }),
      L(lang, {
        pl: `mamy przyjemność potwierdzić Państwa udział w: ${title}.`,
        en: `we are delighted to confirm your attendance at: ${title}.`,
        it: `abbiamo il piacere di confermare la Sua partecipazione a: ${title}.`,
        ko: `${title} 참석이 확정되었음을 기쁜 마음으로 알려 드립니다.`,
        zh: `我们很高兴地确认您出席：${title}。`,
      }),
    );

  const ageOf = (n: number) => (lang === 'pl' ? lat(n) : lang === 'it' && n === 1 ? '1 anno' : L(lang, {
    pl: `${n} lat`,
    en: `age ${n}`,
    it: `${n} anni`,
    ko: `${n}세`,
    zh: `${n}岁`,
  }));
  const noName = L(lang, {
    pl: 'Gość',
    en: 'Guest',
    it: 'Ospite',
    ko: '참석자',
    zh: '嘉宾',
  });
  const peopleLine = people
    .map((p) => {
      const who = String(p.name ?? '').trim() || noName;
      if (typeof p.age !== 'number') return who;
      return lang === 'zh' ? `${who}（${ageOf(p.age)}）` : `${who} (${ageOf(p.age)})`;
    })
    .join(lang === 'zh' ? '、' : ', ');

  const ask = reminder
    ? pick(
      L(lang, {
        pl: 'Przygotowujemy posiłki i nie mamy jeszcze od Ciebie informacji o wymaganiach żywieniowych. Daj nam znać — także wtedy, gdy nie masz żadnych (to jedno kliknięcie):',
        en: 'We are preparing the meals and do not yet have your dietary requirements. Please let us know — even if you have none (it takes one click):',
        it: 'Stiamo preparando i pasti e non abbiamo ancora ricevuto da te informazioni sulle esigenze alimentari. Faccelo sapere — anche se non ne hai (basta un clic):',
        ko: '식사를 준비하고 있으나 아직 식이 요구 사항을 받지 못했습니다. 특별한 요구 사항이 없으시더라도 알려 주세요 (한 번만 클릭하시면 됩니다):',
        zh: '我们正在准备餐食，尚未收到您的饮食要求。请告诉我们——即使没有特殊要求也请告知（只需点击一次）：',
      }),
      L(lang, {
        pl: 'Przygotowujemy posiłki i nie mamy jeszcze od Was informacji o wymaganiach żywieniowych. Dajcie nam znać — także wtedy, gdy nikt z Was ich nie ma (to jedno kliknięcie):',
        en: 'We are preparing the meals and do not yet have your dietary requirements. Please let us know — even if you have none (it takes one click):',
        it: 'Stiamo preparando i pasti e non abbiamo ancora ricevuto da voi informazioni sulle esigenze alimentari. Fatecelo sapere — anche se nessuno di voi ne ha (basta un clic):',
        ko: '식사를 준비하고 있으나 아직 식이 요구 사항을 받지 못했습니다. 특별한 요구 사항이 없으시더라도 알려 주세요 (한 번만 클릭하시면 됩니다):',
        zh: '我们正在准备餐食，尚未收到您的饮食要求。请告诉我们——即使没有特殊要求也请告知（只需点击一次）：',
      }),
      L(lang, {
        pl: 'Przygotowujemy posiłki — uprzejmie prosimy o informację o ewentualnych wymaganiach żywieniowych lub alergiach (także o tym, że ich nie ma):',
        en: 'We are preparing the meals and do not yet have your dietary requirements. Please let us know — even if you have none (it takes one click):',
        it: 'Stiamo preparando i pasti — La preghiamo di comunicarci eventuali esigenze alimentari o allergie (anche se non ve ne sono):',
        ko: '식사를 준비하고 있으나 아직 식이 요구 사항을 받지 못했습니다. 특별한 요구 사항이 없으시더라도 알려 주세요 (한 번만 클릭하시면 됩니다):',
        zh: '我们正在准备餐食，尚未收到您的饮食要求。请告诉我们——即使没有特殊要求也请告知（只需点击一次）：',
      }),
    )
    : pick(
      L(lang, {
        pl: 'Nie musisz niczego potwierdzać. Jeśli masz wymagania żywieniowe lub alergie, daj nam znać — zajmie to chwilę:',
        en: 'You do not need to confirm anything. If you have dietary requirements or allergies, please let us know — it only takes a moment:',
        it: 'Non devi confermare nulla. Se hai esigenze alimentari o allergie, faccelo sapere — basta un momento:',
        ko: '별도로 확인하실 것은 없습니다. 식이 요구 사항이나 알레르기가 있으시면 알려 주세요. 잠깐이면 됩니다:',
        zh: '您无需再作任何确认。如有饮食要求或过敏情况，请告诉我们——只需片刻：',
      }),
      L(lang, {
        pl: 'Nie musicie niczego potwierdzać. Jeśli ktoś z Was ma wymagania żywieniowe lub alergie, dajcie nam znać — zajmie to chwilę:',
        en: 'You do not need to confirm anything. If you have dietary requirements or allergies, please let us know — it only takes a moment:',
        it: 'Non dovete confermare nulla. Se qualcuno di voi ha esigenze alimentari o allergie, fatecelo sapere — basta un momento:',
        ko: '별도로 확인하실 것은 없습니다. 식이 요구 사항이나 알레르기가 있으시면 알려 주세요. 잠깐이면 됩니다:',
        zh: '您无需再作任何确认。如有饮食要求或过敏情况，请告诉我们——只需片刻：',
      }),
      L(lang, {
        pl: 'Nie trzeba niczego potwierdzać. Uprzejmie prosimy o informację o ewentualnych wymaganiach żywieniowych lub alergiach:',
        en: 'You do not need to confirm anything. If you have dietary requirements or allergies, please let us know — it only takes a moment:',
        it: 'Non è necessario confermare nulla. La preghiamo di comunicarci eventuali esigenze alimentari o allergie:',
        ko: '별도로 확인하실 것은 없습니다. 식이 요구 사항이나 알레르기가 있으시면 알려 주세요. 잠깐이면 됩니다:',
        zh: '您无需再作任何确认。如有饮食要求或过敏情况，请告诉我们——只需片刻：',
      }),
    );

  const intro = [greeting, '', firstLine];
  if (when) intro.push(L(lang, {
    pl: `Termin: ${when}.`,
    en: `Date: ${when}.`,
    it: `Data: ${when}.`,
    ko: `일시: ${when}.`,
    zh: `时间：${when}。`,
  }));
  if (where) intro.push(L(lang, {
    pl: `Miejsce: ${where}.`,
    en: `Venue: ${where}.`,
    it: `Luogo: ${where}.`,
    ko: `장소: ${where}.`,
    zh: `地点：${where}。`,
  }));
  if (peopleLine) intro.push('', L(lang, {
    pl: `Na liście gości zapisaliśmy: ${peopleLine}.`,
    en: `We have put on the guest list: ${peopleLine}.`,
    it: `Abbiamo inserito nella lista degli ospiti: ${peopleLine}.`,
    ko: `참석자 명단에 다음 분들을 등록했습니다: ${peopleLine}.`,
    zh: `我们已将以下人员登记在嘉宾名单上：${peopleLine}。`,
  }));
  if (note) intro.push('', ...note.split('\n').map((l) => l.trim()));
  intro.push('', ask);

  const guestCount = maxGuests === 1 ? 'jedną osobę' : `do ${maxGuests} osób`;
  const inviteMore = maxGuests === 1
    ? pick(
      L(lang, {
        pl: `Możesz też zaprosić ${guestCount} — każda dostanie od nas imienne zaproszenie: ${guestLink}`,
        en: `You can also invite one person — they will receive a personal invitation from us: ${guestLink}`,
        it: `Puoi anche invitare una persona — riceverà da noi un invito personale: ${guestLink}`,
        ko: `한 분을 더 초대하실 수 있습니다. 초대받은 분께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请一位亲友——对方将收到我们发送的个人邀请：${guestLink}`,
      }),
      L(lang, {
        pl: `Możecie też zaprosić ${guestCount} — każda dostanie od nas imienne zaproszenie: ${guestLink}`,
        en: `You can also invite one person — they will receive a personal invitation from us: ${guestLink}`,
        it: `Potete anche invitare una persona — riceverà da noi un invito personale: ${guestLink}`,
        ko: `한 분을 더 초대하실 수 있습니다. 초대받은 분께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请一位亲友——对方将收到我们发送的个人邀请：${guestLink}`,
      }),
      L(lang, {
        pl: `Istnieje też możliwość zaproszenia ${guestCount} — każda otrzyma imienne zaproszenie: ${guestLink}`,
        en: `You can also invite one person — they will receive a personal invitation from us: ${guestLink}`,
        it: `È inoltre possibile invitare una persona — riceverà un invito personale: ${guestLink}`,
        ko: `한 분을 더 초대하실 수 있습니다. 초대받은 분께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请一位亲友——对方将收到我们发送的个人邀请：${guestLink}`,
      }),
    )
    : pick(
      L(lang, {
        pl: `Możesz też zaprosić ${guestCount} — każda dostanie od nas imienne zaproszenie: ${guestLink}`,
        en: `You can also invite up to ${maxGuests} people — each will receive a personal invitation from us: ${guestLink}`,
        it: `Puoi anche invitare fino a ${maxGuests} persone — ciascuna riceverà da noi un invito personale: ${guestLink}`,
        ko: `최대 ${maxGuests}명까지 초대하실 수 있습니다. 초대받은 분들께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请最多${maxGuests}位亲友——每位都将收到我们发送的个人邀请：${guestLink}`,
      }),
      L(lang, {
        pl: `Możecie też zaprosić ${guestCount} — każda dostanie od nas imienne zaproszenie: ${guestLink}`,
        en: `You can also invite up to ${maxGuests} people — each will receive a personal invitation from us: ${guestLink}`,
        it: `Potete anche invitare fino a ${maxGuests} persone — ciascuna riceverà da noi un invito personale: ${guestLink}`,
        ko: `최대 ${maxGuests}명까지 초대하실 수 있습니다. 초대받은 분들께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请最多${maxGuests}位亲友——每位都将收到我们发送的个人邀请：${guestLink}`,
      }),
      L(lang, {
        pl: `Istnieje też możliwość zaproszenia ${guestCount} — każda otrzyma imienne zaproszenie: ${guestLink}`,
        en: `You can also invite up to ${maxGuests} people — each will receive a personal invitation from us: ${guestLink}`,
        it: `È inoltre possibile invitare fino a ${maxGuests} persone — ciascuna riceverà un invito personale: ${guestLink}`,
        ko: `최대 ${maxGuests}명까지 초대하실 수 있습니다. 초대받은 분들께는 저희가 개인 초대장을 보내 드립니다: ${guestLink}`,
        zh: `您还可以邀请最多${maxGuests}位亲友——每位都将收到我们发送的个人邀请：${guestLink}`,
      }),
    );
  const outro = [
    pick(
      L(lang, {
        pl: 'Pod tym samym linkiem sprawdzisz swoje zgłoszenie i dasz znać, jeśli coś się zmieni. Link jest przypisany do Ciebie — prosimy go nie przekazywać.',
        en: 'With the same link you can check your details and let us know if anything changes. The link is assigned to you — please do not forward it.',
        it: 'Con lo stesso link puoi controllare i tuoi dati e farci sapere se qualcosa cambia. Il link è assegnato a te — ti preghiamo di non inoltrarlo.',
        ko: '같은 링크에서 등록 내용을 확인하고 변경 사항을 알려 주실 수 있습니다. 이 링크는 본인 전용이니 다른 분께 전달하지 말아 주세요.',
        zh: '通过同一链接，您可以查看自己的信息，如有变化也可告知我们。此链接仅供您本人使用，请勿转发。',
      }),
      L(lang, {
        pl: 'Pod tym samym linkiem sprawdzicie swoje zgłoszenie i dacie znać, jeśli coś się zmieni. Link jest przypisany do Was — prosimy go nie przekazywać.',
        en: 'With the same link you can check your details and let us know if anything changes. The link is assigned to you — please do not forward it.',
        it: 'Con lo stesso link potete controllare i vostri dati e farci sapere se qualcosa cambia. Il link è assegnato a voi — vi preghiamo di non inoltrarlo.',
        ko: '같은 링크에서 등록 내용을 확인하고 변경 사항을 알려 주실 수 있습니다. 이 링크는 본인 전용이니 다른 분께 전달하지 말아 주세요.',
        zh: '通过同一链接，您可以查看自己的信息，如有变化也可告知我们。此链接仅供您本人使用，请勿转发。',
      }),
      L(lang, {
        pl: 'Pod tym samym linkiem można sprawdzić zgłoszenie i poinformować nas o zmianach. Link jest imienny — prosimy go nie przekazywać.',
        en: 'With the same link you can check your details and let us know if anything changes. The link is assigned to you — please do not forward it.',
        it: 'Con lo stesso link è possibile controllare i dati e comunicarci eventuali cambiamenti. Il link è personale — La preghiamo di non inoltrarlo.',
        ko: '같은 링크에서 등록 내용을 확인하고 변경 사항을 알려 주실 수 있습니다. 이 링크는 본인 전용이니 다른 분께 전달하지 말아 주세요.',
        zh: '通过同一链接，您可以查看自己的信息，如有变化也可告知我们。此链接仅供您本人使用，请勿转发。',
      }),
    ),
    ...(guestLink && maxGuests > 0 ? ['', inviteMore] : []),
    '',
    pick(
      L(lang, {
        pl: 'Twoje dane wpisał organizator na potrzeby przygotowania wydarzenia (lista gości, posiłki). W sprawie swoich danych możesz się z nami skontaktować.',
        en: 'Your details were entered by the organiser in order to prepare the event (guest list, meals). You can contact us about your data at any time.',
        it: `I tuoi dati sono stati inseriti dall'organizzatore per la preparazione dell'evento (lista degli ospiti, pasti). Per qualsiasi questione relativa ai tuoi dati puoi contattarci.`,
        ko: '귀하의 정보는 행사 준비(참석자 명단, 식사)를 위해 주최 측에서 입력했습니다. 개인정보와 관련하여 문의가 있으시면 저희에게 연락해 주세요.',
        zh: '您的信息由主办方为筹备活动（嘉宾名单、餐食）而录入。如对您的个人数据有任何疑问，请与我们联系。',
      }),
      L(lang, {
        pl: 'Wasze dane wpisał organizator na potrzeby przygotowania wydarzenia (lista gości, posiłki). W sprawie swoich danych możecie się z nami skontaktować.',
        en: 'Your details were entered by the organiser in order to prepare the event (guest list, meals). You can contact us about your data at any time.',
        it: `I vostri dati sono stati inseriti dall'organizzatore per la preparazione dell'evento (lista degli ospiti, pasti). Per qualsiasi questione relativa ai vostri dati potete contattarci.`,
        ko: '귀하의 정보는 행사 준비(참석자 명단, 식사)를 위해 주최 측에서 입력했습니다. 개인정보와 관련하여 문의가 있으시면 저희에게 연락해 주세요.',
        zh: '您的信息由主办方为筹备活动（嘉宾名单、餐食）而录入。如对您的个人数据有任何疑问，请与我们联系。',
      }),
      L(lang, {
        pl: 'Dane zostały wpisane przez organizatora na potrzeby przygotowania wydarzenia (lista gości, posiłki). W sprawie danych prosimy o kontakt z organizatorem.',
        en: 'Your details were entered by the organiser in order to prepare the event (guest list, meals). You can contact us about your data at any time.',
        it: `I dati sono stati inseriti dall'organizzatore per la preparazione dell'evento (lista degli ospiti, pasti). Per qualsiasi questione relativa ai dati La preghiamo di contattare l'organizzatore.`,
        ko: '귀하의 정보는 행사 준비(참석자 명단, 식사)를 위해 주최 측에서 입력했습니다. 개인정보와 관련하여 문의가 있으시면 저희에게 연락해 주세요.',
        zh: '您的信息由主办方为筹备活动（嘉宾名单、餐食）而录入。如对您的个人数据有任何疑问，请与我们联系。',
      }),
    ) + (privacyUrl ? L(lang, {
      pl: ` Szczegóły: ${privacyUrl}`,
      en: ` Details: ${privacyUrl}`,
      it: ` Dettagli: ${privacyUrl}`,
      ko: ` 자세한 내용: ${privacyUrl}`,
      zh: `详情：${privacyUrl}`,
    }) : ''),
    '',
    ...signature(lang),
  ];

  const subject =
    customSubject ||
    (reminder
      ? L(lang, {
        pl: `Przypomnienie: wymagania żywieniowe — ${title}`,
        en: `Reminder: dietary requirements — ${title}`,
        it: `Promemoria: esigenze alimentari — ${title}`,
        ko: `알림: 식이 요구 사항 — ${title}`,
        zh: `提醒：饮食要求 — ${title}`,
      })
      : pick(
        L(lang, {
          pl: `Twój udział jest potwierdzony — ${title}`,
          en: `Your attendance is confirmed — ${title}`,
          it: `La tua partecipazione è confermata — ${title}`,
          ko: `참석이 확정되었습니다 — ${title}`,
          zh: `您的出席已确认 — ${title}`,
        }),
        L(lang, {
          pl: `Wasz udział jest potwierdzony — ${title}`,
          en: `Your attendance is confirmed — ${title}`,
          it: `La vostra partecipazione è confermata — ${title}`,
          ko: `참석이 확정되었습니다 — ${title}`,
          zh: `您的出席已确认 — ${title}`,
        }),
        L(lang, {
          pl: `Potwierdzenie udziału — ${title}`,
          en: `Your attendance is confirmed — ${title}`,
          it: `Conferma di partecipazione — ${title}`,
          ko: `참석이 확정되었습니다 — ${title}`,
          zh: `您的出席已确认 — ${title}`,
        }),
      ));
  const { text, html } = buttonMail(
    intro.filter((l, i, arr) => l !== '' || arr[i - 1] !== ''),
    { label: L(lang, {
      pl: 'Podaj wymagania żywieniowe',
      en: 'Add dietary requirements',
      it: 'Indica le esigenze alimentari',
      ko: '식이 요구 사항 입력',
      zh: '填写饮食要求',
    }), href: String(d.link ?? '') },
    outro,
    lang,
  );
  return { subject, text, html };
}

/** Escapowanie treści wstawianej do HTML-a maila (tytuły eventów bywają z `&`, `<`). */
const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export type MailProvider = 'resend' | 'smtp' | 'log';

/** Wynik wysyłki: status + ewentualny komunikat błędu (do pokazania adminowi). */
export interface MailResult {
  status: 'SENT' | 'FAILED' | 'LOGGED';
  error?: string;
}

export interface MailPayload {
  to: string;
  type: string;
  locale: string;
  data: Record<string, unknown>;
  registrationId?: string;
  /** Nadawca inny niż MAIL_FROM (np. lista icpebook.org). */
  from?: string;
  /** Adres do odpowiedzi inny niż MAIL_REPLY_TO. */
  replyTo?: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Mail');
  private readonly mailMode: MailProvider;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private transporter: any = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.mailMode = this.resolveProvider();
    this.logger.log(`Dostawca maili: ${this.mailMode}`);
  }

  /**
   * Który dostawca wysyła maile:
   *  - MAIL_MODE=resend | smtp | log — jawny wybór,
   *  - MAIL_MODE puste, ale jest RESEND_API_KEY → resend (wystarczy wkleić klucz na Renderze),
   *  - inaczej log (nic nie wychodzi — tylko wpis w logach).
   * Literówka w MAIL_MODE nie może po cichu wyłączyć wysyłki, więc nieznana wartość
   * traktowana jest jak puste pole (i logowana).
   */
  private resolveProvider(): MailProvider {
    const raw = (this.config.get<string>('MAIL_MODE') ?? '').trim().toLowerCase();
    const hasResend = !!(this.config.get<string>('RESEND_API_KEY') ?? '').trim();
    if (raw === 'resend' || raw === 'smtp' || raw === 'log') return raw;
    if (raw) this.logger.warn(`Nieznany MAIL_MODE="${raw}" — ignoruję`);
    return hasResend ? 'resend' : 'log';
  }

  private fromAddress(): string {
    return (
      (this.config.get<string>('MAIL_FROM') ?? '').trim() || 'ICPE Mission <rejestracja@icpemission.pl>'
    );
  }

  private replyTo(): string | undefined {
    return (this.config.get<string>('MAIL_REPLY_TO') ?? '').trim() || undefined;
  }

  /**
   * Wysyłka przez Resend (HTTP API, bez SDK — Node 20 ma wbudowany fetch).
   * Zwraca id wiadomości albo rzuca błąd z komunikatem Resenda (np. niezweryfikowana domena).
   */
  private async sendViaResend(msg: { to: string; subject: string; text: string; html: string; from?: string; replyTo?: string }): Promise<string> {
    const key = (this.config.get<string>('RESEND_API_KEY') ?? '').trim();
    if (!key) throw new Error('Brak RESEND_API_KEY w konfiguracji API');
    const body: Record<string, unknown> = {
      from: msg.from || this.fromAddress(),
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    };
    const reply = msg.replyTo || this.replyTo();
    if (reply) body.reply_to = reply;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
      if (!res.ok) {
        throw new Error(`Resend ${res.status}: ${data.message ?? data.name ?? 'nieznany błąd'}`);
      }
      return data.id ?? '';
    } finally {
      clearTimeout(timer);
    }
  }

  /** Leniwie tworzy transport SMTP z ENV (tylko gdy MAIL_MODE=smtp). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async getTransporter(): Promise<any> {
    if (this.transporter) return this.transporter;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nm: any = await import('nodemailer');
    const factory = nm.createTransport ?? nm.default?.createTransport;
    const port = parseInt(this.config.get<string>('SMTP_PORT', '587'), 10);
    this.transporter = factory({
      host: this.config.get<string>('SMTP_HOST'),
      port,
      secure: this.config.get<string>('SMTP_SECURE', 'false') === 'true' || port === 465,
      auth: {
        user: this.config.get<string>('SMTP_USER'),
        pass: this.config.get<string>('SMTP_PASS'),
      },
    });
    return this.transporter;
  }

  /** Buduje temat i treść maila na podstawie typu i danych. */
  /** Podgląd maila (temat + HTML) bez wysyłki — używane przez „Podgląd" w panelu. */
  render(payload: MailPayload): { subject: string; text: string; html: string } {
    return this.buildEmail(payload);
  }

  private buildEmail(payload: MailPayload): { subject: string; text: string; html: string } {
    const d = payload.data as Record<string, unknown>;
    const money = (v: unknown, cur: unknown) => `${Number(v ?? 0)} ${String(cur ?? 'PLN')}`;
    const payLabel = (m: unknown) =>
      m === 'ONLINE' ? 'płatność online' : m === 'CASH' ? 'gotówka na miejscu' : m === 'LEADER_DEPOSIT' ? 'zaliczka u lidera + reszta gotówką' : 'przelew bankowy';

    if (payload.type === 'CONFIRMATION') {
      const lang = mailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const total = Number(d.totalPrice ?? 0);
      const amount = formatMoney(total, (String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD'), lang);
      const acc = d.accommodation as MailAccommodation | undefined;
      const manageLink = String(d.manageLink ?? '');
      const statusLink = String(d.statusLink ?? '');
      const donation = Number(d.donation ?? 0) > 0 ? Number(d.donation) : 0;
      const donationAmount = formatMoney(donation, (String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD'), lang);
      const sig = signature(lang);
      const subject = L(lang, {
        pl: `Potwierdzenie zgłoszenia — ${title}`,
        en: `Registration confirmed — ${title}`,
        it: `Conferma dell'iscrizione — ${title}`,
        ko: `신청 확인 — ${title}`,
        zh: `报名确认 — ${title}`,
      });
      const regNo = String(payload.registrationId ?? '');
      const lines = [
        greetingLine(lang),
        '',
        L(lang, {
          pl: `Dziękujemy za zgłoszenie na: ${title}.`,
          en: `Thank you for registering for: ${title}.`,
          it: `Grazie per l'iscrizione a: ${title}.`,
          ko: `${title}에 신청해 주셔서 감사합니다.`,
          zh: `感谢您报名参加：${title}。`,
        }),
        // Podziękowanie za dobrowolną darowiznę na dofinansowanie pobytu innych (jest już w kwocie łącznej).
        ...(donation > 0
          ? ['', L(lang, {
              pl: `Serdecznie dziękujemy za darowiznę w wysokości ${donationAmount}. Dzięki niej w wydarzeniu będzie mógł wziąć udział ktoś, kogo nie stać na pokrycie kosztów pobytu. Darowizna jest wliczona w kwotę zgłoszenia.`,
              en: `Thank you very much for your donation of ${donationAmount}. It will help someone who cannot afford the cost of the stay to take part in the event. The donation is included in your registration total.`,
              it: `Grazie di cuore per la tua donazione di ${donationAmount}. Aiuterà a partecipare all'evento qualcuno che non può permettersi il costo del soggiorno. La donazione è inclusa nel totale della tua iscrizione.`,
              ko: `${donationAmount}의 후원금에 진심으로 감사드립니다. 이 후원금은 체류비를 부담하기 어려운 분이 행사에 참가할 수 있도록 돕는 데 쓰입니다. 후원금은 신청 금액에 포함되어 있습니다.`,
              zh: `衷心感谢您捐款 ${donationAmount}。这笔捐款将帮助无力承担食宿费用的人参加本次活动。捐款已计入报名总金额。`,
            })]
          : []),
        ...accommodationLines(acc, lang),
        ...addonMailLines(d.addons, lang),
        ...declarationMailLines(d.declarations, d.declarationsLink, lang),
        ...paymentLines(d.paymentMethod, amount, lang, total, String(d.currency ?? 'PLN'), d.leaderDepositPct as number | undefined),
        ...scheduleLines(d.schedule, String(d.currency ?? 'PLN'), lang),
        '',
        L(lang, { pl: `Numer zgłoszenia: ${regNo}`, en: `Registration number: ${regNo}`, it: `Numero di iscrizione: ${regNo}`, ko: `신청 번호: ${regNo}`, zh: `报名编号：${regNo}` }),
        // Strona zgłoszenia: stan, harmonogram i wpłaty (a gdy reguła daje Tpay — także płatność online).
        ...(statusLink
          ? ['', d.payOnline && total > 0
              ? L(lang, {
                  pl: `Zapłać online (${onlineKinds(d.onlineProviders, 'pl')}) i sprawdź stan wpłat na stronie zgłoszenia: ${statusLink}`,
                  en: `Pay online and check your payments on your registration page: ${statusLink}`,
                  it: `Paga online e controlla i tuoi pagamenti nella pagina della tua iscrizione: ${statusLink}`,
                  ko: `신청 페이지에서 온라인으로 결제하고 납부 내역을 확인하실 수 있습니다: ${statusLink}`,
                  zh: `您可以在报名页面在线付款并查看付款情况：${statusLink}`,
                })
              : L(lang, {
                  pl: `Stan zgłoszenia i wpłat sprawdzisz na stronie zgłoszenia: ${statusLink}`,
                  en: `You can check your registration and payments here: ${statusLink}`,
                  it: `Puoi controllare la tua iscrizione e i pagamenti qui: ${statusLink}`,
                  ko: `신청 및 납부 내역은 여기에서 확인하실 수 있습니다: ${statusLink}`,
                  zh: `您可以在这里查看报名和付款情况：${statusLink}`,
                })]
          : []),
      ];
      // Link do zmiany noclegu (gdy event oferuje noclegi) — jako tekst, bo przycisk bywa zajęty
      // przez „Zaproś gościa"; bez zaproszeń link dostaje własny przycisk.
      const manageText = acc?.offered && manageLink
        ? [L(lang, {
            pl: 'Zmiana planów? Nocleg możesz domówić lub zmienić tutaj:',
            en: 'Changed your mind about accommodation? You can add or change it here:',
            it: "Hai cambiato idea sull'alloggio? Puoi aggiungerlo o modificarlo qui:",
            ko: '숙박 계획이 바뀌셨나요? 여기에서 숙박을 추가하거나 변경할 수 있습니다:',
            zh: '住宿计划有变？您可以在这里添加或更改住宿：',
          })]
        : [];
      const guestLink = String(d.guestInviteLink ?? '');
      if (manageText.length && !guestLink) {
        const { text, html } = buttonMail(
          [...lines, '', ...manageText],
          { label: L(lang, { pl: 'Zmień nocleg', en: 'Manage accommodation', it: "Gestisci l'alloggio", ko: '숙박 변경', zh: '更改住宿' }), href: manageLink },
          sig,
          lang,
        );
        return { subject, text, html };
      }
      if (manageText.length) lines.push('', `${manageText[0]} ${manageLink}`);
      if (guestLink) {
        // Ścieżka „zaproś gościa" włączona dla eventu — link działa na podstawie tokenu zgłoszenia.
        const { text, html } = buttonMail(
          [...lines, '', L(lang, {
            pl: 'Chcesz zabrać kogoś ze sobą? Możesz zaprosić gościa — dostanie od nas zaproszenie z linkiem do rejestracji:',
            en: 'Would you like to bring someone along? You can invite a guest — we will send them an invitation with a registration link:',
            it: 'Vuoi portare qualcuno con te? Puoi invitare un ospite — gli invieremo un invito con il link per iscriversi:',
            ko: '함께 오고 싶은 분이 있나요? 손님을 초대하시면 신청 링크가 담긴 초대장을 저희가 보내 드립니다:',
            zh: '想带朋友一起来吗？您可以邀请一位亲友——我们会给对方发送一封附有报名链接的邀请：',
          })],
          { label: L(lang, { pl: 'Zaproś gościa', en: 'Invite a guest', it: 'Invita un ospite', ko: '손님 초대하기', zh: '邀请亲友' }), href: guestLink },
          ['', ...sig],
          lang,
        );
        return { subject, text, html };
      }
      const { text, html } = buttonMail([...lines, '', ...sig], null, [], lang);
      return { subject, text, html };
    }

    if (payload.type === 'INVITATION' || payload.type === 'GUEST_INVITATION') {
      return inviteEmail(d, payload.type === 'GUEST_INVITATION', sharedMailLangOf(payload.locale));
    }

    if (payload.type === 'INVITE_PRECONFIRMED') {
      return preconfirmedEmail(d, sharedMailLangOf(payload.locale));
    }

    if (payload.type === 'INVITE_CONFIRMED') {
      // Potwierdzenie udziału w evencie na zaproszenie + link do zapraszania gości
      // (wysyłane tylko, gdy event ma włączoną ścieżkę „zaproś gościa").
      const lang = sharedMailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, {
        pl: 'wydarzenie',
        en: 'the event',
        it: `l'evento`,
        ko: '행사',
        zh: '活动',
      }));
      const name = String(d.firstName ?? '').trim();
      const max = Number(d.maxGuests ?? 0);
      const when = String(d.when ?? '');
      const link = String(d.link ?? '');
      const subject = L(lang, {
        pl: `Potwierdzenie udziału — ${title}`,
        en: `Attendance confirmed — ${title}`,
        it: `Partecipazione confermata — ${title}`,
        ko: `참석 확인 — ${title}`,
        zh: `出席确认 — ${title}`,
      });
      const { text, html } = buttonMail(
        [
          greetingLine(lang, name),
          '',
          L(lang, {
            pl: `dziękujemy za potwierdzenie udziału w: ${title}.`,
            en: `thank you for confirming your attendance at: ${title}.`,
            it: `grazie per aver confermato la partecipazione a: ${title}.`,
            ko: `${title} 참석을 확인해 주셔서 감사합니다.`,
            zh: `感谢您确认出席：${title}。`,
          }),
          when ? L(lang, {
            pl: `Termin: ${when}.`,
            en: `Date: ${when}.`,
            it: `Data: ${when}.`,
            ko: `일시: ${when}.`,
            zh: `时间：${when}。`,
          }) : '',
          '',
          max === 1
            ? L(lang, {
              pl: 'Możesz zaprosić jedną osobę — każda dostanie od nas imienne zaproszenie:',
              en: 'You can invite one person — they will receive a personal invitation from us:',
              it: 'Puoi invitare una persona — riceverà da noi un invito personale:',
              ko: '한 분을 초대하실 수 있습니다. 초대받은 분께는 저희가 개인 초대장을 보내 드립니다:',
              zh: '您可以邀请一位亲友——对方将收到我们发送的个人邀请：',
            })
            : L(lang, {
              pl: `Możesz zaprosić do ${max} osób — każda dostanie od nas imienne zaproszenie:`,
              en: `You can invite up to ${max} people — each will receive a personal invitation from us:`,
              it: `Puoi invitare fino a ${max} persone — ciascuna riceverà da noi un invito personale:`,
              ko: `최대 ${max}명까지 초대하실 수 있습니다. 초대받은 분들께는 저희가 개인 초대장을 보내 드립니다:`,
              zh: `您最多可以邀请${max}位亲友——每位都将收到我们发送的个人邀请：`,
            }),
        ],
        { label: L(lang, {
            pl: 'Zaproś gościa',
            en: 'Invite a guest',
            it: 'Invita un ospite',
            ko: '손님 초대하기',
            zh: '邀请亲友',
          }), href: String(d.guestInviteLink ?? '') },
        [
          L(lang, {
            pl: `Swoją odpowiedź (osoby, dieta) zmienisz tutaj: ${link}`,
            en: `You can change your answer (people, diet) here: ${link}`,
            it: `Puoi modificare la tua risposta (persone, dieta) qui: ${link}`,
            ko: `응답 내용(참석 인원, 식단)은 여기에서 변경하실 수 있습니다: ${link}`,
            zh: `如需修改回复（出席人员、饮食），请点击：${link}`,
          }),
          '',
          ...signature(lang),
        ],
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'GUEST_INVITE_LINK') {
      // Zwykły event: link „Zaproś gościa" rozesłany przez admina osobom już zapisanym.
      const lang = sharedMailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, {
        pl: 'wydarzenie',
        en: 'the event',
        it: `l'evento`,
        ko: '행사',
        zh: '活动',
      }));
      const name = String(d.firstName ?? '').trim();
      const max = Number(d.maxGuests ?? 0);
      const when = String(d.when ?? '');
      const subject = L(lang, {
        pl: `Zaproś gościa — ${title}`,
        en: `Invite a guest — ${title}`,
        it: `Invita un ospite — ${title}`,
        ko: `손님 초대하기 — ${title}`,
        zh: `邀请亲友 — ${title}`,
      });
      const { text, html } = buttonMail(
        [
          greetingLine(lang, name),
          '',
          L(lang, {
            pl: `dziękujemy za zapis na: ${title}.`,
            en: `thank you for registering for: ${title}.`,
            it: `grazie per l'iscrizione a: ${title}.`,
            ko: `${title}에 신청해 주셔서 감사합니다.`,
            zh: `感谢您报名参加：${title}。`,
          }),
          when ? L(lang, {
            pl: `Termin: ${when}.`,
            en: `Date: ${when}.`,
            it: `Data: ${when}.`,
            ko: `일시: ${when}.`,
            zh: `时间：${when}。`,
          }) : '',
          '',
          max === 1
            ? L(lang, {
              pl: 'Możesz zaprosić jedną osobę — każda dostanie od nas osobisty link do rejestracji:',
              en: 'You can invite one person — they will receive a personal registration link from us:',
              it: 'Puoi invitare una persona — riceverà da noi un link personale per l’iscrizione:',
              ko: '한 분을 초대하실 수 있습니다. 초대받은 분께는 저희가 개인 신청 링크를 보내 드립니다:',
              zh: '您可以邀请一位亲友——对方将收到我们发送的个人报名链接：',
            })
            : L(lang, {
              pl: `Możesz zaprosić do ${max} osób — każda dostanie od nas osobisty link do rejestracji:`,
              en: `You can invite up to ${max} people — each will receive a personal registration link from us:`,
              it: `Puoi invitare fino a ${max} persone — ciascuna riceverà da noi un link personale per l’iscrizione:`,
              ko: `최대 ${max}명까지 초대하실 수 있습니다. 초대받은 분들께는 저희가 개인 신청 링크를 보내 드립니다:`,
              zh: `您最多可以邀请${max}位亲友——每位都将收到我们发送的个人报名链接：`,
            }),
        ],
        { label: L(lang, {
            pl: 'Zaproś gościa',
            en: 'Invite a guest',
            it: 'Invita un ospite',
            ko: '손님 초대하기',
            zh: '邀请亲友',
          }), href: String(d.guestInviteLink ?? '') },
        ['', ...signature(lang)],
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'COURSE_NEW_MATERIALS') {
      // Publikacja stopniowa: w panelu formacyjnym pojawiły się zaplanowane materiały.
      const en = mailEn(payload.locale);
      const course = String(d.courseTitle ?? (en ? 'online course' : 'kurs online'));
      const name = String(d.firstName ?? '').trim();
      const hello = name ? `${name},` : en ? 'Hello,' : 'Dzień dobry,';
      const sig = en ? ['God bless,', 'ICPE Mission Poland'] : SIGNATURE;
      const items = Array.isArray(d.items) ? (d.items as Array<{ kind?: string; title?: string }>) : [];
      const lines = items.map((i) =>
        `• ${en ? (i.kind === 'VIDEO' ? 'Video' : 'Material') : i.kind === 'VIDEO' ? 'Film' : 'Materiał'}: ${String(i.title ?? '')}`,
      );
      const subject = en ? `New materials are waiting for you — ${course}` : `Nowe materiały czekają na Ciebie — ${course}`;
      const { text, html } = buttonMail(
        en
          ? [hello, '', `new materials are waiting for you in the formation panel of "${course}":`, '', ...lines]
          : [hello, '', `nowe materiały czekają na Ciebie w panelu formacyjnym kursu „${course}":`, '', ...lines],
        { label: en ? 'Go to the formation panel' : 'Przejdź do panelu formacyjnego', href: String(d.link ?? '') },
        [
          ...(d.hasPassword === false
            ? [en ? 'No password yet? Use "Forgot password / first login" on the course page.' : 'Nie masz jeszcze hasła? Użyj „Nie pamiętam hasła / pierwsze logowanie" na stronie kursu.', '']
            : []),
          ...sig,
        ],
      );
      return { subject, text, html };
    }

    if (payload.type === 'COURSE_WELCOME' || payload.type === 'COURSE_ACCESS' || payload.type === 'MEMBER_PASSWORD_RESET') {
      // Formacja online (panel kursanta) — PL/EN wg języka konta.
      const en = mailEn(payload.locale);
      const course = String(d.courseTitle ?? (en ? 'online course' : 'kurs online'));
      const name = String(d.firstName ?? '').trim();
      const hello = name ? `${name},` : en ? 'Hello,' : 'Dzień dobry,';
      const sig = en ? ['God bless,', 'ICPE Mission Poland'] : SIGNATURE;
      const href = String(d.link ?? '');
      if (payload.type === 'COURSE_WELCOME') {
        const subject = en ? `Your access to: ${course}` : `Dostęp do kursu: ${course}`;
        const { text, html } = buttonMail(
          en
            ? [hello, '', `you now have access to the online course "${course}".`, `Your login is your e-mail address: ${String(d.email ?? '')}.`, '', 'To start, set your password:']
            : [hello, '', `masz już dostęp do kursu online „${course}".`, `Loginem jest Twój adres e-mail: ${String(d.email ?? '')}.`, '', 'Na początek ustaw swoje hasło:'],
          { label: en ? 'Set password' : 'Ustaw hasło', href },
          [
            en ? 'The link is personal and valid for 14 days. After that, use "Forgot password" on the course page.' : 'Link jest osobisty i ważny 14 dni. Później użyj „Nie pamiętam hasła" na stronie kursu.',
            en ? `Course page: ${String(d.courseLink ?? '')}` : `Strona kursu: ${String(d.courseLink ?? '')}`,
            '',
            ...sig,
          ],
        );
        return { subject, text, html };
      }
      if (payload.type === 'COURSE_ACCESS') {
        const subject = en ? `New course available: ${course}` : `Nowy kurs w Twoim koncie: ${course}`;
        const { text, html } = buttonMail(
          en
            ? [hello, '', `you now have access to the online course "${course}".`, 'Log in with your e-mail address and the password you already use:']
            : [hello, '', `masz już dostęp do kursu online „${course}".`, 'Zaloguj się swoim adresem e-mail i hasłem, którego już używasz:'],
          { label: en ? 'Go to the course' : 'Przejdź do kursu', href },
          ['', ...sig],
        );
        return { subject, text, html };
      }
      const hours = Math.max(1, Number(d.validHours ?? 1));
      const hPl = hours === 1 ? '1 godzinę' : hours % 10 >= 2 && hours % 10 <= 4 && (hours < 10 || hours > 20) ? `${hours} godziny` : `${hours} godzin`;
      const hEn = hours === 1 ? '1 hour' : `${hours} hours`;
      const subject = en ? `Password reset — ${course}` : `Reset hasła — ${course}`;
      const { text, html } = buttonMail(
        en
          ? [hello, '', `here is a link to set a new password for "${course}".`, `Set a new password here (the link is valid for ${hEn}):`]
          : [hello, '', `przesyłamy link do ustawienia nowego hasła do kursu „${course}".`, `Nowe hasło ustawisz tutaj (link ważny ${hPl}):`],
        { label: en ? 'Set a new password' : 'Ustaw nowe hasło', href },
        [en ? 'If you did not ask for this, just ignore this message.' : 'Jeśli to nie Ty, po prostu zignoruj tę wiadomość.', '', ...sig],
      );
      return { subject, text, html };
    }

    if (payload.type === 'TEST') {
      const subject = 'Test wysyłki — panel rejestracji ICPE';
      const { text, html } = buttonMail(
        [
          'To jest wiadomość testowa z panelu rejestracji ICPE Mission.',
          `Dostawca: ${String(d.provider ?? '')}.`,
          'Skoro ją widzisz, wysyłka maili działa.',
          '',
          ...SIGNATURE,
        ],
        null,
        [],
      );
      return { subject, text, html };
    }

    if (payload.type === 'ACCOMMODATION_CHANGED') {
      // Gość zmienił / domówił nocleg na stronie zgłoszenia — nowa kwota (i gotówka do przygotowania).
      const lang = mailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const total = Number(d.totalPrice ?? 0);
      const amount = formatMoney(total, (String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD'), lang);
      const regNo = String(payload.registrationId ?? '');
      const subject = L(lang, {
        pl: `Zmiana noclegu — ${title}`,
        en: `Accommodation updated — ${title}`,
        it: `Alloggio aggiornato — ${title}`,
        ko: `숙박 변경 — ${title}`,
        zh: `住宿变更 — ${title}`,
      });
      const { text, html } = buttonMail(
        [
          greetingLine(lang),
          '',
          L(lang, {
            pl: `Zapisaliśmy zmianę noclegu w zgłoszeniu na: ${title}.`,
            en: `We have saved your accommodation change for: ${title}.`,
            it: `Abbiamo salvato la modifica dell'alloggio per: ${title}.`,
            ko: `${title} 신청의 숙박 변경 사항을 저장했습니다.`,
            zh: `我们已保存您在“${title}”报名中的住宿变更。`,
          }),
          ...accommodationLines(d.accommodation as MailAccommodation | undefined, lang),
          ...(total > 0
            ? paymentLines(d.paymentMethod, amount, lang, total, String(d.currency ?? 'PLN'), d.leaderDepositPct as number | undefined)
            : [L(lang, { pl: 'Kwota: bezpłatnie.', en: 'Amount: free of charge.', it: 'Importo: gratuito.', ko: '금액: 무료.', zh: '金额：免费。' })]),
          '',
          L(lang, { pl: `Numer zgłoszenia: ${regNo}`, en: `Registration number: ${regNo}`, it: `Numero di iscrizione: ${regNo}`, ko: `신청 번호: ${regNo}`, zh: `报名编号：${regNo}` }),
        ],
        d.manageLink
          ? { label: L(lang, { pl: 'Zobacz zgłoszenie', en: 'View registration', it: 'Vedi iscrizione', ko: '신청 보기', zh: '查看报名' }), href: String(d.manageLink) }
          : null,
        signature(lang),
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'ACCOMMODATION_CHANGED_ADMIN') {
      // Kopia dla organizatora (adres MAIL_REPLY_TO): kto zmienił nocleg i jak.
      const title = String(d.eventTitle ?? 'wydarzenie');
      const who = String(d.guestName ?? '');
      const subject = `Zmiana noclegu: ${who} — ${title}`;
      const before = (d.before as MailAccommodation | undefined);
      const after = (d.accommodation as MailAccommodation | undefined);
      const { text, html } = buttonMail(
        [
          `${who} (${String(d.guestEmail ?? '')}) zmienił(a) nocleg w zgłoszeniu ${String(payload.registrationId ?? '')} na: ${title}.`,
          '',
          'Było:',
          ...accommodationLines(before, 'pl'),
          '',
          'Jest:',
          ...accommodationLines(after, 'pl'),
          `Kwota: ${formatMoney(Number(d.oldTotal ?? 0), (String(d.currency ?? 'PLN') as 'PLN'), 'pl')} → ${formatMoney(Number(d.totalPrice ?? 0), (String(d.currency ?? 'PLN') as 'PLN'), 'pl')} (${payLabel(d.paymentMethod)}).`,
        ],
        null,
        [],
      );
      return { subject, text, html };
    }

    if (payload.type === 'REGISTRATION_REMINDER') {
      // Jedno przypomnienie 3 h po porzuceniu formularza (LeadsService).
      const lang = mailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const name = String(d.firstName ?? '').trim();
      const when = String(d.when ?? '').trim();
      const subject = L(lang, {
        pl: `Nie zapomnij dokończyć zgłoszenia — ${title}`,
        en: `Don't forget to finish your registration — ${title}`,
        it: `Non dimenticare di completare l'iscrizione — ${title}`,
        ko: `신청을 마무리하는 것을 잊지 마세요 — ${title}`,
        zh: `别忘了完成报名 — ${title}`,
      });
      const { text, html } = buttonMail(
        [
          greetingLine(lang, name),
          '',
          ...L(lang, {
            pl: [`rozpoczęłaś/rozpocząłeś zapis na wydarzenie: ${title}${when ? ` (${when})` : ''}, ale zgłoszenie nie zostało wysłane.`, 'Miejsce nie jest zarezerwowane, dopóki nie wyślesz formularza. Dokończysz go tutaj:'],
            en: [`you started registering for ${title}${when ? ` (${when})` : ''}, but the registration was not completed.`, 'Your place is not booked until you send the form. You can finish it here:'],
            it: [`hai iniziato a iscriverti a ${title}${when ? ` (${when})` : ''}, ma l'iscrizione non è stata completata.`, 'Il posto non è prenotato finché non invii il modulo. Puoi completarlo qui:'],
            ko: [`${title}${when ? ` (${when})` : ''} 신청을 시작하셨지만 아직 신청이 완료되지 않았습니다.`, '신청서를 보내셔야 자리가 확보됩니다. 여기에서 마무리하실 수 있습니다:'],
            zh: [`您已开始报名参加“${title}”${when ? `（${when}）` : ''}，但报名尚未完成。`, '提交报名表后才会为您保留名额。您可以在这里完成报名：'],
          }),
        ],
        { label: L(lang, { pl: 'Dokończ zgłoszenie', en: 'Finish registration', it: "Completa l'iscrizione", ko: '신청 마치기', zh: '完成报名' }), href: String(d.link ?? '') },
        [
          L(lang, {
            pl: 'Jeśli nie planujesz przyjechać, zignoruj tę wiadomość — nie będziemy już o tym pisać.',
            en: "If you're not planning to come, just ignore this message — we won't write about it again.",
            it: 'Se non hai intenzione di venire, ignora semplicemente questo messaggio — non ti scriveremo più a riguardo.',
            ko: '참석하실 계획이 없다면 이 메일은 무시하셔도 됩니다. 이 일로 다시 연락드리지 않겠습니다.',
            zh: '如果您不打算参加，请忽略此邮件——我们不会再就此事联系您。',
          }),
          '',
          ...signature(lang),
        ],
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'BOOK_NEWSLETTER_CONFIRM') {
      // Lista mailowa icpebook.org (EN/PL/IT/ES): prośba o potwierdzenie zapisu (double opt-in).
      const bl = (['en', 'pl', 'it', 'es'] as const).find((x) => x === payload.locale) ?? 'en';
      const T = <V,>(v: Record<'en' | 'pl' | 'it' | 'es', V>): V => v[bl];
      const name = String(d.firstName ?? '').trim();
      const subject = T({
        en: 'Please confirm your subscription — A Cast of Light',
        pl: 'Potwierdź zapis na listę — Promyk Światła',
        it: 'Conferma la tua iscrizione — A Cast of Light',
        es: 'Confirma tu suscripción — A Cast of Light',
      });
      const intro = [
        T({ en: name ? `Dear ${name},` : 'Hello,', pl: name ? `${name},` : 'Dzień dobry,', it: name ? `Caro/a ${name},` : 'Ciao,', es: name ? `Hola, ${name}:` : 'Hola:' }),
        '',
        T({
          en: 'Thank you for joining the email community of A Cast of Light: The Story of the ICPE Mission. Please confirm your email address by clicking the button below.',
          pl: 'Dziękujemy za zapis na listę mailową książki „Promyk Światła. Historia ICPE Mission”. Potwierdź swój adres e-mail, klikając przycisk poniżej.',
          it: 'Grazie per esserti iscritto/a alla newsletter di A Cast of Light: The Story of the ICPE Mission. Conferma il tuo indirizzo email cliccando il pulsante qui sotto.',
          es: 'Gracias por suscribirte al boletín de A Cast of Light: The Story of the ICPE Mission. Confirma tu dirección de correo haciendo clic en el botón de abajo.',
        }),
        T({
          en: 'We will write occasionally with news about the book, new editions, events and free resources.',
          pl: 'Będziemy pisać od czasu do czasu: o książce, nowych wydaniach, spotkaniach i darmowych materiałach.',
          it: 'Ti scriveremo di tanto in tanto con notizie sul libro, nuove edizioni, eventi e materiali gratuiti.',
          es: 'Te escribiremos de vez en cuando con novedades sobre el libro, nuevas ediciones, eventos y materiales gratuitos.',
        }),
        '',
      ];
      const outro = [
        T({
          en: 'If you did not sign up, simply ignore this message — you will not be added to the list.',
          pl: 'Jeśli to nie Ty się zapisałeś(-aś), po prostu zignoruj tę wiadomość — nie dodamy Cię do listy.',
          it: 'Se non ti sei iscritto/a, ignora semplicemente questo messaggio: non verrai aggiunto/a alla lista.',
          es: 'Si no te has suscrito, simplemente ignora este mensaje: no te añadiremos a la lista.',
        }),
        '',
        T({ en: 'God bless,', pl: 'Szczęść Boże,', it: 'Dio ti benedica,', es: 'Dios te bendiga,' }),
        T({ en: 'ICPE Mission', pl: 'ICPE Mission', it: 'ICPE Mission', es: 'Misión ICPE' }),
        '',
        `${T({ en: 'Unsubscribe', pl: 'Wypisz się', it: 'Annulla l’iscrizione', es: 'Darse de baja' })}: ${String(d.unsubscribeLink ?? '')}`,
      ];
      const { text, html } = buttonMail(
        intro,
        { label: T({ en: 'Confirm my subscription', pl: 'Potwierdzam zapis', it: 'Confermo l’iscrizione', es: 'Confirmo mi suscripción' }), href: String(d.confirmLink ?? '') },
        outro,
        bl === 'pl' ? 'pl' : 'en',
      );
      return { subject, text, html };
    }

    if (payload.type === 'WAITLIST_OPEN') {
      // Lista oczekujących: zapisy właśnie ruszyły.
      const lang = mailLangOf(payload.locale);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const subject = L(lang, {
        pl: `Zapisy otwarte — ${title}`,
        en: `Registration is open — ${title}`,
        it: `Le iscrizioni sono aperte — ${title}`,
        ko: `신청이 시작되었습니다 — ${title}`,
        zh: `报名已开放 — ${title}`,
      });
      const { text, html } = buttonMail(
        [
          greetingLine(lang),
          '',
          L(lang, {
            pl: `Zapisy na wydarzenie „${title}” właśnie ruszyły. Jesteś na liście oczekujących, dlatego piszemy do Ciebie w pierwszej kolejności.`,
            en: `Registration for "${title}" has just opened. You are on the waiting list, so we are letting you know first.`,
            it: `Le iscrizioni a «${title}» sono appena state aperte. Sei nella lista d'attesa, quindi sei tra i primi a saperlo.`,
            ko: `「${title}」 신청이 방금 시작되었습니다. 대기자 명단에 등록하셨기에 가장 먼저 알려 드립니다.`,
            zh: `“${title}”的报名刚刚开放。您在候补名单上，所以我们第一时间通知您。`,
          }),
          L(lang, {
            pl: 'Liczba miejsc jest ograniczona.',
            en: 'The number of places is limited.',
            it: 'Il numero di posti è limitato.',
            ko: '자리가 한정되어 있습니다.',
            zh: '名额有限。',
          }),
          '',
        ],
        { label: L(lang, { pl: 'Zapisz się', en: 'Register', it: 'Iscriviti', ko: '신청하기', zh: '立即报名' }), href: String(d.link ?? '') },
        [
          L(lang, {
            pl: 'To jednorazowa wiadomość — nie będziemy pisać w tej sprawie ponownie.',
            en: "This is a one-off message — we won't write about this again.",
            it: 'Questo è un messaggio unico — non ti scriveremo più a riguardo.',
            ko: '이 메일은 한 번만 발송됩니다.',
            zh: '此邮件仅发送一次。',
          }),
          '',
          ...signature(lang),
        ],
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'PAYMENT_DUE_SOON' || payload.type === 'PAYMENT_OVERDUE') {
      // Przypomnienie o racie: 3 dni przed terminem / ponaglenie 7 dni po terminie (liczby dni z planu eventu).
      const lang = mailLangOf(payload.locale);
      const overdue = payload.type === 'PAYMENT_OVERDUE';
      const cur = String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD';
      const f = (n: unknown) => formatMoney(Number(n ?? 0), cur, lang);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const due = mailDate(String(d.dueDate ?? ''), lang);
      const regNo = String(payload.registrationId ?? '');
      const subject = overdue
        ? L(lang, { pl: `Zaległa wpłata — ${title}`, en: `Overdue payment — ${title}`, it: `Pagamento scaduto — ${title}`, ko: `미납 안내 — ${title}`, zh: `逾期付款提醒 — ${title}` })
        : L(lang, { pl: `Przypomnienie o wpłacie — ${title}`, en: `Payment reminder — ${title}`, it: `Promemoria di pagamento — ${title}`, ko: `납부 안내 — ${title}`, zh: `付款提醒 — ${title}` });
      const lead = overdue
        ? L(lang, {
            pl: `Termin wpłaty za udział w wydarzeniu „${title}” minął ${due}, a nie odnotowaliśmy jeszcze pełnej kwoty.`,
            en: `The payment for "${title}" was due on ${due} and we have not yet recorded the full amount.`,
            it: `Il pagamento per «${title}» era dovuto entro il ${due} e non abbiamo ancora registrato l'intero importo.`,
            ko: `「${title}」 참가비 납부 기한(${due})이 지났으나 아직 전액이 확인되지 않았습니다.`,
            zh: `“${title}”的付款期限（${due}）已过，我们尚未收到全部应付款项。`,
          })
        : L(lang, {
            pl: `Przypominamy, że ${due} mija termin kolejnej wpłaty za udział w wydarzeniu „${title}”.`,
            en: `A reminder that the next payment for "${title}" is due on ${due}.`,
            it: `Ti ricordiamo che il prossimo pagamento per «${title}» scade il ${due}.`,
            ko: `「${title}」 참가비의 다음 납부 기한은 ${due}입니다.`,
            zh: `提醒您：“${title}”的下一笔付款将于 ${due} 到期。`,
          });
      const intro = [
        greetingLine(lang),
        '',
        lead,
        L(lang, { pl: `Do wpłaty: ${f(d.amount)}.`, en: `Amount due: ${f(d.amount)}.`, it: `Importo dovuto: ${f(d.amount)}.`, ko: `납부하실 금액: ${f(d.amount)}.`, zh: `应付金额：${f(d.amount)}。` }),
        L(lang, {
          pl: `Dotychczas wpłacono ${f(d.paid)} z ${f(d.total)}.`,
          en: `Paid so far: ${f(d.paid)} of ${f(d.total)}.`,
          it: `Pagato finora: ${f(d.paid)} su ${f(d.total)}.`,
          ko: `현재까지 납부액: ${f(d.total)} 중 ${f(d.paid)}.`,
          zh: `已付：${f(d.paid)}，总额 ${f(d.total)}。`,
        }),
        ...(d.account
          ? ['', L(lang, {
              pl: `Przelew: ${d.recipient ? `${String(d.recipient)}, ` : ''}rachunek ${String(d.account)}. W tytule podaj numer zgłoszenia: ${regNo}.`,
              en: `Bank transfer: ${d.recipient ? `${String(d.recipient)}, ` : ''}account ${String(d.account)}. Please put your registration number in the transfer title: ${regNo}.`,
              it: `Bonifico: ${d.recipient ? `${String(d.recipient)}, ` : ''}conto ${String(d.account)}. Indica nella causale il numero di iscrizione: ${regNo}.`,
              ko: `계좌 이체: ${d.recipient ? `${String(d.recipient)}, ` : ''}계좌 ${String(d.account)}. 이체 메모에 신청 번호를 적어 주세요: ${regNo}.`,
              zh: `银行转账：${d.recipient ? `${String(d.recipient)}，` : ''}账号 ${String(d.account)}。请在转账附言中填写报名编号：${regNo}。`,
            })]
          : ['', L(lang, { pl: `Numer zgłoszenia: ${regNo}`, en: `Registration number: ${regNo}`, it: `Numero di iscrizione: ${regNo}`, ko: `신청 번호: ${regNo}`, zh: `报名编号：${regNo}` })]),
        // Przelewy z zagranicy: SWIFT, bank, adres banku — poza wersją polską i tylko wypełnione.
        // Zgłoszenie w walucie obcej (osobny rachunek EUR / USD): komplet danych także po polsku.
        ...((lang !== 'pl' || d.foreignTransfer) && d.account
          ? [
              d.swift ? `SWIFT / BIC: ${String(d.swift)}` : '',
              d.bankName ? L(lang, { pl: `Bank: ${String(d.bankName)}`, en: `Bank: ${String(d.bankName)}`, it: `Banca: ${String(d.bankName)}`, ko: `은행: ${String(d.bankName)}`, zh: `银行：${String(d.bankName)}` }) : '',
              d.bankAddress ? L(lang, { pl: `Adres banku: ${String(d.bankAddress)}`, en: `Bank address: ${String(d.bankAddress)}`, it: `Indirizzo della banca: ${String(d.bankAddress)}`, ko: `은행 주소: ${String(d.bankAddress)}`, zh: `银行地址：${String(d.bankAddress)}` }) : '',
            ].filter(Boolean)
          : []),
        ...(d.operator
          ? [L(lang, {
              pl: `Podmiot obsługujący wydarzenie za zgodą Executive Council: ${String(d.operator)}`,
              en: `Event operator, with the consent of the Executive Council: ${String(d.operator)}`,
              it: `Operatore dell’evento, con il consenso dell’Executive Council: ${String(d.operator)}`,
              ko: `Executive Council의 동의를 받아 행사를 운영하는 주체: ${String(d.operator)}`,
              zh: `活动承办方（经 Executive Council 同意）：${String(d.operator)}`,
            })]
          : []),
        '',
      ];
      const outro = [
        L(lang, {
          pl: 'Jeśli wpłata została już wysłana, prosimy zignorować tę wiadomość — księgowanie może potrwać kilka dni.',
          en: 'If you have already sent the payment, please ignore this message — it can take a few days to be recorded.',
          it: 'Se hai già effettuato il pagamento, ignora questo messaggio — la registrazione può richiedere alcuni giorni.',
          ko: '이미 납부하셨다면 이 메일은 무시하셔도 됩니다. 입금 확인에는 며칠이 걸릴 수 있습니다.',
          zh: '如果您已付款，请忽略此邮件——入账可能需要几天时间。',
        }),
        '',
        ...signature(lang),
      ];
      const link = String(d.manageLink ?? '');
      // Płatność online (Tpay) — tylko gdy reguła kraj / język ją daje (ustala wołający: `payOnline`).
      const payOnline = !!d.payOnline && !!link;
      const { text, html } = buttonMail(
        payOnline
          ? [...intro.slice(0, -1), '', L(lang, {
              pl: `Możesz też zapłacić online (${onlineKinds(d.onlineProviders, 'pl')}) — wpłata zaksięguje się automatycznie:`,
              en: 'You can also pay online — the payment will be recorded automatically:',
              it: 'Puoi anche pagare online — il pagamento verrà registrato automaticamente:',
              ko: '온라인으로도 결제하실 수 있으며, 결제는 자동으로 확인됩니다:',
              zh: '您也可以在线付款——付款将自动入账：',
            }), '']
          : intro,
        link
          ? payOnline
            ? { label: L(lang, { pl: 'Zapłać online', en: 'Pay online', it: 'Paga online', ko: '온라인 결제', zh: '在线付款' }), href: `${link}#platnosci` }
            : { label: L(lang, { pl: 'Zobacz zgłoszenie', en: 'View registration', it: 'Vedi iscrizione', ko: '신청 내역 보기', zh: '查看报名' }), href: link }
          : null,
        outro,
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'PAYMENT_RECEIVED') {
      // „Otrzymaliśmy wpłatę” — po zaksięgowaniu płatności online (podpisane powiadomienie operatora).
      const lang = mailLangOf(payload.locale);
      const cur = String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD';
      const f = (n: unknown) => formatMoney(Number(n ?? 0), cur, lang);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const regNo = String(payload.registrationId ?? '');
      const remaining = Number(d.remaining ?? 0);
      const next = d.nextDue as { amount?: number; dueDate?: string } | null | undefined;
      const subject = L(lang, {
        pl: `Otrzymaliśmy wpłatę — ${title}`,
        en: `Payment received — ${title}`,
        it: `Pagamento ricevuto — ${title}`,
        ko: `납부 확인 — ${title}`,
        zh: `已收到付款 — ${title}`,
      });
      const intro = [
        greetingLine(lang),
        '',
        L(lang, {
          pl: `Otrzymaliśmy Twoją wpłatę ${f(d.amount)} za udział w wydarzeniu „${title}”. Dziękujemy!`,
          en: `We have received your payment of ${f(d.amount)} for "${title}". Thank you!`,
          it: `Abbiamo ricevuto il tuo pagamento di ${f(d.amount)} per «${title}». Grazie!`,
          ko: `「${title}」 참가비 ${f(d.amount)} 납부가 확인되었습니다. 감사합니다!`,
          zh: `我们已收到您为“${title}”支付的 ${f(d.amount)}。谢谢！`,
        }),
        L(lang, {
          pl: `Dotychczas wpłacono ${f(d.paid)} z ${f(d.total)}.`,
          en: `Paid so far: ${f(d.paid)} of ${f(d.total)}.`,
          it: `Pagato finora: ${f(d.paid)} su ${f(d.total)}.`,
          ko: `현재까지 납부액: ${f(d.total)} 중 ${f(d.paid)}.`,
          zh: `已付：${f(d.paid)}，总额 ${f(d.total)}。`,
        }),
        remaining > 0.005
          ? next?.dueDate && Number(next.amount) > 0
            ? L(lang, {
                pl: `Pozostało do zapłaty: ${f(remaining)}. Najbliższa wpłata: ${f(next.amount)} do ${mailDate(String(next.dueDate), lang)}.`,
                en: `Remaining: ${f(remaining)}. Next payment: ${f(next.amount)} by ${mailDate(String(next.dueDate), lang)}.`,
                it: `Resta da pagare: ${f(remaining)}. Prossimo pagamento: ${f(next.amount)} entro il ${mailDate(String(next.dueDate), lang)}.`,
                ko: `남은 금액: ${f(remaining)}. 다음 납부: ${mailDate(String(next.dueDate), lang)}까지 ${f(next.amount)}.`,
                zh: `待付金额：${f(remaining)}。下一笔付款：${mailDate(String(next.dueDate), lang)}前支付 ${f(next.amount)}。`,
              })
            : L(lang, { pl: `Pozostało do zapłaty: ${f(remaining)}.`, en: `Remaining: ${f(remaining)}.`, it: `Resta da pagare: ${f(remaining)}.`, ko: `남은 금액: ${f(remaining)}.`, zh: `待付金额：${f(remaining)}。` })
          : L(lang, {
              pl: 'Zgłoszenie jest opłacone w całości.',
              en: 'Your registration is now paid in full.',
              it: 'La tua iscrizione è ora pagata per intero.',
              ko: '참가비가 전액 납부되었습니다.',
              zh: '您的报名费用已全部付清。',
            }),
        '',
        L(lang, { pl: `Numer zgłoszenia: ${regNo}`, en: `Registration number: ${regNo}`, it: `Numero di iscrizione: ${regNo}`, ko: `신청 번호: ${regNo}`, zh: `报名编号：${regNo}` }),
        ...(d.transactionTitle
          ? [L(lang, {
              pl: `Numer transakcji: ${String(d.transactionTitle)}`,
              en: `Transaction number: ${String(d.transactionTitle)}`,
              it: `Numero della transazione: ${String(d.transactionTitle)}`,
              ko: `거래 번호: ${String(d.transactionTitle)}`,
              zh: `交易编号：${String(d.transactionTitle)}`,
            })]
          : []),
        '',
      ];
      const link = String(d.manageLink ?? '');
      const { text, html } = buttonMail(
        intro,
        link ? { label: L(lang, { pl: 'Zobacz zgłoszenie', en: 'View registration', it: 'Vedi iscrizione', ko: '신청 내역 보기', zh: '查看报名' }), href: link } : null,
        signature(lang),
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'PAYMENT_REFUNDED') {
      // „Zwróciliśmy wpłatę” — po zwrocie wpłaty online zleconym w panelu i przyjętym przez operatora.
      const lang = mailLangOf(payload.locale);
      const cur = String(d.currency ?? 'PLN') as 'PLN' | 'EUR' | 'USD';
      const f = (n: unknown) => formatMoney(Number(n ?? 0), cur, lang);
      const title = String(d.eventTitle ?? L(lang, { pl: 'wydarzenie', en: 'the event', it: "l'evento", ko: '행사', zh: '活动' }));
      const regNo = String(payload.registrationId ?? '');
      const remaining = Number(d.remaining ?? 0);
      const subject = L(lang, {
        pl: `Zwróciliśmy wpłatę — ${title}`,
        en: `Payment refunded — ${title}`,
        it: `Pagamento rimborsato — ${title}`,
        ko: `환불 안내 — ${title}`,
        zh: `已退款 — ${title}`,
      });
      const intro = [
        greetingLine(lang),
        '',
        L(lang, {
          pl: `Zwróciliśmy ${f(d.amount)} z Twojej wpłaty za udział w wydarzeniu „${title}”. Pieniądze wrócą tą samą drogą, którą zapłacono; zwykle trwa to kilka dni roboczych.`,
          en: `We have refunded ${f(d.amount)} of your payment for "${title}". The money will be returned the same way it was paid; this usually takes a few business days.`,
          it: `Abbiamo rimborsato ${f(d.amount)} del tuo pagamento per «${title}». Il denaro verrà restituito con lo stesso metodo usato per il pagamento; di solito occorrono alcuni giorni lavorativi.`,
          ko: `「${title}」 참가비 중 ${f(d.amount)}을(를) 환불해 드렸습니다. 환불금은 결제하신 수단으로 반환되며, 보통 영업일 기준 며칠이 걸립니다.`,
          zh: `我们已退还您为“${title}”支付的款项中的 ${f(d.amount)}。款项将按原支付方式退回，通常需要几个工作日。`,
        }),
        L(lang, {
          pl: `Po zwrocie wpłacono ${f(d.paid)} z ${f(d.total)}.`,
          en: `Paid after the refund: ${f(d.paid)} of ${f(d.total)}.`,
          it: `Pagato dopo il rimborso: ${f(d.paid)} su ${f(d.total)}.`,
          ko: `환불 후 납부액: ${f(d.total)} 중 ${f(d.paid)}.`,
          zh: `退款后已付：${f(d.paid)}，总额 ${f(d.total)}。`,
        }),
        ...(remaining > 0.005
          ? [L(lang, { pl: `Pozostało do zapłaty: ${f(remaining)}.`, en: `Remaining: ${f(remaining)}.`, it: `Resta da pagare: ${f(remaining)}.`, ko: `남은 금액: ${f(remaining)}.`, zh: `待付金额：${f(remaining)}。` })]
          : []),
        '',
        L(lang, { pl: `Numer zgłoszenia: ${regNo}`, en: `Registration number: ${regNo}`, it: `Numero di iscrizione: ${regNo}`, ko: `신청 번호: ${regNo}`, zh: `报名编号：${regNo}` }),
        ...(d.transactionTitle
          ? [L(lang, {
              pl: `Numer transakcji: ${String(d.transactionTitle)}`,
              en: `Transaction number: ${String(d.transactionTitle)}`,
              it: `Numero della transazione: ${String(d.transactionTitle)}`,
              ko: `거래 번호: ${String(d.transactionTitle)}`,
              zh: `交易编号：${String(d.transactionTitle)}`,
            })]
          : []),
        '',
      ];
      const link = String(d.manageLink ?? '');
      const { text, html } = buttonMail(
        intro,
        link ? { label: L(lang, { pl: 'Zobacz zgłoszenie', en: 'View registration', it: 'Vedi iscrizione', ko: '신청 내역 보기', zh: '查看报名' }), href: link } : null,
        signature(lang),
        lang,
      );
      return { subject, text, html };
    }

    if (payload.type === 'ONLINE_PAYMENT_ALERT') {
      // Do organizatora: zdarzenie płatności online wymagające uwagi (rozbieżność kwoty, zwrot, nieznana transakcja…).
      // `provider` wskazuje operatora; brak pola = Tpay (alerty sprzed Stripe i ścieżka Tpay bez zmian).
      const op = String(d.provider ?? 'tpay') === 'stripe' ? 'Stripe' : 'Tpay';
      const reasons: Record<string, string> = {
        AMOUNT_MISMATCH: 'Wpłacona kwota różni się od kwoty, na którą utworzono płatność. Zaksięgowaliśmy faktyczny wpływ.',
        CANCELLED_REGISTRATION: 'Wpłata przyszła do zgłoszenia, które jest anulowane. Wpłata została zaksięgowana — zdecyduj o zwrocie albo przywróceniu zgłoszenia.',
        UNKNOWN_CRC: 'Przyszło poprawnie podpisane powiadomienie o transakcji, której nie ma w systemie. NIE została zaksięgowana.',
        CURRENCY: op === 'Stripe'
          ? 'Płatność przyszła w walucie innej niż ta, w której ją utworzyliśmy. Wpłata NIE została zaksięgowana automatycznie.'
          : 'Powiadomienie w walucie innej niż PLN. Wpłata NIE została zaksięgowana automatycznie.',
        BAD_AMOUNT: 'Powiadomienie bez poprawnej kwoty wpłaty. Wpłata NIE została zaksięgowana automatycznie.',
        REFUND: `${op} zgłosił pełny zwrot transakcji. Wpłata została oznaczona jako zwrócona; status zgłoszenia NIE został zmieniony.`,
        REFUND_UNMATCHED: op === 'Stripe'
          ? 'Stripe zgłosił zwrot, którego nie da się dopasować do zwrotów w systemie (inna suma zwrotów, zwrot oznaczony wcześniej jako niewykonany albo brak zaksięgowanej wpłaty). Niczego nie zmieniliśmy — porównaj zwroty w panelu ▸ Płatności i w panelu Stripe.'
          : 'Tpay zgłosił zwrot transakcji, dla której nie mamy zaksięgowanej wpłaty. Sprawdź w panelu Tpay.',
        REFUND_UNCERTAIN: op === 'Stripe'
          ? 'Zwrot zlecony w panelu NIE został potwierdzony przez Stripe (przekroczony czas albo błąd połączenia). Nie wiadomo, czy się wykonał. System NIE ponowił zlecenia i NIE pomniejszył wpłat. Zwykle rozstrzygnie to samo zdarzenie Stripe w ciągu kilku minut; można też w panelu ▸ Płatności kliknąć „Sprawdź w Stripe”. Do tego czasu kolejne zwroty tej wpłaty są zablokowane.'
          : 'Zwrot zlecony w panelu NIE został potwierdzony przez Tpay (przekroczony czas albo błąd połączenia). Nie wiadomo, czy się wykonał. System NIE ponowił zlecenia i NIE pomniejszył wpłat. Sprawdź transakcję w panelu Tpay, a potem w panelu ▸ Płatności oznacz zwrot jako wykonany albo niewykonany — do tego czasu kolejne zwroty tej wpłaty są zablokowane.',
        REFUND_BOOKING_FAILED: `${op} PRZYJĄŁ zwrot zlecony w panelu, ale nie udało się go zapisać w systemie. NIE zlecaj go ponownie. W panelu ▸ Płatności oznacz zwrot jako wykonany.`,
        OVERPAID: `Po tej wpłacie suma wpłat przekracza kwotę zgłoszenia (np. dwie opłacone próby). Rozważ zwrot nadpłaty z panelu ${op === 'Stripe' ? '▸ Płatności (przycisk „Zwróć”)' : 'Tpay'}.`,
        // ── Stripe ──
        UNKNOWN_ATTEMPT: 'Przyszło poprawnie podpisane zdarzenie Stripe o płatności z naszym identyfikatorem, której nie ma w systemie. NIE została zaksięgowana.',
        SESSION_MISMATCH: 'Zdarzenie Stripe wskazuje naszą próbę płatności, ale inną sesję niż ta, którą dla niej utworzyliśmy. Wpłata NIE została zaksięgowana automatycznie — sprawdź płatność w panelu Stripe.',
        CURRENCY_CHANGED: 'Wpłata kartą przyszła w walucie innej niż OBECNA waluta zgłoszenia (waluta zgłoszenia została zmieniona po utworzeniu płatności). Wpłata jest zaksięgowana, ale NIE liczy się do „Wpłacono”. Zalecenie: zwróć ją w panelu ▸ Płatności i poproś gościa o wpłatę w walucie zgłoszenia.',
        REFUND_IN_STRIPE: 'W panelu Stripe zlecono zwrot tej wpłaty. Zwrot został zaksięgowany w systemie („Wpłacono” pomniejszone); status zgłoszenia NIE został zmieniony. Gość NIE dostał od nas maila o zwrocie — zdecyduj, czy go powiadomić.',
        REFUND_FAILED: 'Stripe zgłosił, że zwrot tej wpłaty się NIE wykonał (albo został anulowany). Pieniądze NIE wróciły do gościa. Księgowanie zwrotu zostało cofnięte — wpłata znów liczy się do „Wpłacono”. Trzeba zwrócić pieniądze inaczej (ponowny zwrot z panelu albo przelew).',
        DISPUTE_OPENED: 'Bank gościa otworzył SPÓR (chargeback) dla tej wpłaty. Stripe pobrał sporną kwotę z salda. Odpowiedz w panelu Stripe ▸ Disputes w terminie podanym przez Stripe (zwykle 7–21 dni). W trakcie sporu nie można zlecić zwrotu. „Wpłacono” i status zgłoszenia NIE zostały zmienione.',
        DISPUTE_WON: 'Spór (chargeback) dla tej wpłaty został WYGRANY — środki wracają na saldo Stripe. Nic więcej nie trzeba robić.',
        DISPUTE_LOST: 'Spór (chargeback) dla tej wpłaty został PRZEGRANY — pieniądze wróciły do gościa. System NIE zmienił „Wpłacono” ani statusu zgłoszenia: rozlicz to ręcznie (np. anuluj zgłoszenie albo poproś o ponowną wpłatę).',
        DISPUTE_CLOSED: 'Spór (chargeback) dla tej wpłaty został zamknięty. Sprawdź wynik w panelu Stripe ▸ Disputes.',
        LIVEMODE_MISMATCH: 'Stripe: tryb (testowy / produkcyjny) klucza albo zdarzenia nie zgadza się ze zmienną STRIPE_ENV. Niczego nie zaksięgowano, a płatność kartą może być niedostępna dla gości. Sprawdź STRIPE_ENV, STRIPE_SECRET_KEY i STRIPE_WEBHOOK_SECRET na Renderze (Ustawienia ▸ Płatności online pokazują stan).',
        FEE_MISSING: 'Dla tej wpłaty kartą od ponad 48 godzin nie udało się pobrać prowizji i kwoty netto ze Stripe. Wpłata jest zaksięgowana poprawnie; brakuje tylko danych do raportu. Sprawdź uprawnienia klucza (Balance transactions: Read) i kliknij „Odśwież prowizję” w panelu ▸ Płatności.',
      };
      const reason = String(d.reason ?? '');
      const regNo = String(payload.registrationId ?? '');
      const subject = `Płatność online wymaga uwagi${op === 'Stripe' ? ' (Stripe)' : ''}${d.transactionTitle ? ` — ${String(d.transactionTitle)}` : ''}`;
      const amountLine = (label: string, v: unknown) => (v === undefined || v === null || v === '' ? '' : `${label}: ${money(v, d.currency)}`);
      const intro = [
        'Dzień dobry,',
        '',
        reasons[reason] ?? `Zdarzenie płatności online: ${reason}.`,
        '',
        d.eventTitle ? `Wydarzenie: ${String(d.eventTitle)}` : '',
        regNo ? `Zgłoszenie: ${regNo}${d.guestName ? ` (${String(d.guestName)})` : ''}` : '',
        d.transactionTitle ? `${op === 'Stripe' ? 'Płatność Stripe' : 'Transakcja Tpay'}: ${String(d.transactionTitle)}` : '',
        amountLine('Kwota wpłacona', d.paidAmount),
        amountLine('Kwota oczekiwana', d.expectedAmount),
        amountLine('Kwota zwrotu', d.refundAmount),
        amountLine('Kwota sporna', d.disputeAmount),
        d.testMode ? 'Uwaga: transakcja w trybie testowym (sandbox).' : '',
        '',
        `Szczegóły: panel ▸ Płatności oraz panel ${op}.`,
      ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''));
      const { text, html } = buttonMail(intro, null, []);
      return { subject, text, html };
    }

    if (payload.type === 'SPOT_WAITLIST_JOINED' || payload.type === 'SPOT_WAITLIST_INVITE' || payload.type === 'SPOT_WAITLIST_PRIORITY') {
      // „Lista oczekujących (komplet miejsc)” — twardy limit miejsc. Temat i treść (5 języków) składa
      // `spotJoinedMail` / `spotInviteMail` / `spotPriorityMail` (okno pierwszeństwa listy: „zwolniły się miejsca”,
      // do wszystkich czekających naraz) w shared/src/capacity.ts; tu tylko wspólny układ z przyciskiem.
      const m = (d.mail ?? {}) as { subject?: string; intro?: string[]; button?: { label: string; href: string } | null; outro?: string[] };
      const { text, html } = buttonMail(m.intro ?? [], m.button ?? null, m.outro ?? [], mailLangOf(payload.locale));
      return { subject: String(m.subject ?? 'ICPE Mission'), text, html };
    }

    if (payload.type === 'PAYMENT_REMINDER') {
      const subject = `Przypomnienie o płatności — ${String(d.transferTitle ?? '')}`;
      const text = `Dzień dobry,\n\nPrzypominamy o płatności na kwotę ${money(d.amount, d.currency ?? 'PLN')} (tytuł: ${String(
        d.transferTitle ?? '',
      )}).\n\nSzczęść Boże,\nICPE Mission Polska`;
      return { subject, text, html: `<p>${text.replace(/\n/g, '<br/>')}</p>` };
    }

    if (payload.type === 'TRANSLATION_ROUND_READY') {
      // Tłumacz oddał turę poprawek (panel ▸ Ustawienia ▸ Tłumaczenia). Temat i treść składa TranslationsService; tylko do organizatora.
      const subject = String(d.subject ?? 'Tłumaczenia: tura gotowa do wdrożenia');
      const text = String(d.text ?? '');
      return { subject, text, html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${esc(text)}</div>` };
    }

    const subject = `Powiadomienie — ICPE Mission`;
    return { subject, text: JSON.stringify(d), html: `<pre>${JSON.stringify(d, null, 2)}</pre>` };
  }

  /**
   * Wysyła (albo tylko loguje) maila. Zwraca końcowy status, żeby wołający mógł pokazać
   * adminowi, czy mail faktycznie wyszedł — błąd dostawcy jest łapany tutaj.
   * `LOGGED` = brak skonfigurowanego dostawcy, czyli mail NIE poszedł do nikogo.
   */
  async sendMail(payload: MailPayload): Promise<'SENT' | 'FAILED' | 'LOGGED'> {
    return (await this.sendMailDetailed(payload)).status;
  }

  /** Jak `sendMail`, ale z treścią błędu — używane przez „Wyślij test" w Ustawieniach. */
  async sendMailDetailed(payload: MailPayload): Promise<MailResult> {
    const notification = await this.prisma.notification.create({
      data: {
        type: payload.type,
        channel: 'email',
        to: payload.to,
        locale: payload.locale,
        status: 'QUEUED',
        provider: this.mailMode,
        payload: payload.data as object,
        registrationId: payload.registrationId,
      } as never,
    });
    const mark = (data: Record<string, unknown>) =>
      this.prisma.notification
        .update({ where: { id: notification.id }, data: data as never })
        .catch((e: Error) => this.logger.error(`Notification update failed: ${e.message}`));

    if (this.mailMode === 'log') {
      // Brak dostawcy: maile tylko w logach Render — NIC nie wychodzi na zewnątrz.
      this.logger.log(`[log] ${payload.type} → ${payload.to}`);
      await mark({ status: 'LOGGED' });
      return { status: 'LOGGED' };
    }

    try {
      const { subject, text, html } = this.buildEmail(payload);
      let providerId: string | null = null;
      if (this.mailMode === 'resend') {
        providerId = await this.sendViaResend({ to: payload.to, subject, text, html, from: payload.from, replyTo: payload.replyTo });
      } else {
        const transporter = await this.getTransporter();
        const info = await transporter.sendMail({
          from: payload.from || this.fromAddress(),
          to: payload.to,
          replyTo: payload.replyTo || this.replyTo(),
          subject,
          text,
          html,
        });
        providerId = (info?.messageId as string) ?? null;
      }
      await mark({ status: 'SENT', providerId });
      return { status: 'SENT' };
    } catch (e) {
      const error = (e as Error).name === 'AbortError' ? 'Przekroczony czas odpowiedzi dostawcy' : (e as Error).message;
      this.logger.error(`${this.mailMode} send failed (${payload.type} → ${payload.to}): ${error}`);
      await mark({ status: 'FAILED', error: error.slice(0, 500) });
      return { status: 'FAILED', error };
    }
  }

  /** Stan konfiguracji poczty — sekcja „E-mail" w Ustawieniach panelu (bez sekretów). */
  status() {
    const key = (this.config.get<string>('RESEND_API_KEY') ?? '').trim();
    return {
      provider: this.mailMode,
      from: this.fromAddress(),
      replyTo: this.replyTo() ?? null,
      resendKeySet: !!key,
      // Ostatnie 4 znaki pomagają sprawdzić, który klucz jest wpięty, bez ujawniania go.
      resendKeyHint: key ? `…${key.slice(-4)}` : null,
      smtpHost: this.mailMode === 'smtp' ? this.config.get<string>('SMTP_HOST') ?? null : null,
      mailModeEnv: (this.config.get<string>('MAIL_MODE') ?? '').trim() || null,
    };
  }

  /** Dziennik ostatnich maili (najnowsze pierwsze). */
  async log(limit = 30) {
    const rows = await this.prisma.notification.findMany({
      where: { channel: 'email' },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return (rows as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      type: r.type as string,
      to: r.to as string,
      status: r.status as string,
      provider: (r.provider as string | null) ?? null,
      error: (r.error as string | null) ?? null,
      createdAt: (r.createdAt as Date).toISOString(),
    }));
  }

  /** Mail testowy z panelu. */
  async sendTest(to: string): Promise<MailResult & { provider: MailProvider }> {
    const res = await this.sendMailDetailed({
      to,
      type: 'TEST',
      locale: 'pl',
      data: { provider: this.mailMode, sentAt: new Date().toISOString() },
    });
    return { ...res, provider: this.mailMode };
  }

  async sendConfirmation(opts: {
    to: string; locale: string; registrationId: string;
    eventTitle: string; startsAt: Date; totalPrice: number; currency: string;
    paymentMethod: string; editToken: string;
    /** Link do strony „Zaproś gościa" — tylko gdy event ma włączoną tę ścieżkę. */
    guestInviteLink?: string;
    /** Podsumowanie noclegu (gdy event oferuje noclegi). */
    accommodation?: MailAccommodation;
    /** Link do strony zgłoszenia (zmiana / domówienie noclegu). */
    manageLink?: string;
    /** % zaliczki u lidera (metoda LEADER_DEPOSIT); domyślnie 50. */
    leaderDepositPct?: number;
    /** Dobrowolna darowizna gościa (już wliczona w totalPrice) — mail za nią dziękuje. */
    donation?: number;
    /** Zamówione „dodatki z limitem” (nazwa w języku maila + liczba sztuk). */
    addons?: Array<{ name: string; qty: number }>;
    /** „Deklaracje udziału” (np. ewangelizacja po rekolekcjach): etykieta w języku maila + kto zadeklarował. */
    declarations?: Array<{ label: string; names: string[] }>;
    /** Link do strony zgłoszenia, na której gość zmienia deklaracje — tylko gdy event ma włączoną deklarację. */
    declarationsLink?: string;
    /** Harmonogram wpłat zgłoszenia (gdy event ma plan rat). */
    schedule?: Array<{ label?: string; dueDate: string; amount: number; atRegistration?: boolean }>;
    /** Link do strony zgłoszenia `/z/:token` (stan i wpłaty) — w każdym potwierdzeniu. */
    statusLink?: string;
    /** Zgłoszenie może zapłacić online (reguła kraj / język daje Tpay, event ma ONLINE, PLN). */
    payOnline?: boolean;
    /** dostawcy płatności online dla tego zgłoszenia (['tpay'], ['tpay','stripe'], ['stripe']) — treść zdania o płatności */
    onlineProviders?: string[];
  }) {
    await this.sendMail({
      to: opts.to,
      type: 'CONFIRMATION',
      locale: opts.locale,
      registrationId: opts.registrationId,
      data: opts,
    });
  }

  /** Gość zmienił nocleg: mail do gościa + kopia do organizatora (MAIL_REPLY_TO, gdy ustawiony). */
  async sendAccommodationChanged(opts: {
    to: string; locale: string; registrationId: string; eventTitle: string;
    totalPrice: number; oldTotal: number; currency: string; paymentMethod: string;
    accommodation: MailAccommodation; before: MailAccommodation; manageLink: string;
    guestName: string; leaderDepositPct?: number;
  }) {
    await this.sendMail({ to: opts.to, type: 'ACCOMMODATION_CHANGED', locale: opts.locale, registrationId: opts.registrationId, data: opts });
    const admin = this.replyTo();
    if (admin) {
      await this.sendMail({
        to: admin,
        type: 'ACCOMMODATION_CHANGED_ADMIN',
        locale: 'pl',
        registrationId: opts.registrationId,
        data: { ...opts, guestEmail: opts.to, eventTitle: opts.eventTitle },
      });
    }
  }

  /** Przypomnienie o racie przed terminem / ponaglenie po terminie (harmonogram wpłat eventu). */
  async sendInstallmentReminder(opts: {
    kind: 'PAYMENT_DUE_SOON' | 'PAYMENT_OVERDUE';
    to: string; locale: string; registrationId: string;
    /** identyfikator raty — po nim sprawdzamy, czy przypomnienie już poszło */
    installmentId: string; label?: string; dueDate: string;
    amount: number; paid: number; total: number; currency: string;
    eventTitle: unknown; manageLink?: string; recipient?: string; account?: string;
    swift?: string; bankName?: string; bankAddress?: string; operator?: string;
    /** zgłoszenie w walucie obcej (rachunek tej waluty) — SWIFT / bank / adres banku pokazujemy także po polsku */
    foreignTransfer?: boolean;
    /** przycisk „Zapłać online” (reguła kraj / język daje Tpay i tryb `tpay`) */
    payOnline?: boolean;
    /** dostawcy płatności online dla tego zgłoszenia (['tpay'], ['tpay','stripe'], ['stripe']) — treść zdania o płatności */
    onlineProviders?: string[];
  }) {
    const { kind, eventTitle, ...data } = opts;
    const lang = mailLangOf(opts.locale);
    const t = eventTitle && typeof eventTitle === 'object'
      ? ((eventTitle as Record<string, string>)[lang] ?? (eventTitle as Record<string, string>).pl ?? (eventTitle as Record<string, string>).en ?? Object.values(eventTitle as Record<string, string>)[0])
      : eventTitle;
    return this.sendMail({ to: opts.to, type: kind, locale: opts.locale, registrationId: opts.registrationId, data: { ...data, eventTitle: t ? String(t) : undefined } });
  }

  /** „Otrzymaliśmy wpłatę” — po zaksięgowaniu płatności online. */
  async sendPaymentReceived(opts: {
    to: string; locale: string; registrationId: string; eventTitle?: string;
    amount: number; paid: number; total: number; remaining: number; currency: string;
    nextDue?: { amount: number; dueDate: string } | null;
    transactionTitle?: string; manageLink?: string;
  }) {
    return this.sendMail({ to: opts.to, type: 'PAYMENT_RECEIVED', locale: opts.locale, registrationId: opts.registrationId, data: opts });
  }

  /** „Zwróciliśmy wpłatę” — po zwrocie wpłaty online zleconym w panelu. */
  async sendPaymentRefunded(opts: {
    to: string; locale: string; registrationId: string; eventTitle?: string;
    amount: number; paid: number; total: number; remaining: number; currency: string;
    transactionTitle?: string; manageLink?: string;
  }) {
    return this.sendMail({ to: opts.to, type: 'PAYMENT_REFUNDED', locale: opts.locale, registrationId: opts.registrationId, data: opts });
  }

  /**
   * Powiadomienie organizatora o zdarzeniu płatności online wymagającym uwagi. Idzie na `MAIL_REPLY_TO`;
   * gdy adres nie jest ustawiony, zostaje tylko wpis w logach. W danych NIE MA e-maila płatnika.
   */
  async sendOnlinePaymentAlert(opts: {
    reason: string; registrationId?: string; eventTitle?: string; guestName?: string;
    transactionTitle?: string; paidAmount?: number; expectedAmount?: number; refundAmount?: number; currency?: string; testMode?: boolean;
    /** operator: 'tpay' (domyślnie, gdy brak) | 'stripe' — nazwa w temacie i treści */
    provider?: string;
    /** kwota sporu (chargeback) */
    disputeAmount?: number;
  }): Promise<void> {
    const admin = this.replyTo();
    if (!admin) {
      this.logger.warn(`Płatność online wymaga uwagi (${opts.reason}), ale MAIL_REPLY_TO nie jest ustawiony — brak adresu organizatora.`);
      return;
    }
    await this.sendMail({ to: admin, type: 'ONLINE_PAYMENT_ALERT', locale: 'pl', registrationId: opts.registrationId, data: opts });
  }

  async sendPaymentReminder(opts: { to: string; locale: string; registrationId: string; amount: number; transferTitle: string }) {
    await this.sendMail({
      to: opts.to,
      type: 'PAYMENT_REMINDER',
      locale: opts.locale,
      registrationId: opts.registrationId,
      data: opts,
    });
  }
}
