import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { EventsModule } from './events/events.module';
import { PricingModule } from './pricing/pricing.module';
import { RegistrationsModule } from './registrations/registrations.module';
import { RoomsModule } from './rooms/rooms.module';
import { PaymentsModule } from './payments/payments.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AttendanceModule } from './attendance/attendance.module';
import { GuestsModule } from './guests/guests.module';
import { AdminModule } from './admin/admin.module';
import { RsvpModule } from './rsvp/rsvp.module';
import { UploadsModule } from './uploads/uploads.module';
import { PlacesModule } from './places/places.module';
import { SpecialGuestsModule } from './special-guests/special-guests.module';
import { InvitationsModule } from './invitations/invitations.module';
import { ContentModule } from './content/content.module';
import { CourseAccessModule } from './courses/course-access.module';
import { CoursesModule } from './courses/courses.module';
import { IcpeGoModule } from './icpe-go/icpe-go.module';
import { DeskModule } from './desk/desk.module';
import { BookNewsletterModule } from './book-newsletter/book-newsletter.module';
import { LiveScreenModule } from './live/live-screen.module';
import { LandingModule } from './landing/landing.module';
import { DeclarationsModule } from './declarations/declarations.module';
import { TranslationsModule } from './translations/translations.module';
import { LegalModule } from './legal/legal.module';
import { CardModule } from './card/card.module';
import { SpotsModule } from './spots/spots.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '../.env' }),
    PrismaModule,
    AuthModule,
    EventsModule,
    PricingModule,
    RegistrationsModule,
    RoomsModule,
    PaymentsModule,
    NotificationsModule,
    AttendanceModule,
    GuestsModule,
    AdminModule,
    RsvpModule,
    UploadsModule,
    PlacesModule,
    SpecialGuestsModule,
    InvitationsModule,
    ContentModule,
    CourseAccessModule,
    CoursesModule,
    IcpeGoModule,
    DeskModule,
    BookNewsletterModule,
    LiveScreenModule,
    LandingModule,
    DeclarationsModule,
    TranslationsModule,
    LegalModule,
    CardModule,
    SpotsModule,
  ],
})
export class AppModule {}
