import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { TpayService } from './tpay.service';
import { OnlinePaymentsService } from './online-payments.service';
import { RefundsService } from './refunds.service';
import { StripeService } from './stripe.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { PaymentFeesService } from './payment-fees.service';
import { AuthModule } from '../auth/auth.module';
import { RegistrationsModule } from '../registrations/registrations.module';
import { NotificationsModule } from '../notifications/notifications.module';

// RegistrationsModule (PaymentPlanService) i NotificationsModule nie importują PaymentsModule,
// więc zależność jest jednokierunkowa. Przypomnienia o ratach potrzebują tylko informacji
// „czy Tpay / Stripe jest skonfigurowany” i biorą ją z czystego helpera `tpay-config.ts`, nie z tego modułu.
// Zależności wewnątrz modułu są jednokierunkowe: StripeWebhookService → OnlinePaymentsService / RefundsService →
// PaymentFeesService → StripeService (klient bez własnych zależności).
@Module({
  imports: [AuthModule, RegistrationsModule, NotificationsModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, TpayService, StripeService, PaymentFeesService, OnlinePaymentsService, RefundsService, StripeWebhookService],
})
export class PaymentsModule {}
