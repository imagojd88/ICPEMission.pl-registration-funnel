// Panel admina: zapamiętany wybór eventu — wspólny dla zakładek (Zgłoszenia, Płatności, Obecność,
// Zakwaterowanie, Dashboard, Recepcja), żeby przełączenie zakładki nie wracało do domyślnego eventu.
// Tylko wygoda tej przeglądarki: localStorage bywa niedostępny, więc każdy odczyt i zapis jest w try/catch.
const KEY = 'icpe.admin.selectedEvent'

export function rememberEvent(id: string): void {
  if (!id) return
  try {
    window.localStorage.setItem(KEY, id)
  } catch {
    /* brak localStorage — wybór nie zostanie zapamiętany */
  }
}

/** Zapamiętany event, jeśli nadal jest na liście; w przeciwnym razie `fallback` (dotychczasowy domyślny). */
export function pickRememberedEvent<T extends { id: string }>(list: T[], fallback: string): string {
  try {
    const saved = window.localStorage.getItem(KEY)
    if (saved && list.some((i) => i.id === saved)) return saved
  } catch {
    /* brak localStorage */
  }
  return fallback
}
