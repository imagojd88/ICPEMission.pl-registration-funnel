import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LegalController } from './legal.controller';
import { LegalService } from './legal.service';

/** Adresy dokumentów prawnych (polityka prywatności / RODO, regulamin) — `SiteSettings.legalLinks`. */
@Module({
  imports: [AuthModule],
  controllers: [LegalController],
  providers: [LegalService],
  exports: [LegalService],
})
export class LegalModule {}
