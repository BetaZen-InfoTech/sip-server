import { Deliveries } from '../../applications/Deliveries';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

/** Deliveries of the application's webhooks: state filter, attempts, dead letters and replay. */
export default function WebhookLogs({ app }: SectionProps) {
  return (
    <div className="space-y-4" data-testid="bizenly-webhook-logs">
      <SectionHeader
        title="Webhook logs"
        help={
          <>
            <p>
              Every event is queued once per webhook endpoint and delivered with retries and back-off. A delivery that uses all its attempts, targets a refused address or meets a 410 answer becomes a <strong>dead letter</strong>. Delivery
              attempts are kept for 30 days.
            </p>
            <p>
              <strong>Replay</strong> sends the same event again with the same event ID, so the receiver can recognise a duplicate. Fix the receiver first, then replay one delivery or all dead letters of an endpoint.
            </p>
          </>
        }
      />
      <Deliveries app={app} />
    </div>
  );
}
