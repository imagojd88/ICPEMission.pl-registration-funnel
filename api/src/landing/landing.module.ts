import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LandingController } from './landing.controller';
import { LandingService } from './landing.service';
import { LinkPreviewRefreshService } from './link-preview-refresh.service';

/** „Strona wydarzenia” — landing page eventu pod /r/<slug> (treść w osobnej tabeli `EventLanding`). */
@Module({
  imports: [AuthModule],
  controllers: [LandingController],
  providers: [LandingService, LinkPreviewRefreshService],
  exports: [LandingService],
})
export class LandingModule {}
