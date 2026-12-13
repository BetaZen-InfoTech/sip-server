import { closeLeakedHarnesses } from './harness-registry';

/**
 * A hook that times out leaves its harness build running with no owner (the spec never got `h`). Close
 * whatever is still registered when the test file ends, so no timers or sockets outlive global teardown.
 */
afterAll(async () => {
  await closeLeakedHarnesses();
}, 30_000);
