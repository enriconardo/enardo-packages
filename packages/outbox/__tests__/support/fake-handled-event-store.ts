import type { HandledEventStore } from "~/handled-event-store";
import type {
  FakeTransaction,
  FakeTransactionManager,
} from "./fake-transaction-manager";

/** One call of `markHandled`, as it was made. */
export interface MarkHandledCall {
  readonly eventId: string;
  readonly handlerName: string;
  readonly transaction: FakeTransaction;
}

/** A mark, as a committed transaction left it. */
export interface HandledMark {
  readonly eventId: string;
  readonly handlerName: string;
}

interface StoredMark extends HandledMark {
  /** The transaction that wrote it; `null` for a mark seeded as committed. */
  readonly transaction: FakeTransaction | null;
}

/**
 * Keeps marks with the transaction that wrote them: a mark counts once its
 * transaction committed, or inside the transaction that wrote it, so a
 * rolled-back transaction leaves no mark.
 */
export class FakeHandledEventStore implements HandledEventStore<FakeTransaction> {
  readonly calls: MarkHandledCall[] = [];
  readonly #marks: StoredMark[] = [];

  constructor(private readonly transactionManager: FakeTransactionManager) {}

  markHandled(
    eventId: string,
    handlerName: string,
    transaction: FakeTransaction,
  ): Promise<boolean> {
    this.calls.push({ eventId, handlerName, transaction });
    const found = this.#marks.some(
      (mark) =>
        mark.eventId === eventId &&
        mark.handlerName === handlerName &&
        this.#visibleTo(mark, transaction),
    );
    if (found) {
      return Promise.resolve(false);
    }
    this.#marks.push({ eventId, handlerName, transaction });
    return Promise.resolve(true);
  }

  /** Records a mark as already committed, as a previous delivery left it. */
  seed(eventId: string, handlerName: string): void {
    this.#marks.push({ eventId, handlerName, transaction: null });
  }

  /** The committed marks. */
  marks(): HandledMark[] {
    return this.#marks
      .filter(
        (mark) =>
          mark.transaction === null ||
          this.transactionManager.isCommitted(mark.transaction),
      )
      .map(({ eventId, handlerName }) => ({ eventId, handlerName }));
  }

  #visibleTo(mark: StoredMark, transaction: FakeTransaction): boolean {
    return (
      mark.transaction === null ||
      mark.transaction === transaction ||
      this.transactionManager.isCommitted(mark.transaction)
    );
  }
}
