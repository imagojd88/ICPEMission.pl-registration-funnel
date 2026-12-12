import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LiveScreenService } from './live-screen.service';

/** IP klienta za proxy Rendera (pierwszy adres z X-Forwarded-For). */
const clientIp = (req: Request): string =>
  String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || '';

@ApiTags('live')
@Controller()
export class LiveScreenController {
  constructor(private readonly live: LiveScreenService) {}

  @Get('live/:slug')
  @ApiOperation({ summary: '„Ekran na żywo”: liczniki eventu dla rzutnika — publiczny, tylko odczyt, wymaga klucza ?k=' })
  async view(@Param('slug') slug: string, @Query('k') k: string | undefined, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Bez cache u pośredników i w przeglądarce (także dla 404 / 429) + poza indeksem wyszukiwarek.
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return this.live.publicView(slug, k, clientIp(req));
  }

  private adminOnly(req: { user?: { realm?: string } }) {
    // Klucz ekranu widzi i zmienia wyłącznie zalogowany administrator panelu (token serwisowy → 403).
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Ekran na żywo — tylko zalogowany administrator.');
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/live-screen')
  @ApiOperation({ summary: 'Ustawienia „Ekranu na żywo” (włączony, poziom prywatności, klucz) — tylko JWT admina' })
  get(@Param('id') id: string, @Req() req: { user?: { realm?: string } }) {
    this.adminOnly(req);
    return this.live.getSettings(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Patch('admin/instances/:id/live-screen')
  @ApiOperation({ summary: 'Włącz / wyłącz „Ekran na żywo”, poziom prywatności — tylko JWT admina' })
  update(@Param('id') id: string, @Body() dto: { enabled?: boolean; privacy?: string }, @Req() req: { user?: { realm?: string } }) {
    this.adminOnly(req);
    return this.live.updateSettings(id, dto ?? {});
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/instances/:id/live-screen/rotate-key')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Nowy klucz „Ekranu na żywo” (stary link przestaje działać) — tylko JWT admina' })
  rotate(@Param('id') id: string, @Req() req: { user?: { realm?: string } }) {
    this.adminOnly(req);
    return this.live.rotateKey(id);
  }
}
