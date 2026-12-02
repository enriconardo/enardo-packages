import { BaseError, isBaseErrorLike } from "@enardo/errors";
import {
  type Event,
  type EventHandlerFailure,
  EventHandlersFailedError,
} from "@enardo/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type BackoffOptions,
  type OutboxLogger,
  OutboxRelay,
} from "~/outbox-relay";
import { FakeEventBus } from "./support/fake-event-bus";
import { FakeOutboxLogger } from "./support/fake-outbox-logger";
import { FakeOutboxStore } from "./support/fake-outbox-store";

type OrderPlaced = Event<{ orderId: string }, "order.placed">;

const HOUR = 3_600_000;
const START = new Date("2026-12-01T10:00:00.000Z");

function orderPlaced(n: number, occurredAt: string): OrderPlaced {
  return {
    eventId: `event-${String(n)}`,
    eventName: "order.placed",
    occurredAt: new Date(occurredAt),
    payload: { orderId: `order-${String(n)}` },
  };
}

/** The error a bus rejects with when a handler of `eventId` threw. */
function handlersFailed(eventId: string): EventHandlersFailedError {
  return new EventHandlersFailedError([
    {
      eventIndex: 0,
      eventId,
      eventName: "order.placed",
      handlerIndex: 1,
      error: new Error("the handler failed"),
    },
  ]);
}

/**
 * An `@enardo/*` error, recognized by `isBaseErrorLike`, of a code other
 * than `EVENT_HANDLERS_FAILED`, with `details.failures` of the same shape.
 */
class DeliveryRefusedError extends BaseError {
  override readonly name = "DeliveryRefusedError";
  declare readonly code: "DELIVERY_REFUSED";
  declare readonly details: {
    readonly failures: readonly EventHandlerFailure[];
  };

  constructor(failures: readonly EventHandlerFailure[]) {
    super("The delivery was refused", {
      code: "DELIVERY_REFUSED",
      details: { failures },
    });
  }
}

/** The relay's clock: it moves only when the test moves it. */
class FakeClock {
  #current: Date;

  constructor(start: Date) {
    this.#current = start;
  }

  readonly now = (): Date => this.#current;

  advance(ms: number): Date {
    this.#current = new Date(this.#current.getTime() + ms);
    return this.#current;
  }
}

/** A logger whose `warn` throws, as a broken app logger may. */
class ThrowingWarnLogger implements OutboxLogger {
  warns = 0;

  debug(): void {
    // Nothing to record.
  }

  warn(): void {
    this.warns += 1;
    throw new Error("the logger failed");
  }
}

type Settlement = "pending" | "resolved" | "rejected";

/** The state of `promise`, read at any time. */
function track(promise: Promise<unknown>): () => Settlement {
  let state: Settlement = "pending";
  promise.then(
    () => {
      state = "resolved";
    },
    () => {
      state = "rejected";
    },
  );
  return () => state;
}

/** Runs the pending promise jobs and the timers due now, without moving the fake time. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/**
 * Whether `value`, or a value nested in it a few levels down (an object's
 * own enumerable fields, an array's items), satisfies `matches`. The spec
 * names what a log entry holds, not under which key. A value in `apart` is
 * neither matched nor searched: what the log holds apart from it, so that
 * the error's own fields (a `BaseError`'s `details`) do not count.
 */
function holds(
  value: unknown,
  matches: (candidate: unknown) => boolean,
  apart: readonly unknown[] = [],
  depth = 3,
): boolean {
  if (apart.includes(value)) {
    return false;
  }
  if (matches(value)) {
    return true;
  }
  if (depth === 0 || typeof value !== "object" || value === null) {
    return false;
  }
  return Object.values(value).some((child) =>
    holds(child, matches, apart, depth - 1),
  );
}

function deepEquals(expected: unknown): (candidate: unknown) => boolean {
  return (candidate) => {
    try {
      expect(candidate).toEqual(expected);
      return true;
    } catch {
      return false;
    }
  };
}

function sameDate(expected: Date): (candidate: unknown) => boolean {
  return (candidate) =>
    candidate instanceof Date && candidate.getTime() === expected.getTime();
}

function setup(
  options: {
    readonly sweepInterval?: number;
    readonly leaseDuration?: number;
    readonly backoff?: BackoffOptions;
    readonly logger?: OutboxLogger;
    /** `null` leaves the relay's default, `Math.random`. Default `() => 0`. */
    readonly random?: (() => number) | null;
  } = {},
) {
  const store = new FakeOutboxStore<OrderPlaced>();
  const bus = new FakeEventBus<OrderPlaced>();
  const logger = new FakeOutboxLogger();
  const clock = new FakeClock(START);
  const { random = () => 0, ...rest } = options;
  const relay = new OutboxRelay<OrderPlaced>({
    store,
    bus,
    logger,
    now: clock.now,
    ...(random === null ? {} : { random }),
    ...rest,
  });
  const append = (...events: OrderPlaced[]): Promise<void> =>
    store.append(events);
  return { store, bus, logger, clock, relay, append };
}

describe("OutboxRelay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("a delivery that fails", () => {
    it("a handler that rejects: reschedule at now() + backoffDelay(attempts), a warn with eventId, eventName, attempts, the next attempt's date and the failures; no markDispatched", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: HOUR,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const failure = handlersFailed("event-1");
      const publishing = bus.holdNextPublish();
      bus.failNextPublish(failure);

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);

      // The next attempt is timed from when the delivery failed.
      const failedAt = clock.advance(250);
      publishing.resolve();
      await flush();

      // The defaults: 1000 * 2^0, times the jitter of random 0, 0.5.
      const nextAttemptAt = new Date(failedAt.getTime() + 500);
      expect(store.rescheduleCalls).toEqual([
        { eventId: "event-1", token: "lease-1", at: nextAttemptAt },
      ]);
      expect(store.markDispatchedCalls).toEqual([]);
      expect(store.message("event-1")).toMatchObject({
        status: "pending",
        attempts: 1,
        nextAttemptAt,
        lease: null,
      });

      const warns = logger.at("warn");
      expect(warns).toHaveLength(1);
      const metadata = warns[0]?.metadata;
      expect(metadata).toEqual(
        expect.objectContaining({
          eventId: "event-1",
          eventName: "order.placed",
          attempts: 1,
        }),
      );
      expect(
        holds(metadata, sameDate(nextAttemptAt)),
        "the warn holds the next attempt's date",
      ).toBe(true);
      expect(
        holds(metadata, deepEquals(failure.details.failures), [failure]),
        "the warn holds the error's details.failures, apart from the error",
      ).toBe(true);
      expect(logger.at("debug")).toEqual([]);

      // The round goes on: it claims again, and the rescheduled message is
      // not due yet.
      expect(store.claimCalls).toHaveLength(2);
      expect(bus.publishCalls).toHaveLength(1);
    });

    it("a handler that rejects 5 times then resolves: 6 deliveries, each retry due at its backoff, then dispatched", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: HOUR,
        leaseDuration: 60_000,
        backoff: { baseDelay: 100, factor: 3, maxDelay: 10_000 },
        // A jitter of 0.75.
        random: () => 0.5,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      for (let failure = 0; failure < 5; failure += 1) {
        bus.failNextPublish(handlersFailed("event-1"));
      }

      relay.start();
      await flush();

      // 100 * 3^(attempts - 1) * 0.75, for attempts 1 to 5.
      const delays = [75, 225, 675, 2_025, 6_075];
      for (const [index, delay] of delays.entries()) {
        const attempts = index + 1;
        expect(bus.publishCalls).toHaveLength(attempts);
        expect(store.rescheduleCalls).toHaveLength(attempts);
        expect(store.rescheduleCalls[index]?.at).toEqual(
          new Date(clock.now().getTime() + delay),
        );

        // One millisecond early: not due.
        clock.advance(delay - 1);
        relay.wake();
        await flush();
        expect(bus.publishCalls).toHaveLength(attempts);

        clock.advance(1);
        relay.wake();
        await flush();
      }

      expect(bus.published().map((event) => event.eventId)).toEqual(
        Array.from({ length: 6 }, () => "event-1"),
      );
      expect(store.rescheduleCalls).toHaveLength(5);
      expect(store.markDispatchedCalls).toHaveLength(1);
      expect(store.message("event-1")).toMatchObject({
        status: "dispatched",
        attempts: 6,
        lease: null,
      });
      expect(
        logger.at("warn").map((entry) => entry.metadata?.attempts),
      ).toEqual([1, 2, 3, 4, 5]);
    });

    it("a bus whose publish rejects with a plain Error: rescheduled, and a warn with the error", async () => {
      const { store, bus, logger, relay, append } = setup({
        sweepInterval: HOUR,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const error = new Error("the bus is down");
      bus.failNextPublish(error);

      relay.start();
      await flush();

      expect(store.rescheduleCalls).toEqual([
        {
          eventId: "event-1",
          token: "lease-1",
          at: new Date(START.getTime() + 500),
        },
      ]);
      expect(store.markDispatchedCalls).toEqual([]);
      const warns = logger.at("warn");
      expect(warns).toHaveLength(1);
      expect(warns[0]?.metadata).toEqual(
        expect.objectContaining({
          eventId: "event-1",
          eventName: "order.placed",
          attempts: 1,
        }),
      );
      expect(
        holds(warns[0]?.metadata, (candidate) => candidate === error),
        "the warn holds the error",
      ).toBe(true);
    });

    // Only an EVENT_HANDLERS_FAILED, recognized by its code, has its
    // failures logged: an error of another code with the same details is
    // logged as the error alone.
    it("a bus whose publish rejects with an error of another code that has details.failures: a warn with the error, and not its failures apart from it", async () => {
      const { bus, logger, relay, append } = setup({ sweepInterval: HOUR });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const failures = handlersFailed("event-1").details.failures;
      const error = new DeliveryRefusedError(failures);
      // The relay recognizes it as an @enardo/* error, then reads its code.
      expect(isBaseErrorLike(error)).toBe(true);
      bus.failNextPublish(error);

      relay.start();
      await flush();

      const warns = logger.at("warn");
      expect(warns).toHaveLength(1);
      expect(
        holds(warns[0]?.metadata, (candidate) => candidate === error),
        "the warn holds the error",
      ).toBe(true);
      expect(
        holds(warns[0]?.metadata, deepEquals(failures), [error]),
        "the warn holds no failures apart from the error",
      ).toBe(false);
    });

    it("draws the jitter from Math.random when no random is given", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const { store, bus, relay, append } = setup({
        sweepInterval: HOUR,
        random: null,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      bus.failNextPublish(new Error("the bus is down"));

      relay.start();
      await flush();

      expect(store.rescheduleCalls.map((call) => call.at)).toEqual([
        new Date(START.getTime() + 750),
      ]);
    });
  });

  describe("a lost lease", () => {
    it("markDispatched resolves false: a debug, no warn, and the round goes on to the next message", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: HOUR,
        leaseDuration: 10_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);
      const delivered = bus.publishCalls[0]?.event.eventId ?? "";
      const other = delivered === "event-1" ? "event-2" : "event-1";

      // The delivery outlasts its lease, and another relay claims the message.
      const takenOverAt = clock.advance(10_000);
      const otherLease = new Date(takenOverAt.getTime() + 10_000);
      store.takeOverLease(delivered, otherLease);
      publishing.resolve();
      await flush();

      expect(store.markDispatchedCalls.map((call) => call.eventId)).toEqual([
        delivered,
        other,
      ]);
      // The other relay's lease holds.
      expect(store.message(delivered)).toMatchObject({
        status: "pending",
        lease: { token: "lease-2", expiresAt: otherLease },
      });
      expect(store.message(other)?.status).toBe("dispatched");
      expect(logger.at("debug")).toHaveLength(1);
      expect(logger.at("warn")).toEqual([]);

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
    });

    it("reschedule resolves false: a debug, and the round goes on to the next message", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: HOUR,
        leaseDuration: 10_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      const publishing = bus.holdNextPublish();
      bus.failNextPublish(new Error("the bus is down"));

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);
      const delivered = bus.publishCalls[0]?.event.eventId ?? "";
      const other = delivered === "event-1" ? "event-2" : "event-1";
      const deliveredAt = store.message(delivered)?.nextAttemptAt;

      const takenOverAt = clock.advance(10_000);
      const otherLease = new Date(takenOverAt.getTime() + 10_000);
      store.takeOverLease(delivered, otherLease);
      publishing.resolve();
      await flush();

      expect(store.rescheduleCalls.map((call) => call.eventId)).toEqual([
        delivered,
      ]);
      // The other relay's lease holds, and the message's due date with it.
      expect(store.message(delivered)).toMatchObject({
        status: "pending",
        nextAttemptAt: deliveredAt,
        lease: { token: "lease-2", expiresAt: otherLease },
      });
      expect(store.markDispatchedCalls.map((call) => call.eventId)).toEqual([
        other,
      ]);
      expect(store.message(other)?.status).toBe("dispatched");
      expect(logger.at("debug")).toHaveLength(1);
      // The failed delivery's.
      expect(logger.at("warn")).toHaveLength(1);

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
    });
  });

  describe("a store that rejects", () => {
    it("claim rejects: a warn, the round ends, and the next sweep delivers the message", async () => {
      const { store, bus, logger, relay, append } = setup({
        sweepInterval: 1_000,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      store.failNextClaim(new Error("the database is down"));

      relay.start();
      await flush();

      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(0);
      expect(logger.at("warn")).toHaveLength(1);
      expect(store.message("event-1")).toMatchObject({
        status: "pending",
        attempts: 0,
        lease: null,
      });

      await vi.advanceTimersByTimeAsync(999);
      expect(store.claimCalls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.message("event-1")?.status).toBe("dispatched");
      expect(logger.at("warn")).toHaveLength(1);
    });

    it("claim rejects: wake() starts a new round that delivers, and stop() resolves at once", async () => {
      const { store, bus, logger, relay, append } = setup({
        sweepInterval: HOUR,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      store.failNextClaim(new Error("the database is down"));

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(0);
      expect(logger.at("warn")).toHaveLength(1);

      relay.wake();
      await flush();
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.message("event-1")?.status).toBe("dispatched");

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
    });

    it("markDispatched rejects: a warn, the round ends; the next sweep starts a round, and the message is claimed again once its lease expires", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: 1_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      store.failNextMarkDispatched(new Error("the database is down"));

      relay.start();
      await flush();

      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(1);
      expect(store.markDispatchedCalls).toHaveLength(1);
      expect(store.rescheduleCalls).toEqual([]);
      expect(logger.at("warn")).toHaveLength(1);
      const delivered = bus.publishCalls[0]?.event.eventId ?? "";
      const other = delivered === "event-1" ? "event-2" : "event-1";
      // Still under the relay's lease.
      expect(store.message(delivered)).toMatchObject({
        status: "pending",
        lease: { token: "lease-1" },
      });
      expect(store.message(other)).toMatchObject({
        status: "pending",
        attempts: 0,
      });

      await vi.advanceTimersByTimeAsync(1_000);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        delivered,
        other,
      ]);
      expect(store.message(other)?.status).toBe("dispatched");
      expect(store.message(delivered)?.status).toBe("pending");

      // The lease, 30_000 by default, expires.
      clock.advance(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        delivered,
        other,
        delivered,
      ]);
      expect(store.message(delivered)).toMatchObject({
        status: "dispatched",
        attempts: 2,
      });
      expect(logger.at("warn")).toHaveLength(1);
    });

    it("reschedule rejects: a warn, the round ends; the next sweep starts a round, and the message is claimed again once its lease expires", async () => {
      const { store, bus, logger, clock, relay, append } = setup({
        sweepInterval: 1_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      const publishError = new Error("the bus is down");
      bus.failNextPublish(publishError);
      store.failNextReschedule(new Error("the database is down"));

      relay.start();
      await flush();

      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(1);
      expect(store.rescheduleCalls).toHaveLength(1);
      expect(store.markDispatchedCalls).toEqual([]);
      const delivered = bus.publishCalls[0]?.event.eventId ?? "";
      const other = delivered === "event-1" ? "event-2" : "event-1";
      // The failed delivery's warn, and the store's.
      const warns = logger.at("warn");
      expect(warns).toHaveLength(2);
      expect(
        warns.some(
          (entry) =>
            entry.metadata?.eventId === delivered &&
            holds(entry.metadata, (candidate) => candidate === publishError),
        ),
        "a warn of the failed delivery",
      ).toBe(true);
      expect(store.message(delivered)).toMatchObject({
        status: "pending",
        lease: { token: "lease-1" },
      });

      await vi.advanceTimersByTimeAsync(1_000);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        delivered,
        other,
      ]);
      expect(store.message(other)?.status).toBe("dispatched");

      clock.advance(30_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        delivered,
        other,
        delivered,
      ]);
      expect(store.message(delivered)?.status).toBe("dispatched");
    });
  });

  describe("a logger whose warn throws", () => {
    it("after a failed delivery, leaves the relay able to run later rounds", async () => {
      const logger = new ThrowingWarnLogger();
      const { store, bus, clock, relay, append } = setup({
        sweepInterval: HOUR,
        logger,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      bus.failNextPublish(new Error("the bus is down"));

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);
      expect(logger.warns).toBeGreaterThanOrEqual(1);

      // Past the backoff and the lease alike, whichever the relay left.
      clock.advance(HOUR);
      await append(orderPlaced(2, "2026-12-01T10:30:00.000Z"));
      relay.wake();
      await flush();

      expect(store.message("event-1")?.status).toBe("dispatched");
      expect(store.message("event-2")?.status).toBe("dispatched");

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
    });

    it("after a claim that rejects, leaves the relay able to run later rounds", async () => {
      const logger = new ThrowingWarnLogger();
      const { store, relay, append } = setup({
        sweepInterval: HOUR,
        logger,
      });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      store.failNextClaim(new Error("the database is down"));

      relay.start();
      await flush();
      expect(logger.warns).toBe(1);

      relay.wake();
      await flush();
      expect(store.message("event-1")?.status).toBe("dispatched");

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
    });
  });

  describe("misuse", () => {
    it("start() on a running relay throws Error, and runs no round", async () => {
      const { store, relay } = setup({ sweepInterval: 1_000 });

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      expect(() => {
        relay.start();
      }).toThrow(Error);
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      // Still one sweep.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.claimCalls).toHaveLength(2);
    });

    it("start() while a stop() is pending throws Error; once it resolved, start() runs the relay again", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: HOUR });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();
      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("pending");

      expect(() => {
        relay.start();
      }).toThrow(Error);

      publishing.resolve();
      await flush();
      expect(stopped()).toBe("resolved");
      expect(store.claimCalls).toHaveLength(1);

      await append(orderPlaced(2, "2026-12-01T09:01:00.000Z"));
      relay.start();
      await flush();
      expect(store.message("event-2")?.status).toBe("dispatched");
    });

    it("a second stop() while the first is pending resolves when the first does", async () => {
      const { bus, relay, append } = setup({ sweepInterval: HOUR });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();
      const first = track(relay.stop());
      const second = track(relay.stop());
      await flush();
      expect(first()).toBe("pending");
      expect(second()).toBe("pending");

      publishing.resolve();
      await flush();
      expect(first()).toBe("resolved");
      expect(second()).toBe("resolved");
    });
  });

  describe("options out of range", () => {
    const construct = (
      options: Partial<
        Omit<
          ConstructorParameters<typeof OutboxRelay<OrderPlaced>>[0],
          "store" | "bus"
        >
      >,
    ): OutboxRelay<OrderPlaced> =>
      new OutboxRelay<OrderPlaced>({
        store: new FakeOutboxStore<OrderPlaced>(),
        bus: new FakeEventBus<OrderPlaced>(),
        ...options,
      });

    it.each([
      ["leaseDuration 0", { leaseDuration: 0 }],
      ["leaseDuration -1", { leaseDuration: -1 }],
      ["leaseDuration NaN", { leaseDuration: Number.NaN }],
      ["leaseDuration Infinity", { leaseDuration: Number.POSITIVE_INFINITY }],
      ["sweepInterval -1", { sweepInterval: -1 }],
      ["sweepInterval 0", { sweepInterval: 0 }],
      ["sweepInterval NaN", { sweepInterval: Number.NaN }],
      ["sweepInterval Infinity", { sweepInterval: Number.POSITIVE_INFINITY }],
      // Longer than a timer keeps: it would fire at once.
      ["sweepInterval 2_147_483_648", { sweepInterval: 2_147_483_648 }],
      ["baseDelay NaN", { backoff: { baseDelay: Number.NaN } }],
      ["baseDelay 0", { backoff: { baseDelay: 0 } }],
      [
        "baseDelay Infinity",
        { backoff: { baseDelay: Number.POSITIVE_INFINITY } },
      ],
      [
        "maxDelay Infinity",
        { backoff: { maxDelay: Number.POSITIVE_INFINITY } },
      ],
      ["maxDelay 0", { backoff: { maxDelay: 0 } }],
      ["factor 0.5", { backoff: { factor: 0.5 } }],
      ["factor NaN", { backoff: { factor: Number.NaN } }],
      ["factor Infinity", { backoff: { factor: Number.POSITIVE_INFINITY } }],
      [
        "maxDelay below baseDelay",
        { backoff: { baseDelay: 2_000, maxDelay: 1_000 } },
      ],
      // The default maxDelay, 300_000, is below it.
      ["baseDelay 600_000 alone", { backoff: { baseDelay: 600_000 } }],
    ] as const)("%s → RangeError", (_case, options) => {
      expect(() => construct(options)).toThrow(RangeError);
    });

    it.each([
      ["sweepInterval 2_147_483_647", { sweepInterval: 2_147_483_647 }],
      [
        "baseDelay 600_000 with maxDelay 600_000",
        { backoff: { baseDelay: 600_000, maxDelay: 600_000 } },
      ],
      ["factor 1", { backoff: { factor: 1 } }],
      [
        "maxDelay equal to baseDelay",
        { backoff: { baseDelay: 5, maxDelay: 5 } },
      ],
      [
        "leaseDuration 1 and sweepInterval 1",
        { leaseDuration: 1, sweepInterval: 1 },
      ],
    ] as const)("%s → accepted", (_case, options) => {
      expect(construct(options)).toBeInstanceOf(OutboxRelay);
    });
  });
});
