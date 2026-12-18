import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CardService } from './card.service';

type AdminReq = { user?: { realm?: string; email?: string; role?: string } };

/** Kto zmienia (dziennik karty): e-mail admina albo „service” (token serwisowy, np. Personal OS). */
const actorOf = (req: AdminReq) => (req.user?.realm === 'admin' ? req.user.email ?? 'admin' : 'service');

/**
 * Karta Uczestnika — trasy gościa (token zgłoszenia z maila, jak pozostałe „manage/…”) i panelu.
 * Dane karty idą wyłącznie w ciałach żądań i odpowiedzi (nigdy w adresach); odpowiedzi bez pamięci podręcznej.
 */
@ApiTags('card')
@Controller()
export class CardController {
  constructor(private readonly card: CardService) {}

  // ── gość ────────────────────────────────────────────────────────────────────────────────

  @Get('registrations/manage/:token/card')
  @ApiOperation({ summary: 'Karta uczestnika (gość): podróż, osoby, paszport zamaskowany, wiadomości; { enabled: false }, gdy wyłączona' })
  async getGuest(@Param('token') token: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return this.card.getByToken(token);
  }

  @Put('registrations/manage/:token/card/travel')
  @ApiOperation({ summary: 'Gość zapisuje całą listę odcinków podróży (body { legs })' })
  async putTravel(@Param('token') token: string, @Body() dto: { legs?: unknown }, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.card.putTravelByToken(token, dto ?? {});
  }

  @Patch('registrations/manage/:token/card/participants/:pid')
  @ApiOperation({ summary: 'Gość zmienia obywatelstwo / dietę osoby (body { citizenship?, dietary? })' })
  async patchPerson(@Param('token') token: string, @Param('pid') pid: string, @Body() dto: { citizenship?: unknown; dietary?: unknown }, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.card.patchPersonByToken(token, pid, dto ?? {});
  }

  @Put('registrations/manage/:token/card/participants/:pid/passport')
  @ApiOperation({ summary: 'Gość zapisuje dane paszportu obcokrajowca (numer szyfrowany, zwracany tylko zamaskowany)' })
  async putPassport(@Param('token') token: string, @Param('pid') pid: string, @Body() dto: unknown, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.card.putPassportByToken(token, pid, dto ?? {});
  }

  @Post('registrations/manage/:token/card/notes/read')
  @ApiOperation({ summary: 'Gość otworzył wiadomości organizatora' })
  markRead(@Param('token') token: string) {
    return this.card.markNotesReadByToken(token);
  }

  // ── panel ───────────────────────────────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/card-config')
  @ApiOperation({ summary: 'Ustawienia karty uczestnika eventu + numer wersji' })
  getConfig(@Param('id') id: string) {
    return this.card.getConfig(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/instances/:id/card-config')
  @ApiOperation({ summary: 'Zapis ustawień karty z ochroną wersji: body { rev, enabled, config } — tylko JWT admina' })
  saveConfig(@Param('id') id: string, @Body() dto: { rev?: unknown; enabled?: unknown; config?: unknown }, @Req() req: AdminReq) {
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Karta uczestnika — ustawienia zmienia tylko zalogowany administrator.');
    return this.card.saveConfig(id, dto ?? {}, req.user?.email);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/card-overview')
  @ApiOperation({ summary: 'Przegląd kart eventu: kompletność, flagi, diety do akceptacji, przyjazdy i wyjazdy' })
  overview(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.card.overview(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/instances/:id/diets/accept')
  @ApiOperation({ summary: 'Zbiorcza akceptacja diet: body { participantIds }' })
  acceptDiets(@Param('id') id: string, @Body() dto: { participantIds?: unknown }, @Req() req: AdminReq) {
    return this.card.acceptDiets(id, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/registrations/:id/card')
  @ApiOperation({ summary: 'Karta zgłoszenia w panelu (paszporty zamaskowane), notatki, dziennik' })
  getAdmin(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.card.getAdmin(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/registrations/:id/card/travel')
  @ApiOperation({ summary: 'Admin zapisuje listę odcinków podróży zgłoszenia' })
  putTravelAdmin(@Param('id') id: string, @Body() dto: { legs?: unknown }, @Req() req: AdminReq) {
    return this.card.putTravelAdmin(id, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('admin/travel-legs/:lid')
  @ApiOperation({ summary: 'Stan prośby o transport (NONE / REQUESTED / HANDLED) i notatka organizatora' })
  patchLeg(@Param('lid') lid: string, @Body() dto: { transportHelp?: unknown; transportNote?: unknown }, @Req() req: AdminReq) {
    return this.card.patchLeg(lid, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('admin/participants/:pid/card')
  @ApiOperation({ summary: 'Admin: obywatelstwo, wyjątek paszportu, dieta i jej status (ACCEPTED / NEEDS_CONTACT / PENDING), komentarz' })
  patchPersonAdmin(@Param('pid') pid: string, @Body() dto: Record<string, unknown>, @Req() req: AdminReq) {
    return this.card.patchPersonAdmin(pid, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/participants/:pid/passport')
  @ApiOperation({ summary: 'Admin wpisuje / poprawia paszport osoby' })
  putPassportAdmin(@Param('pid') pid: string, @Body() dto: unknown, @Req() req: AdminReq) {
    return this.card.putPassportAdmin(pid, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Delete('admin/participants/:pid/passport')
  @ApiOperation({ summary: 'Admin usuwa paszport osoby' })
  deletePassport(@Param('pid') pid: string, @Req() req: AdminReq) {
    return this.card.deletePassportAdmin(pid, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/participants/:pid/passport/reveal')
  @ApiOperation({ summary: 'Pełny numer paszportu — tylko rola SUPER_ADMIN / ADMIN, zapis w dzienniku' })
  reveal(@Param('pid') pid: string, @Req() req: AdminReq, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Tylko zalogowany administrator.');
    return this.card.revealPassport(pid, req.user);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/registrations/:id/notes')
  @ApiOperation({ summary: 'Nowa notatka: body { body, visibility: INTERNAL | GUEST, showAtDesk?, pinned?, participantId? }' })
  addNote(@Param('id') id: string, @Body() dto: Record<string, unknown>, @Req() req: AdminReq) {
    return this.card.addNote(id, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('admin/notes/:nid')
  patchNote(@Param('nid') nid: string, @Body() dto: Record<string, unknown>, @Req() req: AdminReq) {
    return this.card.patchNote(nid, dto ?? {}, actorOf(req));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Delete('admin/notes/:nid')
  deleteNote(@Param('nid') nid: string, @Req() req: AdminReq) {
    return this.card.deleteNote(nid, actorOf(req));
  }
}
