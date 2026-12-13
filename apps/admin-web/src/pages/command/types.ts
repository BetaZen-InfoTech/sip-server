export interface JobsPage {
  jobs: import('../../api').Job[];
  nextCursor: string | null;
}

export interface OpCatalogEntry {
  op: string;
  label: string;
  category: string;
  readOnly: boolean;
}

export interface RunRow {
  kind: 'update' | 'restore' | 'ssh' | 'network' | 'backup';
  id: string;
  title: string;
  state: string;
  active: boolean;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  page: string;
}

export interface ManualCommand {
  id: string;
  topic: string;
  title: string;
  command: string;
  runsOn: string;
  expected: string;
  risk: 'read_only' | 'changes_state' | 'disruptive';
  note: string;
  panelAlternative: string | null;
}

export interface JobAuditEntry {
  id: number;
  occurredAt: string;
  actorType: string;
  actorId: string | null;
  action: string;
  result: string;
  requestId: string | null;
}

export type StreamLine = { seq: number; t: string; s: 'stdout' | 'stderr' | 'info'; l: string };
