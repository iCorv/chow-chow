import { describe, expect, it } from "vitest";

import { parseQueueConcurrency, queueConcurrency } from "../src/config";

describe("QUEUE_CONCURRENCY", () => {
  it("leaves every queue as configured when unset", () => {
    expect(queueConcurrency("recipe-import", undefined)).toBe(2);
    expect(queueConcurrency("store-lookup", undefined)).toBe(1);
  });

  it("raises a named queue, and * the queues that already run several at once", () => {
    const value = "recipe-import=6,*=4";

    expect(queueConcurrency("recipe-import", value)).toBe(6);
    expect(queueConcurrency("auto-tagging", value)).toBe(4);
    // Paced or billed per call: one at a time unless named.
    expect(queueConcurrency("store-lookup", value)).toBe(1);
    expect(queueConcurrency("image-generation", value)).toBe(1);
    expect(queueConcurrency("image-generation", "image-generation=2")).toBe(2);
  });

  it("ignores what does not parse or is out of range", () => {
    expect([...parseQueueConcurrency("a=0, b=x, =3, c=51, d=7")]).toEqual([["d", 7]]);
  });
});
