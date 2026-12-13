import { buildStages, type ProviderStages } from '../providers/adapters';
import { ProviderHttp } from '../providers/http';
import type { ProviderRef, Testing } from '../media/protocol';

/** Builds the provider stages for one key in memory (worker or inline). The key never leaves this object. */
export function stagesFromRef(ref: ProviderRef, testing?: Testing): ProviderStages {
  return buildStages(ref.kind, new ProviderHttp(ref.kind, ref.apiKey, { testOrigin: testing?.origins?.[ref.kind], ca: testing?.ca, host: ref.host }));
}
export function httpFromRef(ref: ProviderRef, testing?: Testing): ProviderHttp {
  return new ProviderHttp(ref.kind, ref.apiKey, { testOrigin: testing?.origins?.[ref.kind], ca: testing?.ca, host: ref.host });
}
