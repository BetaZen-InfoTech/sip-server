export const ARTIFACT_KINDS = [
  'routeros_rsc',
  'swos_instructions',
  'wireguard_conf',
  'wireguard_snippet',
  'setup_script',
  'route_manifest',
  'firewall_diff',
  'wiring_svg',
  'port_labels',
  'handoff_sheet',
  'network_plan',
  'netplan_secondary',
  'diagnostic_report',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const ARTIFACT_FORMATS = ['rsc', 'conf', 'json', 'yaml', 'sh', 'svg', 'html', 'md', 'csv', 'txt'] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];
export type RunsOn = 'mikrotik_terminal' | 'winbox_files' | 'vps_ssh' | 'linux_macos_terminal' | 'windows_powershell' | 'wireguard_app' | 'browser' | 'carrier' | 'none';

export const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
export const MAX_ARTIFACT_BYTES = 512 * 1024;
export const MAX_LIVE_ARTIFACTS = 500;
export const SECRET_TTL_MS = 15 * 60_000;
export const DEFAULT_TTL_MS = 7 * 86_400_000;
export const PLAN_TTL_MS = 30 * 86_400_000;

export interface ArtifactTarget {
  kind: 'device' | 'peer' | 'owner' | 'server' | 'carrier' | 'network';
  id: string | null;
  label: string;
}

export interface ArtifactDoc {
  _id: string;
  kind: ArtifactKind;
  format: ArtifactFormat;
  filename: string;
  title: string;
  target: ArtifactTarget;
  profile: { name: string; version: number };
  secret_bearing: boolean;
  content: string | null;
  content_template: string | null;
  secret_name: string | null;
  sha256: string | null;
  bytes: number | null;
  source_hash: string;
  created_by: string;
  created_at: Date;
  expires_at: Date;
  download_count: number;
  last_downloaded_at: Date | null;
  consumed_at: Date | null;
}

export const CONTENT_TYPES: Record<ArtifactFormat, string> = {
  rsc: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  yaml: 'text/plain; charset=utf-8',
  sh: 'text/x-shellscript; charset=utf-8',
  svg: 'image/svg+xml',
  html: 'text/html; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

const KIND_META: Record<ArtifactKind, { runsOn: RunsOn; instructions: string[] }> = {
  routeros_rsc: {
    runsOn: 'mikrotik_terminal',
    instructions: [
      'Upload the file to the router with WinBox (Files > Upload) or SFTP.',
      'Take a backup first: /export file=pre-betazen and /system backup save name=pre-betazen (type these yourself).',
      'Open a MikroTik Terminal (WinBox New Terminal or SSH) and run the import command shown in the file header.',
      'Use Safe Mode and a local console for anything that touches VLAN filtering.',
    ],
  },
  swos_instructions: { runsOn: 'browser', instructions: ['SwOS cannot be configured by this panel. Follow the steps in the web interface of the switch.'] },
  wireguard_conf: {
    runsOn: 'wireguard_app',
    instructions: ['Import the file in the WireGuard app (Add tunnel from file) or copy it to /etc/wireguard on Linux.', 'Keep the file private: it contains this device\'s key.'],
  },
  wireguard_snippet: { runsOn: 'wireguard_app', instructions: ['Add the [Peer] block to the existing tunnel. It contains no private key.'] },
  setup_script: { runsOn: 'linux_macos_terminal', instructions: ['Review the script, then run it with sudo on the Linux machine.'] },
  route_manifest: { runsOn: 'none', instructions: ['Reference list of the routes and ports this configuration expects.'] },
  firewall_diff: { runsOn: 'none', instructions: ['Shows what the next firewall apply would change.'] },
  wiring_svg: { runsOn: 'browser', instructions: ['Open in a browser or print. Generated from the cables recorded in the panel.'] },
  port_labels: { runsOn: 'browser', instructions: ['Open in a browser and print on label paper.'] },
  handoff_sheet: { runsOn: 'carrier', instructions: ['Send to the operator and ask them to fill in every blank, then enter their answers in the panel.'] },
  network_plan: { runsOn: 'none', instructions: ['Export of the network plan. Import it on another installation from the Downloads Center (JSON only).'] },
  netplan_secondary: {
    runsOn: 'vps_ssh',
    instructions: ['Not applied automatically. Copy to /etc/netplan/90-betazen-secondary.yaml over SSH, run sudo netplan try and confirm within the time limit.'],
  },
  diagnostic_report: { runsOn: 'none', instructions: ['Sanitised report for support. It contains no keys, pre-shared keys or passwords.'] },
};

export function artifactView(d: ArtifactDoc) {
  const meta = KIND_META[d.kind];
  return {
    id: d._id,
    kind: d.kind,
    format: d.format,
    filename: d.filename,
    title: d.title,
    target: d.target,
    profile: d.profile,
    secretBearing: d.secret_bearing,
    sha256: d.sha256,
    bytes: d.bytes,
    createdAt: d.created_at.toISOString(),
    expiresAt: d.expires_at.toISOString(),
    downloadCount: d.download_count,
    lastDownloadedAt: d.last_downloaded_at ? d.last_downloaded_at.toISOString() : null,
    consumedAt: d.consumed_at ? d.consumed_at.toISOString() : null,
    runsOn: meta.runsOn,
    instructions: d.kind === 'routeros_rsc' && d.format !== 'rsc' ? [] : meta.instructions,
  };
}
export type ArtifactView = ReturnType<typeof artifactView>;
