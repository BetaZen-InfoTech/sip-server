import { z } from 'zod';

/** Request schemas of the Command Center routes; the controller parses with them and the admin OpenAPI document is generated from them. */

export const JobsQuery = z
  .object({
    op: z
      .string()
      .regex(/^[a-z0-9_]+\.([a-z0-9_]+)?$/, 'operation name such as "backup.start", or a prefix such as "backup."')
      .optional(),
    status: z.enum(['queued', 'running', 'succeeded', 'failed']).optional(),
    from: z.coerce.date().optional().describe('Created at or after (ISO 8601).'),
    to: z.coerce.date().optional().describe('Created at or before (ISO 8601).'),
    cursor: z.string().max(200).optional().describe('nextCursor of the previous page.'),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();


export const RunsQuery = z
  .object({
    kind: z.enum(['update', 'restore', 'ssh', 'network', 'backup']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(40),
  })
  .strict();

export const EventsQuery = z.object({ after: z.coerce.number().int().min(0).max(1_000_000_000).default(0) }).strict();

export const TlsActivateBody = z
  .object({
    staging: z.boolean().default(false),
    email: z.string().trim().max(254).email().nullable().default(null),
  })
  .strict();

export const EmptyBody = z.object({}).strict();
