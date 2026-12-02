import type { Event, EventHandler } from "@enardo/events";
import { describe, expect, it } from "vitest";
import {
  IdempotentEventHandler,
  type TransactionalEventHandler,
} from "~/idempotent-event-handler";
import { FakeHandledEventStore } from "./support/fake-handled-event-store";
import {
  type FakeTransaction,
  FakeTransactionManager,
} from "./support/fake-transaction-manager";

type OrderPlaced = Event<{ orderId: string }, "order.placed">;

interface AppContext {
  readonly requestId: string;
}

const event: OrderPlaced = {
  eventId: "event-1",
  eventName: "order.placed",
  occurredAt: new Date("2026-12-01T10:00:00.000Z"),
  payload: { orderId: "order-1" },
};

const context: AppContext = { requestId: "request-1" };

/** One call of the wrapped handler, with what was true when it ran. */
interface HandleCall {
  readonly event: OrderPlaced;
  readonly transaction: FakeTransaction;
  readonly context: AppContext;
  /** Whether the transaction was still open when the handler ran. */
  readonly inTransaction: boolean;
  /** How many `markHandled` calls the store had received when the handler ran. */
  readonly marksCalledBefore: number;
}

/**
 * A handler that records its calls and resolves `result`, or rejects with
 * `failure` while `failures` lasts. A class, so that the wrapper must call
 * `handle` on it.
 */
class RecordingHandler implements TransactionalEventHandler<
  OrderPlaced,
  FakeTransaction,
  AppContext
> {
  readonly calls: HandleCall[] = [];

  constructor(
    private readonly manager: FakeTransactionManager,
    private readonly store: FakeHandledEventStore,
    private readonly result: unknown,
    private readonly failure?: Error,
    private failures = 0,
  ) {}

  handle(
    received: OrderPlaced,
    transaction: FakeTransaction,
    receivedContext: AppContext,
  ): Promise<unknown> {
    this.calls.push({
      event: received,
      transaction,
      context: receivedContext,
      inTransaction: this.manager.isOpen(transaction),
      marksCalledBefore: this.store.calls.length,
    });
    if (this.failure && this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(this.failure);
    }
    return Promise.resolve(this.result);
  }
}

function setup(): {
  manager: FakeTransactionManager;
  store: FakeHandledEventStore;
} {
  const manager = new FakeTransactionManager();
  return { manager, store: new FakeHandledEventStore(manager) };
}

describe("IdempotentEventHandler", () => {
  it("marks the event in a transaction, then runs the handler in it with the bus's context, and returns its result", async () => {
    const { manager, store } = setup();
    const receipt = { sent: true };
    const inner = new RecordingHandler(manager, store, receipt);
    const wrapper: EventHandler<OrderPlaced, AppContext> =
      new IdempotentEventHandler(inner, {
        name: "send-receipt",
        transactionManager: manager,
        store,
      });

    const result = await wrapper.handle(event, context);

    expect(result).toBe(receipt);
    expect(manager.opened).toHaveLength(1);
    const [transaction] = manager.opened;
    expect(store.calls).toHaveLength(1);
    expect(store.calls[0]?.eventId).toBe("event-1");
    expect(store.calls[0]?.handlerName).toBe("send-receipt");
    expect(store.calls[0]?.transaction).toBe(transaction);
    expect(inner.calls).toHaveLength(1);
    const call = inner.calls[0];
    expect(call?.event).toBe(event);
    expect(call?.transaction).toBe(transaction);
    expect(call?.context).toBe(context);
    expect(call?.inTransaction).toBe(true);
    expect(call?.marksCalledBefore).toBe(1);
    expect(manager.committed).toEqual([transaction]);
    expect(store.marks()).toEqual([
      { eventId: "event-1", handlerName: "send-receipt" },
    ]);
  });

  it("skips the handler and resolves undefined when the same event comes a second time", async () => {
    const { manager, store } = setup();
    const inner = new RecordingHandler(manager, store, "handled");
    const wrapper = new IdempotentEventHandler(inner, {
      name: "send-receipt",
      transactionManager: manager,
      store,
    });

    await expect(wrapper.handle(event, context)).resolves.toBe("handled");
    const second = await wrapper.handle(event, context);

    expect(second).toBeUndefined();
    expect(inner.calls).toHaveLength(1);
    expect(store.calls).toHaveLength(2);
    expect(store.calls[1]?.eventId).toBe("event-1");
    expect(store.calls[1]?.handlerName).toBe("send-receipt");
    expect(store.calls[1]?.transaction).toBe(manager.opened[1]);
    expect(store.marks()).toEqual([
      { eventId: "event-1", handlerName: "send-receipt" },
    ]);
  });

  it("skips the handler when the store already holds the mark, from another instance's delivery", async () => {
    const { manager, store } = setup();
    store.seed("event-1", "send-receipt");
    const inner = new RecordingHandler(manager, store, "handled");
    const wrapper = new IdempotentEventHandler(inner, {
      name: "send-receipt",
      transactionManager: manager,
      store,
    });

    await expect(wrapper.handle(event, context)).resolves.toBeUndefined();

    expect(inner.calls).toHaveLength(0);
    expect(store.calls).toHaveLength(1);
    expect(store.calls[0]?.eventId).toBe("event-1");
    expect(store.calls[0]?.handlerName).toBe("send-receipt");
  });

  it("runs both handlers of one event when their wrappers have different names", async () => {
    const { manager, store } = setup();
    const receipt = new RecordingHandler(manager, store, "receipt sent");
    const stock = new RecordingHandler(manager, store, "stock reserved");
    const receiptWrapper = new IdempotentEventHandler(receipt, {
      name: "send-receipt",
      transactionManager: manager,
      store,
    });
    const stockWrapper = new IdempotentEventHandler(stock, {
      name: "reserve-stock",
      transactionManager: manager,
      store,
    });

    await expect(receiptWrapper.handle(event, context)).resolves.toBe(
      "receipt sent",
    );
    await expect(stockWrapper.handle(event, context)).resolves.toBe(
      "stock reserved",
    );

    expect(receipt.calls).toHaveLength(1);
    expect(stock.calls).toHaveLength(1);
    expect(stock.calls[0]?.event).toBe(event);
    expect(stock.calls[0]?.context).toBe(context);
    expect(store.calls.map((call) => call.handlerName)).toEqual([
      "send-receipt",
      "reserve-stock",
    ]);
    expect(store.marks()).toEqual([
      { eventId: "event-1", handlerName: "send-receipt" },
      { eventId: "event-1", handlerName: "reserve-stock" },
    ]);
  });

  it("rejects with the handler's error inside the transaction, leaving no mark, so the next delivery runs it again", async () => {
    const { manager, store } = setup();
    const failure = new Error("receipt not sent");
    const inner = new RecordingHandler(manager, store, "handled", failure, 1);
    const wrapper = new IdempotentEventHandler(inner, {
      name: "send-receipt",
      transactionManager: manager,
      store,
    });

    await expect(wrapper.handle(event, context)).rejects.toBe(failure);

    expect(manager.rolledBack).toEqual([manager.opened[0]]);
    expect(inner.calls[0]?.inTransaction).toBe(true);
    expect(store.marks()).toEqual([]);

    await expect(wrapper.handle(event, context)).resolves.toBe("handled");

    expect(inner.calls).toHaveLength(2);
    expect(store.marks()).toEqual([
      { eventId: "event-1", handlerName: "send-receipt" },
    ]);
  });
});
