import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, onAuthLost, type AuthState } from './api';
import { Enrollment } from './auth/Enrollment';
import { Login } from './auth/Login';
import { ApiReference } from './pages/ApiReference';
import { AiAgents } from './pages/AiAgents';
import { AiProviders } from './pages/AiProviders';
import { AiSessions } from './pages/AiSessions';
import { Applications } from './pages/Applications';
import { Alerts } from './pages/Alerts';
import { Audit } from './pages/Audit';
import { Backups } from './pages/Backups';
import { Billing } from './pages/Billing';
import { Calls } from './pages/Calls';
import { Compliance } from './pages/Compliance';
import { Domains } from './pages/Domains';
import { DownloadsCenter } from './pages/network/DownloadsCenter';
import { Firewall } from './pages/network/Firewall';
import { HardwareCenter } from './pages/network/HardwareCenter';
import { MikrotikManager } from './pages/network/MikrotikManager';
import { NetworkOverview } from './pages/network/NetworkOverview';
import { NetworkPlanner } from './pages/network/NetworkPlanner';
import { VpnManager } from './pages/network/VpnManager';
import { Guides } from './pages/Guides';
import { Ivr } from './pages/Ivr';
import { Jobs } from './pages/Jobs';
import { Monitoring } from './pages/Monitoring';
import { Overview } from './pages/Overview';
import { Recovery } from './pages/Recovery';
import { Security } from './pages/Security';
import { Sessions } from './pages/Sessions';
import { Setup } from './pages/Setup';
import { Sip } from './pages/Sip';
import { Translation } from './pages/Translation';
import { Updates } from './pages/Updates';
import { StepUpProvider } from './StepUp';
import { SipSecurity } from './pages/SipSecurity';
import { WebRtc } from './pages/WebRtc';
import { WhatsApp } from './pages/WhatsApp'; // Phase 11
import { ErrorNote, Logo, Spinner, useTick } from './ui';
import { NAV_GROUPS, PAGES, pageHref, pageIdFromHash, type PageId } from './nav';
import { Server } from './pages/Server';
import { Ssh } from './pages/Ssh';
import { ConfigCenter } from './pages/ConfigCenter';
import { Diagnostics } from './pages/Diagnostics';

// Documentation Center: loaded on demand so the bundled docs are not shipped with the other pages.
const Docs = lazy(() => import('./pages/Docs').then((m) => ({ default: m.Docs })));
// Integrations group (Bizenly section shell with its lazily loaded sections, WAapi page, other applications).
const BizenlyIntegration = lazy(() => import('./pages/bizenly/BizenlyIntegration').then((m) => ({ default: m.BizenlyIntegration })));
const WaapiIntegration = lazy(() => import('./pages/integrations/WaapiIntegration').then((m) => ({ default: m.WaapiIntegration })));
const OtherApplications = lazy(() => import('./pages/integrations/OtherApplications').then((m) => ({ default: m.OtherApplications })));

function pageFromHash(): PageId {
  // "#/guides/dns" → page "guides" (the rest selects a tab inside the page).
  const id = pageIdFromHash(window.location.hash);
  return (PAGES.find((p) => p.id === id)?.id ?? 'overview') as PageId;
}

export function App() {
  const [state, setState] = useState<AuthState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await api<AuthState>('GET', '/auth/state'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return onAuthLost(() => {
      setNotice('Your session ended. Please sign in again.');
      void refresh();
    });
  }, [refresh]);

  if (!state) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6">
        {error ? (
          <div className="w-full max-w-md">
            <ErrorNote error={error} />
            <button className="btn btn-secondary w-full" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        ) : (
          <Spinner className="h-8 w-8 text-slate-400" />
        )}
      </div>
    );
  }
  if (!state.ownerExists) return <Enrollment onDone={() => void refresh()} />;
  if (!state.authenticated || !state.session) {
    return (
      <Login
        notice={notice}
        onSignedIn={() => {
          setNotice(null);
          void refresh();
        }}
      />
    );
  }
  return (
    <StepUpProvider>
      <Shell state={state} onSignedOut={() => void refresh()} />
    </StepUpProvider>
  );
}

function Shell({ state, onSignedOut }: { state: AuthState; onSignedOut: () => void }) {
  const [page, setPage] = useState<PageId>(pageFromHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  useTick(30_000);

  // <main> is the scroll container, so it would keep its position when another page opens. A layout effect runs before the
  // pages' own effects: a documentation link that scrolls to its heading still wins.
  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [page]);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  // Move focus into the mobile drawer when it opens, and back to its trigger when it closes.
  useEffect(() => {
    if (menuOpen) {
      drawerRef.current?.focus();
      wasOpen.current = true;
    } else if (wasOpen.current) {
      menuButtonRef.current?.focus();
      wasOpen.current = false;
    }
  }, [menuOpen]);

  async function signOut() {
    try {
      await api('POST', '/auth/logout');
    } finally {
      onSignedOut();
    }
  }

  const absolute = new Date(state.session!.absoluteExpiresAt);
  const minutesLeft = Math.max(0, Math.round((absolute.getTime() - Date.now()) / 60_000));

  const labels = new Map<string, string>(PAGES.map((p) => [p.id, p.label]));

  const nav = (
    <nav>
      {NAV_GROUPS.map((group) => (
        <div key={group.title} className="space-y-0.5 pt-4 first:pt-0">
          <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{group.title}</div>
          {group.ids.map((id) => (
            <a
              key={id}
              href={pageHref(id)}
              onClick={() => setMenuOpen(false)}
              className={`block rounded-lg px-3 py-2 text-sm font-medium transition ${page === id ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'}`}
              aria-current={page === id ? 'page' : undefined}
            >
              {labels.get(id)}
            </a>
          ))}
        </div>
      ))}
    </nav>
  );

  const brand = (
    <div className="flex shrink-0 items-center gap-2 border-b border-slate-800/60 px-5 py-4">
      <Logo />
      <div className="leading-tight">
        <div className="text-sm font-semibold text-white">BetaZen SIP</div>
        <div className="text-xs text-slate-400">Controller</div>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden w-64 shrink-0 flex-col bg-slate-900 lg:flex">
        {brand}
        <div className="flex-1 overflow-y-auto scrollbar-slim px-3 py-4">{nav}</div>
      </aside>
      <div className="flex h-dvh min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <button ref={menuButtonRef} className="btn btn-secondary px-3 lg:hidden" onClick={() => setMenuOpen(!menuOpen)} aria-label="Menu" aria-expanded={menuOpen} aria-controls="mobile-nav">
            ☰
          </button>
          <div className="hidden text-xs text-slate-500 sm:block">Session ends in {minutesLeft >= 60 ? `${Math.floor(minutesLeft / 60)}h ${minutesLeft % 60}m` : `${minutesLeft}m`} at the latest</div>
          <div className="flex items-center gap-3">
            <span className="max-w-[9rem] truncate text-sm text-slate-700 sm:max-w-xs" data-testid="owner-email">
              {state.session!.email}
            </span>
            <button className="btn btn-secondary" onClick={signOut}>
              Sign out
            </button>
          </div>
        </header>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden" onClick={() => setMenuOpen(false)} />
            <aside
              id="mobile-nav"
              ref={drawerRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
              className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[80%] flex-col bg-slate-900 outline-none lg:hidden"
            >
              {brand}
              <div className="flex-1 overflow-y-auto scrollbar-slim px-3 py-4">{nav}</div>
            </aside>
          </>
        )}
        <main ref={mainRef} className="flex-1 overflow-y-auto scrollbar-slim">
          <div className="mx-auto w-full max-w-7xl p-4 sm:p-6 lg:p-8">
          {page === 'overview' && <Overview />}
          {page === 'setup' && <Setup />}
          {page === 'server' && <Server />}
          {page === 'ssh' && <Ssh />}
          {page === 'config' && <ConfigCenter />}
          {page === 'diagnostics' && <Diagnostics />}
          {page === 'domains' && <Domains />}
          {page === 'network' && <NetworkOverview />}
          {page === 'network-planner' && <NetworkPlanner />}
          {page === 'vpn' && <VpnManager />}
          {page === 'firewall' && <Firewall />}
          {page === 'hardware' && <HardwareCenter />}
          {page === 'mikrotik' && <MikrotikManager />}
          {page === 'downloads' && <DownloadsCenter />}
          {page === 'sip' && <Sip />}
          {page === 'sip-security' && <SipSecurity />}
          {page === 'calls' && <Calls />}
          {page === 'ivr' && <Ivr />}
          {page === 'ai-providers' && <AiProviders />}
          {page === 'ai-agents' && <AiAgents />}
          {page === 'translation' && <Translation />}
          {page === 'ai-sessions' && <AiSessions />}
          {page === 'monitoring' && <Monitoring />}
          {page === 'alerts' && <Alerts />}
          {page === 'billing' && <Billing />}
          {page === 'backups' && <Backups />}
          {page === 'updates' && <Updates />}
          {page === 'recovery' && <Recovery />}
          {page === 'compliance' && <Compliance />}
          {page === 'applications' && <Applications />}
          {(page === 'integrations-bizenly' || page === 'integrations-waapi' || page === 'integrations-other') && (
            <Suspense fallback={<Spinner className="h-6 w-6 text-slate-400" />}>
              {page === 'integrations-bizenly' && <BizenlyIntegration />}
              {page === 'integrations-waapi' && <WaapiIntegration />}
              {page === 'integrations-other' && <OtherApplications />}
            </Suspense>
          )}
          {page === 'webrtc' && <WebRtc />}
          {page === 'whatsapp' && <WhatsApp />}
          {page === 'api' && <ApiReference />}
          {page === 'guides' && <Guides />}
          {page === 'docs' && (
            <Suspense fallback={<Spinner className="h-6 w-6 text-slate-400" />}>
              <Docs />
            </Suspense>
          )}
          {page === 'jobs' && <Jobs />}
          {page === 'sessions' && <Sessions onSignedOut={onSignedOut} />}
          {page === 'audit' && <Audit />}
          {page === 'security' && <Security />}
          </div>
        </main>
      </div>
    </div>
  );
}
