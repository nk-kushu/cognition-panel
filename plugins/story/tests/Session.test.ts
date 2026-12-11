import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSession, stageCapability, stageQuestion, stageSummary, stageToRun, stageView, stagesFor, type AgentStage } from "../src/session/stages";
import { buildTranslation, sourceTexts } from "../src/session/translate";
import { parseTranslated } from "../src/Translator";
import { StoryDraft } from "../src/StoryDraft";

const session = (stage: string, decision: string, text = "") => parseSession({ stage, decision, text, draft: null, history: [] })!;

test("yes moves to the next stage, notes redo the same one, the last yes saves", () => {
  assert.equal(stageToRun(session("pitch", "start", "a lighthouse")), "pitch");
  assert.equal(stageToRun(session("pitch", "approve")), "concept");
  assert.equal(stageToRun(session("concept", "approve")), "bible");
  assert.equal(stageToRun(session("bible", "change", "darker")), "bible");
  assert.equal(stageToRun(session("graph", "approve")), "pages");
  assert.equal(stageToRun(session("pages", "approve")), "edit");
  assert.equal(stageToRun(session("edit", "approve")), "saved");
  assert.equal(stageToRun(session("saved", "change", "one more pass")), "edit");
  assert.equal(parseSession(null), null);
  assert.equal(parseSession({ stage: "weird", decision: "weird" })!.stage, "pitch");
});

test("each stage gets only its own tools; notes reach the instructions", () => {
  const ids = (stage: AgentStage) => stageCapability(stage, "", "").instructions();
  assert.match(ids("concept"), /set_concept/);
  assert.doesNotMatch(ids("concept"), /set_bible|write_scene/);
  assert.doesNotMatch(ids("graph"), /write_scene|critique/);
  assert.match(stageCapability("bible", "make the secret about the mother", "").instructions(), /make the secret about the mother/);
  assert.match(stageCapability("concept", "", "a drowned city").instructions(), /a drowned city/);
});

test("the draft survives between runs as JSON", () => {
  const d = new StoryDraft();
  d.setConcept({ title: "The Hollow Casket", theme: "A gothic mystery in a decaying manor. Tone: claustrophobic." });
  d.setBible({ secret: "The woman in the casket is alive and sealed in.", protagonist: "You, the gravedigger who sealed her and still hears her.", conflict: "mercy vs safety", voice: "second person, present", motifs: ["scratching", "lantern"], endings: ["You set her free", "You keep her sealed"] });
  const back = StoryDraft.fromJSON(JSON.parse(JSON.stringify(d.toJSON())));
  assert.equal(back.title, "The Hollow Casket");
  assert.deepEqual(back.bible, d.bible);
  assert.equal(StoryDraft.fromJSON(null).title, "");
});

test("the author sees the real content of the stage and a question", () => {
  const d = new StoryDraft();
  d.setConcept({ title: "The Hollow Casket", theme: "A gothic mystery in a decaying manor. Tone: claustrophobic." });
  assert.match(stageView("concept", d), /### The Hollow Casket/);
  assert.match(stageQuestion("concept"), /да преминем към библията на историята/);
  assert.match(stageQuestion("edit"), /да запиша историята като чернова/);
  assert.equal(stageQuestion("saved"), "");
});

test("a short yes (English or Bulgarian) moves on; anything longer is a note", async () => {
  const { isYes } = await import("../src/session/stages");
  for (const yes of ["yes", "Yes!", "ok", "continue", "да", "Добре", "давай", "харесва ми"]) assert.equal(isYes(yes), true, yes);
  for (const note of ["yes but darker", "make the title shorter", "не", ""]) assert.equal(isYes(note), false, note);
});

test("models come from the run's configuration; a missing or malformed role falls back to the default", async () => {
  const { chosenModels, DEFAULT_MODELS } = await import("../src/OpenRouterModel");
  assert.deepEqual(chosenModels({}), DEFAULT_MODELS);
  assert.deepEqual(chosenModels({ models: { main: "anthropic/claude-opus-5.5", editor: "bad id with spaces", fast: 3 } }), {
    main: "anthropic/claude-opus-5.5",
    editor: DEFAULT_MODELS.editor,
    fast: DEFAULT_MODELS.fast,
  });
});

const withScenes = () => {
  const d = new StoryDraft();
  d.setConcept({ title: "The Hollow Casket", theme: "A gothic mystery in a decaying manor. Tone: claustrophobic." });
  d.setGraph({
    scenes: [
      { key: "hook", title: "The Vault", role: "hook", reveals: ["a scratching casket"], question: "Who is alive in the casket?", beat: "A casket scratches from inside; the lid is ajar.", choices: [{ key: "open", label: "Lift the lid", next: "face" }, { key: "ask", label: "Fetch the gravedigger", next: "old_man" }] },
      { key: "face", title: "The Face", role: "turn", reveals: ["a living woman"], question: "Why was she sealed in?", beat: "A living woman begs for water through the grain.", choices: [{ key: "water", label: "Give her water", next: "truth" }, { key: "back", label: "Step back", next: "truth" }] },
      { key: "old_man", title: "The Old Man", role: "turn", reveals: ["the family sealed her"], question: "Was the old man telling the truth?", beat: "The gravedigger says the family sealed her for the village.", choices: [{ key: "believe", label: "Believe him", next: "truth" }, { key: "check", label: "See for yourself", next: "truth" }] },
      { key: "truth", title: "The Truth", role: "reveal", reveals: ["the hive inside her"], beat: "Freeing her frees the hive that lives in her.", choices: [{ key: "free", label: "Break the casket", next: null }, { key: "seal", label: "Nail the lid shut", next: null }] },
    ],
  });
  const page = "Wax has dripped onto a child's shoe by the plinth. Inside the casket a fingernail drags across the grain, slow and patient, and the lantern oil smells of burnt hair.";
  for (const s of [...d.scenes]) d.writeScene({ key: s.key, narrative: page, choices: s.choices.map((c) => ({ key: c.key, label: c.label, chronicle: `{player} chose to ${c.label.toLowerCase()} in the old vault.`, ending: "The lid stays as you left it. In the village the bell is quiet at dusk, and a child's shoe dries by a door nobody opens." })) });
  return d;
};

test("with a translation chosen the flow has one more stage; without it, none", () => {
  assert.deepEqual(stagesFor(null), ["pitch", "concept", "bible", "graph", "pages", "edit"]);
  assert.deepEqual(stagesFor("bg"), ["pitch", "concept", "bible", "graph", "pages", "edit", "translate"]);
  const s = (stage: string, decision: string, translateTo?: string) => parseSession({ stage, decision, translateTo, language: "en", draft: null, history: [] })!;
  assert.equal(stageToRun(s("edit", "approve")), "saved");
  assert.equal(stageToRun(s("edit", "approve", "bg")), "translate");
  assert.equal(stageToRun(s("translate", "approve", "bg")), "saved");
  assert.equal(stageToRun(s("translate", "change", "bg")), "translate");
  // a translation into the story's own language makes no sense
  assert.equal(parseSession({ language: "bg", translateTo: "bg" })!.translateTo, null);
  assert.equal(parseSession({ language: "bg", translateTo: "en" })!.translateTo, "en");
  assert.match(stageQuestion("edit", "bg"), /да преминем към превода/);
  assert.match(stageQuestion("edit", null), /да запиша историята като чернова/);
});

test("every stage tells the model which language the story is in", () => {
  assert.match(stageCapability("concept", "", "", "bg").instructions(), /in Bulgarian\. Your short note to the author is in Bulgarian/);
  assert.match(stageCapability("pages", "", "", "en").instructions(), /in English/);
});

test("the story's texts go to the translator in one order and come back in the structure Story Studio stores", () => {
  const d = withScenes();
  const texts = sourceTexts(d);
  // title, theme, then per scene: title, narrative, and (label, rumour) for each button, plus the closing page of each ending button
  assert.equal(texts.length, 2 + 4 * 2 + 8 * 2 + 2);
  assert.equal(texts[0], "The Hollow Casket");
  const t = buildTranslation(d, texts.map((x) => `BG ${x}`));
  assert.equal(t.title, "BG The Hollow Casket");
  assert.equal(t.chapters.length, 4);
  assert.deepEqual(t.chapters[0]!.choices.map((c) => c.key), ["open", "ask"]);
  assert.match(String(t.chapters[3]!.choices[0]!.ending), /^BG The lid stays/);
  assert.equal(t.chapters[0]!.choices[0]!.ending, undefined);
  assert.match(t.chapters[0]!.choices[0]!.chronicle, /^BG \{player\}/);
  assert.throws(() => buildTranslation(d, texts.slice(1)), /expected \d+ translated texts/);
});

test("a translation is dropped when the texts change after it, and survives the JSON round trip", () => {
  const d = withScenes();
  d.translations = { bg: buildTranslation(d, sourceTexts(d)) };
  const back = StoryDraft.fromJSON(JSON.parse(JSON.stringify(d.toJSON())));
  assert.equal(Object.keys(back.translations).length, 1);
  assert.equal((back.toTemplate().translations as Record<string, unknown>).bg !== undefined, true);
  back.writeScene({ key: "hook", narrative: "Wax has dripped onto a child's shoe by the plinth. Inside the casket a fingernail drags across the grain, slow and patient, and it stops when you listen.", choices: back.scenes[0]!.choices.map((c) => ({ key: c.key, label: c.label, chronicle: c.chronicle })) });
  assert.deepEqual(back.translations, {});
  assert.deepEqual((back.toTemplate().translations as Record<string, unknown>), {});
});

test("the translator's answer must keep the count, {player} and the digits rule", () => {
  const src = ["The well hums.", "{player} sealed the well.", "Drink from it"];
  assert.deepEqual(parseTranslated('{"texts":["Кладенецът бръмчи.","{player} запечата кладенеца.","Пий от него"]}', src), ["Кладенецът бръмчи.", "{player} запечата кладенеца.", "Пий от него"]);
  assert.throws(() => parseTranslated('{"texts":["a","b"]}', src), /exactly 3/);
  assert.throws(() => parseTranslated('{"texts":["a","запечата кладенеца.","c"]}', src), /placeholder/);
  assert.throws(() => parseTranslated('{"texts":["a","{player} b","c 7"]}', src), /digits/);
  assert.throws(() => parseTranslated("no json", src), /not JSON/);
});

test("the progress panel gets one line per stage", () => {
  const d = withScenes();
  assert.equal(stageSummary("concept", d), "The Hollow Casket");
  assert.match(stageSummary("graph", d), /4 scenes · 2 endings · 8 paths/);
  assert.equal(stageSummary("pages", d), "4 of 4 scenes written");
  assert.equal(stageSummary("edit", d, { overall: 7 }), "Editor's score 7/10");
  assert.match(stageView("translate", d, undefined, "bg"), /Все още няма превод/);
});

// ── Story type, tone and the three ideas ──
import { parsePitches } from "../src/Pitcher";
import { parseStyle, styleBrief } from "../src/session/style";
import { ANY_SETTING, parseSetting, settingBrief } from "../src/session/setting";

test("the style is read leniently and put into every stage's instructions", () => {
  assert.deepEqual(parseStyle({ kinds: ["horror", "nope", "mystery", "heist"], tone: "x", scenes: 7, ending: "bittersweet" }), { kinds: ["horror", "mystery"], tone: "dark", scenes: 7, ending: "bittersweet", setting: ANY_SETTING });
  assert.deepEqual(parseStyle(null).kinds, []);
  const style = parseStyle({ kinds: ["mystery"], tone: "hopeful", scenes: 7, ending: "ambiguous" });
  assert.match(styleBrief(style), /Type: Mystery/);
  assert.match(styleBrief(style), /exactly 7 scenes/);
  const text = stageCapability("graph", "", "", "en", "", style).instructions();
  assert.match(text, /Tone: hopeful/);
  assert.match(text, /exactly 7 scenes/);
  assert.equal(parseSession({ style: { kinds: ["horror"] } })!.style.kinds[0], "horror");
});

test("four different one-sentence ideas are required", () => {
  const ok = ["A ferryman's daughter inherits a debt to the drowned town.", "A lamplighter finds that one lamp burns for the dead.", "A cartographer is paid to leave a village off the map.", "A bell-founder learns the new bell will ring for a death."];
  assert.deepEqual(parsePitches(JSON.stringify({ pitches: ok })), ok);
  assert.throws(() => parsePitches(JSON.stringify({ pitches: ok.slice(0, 3) })), /exactly 4/);
  assert.throws(() => parsePitches(JSON.stringify({ pitches: [ok[0], ok[0], ok[1], ok[2]] })), /differ/);
  assert.throws(() => parsePitches("no json"), /not JSON/);
});

import { parseBlocks } from "../src/Rendition";
test("the Bulgarian rendition keeps the blocks and their line breaks", () => {
  const src = ["**1.** One", "- a\n- b"];
  assert.deepEqual(parseBlocks('{"texts": ["**1.** Едно", "- а\\n- б"]}', src), { texts: ["**1.** Едно", "- а\n- б"], problem: null });
  assert.match(parseBlocks('{"texts": ["**1.** Едно", "- а - б"]}', src).problem ?? "", /line breaks/);
  assert.throws(() => parseBlocks('{"texts": ["само едно"]}', src), /exactly 2/);
});

import { emptyUsage, mergeUsage, parseUsage, UsageLedger } from "../src/Ledger";
test("the ledger sums tokens and money per model, reported cost first, estimates marked", () => {
  const ledger = new UsageLedger();
  const usage = (cost?: number) => ({ input_tokens: 1000, output_tokens: 500, input_tokens_details: { cached_tokens: 200 }, output_tokens_details: { reasoning_tokens: 100 }, ...(cost === undefined ? {} : { cost }) });
  ledger.record("m/a", usage(0.002), { input: 1e-6, output: 2e-6 });
  ledger.record("m/a", usage(), { input: 1e-6, output: 2e-6 });
  ledger.record("m/b", usage(), null);
  const s = ledger.snapshot();
  const a = s.models.find((m) => m.model === "m/a")!;
  assert.equal(a.calls, 2);
  assert.equal(a.inputTokens, 2000);
  assert.equal(a.reasoningTokens, 200);
  assert.equal(a.costKind, "mixed");
  assert.equal(a.cost, 0.002 + 1000 * 1e-6 + 500 * 2e-6);
  assert.equal(s.models.find((m) => m.model === "m/b")!.costKind, "none");
  assert.equal(s.calls, 3);
  const both = mergeUsage(parseUsage(s), s);
  assert.equal(both.calls, 6);
  assert.equal(both.models.find((m) => m.model === "m/a")!.inputTokens, 4000);
  assert.deepEqual(parseUsage("junk"), emptyUsage());
});

import { checkScene, parseRoom } from "../src/room";
test("a room is checked against the real physics rules", () => {
  const keys = ["burn_it", "walk_away"];
  const room = parseRoom({
    objects: [{ id: "barricade", name: "Wooden barricade", hp: 40, tags: ["wood"] }, { id: "lamp", name: "Oil lamp", hp: 5, tags: ["oil", "metal"] }],
    allowed_stimuli: ["fire", "cold"],
    locked: { choice: "burn_it", object: "barricade", tag: "destroyed" },
    effects: [{ choice: "walk_away", object: "lamp", hp_delta: -5 }],
  }, keys);
  assert.deepEqual(room.allowedStimuli, ["fire"], "cold changes nothing here and is dropped");
  assert.equal(room.locked?.requiresWorld.tag, "destroyed");
  assert.equal(room.effects.length, 1);
  // A stone gate can never be destroyed by fire.
  assert.throws(() => parseRoom({ objects: [{ id: "gate", name: "Stone gate", tags: ["stone"] }, { id: "torch", name: "Torch", tags: ["wood"] }], allowed_stimuli: ["fire"], locked: { choice: "burn_it", object: "gate", tag: "destroyed" } }, keys), /cannot change at all|no sequence/);
  assert.throws(() => parseRoom({ objects: [{ id: "a", name: "x" }], allowed_stimuli: ["fire"] }, keys), /2-5/);
  assert.equal(checkScene([{ id: "door", name: "Door", hp: 10, tags: ["wood"] }], ["fire"], [{ key: "a", requiresWorld: { objectId: "door", tag: "destroyed" } }]), "at least one button must work without changing the room, or players could get stuck.");
});

test("set_room writes the room into the scene and the template", () => {
  const d = new StoryDraft();
  d.title = "T";
  d.scenes = [{ key: "gate", title: "Gate", beat: "b", role: "", reveals: [], question: "", narrative: "n", rest: {}, choices: [{ key: "burn_it", label: "Burn", next: null, chronicle: "{player} burned it", rest: {} }, { key: "leave", label: "Leave", next: null, chronicle: "{player} left", rest: {} }] }];
  assert.deepEqual(d.roomless(), ["gate"]);
  d.setRoom({ key: "gate", objects: [{ id: "barricade", name: "Barricade", hp: 30, tags: ["wood"] }, { id: "guard", name: "Guard", hp: 50, tags: ["human", "metal"] }], allowed_stimuli: ["fire", "lightning"], locked: { choice: "burn_it", object: "barricade", tag: "destroyed" } });
  assert.deepEqual(d.roomless(), []);
  const ch = (d.toTemplate().chapters as Record<string, unknown>[])[0]!;
  assert.equal((ch.environment as unknown[]).length, 2);
  assert.deepEqual(ch.allowedStimuli, ["fire", "lightning"]);
  assert.deepEqual((ch.choices as Record<string, unknown>[])[0]!.requiresWorld, { objectId: "barricade", tag: "destroyed" });
  assert.match(d.roomOf("gate")!.locked!, /Barricade is destroyed/);
});

test("a mystery always gets seven scenes and a wrong lead", () => {
  const style = parseStyle({ kinds: ["mystery"], scenes: 5 });
  assert.equal(style.scenes, 7);
  assert.match(styleBrief(style), /wrong lead/);
  assert.equal(parseStyle({ kinds: ["horror"], scenes: 5 }).scenes, 5);
});

test("the bible stage may rewrite the theme; the edit stage may fix it too", () => {
  assert.match(stageCapability("bible", "", "").instructions(), /set_concept/);
  assert.match(stageCapability("edit", "", "").instructions(), /fixTheme/);
});

test("a long idea is cut at a sentence or word end, a short one is sent back", () => {
  const ok = ["A ferryman must carry a corpse across a river that remembers every passenger.", "A girl trades her name for a lantern that shows the dead.", "A smith forges a key for a door that has no lock yet.", "A priest hears the confession of a bell that rang alone."];
  const long = `A cartographer maps a city that moves at night. ${"She follows its streets, ".repeat(20)}until the map draws her.`;
  const got = parsePitches(JSON.stringify({ pitches: [ok[0], long, ok[2], ok[3]] }));
  assert.ok(got[1]!.length <= 320);
  assert.match(got[1]!, /^A cartographer maps a city/);
  assert.throws(() => parsePitches(JSON.stringify({ pitches: [ok[0], "Too short.", ok[2], ok[3]] })), /idea 2 has only 10 characters/);
});

// ── Where the story stands ──
test("the setting is read leniently, reaches every stage and is saved with the story", () => {
  assert.deepEqual(parseSetting({ biomes: ["swamp", "lava", "swamp"], dangerMin: 6, dangerMax: 3, questKind: "nope" }), { biomes: ["swamp"], dangerMin: 3, dangerMax: 6, questKind: null });
  assert.deepEqual(parseSetting(undefined), ANY_SETTING);
  assert.match(settingBrief(ANY_SETTING), /left the place open/);

  const style = parseStyle({ kinds: ["survival"], setting: { biomes: ["swamp"], dangerMin: 4, dangerMax: 6, questKind: "anomaly" } });
  const text = stageCapability("pages", "", "", "en", "", style).instructions();
  assert.match(text, /swamp: black water/);
  assert.match(text, /Danger 4-6/);
  assert.match(text, /anomaly/);
  assert.equal(parseSession({ style: { setting: { biomes: ["coast"] } } })!.style.setting.biomes[0], "coast");

  // A new draft carries the session's setting into Story Studio's Save; a loaded story keeps its own.
  const d = new StoryDraft();
  d.setting = style.setting;
  const back = StoryDraft.fromJSON(JSON.parse(JSON.stringify(d.toJSON())));
  assert.deepEqual(back.toTemplate().setting, style.setting);
  const loaded = new StoryDraft();
  loaded.load({ id: "7e000000-0000-4000-8000-000000000001", title: "T", theme: "A theme long enough to pass.", chapters: [], setting: { biomes: ["desert"], dangerMin: 0, dangerMax: 2 } });
  assert.deepEqual(loaded.toTemplate().setting, { biomes: ["desert"], dangerMin: 0, dangerMax: 2, questKind: null });
  assert.match(String(loaded.view().whereItStands), /desert/);
});
