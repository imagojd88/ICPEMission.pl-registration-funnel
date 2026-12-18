import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TranslationsController } from './translations.controller';
import { TranslationsService } from './translations.service';

/**
 * „Zgłoś poprawki tłumaczenia”: strona tłumacza /tlumaczenia/<klucz> (bez logowania), panel ▸ Ustawienia ▸
 * „Tłumaczenia — poprawki od tłumaczy”, eksport tury dla asystenta. Niczego nie zmienia w tekstach systemu.
 */
@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [TranslationsController],
  providers: [TranslationsService],
})
export class TranslationsModule {}
