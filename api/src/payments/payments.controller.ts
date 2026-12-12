import { Controller, Get, Post, Param, Body, Req, Res, HttpCode, HttpStatus, UseGuards, ForbiddenException } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PaymentsService } from './payments.service';
import { OnlinePaymentsService } from './online-payments.service';
import { RefundActor, RefundsService } from './refunds.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { PaymentFeesService } from './payment-fees.service';
import { PaymentPlanService } from '../registrations/payment-plan.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly online: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly stripeWebhook: StripeWebhookService,
    private readonly fees: PaymentFeesService,
    private readonly paymentPlan: PaymentPlanService,
  ) {}

  /**
   * Zwroty zleca wyłącznie zalogowany pełny admin (JWT realm `admin`). `JwtAuthGuard` wpuszcza też
   * token serwisowy (integracje) — ten zwrotów zlecać nie może; pomocnik recepcji nie przechodzi guarda wcale.
   */
  private refundActor(req: { user?: { sub?: string; email?: string; realm?: string } }): RefundActor {
    const u = req.user;
    if (!u || u.realm !== 'admin' || !u.email) throw new ForbiddenException('Zwrot może zlecić tylko zalogowany administrator.');
    return { id: u.sub ? String(u.sub) : null, email: String(u.email) };
  }

  // ── Zwroty wpłat online: Tpay i Stripe (panel admina) ───────────────────────

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/payments/refunds/:refundId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rozstrzygnij zwrot „do wyjaśnienia”: outcome = done | failed (po sprawdzeniu w panelu operatora; nic nie wysyła) | check (Stripe: serwer sam czyta listę zwrotów płatności)' })
  resolveRefund(
    @Param('refundId') refundId: string,
    @Body() dto: { outcome?: 'done' | 'failed' | 'check'; notifyGuest?: boolean },
    @Req() req: { user?: { sub?: string; email?: string; realm?: string } },
  ) {
    return this.refunds.resolve(refundId, dto ?? {}, this.refundActor(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/payments/:paymentId/refund')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Zleć zwrot wpłaty online — Tpay albo Stripe (bez amount = cała pozostała kwota); kwotę sprawdza serwer; tylko pełny admin' })
  refundPayment(
    @Param('paymentId') paymentId: string,
    @Body() dto: { amount?: number | string; reason?: string; notifyGuest?: boolean },
    @Req() req: { user?: { sub?: string; email?: string; realm?: string } },
  ) {
    return this.refunds.refund(paymentId, dto ?? {}, this.refundActor(req));
  }

  // ── Prowizje i księga dla księgowości (Stripe) ──────────────────────────────

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/payments-ledger')
  @ApiOperation({ summary: 'Księga eventu: każdy ruch (wpłata, zwrot, spór) z prowizją i netto + sumy per waluta i kanał — kafle „Płatności” i CSV dla księgowości' })
  paymentsLedger(@Param('id') id: string, @Req() req: { user?: { sub?: string; email?: string; realm?: string } }) {
    this.refundActor(req);
    return this.fees.ledger(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/payments/:paymentId/refresh-fee')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ponownie doczytaj prowizję wpłaty Stripe (i jej zwrotów) z transakcji salda' })
  async refreshFee(@Param('paymentId') paymentId: string, @Req() req: { user?: { sub?: string; email?: string; realm?: string } }) {
    this.refundActor(req);
    const res = await this.fees.refreshFee(paymentId);
    return { ok: true, fee: { charge: res.charge, refunds: res.refunds }, ...(await this.paymentPlan.paymentsOf(res.registrationId)) };
  }

  // ── Płatności online (Tpay, Stripe) ─────────────────────────────────────────

  @Get('payments/config')
  @ApiOperation({ summary: 'Skonfigurowani dostawcy płatności online (bez sekretów); w trybie mock pusta lista' })
  config() {
    return this.online.publicConfig();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/payments/online-status')
  @ApiOperation({ summary: 'Stan konfiguracji płatności online (tryb, środowisko, czy klucze ustawione — tak / nie)' })
  onlineStatus() {
    return this.online.adminStatus();
  }

  // Strona zgłoszenia gościa: dostęp wyłącznie po tokenie zgłoszenia (jak pozostałe trasy „manage/…”).
  @Get('registrations/manage/:token/payments')
  @ApiOperation({ summary: 'Guest: rozliczenie zgłoszenia, granice kwot, wpłaty, stan ostatniej próby' })
  managePayments(@Param('token') token: string) {
    return this.online.overview(token);
  }

  @Post('registrations/manage/:token/pay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Guest: utwórz płatność online (kwotę liczy i sprawdza serwer) → adres przekierowania' })
  managePay(@Param('token') token: string, @Body() dto: { mode?: 'due' | 'remaining' | 'custom'; amount?: number | string; provider?: 'tpay' | 'stripe' }) {
    return this.online.pay(token, dto ?? {});
  }

  @Post('registrations/manage/:token/pay/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Guest: „sprawdź teraz” — serwer sam czyta ostatnią sesję Stripe zgłoszenia i księguje ją tą samą funkcją co webhook (nic poza tokenem nie przychodzi z przeglądarki)' })
  managePayRefresh(@Param('token') token: string) {
    return this.online.refresh(token);
  }

  /**
   * Zdarzenie Stripe: surowe ciało (`req.rawBody`, JSON) + nagłówek `Stripe-Signature`.
   * 200 `{"received":true}` — zaksięgowane / już zaksięgowane / pominięte świadomie; 400 — zły podpis;
   * 503 — Stripe nieskonfigurowany; 500 — błąd po naszej stronie (Stripe ponowi; księgowanie jest idempotentne).
   * Nigdy 3xx. Trasa musi być PRZED `payments/webhook/:provider`.
   */
  @Post('payments/webhook/stripe')
  @ApiOperation({ summary: 'Stripe webhook (Stripe-Signature, HMAC-SHA256); responds 200 {"received":true}' })
  async stripeWebhookRoute(@Req() req: RawBodyRequest<Request>, @Res() res: Response) {
    let status = 500;
    try {
      const sig = req.headers['stripe-signature'];
      status = await this.stripeWebhook.handle(req.rawBody, Array.isArray(sig) ? sig[0] : sig);
    } catch {
      // Szczegóły loguje serwis (bez danych zdarzenia); tu tylko odpowiedź dla operatora.
      status = 500;
    }
    res.status(status);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(JSON.stringify(status === 200 ? { received: true } : { received: false }));
  }

  /**
   * Powiadomienie Tpay: surowe ciało (`application/x-www-form-urlencoded`) + nagłówek `X-JWS-Signature`.
   * Odpowiedź tekstowa: `TRUE` (200) albo `FALSE` (400 przy nieudanej weryfikacji, 500 przy błędzie
   * po naszej stronie — Tpay ponowi). Nigdy 404: zatrzymałoby ponowienia.
   * Trasa musi być PRZED `payments/webhook/:provider`.
   */
  @Post('payments/webhook/tpay')
  @ApiOperation({ summary: 'Tpay notification (JWS-signed); responds with plain TRUE / FALSE' })
  async tpayWebhook(@Req() req: RawBodyRequest<Request>, @Res() res: Response) {
    let status = 400;
    try {
      const jws = req.headers['x-jws-signature'];
      const ok = await this.online.handleTpayNotification(req.rawBody, Array.isArray(jws) ? jws[0] : jws);
      status = ok ? 200 : 400;
    } catch {
      // Szczegóły loguje serwis (bez danych powiadomienia); tu tylko odpowiedź dla operatora.
      status = 500;
    }
    res.status(status);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(status === 200 ? 'TRUE' : 'FALSE');
  }

  // ── Zastane trasy ──────────────────────────────────────────────────────────

  // Tylko dla zalogowanego admina (albo tokenu serwisowego): bez tego każdy, kto zna numer
  // zgłoszenia, mógł tworzyć wiersze płatności. Lejek tej trasy nie używa — gość płaci przez
  // `registrations/manage/:token/pay`. Trasa zostaje, bo jest w CONTRACT.md.
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('payments/:regId/checkout')
  @ApiOperation({ summary: 'Start payment (online→mock redirect, bank_transfer→data) — admin only' })
  checkout(@Param('regId') regId: string, @Body() dto: { method: 'ONLINE' | 'BANK_TRANSFER' }) {
    return this.payments.checkout(regId, dto.method);
  }

  @Post('payments/webhook/:provider')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Payment webhook (operator callback)' })
  webhook(@Param('provider') provider: string) {
    return this.payments.handleWebhook(provider);
  }

  // Tylko dla zalogowanego admina: bez tego w trybie mock każdy, kto zna numer zgłoszenia,
  // mógł sam oznaczyć je jako opłacone i potwierdzone (checkout + dev/confirm).
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('payments/dev/confirm/:regId')
  @ApiOperation({ summary: '[DEV] Confirm mock payment (admin only)' })
  devConfirm(@Param('regId') regId: string) {
    return this.payments.devConfirm(regId);
  }
}
