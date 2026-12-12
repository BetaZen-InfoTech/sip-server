import { redact } from '../../security/audit-log';
import type { NetActor, NetworkCore } from '../contracts';
import type { ArtifactService } from './artifact.service';
import type { ArtifactView } from './artifact-model';
import { renderNetplanSecondary, type NetplanInput } from './netplan-secondary';
import { WG_KEY_RE } from '../vpn/wg-keys';

const KEYLIKE = /[A-Za-z0-9+/]{43}=/g;

/** Recursively removes anything that looks like a key, a secret or a password. */
export function scrub(v: unknown, depth = 0): unknown {
  if (depth > 8) return '[truncated]';
  if (typeof v === 'string') return WG_KEY_RE.test(v) ? '[key removed]' : v.replace(KEYLIKE, '[key removed]');
  if (Array.isArray(v)) return v.slice(0, 300).map((x) => scrub(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(redact(v) as Record<string, unknown>)) out[k] = /public.?key|fingerprint/i.test(k) ? '[key removed]' : scrub(x, depth + 1);
    return out;
  }
  return v;
}

/** Netplan secondary addresses, firewall diff and the sanitised diagnostic report. */
export class ExtraArtifacts {
  constructor(
    private readonly artifacts: ArtifactService,
    private readonly core: NetworkCore,
    private readonly now: () => Date,
  ) {}

  async netplanSecondary(input: NetplanInput, actor: NetActor): Promise<{ artifact: ArtifactView; steps: string[] }> {
    const { yaml, steps } = renderNetplanSecondary(input);
    const artifact = await this.artifacts.create(
      { kind: 'netplan_secondary', format: 'yaml', filename: '90-betazen-secondary.yaml', title: 'Secondary address netplan file (manual)', target: { kind: 'server', id: null, label: 'VPS' }, profile: { name: 'netplan-secondary', version: 1 }, content: yaml },
      actor,
    );
    return { artifact, steps };
  }

  async firewallDiff(actor: NetActor): Promise<ArtifactView> {
    const { preview } = await this.core.firewall.preview(actor);
    const text = [
      'BetaZen firewall: changes the next apply would make',
      `generated ${this.now().toISOString()}`,
      '',
      ...preview.lines.map((l) => `${l.op} ${l.text}`),
      '',
      ...(preview.blocks.length ? ['BLOCKED:', ...preview.blocks.map((b) => `  ${b}`), ''] : []),
      ...(preview.warnings.length ? ['WARNINGS:', ...preview.warnings.map((b) => `  ${b}`), ''] : []),
      ...(preview.affects.length ? ['AFFECTS:', ...preview.affects.map((b) => `  ${b}`), ''] : []),
    ].join('\n');
    return this.artifacts.create(
      { kind: 'firewall_diff', format: 'txt', filename: 'betazen-firewall-diff.txt', title: 'Firewall diff', target: { kind: 'server', id: null, label: 'VPS' }, profile: { name: 'firewall-diff', version: 1 }, content: text },
      actor,
    );
  }

  async diagnosticReport(actor: NetActor): Promise<ArtifactView> {
    const [addresses, wg, pending, changes] = await Promise.all([
      this.core.discovery.classify().catch(() => null),
      this.core.status.wireguard().catch(() => null),
      this.core.changes.pending().catch(() => null),
      this.core.changes.list(10).catch(() => []),
    ]);
    const report = scrub({ generatedAt: this.now().toISOString(), note: 'Sanitised: no keys, pre-shared keys or passwords.', addresses, wireguard: wg, pendingChange: pending, recentChanges: changes });
    return this.artifacts.create(
      { kind: 'diagnostic_report', format: 'json', filename: 'betazen-network-diagnostics.json', title: 'Network diagnostic report', target: { kind: 'server', id: null, label: 'VPS' }, profile: { name: 'diagnostic-report', version: 1 }, content: `${JSON.stringify(report, null, 2)}\n` },
      actor,
    );
  }
}
