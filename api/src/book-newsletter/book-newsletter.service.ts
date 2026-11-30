import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const LANGS = ['en', 'pl', 'it', 'es'] as const;
type BookLang = (typeof LANGS)[number];
const langOf = (v: unknown): BookLang => (LANGS as readonly string[]).includes(String(v)) ? (v as BookLang) : 'en';

export interface SubscribeDto {
  email?: string;
  firstName?: string;
  lang?: string;
  consentText?: string;
  turnstileToken?: string;
  /** pole-pułapka dla botów (ukryte w formularzu) — wypełnione = bot */
  website?: string;
}

/**
 * Lista mailowa icpebook.org: zapis z Cloudflare Turnstile, double opt-in, wypisanie.
 * Odpowiedź na zapis jest zawsze taka sama (nie zdradza, czy adres już jest na liście).
 */
@Injectable()
export class BookNewsletterService {
  private readonly logger = new Logger('BookNewsletter');
  /** prosty limit: max 5 prób zapisu z jednego IP na 10 minut (w pamięci procesu) */
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  private get siteUrl(): string {
    return ((this.config.get<string>('BOOK_SITE_URL') ?? '').trim() || 'https://www.icpebook.org').replace(/\/+$/, '');
  }

  private get apiUrl(): string {
    return ((this.config.get<string>('API_PUBLIC_URL') ?? '').trim() || 'https://icpe-api.onrender.com').replace(/\/+$/, '');
  }

  /**
   * Nadawca maili listy: BOOK_MAIL_FROM albo adres z MAIL_FROM (zweryfikowana domena w Resend)
   * z nazwą „A Cast of Light”.
   */
  private fromAddress(): string | undefined {
    const own = (this.config.get<string>('BOOK_MAIL_FROM') ?? '').trim();
    if (own) return own;
    const base = (this.config.get<string>('MAIL_FROM') ?? '').trim();
    const addr = base.match(/<([^>]+)>/)?.[1] ?? (base.includes('@') ? base : '');
    return addr ? `A Cast of Light <${addr}>` : undefined;
  }

  /** Adres strony po kliknięciu linku z maila (komunikat pokazuje strona książki). */
  siteRedirect(lang: string, result: 'confirmed' | 'unsubscribed' | 'invalid'): string {
    const l = langOf(lang);
    return `${this.siteUrl}${l === 'en' ? '/' : `/${l}/`}?newsletter=${result}#newsletter`;
  }

  private rateLimited(ip: string): boolean {
    const now = Date.now();
    const recent = (this.hits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    recent.push(now);
    this.hits.set(ip, recent);
    if (this.hits.size > 5000) this.hits.clear();
    return recent.length > 5;
  }

  /** Weryfikacja Cloudflare Turnstile. Bez TURNSTILE_SECRET — pomijana (z ostrzeżeniem w logach). */
  private async verifyTurnstile(token: string | undefined, ip: string): Promise<boolean> {
    const secret = (this.config.get<string>('TURNSTILE_SECRET') ?? '').trim();
    if (!secret) {
      this.logger.warn('TURNSTILE_SECRET nie ustawiony — zapis bez weryfikacji captcha');
      return true;
    }
    if (!token) return false;
    try {
      const body = new URLSearchParams({ secret, response: token });
      if (ip) body.set('remoteip', ip);
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
      const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
      if (!data.success) this.logger.warn(`Turnstile odrzucił token: ${(data['error-codes'] ?? []).join(', ')}`);
      return !!data.success;
    } catch (e) {
      this.logger.error(`Turnstile niedostępny: ${(e as Error).message}`);
      return false;
    }
  }

  async subscribe(dto: SubscribeDto, ip: string): Promise<{ ok: true }> {
    if (dto.website) return { ok: true }; // bot — udajemy sukces
    if (this.rateLimited(ip || 'unknown')) {
      throw new HttpException('Too many attempts, please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const email = String(dto.email ?? '').trim().toLowerCase();
    const firstName = String(dto.firstName ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const lang = langOf(dto.lang);
    if (!EMAIL_RE.test(email) || email.length > 200) throw new BadRequestException('invalid_email');
    if (!firstName) throw new BadRequestException('invalid_name');
    if (!(await this.verifyTurnstile(dto.turnstileToken, ip))) throw new BadRequestException('captcha');

    const existing = await this.prisma.bookSubscriber.findUnique({ where: { email } });
    // Już potwierdzony — nic nie wysyłamy (i nie zdradzamy tego w odpowiedzi).
    if (existing?.status === 'CONFIRMED') return { ok: true };
    // Mail z potwierdzeniem poszedł przed chwilą — nie zasypujemy skrzynki.
    if (existing?.status === 'PENDING' && existing.lastSentAt && Date.now() - existing.lastSentAt.getTime() < 2 * 60_000) {
      return { ok: true };
    }

    const token = randomBytes(24).toString('base64url');
    const consentText = String(dto.consentText ?? '').slice(0, 500) || 'icpebook.org newsletter sign-up';
    const data = { firstName, locale: lang, status: 'PENDING', token, consentText, lastSentAt: new Date(), unsubscribedAt: null };
    await this.prisma.bookSubscriber.upsert({ where: { email }, create: { email, ...data }, update: data });

    const status = await this.mail.sendMail({
      to: email,
      type: 'BOOK_NEWSLETTER_CONFIRM',
      locale: lang,
      from: this.fromAddress(),
      replyTo: (this.config.get<string>('BOOK_MAIL_REPLY_TO') ?? '').trim() || 'book@icpe.org',
      data: {
        firstName,
        confirmLink: `${this.apiUrl}/book-newsletter/confirm?token=${token}`,
        unsubscribeLink: `${this.apiUrl}/book-newsletter/unsubscribe?token=${token}`,
        siteUrl: this.siteUrl,
      },
    });
    if (status === 'FAILED') throw new HttpException('mail_failed', HttpStatus.BAD_GATEWAY);
    return { ok: true };
  }

  async confirm(token: string): Promise<string> {
    const sub = token ? await this.prisma.bookSubscriber.findUnique({ where: { token } }) : null;
    if (!sub || sub.status === 'UNSUBSCRIBED') return this.siteRedirect(sub?.locale ?? 'en', 'invalid');
    if (sub.status !== 'CONFIRMED') {
      await this.prisma.bookSubscriber.update({ where: { id: sub.id }, data: { status: 'CONFIRMED', confirmedAt: new Date() } });
    }
    return this.siteRedirect(sub.locale, 'confirmed');
  }

  async unsubscribe(token: string): Promise<string> {
    const sub = token ? await this.prisma.bookSubscriber.findUnique({ where: { token } }) : null;
    if (!sub) return this.siteRedirect('en', 'invalid');
    if (sub.status !== 'UNSUBSCRIBED') {
      await this.prisma.bookSubscriber.update({ where: { id: sub.id }, data: { status: 'UNSUBSCRIBED', unsubscribedAt: new Date() } });
    }
    return this.siteRedirect(sub.locale, 'unsubscribed');
  }

  /** Lista dla admina (najnowsi na górze) + liczniki. */
  async list() {
    const rows = await this.prisma.bookSubscriber.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, email: true, firstName: true, locale: true, status: true, consentText: true,
        createdAt: true, lastSentAt: true, confirmedAt: true, unsubscribedAt: true,
      },
    });
    const count = (s: string) => rows.filter((r) => r.status === s).length;
    return { confirmed: count('CONFIRMED'), pending: count('PENDING'), unsubscribed: count('UNSUBSCRIBED'), rows };
  }

  /** Trwałe usunięcie osoby z listy (prośba o usunięcie danych — RODO). */
  async remove(id: string): Promise<{ ok: true }> {
    await this.prisma.bookSubscriber.delete({ where: { id } }).catch(() => {
      throw new NotFoundException('Nie ma takiego adresu na liście.');
    });
    return { ok: true };
  }

  /** CSV potwierdzonych adresów (do importu w narzędziu mailingowym). */
  async csv(): Promise<string> {
    const rows = await this.prisma.bookSubscriber.findMany({ where: { status: 'CONFIRMED' }, orderBy: { confirmedAt: 'asc' } });
    const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const iso = (d: Date | null) => (d ? d.toISOString() : '');
    return ['email,first_name,language,confirmed_at,signed_up_at']
      .concat(rows.map((r) => [q(r.email), q(r.firstName), q(r.locale), q(iso(r.confirmedAt)), q(iso(r.createdAt))].join(',')))
      .join('\n');
  }
}
