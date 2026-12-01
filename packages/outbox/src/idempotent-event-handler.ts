import type { Event, EventHandler } from "@enardo/events";
import type {
  Transaction,
  TransactionManager,
} from "@enardo/transaction-manager";
import type { HandledEventStore } from "./handled-event-store";

/** A handler whose effect runs in the transaction the wrapper opens. */
export interface TransactionalEventHandler<
  E extends Event,
  TTransaction extends Transaction,
  TContext = undefined,
> {
  handle(
    event: E,
    transaction: TTransaction,
    context: TContext,
  ): Promise<unknown>;
}

/** Options of an {@link IdempotentEventHandler}. */
export interface IdempotentEventHandlerOptions<
  TTransaction extends Transaction,
> {
  /** The handler's name in the marks: stable across deploys, unique among the handlers of an event. */
  readonly name: string;
  readonly transactionManager: TransactionManager<TTransaction>;
  readonly store: HandledEventStore<TTransaction>;
}

/**
 * Wraps a handler so that each event runs it once per `name`: the mark and the
 * handler's writes commit together, or neither does.
 */
export class IdempotentEventHandler<
  E extends Event,
  TTransaction extends Transaction,
  TContext = undefined,
> implements EventHandler<E, TContext> {
  constructor(
    private readonly handler: TransactionalEventHandler<
      E,
      TTransaction,
      TContext
    >,
    private readonly options: IdempotentEventHandlerOptions<TTransaction>,
  ) {}

  /** Resolves the handler's result, or `undefined` when the event was already handled. */
  handle(event: E, context: TContext): Promise<unknown> {
    const { name, transactionManager, store } = this.options;
    return transactionManager.runInTransaction(async (transaction) => {
      const first = await store.markHandled(event.eventId, name, transaction);
      if (!first) {
        return undefined;
      }
      return this.handler.handle(event, transaction, context);
    });
  }
}
