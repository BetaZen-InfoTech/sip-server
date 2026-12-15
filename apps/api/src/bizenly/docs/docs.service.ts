import { notImplemented, type BizenlyDeps } from '../deps';
import type { BizenlyDocsService, DocsPackageFile, DocsPage, DocsSearchEntry } from '../ports';

/** STUB (foundation): D15 docs portal, package and prompt. The docs builder replaces this file. */
export class BizenlyDocs implements BizenlyDocsService {
  constructor(private readonly d: BizenlyDeps) {}

  pages(): DocsPage[] {
    return notImplemented('Bizenly docs');
  }
  page(name: string): DocsPage | null {
    return notImplemented('Bizenly docs');
  }
  renderPage(name: string, nonce: string): string | null {
    return notImplemented('Bizenly docs');
  }
  searchIndex(): DocsSearchEntry[] {
    return notImplemented('Bizenly docs search');
  }
  packageFiles(): DocsPackageFile[] {
    return notImplemented('Bizenly docs package');
  }
  zip(): Buffer {
    return notImplemented('Bizenly docs package');
  }
  prompt(): string {
    return notImplemented('Bizenly implementation prompt');
  }
}
