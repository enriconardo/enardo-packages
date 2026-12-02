import type { Transaction } from "@enardo/transaction-manager";

/** Records which handler handled which event, for idempotent handlers. */
export interface HandledEventStore<TContext extends Transaction = Transaction> {
  /**
   * Records that `handlerName` handled `eventId`, inside the transaction of
   * `context`. Resolves `true` when this call recorded it, `false` when it
   * was already recorded.
   */
  markHandled(
    eventId: string,
    handlerName: string,
    context: TContext,
  ): Promise<boolean>;
}
