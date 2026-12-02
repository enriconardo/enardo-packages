import type { UnitOfWork } from "@enardo/uow-repository";

/** What a {@link RelayWakingUnitOfWork} wakes. */
export interface RelayWaker {
  wake(): void;
}

/** A unit of work that wakes the relay once its commit has succeeded. */
export class RelayWakingUnitOfWork implements UnitOfWork {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly relay: RelayWaker,
  ) {}

  async execute<TResult>(work: () => Promise<TResult>): Promise<TResult> {
    const result = await this.unitOfWork.execute(work);
    this.relay.wake();
    return result;
  }

  hasPendingChanges(): boolean {
    return this.unitOfWork.hasPendingChanges();
  }
}
