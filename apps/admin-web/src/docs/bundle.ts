/** The repository documents, bundled into the panel at build time (versioned with the release). */
export interface DocEntry {
  /** Route id, for example "SECURITY" or "runbooks/ssh-hardening". */
  id: string;
  /** Path inside the repository, for example "docs/SECURITY.md". */
  path: string;
  title: string;
  text: string;
  group: 'Guides' | 'Runbooks' | 'Reference' | 'Status';
}

const raw = import.meta.glob(['../../../../docs/**/*.md', '../../../../README.md', '../../../../CHANGELOG.md'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const REFERENCE = new Set(['API_DOCUMENTATION', 'DATABASE_SCHEMA', 'ARCHITECTURE', 'WEBHOOK_DOCUMENTATION', 'SECURITY']);
const STATUS = new Set(['IMPLEMENTATION_STATUS', 'BIZENLY_UPGRADE_PLAN', 'TRACEABILITY', 'DOCUMENTS', 'TESTING', 'CHANGELOG', 'README']);

function groupOf(id: string): DocEntry['group'] {
  if (id.startsWith('runbooks/')) return 'Runbooks';
  if (REFERENCE.has(id)) return 'Reference';
  if (STATUS.has(id)) return 'Status';
  return 'Guides';
}

export const DOCS: DocEntry[] = Object.entries(raw)
  .map(([key, text]) => {
    const path = key.replace(/^(\.\.\/)+/, '');
    const id = path.replace(/^docs\//, '').replace(/\.md$/, '');
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? id;
    return { id, path, title, text, group: groupOf(id) };
  })
  .sort((a, b) => a.title.localeCompare(b.title));

export const DOC_IDS = new Set(DOCS.map((d) => d.id));
export const docById = (id: string): DocEntry | undefined => DOCS.find((d) => d.id === id);
