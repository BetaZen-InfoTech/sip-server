import { BetaZenClient } from '../../../sdk/typescript/src/index.ts';

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

/** One client for the whole process: it keeps the access token and refreshes it before it expires. */
export const betazen = new BetaZenClient({
  baseUrl: env('BETAZEN_API_URL'), // e.g. https://sip-api.betazeninfotech.com
  clientId: env('BETAZEN_CLIENT_ID'),
  clientSecret: env('BETAZEN_CLIENT_SECRET'),
});
