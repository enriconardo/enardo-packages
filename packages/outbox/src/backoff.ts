/** The delay before a failed delivery is retried. Durations are milliseconds. */
export interface BackoffOptions {
  /** Delay after the first failed delivery. Default 1000. */
  readonly baseDelay?: number;
  /** Growth of the delay at each failed delivery. Default 2. */
  readonly factor?: number;
  /** The longest delay. Default 300_000 (5 minutes). */
  readonly maxDelay?: number;
}

interface ResolvedBackoff {
  readonly baseDelay: number;
  readonly factor: number;
  readonly maxDelay: number;
}

/**
 * Applies the defaults and checks the ranges.
 * @throws RangeError when an option is out of range, `maxDelay` below
 * `baseDelay` included (checked with the defaults applied).
 */
export function resolveBackoff(options?: BackoffOptions): ResolvedBackoff {
  const baseDelay = options?.baseDelay ?? 1_000;
  const factor = options?.factor ?? 2;
  const maxDelay = options?.maxDelay ?? 300_000;
  if (!Number.isFinite(baseDelay) || baseDelay <= 0) {
    throw new RangeError("baseDelay must be finite and greater than 0");
  }
  if (!Number.isFinite(maxDelay) || maxDelay <= 0) {
    throw new RangeError("maxDelay must be finite and greater than 0");
  }
  if (!Number.isFinite(factor) || factor < 1) {
    throw new RangeError("factor must be finite and at least 1");
  }
  if (maxDelay < baseDelay) {
    throw new RangeError("maxDelay must be at least baseDelay");
  }
  return { baseDelay, factor, maxDelay };
}

/**
 * The delay before the next delivery of a message that failed `attempts`
 * times: `min(maxDelay, baseDelay * factor^(attempts - 1))` times a jitter in
 * [0.5, 1), so relays that failed together do not retry together.
 * @throws RangeError when `attempts` is not an integer of at least 1, or an
 * option is out of range.
 */
export function backoffDelay(
  attempts: number,
  options?: BackoffOptions,
  random: () => number = Math.random,
): number {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError("attempts must be an integer of at least 1");
  }
  const { baseDelay, factor, maxDelay } = resolveBackoff(options);
  const delay = Math.min(maxDelay, baseDelay * factor ** (attempts - 1));
  return delay * (0.5 + random() / 2);
}
