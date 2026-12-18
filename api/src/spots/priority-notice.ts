import { Logger } from '@nestjs/common';
import { publicAppUrl } from '../invitations/guest-invite-config';
import { spotEntryOnList, spotMailLang, spotPriorityMail, type SpotLang } from '../shared';
import { hasHardCapacity, instanceCapacityState, type PriorityNotice } from './capacity-guard';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Minimalny kształt serwisu poczty (`NotificationsService.sendMail`). */
export interface PriorityMailer {
  sendMail(payload: { to: string; type: string; locale: string; data: Record<string, unknown> }): Promise<string>;
}

const logger = new Logger('SpotPriority');

/** Tytuł eventu w języku maila; brak → EN, potem PL. */
export function spotTitleIn(title: unknown, lang: SpotLang): string {
  if (typeof title === 'string') return title;
  const m = (title ?? {}) as Record<string, string>;
  const order = lang === 'pl' ? ['pl', 'en'] : [lang, 'en', 'pl'];
  for (const k of order) if (typeof m[k] === 'string' && m[k].trim()) return m[k];
  return Object.values(m).find((v) => typeof v === 'string' && v.trim()) ?? 'Event';
}

/** „18 stycznia 2027, 10:00” w czasie polskim, w języku gościa (dopisek „czas polski” jest w treści maila). */
export function spotUntilText(d: Date, lang: SpotLang): string {
  const loc = { pl: 'pl-PL', en: 'en-GB', it: 'it-IT', ko: 'ko-KR', zh: 'zh-CN' }[lang];
  return d.toLocaleString(loc, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Warsaw' });
}

/** Osobisty link wpisu: /r/<slug>?wl=<token> (+ `&go=1` — od razu formularz, `&leave=1` — wypisanie się). */
export function spotEntryLink(slug: string, token: string, extra = ''): string {
  return `${publicAppUrl()}/r/${encodeURIComponent(slug)}?wl=${encodeURIComponent(token)}${extra}`;
}

/**
 * Wysyłka maili „zwolniły się miejsca” (okno pierwszeństwa listy) — wołana PO zatwierdzeniu transakcji, która okno
 * otworzyła (`openPriorityAfterRelease` / `withSpotRelease`). Adresaci są już oznaczeni w bazie, więc powtórne
 * wywołanie z tym samym `notice` nie jest potrzebne ani groźne dla limitu.
 *
 * Sekwencyjnie; błąd jednego maila jest logowany, zapisywany przy wpisie (`mailStatus: FAILED`) i NIE przerywa
 * pozostałych ani nie cofa operacji, która zwolniła miejsce. Nigdy nie rzuca.
 */
export async function sendPriorityNotice(db: Db, mail: PriorityMailer, notice: PriorityNotice | null | undefined): Promise<{ sent: number; failed: number; skipped: number }> {
  const out = { sent: 0, failed: 0, skipped: 0 };
  if (!notice || !notice.entryIds.length) return out;
  try {
    const inst = (await db.eventInstance.findUnique({
      where: { id: notice.instanceId },
      select: { id: true, capacity: true, hardCapacity: true, title: true, series: { select: { page: { select: { slug: true } } } } },
    })) as { id: string; capacity: number | null; hardCapacity?: boolean | null; title: unknown; series?: { page?: { slug?: string | null } | null } | null } | null;
    const slug = inst?.series?.page?.slug;
    if (!inst || !slug || !hasHardCapacity(inst)) {
      logger.warn(`Okno pierwszeństwa ${notice.instanceId}: brak strony zapisów albo twardego limitu — maile pominięte (${notice.entryIds.length}).`);
      out.skipped = notice.entryIds.length;
      return out;
    }
    const entries = (await db.spotWaitlistEntry.findMany({
      where: { id: { in: notice.entryIds } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true, firstName: true, locale: true, token: true, status: true, inviteExpiresAt: true, adults: true, children: true },
    })) as Array<{ id: string; email: string; firstName: string; locale: string; token: string; status: string; inviteExpiresAt: Date | null; adults: number; children: number }>;
    for (const e of entries) {
      try {
        const now = Date.now();
        // Wpis mógł w międzyczasie zniknąć z listy (rejestracja, wypisanie się) — wtedy bez maila.
        if (!spotEntryOnList(e, now)) { out.skipped += 1; continue; }
        // Liczba wolnych miejsc w chwili wysyłki TEGO maila; gdy pula już się wyczerpała, dalsze maile nie mają sensu.
        const state = await instanceCapacityState(db, inst, { now });
        const places = state.free ?? 0;
        if (places <= 0 || notice.until.getTime() <= now) { out.skipped += 1; continue; }
        const lang = spotMailLang(e.locale);
        let status: string;
        try {
          status = await mail.sendMail({
            to: e.email,
            type: 'SPOT_WAITLIST_PRIORITY',
            locale: e.locale,
            data: {
              mail: spotPriorityMail(lang, {
                firstName: e.firstName, eventTitle: spotTitleIn(inst.title, lang), adults: e.adults, children: e.children,
                places, until: spotUntilText(notice.until, lang),
                link: spotEntryLink(slug, e.token, '&go=1'), leaveLink: spotEntryLink(slug, e.token, '&leave=1'),
              }),
            },
          });
        } catch (err) {
          logger.warn(`Mail (okno pierwszeństwa) ${e.id}: ${(err as Error).message}`);
          status = 'FAILED';
        }
        if (status === 'FAILED') out.failed += 1; else out.sent += 1;
        await db.spotWaitlistEntry.update({ where: { id: e.id }, data: { mailStatus: status } }).catch(() => undefined);
      } catch (err) {
        out.failed += 1;
        logger.warn(`Okno pierwszeństwa, wpis ${e.id}: ${(err as Error).message}`);
      }
    }
    logger.log(`Okno pierwszeństwa listy ${notice.instanceId} (${notice.kind === 'open' ? 'nowe' : 'trwające'}, do ${notice.until.toISOString()}): wysłano ${out.sent}, błędów ${out.failed}, pominięto ${out.skipped}.`);
  } catch (err) {
    logger.warn(`Okno pierwszeństwa ${notice.instanceId}: wysyłka przerwana — ${(err as Error).message}`);
  }
  return out;
}

/** Wysyłka w tle (bez czekania na nią w żądaniu); nigdy nie rzuca. */
export function sendPriorityNoticeLater(db: Db, mail: PriorityMailer, notice: PriorityNotice | null | undefined): void {
  if (!notice || !notice.entryIds.length) return;
  void sendPriorityNotice(db, mail, notice).catch(() => undefined);
}
