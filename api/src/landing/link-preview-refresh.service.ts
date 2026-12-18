import { Injectable, Logger } from '@nestjs/common';

export interface LinkPreviewRefreshStatus {
  /** czy na serwerze ustawiono `FRONTEND_DEPLOY_HOOK_URL` (sam adres nigdy nie wychodzi poza serwer) */
  configured: boolean;
  /** przebudowa zaplanowana (czeka na koniec serii zapisów) */
  pending: boolean;
  /** ostatnie wywołanie Deploy Hooka od startu procesu API */
  lastRequestedAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  lastReason: string | null;
}

export type LinkPreviewRefreshOutcome = 'scheduled' | 'not-configured';

/**
 * „Podgląd linku” wydarzeń (WhatsApp, Messenger…): pliki `r/<slug>/index.html` powstają przy BUILDZIE frontu
 * (Render Static Site `icpe-frontend`), więc po zmianie tytułu / opisu / obrazu trzeba front przebudować.
 * Ten serwis wywołuje Deploy Hook frontu (`FRONTEND_DEPLOY_HOOK_URL`, tajny — tylko w panelu Render).
 *
 * Seria zapisów w krótkim czasie = jeden build (po `delayMs` ciszy). Brak zmiennej → tylko log, bez akcji:
 * podgląd odświeży się przy następnym wdrożeniu frontu. Adres hooka nigdy nie trafia do logów ani odpowiedzi.
 */
@Injectable()
export class LinkPreviewRefreshService {
  private readonly logger = new Logger('LinkPreview');
  private timer: NodeJS.Timeout | null = null;
  private readonly delayMs = 20_000;
  private last: { at: string; status: number | null; error: string | null; reason: string } | null = null;

  private hookUrl(): string | null {
    const url = (process.env.FRONTEND_DEPLOY_HOOK_URL ?? '').trim();
    // tylko https — literówka w zmiennej nie może skończyć się żądaniem pod przypadkowy adres
    return /^https:\/\/[^\s]+$/i.test(url) ? url : null;
  }

  status(): LinkPreviewRefreshStatus {
    return {
      configured: this.hookUrl() !== null,
      pending: this.timer !== null,
      lastRequestedAt: this.last?.at ?? null,
      lastStatus: this.last?.status ?? null,
      lastError: this.last?.error ?? null,
      lastReason: this.last?.reason ?? null,
    };
  }

  /** Planuje przebudowę frontu. `delayMs = 0` (przycisk w panelu) → od razu. */
  request(reason: string, delayMs: number = this.delayMs): LinkPreviewRefreshOutcome {
    const url = this.hookUrl();
    if (!url) {
      this.logger.log(`Pominięto przebudowę frontu (${reason}) — brak FRONTEND_DEPLOY_HOOK_URL; podgląd linku odświeży się przy następnym wdrożeniu frontu.`);
      return 'not-configured';
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.fire(url, reason); }, Math.max(0, delayMs));
    this.logger.log(`Zaplanowano przebudowę frontu za ${Math.round(delayMs / 1000)} s (${reason}).`);
    return 'scheduled';
  }

  private async fire(url: string, reason: string): Promise<void> {
    this.timer = null;
    const at = new Date().toISOString();
    const ctl = new AbortController();
    const stop = setTimeout(() => ctl.abort(), 15_000);
    try {
      const res = await fetch(url, { method: 'POST', signal: ctl.signal, redirect: 'error' });
      this.last = { at, status: res.status, error: res.ok ? null : `HTTP ${res.status}`, reason };
      this.logger.log(`Deploy Hook frontu wywołany (${reason}) → HTTP ${res.status}.`);
    } catch (e) {
      // komunikat błędu `fetch` nie zawiera adresu; mimo to logujemy tylko nazwę błędu
      const name = (e as Error)?.name === 'AbortError' ? 'brak odpowiedzi w 15 s' : 'błąd połączenia';
      this.last = { at, status: null, error: name, reason };
      this.logger.error(`Deploy Hook frontu — ${name} (${reason}).`);
    } finally {
      clearTimeout(stop);
    }
  }
}
