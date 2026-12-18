import { useState, useEffect } from 'react'
import { AUTH_CHANGED_EVENT, hasValidAdminToken, maybeRenewAdminToken, setAuthToken } from '@/lib/api'
import LoginScreen from '@/components/admin/LoginScreen'
import AdminSidebar from '@/components/admin/AdminSidebar'
import PageHeader from '@/components/admin/PageHeader'
import EmptyModuleState from '@/components/admin/EmptyModuleState'
import DashboardScreen from '@/components/admin/dashboard/DashboardScreen'
import EventsScreen from '@/components/admin/events/EventsScreen'
import RegistrationsScreen from '@/components/admin/registrations/RegistrationsScreen'
import SettingsScreen from '@/components/admin/settings/SettingsScreen'
import AttendanceScreen from '@/components/admin/attendance/AttendanceScreen'
import AccommodationScreen from '@/components/admin/accommodation/AccommodationScreen'
import PaymentsScreen from '@/components/admin/payments/PaymentsScreen'
import DeskActivityScreen from '@/components/admin/desk/DeskActivityScreen'
import CoursesScreen from '@/components/admin/courses/CoursesScreen'
import LibraryScreen from '@/components/admin/library/LibraryScreen'
import IcpebookScreen from '@/components/admin/icpebook/IcpebookScreen'
import HelpScreen, { HELP_HASH } from '@/components/admin/help/HelpScreen'
import PanelVersionBanner from '@/components/admin/PanelVersionBanner'
import TranslationsBadge, { TRANSLATIONS_HASH } from '@/components/admin/settings/TranslationsBadge'
import { markInternalBrowserOnce } from '@/lib/analytics'

type AdminScreen =
  | 'dashboard'
  | 'events'
  | 'library'
  | 'registrations'
  | 'accommodation'
  | 'payments'
  | 'attendance'
  | 'desk'
  | 'courses'
  | 'icpebook'
  | 'settings'
  | 'help'

const SCREEN_TITLES: Record<AdminScreen, { title: string; subtitle?: string }> = {
  dashboard: { title: 'Dashboard', subtitle: 'Jeden event: tempo zapisów, lejek, źródła, pieniądze, pokoje i to, co wymaga uwagi' },
  events: { title: 'Eventy', subtitle: 'Zarządzaj sesjami i edycjami wydarzeń' },
  library: { title: 'Biblioteka', subtitle: 'Goście specjalni i miejsca do wyboru przy tworzeniu eventów' },
  registrations: { title: 'Zgłoszenia', subtitle: 'Przeglądaj i zarządzaj zgłoszeniami uczestników' },
  accommodation: { title: 'Zakwaterowanie', subtitle: 'Zarządzaj pokojami i przydziałami' },
  payments: { title: 'Płatności', subtitle: 'Historia transakcji i rozliczenia' },
  attendance: { title: 'Obecność', subtitle: 'Lista obecności i weryfikacja uczestników' },
  desk: { title: 'Recepcja', subtitle: 'Prośby dodatkowe gości i dziennik działań stanowiska przyjęć' },
  courses: { title: 'Formacja online', subtitle: 'Kursy online: filmy, materiały PDF i dostęp kursantów' },
  icpebook: { title: 'icpebook admin', subtitle: 'Lista mailowa strony książki icpebook.org — zapisy z formularza „Join the email community”' },
  settings: { title: 'Ustawienia', subtitle: 'Konfiguracja systemu i konta' },
  help: { title: 'Pomoc', subtitle: 'Instrukcje dla administratora: recepcja, eventy, zgłoszenia, płatności' },
}

export default function AdminPanel() {
  // Wygasły token = od razu ekran logowania (zamiast panelu, który po chwili sypie błędami 401).
  const [authed, setAuthed] = useState(() => {
    if (hasValidAdminToken()) return true
    setAuthToken(null)
    return false
  })
  // `#tlumaczenia` (link z maila o gotowej turze poprawek) otwiera Ustawienia ▸ Tłumaczenia.
  const [view, setView] = useState<AdminScreen>(() => (window.location.hash.startsWith(HELP_HASH) ? 'help' : window.location.hash === TRANSLATIONS_HASH ? 'settings' : 'dashboard'))
  const [showWizard, setShowWizard] = useState(false)

  useEffect(() => {
    if (authed) {
      document.title = 'Panel administratora — ICPE Mission'
      // Twoje własne wejścia na strony rejestracji (testy) nie liczą się w statystykach PostHog.
      markInternalBrowserOnce()
    }
  }, [authed])

  // 401 z dowolnego zapytania (setAuthToken(null)) → ekran logowania.
  useEffect(() => {
    const onChange = () => setAuthed(hasValidAdminToken())
    window.addEventListener(AUTH_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, onChange)
  }, [])

  // Sesja przesuwna: przedłużaj token przy wejściu, co godzinę i po powrocie do karty.
  useEffect(() => {
    if (!authed) return
    void maybeRenewAdminToken()
    const h = window.setInterval(() => void maybeRenewAdminToken(), 60 * 60 * 1000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void maybeRenewAdminToken()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(h)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [authed])

  function handleLogin() {
    setAuthed(true)
  }

  function handleLogout() {
    setAuthToken(null)
    setAuthed(false)
  }

  function handleNavigate(screen: AdminScreen) {
    setView(screen)
    // Kotwica zakładki „Pomoc” (#pomoc/…) nie zostaje w adresie innych ekranów.
    if (screen !== 'help' && window.location.hash.startsWith(HELP_HASH)) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
    // Close wizard when navigating away from events
    if (screen !== 'events') {
      setShowWizard(false)
    }
  }

  if (!authed) {
    return <LoginScreen onLogin={handleLogin} />
  }

  const { title, subtitle } = SCREEN_TITLES[view]

  function renderContent() {
    switch (view) {
      case 'dashboard':
        return <DashboardScreen onNavigate={handleNavigate} />
      case 'events':
        return (
          <EventsScreen
            showWizard={showWizard}
            onOpenWizard={() => setShowWizard(true)}
            onCloseWizard={() => setShowWizard(false)}
          />
        )
      case 'library':
        return <LibraryScreen />
      case 'registrations':
        return <RegistrationsScreen />
      case 'accommodation':
        return <AccommodationScreen />
      case 'payments':
        return <PaymentsScreen />
      case 'attendance':
        return <AttendanceScreen />
      case 'desk':
        return <DeskActivityScreen />
      case 'courses':
        return <CoursesScreen />
      case 'icpebook':
        return <IcpebookScreen />
      case 'settings':
        return <SettingsScreen onLogout={handleLogout} />
      case 'help':
        return <HelpScreen />
      default:
        return <EmptyModuleState />
    }
  }

  return (
    <div
      className="flex h-screen overflow-hidden"
      style={{ background: 'var(--bg)' }}
    >
      {/* Sidebar */}
      <AdminSidebar
        activeScreen={view}
        onNavigate={handleNavigate}
        onLogout={handleLogout}
      />

      {/* Main content area */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        {/* Nowa wersja panelu na serwerze → nieusuwalny baner + blokada zapisów do odświeżenia */}
        <PanelVersionBanner />
        {/* Tury poprawek od tłumaczy czekające na wdrożenie → Ustawienia ▸ Tłumaczenia */}
        <TranslationsBadge onOpen={() => { handleNavigate('settings'); window.location.hash = TRANSLATIONS_HASH }} />
        {/* Page header — hidden when wizard is open (wizard has its own breadcrumb) */}
        {!(view === 'events' && showWizard) && (
          <PageHeader
            title={title}
            subtitle={subtitle}
          />
        )}

        {/* Scrollable content */}
        <main className="flex-1 overflow-y-auto p-8">
          {renderContent()}
        </main>
      </div>
    </div>
  )
}
