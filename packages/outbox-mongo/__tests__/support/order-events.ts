import type { Event } from "@enardo/events";

/** The event the integration tests deliver. */
export type OrderPlaced = Event<
  { orderId: string; total: number },
  "order.placed"
>;

/**
 * An `order.placed` event with id `eventId`, due at once: it occurred an
 * hour ago by the real clock, which the relays of these tests read. An hour,
 * not a second: the container's clock can step back by seconds when the host
 * resyncs it, and an event that occurred after the relay's `now` is not due.
 */
export function orderPlaced(
  eventId: string,
  occurredAt: Date = new Date(Date.now() - 3_600_000),
): OrderPlaced {
  return {
    eventId,
    eventName: "order.placed",
    payload: { orderId: `order-of-${eventId}`, total: 42 },
    occurredAt,
  };
}
