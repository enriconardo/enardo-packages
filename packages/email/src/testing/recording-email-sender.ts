import type {
  EmailMessage,
  EmailRecipient,
  SendEmailOptions,
} from "~/email.types";
import type { EmailSender } from "~/email-sender";
import { InvalidEmailMessageError } from "~/errors";
import type {
  EmailRecipientsRefusedError,
  EmailSendFailedError,
} from "~/errors";

/** A send that the sender recorded: a frozen copy of what the caller passed. */
export interface SentEmail {
  readonly message: Readonly<EmailMessage>;
  /** `options.tags`, copied, or `undefined` when the call passed none. */
  readonly tags: Readonly<Record<string, string>> | undefined;
}

/** What a configured failure rejects `send` with. */
export type SendFailure = EmailSendFailedError | EmailRecipientsRefusedError;

export interface RecordingEmailSenderOptions {
  /** The sender of a message without `from`; with none, such a message is a misuse. */
  defaultFrom?: EmailRecipient;
}

/** Reads a recipient's fields once; `undefined` when it is refused. */
function readRecipient(value: unknown): EmailRecipient | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { address, name } = value as { address?: unknown; name?: unknown };
  if (typeof address !== "string" || address.trim() === "") return undefined;
  return Object.freeze({
    address,
    ...(name !== undefined && { name: name as string }),
  });
}

function requireString(field: string, value: unknown): void {
  if (typeof value !== "string") {
    throw new TypeError(`The email's ${field} is not a string`);
  }
}

/**
 * An `EmailSender` that records what it is given instead of sending it, for
 * the tests of the code that sends email.
 */
export class RecordingEmailSender implements EmailSender {
  private records: readonly SentEmail[] = [];

  private count = 0;

  private permanent: SendFailure | undefined;

  private queue: { error: SendFailure; left: number }[] = [];

  private readonly hasDefaultFrom: boolean;

  constructor(options?: RecordingEmailSenderOptions) {
    const defaultFrom = options?.defaultFrom;
    if (defaultFrom !== undefined && readRecipient(defaultFrom) === undefined) {
      throw new TypeError("The address of defaultFrom is refused");
    }
    this.hasDefaultFrom = defaultFrom !== undefined;
  }

  // `async` so that what validation throws, a caller's getter's value
  // included, is the rejection as it is.
  async send(message: EmailMessage, options?: SendEmailOptions): Promise<void> {
    this.count += 1;
    const record = this.validate(message, options);
    const failure = this.nextFailure();
    if (failure !== undefined) {
      const { to } = record.message;
      const size = Array.isArray(to) ? to.length : 1;
      if (
        failure.code === "EMAIL_RECIPIENTS_REFUSED" &&
        failure.details.refused.some(
          ({ index }) => !Number.isInteger(index) || index < 0 || index >= size,
        )
      ) {
        throw new RangeError(
          "The configured EmailRecipientsRefusedError names a recipient that `to` does not hold",
        );
      }
      throw failure;
    }
    this.records = [...this.records, record];
  }

  /** Checks the message as the port's contract says, reading each value once, and builds its record. */
  private validate(
    message: EmailMessage,
    options: SendEmailOptions | undefined,
  ): SentEmail {
    const rawTo: unknown = message.to;
    let to: EmailRecipient | readonly EmailRecipient[];
    if (Array.isArray(rawTo)) {
      const list = rawTo as readonly unknown[];
      if (list.length === 0) {
        throw new InvalidEmailMessageError({ field: "to", reason: "empty" });
      }
      const copies: EmailRecipient[] = [];
      for (let index = 0; index < list.length; index += 1) {
        const copy = readRecipient(list[index]);
        if (copy === undefined) {
          throw new InvalidEmailMessageError({
            field: "to",
            reason: "address",
            index,
          });
        }
        copies.push(copy);
      }
      to = Object.freeze(copies);
    } else {
      const copy = readRecipient(rawTo);
      if (copy === undefined) {
        throw new InvalidEmailMessageError({
          field: "to",
          reason: "address",
          index: 0,
        });
      }
      to = copy;
    }

    const rawFrom: unknown = message.from;
    const from = rawFrom === undefined ? undefined : readRecipient(rawFrom);
    if (rawFrom !== undefined && from === undefined) {
      throw new InvalidEmailMessageError({ field: "from", reason: "address" });
    }
    const rawReplyTo: unknown = message.replyTo;
    const replyTo =
      rawReplyTo === undefined ? undefined : readRecipient(rawReplyTo);
    if (rawReplyTo !== undefined && replyTo === undefined) {
      throw new InvalidEmailMessageError({
        field: "replyTo",
        reason: "address",
      });
    }

    const subject: unknown = message.subject;
    const text: unknown = message.text;
    const html: unknown = message.html;
    requireString("subject", subject);
    requireString("text", text);
    if (html !== undefined) requireString("html", html);
    if (from === undefined && !this.hasDefaultFrom) {
      throw new Error("The email has no sender: no from and no defaultFrom");
    }

    const tags = options?.tags;
    const body: EmailMessage = {
      to,
      subject: subject as string,
      text: text as string,
      ...(html !== undefined && { html: html as string }),
      ...(from !== undefined && { from }),
      ...(replyTo !== undefined && { replyTo }),
    };
    return Object.freeze({
      message: Object.freeze(body),
      tags: tags === undefined ? undefined : Object.freeze({ ...tags }),
    });
  }

  private nextFailure(): SendFailure | undefined {
    const head = this.queue[0];
    if (head === undefined) return this.permanent;
    head.left -= 1;
    if (head.left === 0) this.queue.shift();
    return head.error;
  }

  /** Every recorded send, oldest first: a new frozen array on each call. */
  sent(): readonly SentEmail[] {
    return Object.freeze([...this.records]);
  }

  /** The latest recorded send, or `undefined`. */
  last(): SentEmail | undefined {
    return this.records.at(-1);
  }

  /** The recorded sends whose `to` holds `address`, compared case-insensitively, oldest first. */
  sentTo(address: string): readonly SentEmail[] {
    const wanted = address.toLowerCase();
    return Object.freeze(
      this.records.filter((record) => {
        const { to } = record.message;
        const list = Array.isArray(to)
          ? (to as readonly EmailRecipient[])
          : [to as EmailRecipient];
        return list.some((r) => r.address.toLowerCase() === wanted);
      }),
    );
  }

  /** The number of calls to `send` since creation or the last `clear()`, whatever their outcome. */
  get attempts(): number {
    return this.count;
  }

  /** Empties the recorded sends and sets `attempts` to 0. The failure configuration stays. */
  clear(): void {
    this.records = [];
    this.count = 0;
  }

  /** Every later `send` rejects with `error`, until `succeed()`. */
  failWith(error: SendFailure): void {
    this.permanent = error;
  }

  /** The next `times` sends (default 1) reject with `error`, then the sender goes back to what it did before. */
  failNext(error: SendFailure, times = 1): void {
    if (!Number.isInteger(times) || times < 1) {
      throw new RangeError("`times` must be a positive integer");
    }
    this.queue.push({ error, left: times });
  }

  /** Removes `failWith` and every queued `failNext`: sends succeed again. */
  succeed(): void {
    this.permanent = undefined;
    this.queue = [];
  }
}
