/**
 * PUNKT ZACZEPIENIA „wygaś próby online” — czysty helper (bez Nest, bez importu PaymentsModule), wołany
 * PRZED zmianą waluty zgłoszenia i przy anulowaniu zgłoszenia z serwisów spoza modułu płatności.
 *
 * Dlaczego: sesja Stripe jest utworzona w walucie i na kwotę z chwili utworzenia i nie da się jej zmienić.
 * Otwarte próby zgłoszenia dostają status EXPIRED; sesje Stripe są dodatkowo wygaszane u operatora
 * (`POST /v1/checkout/sessions/{id}/expire`). Tpay nie ma czym anulować — zmienia się tylko status.
 * Błąd wygaszenia NIE blokuje operacji: wraca jako ostrzeżenie (gdyby wpłata mimo to przyszła, zostanie
 * zaksięgowana ze znacznikiem i alertem — `bookStripeSession`).
 */
import { stripeConfig } from './stripe-config';
import { StripeService } from './stripe.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface ExpireAttemptsResult {
  /** ile prób oznaczono jako EXPIRED */
  expired: number;
  /** ostrzeżenia dla admina (po polsku); puste = wszystko wygaszone */
  warnings: string[];
}

export async function expireOpenOnlineAttempts(db: Db, registrationId: string, stripe: StripeService = new StripeService()): Promise<ExpireAttemptsResult> {
  const out: ExpireAttemptsResult = { expired: 0, warnings: [] };
  const open = (await db.onlinePayment.findMany({
    where: { registrationId, status: { in: ['CREATED', 'PENDING'] } },
    select: { id: true, provider: true, externalId: true },
  })) as Array<{ id: string; provider: string; externalId: string | null }>;
  if (open.length === 0) return out;
  let stripeFailed = 0;
  for (const a of open) {
    if (a.provider !== 'stripe' || !a.externalId) continue;
    if (!stripeConfig().ready) {
      stripeFailed += 1;
      continue;
    }
    try {
      await stripe.expireSession(a.externalId);
    } catch {
      // Sesja mogła już wygasnąć albo zostać właśnie opłacona — nie blokujemy operacji.
      stripeFailed += 1;
    }
  }
  const res = (await db.onlinePayment.updateMany({
    where: { id: { in: open.map((a) => a.id) }, status: { in: ['CREATED', 'PENDING'] } },
    data: { status: 'EXPIRED' },
  })) as { count: number };
  out.expired = res.count;
  if (stripeFailed > 0) {
    out.warnings.push(
      `Nie udało się wygasić ${stripeFailed === 1 ? 'otwartej strony płatności kartą' : `${stripeFailed} otwartych stron płatności kartą`} w Stripe (mogła już wygasnąć albo właśnie zostać opłacona). Jeśli wpłata mimo to przyjdzie, zostanie zaksięgowana, a organizator dostanie powiadomienie.`,
    );
  }
  return out;
}
