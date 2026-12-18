import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LandingService } from './landing.service';
import { LinkPreviewRefreshService } from './link-preview-refresh.service';

@ApiTags('landing')
@Controller()
export class LandingController {
  constructor(private readonly landing: LandingService, private readonly linkPreview: LinkPreviewRefreshService) {}

  private adminOnly(req: { user?: { realm?: string } }) {
    // Treść strony wydarzenia edytuje wyłącznie zalogowany administrator panelu (token serwisowy → 403).
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Strona wydarzenia — tylko zalogowany administrator.');
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/instances/:id/landing')
  @ApiOperation({ summary: '„Strona wydarzenia”: pełna konfiguracja landingu (także wyłączonego, z ukrytymi sekcjami) — tylko JWT admina' })
  get(@Param('id') id: string, @Req() req: { user?: { realm?: string } }) {
    this.adminOnly(req);
    return this.landing.get(id);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/instances/:id/landing')
  @ApiOperation({ summary: 'Zapis landingu z ochroną wersji: body { rev, enabled?, config? }; inne `rev` niż w bazie → 409 — tylko JWT admina' })
  save(@Param('id') id: string, @Body() dto: { rev?: unknown; enabled?: unknown; config?: unknown }, @Req() req: { user?: { realm?: string; email?: string } }) {
    this.adminOnly(req);
    return this.landing.save(id, dto ?? {}, req.user?.email);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/link-preview/status')
  @ApiOperation({ summary: '„Podgląd linku”: czy ustawiono Deploy Hook frontu i wynik ostatniego wywołania — tylko JWT admina' })
  linkPreviewStatus(@Req() req: { user?: { realm?: string } }) {
    this.adminOnly(req);
    return this.linkPreview.status();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('admin/link-preview/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '„Odśwież podgląd linku”: przebudowa frontu Deploy Hookiem (nowe pliki r/<slug>/index.html) — tylko JWT admina' })
  linkPreviewRefresh(@Req() req: { user?: { realm?: string; email?: string } }) {
    this.adminOnly(req);
    const outcome = this.linkPreview.request(`przycisk w panelu — ${req.user?.email ?? '?'}`, 0);
    return { outcome, ...this.linkPreview.status() };
  }
}
