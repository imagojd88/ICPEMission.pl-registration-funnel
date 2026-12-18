import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DeclarationsController } from './declarations.controller';
import { DeclarationsService } from './declarations.service';

/** „Deklaracje udziału” w wydarzeniach towarzyszących (konfiguracja w tabeli `EventDeclarations`, wpisy przy uczestnikach). */
@Module({
  imports: [AuthModule],
  controllers: [DeclarationsController],
  providers: [DeclarationsService],
  exports: [DeclarationsService],
})
export class DeclarationsModule {}
