/** Default request limits of the public application API. Used by public-app.ts and read by the generated documentation. */
export const DEFAULT_GENERAL_RATE_PER_MINUTE = 1200; // per client IP, all /v1 routes
export const DEFAULT_TOKEN_RATE_PER_MINUTE = 30; // per client IP, POST /v1/auth/token
