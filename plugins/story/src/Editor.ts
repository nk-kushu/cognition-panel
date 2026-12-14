import { randomUUID } from "node:crypto";
import type { AgentModelBinding, ModelUsage } from "kushibot";
import { CRAFT_RULES } from "./craft";
import type { Bible } from "./StoryDraft";
import { ToolUseError } from "./ToolBox";
import { withWorldLore } from "./WorldLore";

export type SceneNote = { key: string; score: number; issues: string[] };
/** An issue with the whole story, and the scenes that must change to fix it. */
export type StoryIssue = { issue: string; scenes: string[] };
/** `themeIssue`: "" when the theme (read before Begin) matches the opening; else what is wrong. */
export type Critique = { overall: number; scenes: SceneNote[]; story: StoryIssue[]; themeIssue: string };

/** Scenes below this score must be rewritten before saving (the writer is told so). */
// 7 = "good with small flaws" on the editor's scale; this editor rarely gives more, so 8 only made the writer churn.
export const PASS_SCORE = 7;

const INSTRUCTIONS = `You are a strict fiction editor for a dark-fantasy multiplayer text game. You never rewrite; you judge.
Read the whole branching story the way players will: path by path. Grade every scene against the craft rules and the story bible.
Quote the weak words in each issue, and say what to do instead. At most four issues per scene, most important first.

Craft rules:
${CRAFT_RULES.map((rule, i) => `${i + 1}. ${rule}`).join("\n")}

First read every scene as a FIRST-TIME READER who never saw the theme or the bible. Ask: do I know where I am, who is speaking,
who every named person is, what is happening and why it matters? Quote each sentence you could not follow, each person or object
that appears without an introduction, and each fact the hero suddenly "knows" that the page never showed. A scene a first-time
reader cannot follow scores 5 or less, however good its prose.

Then check the story as a whole, as carefully as the scenes. Each of these is a whole-story issue that names the scenes to change:
- Clarity: on each path, is every person, place and custom introduced the first time it appears? Do the facts agree between pages
  (the same bed, the same name, the same hand)? Does the first scene set the place, the hero's work and the people around them?
- The theme: players read it on the story's card BEFORE they press Begin. Does the first scene show the same hero (who, what they want
  or hide) and the same task the theme promises? A theme that promises another story, or a hero trait no scene ever shows, is an issue.
- Continuity: every scene lists what every arriving player surely knows and what only SOME know. A page that uses something only some
  players have (an object, a clue, a person they met) is broken on the other paths: that scene scores 5 or less.
- The thread: every scene that does not end the story closes on an open question; does a later scene on every path answer it?
  A scene that could be read in another order without loss is not connected.
- The shape: every scene lists its planned role. Does it do that job? A "turn" must really overturn what the player believed,
  a "complication" must raise the stakes, the "reveal" must bring out the truth and touch the hero. A scene that only adds mood
  where its role asks for a change scores 6 or less.
- Motifs: do they return with a new meaning, or is every motif stuffed into every page?
- The secret: revealed step by step, never whole before the last scene ahead of an ending; for a mystery, is there a wrong lead
  that a later scene disproves?
- Does every path make sense on its own, does each ending feel earned, does the voice hold.

Scores 1-10: 9-10 publishable as is; 8 good; 6-7 generic or flat; 1-5 broken (contradicts the bible, reveals the secret early, the buttons
are no dilemma, relies on what only some players know, a first-time reader cannot follow it).
Do not ask for a stated price on every button: a button is a plain action; its cost is shown by the page it leads to.

Answer with ONE JSON object and nothing else:
{"overall": <1-10>, "theme": "ok" | "<what the theme promises that the opening does not deliver>",
 "scenes": [{"key": "<scene key>", "score": <1-10>, "issues": ["..."]}],
 "story": [{"issue": "<issue with the whole story>", "scenes": ["<key of a scene to change>", ...]}, ...]}`;

/** Lenient: takes the first JSON object in the reply. */
export function parseCritique(text: string, keys: readonly string[]): Critique {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("the editor did not answer with JSON");
  const raw = JSON.parse(text.slice(start, end + 1)) as { overall?: unknown; scenes?: unknown; story?: unknown; theme?: unknown };
  const score = (v: unknown) => Math.max(1, Math.min(10, Math.round(Number(v)) || 1));
  const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, max).map((x) => x.slice(0, 400)) : []);
  const scenes = (Array.isArray(raw.scenes) ? raw.scenes : [])
    .map((s: { key?: unknown; score?: unknown; issues?: unknown }) => ({ key: String(s.key ?? ""), score: score(s.score), issues: strings(s.issues, 4) }))
    .filter((s) => keys.includes(s.key));
  if (scenes.length === 0) throw new Error("the editor graded no known scene");
  // A story issue is {issue, scenes}; a bare string (older answers) names no scene.
  const story = (Array.isArray(raw.story) ? raw.story : [])
    .map((i: unknown): StoryIssue => {
      if (typeof i === "string") return { issue: i.trim().slice(0, 400), scenes: [] };
      const o = (i ?? {}) as { issue?: unknown; scenes?: unknown };
      return { issue: String(o.issue ?? "").trim().slice(0, 400), scenes: strings(o.scenes, 9).filter((k) => keys.includes(k)) };
    })
    .filter((i) => i.issue)
    .slice(0, 6);
  const theme = typeof raw.theme === "string" ? raw.theme.trim() : "";
  const themeIssue = theme && !/^ok\.?$/i.test(theme) ? theme.slice(0, 400) : "";
  return { overall: score(raw.overall), scenes, story, themeIssue };
}

/** A second model that reads the finished story cold. Separate from the writer, so the writer never grades itself. */
export class Editor {
  /** Tokens the editor spent, added to the run's usage. */
  readonly spent = { modelCalls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

  private readonly instructions: string;

  constructor(
    private readonly model: AgentModelBinding,
    private readonly signal: AbortSignal,
    /** The game's world lore block: a scene that breaks it (a name, a rule, a creature from another world) is an issue. */
    lore = "",
  ) {
    this.instructions = lore.trim()
      ? withWorldLore(lore, `${INSTRUCTIONS}\n\nWorld canon: a scene that breaks the WORLD LORE above (its laws, names, peoples, tone or taboos) is a whole-story issue. Name the scene and the broken rule.`)
      : INSTRUCTIONS;
  }

  async review(input: Readonly<{ title: string; theme: string; bible: Bible; reading: string; keys: readonly string[]; language?: string; setting?: string }>): Promise<Critique> {
    const text = [
      input.language ? `The story is written in ${input.language}. Judge the writing in that language; write your notes in English, quoting the weak words as they stand.` : "",
      `Story: "${input.title}". Theme and tone: ${input.theme}`,
      `Bible: secret: ${input.bible.secret} | protagonist: ${input.bible.protagonist || "(not given)"} | conflict: ${input.bible.conflict} | voice: ${input.bible.voice} | motifs: ${input.bible.motifs.join("; ")} | endings: ${input.bible.endings.join(" / ")}`,
      input.setting ? `${input.setting}\nA scene that contradicts this place (another landscape, a danger far off the range) is a continuity issue: name it.` : "",
      "",
      input.reading,
    ].filter(Boolean).join("\n");
    // Reasoning models think before they answer and the thinking counts as output: give the editor the whole budget,
    // and ask once more when a reply is still cut off.
    const ask = () =>
      this.model.gateway.generate(
        {
          instructions: this.instructions,
          messages: [{ role: "user", text }],
          maxOutputTokens: this.model.profile.maxOutputTokens,
          inputTokenUpperBound: new TextEncoder().encode(this.instructions + text).byteLength + 2048,
          promptCacheKey: null,
        },
        { operationId: randomUUID(), signal: this.signal, deadlineEpochMs: null, timeoutMs: 300_000 },
      );
    let reply = await ask();
    this.count(reply.usage);
    if (reply.status === "incomplete") {
      reply = await ask();
      this.count(reply.usage);
    }
    if (reply.status !== "completed") throw new ToolUseError(`The editor could not read the story (${reply.status}${reply.errorCode ? `: ${reply.errorCode}` : ""}). Try critique once more, or save without it.`);
    try {
      return parseCritique(reply.text, input.keys);
    } catch (error) {
      throw new ToolUseError(`The editor's answer was unusable (${(error as Error).message}). Try critique once more.`);
    }
  }

  private count(usage: ModelUsage | null): void {
    this.spent.modelCalls += 1;
    if (!usage) return;
    this.spent.inputTokens += usage.inputTokens;
    this.spent.outputTokens += usage.outputTokens;
    this.spent.cachedInputTokens += usage.cachedInputTokens ?? 0;
    this.spent.reasoningTokens += usage.reasoningTokens ?? 0;
  }
}
