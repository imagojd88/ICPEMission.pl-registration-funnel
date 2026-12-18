import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TranslationsService } from './translations.service';

/** IP klienta za proxy Rendera (pierwszy adres z X-Forwarded-For). */
const clientIp = (req: Request): string =>
  String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || '';

/** Strony z tajnym kluczem: bez cache, poza indeksem, bez Referera. */
function secretHeaders(res: Response) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

type AdminReq = { user?: { realm?: string } };

@ApiTags('translations')
@Controller()
export class TranslationsController {
  constructor(private readonly tr: TranslationsService) {}

  // ── strona tłumacza (bez logowania, tajny klucz w adresie) ───────────────────────────────

  @Get('translations/t/:key')
  @ApiOperation({ summary: 'Strona tłumacza: frazy systemowe w jego języku + jego szkice (publiczny, klucz w adresie)' })
  view(@Param('key') key: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.translatorView(key, clientIp(req));
  }

  @Get('translations/t/:key/others')
  @ApiOperation({ summary: 'Strona tłumacza: wartości pozostałych języków (IT / KO / ZH)' })
  others(@Param('key') key: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.translatorOthers(key, clientIp(req));
  }

  @Put('translations/t/:key/items')
  @ApiOperation({ summary: 'Strona tłumacza: autozapis jednej pozycji (szkic propozycji / komentarz / „OK, bez zmian”)' })
  save(@Param('key') key: string, @Body() body: Record<string, unknown>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.saveItem(key, clientIp(req), body ?? {});
  }

  @Put('translations/t/:key/note')
  @ApiOperation({ summary: 'Strona tłumacza: uwaga ogólna (szkic)' })
  note(@Param('key') key: string, @Body() body: { text?: unknown }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.saveNote(key, clientIp(req), body ?? {});
  }

  @Post('translations/t/:key/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Strona tłumacza: „Gotowe — przekazuję poprawki” (nowa tura, mail do organizatora)' })
  submit(@Param('key') key: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.submit(key, clientIp(req));
  }

  @Post('translations/t/:key/reopen')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Strona tłumacza: „Otwórz ponownie” (kolejna tura)' })
  reopen(@Param('key') key: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.reopen(key, clientIp(req));
  }

  @Get('translations/export/:roundId')
  @ApiOperation({ summary: 'Eksport tury dla asystenta — tylko odczyt, klucz odczytu ?k= (14 dni / do wdrożenia tury)' })
  export(@Param('roundId') roundId: string, @Query('k') k: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    secretHeaders(res);
    return this.tr.publicExport(roundId, k, clientIp(req));
  }

  // ── panel (tylko zalogowany administrator; token serwisowy → 403) ────────────────────────

  private adminOnly(req: AdminReq) {
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Tłumaczenia — tylko zalogowany administrator.');
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/translations')
  @ApiOperation({ summary: 'Tłumaczenia: zaproszenia, postęp, tury, liczba tur czekających — tylko JWT admina' })
  overview(@Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.overview();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/translations/badge')
  @ApiOperation({ summary: 'Tłumaczenia: liczba tur czekających na wdrożenie (znacznik w panelu)' })
  badge(@Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.badge();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tłumaczenia: wartości locale z wdrożonego frontu → automatyczne „wdrożone” / „nieaktualne”' })
  sync(@Body() body: { values?: unknown }, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.sync(body ?? {});
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/invites')
  @ApiOperation({ summary: 'Tłumaczenia: nowe zaproszenie tłumacza (język, imię, opcjonalnie e-mail) — mail NIE jest wysyłany' })
  createInvite(@Body() body: Record<string, unknown>, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.createInvite(body ?? {});
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('admin/translations/invites/:id')
  @ApiOperation({ summary: 'Tłumaczenia: włącz / wyłącz zaproszenie, imię, e-mail, pozycje do szczególnej uwagi' })
  updateInvite(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.updateInvite(id, body ?? {});
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/invites/:id/rotate-key')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tłumaczenia: nowy klucz zaproszenia (stary link przestaje działać)' })
  rotate(@Param('id') id: string, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.rotateInviteKey(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/translations/rounds/:id')
  @ApiOperation({ summary: 'Tłumaczenia: podgląd tury (było → propozycja → komentarz), eksport JSON, polecenie dla Claude' })
  round(@Param('id') id: string, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.roundDetail(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/rounds/:id/read-key')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tłumaczenia: klucz odczytu eksportu tury (istniejący ważny albo nowy na 14 dni)' })
  readKey(@Param('id') id: string, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.ensureReadKey(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/rounds/:id/mark-deployed')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tłumaczenia: oznacz turę jako wdrożoną (klucz odczytu przestaje działać)' })
  markDeployed(@Param('id') id: string, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.markRoundDeployed(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/translations/proposals/:id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tłumaczenia: odrzuć pojedynczą propozycję z powodem (albo cofnij odrzucenie: { undo: true })' })
  reject(@Param('id') id: string, @Body() body: { reason?: unknown; undo?: unknown }, @Req() req: AdminReq) {
    this.adminOnly(req);
    return this.tr.rejectProposal(id, body ?? {});
  }
}
