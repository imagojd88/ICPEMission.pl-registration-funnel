import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { baseCurrency, normalizeCurrency, computePrice, pricingAt, pricingFor, registrationCurrency, warsawDate, PriceInput, PricingConfig } from '../shared';

@Injectable()
export class PricingService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Wycena wg cennika eventu. `at` = dzień, z którego bierzemy poziom cen (early bird / kolejne):
   * dla nowego zgłoszenia dziś, dla istniejącego — data zapisu (cena z dnia rejestracji nie rośnie).
   * `currency` = waluta zgłoszenia: liczymy ze STAŁEGO cennika tej waluty (`pricingFor`); brak albo
   * waluta bez cennika → cennik bazowy eventu. Wynik (`currency`) mówi, w jakiej walucie policzono.
   */
  async quote(input: PriceInput, instanceId?: string, at?: Date | string, currency?: string | null) {
    let config: PricingConfig | undefined;
    if (instanceId) {
      const inst = await this.prisma.eventInstance.findUnique({ where: { id: instanceId } });
      if (!inst) throw new NotFoundException('Instance not found');
      config = inst.pricingConfig as unknown as PricingConfig;
    }
    const localized = pricingFor(config, currency);
    // Zgłoszenie w walucie, której cennika event już nie ma: NIE przeliczamy po cichu z cennika bazowego
    // (zmieniłoby to walutę zgłoszenia) — admin musi uzupełnić cennik albo świadomie zmienić walutę.
    const wanted = normalizeCurrency(currency);
    if (config && wanted && baseCurrency(localized) !== wanted) {
      throw new ConflictException(`To wydarzenie nie ma cennika w walucie ${wanted}, w której jest to zgłoszenie. Uzupełnij cennik ${wanted} w „Edytuj event” ▸ Cennik albo zmień walutę zgłoszenia.`);
    }
    return computePrice(input, localized ? pricingAt(localized, warsawDate(at ?? new Date())) : localized);
  }

  /**
   * Podgląd ceny dla gościa (publiczny `POST /pricing/quote`): walutę wyznacza SERWER z kraju
   * zamieszkania i języka (ta sama reguła co przy zapisie zgłoszenia), nigdy klient.
   */
  async publicQuote(input: PriceInput, instanceId?: string, who?: { countryCode?: string; locale?: string }) {
    if (!instanceId) return this.quote(input);
    const inst = await this.prisma.eventInstance.findUnique({ where: { id: instanceId } });
    if (!inst) throw new NotFoundException('Instance not found');
    const config = inst.pricingConfig as unknown as PricingConfig;
    const currency = registrationCurrency(config, { countryCode: who?.countryCode }, who?.locale);
    return computePrice(input, config ? pricingAt(pricingFor(config, currency), warsawDate()) : config);
  }
}
