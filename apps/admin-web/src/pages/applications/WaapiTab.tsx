import type { ApplicationDetail } from '../../api';
import { QR_NOTICE, profilesApi } from '../../api-profiles';
import { Badge, EmptyState, Loading, LoadFailed } from '../../ui';
import { useResource } from './hooks';

/** WAapi: official Cloud API numbers can use WhatsApp calling; QR-linked sessions cannot (ADR-57). */
export function WaapiTab({ app }: { app: ApplicationDetail }) {
  const { data, error, loading, reload } = useResource(() => profilesApi.get(app.id), [app.id, app.updatedAt]);
  const type = app.mapping.connectionType === 'official_cloud_api' ? 'official_cloud_api' : 'qr_session';

  return (
    <section className="card space-y-4 p-5" data-testid="waapi-tab">
      <div>
        <h3 className="font-medium">WhatsApp calling for this WAapi account</h3>
        <p className="mt-1 text-sm text-slate-600">
          Connection type: <Badge tone={type === 'official_cloud_api' ? 'green' : 'amber'}>{type === 'official_cloud_api' ? 'official WhatsApp Cloud API' : 'QR-linked session'}</Badge>
        </p>
      </div>
      {type === 'qr_session' && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="waapi-qr-notice">
          {QR_NOTICE} Messaging through WAapi is not affected. To use WhatsApp calling, connect a number through the official Cloud API and register it as a separate WAapi
          account or as a WhatsApp Business Calling application.
        </div>
      )}
      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <LoadFailed error={error} onRetry={() => void reload()} />
      ) : data?.waapi ? (
        <div className="text-sm" data-testid="waapi-status">
          <p>
            Status:{' '}
            <Badge tone={data.waapi.whatsappCalling === 'available' ? 'green' : data.waapi.whatsappCalling === 'not_configured' ? 'amber' : 'gray'}>
              {data.waapi.whatsappCalling === 'available' ? 'available' : data.waapi.whatsappCalling === 'not_configured' ? 'not configured' : 'not supported for QR sessions'}
            </Badge>
          </p>
          <p className="mt-1 text-slate-600">{data.waapi.notice}</p>
        </div>
      ) : (
        <EmptyState>No status available.</EmptyState>
      )}
      {type === 'official_cloud_api' && (
        <p className="text-sm">
          Set up the number under <a className="underline" href="#/whatsapp">WhatsApp calling (Meta)</a>: the wizard connects it to this server over SIP. Official numbers are the only
          numbers that can place or receive WhatsApp calls; no unofficial protocol is used.
        </p>
      )}
    </section>
  );
}
