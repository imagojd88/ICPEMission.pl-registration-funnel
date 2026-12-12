import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LiveScreenController } from './live-screen.controller';
import { LiveScreenService } from './live-screen.service';

/** „Ekran na żywo” — publiczna strona pokazowa /live/<slug>?k=<klucz> + ustawienia w panelu. */
@Module({
  imports: [AuthModule],
  controllers: [LiveScreenController],
  providers: [LiveScreenService],
})
export class LiveScreenModule {}
