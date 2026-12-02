import type { OutboxLogger } from "~/outbox-relay";

/** One call of the logger, as it was made. */
export interface LogEntry {
  readonly level: "debug" | "warn";
  readonly message: string;
  readonly metadata: Record<string, unknown> | undefined;
}

/** Records every call, in order. */
export class FakeOutboxLogger implements OutboxLogger {
  readonly entries: LogEntry[] = [];

  debug(message: string, metadata?: Record<string, unknown>): void {
    this.entries.push({ level: "debug", message, metadata });
  }

  warn(message: string, metadata?: Record<string, unknown>): void {
    this.entries.push({ level: "warn", message, metadata });
  }

  /** The entries at `level`. */
  at(level: LogEntry["level"]): LogEntry[] {
    return this.entries.filter((entry) => entry.level === level);
  }
}
