import type { Event } from "@enardo/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OutboxRelay } from "~/outbox-relay";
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

function setup(
  options: {
    readonly sweepInterval?: number;
    readonly leaseDuration?: number;
  } = {},
) {
  const store = new FakeOutboxStore<OrderPlaced>();
  const bus = new FakeEventBus<OrderPlaced>();
  const logger = new FakeOutboxLogger();
  const clock = new FakeClock(START);
  const relay = new OutboxRelay<OrderPlaced>({
    store,
    bus,
    logger,
    now: clock.now,
    ...options,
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
  });

  describe("a delivery that succeeds", () => {
    it("start() delivers a pending message: the bus gets the event's four fields, and markDispatched gets the clock's date", async () => {
      const { store, bus, logger, clock, relay, append } = setup();
      const event = orderPlaced(1, "2026-12-01T09:00:00.000Z");
      await append(event);
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();

      expect(store.claimCalls).toEqual([{ now: START, leaseDuration: 30_000 }]);
      expect(bus.publishCalls).toHaveLength(1);
      expect(bus.publishCalls[0]?.event).toEqual({
        eventId: "event-1",
        eventName: "order.placed",
        payload: { orderId: "order-1" },
        occurredAt: new Date("2026-12-01T09:00:00.000Z"),
      });
      expect(bus.publishCalls[0]?.event.occurredAt).toBeInstanceOf(Date);
      expect(bus.publishCalls[0]?.context[0]).toBeUndefined();
      expect(store.markDispatchedCalls).toEqual([]);

      const dispatchedAt = clock.advance(250);
      publishing.resolve();
      await flush();

      expect(store.markDispatchedCalls).toEqual([
        { eventId: "event-1", token: "lease-1", at: dispatchedAt },
      ]);
      expect(store.message("event-1")).toMatchObject({
        status: "dispatched",
        dispatchedAt,
        lease: null,
        attempts: 1,
      });
      // The round claims again after the delivery, finds nothing and ends.
      expect(store.claimCalls).toEqual([
        { now: START, leaseDuration: 30_000 },
        { now: dispatchedAt, leaseDuration: 30_000 },
      ]);
      expect(store.rescheduleCalls).toEqual([]);
      expect(logger.at("warn")).toEqual([]);
    });

    it("a round delivers every due message, one at a time, until claim resolves null", async () => {
      const { store, bus, logger, relay, append } = setup();
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
        orderPlaced(3, "2026-12-01T09:02:00.000Z"),
      );
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();

      // The first delivery is pending: no second claim before it ends.
      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(1);

      publishing.resolve();
      await flush();

      expect(
        bus
          .published()
          .map((event) => event.eventId)
          .sort(),
      ).toEqual(["event-1", "event-2", "event-3"]);
      expect(
        store.markDispatchedCalls.map((call) => call.eventId).sort(),
      ).toEqual(["event-1", "event-2", "event-3"]);
      for (const eventId of ["event-1", "event-2", "event-3"]) {
        expect(store.message(eventId)?.status).toBe("dispatched");
      }
      expect(store.claimCalls).toHaveLength(4);
      expect(bus.maxConcurrentPublishes).toBe(1);
      expect(store.maxConcurrentCalls).toBe(1);
      expect(logger.at("warn")).toEqual([]);
    });
  });

  describe("wake()", () => {
    it("delivers a message appended after start() without waiting for an hour-long sweep", async () => {
      const { store, bus, relay, append } = setup({
        sweepInterval: HOUR,
        leaseDuration: 10_000,
      });

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      await flush();
      expect(bus.publishCalls).toHaveLength(0);

      relay.wake();
      await flush();

      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.markDispatchedCalls.map((call) => call.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.message("event-1")?.status).toBe("dispatched");
      expect(store.claimCalls[1]).toEqual({
        now: START,
        leaseDuration: 10_000,
      });
    });

    it("called three times during a round whose delivery is pending, runs exactly one more round after it", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: HOUR });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      relay.wake();
      relay.wake();
      relay.wake();
      await flush();
      // No round starts while one runs.
      expect(store.claimCalls).toHaveLength(1);

      publishing.resolve();
      await flush();

      // The round: the claim of event-1, then the claim that finds nothing.
      // Then the one round the wakes asked for: one claim, which finds nothing.
      expect(store.claimCalls).toHaveLength(3);
      expect(store.message("event-1")?.status).toBe("dispatched");

      await vi.advanceTimersByTimeAsync(HOUR - 1);
      expect(store.claimCalls).toHaveLength(3);
      expect(store.maxConcurrentCalls).toBe(1);
    });

    // The gap between the claim that ends a round and the round's end: a
    // wake there still runs one more round, or the message waits an hour.
    // How many promise jobs the relay takes to end its round is its own
    // business, so the wake comes at each of the first ten.
    it("called within ten microtasks after the round's last claim resolved null, still runs a round that delivers the message", async () => {
      for (let microtasks = 0; microtasks < 10; microtasks += 1) {
        const { store, bus, relay, append } = setup({ sweepInterval: HOUR });
        const claim = store.claim.bind(store);
        const woken: Promise<void>[] = [];
        store.claim = (options) => {
          const claimed = claim(options);
          if (woken.length === 0) {
            woken.push(
              claimed.then(async (message) => {
                expect(message).toBeNull();
                for (let job = 0; job < microtasks; job += 1) {
                  await Promise.resolve();
                }
                // The fake appends at once: awaiting it would add a job.
                void append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
                relay.wake();
              }),
            );
          }
          return claimed;
        };

        relay.start();
        await flush();
        await woken[0];
        await flush();

        // The first round's claim, then the woken round's: the message's,
        // and the one that finds nothing.
        expect(
          store.claimCalls,
          `claims with a wake ${String(microtasks)} microtasks after`,
        ).toHaveLength(3);
        expect(bus.published().map((event) => event.eventId)).toEqual([
          "event-1",
        ]);
        expect(
          store.message("event-1")?.status,
          `the message with a wake ${String(microtasks)} microtasks after`,
        ).toBe("dispatched");

        const stopped = track(relay.stop());
        await flush();
        expect(stopped()).toBe("resolved");
      }
    });
  });

  describe("the sweep", () => {
    it("without wake(), delivers a message appended after start() at the next sweep, and again at the one after", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: 1_000 });

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      await vi.advanceTimersByTimeAsync(999);
      expect(bus.publishCalls).toHaveLength(0);
      expect(store.claimCalls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.message("event-1")?.status).toBe("dispatched");

      await append(orderPlaced(2, "2026-12-01T09:01:00.000Z"));
      await vi.advanceTimersByTimeAsync(999);
      expect(bus.publishCalls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
        "event-2",
      ]);
      expect(store.message("event-2")?.status).toBe("dispatched");
    });

    it("a sweep tick during a round whose delivery is pending runs exactly one more round after it", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: 1_000 });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      const publishing = bus.holdNextPublish();

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);

      // Three intervals pass while the delivery is pending.
      await vi.advanceTimersByTimeAsync(3_000);
      expect(store.claimCalls).toHaveLength(1);

      publishing.resolve();
      await flush();

      // The round's claim that finds nothing, then the one round the ticks
      // asked for.
      expect(store.claimCalls).toHaveLength(3);
      expect(store.message("event-1")?.status).toBe("dispatched");
      expect(store.maxConcurrentCalls).toBe(1);
    });
  });

  describe("stop()", () => {
    it("while a delivery is pending, resolves once the delivery and its markDispatched are done; no claim, queued round or sweep follows", async () => {
      const { store, bus, logger, relay, append } = setup({
        sweepInterval: 1_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      const publishing = bus.holdNextPublish();
      const marking = store.holdNextMarkDispatched();

      relay.start();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);
      const delivered = bus.publishCalls[0]?.event.eventId;
      const other = delivered === "event-1" ? "event-2" : "event-1";

      relay.wake();
      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("pending");

      publishing.resolve();
      await flush();
      expect(store.markDispatchedCalls).toHaveLength(1);
      expect(stopped()).toBe("pending");

      marking.resolve();
      await flush();
      expect(stopped()).toBe("resolved");

      expect(store.message(delivered ?? "")?.status).toBe("dispatched");
      expect(store.claimCalls).toHaveLength(1);
      expect(store.message(other)).toMatchObject({
        status: "pending",
        attempts: 0,
        lease: null,
      });

      relay.wake();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(1);
      expect(logger.at("warn")).toEqual([]);
    });

    it("while a claim is pending, delivers and marks the message the claim resolves before it resolves; no claim follows", async () => {
      const { store, bus, logger, relay, append } = setup({
        sweepInterval: 1_000,
      });
      await append(
        orderPlaced(1, "2026-12-01T09:00:00.000Z"),
        orderPlaced(2, "2026-12-01T09:01:00.000Z"),
      );
      const claiming = store.holdNextClaim();
      const marking = store.holdNextMarkDispatched();

      relay.start();
      await flush();
      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(0);

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("pending");

      claiming.resolve();
      await flush();
      expect(bus.publishCalls).toHaveLength(1);
      const delivered = bus.publishCalls[0]?.event.eventId;
      expect(store.markDispatchedCalls.map((call) => call.eventId)).toEqual([
        delivered,
      ]);
      expect(stopped()).toBe("pending");

      marking.resolve();
      await flush();
      expect(stopped()).toBe("resolved");
      expect(store.message(delivered ?? "")?.status).toBe("dispatched");
      expect(store.claimCalls).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.claimCalls).toHaveLength(1);
      expect(bus.publishCalls).toHaveLength(1);
      expect(logger.at("warn")).toEqual([]);
    });

    // The sweep's timer keeps a Node process alive while the relay runs:
    // stop() is how the app lets it exit.
    it("clears the sweep's timer: none is left once it resolves, and after start() again one tick runs one round", async () => {
      const { store, relay } = setup({ sweepInterval: 1_000 });
      const timersBefore = vi.getTimerCount();

      relay.start();
      await flush();
      expect(vi.getTimerCount()).toBeGreaterThan(timersBefore);

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
      expect(vi.getTimerCount()).toBe(timersBefore);

      relay.start();
      await flush();
      const claimsAfterRestart = store.claimCalls.length;

      // One tick of the one sweep: one round, whose claim finds nothing.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.claimCalls).toHaveLength(claimsAfterRestart + 1);
    });

    it("on a relay never started, resolves at once; start() then delivers", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: HOUR });

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
      expect(store.claimCalls).toHaveLength(0);

      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));
      relay.start();
      await flush();

      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
      ]);
      expect(store.message("event-1")?.status).toBe("dispatched");
    });

    it("once resolved, lets start() run the relay again: a round at once, then the sweep", async () => {
      const { store, bus, relay, append } = setup({ sweepInterval: 1_000 });
      await append(orderPlaced(1, "2026-12-01T09:00:00.000Z"));

      relay.start();
      await flush();
      expect(store.message("event-1")?.status).toBe("dispatched");

      const stopped = track(relay.stop());
      await flush();
      expect(stopped()).toBe("resolved");
      // A stop() on a stopped relay resolves at once.
      const stoppedAgain = track(relay.stop());
      await flush();
      expect(stoppedAgain()).toBe("resolved");

      await append(orderPlaced(2, "2026-12-01T09:01:00.000Z"));
      const claimsWhileStopped = store.claimCalls.length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.claimCalls).toHaveLength(claimsWhileStopped);
      expect(bus.publishCalls).toHaveLength(1);

      relay.start();
      await flush();
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
        "event-2",
      ]);
      expect(store.message("event-2")?.status).toBe("dispatched");

      await append(orderPlaced(3, "2026-12-01T09:02:00.000Z"));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bus.published().map((event) => event.eventId)).toEqual([
        "event-1",
        "event-2",
        "event-3",
      ]);
      expect(store.message("event-3")?.status).toBe("dispatched");
    });
  });
});
