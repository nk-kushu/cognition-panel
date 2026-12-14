import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentModelBinding } from "kushibot";
import { Editor } from "../src/Editor";
import { Pitcher } from "../src/Pitcher";
import { parseStyle } from "../src/session/style";
import { loadWorldLore, withWorldLore } from "../src/WorldLore";

const LORE = 'WORLD LORE: the canon.\nBelograd at (0, 0) holds the Mist of Nav back.\n\nCURRENT SEASON: "Ashes of the Zmey".';

/** A model that records the instructions it was given and answers with `reply`. */
function recordingModel(reply: string) {
  const seen: string[] = [];
  const model = {
    profile: { maxOutputTokens: 1000 },
    gateway: {
      generate: async (input: { instructions: string }) => {
        seen.push(input.instructions);
        return { status: "completed", outputText: reply, text: reply, usage: null, output: [{ type: "message", content: [{ type: "output_text", text: reply }] }] };
      },
    },
  } as unknown as AgentModelBinding;
  return { model, seen };
}

test("loadWorldLore reads Story Studio's rendered block, and never stops a story when it cannot", async () => {
  const lines: string[] = [];
  const progress = (m: string) => lines.push(m);
  assert.equal(await loadWorldLore({ get: async <T>() => ({ rendered: ` ${LORE} ` }) as T }, progress), LORE);
  assert.equal(await loadWorldLore({ get: async <T>() => ({ rendered: "" }) as T }, progress), "");
  assert.equal(await loadWorldLore({ get: async () => { throw new Error("HTTP 404"); } }, progress), "");
  assert.match(lines[0] ?? "", /loaded/);
  assert.match(lines[1] ?? "", /off/);
  assert.match(lines[2] ?? "", /unavailable \(HTTP 404\)/);
});

test("withWorldLore puts the canon first; no lore leaves the instructions alone", () => {
  assert.equal(withWorldLore("", "RULES"), "RULES");
  assert.equal(withWorldLore(LORE, "RULES"), `${LORE}\n\nRULES`);
});

test("the pitcher writes its ideas inside the world lore", async () => {
  const { model, seen } = recordingModel(JSON.stringify({ pitches: [
    "A haiduk deserter must steal silver from a sleeping zmey's hoard before the springs of his village run dry.",
    "A samodiva apprentice trades her true name to the Faceless Smith to bring her drowned sister back from Nav.",
    "The keeper of a dying sanctuary flame must choose which refugees from the Ash Peaks may sleep inside its light.",
    "An Iron Clan miner finds a shrine of the sleeping gods behind a seam of silver that his elders ordered sealed.",
  ] }));
  const pitcher = new Pitcher(model, new AbortController().signal, null, LORE);
  await pitcher.pitch("en", parseStyle({}), "", "", []).catch(() => undefined);
  assert.ok(seen.length > 0, "the model was called");
  assert.ok((seen[0] ?? "").startsWith(LORE), "the lore comes first");
  assert.match(seen[0] ?? "", /head writer/);
});

test("the editor judges against the canon only when there is one", async () => {
  const { model, seen } = recordingModel("{}");
  const input = { title: "T", theme: "t", bible: { secret: "", protagonist: "", conflict: "", voice: "", motifs: [], endings: [] }, reading: "scene", keys: [] };
  await new Editor(model, new AbortController().signal, LORE).review(input).catch(() => undefined);
  await new Editor(model, new AbortController().signal).review(input).catch(() => undefined);
  assert.ok((seen[0] ?? "").startsWith(LORE));
  assert.match(seen[0] ?? "", /breaks the WORLD LORE/);
  assert.ok(!seen.at(-1)!.includes("WORLD LORE"));
});
