import { useCallback, useEffect, useState } from 'react';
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
import { WebRtc } from './pages/WebRtc';
import { ErrorNote, Logo, Spinner, useTick } from './ui';

const PAGES = [
  { id: 'overview', label: 'Overview' },
  { id: 'setup', label: 'Setup Center' },
  { id: 'domains', label: 'Domains & SSL' },
  { id: 'network', label: 'Network & VPN' },
  { id: 'network-planner', label: 'Network Planner' },
  { id: 'vpn', label: 'VPN Manager' },
  { id: 'firewall', label: 'Firewall' },
  { id: 'hardware', label: 'Hardware Connection Center' },
  { id: 'mikrotik', label: 'MikroTik Manager' },
  { id: 'downloads', label: 'Downloads Center' },
  { id: 'sip', label: 'SIP' },
  { id: 'calls', label: 'Calls' },
  { id: 'ivr', label: 'IVR' },
  { id: 'ai-providers', label: 'AI providers' },
  { id: 'ai-agents', label: 'AI agents' },
  { id: 'translation', label: 'Translation' },
  { id: 'ai-sessions', label: 'AI sessions & usage' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'billing', label: 'Billing' },
  { id: 'backups', label: 'Backups' },
  { id: 'updates', label: 'Update Center' },
  { id: 'recovery', label: 'Recovery Center' },
  { id: 'compliance', label: 'Compliance' },
  { id: 'applications', label: 'Applications' },
  { id: 'webrtc', label: 'WebRTC & Devices' },
  { id: 'api', label: 'API reference' },
  { id: 'guides', label: 'Integration guides' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'audit', label: 'Audit log' },
  { id: 'security', label: 'Security' },
] as const;
type PageId = (typeof PAGES)[number]['id'];

function pageFromHash(): PageId {
  // "#/guides/dns" → page "guides" (the rest selects a tab inside the page).
  const id = window.location.hash.replace(/^#\/?/, '').split('/')[0];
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
  useTick(30_000);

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

  async function signOut() {
    try {
      await api('POST', '/auth/logout');
    } finally {
      onSignedOut();
    }
  }

  const absolute = new Date(state.session!.absoluteExpiresAt);
  const minutesLeft = Math.max(0, Math.round((absolute.getTime() - Date.now()) / 60_000));

  const nav = (
    <nav className="space-y-1">
      {PAGES.map((p) => (
        <a
          key={p.id}
          href={`#/${p.id}`}
          onClick={() => setMenuOpen(false)}
          className={`block rounded-lg px-3 py-2 text-sm font-medium ${page === p.id ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'}`}
          aria-current={page === p.id ? 'page' : undefined}
        >
          {p.label}
        </a>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen lg:flex">
      <aside className="hidden w-60 shrink-0 flex-col bg-slate-900 p-4 lg:flex">
        <div className="mb-8 flex items-center gap-2 px-2">
          <Logo />
          <div className="leading-tight">
            <div className="text-sm font-semibold text-white">BetaZen SIP</div>
            <div className="text-xs text-slate-400">Controller</div>
          </div>
        </div>
        {nav}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <button className="btn btn-secondary px-3 lg:hidden" onClick={() => setMenuOpen(!menuOpen)} aria-label="Menu" aria-expanded={menuOpen} aria-controls="mobile-nav">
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
          <div id="mobile-nav" className="bg-slate-900 p-4 lg:hidden">
            {nav}
          </div>
        )}
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6 lg:p-8">
          {page === 'overview' && <Overview />}
          {page === 'setup' && <Setup />}
          {page === 'domains' && <Domains />}
          {page === 'network' && <NetworkOverview />}
          {page === 'network-planner' && <NetworkPlanner />}
          {page === 'vpn' && <VpnManager />}
          {page === 'firewall' && <Firewall />}
          {page === 'hardware' && <HardwareCenter />}
          {page === 'mikrotik' && <MikrotikManager />}
          {page === 'downloads' && <DownloadsCenter />}
          {page === 'sip' && <Sip />}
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
          {page === 'webrtc' && <WebRtc />}
          {page === 'api' && <ApiReference />}
          {page === 'guides' && <Guides />}
          {page === 'jobs' && <Jobs />}
          {page === 'sessions' && <Sessions onSignedOut={onSignedOut} />}
          {page === 'audit' && <Audit />}
          {page === 'security' && <Security />}
        </main>
      </div>
    </div>
  );
}
