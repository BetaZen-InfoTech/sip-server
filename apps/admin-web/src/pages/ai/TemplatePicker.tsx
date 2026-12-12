import { Field } from '../../ui';
import type { DisclosureTemplate } from '../../api-hardening';
import { useLoad } from '../ops-common';

/** Choose an owner-approved disclosure template; the agent then uses its texts instead of its own. */
export function TemplatePicker({ value, onChange }: { value: string | undefined; onChange: (id: string | undefined) => void }) {
  const t = useLoad<{ items: DisclosureTemplate[] }>('/ai/disclosure-templates?state=approved');
  return (
    <Field label="Approved disclosure template" hint="Optional. When chosen, its texts replace the disclosure below at publish time. Manage templates on the AI agents page.">
      <select className="input" value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)} data-testid="disclosure-template-picker">
        <option value="">None (use the texts below)</option>
        {t.data?.items.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name} v{x.version} ({x.languages.join(', ')})
          </option>
        ))}
      </select>
    </Field>
  );
}
