/** Phase 13 admin API shapes: AI disclosure templates and AI provider circuits. */
export interface DisclosureTemplate {
  id: string;
  name: string;
  version: number;
  state: 'draft' | 'approved' | 'retired';
  texts: Record<string, string>;
  languages: string[];
  createdAt: string;
  createdBy: string;
  approvedAt: string | null;
  approvedBy: string | null;
  retiredAt: string | null;
  updatedAt: string;
}
export interface DisclosureSettings {
  requireTemplateForApps: boolean;
}
export interface AiCircuit {
  providerId: string;
  capability: string;
  openUntil: string;
}
