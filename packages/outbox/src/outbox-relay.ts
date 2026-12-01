import { isBaseErrorLike } from "@enardo/errors";
import type { Event, EventBus } from "@enardo/events";
import type { Transaction } from "@enardo/transaction-manager";
import { type BackoffOptions, backoffDelay, resolveBackoff } from "./backoff";
import type { ClaimedOutboxMessage } from "./outbox-message";
import type { OutboxStore } from "./outbox-store";

export type { BackoffOptions } from "./backoff";

/** What the relay logs through: `debug` and `warn` only. */
export interface OutboxLogger {
  debug(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

/** The relay's collaborators and timings. Durations are milliseconds. */
export interface OutboxRelayOptions<E extends Event> {
  /** Where the messages are claimed from. */
  readonly store: OutboxStore<Transaction, E>;
  /** Where each claimed event is published. */
  readonly bus: EventBus<E>;
  /** How long a claim holds a message. Default 30_000. */
  readonly leaseDuration?: number;
  /** Interval of the sweep. Default 5_000. */
  readonly sweepInterval?: number;
  readonly backoff?: BackoffOptions;
  /** No-op by default. */
  readonly logger?: OutboxLogger;
  /** The clock. Default `() => new Date()`. */
  readonly now?: () => Date;
  /** The jitter's source, in [0, 1). Default `Math.random`. */
  readonly random?: () => number;
}

/**
 * Delivers the outbox's messages to the bus: a round claims and delivers one
 * message at a time until none is due. Rounds run at `start()`, at `wake()`
 * and at each sweep tick, never two at once: a request made during a round
 * runs exactly one more round after it.
 */
export class OutboxRelay<E extends Event = Event> {
  readonly #store: OutboxStore<Transaction, E>;
  readonly #bus: EventBus<E>;
  readonly #leaseDuration: number;
  readonly #sweepInterval: number;
  readonly #logger: OutboxLogger;
  readonly #now: () => Date;
  readonly #backoff: BackoffOptions | undefined;
  readonly #random: () => number;
  #running = false;
  #stopping = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  #round: Promise<void> | undefined;
  #queued = false;

  /**
   * @throws RangeError when a duration is not finite and greater than 0,
   * `sweepInterval` exceeds 2_147_483_647 (a timer would fire at once), or
   * `backoff` is out of range.
   */
  constructor(options: OutboxRelayOptions<E>) {
    const leaseDuration = options.leaseDuration ?? 30_000;
    const sweepInterval = options.sweepInterval ?? 5_000;
    if (!Number.isFinite(leaseDuration) || leaseDuration <= 0) {
      throw new RangeError("leaseDuration must be finite and greater than 0");
    }
    if (!Number.isFinite(sweepInterval) || sweepInterval <= 0) {
      throw new RangeError("sweepInterval must be finite and greater than 0");
    }
    if (sweepInterval > 2_147_483_647) {
      throw new RangeError("sweepInterval must be at most 2_147_483_647");
    }
    resolveBackoff(options.backoff);
    this.#store = options.store;
    this.#bus = options.bus;
    this.#leaseDuration = leaseDuration;
    this.#sweepInterval = sweepInterval;
    this.#backoff = options.backoff;
    this.#random = options.random ?? Math.random;
    this.#logger = options.logger ?? {
      debug: () => undefined,
      warn: () => undefined,
    };
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Runs a round at once, then at every sweep interval.
   * @throws Error when the relay is running, or stopping: `stop()` has not
   * resolved yet.
   */
  start(): void {
    if (this.#running || this.#stopping) {
      throw new Error("The relay is running or stopping");
    }
    this.#running = true;
    this.#timer = setInterval(() => {
      this.#request();
    }, this.#sweepInterval);
    this.#request();
  }

  /** Asks for a round now; no-op on a relay that is not started. */
  wake(): void {
    this.#request();
  }

  /**
   * Stops the sweep and the rounds. Resolves once the delivery in progress,
   * if any, is done and marked; no later claim is made.
   */
  async stop(): Promise<void> {
    if (!this.#running) {
      await this.#round;
      return;
    }
    this.#running = false;
    this.#stopping = true;
    this.#queued = false;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    try {
      await this.#round;
    } finally {
      this.#stopping = false;
    }
  }

  #request(): void {
    if (!this.#running) {
      return;
    }
    if (this.#round !== undefined) {
      this.#queued = true;
      return;
    }
    this.#round = this.#runRounds();
  }

  async #runRounds(): Promise<void> {
    for (;;) {
      this.#queued = false;
      try {
        await this.#deliverDue();
      } catch (error) {
        this.#warn("outbox round failed", { error });
      }
      // The last look at `#queued` and the end of the round are one
      // synchronous step: a request cannot fall between them.
      if (!this.#queued || !this.#running) {
        this.#round = undefined;
        return;
      }
    }
  }

  async #deliverDue(): Promise<void> {
    while (this.#running) {
      const message = await this.#store.claim({
        now: this.#now(),
        leaseDuration: this.#leaseDuration,
      });
      if (message === null) {
        return;
      }
      const event = {
        eventId: message.eventId,
        eventName: message.eventName,
        payload: message.payload,
        occurredAt: message.occurredAt,
      } as E;
      try {
        await this.#bus.publish(event);
      } catch (error) {
        await this.#retryLater(message, error);
        continue;
      }
      const marked = await this.#store.markDispatched(message, this.#now());
      if (!marked) {
        this.#debug("outbox lease lost before markDispatched", {
          eventId: message.eventId,
        });
      }
    }
  }

  async #retryLater(
    message: ClaimedOutboxMessage<E>,
    error: unknown,
  ): Promise<void> {
    const nextAttemptAt = new Date(
      this.#now().getTime() +
        backoffDelay(message.attempts, this.#backoff, this.#random),
    );
    const metadata: Record<string, unknown> = {
      eventId: message.eventId,
      eventName: message.eventName,
      attempts: message.attempts,
      nextAttemptAt,
      error,
    };
    if (isBaseErrorLike(error) && error.code === "EVENT_HANDLERS_FAILED") {
      metadata.failures = error.details?.failures;
    }
    this.#warn("outbox delivery failed", metadata);
    const rescheduled = await this.#store.reschedule(message, nextAttemptAt);
    if (!rescheduled) {
      this.#debug("outbox lease lost before reschedule", {
        eventId: message.eventId,
      });
    }
  }

  // A logger that throws must not end a round without clearing `#round`.
  #warn(message: string, metadata: Record<string, unknown>): void {
    try {
      this.#logger.warn(message, metadata);
    } catch {
      // Nothing more to report to.
    }
  }

  #debug(message: string, metadata: Record<string, unknown>): void {
    try {
      this.#logger.debug(message, metadata);
    } catch {
      // Nothing more to report to.
    }
  }
}
