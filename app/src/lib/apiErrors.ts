import type { TFunction } from 'i18next'
import { apiErrorText as sharedApiErrorText } from '@icpe/shared'

/**
 * Komunikat błędu API w języku gościa: gdy API podało znany `code`, a locale ma `apierr.<KOD>` — tłumaczenie;
 * inaczej dotychczasowy tekst z API (po polsku). Kody: `shared/src/apiErrors.ts`.
 */
export function apiErrorText(e: unknown, t: TFunction): string {
  if (!(e instanceof Error)) return typeof e === 'string' ? e : ''
  return sharedApiErrorText(e as Error & { code?: unknown; params?: unknown }, (key, params) => t(key, { ...params, defaultValue: '' }))
}
