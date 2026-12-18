import { Body, Controller, ForbiddenException, Get, Put, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { LegalService } from './legal.service';

@ApiTags('legal')
@Controller()
export class LegalController {
  constructor(private readonly legal: LegalService) {}

  @Get('legal-links')
  @ApiOperation({ summary: 'Publiczne: adresy polityki prywatności / RODO i regulaminu per język ({ privacy: {pl?,en?,…}, terms: {…} }); puste = brak linków' })
  async getPublic(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=60');
    return this.legal.getPublic();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('admin/legal-links')
  @ApiOperation({ summary: 'Panel ▸ Ustawienia: adresy dokumentów prawnych' })
  getAdmin() {
    return this.legal.getAdmin();
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Put('admin/legal-links')
  @ApiOperation({ summary: 'Zapis adresów dokumentów (body { links }); tylko https://; tylko JWT admina' })
  save(@Body() dto: { links?: unknown }, @Req() req: { user?: { realm?: string } }) {
    if (req.user?.realm !== 'admin') throw new ForbiddenException('Adresy dokumentów — tylko zalogowany administrator.');
    return this.legal.save(dto?.links);
  }
}
