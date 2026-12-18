import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuthModule } from '../auth/auth.module';
import { SpotWaitlistController } from './spot-waitlist.controller';
import { SpotWaitlistService } from './spot-waitlist.service';

/** Twardy limit miejsc: „Lista oczekujących (komplet miejsc)” — patrz `capacity-guard.ts` i `shared/src/capacity.ts`. */
@Module({
  imports: [NotificationsModule, AuthModule],
  controllers: [SpotWaitlistController],
  providers: [SpotWaitlistService],
  exports: [SpotWaitlistService],
})
export class SpotsModule {}
