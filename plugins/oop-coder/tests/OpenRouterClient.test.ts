import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigurationError, ModelError } from "../src/errors";
import { ModelPlanResolver } from "../src/models/ModelPlan";
import { OpenRouterCatalog, OpenRouterClient } from "../src/models/OpenRouterClient";
import { UsageMeter } from "../src/models/UsageMeter";

const plan = new ModelPlanResolver({}).resolve(undefined);
const catalog = OpenRouterCatalog.of([
  { id: plan.architect.model, context_length: 200_000, top_provider: { max_completion_tokens: 8_000 }, supported_parameters: ["reasoning", "max_tokens"] },
  { id: plan.tester.model, context_length: 100_000, supported_parameters: ["max_tokens"] },
  { id: plan.implementer.model, context_length: 100_000 },
  { id: plan.fixer.model, context_length: 100_000 },
]);
const call = { role: "architect", label: "Design", messages: [{ role: "user", content: "hi" }] } as const;
const ok = (content: string | object[], extra: object = {}) =>
  new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 2 } }, ...extra }));

function client(responses: Array<Response | Error>) {
  const sent: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
  const meter = new UsageMeter();
  const instance = new OpenRouterClient({
    apiKey: "sk-test", plan, catalog, meter, backoffMs: 1,
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
      const next = responses.shift();
      if (!next) throw new Error("no response scripted");
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { instance, sent, meter };
}
const signal = () => new AbortController().signal;

describe("OpenRouterClient", () => {
  it("requests the role's model with Zero Data Retention, a clamped output budget and reasoning only where supported", async () => {
    const { instance, sent, meter } = client([ok("a"), ok("b")]);
    const reply = await instance.complete(call, signal());
    assert.deepEqual(reply, { text: "a", truncated: false });
    const body = sent[0]!.body;
    assert.equal(body.model, plan.architect.model);
    assert.deepEqual(body.provider, { zdr: true, data_collection: "deny" });
    assert.equal(body.max_tokens, 8_000);
    assert.deepEqual(body.reasoning, { effort: plan.architect.reasoning });
    assert.equal(sent[0]!.headers.Authorization, "Bearer sk-test");

    await instance.complete({ ...call, role: "tester" }, signal());
    assert.equal(sent[1]!.body.reasoning, undefined, "the tester model does not list reasoning");
    assert.deepEqual(meter.snapshot(), { modelCalls: 2, inputTokens: 20, cachedInputTokens: 8, outputTokens: 10, reasoningTokens: 4 });
  });

  it("retries rate limits and server errors, then gives up with a clear error", async () => {
    const { instance, sent } = client([new Response("slow down", { status: 429 }), new Response("boom", { status: 503 }), ok("fine")]);
    assert.equal((await instance.complete(call, signal())).text, "fine");
    assert.equal(sent.length, 3);

    const failing = client(Array.from({ length: 4 }, () => new Response("down", { status: 500 })));
    await assert.rejects(failing.instance.complete(call, signal()), /HTTP 500/);
  });

  it("does not retry authentication or credit errors and names the cause", async () => {
    const unauthorized = client([new Response("", { status: 401 })]);
    await assert.rejects(unauthorized.instance.complete(call, signal()), /rejected the API key/);
    assert.equal(unauthorized.sent.length, 1);
    await assert.rejects(client([new Response("", { status: 402 })]).instance.complete(call, signal()), /insufficient credit/);
    await assert.rejects(client([new Response("", { status: 404 })]).instance.complete(call, signal()), /Zero Data Retention/);
  });

  it("reports a cut-off reply, an error inside a 200 and an empty reply", async () => {
    const cut = client([new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }))]);
    assert.deepEqual(await cut.instance.complete(call, signal()), { text: "partial", truncated: true });
    await assert.rejects(client([ok("", { error: { message: "provider failed" } })]).instance.complete(call, signal()), ModelError);
    await assert.rejects(client([ok("  "), ok(""), ok(""), ok("")]).instance.complete(call, signal()), /empty reply/);
  });

  it("asks again after an empty reply, and reads content sent as parts", async () => {
    const retried = client([ok(""), ok([{ type: "text", text: "he" }, { type: "text", text: "llo" }] as never)]);
    assert.equal((await retried.instance.complete(call, signal())).text, "hello");
    assert.equal(retried.sent.length, 2);
    assert.equal(retried.meter.snapshot().modelCalls, 2, "the empty attempt is still counted");
  });

  it("explains an empty reply and does not retry one that spent its whole budget thinking", async () => {
    const thinking = new Response(
      JSON.stringify({ provider: "DeepInfra", choices: [{ finish_reason: "length", message: { content: "", reasoning: "x".repeat(900) } }], usage: { completion_tokens: 6000, completion_tokens_details: { reasoning_tokens: 6000 } } }),
    );
    const spent = client([thinking, ok("never asked")]);
    await assert.rejects(spent.instance.complete(call, signal()), /finish_reason=length, provider=DeepInfra, output_tokens=6000, reasoning_tokens=6000, reasoning_text=900 chars\). It used its whole output budget/);
    assert.equal(spent.sent.length, 1);
  });

  it("stops at once when the run is cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await assert.rejects(client([ok("x")]).instance.complete(call, controller.signal), /stopped/);
  });
});

describe("OpenRouterCatalog", () => {
  it("needs a key and reports a model that is not on OpenRouter before any paid call", async () => {
    await assert.rejects(OpenRouterCatalog.load(undefined, signal()), ConfigurationError);
    const missing = OpenRouterCatalog.of([]);
    assert.throws(() => missing.assertAvailable(plan), /not on OpenRouter/);
    assert.doesNotThrow(() => catalog.assertAvailable(plan));
  });

  it("rejects a key OpenRouter refuses", async () => {
    const fetchImpl = async (url: string) => (url.endsWith("/models") ? new Response(JSON.stringify({ data: [] })) : new Response("", { status: 401 }));
    await assert.rejects(OpenRouterCatalog.load("bad", signal(), fetchImpl), /rejected the saved API key/);
  });
});
