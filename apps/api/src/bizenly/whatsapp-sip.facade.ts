import { decodeCursor, toPage, type Page } from '../apps/paging';
import { ApiError } from '../http/http-support';
import type { MetaActor } from '../integrations/meta/connection.service';
import type { MetaConnectionDoc } from '../integrations/meta/model';
import type { BzWhatsappSipAccountView } from '../public-api/bizenly-int-contract';
import type { BizenlyDeps } from './deps';
import type { ExternalWorkstationDoc, ListWhatsappSipQuery, ProvisionWhatsappSipInput } from './model';
import type { BzScope } from './ports';
import { whatsappAccountView } from './sync-views';

/**
 * Spec 19: official WhatsApp Business Calling of a workstation, as a FACADE over the existing Meta connection service
 * (`ctx.meta.connections`). It uses only what that integration already implements and verifies against Meta:
 *   provision  -> MetaConnectionService.provisionFromApp (eligibility: Cloud API only, QR sessions are refused there)
 *   list       -> listForApp (tenant-bound tokens see their own connections only)
 *   verify     -> runChecks (live Graph reads; needs the access token the OWNER entered in the panel)
 *   disconnect -> route cleared + disable(): the SIP trunk leaves routing and SIP/calling is switched off at Meta for that number.
 *                 The WABA, the phone number and messaging are never touched or deleted.
 * Things Meta/the controller cannot do from here are NOT invented: the Meta access token and app secret are entered by the owner
 * (applications cannot supply them), activation needs a real answered call and the owner's confirmation, and routing to IVR /
 * AI / a voice account is the existing common route PATCH /v1/integrations/meta/connections/:id/route.
 */

export class WhatsappSipFacade {
  constructor(private readonly d: BizenlyDeps) {}

  private actor(scope: BzScope): MetaActor {
    return { type: scope.actor.type === 'owner' ? 'owner' : 'application', id: scope.actor.id };
  }
  private allowed(scope: BzScope): string[] | null {
    return scope.tenantIds === null ? null : [...scope.tenantIds];
  }

  private async workstationsOf(scope: BzScope, rows: MetaConnectionDoc[]): Promise<Map<string, ExternalWorkstationDoc>> {
    const ids = [...new Set(rows.map((r) => r.tenant_id).filter((t): t is string => !!t))];
    if (!ids.length) return new Map();
    const ws = await this.d.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: scope.appId, tenant_id: { $in: ids } }).toArray();
    return new Map(ws.map((w) => [w.tenant_id as string, w]));
  }

  private async views(scope: BzScope, rows: MetaConnectionDoc[]): Promise<BzWhatsappSipAccountView[]> {
    const ws = await this.workstationsOf(scope, rows);
    const facts = rows.length ? await this.d.metaConnections.platformFacts() : null;
    const out: BzWhatsappSipAccountView[] = [];
    for (const c of rows) {
      const w = c.tenant_id ? ws.get(c.tenant_id) : undefined;
      const v = whatsappAccountView(c, w?.workstation_id ?? null, !w || w.status === 'active');
      // The stored blockers are only refreshed by a check; the live ones are computed from the platform facts and the connection.
      const live = facts ? (await this.d.metaConnections.appView(c, facts)).blockers.map(String) : v.blockers;
      out.push({ ...v, blockers: live });
    }
    return out;
  }

  private async emit(scope: BzScope, c: MetaConnectionDoc, view: BzWhatsappSipAccountView, event?: { type: 'whatsapp.sip.provisioned' | 'whatsapp.sip.failed' | 'whatsapp.sip.disconnected'; data: Record<string, unknown> }): Promise<void> {
    try {
      await this.d.store.transaction(async (tx) => {
        await this.d.emitter.emit(tx, {
          appId: scope.appId,
          tenantId: c.tenant_id,
          workstationId: view.workstationId,
          resource: { type: 'whatsapp_account', id: c._id, version: c.version },
          op: 'upsert',
          view: view as unknown as Record<string, unknown>,
          ...(event ? { event: { type: event.type, data: event.data, dedupeKey: `${event.type}:${c._id}:${c.version}` } } : {}),
        });
      });
      this.d.emitter.nudge(scope.appId);
    } catch (err) {
      this.d.log('warn', `whatsapp account change feed write failed for ${c._id}: ${err instanceof Error ? err.name : 'error'}`);
    }
  }

  async provision(scope: BzScope, input: ProvisionWhatsappSipInput): Promise<BzWhatsappSipAccountView> {
    const ws = await this.d.access.workstationInScope(scope, input.workstationId);
    if (ws.status !== 'active' || !ws.tenant_id) throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);
    const app = await this.d.apps.get(scope.appId);
    const r = await this.d.metaConnections.provisionFromApp(app, { phoneNumberId: input.phoneNumberId, wabaId: input.wabaId, businessNumber: input.businessNumber, tenantId: ws.tenant_id }, scope.meta, this.allowed(scope));
    const view = (await this.views(scope, [r.connection]))[0]!;
    // Repeating the request returns the existing connection; only a new one is announced.
    await this.emit(scope, r.connection, view, r.created ? { type: 'whatsapp.sip.provisioned', data: { accountId: r.connection._id, workstationId: view.workstationId, phoneNumberId: r.connection.phone_number_id, state: r.connection.state } } : undefined);
    return view;
  }

  async list(scope: BzScope, q: ListWhatsappSipQuery): Promise<Page<BzWhatsappSipAccountView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
    let tenantId: string | null | undefined;
    if (q.workstationId !== undefined) {
      const ws = await this.d.access.workstationInScope(scope, q.workstationId);
      tenantId = ws.tenant_id;
      if (!tenantId) return { items: [], nextCursor: null };
    }
    const all = await this.d.metaConnections.listForApp(scope.appId, this.allowed(scope));
    const after = (c: MetaConnectionDoc) => {
      if (!cur) return true;
      const t = c.created_at.getTime();
      return t > cur.t.getTime() || (t === cur.t.getTime() && c._id > cur.id);
    };
    const rows = all
      .filter((c) => (tenantId === undefined ? true : c.tenant_id === tenantId))
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || (a._id < b._id ? -1 : 1))
      .filter(after)
      .slice(0, q.limit + 1);
    const page = toPage(rows, q.limit, (r) => r.created_at, (r) => r);
    return { items: await this.views(scope, page.items), nextCursor: page.nextCursor };
  }

  async verify(scope: BzScope, id: string): Promise<BzWhatsappSipAccountView> {
    const before = await this.d.metaConnections.getForApp(scope.appId, id, this.allowed(scope));
    await this.d.metaConnections.runChecks(before._id, this.actor(scope), scope.meta);
    const c = await this.d.metaConnections.getDoc(before._id);
    const view = (await this.views(scope, [c]))[0]!;
    const failed = c.state === 'error' && before.state !== 'error';
    await this.emit(scope, c, view, failed ? { type: 'whatsapp.sip.failed', data: { accountId: c._id, workstationId: view.workstationId, state: c.state, blockers: view.blockers } } : undefined);
    return view;
  }

  async disconnect(scope: BzScope, id: string): Promise<BzWhatsappSipAccountView> {
    const before = await this.d.metaConnections.getForApp(scope.appId, id, this.allowed(scope));
    if (before.state === 'disabled' && before.route.kind === 'none') return (await this.views(scope, [before]))[0]!; // already disconnected
    const actor = this.actor(scope);
    if (before.route.kind !== 'none') await this.d.metaConnections.setRoute(before._id, { kind: 'none' }, actor, scope.meta, { appId: scope.appId, allowedTenants: this.allowed(scope) });
    let metaDisabled = false;
    if (before.state !== 'disabled') ({ metaDisabled } = await this.d.metaConnections.disable(before._id, { alsoDisableCalling: true }, actor, scope.meta));
    const c = await this.d.metaConnections.getDoc(before._id);
    const view = (await this.views(scope, [c]))[0]!;
    await this.emit(scope, c, view, { type: 'whatsapp.sip.disconnected', data: { accountId: c._id, workstationId: view.workstationId, metaDisabled } });
    return view;
  }
}
