import { describe, expect, it } from "vitest";
import * as testingEntry from "~/testing";

// Each case carries its number in `2026-12-02-email-test-sender.md`.

describe("the ./testing entry point", () => {
  it("26: exports exactly RecordingEmailSender at run time", () => {
    expect(Object.keys(testingEntry)).toStrictEqual(["RecordingEmailSender"]);
  });
});
