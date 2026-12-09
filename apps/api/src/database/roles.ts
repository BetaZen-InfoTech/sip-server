import type { Db as MongoDatabase } from 'mongodb';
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
 */
export const APP_ROLE = 'betazenApp';

const READ_WRITE = ['find', 'insert', 'update', 'remove'];
const SPECIAL: Partial<Record<CollectionName, string[]>> = {
  audit_logs: ['find', 'insert'],
  schema_migrations: ['find'],
};

export function appRolePrivileges(dbName: string, collections: readonly string[] = COLLECTIONS) {
  return collections.map((collection) => ({
    resource: { db: dbName, collection },
    actions: SPECIAL[collection as CollectionName] ?? READ_WRITE,
  }));
}

/** Creates or updates the app role and (optionally) the service user. Needs userAdmin on the database. */
export async function ensureAppRole(db: MongoDatabase, user?: { name: string; password: string }): Promise<void> {
  const privileges = appRolePrivileges(db.databaseName);
  const existing = await db.command({ rolesInfo: APP_ROLE });
  const roles = (existing.roles as unknown[] | undefined) ?? [];
  if (roles.length === 0) {
    await db.command({ createRole: APP_ROLE, privileges, roles: [] });
  } else {
    await db.command({ updateRole: APP_ROLE, privileges, roles: [] });
  }
  if (user) {
    const info = await db.command({ usersInfo: user.name });
    const found = ((info.users as unknown[] | undefined) ?? []).length > 0;
    if (found) {
      await db.command({ updateUser: user.name, pwd: user.password, roles: [{ role: APP_ROLE, db: db.databaseName }] });
    } else {
      await db.command({ createUser: user.name, pwd: user.password, roles: [{ role: APP_ROLE, db: db.databaseName }] });
    }
  }
}
