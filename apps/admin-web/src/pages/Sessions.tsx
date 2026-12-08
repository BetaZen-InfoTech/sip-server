import { useEffect, useState } from 'react';
import { api, type SessionRow } from '../api';
import { Badge, ErrorNote, PageHeader, formatTime } from '../ui';

function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function Sessions({ onSignedOut }: { onSignedOut: () => void }) {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    try {
      setRows((await api<{ sessions: SessionRow[] }>('GET', '/sessions')).sessions);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function revoke(s: SessionRow) {
    setNotice(null);
    try {
      await api('POST', `/sessions/${s.id}/revoke`);
      if (s.current) return onSignedOut();
      setNotice('Session signed out.');
      await load();
    } catch (e) {
      setError(e);
    }
  }

  async function revokeOthers() {
    setNotice(null);
    try {
      const r = await api<{ revoked: number }>('POST', '/sessions/revoke-others');
      setNotice(`${r.revoked} other session${r.revoked === 1 ? '' : 's'} signed out.`);
      await load();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageHeader
        title="Sessions"
        description="Browsers currently signed in as the owner. Sessions end after 15 minutes of inactivity and 8 hours at most."
        actions={
          <button className="btn btn-secondary" onClick={revokeOthers} disabled={!rows || rows.length < 2}>
            Sign out all other sessions
          </button>
        }
      />
      <ErrorNote error={error} />
      {notice && <div className="mb-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div>}
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-5 py-3 font-medium">Device</th>
              <th className="px-5 py-3 font-medium">IP address</th>
              <th className="px-5 py-3 font-medium">Signed in</th>
              <th className="px-5 py-3 font-medium">Last active</th>
              <th className="px-5 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows?.map((s) => (
              <tr key={s.id} data-testid="session-row">
                <td className="px-5 py-3">
                  <div className="flex items-center gap-2">
                    {describeAgent(s.userAgent)}
                    {s.current && <Badge tone="blue">This browser</Badge>}
                  </div>
                </td>
                <td className="px-5 py-3 font-mono text-xs">{s.ip ?? '—'}</td>
                <td className="px-5 py-3">{formatTime(s.createdAt)}</td>
                <td className="px-5 py-3">{formatTime(s.lastSeenAt)}</td>
                <td className="px-5 py-3 text-right">
                  <button className="text-sm font-medium text-rose-700 hover:underline" onClick={() => void revoke(s)}>
                    Sign out
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
