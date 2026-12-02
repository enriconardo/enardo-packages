import type {
  Transaction,
  TransactionManager,
} from "@enardo/transaction-manager";

/** The transaction the fake manager hands to `work`. */
export interface FakeTransaction extends Transaction {
  readonly id: string;
}

/**
 * Runs `work` once, in a transaction of its own, and records what became of
 * each one: committed when `work` resolves, rolled back when it rejects.
 */
export class FakeTransactionManager implements TransactionManager<FakeTransaction> {
  /** Every transaction opened, in order. */
  readonly opened: FakeTransaction[] = [];
  readonly committed: FakeTransaction[] = [];
  readonly rolledBack: FakeTransaction[] = [];
  readonly #open = new Set<FakeTransaction>();

  async runInTransaction<T>(
    work: (transaction: FakeTransaction) => Promise<T>,
  ): Promise<T> {
    const transaction: FakeTransaction = {
      id: `transaction-${String(this.opened.length + 1)}`,
    };
    this.opened.push(transaction);
    this.#open.add(transaction);
    try {
      const result = await work(transaction);
      this.committed.push(transaction);
      return result;
    } catch (error) {
      this.rolledBack.push(transaction);
      throw error;
    } finally {
      this.#open.delete(transaction);
    }
  }

  /** Whether `transaction` is still running: its `work` has not settled. */
  isOpen(transaction: FakeTransaction): boolean {
    return this.#open.has(transaction);
  }

  isCommitted(transaction: FakeTransaction): boolean {
    return this.committed.includes(transaction);
  }
}
