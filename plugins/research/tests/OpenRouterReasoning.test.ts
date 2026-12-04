import assert from "node:assert/strict";
import { test } from "node:test";
import { REASONING_EFFORT, supportsReasoning, withReasoning } from "../src/OpenRouterModel";

test("the research agent thinks at low effort", () => {
  assert.equal(REASONING_EFFORT, "low");
});

test("the parameter is only sent to models that list `reasoning` in the catalog", () => {
  assert.equal(supportsReasoning({ supported_parameters: ["reasoning", "tools"] }), true);
  assert.equal(supportsReasoning({ supported_parameters: ["tools"] }), false);
  assert.equal(supportsReasoning(undefined), false);
});

test("withReasoning adds the effort, and leaves a body alone when off, unset or already chosen", () => {
  assert.deepEqual(withReasoning({ model: "m" }, "low"), { model: "m", reasoning: { effort: "low" } });
  const body = { model: "m" };
  assert.equal(withReasoning(body, "off"), body);
  assert.equal(withReasoning(body, null), body);
  const chosen = { reasoning: { effort: "high" } };
  assert.equal(withReasoning(chosen, "low"), chosen);
});
