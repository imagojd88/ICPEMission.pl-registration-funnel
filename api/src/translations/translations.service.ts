import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { publicAppUrl } from '../invitations/guest-invite-config';
import {
  TR_LANG_NAMES, TR_MAX_COMMENT, TR_MAX_NAME, TR_MAX_NOTE, TR_MAX_TEXT, TR_READ_KEY_DAYS,
  isTrKeyFormat, isTrLang, isTrPhraseId, trClaudeCommand, trCleanText, trConflictKey, trConflicts, trCurrent, trEditable,
  trIsStaff, trItemsForLang, trMailSubject, trProgress, trProposalState, trRoundState, trValidateProposal, trFixesPl, trCommentsPl, trNotesPl,
  type TrCatalog, type TrCatalogItem, type TrExport, type TrExportEntry, type TrLang, type TrProposalStatus,
} from '../shared';
import { indexCatalog, loadTranslationCatalog, type LoadedCatalog } from './translation-catalog';

/** Limit zapytań z jednego adresu IP na minutę (odczyt strony + autozapis podczas pisania). */
const RATE_PER_MIN = 240;
/** Limit NIEUDANYCH prób (zły klucz) z jednego adresu IP na minutę. */
const FAIL_PER_MIN = 30;
/** Limit zapisów na jeden klucz zaproszenia na minutę. */
const WRITES_PER_KEY_MIN = 120;
const MAX_TRACKED = 2000;
const INVITE_CACHE_MS = 2000;

interface InviteRow {
  id: string; key: string; lang: string; name: string; email: string | null; enabled: boolean; attention: unknown;
  generalNote: string; lockedAt: Date | null; lastActiveAt: Date | null; createdAt: Date; updatedAt: Date;
}
interface ProposalRow {
  id: string; inviteId: string; phraseId: string; lang: string; slot: string; base: string; proposal: string; comment: string;
  reviewed: boolean; status: string; rejectReason: string | null; decidedAt: Date | null; createdAt: Date; updatedAt: Date;
}
interface RoundRow {
  id: string; inviteId: string; no: number; lang: string; status: string; fixes: number; comments: number; generalNote: string;
  readKey: string | null; readKeyExpiresAt: Date | null; submittedAt: Date; deployedAt: Date | null;
}

/** Porównanie w stałym czasie (skróty SHA-256 mają równą długość, więc długość klucza nie wycieka). */
export function safeKeyEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}
export const newTranslationKey = (): string => randomBytes(24).toString('base64url'); // 32 znaki, 192 bity

const notFound = () => new NotFoundException('Not found');
const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => new HttpException({ statusCode: status, code, message, ...extra }, status);

const VALIDATION_EN: Record<string, string> = {
  EMPTY: 'The proposed text is empty.',
  TOO_LONG: `The text is too long (max ${TR_MAX_TEXT} characters).`,
  VARS: 'The placeholders do not match. Keep every {{variable}} and ${variable} exactly as in the original — do not translate, remove or add them.',
  READONLY: 'This item cannot be edited here — please leave a comment instead.',
  NO_LANG: 'This item has no text in your language.',
  CONTROL: 'The text contains control characters that cannot be saved.',
};

/**
 * „Zgłoś poprawki tłumaczenia”: zaproszenia tłumaczy, szkice propozycji, tury zgłoszeń, eksport dla asystenta.
 * Niczego nie zmienia w tekstach systemu — propozycje wchodzą na żywo dopiero po zmianie plików repo i wdrożeniu.
 * W logach nie ma kluczy ani treści propozycji (tylko id zaproszenia / tury i liczby).
 */
@Injectable()
export class TranslationsService {
  private readonly logger = new Logger('Translations');
  private loaded: LoadedCatalog | null = null;
  private readonly hits = new Map<string, { start: number; count: number; fails: number }>();
  private readonly writes = new Map<string, { start: number; count: number }>();
  private invites: { at: number; value: Promise<Array<{ id: string; key: string }>> } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  // ── katalog ────────────────────────────────────────────────────────────────────────────

  private cat(): LoadedCatalog {
    if (!this.loaded) {
      this.loaded = loadTranslationCatalog((m) => this.logger.warn(m));
      const s = this.loaded.catalog.stats;
      this.logger.log(`Katalog fraz: ${s.total} pozycji (locale ${s.locale}, maile ${s.mail}, słowniki ${s.shared}), niesparsowane ${s.unparsed}; źródło: ${this.loaded.source}`);
    }
    return this.loaded;
  }
  /** Do testów i scenariuszy na atrapie: podstawia katalog. */
  setCatalog(catalog: TrCatalog): void {
    this.loaded = indexCatalog(catalog, 'test');
  }
  private requireCatalog(): LoadedCatalog {
    const c = this.cat();
    if (!c.catalog.items.length) throw fail(HttpStatus.SERVICE_UNAVAILABLE, 'NO_CATALOG', 'The phrase catalogue is not available right now. Please try again later.');
    return c;
  }
  /** Bieżąca wartość frazy: katalog API, a dla `locale:*` — wartość zgłoszona przez wdrożony front (panel), jeśli jest. */
  private current(item: TrCatalogItem | undefined, lang: string, front?: Map<string, string>): string | null {
    if (!item) return null;
    if (front && item.kind === 'locale') {
      const v = front.get(`${lang}|${item.id}`);
      if (typeof v === 'string') return v;
    }
    return trCurrent(item, lang);
  }

  // ── limity ─────────────────────────────────────────────────────────────────────────────

  private allow(ip: string): boolean {
    const now = Date.now();
    if (this.hits.size > MAX_TRACKED) {
      for (const [k, v] of this.hits) if (now - v.start > 60_000) this.hits.delete(k);
      if (this.hits.size > MAX_TRACKED) this.hits.clear();
    }
    const h = this.hits.get(ip);
    if (!h || now - h.start > 60_000) {
      this.hits.set(ip, { start: now, count: 1, fails: 0 });
      return true;
    }
    h.count += 1;
    return h.count <= RATE_PER_MIN && h.fails < FAIL_PER_MIN;
  }
  private failed(ip: string) {
    const h = this.hits.get(ip);
    if (h) h.fails += 1;
  }
  private allowWrite(inviteId: string): boolean {
    const now = Date.now();
    if (this.writes.size > MAX_TRACKED) this.writes.clear();
    const w = this.writes.get(inviteId);
    if (!w || now - w.start > 60_000) {
      this.writes.set(inviteId, { start: now, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= WRITES_PER_KEY_MIN;
  }
  private guard(ip: string) {
    if (!this.allow(ip || 'unknown')) throw fail(HttpStatus.TOO_MANY_REQUESTS, 'RATE', 'Too many requests. Please wait a minute and try again.');
  }

  // ── zaproszenie z klucza ───────────────────────────────────────────────────────────────

  private enabledInvites(): Promise<Array<{ id: string; key: string }>> {
    const now = Date.now();
    if (this.invites && now - this.invites.at < INVITE_CACHE_MS) return this.invites.value;
    const value = this.prisma.translatorInvite.findMany({ where: { enabled: true }, select: { id: true, key: true } }) as Promise<Array<{ id: string; key: string }>>;
    const entry = { at: now, value };
    this.invites = entry;
    value.catch(() => { if (this.invites === entry) this.invites = null; });
    return value;
  }

  /** Brak / zły / wyłączony klucz → ta sama odpowiedź 404. Klucz porównywany w stałym czasie ze wszystkimi włączonymi. */
  private async inviteByKey(key: unknown, ip: string): Promise<InviteRow> {
    const who = ip || 'unknown';
    this.guard(who);
    if (!isTrKeyFormat(key)) {
      this.failed(who);
      throw notFound();
    }
    let id: string | null = null;
    for (const c of await this.enabledInvites()) if (safeKeyEqual(c.key, key) && !id) id = c.id;
    if (!id) {
      this.failed(who);
      throw notFound();
    }
    const invite = (await this.prisma.translatorInvite.findUnique({ where: { id } })) as InviteRow | null;
    if (!invite || !invite.enabled || !safeKeyEqual(invite.key, key) || !isTrLang(invite.lang)) {
      this.failed(who);
      throw notFound();
    }
    return invite;
  }

  private touch(invite: InviteRow) {
    if (invite.lastActiveAt && Date.now() - new Date(invite.lastActiveAt).getTime() < 60_000) return;
    void this.prisma.translatorInvite
      .update({ where: { id: invite.id }, data: { lastActiveAt: new Date() } })
      .catch(() => undefined);
  }

  // ── widok tłumacza ─────────────────────────────────────────────────────────────────────

  private attentionFor(c: LoadedCatalog, invite: InviteRow): Map<string, string> {
    const out = new Map<string, string>();
    const fromFile = c.catalog.attention?.[invite.lang as TrLang] ?? [];
    const own = Array.isArray(invite.attention) ? (invite.attention as Array<{ id?: unknown; note?: unknown }>) : [];
    for (const a of [...fromFile, ...own]) {
      if (a && typeof a.id === 'string' && c.byId.has(a.id) && !out.has(a.id)) out.set(a.id, String(a.note ?? ''));
    }
    return out;
  }

  /** Najnowszy wiersz na frazę: szkic ma pierwszeństwo, potem najświeższa tura. */
  private latestRows(rows: ProposalRow[]): Map<string, ProposalRow> {
    const out = new Map<string, ProposalRow>();
    const sorted = [...rows].sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime());
    for (const r of sorted) {
      const prev = out.get(r.phraseId);
      if (prev && prev.slot === 'draft' && r.slot !== 'draft') continue;
      out.set(r.phraseId, r);
    }
    return out;
  }

  private rowView(c: LoadedCatalog, r: ProposalRow, roundNo: Map<string, number>) {
    const state = trProposalState(r, this.current(c.byId.get(r.phraseId), r.lang));
    return {
      proposal: r.proposal, comment: r.comment, reviewed: r.reviewed, base: r.base, status: state,
      round: r.slot === 'draft' ? null : (roundNo.get(r.slot) ?? null),
      rejectReason: state === 'REJECTED' ? (r.rejectReason ?? '') : undefined,
      updatedAt: r.updatedAt,
    };
  }

  async translatorView(key: unknown, ip: string) {
    const invite = await this.inviteByKey(key, ip);
    const c = this.requireCatalog();
    const lang = invite.lang as TrLang;
    const [rows, rounds] = await Promise.all([
      this.prisma.translationProposal.findMany({ where: { inviteId: invite.id } }) as Promise<ProposalRow[]>,
      this.prisma.translationRound.findMany({ where: { inviteId: invite.id }, orderBy: { no: 'asc' } }) as Promise<RoundRow[]>,
    ]);
    this.touch(invite);
    const roundNo = new Map(rounds.map((r) => [r.id, r.no]));
    const attention = this.attentionFor(c, invite);
    const items = trItemsForLang(c.catalog, lang).map((it) => ({
      id: it.id, kind: it.kind, group: it.group,
      label: it.kind === 'locale' ? it.key : [it.hint, it.file ? `${it.file.split('/').pop()}:${it.line}` : ''].filter(Boolean).join(' · '),
      en: it.values.en ?? null, pl: it.values.pl ?? null, cur: it.values[lang] ?? null,
      staff: trIsStaff(it, lang) || undefined, readonly: it.readonly || undefined, occ: it.occ && it.occ > 1 ? it.occ : undefined,
      attention: attention.has(it.id) ? attention.get(it.id) : undefined,
    }));
    const latest = this.latestRows(rows);
    const rowMap: Record<string, ReturnType<TranslationsService['rowView']>> = {};
    for (const [id, r] of latest) if (c.byId.has(id)) rowMap[id] = this.rowView(c, r, roundNo);
    const groups: Record<string, { pl: string; en: string; order: number }> = {};
    for (const it of items) if (!groups[it.group]) { const g = c.catalog.groups[it.group]; groups[it.group] = { pl: g?.pl ?? it.group, en: g?.en ?? it.group, order: g?.order ?? 9999 }; }
    return {
      invite: { lang, name: invite.name, locked: !!invite.lockedAt, lockedAt: invite.lockedAt },
      catalog: { hash: c.catalog.hash },
      limits: { text: TR_MAX_TEXT, comment: TR_MAX_COMMENT, note: TR_MAX_NOTE },
      groups, items, rows: rowMap,
      generalNote: invite.generalNote,
      rounds: rounds.map((r) => ({ no: r.no, status: r.status, fixes: r.fixes, comments: r.comments, generalNote: r.generalNote, submittedAt: r.submittedAt, deployedAt: r.deployedAt })),
      serverTime: new Date().toISOString(),
    };
  }

  /** Wartości pozostałych języków (przełącznik „pokaż też IT / KO / ZH”). */
  async translatorOthers(key: unknown, ip: string) {
    const invite = await this.inviteByKey(key, ip);
    const c = this.requireCatalog();
    const others = (['it', 'ko', 'zh', 'pl', 'en'] as const).filter((l) => l !== invite.lang && l !== 'en' && l !== 'pl');
    const values: Record<string, Record<string, string>> = {};
    for (const it of trItemsForLang(c.catalog, invite.lang)) {
      const v: Record<string, string> = {};
      for (const l of others) if (typeof it.values[l] === 'string') v[l] = it.values[l] as string;
      if (Object.keys(v).length) values[it.id] = v;
    }
    return { langs: others, values };
  }

  private writable(invite: InviteRow) {
    if (invite.lockedAt) throw fail(HttpStatus.CONFLICT, 'LOCKED', 'You have already handed in your corrections. Use “Reopen” to continue working.');
    if (!this.allowWrite(invite.id)) throw fail(HttpStatus.TOO_MANY_REQUESTS, 'RATE', 'Too many changes in a short time. Please wait a minute.');
  }

  /** Autozapis jednej pozycji (szkic). Puste wszystko albo `clear` = usunięcie szkicu („cofnij moją poprawkę”). */
  async saveItem(key: unknown, ip: string, body: { phraseId?: unknown; proposal?: unknown; comment?: unknown; reviewed?: unknown; base?: unknown; clear?: unknown }) {
    const invite = await this.inviteByKey(key, ip);
    this.writable(invite);
    const c = this.requireCatalog();
    const phraseId = body?.phraseId;
    if (!isTrPhraseId(phraseId)) throw new BadRequestException('Unknown phrase.');
    const item = c.byId.get(phraseId);
    if (!item || trEditable(item, invite.lang) === 'NO_LANG') throw new BadRequestException('Unknown phrase.');
    const current = trCurrent(item, invite.lang);
    if (typeof body.base === 'string' && body.base !== current) {
      throw fail(HttpStatus.CONFLICT, 'PHRASE_CHANGED', 'This phrase has been updated on the website since you opened the page. Please reload and check it again.', { current });
    }
    if (typeof body.proposal === 'string' && body.proposal.length > TR_MAX_TEXT) throw fail(HttpStatus.BAD_REQUEST, 'TOO_LONG', VALIDATION_EN.TOO_LONG);
    if (typeof body.comment === 'string' && body.comment.length > TR_MAX_COMMENT) throw fail(HttpStatus.BAD_REQUEST, 'COMMENT_TOO_LONG', `The comment is too long (max ${TR_MAX_COMMENT} characters).`);
    let proposal = body.clear ? '' : trCleanText(body.proposal, TR_MAX_TEXT);
    const comment = body.clear ? '' : trCleanText(body.comment, TR_MAX_COMMENT).trim();
    let reviewed = !body.clear && body.reviewed === true;
    if (!proposal.trim()) proposal = '';
    if (proposal) {
      const v = trValidateProposal(item, invite.lang, proposal);
      if (v.code === 'SAME') { proposal = ''; reviewed = true; }
      else if (!v.ok) throw fail(HttpStatus.BAD_REQUEST, v.code, VALIDATION_EN[v.code] ?? 'The text cannot be saved.', { missing: v.missing, extra: v.extra, expected: v.expected });
    }
    const where = { inviteId_phraseId_slot: { inviteId: invite.id, phraseId, slot: 'draft' } };
    if (!proposal && !comment && !reviewed) {
      await this.prisma.translationProposal.deleteMany({ where: { inviteId: invite.id, phraseId, slot: 'draft' } });
      this.touch(invite);
      return { ok: true, row: null };
    }
    const data = { base: current, proposal, comment, reviewed, status: 'DRAFT', rejectReason: null, decidedAt: null };
    const row = (await this.prisma.translationProposal.upsert({
      where, update: data, create: { inviteId: invite.id, phraseId, lang: invite.lang, slot: 'draft', ...data },
    })) as ProposalRow;
    this.touch(invite);
    return { ok: true, row: this.rowView(c, row, new Map()) };
  }

  async saveNote(key: unknown, ip: string, body: { text?: unknown }) {
    const invite = await this.inviteByKey(key, ip);
    this.writable(invite);
    if (typeof body?.text === 'string' && body.text.length > TR_MAX_NOTE) throw fail(HttpStatus.BAD_REQUEST, 'TOO_LONG', `The note is too long (max ${TR_MAX_NOTE} characters).`);
    const text = trCleanText(body?.text, TR_MAX_NOTE);
    await this.prisma.translatorInvite.update({ where: { id: invite.id }, data: { generalNote: text, lastActiveAt: new Date() } });
    return { ok: true, generalNote: text };
  }

  /** „Gotowe — przekazuję poprawki”: nowa tura, szkice z treścią → zgłoszone, strona do odczytu, mail do organizatora. */
  async submit(key: unknown, ip: string) {
    const invite = await this.inviteByKey(key, ip);
    this.writable(invite);
    const c = this.requireCatalog();
    const drafts = (await this.prisma.translationProposal.findMany({ where: { inviteId: invite.id, slot: 'draft' } })) as ProposalRow[];
    const live = drafts.filter((r) => c.byId.has(r.phraseId));
    const stale = live.filter((r) => r.proposal && trProposalState(r, this.current(c.byId.get(r.phraseId), r.lang)) === 'STALE');
    const already = live.filter((r) => r.proposal && trProposalState(r, this.current(c.byId.get(r.phraseId), r.lang)) === 'DEPLOYED');
    const skip = new Set([...stale, ...already].map((r) => r.id));
    const send = live.filter((r) => !skip.has(r.id) && (r.proposal || r.comment));
    const fixes = send.filter((r) => r.proposal).length;
    const comments = send.filter((r) => r.comment).length;
    const note = invite.generalNote.trim();
    if (!fixes && !comments && !note) {
      throw fail(HttpStatus.BAD_REQUEST, 'NOTHING', stale.length
        ? 'There is nothing to hand in: your remaining suggestions refer to phrases that have changed in the meantime. Please review them first.'
        : 'There is nothing to hand in yet — no corrections, comments or general note.');
    }
    const no = (await this.prisma.translationRound.count({ where: { inviteId: invite.id } })) + 1;
    const readKey = newTranslationKey();
    const round = (await this.prisma.translationRound.create({
      data: {
        inviteId: invite.id, no, lang: invite.lang, status: 'WAITING', fixes, comments, generalNote: note,
        readKey, readKeyExpiresAt: new Date(Date.now() + TR_READ_KEY_DAYS * 86_400_000),
      },
    })) as RoundRow;
    for (const r of send) {
      if (r.proposal) {
        // wcześniejsza, jeszcze niewdrożona propozycja tego tłumacza do tej samej frazy przestaje obowiązywać
        await this.prisma.translationProposal.updateMany({
          where: { inviteId: invite.id, phraseId: r.phraseId, status: 'SUBMITTED', slot: { not: 'draft' } },
          data: { status: 'STALE', rejectReason: 'Zastąpiona nowszą propozycją tego tłumacza.', decidedAt: new Date() },
        });
      }
      await this.prisma.translationProposal.update({ where: { id: r.id }, data: { slot: round.id, status: 'SUBMITTED' } });
    }
    await this.prisma.translatorInvite.update({ where: { id: invite.id }, data: { lockedAt: new Date(), generalNote: '', lastActiveAt: new Date() } });
    this.logger.log(`Tura ${round.id} (nr ${no}, ${invite.lang}) zgłoszona: poprawki ${fixes}, komentarze ${comments}, uwaga ogólna ${note ? 1 : 0}`);
    const mail = this.roundMail(invite, round);
    let mailStatus = 'SKIPPED';
    const to = (this.config.get<string>('MAIL_REPLY_TO') ?? '').trim();
    if (!to) {
      this.logger.warn(`Tura ${round.id} gotowa, ale MAIL_REPLY_TO nie jest ustawiony — brak adresu organizatora (znacznik w panelu i tak się pojawi).`);
    } else {
      try {
        mailStatus = await this.notifications.sendMail({ to, type: 'TRANSLATION_ROUND_READY', locale: 'pl', data: { subject: mail.subject, text: mail.text, roundId: round.id } });
      } catch (e) {
        mailStatus = 'FAILED';
        this.logger.error(`Mail o turze ${round.id} nie wyszedł: ${(e as Error).message}`);
      }
    }
    return { ok: true, round: { no, fixes, comments, generalNote: !!note, submittedAt: round.submittedAt }, staleLeft: stale.length, mail: mailStatus };
  }

  /** Adres API widziany z zewnątrz (do adresu eksportu w mailu). */
  private apiBase(): string {
    const raw = (this.config.get<string>('PUBLIC_API_URL') ?? this.config.get<string>('RENDER_EXTERNAL_URL') ?? '').trim() || 'https://icpe-api.onrender.com';
    const prefix = (process.env.API_PREFIX ?? '').replace(/^\/+|\/+$/g, '');
    return `${raw.replace(/\/+$/, '')}${prefix ? `/${prefix}` : ''}`;
  }
  private exportPath(round: RoundRow): string | null {
    return round.readKey && round.status === 'WAITING' ? `/translations/export/${round.id}?k=${round.readKey}` : null;
  }
  private command(invite: Pick<InviteRow, 'name'> | null, round: RoundRow, withUrl: boolean): string {
    const p = this.exportPath(round);
    return trClaudeCommand({
      roundId: round.id, no: round.no, lang: round.lang, author: invite?.name || undefined,
      fixes: round.fixes, comments: round.comments, notes: round.generalNote ? 1 : 0,
      exportUrl: withUrl && p ? `${this.apiBase()}${p}` : undefined,
    });
  }

  /** Temat i treść maila do organizatora (zwykły tekst; imię tłumacza i liczby — bez treści propozycji). */
  roundMail(invite: Pick<InviteRow, 'name' | 'lang'>, round: RoundRow): { subject: string; text: string } {
    const lang = isTrLang(invite.lang) ? TR_LANG_NAMES[invite.lang].pl : invite.lang;
    const parts = [trFixesPl(round.fixes), trCommentsPl(round.comments), trNotesPl(round.generalNote ? 1 : 0)];
    const text = [
      `Tłumacz${invite.name ? ` ${invite.name}` : ''} (język: ${lang}) oznaczył turę poprawek jako gotową.`,
      `Tura nr ${round.no}: ${parts.join(', ')}.`,
      '',
      `Podgląd w panelu: ${publicAppUrl()}/admin#tlumaczenia (Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”).`,
      '',
      'Polecenie dla Claude — skopiuj do rozmowy z asystentem:',
      '────────',
      this.command(invite, round, true),
      '────────',
      '',
      `Adres eksportu zawiera klucz tylko do odczytu; działa ${TR_READ_KEY_DAYS} dni albo do oznaczenia tury jako wdrożonej.`,
      'Gdy asystent nie może pobrać adresu: w panelu „Pobierz eksport JSON” i wrzuć plik do rozmowy.',
      'Poprawki nie są jeszcze widoczne na stronie — wejdą po wdrożeniu.',
    ].join('\n');
    return { subject: trMailSubject(invite.lang, round.fixes), text };
  }

  async reopen(key: unknown, ip: string) {
    const invite = await this.inviteByKey(key, ip);
    if (!this.allowWrite(invite.id)) throw fail(HttpStatus.TOO_MANY_REQUESTS, 'RATE', 'Too many changes in a short time. Please wait a minute.');
    await this.prisma.translatorInvite.update({ where: { id: invite.id }, data: { lockedAt: null, lastActiveAt: new Date() } });
    return { ok: true };
  }

  // ── eksport ────────────────────────────────────────────────────────────────────────────

  private async buildExport(c: LoadedCatalog, round: RoundRow, invite: Pick<InviteRow, 'name'> | null, includeAll: boolean): Promise<TrExport> {
    const rows = (await this.prisma.translationProposal.findMany({ where: { slot: round.id } })) as ProposalRow[];
    const sameLang = (await this.prisma.translationProposal.findMany({ where: { lang: round.lang, proposal: { not: '' } } })) as ProposalRow[];
    const conflicts = trConflicts(sameLang);
    const poprawki: TrExportEntry[] = [];
    const pominiete: TrExport['pominiete'] = [];
    const order = new Map(c.catalog.items.map((it, n) => [it.id, n]));
    rows.sort((a, b) => (order.get(a.phraseId) ?? 1e9) - (order.get(b.phraseId) ?? 1e9));
    for (const r of rows) {
      const item = c.byId.get(r.phraseId);
      const active = r.status === 'SUBMITTED' || (includeAll && r.status === 'DEPLOYED');
      if (!active) {
        pominiete.push({ id: r.phraseId, status: r.status, powod: r.rejectReason ?? (r.status === 'DEPLOYED' ? 'już wdrożona' : r.status === 'STALE' ? 'fraza zmieniła się po propozycji tłumacza' : '') });
        continue;
      }
      const e: TrExportEntry = {
        id: r.phraseId, jezyk: r.lang, bylo: r.base, ma_byc: r.proposal ? r.proposal : null, komentarz: r.comment, autor: invite?.name ?? '', status: r.status,
      };
      if (r.proposal && conflicts.has(trConflictKey(r.lang, r.phraseId))) e.konflikt = true;
      if (item?.kind === 'locale') e.klucz = item.key;
      else if (item) { e.plik = item.file; e.wiersz = item.line; if (item.occ && item.occ > 1) e.wystapien = item.occ; }
      poprawki.push(e);
    }
    return {
      format: 'icpe-translation-fixes', wersja: 1,
      tura: { id: round.id, nr: round.no, jezyk: round.lang, autor: invite?.name ?? '', zgloszona: new Date(round.submittedAt).toISOString(), status: round.status },
      katalog: c.catalog.hash, poprawki, uwagi_ogolne: round.generalNote ? [round.generalNote] : [], pominiete,
    };
  }

  /** Publiczny eksport tury dla asystenta: zły klucz / nieznana tura → 404; tura wdrożona albo klucz po terminie → 410. */
  async publicExport(roundId: unknown, key: unknown, ip: string): Promise<TrExport> {
    const who = ip || 'unknown';
    this.guard(who);
    if (typeof roundId !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(roundId) || !isTrKeyFormat(key)) {
      this.failed(who);
      throw notFound();
    }
    const round = (await this.prisma.translationRound.findUnique({ where: { id: roundId } })) as RoundRow | null;
    if (!round || !round.readKey || !safeKeyEqual(round.readKey, key)) {
      this.failed(who);
      throw notFound();
    }
    if (round.status !== 'WAITING' || !round.readKeyExpiresAt || new Date(round.readKeyExpiresAt).getTime() < Date.now()) {
      throw new HttpException('Gone', HttpStatus.GONE);
    }
    const c = this.requireCatalog();
    await this.refreshStatuses();
    const fresh = (await this.prisma.translationRound.findUnique({ where: { id: roundId } })) as RoundRow | null;
    if (!fresh || fresh.status !== 'WAITING') throw new HttpException('Gone', HttpStatus.GONE);
    const invite = (await this.prisma.translatorInvite.findUnique({ where: { id: round.inviteId } })) as InviteRow | null;
    return this.buildExport(c, fresh, invite, false);
  }

  // ── automatyczne statusy ───────────────────────────────────────────────────────────────

  /**
   * Zgłoszone propozycje: wartość w katalogu = propozycja → „wdrożona”; wartość ≠ widziana przez tłumacza → „nieaktualna”.
   * Tura, w której wszystkie propozycje są rozstrzygnięte → „wdrożona”. `front` = wartości `locale:*` z wdrożonego frontu.
   */
  async refreshStatuses(front?: Map<string, string>): Promise<{ deployed: number; stale: number; rounds: number }> {
    const c = this.cat();
    const out = { deployed: 0, stale: 0, rounds: 0 };
    if (!c.catalog.items.length) return out;
    const open = (await this.prisma.translationProposal.findMany({ where: { status: 'SUBMITTED', proposal: { not: '' } } })) as ProposalRow[];
    for (const r of open) {
      const item = c.byId.get(r.phraseId);
      if (!item) continue; // fraza zniknęła z katalogu — zostaje do decyzji człowieka
      const st: TrProposalStatus = trProposalState(r, this.current(item, r.lang, front));
      if (st === 'DEPLOYED' || st === 'STALE') {
        await this.prisma.translationProposal.update({
          where: { id: r.id },
          data: { status: st, decidedAt: new Date(), rejectReason: st === 'STALE' ? 'Fraza zmieniła się w repo po propozycji tłumacza.' : null },
        });
        if (st === 'DEPLOYED') out.deployed += 1; else out.stale += 1;
      }
    }
    const waiting = (await this.prisma.translationRound.findMany({ where: { status: 'WAITING' } })) as RoundRow[];
    for (const round of waiting) {
      const rows = (await this.prisma.translationProposal.findMany({ where: { slot: round.id, proposal: { not: '' } } })) as ProposalRow[];
      if (trRoundState(rows.map((r) => r.status)) === 'DEPLOYED') {
        await this.prisma.translationRound.update({ where: { id: round.id }, data: { status: 'DEPLOYED', deployedAt: new Date() } });
        out.rounds += 1;
      }
    }
    if (out.deployed || out.stale || out.rounds) this.logger.log(`Statusy tłumaczeń: wdrożone ${out.deployed}, nieaktualne ${out.stale}, tury zamknięte ${out.rounds}`);
    return out;
  }

  // ── panel ──────────────────────────────────────────────────────────────────────────────

  private inviteAdminView(c: LoadedCatalog, i: InviteRow, rows: ProposalRow[], rounds: RoundRow[]) {
    const mine = [...this.latestRows(rows.filter((r) => r.inviteId === i.id)).values()].filter((r) => c.byId.has(r.phraseId));
    const items = c.catalog.items.length ? trItemsForLang(c.catalog, i.lang) : [];
    const progress = trProgress(items, i.lang, mine.map((r) => ({ ...r, status: trProposalState(r, this.current(c.byId.get(r.phraseId), r.lang)) })));
    const drafts = rows.filter((r) => r.inviteId === i.id && r.slot === 'draft' && (r.proposal || r.comment)).length;
    return {
      id: i.id, key: i.key, path: `/tlumaczenia/${i.key}`, lang: i.lang, name: i.name, email: i.email, enabled: i.enabled,
      locked: !!i.lockedAt, lastActiveAt: i.lastActiveAt, createdAt: i.createdAt,
      attention: Array.isArray(i.attention) ? (i.attention as Array<{ id: string; note: string }>) : [],
      progress, drafts, rounds: rounds.filter((r) => r.inviteId === i.id).length,
    };
  }

  private roundAdminView(round: RoundRow, invites: InviteRow[]) {
    const invite = invites.find((i) => i.id === round.inviteId) ?? null;
    return {
      id: round.id, no: round.no, lang: round.lang, status: round.status, fixes: round.fixes, comments: round.comments,
      hasNote: !!round.generalNote, author: invite?.name ?? '', submittedAt: round.submittedAt, deployedAt: round.deployedAt,
      readKeyExpiresAt: round.readKeyExpiresAt,
      exportPath: round.readKeyExpiresAt && new Date(round.readKeyExpiresAt).getTime() > Date.now() ? this.exportPath(round) : null,
    };
  }

  /** Lista zaproszeń i tur + liczba tur czekających. Przy okazji odświeża automatyczne statusy (wg katalogu API). */
  async overview() {
    const c = this.cat();
    await this.refreshStatuses().catch((e: Error) => this.logger.warn(`Odświeżenie statusów nie powiodło się: ${e.message}`));
    const [invites, rounds, rows] = await Promise.all([
      this.prisma.translatorInvite.findMany({ orderBy: { createdAt: 'asc' } }) as Promise<InviteRow[]>,
      this.prisma.translationRound.findMany({ orderBy: { submittedAt: 'desc' } }) as Promise<RoundRow[]>,
      this.prisma.translationProposal.findMany() as Promise<ProposalRow[]>,
    ]);
    // frazy `locale:*` z otwartymi propozycjami — panel odeśle ich wartości z WDROŻONEGO frontu (POST …/sync)
    const pendingLocale = rows
      .filter((r) => r.status === 'SUBMITTED' && r.proposal && r.phraseId.startsWith('locale:'))
      .map((r) => ({ id: r.phraseId, lang: r.lang }));
    const s = c.catalog.stats;
    return {
      waiting: rounds.filter((r) => r.status === 'WAITING').length,
      invites: invites.map((i) => this.inviteAdminView(c, i, rows, rounds)),
      rounds: rounds.map((r) => this.roundAdminView(r, invites)),
      pendingLocale,
      catalog: { hash: c.catalog.hash, source: c.source, total: s.total, locale: s.locale, mail: s.mail, shared: s.shared, unparsed: s.unparsed },
      appUrl: publicAppUrl(),
    };
  }

  /** Sam licznik do znacznika w menu panelu. */
  async badge() {
    return { waiting: await this.prisma.translationRound.count({ where: { status: 'WAITING' } }) };
  }

  /** Panel przysyła wartości `locale:*` ze swojej (wdrożonej) wersji frontu → automatyczne „wdrożone” / „nieaktualne”. */
  async sync(body: { values?: unknown }) {
    const front = new Map<string, string>();
    const list = Array.isArray(body?.values) ? (body.values as Array<{ id?: unknown; lang?: unknown; value?: unknown }>).slice(0, 5000) : [];
    for (const v of list) {
      if (isTrPhraseId(v?.id) && String(v.id).startsWith('locale:') && isTrLang(v?.lang) && typeof v?.value === 'string' && v.value.length <= 8000) front.set(`${v.lang}|${v.id}`, v.value);
    }
    return this.refreshStatuses(front);
  }

  async createInvite(body: { lang?: unknown; name?: unknown; email?: unknown }) {
    if (!isTrLang(body?.lang)) throw new BadRequestException('Wybierz język: pl, en, it, ko albo zh.');
    const name = trCleanText(body?.name, TR_MAX_NAME).replace(/\n/g, ' ').trim();
    if (!name) throw new BadRequestException('Podaj imię tłumacza (zobaczy je w nagłówku strony).');
    const email = trCleanText(body?.email, 200).trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Niepoprawny adres e-mail.');
    const row = (await this.prisma.translatorInvite.create({ data: { key: newTranslationKey(), lang: body.lang, name, email: email || null, enabled: true } })) as InviteRow;
    this.invites = null;
    this.logger.log(`Zaproszenie tłumacza ${row.id} (${row.lang}) utworzone`);
    return this.inviteAdminView(this.cat(), row, [], []);
  }

  async updateInvite(id: string, body: { enabled?: unknown; name?: unknown; email?: unknown; attention?: unknown }) {
    const row = (await this.prisma.translatorInvite.findUnique({ where: { id } })) as InviteRow | null;
    if (!row) throw new NotFoundException('Nie ma takiego zaproszenia.');
    const data: Record<string, unknown> = {};
    if (typeof body?.enabled === 'boolean') data.enabled = body.enabled;
    if (typeof body?.name === 'string') {
      const name = trCleanText(body.name, TR_MAX_NAME).replace(/\n/g, ' ').trim();
      if (!name) throw new BadRequestException('Imię tłumacza nie może być puste.');
      data.name = name;
    }
    if (typeof body?.email === 'string') {
      const email = trCleanText(body.email, 200).trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Niepoprawny adres e-mail.');
      data.email = email || null;
    }
    if (Array.isArray(body?.attention)) {
      const c = this.cat();
      const list: Array<{ id: string; note: string }> = [];
      const unknown: string[] = [];
      for (const a of (body.attention as Array<{ id?: unknown; note?: unknown }>).slice(0, 200)) {
        if (!isTrPhraseId(a?.id)) continue;
        if (c.catalog.items.length && !c.byId.has(a.id)) { unknown.push(a.id); continue; }
        if (!list.some((x) => x.id === a.id)) list.push({ id: a.id, note: trCleanText(a.note, 600).trim() });
      }
      if (unknown.length) throw new BadRequestException(`Nie ma takich fraz w katalogu: ${unknown.slice(0, 5).join(', ')}`);
      data.attention = list;
    }
    await this.prisma.translatorInvite.update({ where: { id }, data });
    this.invites = null;
    return { ok: true };
  }

  async rotateInviteKey(id: string) {
    const row = (await this.prisma.translatorInvite.findUnique({ where: { id } })) as InviteRow | null;
    if (!row) throw new NotFoundException('Nie ma takiego zaproszenia.');
    const key = newTranslationKey();
    await this.prisma.translatorInvite.update({ where: { id }, data: { key } });
    this.invites = null;
    this.logger.log(`Zaproszenie tłumacza ${id}: nowy klucz`);
    return { ok: true, key, path: `/tlumaczenia/${key}` };
  }

  /** Podgląd tury: tabela było → propozycja → komentarz, autor, konflikty; eksport JSON i polecenie dla Claude. */
  async roundDetail(id: string) {
    const c = this.cat();
    const round = (await this.prisma.translationRound.findUnique({ where: { id } })) as RoundRow | null;
    if (!round) throw new NotFoundException('Nie ma takiej tury.');
    const invites = (await this.prisma.translatorInvite.findMany()) as InviteRow[];
    const invite = invites.find((i) => i.id === round.inviteId) ?? null;
    const rows = (await this.prisma.translationProposal.findMany({ where: { slot: round.id } })) as ProposalRow[];
    const sameLang = (await this.prisma.translationProposal.findMany({ where: { lang: round.lang, proposal: { not: '' } } })) as ProposalRow[];
    const conflicts = trConflicts(sameLang);
    const order = new Map(c.catalog.items.map((it, n) => [it.id, n]));
    rows.sort((a, b) => (order.get(a.phraseId) ?? 1e9) - (order.get(b.phraseId) ?? 1e9));
    const view = rows.map((r) => {
      const item = c.byId.get(r.phraseId);
      const conflict = !!r.proposal && conflicts.has(trConflictKey(r.lang, r.phraseId));
      const group = item ? c.catalog.groups[item.group] : undefined;
      return {
        id: r.id, phraseId: r.phraseId, lang: r.lang, base: r.base, proposal: r.proposal, comment: r.comment, status: r.status,
        rejectReason: r.rejectReason, current: item ? trCurrent(item, r.lang) : null, en: item?.values.en ?? null, pl: item?.values.pl ?? null,
        context: group?.pl ?? '', missing: !item,
        conflict,
        others: conflict
          ? sameLang.filter((o) => o.phraseId === r.phraseId && o.inviteId !== r.inviteId && o.status !== 'REJECTED' && o.status !== 'STALE' && o.status !== 'DEPLOYED')
            .map((o) => ({ author: invites.find((i) => i.id === o.inviteId)?.name ?? '', proposal: o.proposal, status: o.status }))
          : [],
      };
    });
    const exp = c.catalog.items.length ? await this.buildExport(c, round, invite, false) : null;
    return {
      round: { ...this.roundAdminView(round, invites), generalNote: round.generalNote },
      rows: view,
      export: exp,
      command: this.command(invite, round, false),
      exportFileName: `tlumaczenia-${round.lang}-tura-${round.no}-${round.id.slice(-6)}.json`,
    };
  }

  /** Klucz odczytu eksportu tury: istniejący ważny albo nowy na 14 dni (tylko tura czekająca). */
  async ensureReadKey(id: string) {
    const round = (await this.prisma.translationRound.findUnique({ where: { id } })) as RoundRow | null;
    if (!round) throw new NotFoundException('Nie ma takiej tury.');
    const invite = (await this.prisma.translatorInvite.findUnique({ where: { id: round.inviteId } })) as InviteRow | null;
    if (round.status !== 'WAITING') return { exportPath: null, command: this.command(invite, round, false) };
    let cur = round;
    if (!round.readKey || !round.readKeyExpiresAt || new Date(round.readKeyExpiresAt).getTime() < Date.now() + 86_400_000) {
      cur = (await this.prisma.translationRound.update({
        where: { id }, data: { readKey: newTranslationKey(), readKeyExpiresAt: new Date(Date.now() + TR_READ_KEY_DAYS * 86_400_000) },
      })) as RoundRow;
    }
    return { exportPath: this.exportPath(cur), readKeyExpiresAt: cur.readKeyExpiresAt, command: this.command(invite, cur, false) };
  }

  async rejectProposal(id: string, body: { reason?: unknown; undo?: unknown }) {
    const row = (await this.prisma.translationProposal.findUnique({ where: { id } })) as ProposalRow | null;
    if (!row || row.slot === 'draft') throw new NotFoundException('Nie ma takiej zgłoszonej propozycji.');
    if (body?.undo === true) {
      if (row.status !== 'REJECTED') throw new BadRequestException('Ta propozycja nie jest odrzucona.');
      await this.prisma.translationProposal.update({ where: { id }, data: { status: 'SUBMITTED', rejectReason: null, decidedAt: null } });
    } else {
      if (row.status !== 'SUBMITTED') throw new BadRequestException('Odrzucić można tylko propozycję zgłoszoną i jeszcze niewdrożoną.');
      const reason = trCleanText(body?.reason, 500).trim();
      if (!reason) throw new BadRequestException('Podaj powód odrzucenia (tłumacz go zobaczy).');
      await this.prisma.translationProposal.update({ where: { id }, data: { status: 'REJECTED', rejectReason: reason, decidedAt: new Date() } });
    }
    await this.refreshStatuses();
    return { ok: true };
  }

  /** Ręczne „Oznacz turę jako wdrożoną”: zgłoszone propozycje tury → wdrożone, klucz odczytu przestaje działać. */
  async markRoundDeployed(id: string) {
    const round = (await this.prisma.translationRound.findUnique({ where: { id } })) as RoundRow | null;
    if (!round) throw new NotFoundException('Nie ma takiej tury.');
    if (round.status === 'DEPLOYED') return { ok: true };
    await this.prisma.translationProposal.updateMany({ where: { slot: id, status: 'SUBMITTED' }, data: { status: 'DEPLOYED', decidedAt: new Date() } });
    await this.prisma.translationRound.update({ where: { id }, data: { status: 'DEPLOYED', deployedAt: new Date() } });
    this.logger.log(`Tura ${id} oznaczona ręcznie jako wdrożona`);
    return { ok: true };
  }
}
