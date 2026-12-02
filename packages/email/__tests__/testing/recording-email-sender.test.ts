import { describe, expect, expectTypeOf, it } from "vitest";
import {
  EmailRecipientsRefusedError,
  EmailSendFailedError,
  InvalidEmailMessageError,
} from "~/index";
import type { EmailMessage, EmailRecipient, EmailSender } from "~/index";
import { RecordingEmailSender } from "~/testing";
import type { SendFailure, SentEmail } from "~/testing";

// Each case carries its number in `2026-12-02-email-test-sender.md`.

const SENDER: EmailRecipient = { address: "noreply@example.test", name: "App" };

/** A new message on each call, so that no test shares an object. */
function messageTo(
  to: EmailMessage["to"],
  fields: Partial<EmailMessage> = {},
): EmailMessage {
  return { to, from: SENDER, subject: "Welcome", text: "Hello", ...fields };
}

/** The recipients of a record's `to`, which the test knows to be a list. */
function listOf(to: EmailMessage["to"]): readonly EmailRecipient[] {
  if (!Array.isArray(to)) {
    throw new TypeError("the record's to is not a list");
  }
  return to as readonly EmailRecipient[];
}

/** Hands `construct` to the compiler without running it. */
const compileOnly = (construct: () => unknown): void => {
  expectTypeOf(construct).toBeFunction();
};

/** A valid message to one recipient, new on each call. */
const valid = (): EmailMessage => messageTo({ address: "anna@example.test" });

/** The only record of `sender`, failing the test when there is not one. */
function onlyRecordOf(sender: RecordingEmailSender): SentEmail {
  const sent = sender.sent();
  expect(sent).toHaveLength(1);
  const [record] = sent;
  if (record === undefined) {
    throw new Error("no record");
  }
  return record;
}

describe("RecordingEmailSender", () => {
  describe("recording a send", () => {
    it("1: resolves, and records the message's to, subject, text and html, with tags undefined", async () => {
      const sender = new RecordingEmailSender();
      const message: EmailMessage = {
        to: { address: "anna@example.test", name: "Anna Rossi" },
        from: SENDER,
        subject: "Welcome",
        text: "Hello, Anna",
        html: "<p>Hello, Anna</p>",
      };

      await expect(sender.send(message)).resolves.toBeUndefined();

      const record = onlyRecordOf(sender);
      expect(record.message).toStrictEqual({
        to: { address: "anna@example.test", name: "Anna Rossi" },
        from: { address: "noreply@example.test", name: "App" },
        subject: "Welcome",
        text: "Hello, Anna",
        html: "<p>Hello, Anna</p>",
      });
      expect(record.tags).toBeUndefined();
    });

    it("1: keeps each address and name as given, untrimmed, and a single to as one recipient", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(
        messageTo({ address: " anna@example.test ", name: "  Anna  " }),
      );

      expect(onlyRecordOf(sender).message.to).toStrictEqual({
        address: " anna@example.test ",
        name: "  Anna  ",
      });
    });

    it("2: records an equal copy of options.tags", async () => {
      const sender = new RecordingEmailSender();
      const tags = { campaign: "welcome", tenant: "acme" };

      await sender.send(messageTo({ address: "anna@example.test" }), { tags });

      const record = onlyRecordOf(sender);
      expect(record.tags).toStrictEqual({
        campaign: "welcome",
        tenant: "acme",
      });
      expect(record.tags).not.toBe(tags);
    });

    it("3: sent() lists three sends in order, and last() is the third", async () => {
      const sender = new RecordingEmailSender();
      const first = messageTo(
        { address: "anna@example.test" },
        { subject: "1" },
      );
      const second = messageTo(
        [{ address: "bruno@example.test" }, { address: "carla@example.test" }],
        { subject: "2" },
      );
      const third = messageTo(
        { address: "dario@example.test", name: "Dario" },
        { subject: "3", replyTo: { address: "help@example.test" } },
      );

      await sender.send(first);
      await sender.send(second);
      await sender.send(third);

      const sent = sender.sent();
      expect(sent.map((record) => record.message)).toStrictEqual([
        messageTo({ address: "anna@example.test" }, { subject: "1" }),
        messageTo(
          [
            { address: "bruno@example.test" },
            { address: "carla@example.test" },
          ],
          { subject: "2" },
        ),
        messageTo(
          { address: "dario@example.test", name: "Dario" },
          { subject: "3", replyTo: { address: "help@example.test" } },
        ),
      ]);
      expect(sender.last()).toBe(sent[2]);
    });

    it("4: last() is undefined and sent() is empty on a new sender", () => {
      const sender = new RecordingEmailSender();

      expect(sender.last()).toBeUndefined();
      expect(sender.sent()).toStrictEqual([]);
    });
  });

  describe("sentTo", () => {
    it("5: returns, in order, the sends whose to holds the address, compared case-insensitively, and never on from or replyTo", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(messageTo({ address: "b@example.com" }));
      await sender.send(messageTo({ address: "anna@example.test" }));
      await sender.send(
        messageTo([
          { address: "anna@example.test" },
          { address: "B@EXAMPLE.COM" },
        ]),
      );
      await sender.send(
        messageTo(
          { address: "carla@example.test" },
          {
            from: { address: "b@example.com" },
            replyTo: { address: "b@example.com" },
          },
        ),
      );
      // Compared exactly once lowercased: no trimming.
      await sender.send(messageTo({ address: " b@example.com " }));

      const sent = sender.sent();
      const matches = sender.sentTo("B@Example.com");

      expect(matches).toHaveLength(2);
      expect(matches[0]).toBe(sent[0]);
      expect(matches[1]).toBe(sent[2]);
    });

    it("5: returns an empty list for an address no send went to", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(messageTo({ address: "anna@example.test" }));

      expect(sender.sentTo("bruno@example.test")).toStrictEqual([]);
    });
  });

  describe("freezing", () => {
    it("6: freezes the record, its message, to and each recipient, from, replyTo and tags", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(
        messageTo(
          [
            { address: "anna@example.test", name: "Anna" },
            { address: "bruno@example.test" },
          ],
          { replyTo: { address: "help@example.test" } },
        ),
        { tags: { campaign: "welcome" } },
      );

      const record = onlyRecordOf(sender);
      const { message } = record;
      const to = listOf(message.to);
      expect(to).toHaveLength(2);

      expect(Object.isFrozen(record)).toBe(true);
      expect(Object.isFrozen(message)).toBe(true);
      expect(Object.isFrozen(to)).toBe(true);
      for (const recipient of to) {
        expect(Object.isFrozen(recipient)).toBe(true);
      }
      expect(message.from).toBeDefined();
      expect(Object.isFrozen(message.from)).toBe(true);
      expect(message.replyTo).toBeDefined();
      expect(Object.isFrozen(message.replyTo)).toBe(true);
      expect(record.tags).toBeDefined();
      expect(Object.isFrozen(record.tags)).toBe(true);
    });

    it("6: freezes a single recipient's copy", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(messageTo({ address: "anna@example.test" }));

      const { to } = onlyRecordOf(sender).message;
      expect(Array.isArray(to)).toBe(false);
      expect(Object.isFrozen(to)).toBe(true);
    });

    it("6: returns frozen arrays from sent() and sentTo(), and a new array from each call to sent()", async () => {
      const sender = new RecordingEmailSender();

      await sender.send(messageTo({ address: "anna@example.test" }));

      const sent = sender.sent();
      const again = sender.sent();
      expect(Object.isFrozen(sent)).toBe(true);
      expect(Object.isFrozen(sender.sentTo("anna@example.test"))).toBe(true);
      expect(again).not.toBe(sent);
      expect(again).toStrictEqual(sent);
    });
  });

  describe("copying", () => {
    it("7: keeps the record unchanged when the caller mutates its message, to, a recipient or its tags", async () => {
      const sender = new RecordingEmailSender();
      const anna: EmailRecipient = {
        address: "anna@example.test",
        name: "Anna",
      };
      const to: EmailRecipient[] = [anna, { address: "bruno@example.test" }];
      const from: EmailRecipient = { address: "noreply@example.test" };
      const message: EmailMessage = {
        to,
        from,
        subject: "Welcome",
        text: "Hello",
        html: "<p>Hello</p>",
      };
      const tags: Record<string, string> = { campaign: "welcome" };

      await sender.send(message, { tags });

      message.subject = "Changed";
      message.text = "Changed";
      message.html = "<p>Changed</p>";
      to.push({ address: "carla@example.test" });
      to[1] = { address: "dario@example.test" };
      anna.address = "changed@example.test";
      anna.name = "Changed";
      from.address = "changed@example.test";
      tags.campaign = "changed";
      tags.extra = "added";

      const record = onlyRecordOf(sender);
      expect(record.message).toStrictEqual({
        to: [
          { address: "anna@example.test", name: "Anna" },
          { address: "bruno@example.test" },
        ],
        from: { address: "noreply@example.test" },
        subject: "Welcome",
        text: "Hello",
        html: "<p>Hello</p>",
      });
      expect(record.tags).toStrictEqual({ campaign: "welcome" });
    });

    it("7: leaves the caller's message and options unchanged and not frozen", async () => {
      const sender = new RecordingEmailSender();
      const anna: EmailRecipient = {
        address: "anna@example.test",
        name: "Anna",
      };
      const to: EmailRecipient[] = [anna];
      const from: EmailRecipient = { address: "noreply@example.test" };
      const replyTo: EmailRecipient = { address: "help@example.test" };
      const message: EmailMessage = {
        to,
        from,
        replyTo,
        subject: "Welcome",
        text: "Hello",
      };
      const tags: Record<string, string> = { campaign: "welcome" };
      const options = { tags };

      await sender.send(message, options);

      expect(message).toStrictEqual({
        to: [{ address: "anna@example.test", name: "Anna" }],
        from: { address: "noreply@example.test" },
        replyTo: { address: "help@example.test" },
        subject: "Welcome",
        text: "Hello",
      });
      expect(options).toStrictEqual({ tags: { campaign: "welcome" } });
      for (const value of [message, to, anna, from, replyTo, options, tags]) {
        expect(Object.isFrozen(value)).toBe(false);
      }
      // The record is a copy, not the caller's objects.
      const record = onlyRecordOf(sender);
      expect(record.message).not.toBe(message);
      expect(record.message.to).not.toBe(to);
      expect(listOf(record.message.to)[0]).not.toBe(anna);
      expect(record.message.from).not.toBe(from);
      expect(record.message.replyTo).not.toBe(replyTo);
      expect(record.tags).not.toBe(tags);
    });
  });

  describe("clear", () => {
    it("8: empties sent() and sets attempts to 0, and a later send is recorded as the first", async () => {
      const sender = new RecordingEmailSender();
      await sender.send(messageTo({ address: "anna@example.test" }));
      await sender.send(messageTo({ address: "bruno@example.test" }));
      expect(sender.attempts).toBe(2);

      sender.clear();

      expect(sender.sent()).toStrictEqual([]);
      expect(sender.last()).toBeUndefined();
      expect(sender.attempts).toBe(0);

      await sender.send(messageTo({ address: "carla@example.test" }));

      const record = onlyRecordOf(sender);
      expect(record.message.to).toStrictEqual({
        address: "carla@example.test",
      });
      expect(sender.last()).toBe(record);
      expect(sender.attempts).toBe(1);
    });
  });

  describe("configured failures", () => {
    it("9: clear() keeps a failWith: the next send rejects with it", async () => {
      const sender = new RecordingEmailSender();
      const failure = new EmailSendFailedError({ retryable: true });
      sender.failWith(failure);

      sender.clear();

      await expect(sender.send(valid())).rejects.toBe(failure);
      expect(sender.sent()).toStrictEqual([]);
    });

    it("9: clear() keeps a queued failNext", async () => {
      const sender = new RecordingEmailSender();
      const failure = new EmailSendFailedError({ retryable: true });
      sender.failNext(failure);

      sender.clear();

      await expect(sender.send(valid())).rejects.toBe(failure);
      await expect(sender.send(valid())).resolves.toBeUndefined();
      expect(sender.sent()).toHaveLength(1);
    });

    it("10: failWith(e) rejects two sends with the same e, records nothing, and counts 2 attempts", async () => {
      const sender = new RecordingEmailSender();
      const failure = new EmailSendFailedError({ retryable: false });
      sender.failWith(failure);

      await expect(sender.send(valid())).rejects.toBe(failure);
      await expect(sender.send(valid())).rejects.toBe(failure);

      expect(sender.sent()).toStrictEqual([]);
      expect(sender.last()).toBeUndefined();
      expect(sender.attempts).toBe(2);
    });

    it("10: a later failWith replaces an earlier one", async () => {
      const sender = new RecordingEmailSender();
      const first = new EmailSendFailedError({ retryable: true });
      const second = new EmailSendFailedError({ retryable: false });
      sender.failWith(first);
      sender.failWith(second);

      await expect(sender.send(valid())).rejects.toBe(second);
    });

    it("11: succeed() after failWith: the next send resolves and is recorded", async () => {
      const sender = new RecordingEmailSender();
      sender.failWith(new EmailSendFailedError({ retryable: true }));
      sender.succeed();

      await expect(
        sender.send(messageTo({ address: "bruno@example.test" })),
      ).resolves.toBeUndefined();

      expect(onlyRecordOf(sender).message.to).toStrictEqual({
        address: "bruno@example.test",
      });
    });

    it("12: failNext(e, 2) rejects the first two sends with e, then records the third; attempts is 3", async () => {
      const sender = new RecordingEmailSender();
      const failure = new EmailSendFailedError({ retryable: true });
      sender.failNext(failure, 2);

      await expect(sender.send(valid())).rejects.toBe(failure);
      await expect(sender.send(valid())).rejects.toBe(failure);
      expect(sender.sent()).toStrictEqual([]);
      await expect(
        sender.send(messageTo({ address: "carla@example.test" })),
      ).resolves.toBeUndefined();

      expect(onlyRecordOf(sender).message.to).toStrictEqual({
        address: "carla@example.test",
      });
      expect(sender.attempts).toBe(3);
    });

    it("12: failNext(e) with no times rejects one send only", async () => {
      const sender = new RecordingEmailSender();
      const failure = new EmailSendFailedError({ retryable: true });
      sender.failNext(failure);

      await expect(sender.send(valid())).rejects.toBe(failure);
      await expect(sender.send(valid())).resolves.toBeUndefined();
      expect(sender.sent()).toHaveLength(1);
    });

    it("13: failNext(e1) then failNext(e2): the sends reject with e1, then e2, then the third resolves", async () => {
      const sender = new RecordingEmailSender();
      const first = new EmailSendFailedError({ retryable: true });
      const second = new EmailRecipientsRefusedError([
        { index: 0, retryable: true },
      ]);
      sender.failNext(first);
      sender.failNext(second);

      await expect(sender.send(valid())).rejects.toBe(first);
      await expect(sender.send(valid())).rejects.toBe(second);
      await expect(sender.send(valid())).resolves.toBeUndefined();
      expect(sender.sent()).toHaveLength(1);
    });

    it("14: failNext(e1) with failWith(e2) set rejects the first send with e1, the next ones with e2", async () => {
      const sender = new RecordingEmailSender();
      const next = new EmailSendFailedError({ retryable: true });
      const always = new EmailSendFailedError({ retryable: false });
      sender.failWith(always);
      sender.failNext(next);

      await expect(sender.send(valid())).rejects.toBe(next);
      await expect(sender.send(valid())).rejects.toBe(always);
      await expect(sender.send(valid())).rejects.toBe(always);
      expect(sender.sent()).toStrictEqual([]);
    });

    it("14: a failNext queued before failWith still goes first", async () => {
      const sender = new RecordingEmailSender();
      const next = new EmailSendFailedError({ retryable: true });
      const always = new EmailSendFailedError({ retryable: false });
      sender.failNext(next);
      sender.failWith(always);

      await expect(sender.send(valid())).rejects.toBe(next);
      await expect(sender.send(valid())).rejects.toBe(always);
    });

    it("15: succeed() drops the queued failNexts", async () => {
      const sender = new RecordingEmailSender();
      sender.failNext(new EmailSendFailedError({ retryable: true }));
      sender.failNext(new EmailSendFailedError({ retryable: false }), 2);

      sender.succeed();

      await expect(sender.send(valid())).resolves.toBeUndefined();
      await expect(sender.send(valid())).resolves.toBeUndefined();
      await expect(sender.send(valid())).resolves.toBeUndefined();
      expect(sender.sent()).toHaveLength(3);
    });

    it.each([0, -1, 1.5])(
      "16: failNext(e, %s) throws a RangeError and queues nothing",
      async (times) => {
        const sender = new RecordingEmailSender();
        const failure = new EmailSendFailedError({ retryable: true });

        expect(() => {
          sender.failNext(failure, times);
        }).toThrow(RangeError);

        await expect(sender.send(valid())).resolves.toBeUndefined();
        expect(sender.sent()).toHaveLength(1);
      },
    );

    it("17: failWith a refusal of to[1] rejects a two-recipient send with that error", async () => {
      const sender = new RecordingEmailSender();
      const refusal = new EmailRecipientsRefusedError([
        { index: 1, retryable: true },
      ]);
      sender.failWith(refusal);

      const rejection = sender.send(
        messageTo([
          { address: "anna@example.test" },
          { address: "bruno@example.test" },
        ]),
      );

      await expect(rejection).rejects.toBe(refusal);
      await expect(rejection).rejects.toMatchObject({
        code: "EMAIL_RECIPIENTS_REFUSED",
        details: { refused: [{ index: 1, retryable: true }] },
      });
      expect(sender.sent()).toStrictEqual([]);
    });

    it("17: failWith a refusal of to[1] rejects a single-recipient send with a RangeError", async () => {
      const sender = new RecordingEmailSender();
      sender.failWith(
        new EmailRecipientsRefusedError([{ index: 1, retryable: true }]),
      );

      await expect(sender.send(valid())).rejects.toThrow(RangeError);
      expect(sender.sent()).toStrictEqual([]);
      expect(sender.attempts).toBe(1);
    });

    it("18: failNext with a refusal of to[1] on a single recipient rejects with a RangeError, and is used up", async () => {
      const sender = new RecordingEmailSender();
      sender.failNext(
        new EmailRecipientsRefusedError([{ index: 1, retryable: false }]),
      );

      await expect(sender.send(valid())).rejects.toThrow(RangeError);
      expect(sender.sent()).toStrictEqual([]);

      await expect(sender.send(valid())).resolves.toBeUndefined();
      expect(sender.sent()).toHaveLength(1);
    });

    it("17: a refusal naming to[0] and to[2] rejects a two-recipient send with a RangeError: one index out of to is enough", async () => {
      const sender = new RecordingEmailSender();
      sender.failWith(
        new EmailRecipientsRefusedError([
          { index: 0, retryable: true },
          { index: 2, retryable: true },
        ]),
      );

      await expect(
        sender.send(
          messageTo([
            { address: "anna@example.test" },
            { address: "bruno@example.test" },
          ]),
        ),
      ).rejects.toThrow(RangeError);
      expect(sender.sent()).toStrictEqual([]);
    });

    it.each([-1, 0.5, Number.NaN])(
      "17: a refusal of index %s, which to does not hold, rejects a single-recipient send with a RangeError",
      async (index) => {
        const sender = new RecordingEmailSender();
        sender.failWith(
          new EmailRecipientsRefusedError([{ index, retryable: true }]),
        );

        await expect(sender.send(valid())).rejects.toThrow(RangeError);
        expect(sender.sent()).toStrictEqual([]);
      },
    );
  });

  describe("types", () => {
    // Enforced by `tsc --noEmit` (`pnpm typecheck`): `vitest run` erases the
    // types.
    it("27: is assignable to EmailSender", () => {
      expectTypeOf<RecordingEmailSender>().toExtend<EmailSender>();
      const port: EmailSender = new RecordingEmailSender();
      expect(port).toBeInstanceOf(RecordingEmailSender);
    });

    it("27: SendFailure is the two failures of a send, and failWith refuses an InvalidEmailMessageError", () => {
      expectTypeOf<SendFailure>().toEqualTypeOf<
        EmailSendFailedError | EmailRecipientsRefusedError
      >();
      const sender = new RecordingEmailSender();
      compileOnly(() => {
        sender.failWith(
          // @ts-expect-error the double raises it from its own validation
          new InvalidEmailMessageError({ field: "to", reason: "empty" }),
        );
        sender.failNext(
          // @ts-expect-error the double raises it from its own validation
          new InvalidEmailMessageError({ field: "to", reason: "empty" }),
        );
      });
    });
  });
});
