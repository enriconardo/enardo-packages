/** 30 days: how long a dispatched message or a mark is kept by default. */
export const DEFAULT_RETENTION_SECONDS = 2_592_000;

/** The largest `expireAfterSeconds` the server takes. */
const MAX_RETENTION_SECONDS = 2_147_483_647;

/** The retention a schema's TTL index takes: an integer from 1 to 2_147_483_647 seconds. */
export function validateRetention(
  retentionSeconds: number | undefined,
): number {
  const value = retentionSeconds ?? DEFAULT_RETENTION_SECONDS;
  if (!Number.isInteger(value) || value < 1 || value > MAX_RETENTION_SECONDS) {
    throw new RangeError(
      `retentionSeconds must be an integer from 1 to 2_147_483_647, got ${String(value)}`,
    );
  }
  return value;
}
