import type { UnitOfWork } from "@enardo/uow-repository";
import { describe, expect, it } from "vitest";
import {
  RelayWakingUnitOfWork,
  type RelayWaker,
} from "~/relay-waking-unit-of-work";
import { deferred, settle } from "./support/deferred";

/** Counts its wakes. A class, so that the decorator must call `wake` on it. */
class CountingWaker implements RelayWaker {
  wakes = 0;

  wake(): void {
    this.wakes += 1;
  }
}

/**
 * An inner unit of work whose `execute` records the work it got and settles
 * as the test says, through `commit`.
 */
class ControlledUnitOfWork implements UnitOfWork {
  readonly works: (() => Promise<unknown>)[] = [];
  pendingChanges = false;

  constructor(private readonly commit: () => Promise<unknown>) {}

  execute<TResult>(work: () => Promise<TResult>): Promise<TResult> {
    this.works.push(work);
    return this.commit() as Promise<TResult>;
  }

  hasPendingChanges(): boolean {
    return this.pendingChanges;
  }
}

describe("RelayWakingUnitOfWork", () => {
  it("resolves with the inner result and wakes the relay once, after the inner execute resolved", async () => {
    const commit = deferred<{ orderId: string }>();
    const inner = new ControlledUnitOfWork(() => commit.promise);
    const relay = new CountingWaker();
    const unitOfWork = new RelayWakingUnitOfWork(inner, relay);
    const work = (): Promise<{ orderId: string }> =>
      Promise.resolve({ orderId: "from the work" });

    const result = unitOfWork.execute(work);
    await settle();

    expect(inner.works).toHaveLength(1);
    expect(inner.works[0]).toBe(work);
    expect(relay.wakes).toBe(0);

    const committed = { orderId: "order-1" };
    commit.resolve(committed);

    await expect(result).resolves.toBe(committed);
    expect(relay.wakes).toBe(1);
    await settle();
    expect(relay.wakes).toBe(1);
  });

  it("wakes the relay after every successful execute, whatever it resolved", async () => {
    const inner = new ControlledUnitOfWork(() => Promise.resolve(undefined));
    const relay = new CountingWaker();
    const unitOfWork = new RelayWakingUnitOfWork(inner, relay);

    await expect(
      unitOfWork.execute(() => Promise.resolve(undefined)),
    ).resolves.toBeUndefined();
    expect(relay.wakes).toBe(1);

    await unitOfWork.execute(() => Promise.resolve(undefined));
    expect(relay.wakes).toBe(2);
  });

  it("rejects with the inner error and wakes nothing when the inner execute rejects", async () => {
    const failure = new Error("commit failed");
    const inner = new ControlledUnitOfWork(() => Promise.reject(failure));
    const relay = new CountingWaker();
    const unitOfWork = new RelayWakingUnitOfWork(inner, relay);
    const work = (): Promise<string> => Promise.resolve("never committed");

    await expect(unitOfWork.execute(work)).rejects.toBe(failure);
    await settle();

    expect(inner.works).toEqual([work]);
    expect(relay.wakes).toBe(0);
  });

  it("delegates hasPendingChanges to the inner unit of work, at each call, and wakes nothing", () => {
    const inner = new ControlledUnitOfWork(() => Promise.resolve(undefined));
    const relay = new CountingWaker();
    const unitOfWork = new RelayWakingUnitOfWork(inner, relay);

    expect(unitOfWork.hasPendingChanges()).toBe(false);
    inner.pendingChanges = true;
    expect(unitOfWork.hasPendingChanges()).toBe(true);
    inner.pendingChanges = false;
    expect(unitOfWork.hasPendingChanges()).toBe(false);

    expect(inner.works).toHaveLength(0);
    expect(relay.wakes).toBe(0);
  });
});
