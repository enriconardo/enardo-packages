import type {
  EmailMessage,
  EmailRecipient,
  SendEmailOptions,
} from "~/email.types";
import type { EmailSender } from "~/email-sender";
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

function copyRecipient(recipient: EmailRecipient): EmailRecipient {
  return Object.freeze({
    address: recipient.address,
    ...(recipient.name !== undefined && { name: recipient.name }),
  });
}

function copyMessage(message: EmailMessage): Readonly<EmailMessage> {
  const { to } = message;
  const copy: EmailMessage = {
    to: Array.isArray(to)
      ? Object.freeze((to as readonly EmailRecipient[]).map(copyRecipient))
      : copyRecipient(to as EmailRecipient),
    subject: message.subject,
    text: message.text,
    ...(message.html !== undefined && { html: message.html }),
    ...(message.from !== undefined && { from: copyRecipient(message.from) }),
    ...(message.replyTo !== undefined && {
      replyTo: copyRecipient(message.replyTo),
    }),
  };
  return Object.freeze(copy);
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

  constructor(options?: RecordingEmailSenderOptions) {
    void options;
  }

  send(message: EmailMessage, options?: SendEmailOptions): Promise<void> {
    this.count += 1;
    const failure = this.nextFailure();
    if (failure !== undefined) {
      const { to } = message;
      const size = Array.isArray(to) ? to.length : 1;
      if (
        failure.code === "EMAIL_RECIPIENTS_REFUSED" &&
        failure.details.refused.some(
          ({ index }) => !Number.isInteger(index) || index < 0 || index >= size,
        )
      ) {
        return Promise.reject(
          new RangeError(
            "The configured EmailRecipientsRefusedError names a recipient that `to` does not hold",
          ),
        );
      }
      return Promise.reject(failure);
    }
    const tags = options?.tags;
    this.records = [
      ...this.records,
      Object.freeze({
        message: copyMessage(message),
        tags: tags === undefined ? undefined : Object.freeze({ ...tags }),
      }),
    ];
    return Promise.resolve();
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
