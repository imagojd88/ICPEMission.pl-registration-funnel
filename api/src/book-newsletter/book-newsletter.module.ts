import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BookNewsletterController } from './book-newsletter.controller';
import { BookNewsletterService } from './book-newsletter.service';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [BookNewsletterController],
  providers: [BookNewsletterService],
})
export class BookNewsletterModule {}
