import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { dateRangeText } from '@icpe/shared'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatZl(n: number): string {
  return new Intl.NumberFormat('pl-PL').format(Math.round(n)) + ' zł'
}

/** Mapuje kod języka i18n (pl/en/it) na locale BCP-47 do formatowania dat/liczb. */
export function bcp47(lng?: string): string {
  const l = (lng ?? 'pl').slice(0, 2)
  return l === 'en' ? 'en-GB' : l === 'it' ? 'it-IT' : l === 'ko' ? 'ko-KR' : l === 'zh' ? 'zh-CN' : 'pl-PL'
}

/**
 * Zakres dat w bieżącym języku (np. „4 September – 5 September 2026”; zh „2027年8月22日–27日”,
 * ko „2027년 8월 22일–27일”) — reguły w `shared/src/dateRange.ts`.
 */
export function formatDateRange(startIso?: string, endIso?: string, lng?: string): string {
  return dateRangeText(startIso, endIso, lng)
}
