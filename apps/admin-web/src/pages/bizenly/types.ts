import type { ApplicationDetail } from '../../api';

/** Props every Bizenly section component receives from the shell. */
export interface SectionProps {
  appId: string;
  /** The selected Bizenly application, with credentials and webhooks (`GET /applications/:id`). */
  app: ApplicationDetail;
  /** Re-reads the application after a change (credentials, scopes, webhooks). */
  reloadApp: () => void;
}
