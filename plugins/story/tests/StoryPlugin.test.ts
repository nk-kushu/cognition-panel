import assert from "node:assert/strict";
import { test } from "node:test";
import { CapabilityRegistry } from "../src/capabilities/CapabilityRegistry";
import { parseCritique, PASS_SCORE, type Critique } from "../src/Editor";
import { StoryDraft, type Template } from "../src/StoryDraft";
import { StoryTally, StoryTools, type StoryToolId } from "../src/StoryTools";
import { StudioClient, StudioRejected, studioApiUrl, DEFAULT_STUDIO_API_URL } from "../src/StudioClient";
import { ToolBox } from "../src/ToolBox";

/** /new's tools; /revise adds load_story (and then needs a loaded story). */
const NEW: StoryToolId[] = ["craft_guide", "list_stories", "set_concept", "set_bible", "set_graph", "write_scene", "show_draft", "critique", "save_story"];
const ALL: StoryToolId[] = ["craft_guide", "list_stories", "load_story", "set_concept", "set_bible", "set_graph", "write_scene", "show_draft", "critique", "save_story"];

const concept = { title: "The Hollow Casket", theme: "A gothic mystery in a decaying manor. Tone: claustrophobic, melancholic." };
const bible = {
  secret: "The woman in the casket is alive; the family sealed her to keep the hive out of the village.",
  protagonist: "You, the family's last gravedigger, paid to keep the vault shut and afraid of what you buried.",
  conflict: "mercy for one vs safety for all",
  voice: "second person, present tense, terse",
  motifs: ["scratching on wood", "an oil lantern", "a child's shoe"],
  endings: ["She walks free, and so does the hive", "She stays sealed, and you keep the key"],
};
// hook ─┬─ face ────┬─ truth ─┬─ END
//       └─ old_man ─┘         └─ END
const graph = {
  scenes: [
    { key: "hook", title: "The Vault", role: "hook", reveals: ["a scratching casket"], question: "Who is alive in the casket?", beat: "A casket scratches from inside; the lid is ajar.", choices: [{ key: "open", label: "Lift the lid", next: "face" }, { key: "ask", label: "Fetch the gravedigger", next: "old_man" }] },
    { key: "face", title: "The Face", role: "turn", reveals: ["a living woman"], question: "Why was she sealed in?", beat: "A living woman begs for water through the grain.", choices: [{ key: "water", label: "Give her water", next: "truth" }, { key: "back", label: "Step back", next: "truth" }] },
    { key: "old_man", title: "The Old Man", role: "turn", reveals: ["the family sealed her"], question: "Was the old man telling the truth?", beat: "The gravedigger says the family sealed her for the village.", choices: [{ key: "believe", label: "Believe him", next: "truth" }, { key: "check", label: "See for yourself", next: "truth" }] },
    { key: "truth", title: "The Truth", role: "reveal", reveals: ["the hive inside her"], beat: "Freeing her frees the hive that lives in her.", choices: [{ key: "free", label: "Break the casket", next: null }, { key: "seal", label: "Nail the lid shut", next: "END" }] },
  ],
};
const page = "Wax has dripped onto a child's shoe by the plinth. Inside the casket a fingernail drags across the grain, slow and patient, and the lantern oil smells of burnt hair.";
// Every fixture button carries a closing page; write_scene keeps it only on buttons that end the story.
const CLOSING = "The lid stays as you left it. In the village the bell is quiet at dusk, and a child's shoe dries by a door that nobody opens any more.";
const scene = (key: string, labels: Record<string, string>) => ({
  key,
  title: graph.scenes.find((s) => s.key === key)!.title,
  narrative: page,
  choices: Object.entries(labels).map(([k, label]) => ({ key: k, label, chronicle: `{player} chose to ${label.toLowerCase()} in the old vault.`, ending: CLOSING })),
});
const PAGES = [
  scene("hook", { open: "Lift the lid", ask: "Fetch the gravedigger" }),
  scene("face", { water: "Give her water", back: "Step back" }),
  scene("old_man", { believe: "Believe him", check: "See for yourself" }),
  scene("truth", { free: "Break the casket", seal: "Nail the lid shut" }),
];

function setup(over: { studio?: Record<string, (body?: unknown) => unknown>; critique?: Critique; ids?: StoryToolId[] } = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const handle = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    const route = over.studio?.[`${method} ${path}`];
    if (!route) throw new Error(`unexpected ${method} ${path}`);
    return route(body);
  };
  const studio = {
    get: <T>(path: string) => handle("GET", path) as Promise<T>,
    post: <T>(path: string, body: unknown) => handle("POST", path, body) as Promise<T>,
    put: <T>(path: string, body: unknown) => handle("PUT", path, body) as Promise<T>,
  };
  const reviews: string[] = [];
  const editor = {
    review: async (input: { reading: string }) => {
      reviews.push(input.reading);
      return over.critique ?? { overall: 8, scenes: [{ key: "hook", score: 8, issues: [] }], story: [], themeIssue: "" };
    },
  };
  const tally = new StoryTally();
  const draft = new StoryDraft();
  const tools = new StoryTools(studio, editor, draft, () => {}, tally, "http://ui/admin", over.ids ?? NEW, { critiques: 2, saves: 2 });
  return { calls, reviews, tally, draft, box: new ToolBox([tools]) };
}

async function call(box: ToolBox, toolId: string, args: Record<string, unknown> = {}) {
  const outcome = await box.dispatch({ operationId: "op", toolId, arguments: args } as never);
  return (outcome as { observation: { value: Record<string, unknown> } }).observation.value;
}

async function written(box: ToolBox) {
  await call(box, "set_concept", concept);
  await call(box, "set_bible", bible);
  await call(box, "set_graph", graph);
  for (const p of PAGES) await call(box, "write_scene", p);
}

test("the registry matches the manifest's commands", () => {
  const registry = CapabilityRegistry.default();
  assert.deepEqual(registry.all().map((c) => c.command), ["/new", "/revise", "/review"]);
  assert.equal(registry.command("/NEW")?.id, "new");
});

test("graph: a branch-and-merge skeleton is accepted and measured; 'END' and null both end the story", async () => {
  const { box } = setup();
  const out = await call(box, "set_graph", graph);
  assert.equal(out.ok, true);
  assert.deepEqual([out.scenes, out.endings, out.paths, out.longest], [4, 2, 8, 3]);
  assert.deepEqual(out.toWrite, ["hook", "face", "old_man", "truth"]);
});

test("graph: loops, one-route stories and shortcuts come back as errors the model can fix", async () => {
  const { box } = setup();
  const loop = structuredClone(graph);
  loop.scenes[3]!.choices[0]!.next = "hook";
  (loop.scenes[3] as { question?: string }).question = "Does the vault ever stay shut?";
  assert.match(String((await call(box, "set_graph", loop)).error), /loops/);
  const linear = structuredClone(graph);
  linear.scenes[0]!.choices[1]!.next = "face";
  linear.scenes[1]!.choices[1]!.next = "old_man";
  linear.scenes[1]!.choices[0]!.next = "old_man";
  assert.match(String((await call(box, "set_graph", linear)).error), /same next scene/);
  const shortcut = structuredClone(graph);
  shortcut.scenes[1]!.choices[0]!.next = null;
  assert.match(String((await call(box, "set_graph", shortcut)).error), /at least three/);
  assert.match(String((await call(box, "set_graph", { scenes: graph.scenes.slice(0, 3) })).error), /4-9/);
});

test("write_scene: hard rules block, clichés only warn; a merged scene lists every way in", async () => {
  const { box } = setup();
  await call(box, "set_graph", graph);
  assert.match(String((await call(box, "write_scene", { ...PAGES[0], narrative: `${page} Seven ghosts, 7 of them.` })).error), /digits/);
  assert.match(String((await call(box, "write_scene", { ...PAGES[0], choices: PAGES[0]!.choices.slice(0, 1) })).error), /missing ask/);
  const noPlayer = structuredClone(PAGES[0]!);
  noPlayer.choices[0]!.chronicle = "someone opened a casket in the vault";
  assert.match(String((await call(box, "write_scene", noPlayer)).error), /\{player\}/);
  const cliche = await call(box, "write_scene", { ...PAGES[0], narrative: `${page} The shadows whisper.` });
  assert.equal(cliche.ok, true);
  assert.match(String(cliche.warnings), /Cliché: "shadow"/);
  const view = (await call(box, "show_draft")) as { scenes: { key: string; arrivals: string[] }[] };
  assert.equal(view.scenes.find((s) => s.key === "truth")!.arrivals.length, 4);
});

test("critique needs every scene written, then hands the editor the story path by path", async () => {
  const { box, reviews } = setup({ critique: { overall: 6, scenes: [{ key: "face", score: 5, issues: ["'begs' is flat"] }, { key: "hook", score: 9, issues: [] }], story: [], themeIssue: "" } });
  await call(box, "set_concept", concept);
  await call(box, "set_bible", bible);
  await call(box, "set_graph", graph);
  assert.match(String((await call(box, "critique")).error), /Write these scenes first/);
  for (const p of PAGES) await call(box, "write_scene", p);
  const verdict = await call(box, "critique");
  assert.deepEqual(verdict.rewrite, ["face"]);
  assert.equal(verdict.passScore, PASS_SCORE);
  assert.match(reviews[0]!, /PATHS A PLAYER CAN TAKE[\s\S]*Path 8:/);
  await call(box, "critique");
  assert.match(String((await call(box, "critique")).error), /2 times already/);
});

test("save: validated by Story Studio, then created; a second save updates the same story", async () => {
  const { box, calls, tally } = setup({
    studio: {
      "POST /story-templates/validate": () => ({ ok: true, scenes: 4, endings: 2, paths: 8, warnings: [] }),
      "POST /story-templates": () => ({ id: "11111111-2222-3333-4444-555555555555" }),
      "PUT /story-templates/11111111-2222-3333-4444-555555555555": () => ({ id: "11111111-2222-3333-4444-555555555555" }),
    },
  });
  await written(box);
  const first = await call(box, "save_story");
  assert.equal(first.created, true);
  assert.equal(first.url, "http://ui/admin/stories/11111111-2222-3333-4444-555555555555");
  const body = calls[1]!.body as { chapters: { key: string; offsetX: number; choices: { next: string | null; worldMutation: { chronicle: string } }[] }[]; bible: { secret: string } };
  assert.deepEqual(body.chapters.map((c) => c.key), ["hook", "face", "old_man", "truth"]);
  assert.equal(body.chapters[0]!.offsetX, 0);
  assert.equal(body.chapters[3]!.choices[1]!.next, null);
  assert.match(body.chapters[0]!.choices[0]!.worldMutation.chronicle, /\{player\}/);
  assert.equal(body.bible.secret, bible.secret);
  const second = await call(box, "save_story");
  assert.equal(second.created, false);
  assert.equal(calls.at(-1)!.method, "PUT");
  assert.equal(tally.saved?.created, false);
});

test("save: a Story Studio refusal comes back to the model, nothing is saved", async () => {
  const { box, calls } = setup({
    studio: {
      "POST /story-templates/validate": () => {
        throw new StudioRejected("scene \"hook\".choices[1].label: 3-70 characters required");
      },
    },
  });
  await written(box);
  assert.match(String((await call(box, "save_story")).error), /3-70 characters/);
  assert.equal(calls.filter((c) => c.path === "/story-templates").length, 0);
});

test("revise/review: nothing is written or saved before a story is loaded", async () => {
  const calls: string[] = [];
  const studio = { get: async () => { calls.push("get"); return null as never; }, post: async () => { calls.push("post"); return null as never; }, put: async () => { calls.push("put"); return null as never; } };
  const tools = new StoryTools(studio, { review: async () => ({ overall: 8, scenes: [], story: [], themeIssue: "" }) }, new StoryDraft(), () => {}, new StoryTally(), "http://ui", ["craft_guide", "list_stories", "load_story", "set_concept", "set_graph", "write_scene", "show_draft", "critique", "save_story"]);
  const box = new ToolBox([tools]);
  for (const [tool, args] of [["set_concept", concept], ["set_graph", graph], ["critique", {}], ["save_story", {}]] as const)
    assert.match(String((await call(box, tool, args as Record<string, unknown>)).error), /Load the story first/);
  assert.equal(typeof (await call(box, "craft_guide")).guide, "string");
  assert.deepEqual(calls, []);
});

test("revise: a loaded story keeps rooms, prices, offsets and flags; renamed graph keeps written pages", async () => {
  const saved: Template = {
    id: "99999999-2222-3333-4444-555555555555",
    title: "Old Casket",
    theme: "A gothic mystery in a decaying manor. Tone: claustrophobic.",
    scope: "LOCAL_SERIAL",
    mode: "SOLO",
    maxInstances: 2,
    translations: { bg: { title: "Стар ковчег", chapters: [] } },
    chapters: PAGES.map((p, i) => ({
      key: p.key,
      title: p.title,
      narrative: p.narrative,
      offsetX: i === 0 ? 0 : 2,
      offsetY: 1,
      objectives: [],
      environment: i === 0 ? [{ id: "casket", name: "Oak casket", hp: 50, tags: ["wood"] }] : undefined,
      choices: p.choices.map((c) => ({
        key: c.key,
        label: c.label,
        cost: c.key === "open" ? { gold: 10 } : undefined,
        next: graph.scenes.find((s) => s.key === p.key)!.choices.find((x) => x.key === c.key)!.next === "END" ? null : graph.scenes.find((s) => s.key === p.key)!.choices.find((x) => x.key === c.key)!.next,
        worldMutation: { set: { opened: true }, chronicle: c.chronicle },
        ...(p.key === "truth" ? { ending: CLOSING } : {}),
      })),
    })),
  };
  const { box, calls } = setup({
    ids: ALL,
    studio: {
      [`GET /story-templates/${saved.id}`]: () => saved,
      "POST /story-templates/validate": () => ({ ok: true, scenes: 4, endings: 2, paths: 8, warnings: [] }),
      [`PUT /story-templates/${saved.id}`]: () => ({ id: saved.id }),
    },
  });
  const view = await call(box, "load_story", { id: saved.id });
  assert.deepEqual((view as { unwritten: string[] }).unwritten, []);
  await call(box, "set_bible", bible);
  // Same keys: pages, rooms and prices stay.
  await call(box, "set_graph", graph);
  const out = await call(box, "save_story");
  assert.equal(out.created, false);
  assert.match(String(out.note), /translation was removed/);
  const body = calls.at(-1)!.body as Record<string, unknown> & { chapters: Record<string, unknown>[] };
  assert.equal(body.maxInstances, 2);
  assert.deepEqual(body.translations, {});
  assert.equal(body.chapters[0]!.narrative, page);
  assert.deepEqual(body.chapters[0]!.environment, [{ id: "casket", name: "Oak casket", hp: 50, tags: ["wood"] }]);
  assert.equal(body.chapters[1]!.offsetX, 2);
  const open = (body.chapters[0]!.choices as Record<string, unknown>[])[0]!;
  assert.deepEqual(open.cost, { gold: 10 });
  assert.deepEqual((open.worldMutation as { set: unknown }).set, { opened: true });
});

test("a run pinned to one story refuses to load another (titles can repeat)", async () => {
  const pinned = "11111111-1111-1111-1111-111111111111";
  const tools = new StoryTools(
    { get: async () => { throw new Error("must not load"); }, post: async () => null as never, put: async () => null as never },
    { review: async () => ({ overall: 8, scenes: [], story: [], themeIssue: "" }) },
    new StoryDraft(), () => {}, new StoryTally(), "http://ui", ["list_stories", "load_story", "show_draft"], undefined, pinned,
  );
  const out = await call(new ToolBox([tools]), "load_story", { id: "22222222-2222-2222-2222-222222222222" });
  assert.match(String(out.error), /works on the story with id 11111111/);
});

test("editor answers: the first JSON object is read, unknown scenes dropped, scores clamped", () => {
  const c = parseCritique('Here: {"overall": 12, "scenes": [{"key":"hook","score":3,"issues":["a","b","c","d","e"]},{"key":"ghost","score":9}], "story": ["x"]} done', ["hook"]);
  assert.equal(c.overall, 10);
  assert.deepEqual(c.scenes, [{ key: "hook", score: 3, issues: ["a", "b", "c", "d"] }]);
  assert.throws(() => parseCritique("no json", ["hook"]), /JSON/);
});

test("Story Studio client: 4xx goes back to the model, the base URL is configurable", async () => {
  assert.equal(studioApiUrl({}, {}), DEFAULT_STUDIO_API_URL);
  assert.equal(studioApiUrl({ storyStudioApiUrl: "http://x/api/" }, {}), "http://x/api");
  const client = new StudioClient("http://s/api", new AbortController().signal, async () => new Response(JSON.stringify({ message: "The story loops" }), { status: 400 }));
  await assert.rejects(() => client.post("/story-templates/validate", {}), (e) => e instanceof StudioRejected && /The story loops/.test(e.message));
});

// ── Coherence: the bible is never cut, players' knowledge follows the paths, whole-story issues are acted on ──

test("a bible part over its limit is refused with the limit, never cut; the protagonist is required", async () => {
  const { box } = setup();
  await call(box, "set_concept", concept);
  assert.match(String((await call(box, "set_bible", { ...bible, secret: "x".repeat(601) })).error), /secret.*20-600/);
  assert.match(String((await call(box, "set_bible", { ...bible, endings: ["y".repeat(161), "You keep her sealed"] })).error), /ending 1.*10-160/);
  assert.match(String((await call(box, "set_bible", { ...bible, protagonist: "" })).error), /protagonist/);
  assert.equal((await call(box, "set_bible", bible)).ok, true);
});

test("every scene of the graph says what it reveals and, unless it ends the story, the question it closes on", async () => {
  const { box } = setup();
  await call(box, "set_concept", concept);
  const noReveal = { scenes: graph.scenes.map((s, i) => (i === 1 ? { ...s, reveals: [] } : s)) };
  assert.match(String((await call(box, "set_graph", noReveal)).error), /reveals/);
  const noQuestion = { scenes: graph.scenes.map((s, i) => (i === 0 ? { ...s, question: "" } : s)) };
  assert.match(String((await call(box, "set_graph", noQuestion)).error), /question/);
});

test("a merged scene knows only what every path into it gives", async () => {
  const { box } = setup();
  await call(box, "set_concept", concept);
  await call(box, "set_graph", graph);
  const truth = ((await call(box, "show_draft", {})).scenes as { key: string; playerSurelyKnows: string[]; onlySomePlayersKnow: string[] }[]).find((s) => s.key === "truth")!;
  assert.deepEqual(truth.playerSurelyKnows, ["a scratching casket"]);
  assert.deepEqual(truth.onlySomePlayersKnow.sort(), ["a living woman", "the family sealed her"]);
});

test("scenes named by a whole-story issue are rewritten whatever their score; a theme issue asks for set_concept", async () => {
  const { box } = setup({
    critique: { overall: 7, scenes: [{ key: "truth", score: 8, issues: [] }], story: [{ issue: "uses the woman on the old man's path", scenes: ["truth"] }], themeIssue: "the theme promises a hunter, the opening shows a gravedigger" },
  });
  await call(box, "set_concept", concept);
  await call(box, "set_bible", bible);
  await call(box, "set_graph", graph);
  for (const p of PAGES) await call(box, "write_scene", p);
  const out = await call(box, "critique", {});
  assert.deepEqual(out.rewrite, ["truth"]);
  assert.match(String(out.fixTheme), /gravedigger/);
});

test("the editor's whole-story issues name their scenes; a bare string or 'ok' theme still parses", () => {
  const c = parseCritique('{"overall":6,"theme":"ok","scenes":[{"key":"hook","score":6}],"story":[{"issue":"the slate","scenes":["hook","ghost"]},"loose thread"]}', ["hook"]);
  assert.deepEqual(c.story, [{ issue: "the slate", scenes: ["hook"] }, { issue: "loose thread", scenes: [] }]);
  assert.equal(c.themeIssue, "");
  assert.equal(parseCritique('{"overall":6,"theme":"promises a thief","scenes":[{"key":"hook","score":6}]}', ["hook"]).themeIssue, "promises a thief");
});

test("save refuses a story whose ending buttons have no closing page; the page goes into the template", async () => {
  const { box, calls } = setup({
    studio: { "POST /story-templates/validate": () => ({ ok: true }), "POST /story-templates": () => ({ id: "11111111-2222-3333-4444-555555555555" }) },
  });
  await call(box, "set_concept", concept);
  await call(box, "set_bible", bible);
  await call(box, "set_graph", graph);
  for (const p of PAGES.slice(0, 3)) await call(box, "write_scene", p);
  const bare = { ...PAGES[3]!, choices: PAGES[3]!.choices.map(({ ending: _e, ...c }) => c) };
  assert.match(String((await call(box, "write_scene", bare)).error), /ending/);
  await call(box, "write_scene", PAGES[3]!);
  await call(box, "save_story");
  const body = calls.at(-1)!.body as { chapters: { key: string; choices: { key: string; ending?: string }[] }[] };
  const truth = body.chapters.find((c) => c.key === "truth")!;
  assert.equal(truth.choices[0]!.ending, CLOSING);
  assert.equal(body.chapters[0]!.choices[0]!.ending, undefined);
});

test("every path needs the story's shape: hook first, a turn before the reveal, the reveal or dilemma at the end", async () => {
  const { box } = setup();
  await call(box, "set_concept", concept);
  const withRoles = (r: Record<string, string>) => ({ scenes: graph.scenes.map((s) => ({ ...s, role: r[s.key] ?? s.role })) });
  assert.match(String((await call(box, "set_graph", withRoles({ hook: "complication" }))).error), /first scene.*hook/);
  assert.match(String((await call(box, "set_graph", withRoles({ old_man: "complication" }))).error), /old_man \(complication\).*no turn/);
  assert.match(String((await call(box, "set_graph", withRoles({ face: "reveal", truth: "turn" }))).error), /goes backwards/);
  assert.match(String((await call(box, "set_graph", withRoles({ truth: "complication" }))).error), /goes backwards|ends in a "complication"/);
  assert.match(String((await call(box, "set_graph", withRoles({ face: "twist" }))).error), /role: one of/);
  assert.equal((await call(box, "set_graph", graph)).ok, true);
  const view = await call(box, "show_draft", {});
  assert.equal((view.scenes as { role: string }[])[1]!.role, "turn");
});

test("OpenRouter lookups: a timeout is retried, an HTTP error and a cancel are not", async () => {
  const { withRetry } = await import("../src/OpenRouterModel");
  const timeout = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  let calls = 0;
  const ok = await withRetry("the model list", new AbortController().signal, async () => {
    calls += 1;
    if (calls === 1) throw timeout();
    return "catalog";
  });
  assert.equal(ok, "catalog");
  assert.equal(calls, 2);

  calls = 0;
  await assert.rejects(
    withRetry("the model list", new AbortController().signal, async () => {
      calls += 1;
      throw new Error("OpenRouter model lookup failed (HTTP 500).");
    }),
    /HTTP 500/,
  );
  assert.equal(calls, 1);

  const cancelled = new AbortController();
  cancelled.abort(new Error("Cancelled from the chat."));
  calls = 0;
  await assert.rejects(withRetry("the model list", cancelled.signal, async () => { calls += 1; throw timeout(); }), /timeout/);
  assert.equal(calls, 1);
});
