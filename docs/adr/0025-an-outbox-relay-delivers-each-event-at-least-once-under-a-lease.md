# 0025. The outbox and its relay are packages; the relay delivers each event at least once, under a lease, until every handler succeeds

- Status: accepted
- Date: 2026-12-01
- Spec: .workflow/specs/2026-12-01-transactional-outbox.md

## Context

ADR 0021 has the unit of work hand the domain events to an app hook inside the transaction, to write an outbox, and its *Consequences* leave to the app "a relay of its own" that publishes them after the commit, at least once, to idempotent handlers. ADR 0023 makes the bus run every handler and report the failures in one `BaseError` with a `code`, for that relay to recognize; ADR 0024 gives every event an `eventId`, fixed by its creator, and calls the relay and the outbox's storage the app's code.

No package provided them, so each app would write its own outbox collection, claim, backoff and deduplication, where a mistake loses an event or applies it twice. Apps may run several instances, which must not deliver one event at the same time.

## Decision

1. **The outbox and its relay are packages**: a technology-agnostic contract with the relay, the backoff and the idempotent handler (`@enardo/outbox`), and its Mongo implementation (`@enardo/outbox-mongo`). The relay is no longer the app's: the app starts and stops it, and wakes it after its commits.
2. **The relay delivers at least once.** It claims one message at a time with a lease of a fixed duration, so that among several instances one holds it; a write after the delivery holds only with the lease's token. A lease that expires during a long delivery lets another instance deliver the message again; the lease is not renewed.
3. **A failed delivery is retried with an exponential backoff, its delay capped, with jitter, and no cap on attempts**, until every handler succeeds. Every failure is logged at `warn` (ADR 0014). There is no dead-letter state: an event stays pending until its handlers are fixed.
4. **Idempotency is the consumer's, in a store of its own**: a handler made idempotent records `(eventId, handler name)` in the transaction of its effect, so the mark and the effect commit together. The marks are kept apart from the outbox, so a handler of an event that did not come through the outbox is made idempotent the same way.
5. **Dispatched messages and marks are kept for a retention, then removed by the store** (a TTL in Mongo, 30 days by default). The marks' retention must outlast the longest time an event stays pending.

ADR 0021's, 0023's and 0024's decisions hold as they are: the hook inside the transaction, no transaction in the bus, every handler run, the id fixed by its creator and read back from the outbox.

## Consequences

- An app gets an outbox by passing the store's `append` as the unit of work's hook, applying the two schemas, and starting a relay; it no longer writes one.
- A handler with an effect outside its transaction (an email, an HTTP call) repeats it when the transaction fails after it, and when two deliveries overlap: at least once, as ADR 0021 said.
- An event whose handler fails for good is retried every few minutes forever, and logged each time: the app watches the `warn`s, or fixes the handler.
- The leases use the relay's clock: the instances' clocks must agree to well within the lease's duration.
- A change of retention on a database that has the TTL index means dropping the index by hand, since an existing index is never changed by the schema's sync.

## Alternatives considered

- **The relay stays the app's** (ADR 0021, 0024). The same subtle code in every app, for no choice the app needs to make.
- **A cap on attempts and a dead-letter state.** An event's handler that is fixed after the cap never receives it without a replay tool; the capped delay already bounds the cost of retrying, and the logs show the failure.
- **Renewing the lease during a delivery.** A heartbeat per delivery, for a case (a delivery longer than the lease) that idempotency absorbs.
- **The marks in the event's outbox document.** The idempotent handler would depend on the outbox, deduplicate by a conditional update instead of a key's uniqueness, and write the document the relay leases.
- **Exactly-once delivery.** Not possible across the commit and the handlers' effects without one transaction holding both, which ADR 0021 and 0023 rejected.
