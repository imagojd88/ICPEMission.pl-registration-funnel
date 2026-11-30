import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BookNewsletterService, SubscribeDto } from './book-newsletter.service';

/** IP klienta za proxy Rendera (pierwszy adres z X-Forwarded-For). */
const clientIp = (req: Request): string =>
  String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || '';

@ApiTags('book-newsletter')
@Controller()
export class BookNewsletterController {
  constructor(private readonly svc: BookNewsletterService) {}

  // ── Publiczne (strona icpebook.org) ─────────────────────────────────────────

  @Post('book-newsletter/subscribe')
  @HttpCode(200)
  @ApiOperation({ summary: 'Zapis na listę icpebook.org (Turnstile + double opt-in)' })
  subscribe(@Body() dto: SubscribeDto, @Req() req: Request) {
    return this.svc.subscribe(dto ?? {}, clientIp(req));
  }

  @Get('book-newsletter/confirm')
  @ApiOperation({ summary: 'Link z maila: potwierdzenie zapisu → przekierowanie na stronę książki' })
  async confirm(@Query('token') token: string, @Res() res: Response) {
    res.redirect(302, await this.svc.confirm(String(token ?? '')));
  }

  @Get('book-newsletter/unsubscribe')
  @ApiOperation({ summary: 'Link z maila: wypisanie → przekierowanie na stronę książki' })
  async unsubscribe(@Query('token') token: string, @Res() res: Response) {
    res.redirect(302, await this.svc.unsubscribe(String(token ?? '')));
  }

  // ── Admin ───────────────────────────────────────────────────────────────────

  @Get('admin/book-newsletter')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Lista zapisanych (wszystkie statusy) + liczniki' })
  list() {
    return this.svc.list();
  }

  @Delete('admin/book-newsletter/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Usuń osobę z listy (RODO)' })
  remove(@Param('id') id: string) {
    return this.svc.remove(id);
  }

  @Get('admin/book-newsletter.csv')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'CSV potwierdzonych adresów' })
  async csv(@Res() res: Response) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="icpebook-subscribers.csv"');
    res.send('﻿' + (await this.svc.csv()));
  }
}
