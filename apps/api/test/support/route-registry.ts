import type { INestApplication, Type } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { REQUIRE_STEP_UP } from '../../src/http/owner-session.guard';
import { OwnerSessionGuard } from '../../src/http/owner-session.guard';
import { ROUTE_ID } from '../../src/public-api/guard';

/**
 * Reads the routes a Nest application really registers (controller + method metadata), so the security tests are
 * generated from the running application and a new route cannot escape them (ADR-66).
 */

export interface RegisteredRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OTHER';
  /** Full path as a client sees it, with `:param` placeholders (global prefix included). */
  path: string;
  controller: string;
  handler: string;
  ownerGuarded: boolean;
  stepUp: boolean;
  routeId: string | null;
}

const METHODS: Record<number, RegisteredRoute['method']> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.DELETE]: 'DELETE',
};

const first = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');
const join = (...parts: string[]) => '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

function methodNames(proto: object): string[] {
  const out = new Set<string>();
  for (let p: object | null = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const n of Object.getOwnPropertyNames(p)) if (n !== 'constructor') out.add(n);
  }
  return [...out];
}

export function listRoutes(app: INestApplication, globalPrefix: string): RegisteredRoute[] {
  const out: RegisteredRoute[] = [];
  const modules = app.get(ModulesContainer, { strict: false });
  for (const mod of modules.values()) {
    for (const wrapper of mod.controllers.values()) {
      const ctrl = wrapper.metatype as Type<unknown> | null;
      if (!ctrl || typeof ctrl !== 'function') continue;
      const prefix = first(Reflect.getMetadata(PATH_METADATA, ctrl));
      const classGuards = (Reflect.getMetadata(GUARDS_METADATA, ctrl) as unknown[] | undefined) ?? [];
      for (const name of methodNames(ctrl.prototype)) {
        // Own data descriptors only: reading a getter (a controller's `get sip()`) would run application code.
        let fn: unknown;
        for (let p: object | null = ctrl.prototype; p && p !== Object.prototype && fn === undefined; p = Object.getPrototypeOf(p)) fn = Object.getOwnPropertyDescriptor(p, name)?.value;
        if (typeof fn !== 'function') continue;
        const verb = Reflect.getMetadata(METHOD_METADATA, fn) as number | undefined;
        if (verb === undefined) continue;
        const sub = first(Reflect.getMetadata(PATH_METADATA, fn));
        const guards = [...classGuards, ...(((Reflect.getMetadata(GUARDS_METADATA, fn) as unknown[] | undefined) ?? []) as unknown[])];
        out.push({
          method: METHODS[verb] ?? 'OTHER',
          path: join(globalPrefix, prefix, sub),
          controller: ctrl.name,
          handler: name,
          ownerGuarded: guards.includes(OwnerSessionGuard),
          stepUp: Boolean(Reflect.getMetadata(REQUIRE_STEP_UP, fn) ?? Reflect.getMetadata(REQUIRE_STEP_UP, ctrl)),
          routeId: (Reflect.getMetadata(ROUTE_ID, fn) as string | undefined) ?? null,
        });
      }
    }
  }
  return out.sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
}

/** `/x/:id/y` with every parameter replaced. */
export const fill = (path: string, value: string): string => path.replace(/:[A-Za-z_]+/g, value);
