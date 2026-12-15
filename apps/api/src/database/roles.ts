import type { Db as MongoDatabase, Document } from 'mongodb';
import { COLLECTIONS, type CollectionName } from './mongo';

/**
 * Least-privilege database role for the running service (INS-04, SEC-12).
 *
 * The service connects as a user that holds only this role:
 *   - ordinary collections: find / insert / update / remove
 *   - audit_logs: find / insert only (append-only is enforced by the database itself)
 *   - schema_migrations: find only (schema changes are made by the installer's admin user)
 * No createCollection / createIndex / collMod / dropCollection, no access to other databases.
 *
 * Used when the installer manages a local MongoDB. With a remote MongoDB the operator provides the
 * credentials and their privileges; the hash chain still detects tampering with the audit log.
 *
 * Everything here works with only `dbOwner` on the controller's database (the schema-owner user):
 * `updateRole`/`updateUser` with a role list would need cluster-wide revokeRole, so privileges and
 * roles are changed with database-scoped grant/revoke commands instead.
 */
export const APP_ROLE = 'betazenApp';

const READ_WRITE = ['find', 'insert', 'update', 'remove'];
const SPECIAL: Partial<Record<CollectionName, string[]>> = {
  audit_logs: ['find', 'insert'],
  schema_migrations: ['find'],
  // The call event log is append-only for the service, like the audit log (retention is a TTL index).
  call_events: ['find', 'insert'],
  // Published events are immutable; `remove` is only used when an application is deleted.
  event_outbox: ['find', 'insert', 'remove'],
  // Phase 10: published IVR flow and AI agent versions are immutable (flows and agents are archived, never deleted).
  ivr_versions: ['find', 'insert'],
  ai_agent_versions: ['find', 'insert'],
  // Transcript segments are append-only; `remove` is only used by the owner's explicit transcript deletion.
  transcript_segments: ['find', 'insert', 'update', 'remove'],
  // The billing ledger is append-only like the audit log: corrections are reversal entries (ADR-45).
  usage_ledger: ['find', 'insert'],
  // Retention run history is kept (TTL index removes old rows); the service never deletes them.
  retention_runs: ['find', 'insert', 'update'],
  // Phase 11: webhook dedupe rows are written once and expire by TTL; permission requests hold WhatsApp user numbers, so the
  // privacy deletion of a connection may remove them.
  meta_webhook_events: ['find', 'insert', 'remove'],
  meta_permission_requests: ['find', 'insert', 'update', 'remove'],
  // Phase 13: the fraud event log is append-only for the service (TTL index removes old rows).
  fraud_events: ['find', 'insert'],
  // TURN grants: a grant that fails its quota check is removed again (insert-then-count admission); expiry is by TTL.
  turn_grants: ['find', 'insert', 'remove'],
  // Phase 15: security alert records are kept until their TTL (the service never deletes them).
  security_alerts: ['find', 'insert', 'update'],
  // 0.9.0 (0018): the integration change feed and the API request log are written once and expire by TTL; `remove` is
  // only used when an application is deleted.
  integration_changes: ['find', 'insert', 'remove'],
  integration_api_logs: ['find', 'insert', 'remove'],
};

interface Privilege {
  resource: { db: string; collection: string };
  actions: string[];
}

export function appRolePrivileges(dbName: string, collections: readonly string[] = COLLECTIONS): Privilege[] {
  return collections.map((collection) => ({
    resource: { db: dbName, collection },
    actions: SPECIAL[collection as CollectionName] ?? READ_WRITE,
  }));
}

/** Expands to one (collection, action) pair per entry so privilege sets can be compared. */
function pairs(privileges: Privilege[]): Set<string> {
  const out = new Set<string>();
  for (const p of privileges) for (const a of p.actions) out.add(`${p.resource.db}\u0000${p.resource.collection}\u0000${a}`);
  return out;
}

/** Creates or updates the app role and (optionally) the service user. Needs dbOwner on the database. */
export async function ensureAppRole(db: MongoDatabase, user?: { name: string; password: string }): Promise<void> {
  const desired = appRolePrivileges(db.databaseName);
  const info = await db.command({ rolesInfo: APP_ROLE, showPrivileges: true });
  const role = ((info.roles as Document[] | undefined) ?? [])[0];
  if (!role) {
    await db.command({ createRole: APP_ROLE, privileges: desired, roles: [] });
  } else {
    const current = (role.privileges as Privilege[] | undefined) ?? [];
    const want = pairs(desired);
    const have = pairs(current);
    const same = want.size === have.size && [...want].every((p) => have.has(p));
    if (!same) {
      if (current.length) await db.command({ revokePrivilegesFromRole: APP_ROLE, privileges: current });
      await db.command({ grantPrivilegesToRole: APP_ROLE, privileges: desired });
    }
    // An app role must never inherit other roles.
    const inherited = (role.roles as { role: string; db: string }[] | undefined) ?? [];
    if (inherited.length) await db.command({ revokeRolesFromRole: APP_ROLE, roles: inherited });
  }
  if (user) {
    const found = (((await db.command({ usersInfo: user.name })).users as Document[] | undefined) ?? [])[0];
    if (!found) {
      await db.command({ createUser: user.name, pwd: user.password, roles: [{ role: APP_ROLE, db: db.databaseName }] });
    } else {
      await db.command({ updateUser: user.name, pwd: user.password });
      const roles = (found.roles as { role: string; db: string }[] | undefined) ?? [];
      const extra = roles.filter((r) => !(r.role === APP_ROLE && r.db === db.databaseName));
      if (extra.length) await db.command({ revokeRolesFromUser: user.name, roles: extra });
      if (!roles.some((r) => r.role === APP_ROLE && r.db === db.databaseName)) {
        await db.command({ grantRolesToUser: user.name, roles: [{ role: APP_ROLE, db: db.databaseName }] });
      }
    }
  }
}
