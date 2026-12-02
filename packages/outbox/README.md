# @enardo/outbox

A transactional outbox for domain events. The unit of work writes the events in the same transaction as the aggregate, and a relay publishes them to the bus after the commit, at least once, until every handler has succeeded. The package defines the storage ports and the relay; a storage package implements the ports for a database.

```ts
const relay = new OutboxRelay({ store: outboxStore, bus });
relay.start();
// ... on shutdown:
await relay.stop();
```

> Published to the `@enardo` registry. The package ships no store: install an adapter package for your database, or implement `OutboxStore` and `HandledEventStore`.

## Contents

- [What it provides](#what-it-provides)
- [Usage](#usage)
- [Guarantees and limits](#guarantees-and-limits)
- [Contributing](#contributing)

## What it provides

| Export                   | Job                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `OutboxStore`            | Port: appends the events in a transaction, claims one due message under a lease, marks it dispatched or reschedules it  |
| `HandledEventStore`      | Port: records which handler handled which event, in a transaction                                                       |
| `OutboxRelay`            | Claims the due messages one at a time and publishes each to an `EventBus`; reschedules a failed delivery with a backoff |
| `RelayWakingUnitOfWork`  | Wraps a `UnitOfWork` and wakes the relay once the commit has succeeded                                                  |
| `IdempotentEventHandler` | Wraps a handler so that each event runs it once per name                                                                |
| `backoffDelay`           | The delay before the next delivery of a message that failed                                                             |

The types `OutboxMessage`, `ClaimedOutboxMessage`, `OutboxLease`, `OutboxStatus`, `OutboxLogger`, `OutboxRelayOptions`, `BackoffOptions`, `IdempotentEventHandlerOptions`, `TransactionalEventHandler` and `RelayWaker` are exported too.

## Usage

**Write the events with the aggregate.** `OutboxStore.append(events, context)` has the signature of the unit of work's `onEvents` hook ([Domain events](../uow-repository/README.md#domain-events)), so the events commit or roll back with the aggregate's write:

```ts
// Created for each use case: a unit of work can be used once.
function createProductContext() {
  const products = new TrackingRepository(productStore, productMapper, {
    pullEvents: (product) => product.pullEvents(),
  });
  const unitOfWork = new TransactionalUnitOfWork<MyTransaction, ProductEvent>(
    transactionManager,
    {
      onEvents: (events, transaction) =>
        outboxStore.append(events, transaction),
    },
  );
  unitOfWork.register(products);
  return { products, unitOfWork };
}
```

**Publish them after the commit.** The relay claims each due message, rebuilds the event and awaits `bus.publish(event)`. When every handler resolves, the message is marked dispatched. When one rejects (the bus reports the failures in one error), the message is rescheduled with a backoff, and every handler runs again at the next delivery. There is no cap on attempts.

```ts
const relay = new OutboxRelay<ProductEvent>({
  store: outboxStore,
  bus,
  leaseDuration: 30_000, // how long a claim holds a message
  sweepInterval: 5_000, // the relay looks for due messages at this interval
  backoff: { baseDelay: 1_000, factor: 2, maxDelay: 300_000 },
  logger, // optional: `debug` and `warn` only
});
relay.start();
```

`start()` runs a round at once and then at every sweep. A round claims and delivers one message at a time until none is due; two rounds never run at once, and a request made during a round runs one more round after it. The relay keeps no state beyond the store, so an app may run several relays: a claim is atomic, and two relays never hold one message.

**Wake the relay on commit.** Without it a message waits for the next sweep. `RelayWakingUnitOfWork` calls `relay.wake()` after a successful `execute`:

```ts
// For each use case, around its own unit of work; the relay is created once.
const { products, unitOfWork } = createProductContext();
const wakingUnitOfWork = new RelayWakingUnitOfWork(unitOfWork, relay);
```

**Stop it on shutdown.** The sweep's timer keeps a Node process alive. `stop()` stops the sweep and resolves once the delivery in progress, if any, is done and marked; no later claim is made. `stop()` on a relay that was never started is a no-op, and `start()` on a running or stopping relay throws.

```ts
await relay.stop();
```

**Make the handlers idempotent.** A delivery can repeat: a handler that failed on a first attempt, a lease that expired during a long delivery, a crash between the publish and the mark. `IdempotentEventHandler` records a mark and runs the handler in one transaction, so the mark and the handler's writes commit together, or neither does:

```ts
bus.subscribe(
  "product.created",
  new IdempotentEventHandler(updateCatalogView, {
    name: "update-catalog-view",
    transactionManager,
    store: handledEventStore,
  }),
);
```

`updateCatalogView` has `handle(event, transaction, context)`: it writes the product's row of the catalog view through the `transaction`, so a repeated delivery finds the mark and leaves the row as it is. The `name` is stable across deploys and unique among the handlers of an event. An event already handled under that name resolves `undefined` without calling the handler. An effect outside the transaction (an email, an HTTP call) is not rolled back: it can still happen twice, and the service it calls needs its own key (the `eventId`).

### Options

| Option              | Default   | Range                                                                                                         |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| `leaseDuration`     | `30_000`  | finite, greater than 0                                                                                        |
| `sweepInterval`     | `5_000`   | finite, greater than 0, at most `2_147_483_647` (the longest delay a timer keeps; a longer one fires at once) |
| `backoff.baseDelay` | `1_000`   | finite, greater than 0                                                                                        |
| `backoff.factor`    | `2`       | finite, at least 1                                                                                            |
| `backoff.maxDelay`  | `300_000` | finite, at least `baseDelay`                                                                                  |

Durations are milliseconds. The constructor throws a `RangeError` for a value out of range. `maxDelay` is checked against `baseDelay` with the defaults applied: a `baseDelay` above 300_000 needs a `maxDelay` with it. The delay after the n-th failed delivery is `min(maxDelay, baseDelay * factor^(n - 1))` times a jitter in [0.5, 1), so relays that failed together do not retry together. `now` and `random` options replace the clock and the jitter's source, for tests.

The relay logs only what its caller cannot see: a `warn` for a failed delivery (with the `eventId`, the `attempts`, the next attempt's date, the error, and the failures of a bus error) or a failed round, a `debug` for a lease lost before the mark.

## Guarantees and limits

- **At least once, after the commit.** The events are durable with the aggregate; a delivery that fails, or whose relay dies, happens again.
- **No order between events.** Messages due at once are claimed in any order, and a rescheduled event is overtaken by later ones, those of its own aggregate included. A handler that needs an order checks it itself, with a version in the payload.
- **An outbox event is four fields:** `eventId`, `eventName`, `payload` and `occurredAt`. An event type with more fields gets them back absent after a delivery.
- **The payload is plain data.** It is stored by the database's serialization, so a class instance, a `Map` or a `bigint` may not come back as it went in; use plain objects, arrays, strings, numbers, booleans and dates, and check what your storage package says.
- **The clocks must agree.** The leases are timed by the relay's clock, and a message is due from its event's `occurredAt`: the clocks of the relays, and of the instances that raise events, must agree to well within the lease's duration.
- **A delivery longer than the lease** may be claimed again by another relay; the idempotent handler absorbs the second one. The lease is not renewed.
- **The bus carries no context.** The relay publishes with none, so its bus is an `EventBus<E>` with no required context.
- **Duplicate `eventId`.** Two occurrences with one id are the app's bug: the store rejects the second, and the transaction fails.

## Contributing

The relay and its rules are decided in [ADR 0025](../../docs/adr/0025-an-outbox-relay-delivers-each-event-at-least-once-under-a-lease.md). From the repository root, `pnpm --filter @enardo/outbox test` runs the tests and `pnpm verify` the checks.
