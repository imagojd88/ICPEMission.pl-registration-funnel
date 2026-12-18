import { Body, Controller, ForbiddenException, Get, Param, Put, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { DeclarationsService } from './declarations.service';

@ApiTags('declarations')
@Controller()
export class DeclarationsController {
  constructor(private readonly declarations: DeclarationsService) {}

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/declarations')
  @ApiOperation({ summary: '„Deklaracje udziału” eventu: pełna konfiguracja (także wyłączone) + numer wersji' })
  get(@Param('id') id: string) {
    return this.declarations.get(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/instances/:id/declarations')
  @ApiOperation({ summary: 'Zapis deklaracji z ochroną wersji: body { rev, config }; inne `rev` niż w bazie → 409 — tylko JWT admina' })
  save(@Param('id') id: string, @Body() dto: { rev?: unknown; config?: unknown }, @Req() req: { user?: { realm?: string; email?: string } }) {
    // Konfigurację zmienia wyłącznie zalogowany administrator panelu (token serwisowy → 403).
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Deklaracje udziału — tylko zalogowany administrator.');
    return this.declarations.save(id, dto ?? {}, req.user?.email);
  }

  // Strona zgłoszenia gościa (link z maila): zmiana deklaracji per uczestnik. Token w ścieżce jak w pozostałych
  // trasach „manage/…”; stan deklaracji idzie wyłącznie w ciele żądania (nigdy w adresie).
  @Put('registrations/manage/:token/declarations')
  @ApiOperation({ summary: 'Gość zmienia deklaracje udziału (body { changes: [{ participantId, id, on }] })' })
  async updateByToken(@Param('token') token: string, @Body() dto: { changes?: unknown }, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.declarations.updateByToken(token, dto ?? {});
  }
}
