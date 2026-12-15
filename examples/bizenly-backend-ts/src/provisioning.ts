import { betazen } from './client.ts';

/** Provision a workstation, give it a SIP endpoint and a number. Safe to run twice: pass stable idempotency keys. */
export async function provisionWorkstation(workstationId: string, displayName: string) {
  const bz = betazen.bizenly;
  await bz.workstations.create({ workstationId, displayName }, { idempotencyKey: `ws-create-${workstationId}` });

  // The SIP password is shown once: store it in your secret store, never in the mobile app or in logs.
  const endpoint = await bz.sipEndpoints.create({ workstationId, displayName: `${displayName} desk`, webrtc: true }, { idempotencyKey: `ep-${workstationId}-1` });

  const available = await bz.dids.available({ limit: 1 });
  const did = available.items[0];
  if (!did) throw new Error('no DID available: ask the owner to add numbers');
  const reservation = await bz.dids.reserve({ didId: did.id, workstationId, ttlSeconds: 300 });
  await bz.dids.assign({ didId: did.id, reservationId: String(reservation.id), workstationId, setDefaultIncoming: true });
  return { endpoint, didId: did.id };
}

/** Release is asynchronous: the answer is an operation, the DID is free only when it has succeeded. */
export async function releaseDid(didId: string) {
  const { operation } = await betazen.bizenly.dids.release(didId, { activeCalls: 'refuse', reason: 'customer left' });
  const done = await betazen.bizenly.operations.wait(operation.id, { timeoutMs: 120_000 });
  if (done.state !== 'succeeded') throw new Error(`release ${done.state}`);
}
