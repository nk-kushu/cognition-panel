import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigurationError } from "../src/errors";
import { CHINESE_MODEL_VENDORS, DEFAULT_MODEL_PLAN, MODEL_ROLES, ModelPlanResolver } from "../src/models/ModelPlan";

describe("ModelPlanResolver", () => {
  it("defaults to Chinese models only, the strongest for the architect", () => {
    const plan = new ModelPlanResolver({}).resolve(undefined);
    for (const role of MODEL_ROLES) assert.ok(CHINESE_MODEL_VENDORS.includes(plan[role].model.split("/")[0]!), role);
    assert.equal(plan.architect.model, DEFAULT_MODEL_PLAN.architect.model);
    assert.notEqual(plan.architect.model, plan.implementer.model);
  });

  it("lets the environment and then the configuration override a role", () => {
    const plan = new ModelPlanResolver({ OOP_CODER_TESTER_MODEL: "qwen/qwen3-coder", OOP_CODER_FIXER_MODEL: "z-ai/glm-4.6" }).resolve({
      fixer: { model: "deepseek/deepseek-v3.2", reasoning: "high" },
      implementer: "minimax/minimax-m2",
    });
    assert.equal(plan.tester.model, "qwen/qwen3-coder");
    assert.deepEqual([plan.fixer.model, plan.fixer.reasoning], ["deepseek/deepseek-v3.2", "high"]);
    assert.equal(plan.implementer.model, "minimax/minimax-m2");
  });

  it("refuses models that are not Chinese, unknown roles and malformed settings", () => {
    const resolver = new ModelPlanResolver({});
    assert.throws(() => resolver.resolve({ architect: "openai/gpt-5" }), /not a Chinese model/);
    assert.throws(() => resolver.resolve({ architect: "DeepSeek-no-vendor" }), ConfigurationError);
    assert.throws(() => resolver.resolve({ reviewer: "qwen/x" }), /Unknown model role/);
    assert.throws(() => resolver.resolve({ fixer: { model: "qwen/x", reasoning: "max" } }), /reasoning/);
    assert.throws(() => resolver.resolve({ fixer: { model: "qwen/x", maxOutputTokens: 10 } }), /maxOutputTokens/);
    assert.throws(() => resolver.resolve([]), /object/);
    assert.throws(() => new ModelPlanResolver({ OOP_CODER_TESTER_MODEL: "meta-llama/llama-4" }).resolve(undefined), /not a Chinese model/);
  });
});
