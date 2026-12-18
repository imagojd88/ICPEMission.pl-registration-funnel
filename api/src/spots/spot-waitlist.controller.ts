import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { SpotWaitlistService } from './spot-waitlist.service';

type AuthedReq = { user?: { sub?: string; email?: string; realm?: string } };

/**
 * „Lista oczekujących (komplet miejsc)” — twardy limit miejsc eventu.
 * (Lista zainteresowanych przed otwarciem zapisów to `POST /registrations/waitlist` — inna funkcja.)
 */
@ApiTags('spot-waitlist')
@Controller()
export class SpotWaitlistController {
  constructor(private readonly spots: SpotWaitlistService) {}

  // ── Publiczne ─────────────────────────────────────────────────────────────

  @Post('spot-waitlist')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Komplet miejsc: zapis na listę oczekujących (bez pokoju i płatności)' })
  join(@Body() dto: Record<string, unknown>) {
    return this.spots.join(dto);
  }

  @Get('spot-waitlist/:token')
  @ApiOperation({ summary: 'Własny wpis gościa na liście oczekujących (osobisty link z maila)' })
  byToken(@Param('token') token: string) {
    return this.spots.byToken(token);
  }

  @Post('spot-waitlist/:token/leave')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Gość wypisuje się z listy oczekujących' })
  leave(@Param('token') token: string) {
    return this.spots.leave(token);
  }

  // ── Panel ─────────────────────────────────────────────────────────────────

  /** Zmiany na liście — tylko zalogowany administrator (token serwisowy Personal OS może listę wyłącznie czytać). */
  private adminActor(req: AuthedReq, what: string): string {
    const u = req.user;
    if (!u || u.realm !== 'admin' || !u.email) throw new ForbiddenException(`${what} — tylko zalogowany administrator.`);
    return String(u.email);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/spot-waitlist')
  @ApiOperation({ summary: 'Lista oczekujących (komplet miejsc) + stan limitu: zajęte / zarezerwowane / wolne' })
  list(@Param('id') id: string, @Req() req: AuthedReq) {
    return this.spots.list(id, req.user?.realm === 'admin');
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/instances/:id/spot-waitlist')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dopisz osobę do listy oczekujących (admin)' })
  add(@Param('id') id: string, @Body() dto: Record<string, unknown>, @Req() req: AuthedReq) {
    return this.spots.adminAdd(id, dto, this.adminActor(req, 'Dopisywanie do listy oczekujących'));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/instances/:id/spot-waitlist/priority/start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Okno pierwszeństwa listy: „Powiadom listę teraz” — mail do wszystkich czekających, miejsca publicznie niedostępne przez N godzin' })
  startPriority(@Param('id') id: string, @Req() req: AuthedReq) {
    return this.spots.startPriority(id, this.adminActor(req, 'Powiadamianie listy oczekujących'));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/instances/:id/spot-waitlist/priority/end')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Okno pierwszeństwa listy: „Zakończ okno teraz” — wolne miejsca od razu publicznie dostępne' })
  endPriority(@Param('id') id: string, @Req() req: AuthedReq) {
    return this.spots.endPriority(id, this.adminActor(req, 'Kończenie okna pierwszeństwa listy'));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/spot-waitlist/:entryId/invite')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Zaproś do rejestracji: mail z osobistym linkiem + rezerwacja miejsc na czas ważności (force: true = ponad limit)' })
  invite(@Param('entryId') entryId: string, @Body() dto: { force?: boolean }, @Req() req: AuthedReq) {
    return this.spots.invite(entryId, { force: dto?.force === true }, this.adminActor(req, 'Zapraszanie z listy oczekujących'));
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/spot-waitlist/:entryId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cofnij zaproszenie (rezerwacja znika, wpis wraca na listę)' })
  revoke(@Param('entryId') entryId: string, @Req() req: AuthedReq) {
    this.adminActor(req, 'Cofanie zaproszeń z listy oczekujących');
    return this.spots.revoke(entryId);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/spot-waitlist/:entryId/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Usuń wpis z listy oczekujących' })
  remove(@Param('entryId') entryId: string, @Req() req: AuthedReq) {
    this.adminActor(req, 'Usuwanie z listy oczekujących');
    return this.spots.remove(entryId);
  }
}
