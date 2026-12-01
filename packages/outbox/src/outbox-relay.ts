import type { Event, EventBus } from "@enardo/events";
import type { Transaction } from "@enardo/transaction-manager";
import type { OutboxStore } from "./outbox-store";

/** What the relay logs through: `debug` and `warn` only. */
export interface OutboxLogger {
  debug(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

/** The delay before a failed delivery is retried. Durations are milliseconds. */
export interface BackoffOptions {
  /** Delay after the first failed delivery. Default 1000. */
  readonly baseDelay?: number;
  /** Growth of the delay at each failed delivery. Default 2. */
  readonly factor?: number;
  /** The longest delay. Default 300_000 (5 minutes). */
  readonly maxDelay?: number;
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
  #running = false;
  #stopping = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  #round: Promise<void> | undefined;
  #queued = false;

  constructor(options: OutboxRelayOptions<E>) {
    this.#store = options.store;
    this.#bus = options.bus;
    this.#leaseDuration = options.leaseDuration ?? 30_000;
    this.#sweepInterval = options.sweepInterval ?? 5_000;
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
        this.#logger.warn("outbox round failed", { error });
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
      await this.#bus.publish(event);
      await this.#store.markDispatched(message, this.#now());
    }
  }
}
