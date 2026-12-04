import { files } from "./ScriptedModel";

/** A small design in TypeScript that really runs under `node --test` (type stripping): erasable syntax only, `.ts` imports. */
export const BLUEPRINT = {
  summary: "A price calculator that applies a pluggable discount strategy.",
  patterns: [{ name: "Strategy", rationale: "Discount rules vary and must be swappable.", components: ["discount", "percentage"] }],
  components: [
    {
      id: "discount",
      kind: "interface",
      name: "IDiscount",
      path: "src/IDiscount.ts",
      responsibility: "A rule that reduces an amount.",
      methods: [{ name: "apply", signature: "apply(amount: number): number", description: "Returns the amount after the discount." }],
    },
    {
      id: "percentage",
      kind: "class",
      name: "PercentageDiscount",
      path: "src/PercentageDiscount.ts",
      testPath: "tests/PercentageDiscount.test.ts",
      responsibility: "Takes a fixed percentage off an amount.",
      dependsOn: ["discount"],
      implements: ["IDiscount"],
      pattern: "Strategy",
      methods: [{ name: "apply", signature: "apply(amount: number): number", description: "Returns amount * (1 - percent / 100). Throws RangeError when amount is negative." }],
    },
    {
      id: "calculator",
      kind: "class",
      name: "PriceCalculator",
      path: "src/PriceCalculator.ts",
      testPath: "tests/PriceCalculator.test.ts",
      responsibility: "Sums prices and applies the discount to the sum.",
      dependsOn: ["discount"],
      methods: [{ name: "total", signature: "total(prices: number[]): number", description: "Sum of the prices after the discount." }],
    },
  ],
};

/** The same design, with the calculator importing an existing app file. */
export function blueprintUsing(file: string): typeof BLUEPRINT {
  const copy = structuredClone(BLUEPRINT);
  Object.assign(copy.components[2]!, { usesExisting: [file] });
  return copy;
}

export const SKELETON = files({
  "src/IDiscount.ts": "export interface IDiscount {\n  apply(amount: number): number;\n}",
  "src/PercentageDiscount.ts": [
    'import type { IDiscount } from "./IDiscount.ts";',
    "/** Takes a percentage off. */",
    "export class PercentageDiscount implements IDiscount {",
    "  private readonly percent: number;",
    "  constructor(percent: number) {",
    "    this.percent = percent;",
    "  }",
    "  /** Returns amount * (1 - percent / 100). Throws RangeError when amount is negative. */",
    "  apply(amount: number): number {",
    '    throw new Error("NOT_IMPLEMENTED: PercentageDiscount.apply");',
    "  }",
    "}",
  ].join("\n"),
  "src/PriceCalculator.ts": [
    'import type { IDiscount } from "./IDiscount.ts";',
    "export class PriceCalculator {",
    "  private readonly discount: IDiscount;",
    "  constructor(discount: IDiscount) {",
    "    this.discount = discount;",
    "  }",
    "  /** Sum of the prices after the discount. */",
    "  total(prices: number[]): number {",
    '    throw new Error("NOT_IMPLEMENTED: PriceCalculator.total");',
    "  }",
    "}",
  ].join("\n"),
});

const header = ['import { describe, it } from "node:test";', 'import assert from "node:assert/strict";'];

export const DISCOUNT_TEST = [
  ...header,
  'import { PercentageDiscount } from "../src/PercentageDiscount.ts";',
  'describe("PercentageDiscount", () => {',
  '  it("takes the percentage off", () => { assert.equal(new PercentageDiscount(10).apply(200), 180); });',
  '  it("rejects a negative amount", () => { assert.throws(() => new PercentageDiscount(10).apply(-1), RangeError); });',
  "});",
].join("\n");

export const CALCULATOR_TEST = [
  ...header,
  'import { PriceCalculator } from "../src/PriceCalculator.ts";',
  'describe("PriceCalculator", () => {',
  '  it("applies the discount to the sum", () => {',
  "    const calculator = new PriceCalculator({ apply: (amount: number) => amount - 1 });",
  "    assert.equal(calculator.total([10, 20]), 29);",
  "  });",
  "});",
].join("\n");

/** A test that passes against the stub: it never calls the code. */
export const VACUOUS_TEST = [...header, 'describe("PriceCalculator", () => { it("exists", () => { assert.ok(true); }); });'].join("\n");

const discountClass = (body: string) =>
  [
    'import type { IDiscount } from "./IDiscount.ts";',
    "export class PercentageDiscount implements IDiscount {",
    "  private readonly percent: number;",
    "  constructor(percent: number) {",
    "    this.percent = percent;",
    "  }",
    "  apply(amount: number): number {",
    body,
    "  }",
    "}",
  ].join("\n");

export const DISCOUNT_WRONG = discountClass("    if (amount < 0) throw new RangeError('negative');\n    return amount * this.percent / 100;");
export const DISCOUNT_RIGHT = discountClass("    if (amount < 0) throw new RangeError('negative');\n    return amount * (1 - this.percent / 100);");

export const CALCULATOR_RIGHT = [
  'import type { IDiscount } from "./IDiscount.ts";',
  "export class PriceCalculator {",
  "  private readonly discount: IDiscount;",
  "  constructor(discount: IDiscount) {",
  "    this.discount = discount;",
  "  }",
  "  total(prices: number[]): number {",
  "    return this.discount.apply(prices.reduce((sum, price) => sum + price, 0));",
  "  }",
  "}",
].join("\n");
