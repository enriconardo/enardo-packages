import { afterEach, describe, expect, it, vi } from "vitest";
import { backoffDelay } from "~/backoff";
import * as outbox from "~/index";

const lowest = (): number => 0;
// The jitter is 0.5 + random / 2: 0.999 gives 0.9995.
const highest = (): number => 0.999;

describe("backoffDelay", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is exported from the package's entry point", () => {
    expect(outbox.backoffDelay).toBe(backoffDelay);
  });

  it("with the defaults and random 0, gives half of 1000 * 2^(attempts - 1): 500, 1000, 2000", () => {
    expect(backoffDelay(1, undefined, lowest)).toBe(500);
    expect(backoffDelay(2, undefined, lowest)).toBe(1000);
    expect(backoffDelay(3, undefined, lowest)).toBe(2000);
    expect(backoffDelay(3, {}, lowest)).toBe(2000);
  });

  it("with random just under 1, gives just under 1000, 2000, 4000", () => {
    const delays = [1, 2, 3].map((attempts) =>
      backoffDelay(attempts, undefined, highest),
    );

    expect(delays[0]).toBeCloseTo(999.5, 6);
    expect(delays[1]).toBeCloseTo(1999, 6);
    expect(delays[2]).toBeCloseTo(3998, 6);
    expect(delays[0]).toBeLessThan(1000);
    expect(delays[1]).toBeLessThan(2000);
    expect(delays[2]).toBeLessThan(4000);
  });

  it("caps the delay at maxDelay, 300_000 by default, before the jitter", () => {
    expect(backoffDelay(20, undefined, lowest)).toBe(150_000);
    expect(backoffDelay(20, undefined, highest)).toBeCloseTo(299_850, 6);
    // 1000 * 2^8 = 256_000 is under the cap; 2^9 is over it.
    expect(backoffDelay(9, undefined, lowest)).toBe(128_000);
    expect(backoffDelay(10, undefined, lowest)).toBe(150_000);
  });

  it("honors custom options: min(maxDelay, baseDelay * factor^(attempts - 1)) times the jitter", () => {
    const options = { baseDelay: 200, factor: 3, maxDelay: 5_000 };
    const half = (): number => 0.5; // a jitter of 0.75

    expect(backoffDelay(1, options, half)).toBeCloseTo(150, 9);
    expect(backoffDelay(2, options, half)).toBeCloseTo(450, 9);
    expect(backoffDelay(3, options, half)).toBeCloseTo(1_350, 9);
    // 200 * 27 = 5_400: capped at 5_000.
    expect(backoffDelay(4, options, half)).toBeCloseTo(3_750, 9);
  });

  it("applies each option's default to the options left out", () => {
    expect(backoffDelay(2, { baseDelay: 10 }, lowest)).toBe(10);
    expect(backoffDelay(3, { factor: 10 }, lowest)).toBe(50_000);
    expect(backoffDelay(3, { maxDelay: 1_500 }, lowest)).toBe(750);
  });

  it("with factor 1, gives the same delay at every attempt", () => {
    const options = { baseDelay: 400, factor: 1 };

    expect(backoffDelay(1, options, lowest)).toBe(200);
    expect(backoffDelay(7, options, lowest)).toBe(200);
  });

  it("draws the jitter from Math.random by default", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);

    expect(backoffDelay(1)).toBe(750);
    expect(backoffDelay(2, { baseDelay: 100 })).toBe(150);
    expect(random).toHaveBeenCalled();
  });

  it("accepts a baseDelay above 300_000 with a maxDelay at least as long", () => {
    expect(
      backoffDelay(1, { baseDelay: 600_000, maxDelay: 600_000 }, lowest),
    ).toBe(300_000);
    expect(
      backoffDelay(2, { baseDelay: 600_000, maxDelay: 600_000 }, lowest),
    ).toBe(300_000);
  });

  describe("throws RangeError", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      "on attempts %s, not an integer of at least 1",
      (attempts) => {
        expect(() => backoffDelay(attempts, undefined, lowest)).toThrow(
          RangeError,
        );
      },
    );

    it.each([
      ["baseDelay 0", { baseDelay: 0 }],
      ["baseDelay -1", { baseDelay: -1 }],
      ["baseDelay NaN", { baseDelay: Number.NaN }],
      ["baseDelay Infinity", { baseDelay: Number.POSITIVE_INFINITY }],
      ["maxDelay 0", { maxDelay: 0 }],
      ["maxDelay NaN", { maxDelay: Number.NaN }],
      ["maxDelay Infinity", { maxDelay: Number.POSITIVE_INFINITY }],
      ["factor 0.5", { factor: 0.5 }],
      ["factor NaN", { factor: Number.NaN }],
      ["factor Infinity", { factor: Number.POSITIVE_INFINITY }],
      ["maxDelay below baseDelay", { baseDelay: 2_000, maxDelay: 1_000 }],
      // The default maxDelay, 300_000, is below it.
      ["baseDelay 600_000 alone", { baseDelay: 600_000 }],
    ])("on %s", (_case, options) => {
      expect(() => backoffDelay(1, options, lowest)).toThrow(RangeError);
    });
  });
});
