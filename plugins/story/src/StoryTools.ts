import type { JsonValue } from "kushibot";
import { craftGuide } from "./craft";
import { LANGUAGE_NAME } from "./session/translate";
import { PASS_SCORE, type Critique } from "./Editor";
import type { Bible } from "./StoryDraft";
import { StoryDraft, type Template } from "./StoryDraft";
import type { IToolSet } from "./ToolBox";
import { ToolUseError } from "./ToolBox";
import { isAnySetting, settingBrief } from "./session/setting";

/** Per-run caps; a spent cap is reported to the model, which then has to finish. */
export type StoryLimits = Readonly<{ critiques: number; saves: number }>;
export const DEFAULT_STORY_LIMITS: StoryLimits = { critiques: 3, saves: 4 };

/** Told to the model in the instructions; the ids must match `call`. */
export const STORY_TOOL_DESCRIPTIONS = {
  craft_guide: "craft_guide {} — the method, the craft rules and the hard limits for a story in this game. Read it once, first.",
  list_stories: "list_stories {} — the stories already in Story Studio: id, title, status, scene count (to find one, or not to repeat a title).",
  load_story: 'load_story {"id":"<story id>"} — loads a saved story into the draft (bible, scenes, pages, buttons) so you can review or revise it.',
  set_concept: 'set_concept {"title":"…","theme":"<theme and tone, 20-400 chars>","archetype"?:"mystery|moral|echo|npc|ancient|party|other","language"?:"en|bg"} — the story\'s title and theme.',
  set_bible:
    'set_bible {"secret":"<the hidden truth, 20-600 chars>","protagonist":"<who the hero is, what they want, what they hide or fear; 20-300 chars>","conflict":"<value> vs <value>","voice":"<point of view, tense, register; up to 200 chars>","motifs":["<up to 160 chars>","…"],"endings":["<the act and its price, up to 160 chars>","…"]} — what the whole story is about. Write it before the graph. Text over a limit is refused (never cut): shorten it.',
  set_graph:
    'set_graph {"scenes":[{"key":"hook","title":"…","beat":"<what is revealed + the dilemma, one line>","reveals":["<a clue, object or fact the player gets here, 3-80 chars>"],"question":"<the open question it closes on; omit only when every button ends the story>","choices":[{"key":"…","label":"<verb, 3-8 words>","next":"<scene key>"|null}]}]} — the branching skeleton; the first scene is the start, next=null ends the story. Replaces the graph; pages of scenes whose key stays are kept. An error says what to fix.',
  write_scene:
    'write_scene {"key":"<scene key>","title":"…","narrative":"<the page, 600-1000 chars>","choices":[{"key":"<button key>","label":"…","chronicle":"<rumour with {player}>","ending":"<ONLY for a button that ends the story: its closing page, 120-1000 chars>"}]} — writes one scene: its page, title, button labels and rumours (every button of the scene), and the closing page of every button that ends the story. Warnings do not block, but fix them.',
  set_room:
    'set_room {"key":"<scene key>","objects":[{"id":"barricade","name":"…","hp":40,"tags":["wood"]}],"allowed_stimuli":["fire"],"locked":{"choice":"<button key>","object":"barricade","tag":"destroyed"} or null,"effects":[{"choice":"<button key>","object":"barricade","add_tags":["destroyed"],"remove_tags":[],"hp_delta":0}]} — the physical room of one scene: objects with physics tags players can act on, the forces they may use, an optional locked button and button effects. Checked against the game\'s real physics rules.',
  show_draft: "show_draft {} — the whole draft: bible, graph numbers, every scene with how players arrive, what every arriving player surely knows (playerSurelyKnows) and what only some know (onlySomePlayersKnow), its page, where each button leads, and what is still unwritten.",
  critique: `critique {} — a separate editor model reads the finished story path by path: scores every scene 1-10, checks the theme against the first scene and the continuity between scenes. Rewrite every scene in "rewrite" (below ${PASS_SCORE}, or named by a whole-story issue); when "fixTheme" is set, rewrite the theme with set_concept (if you have it) or the first scene. Every scene must be written first.`,
  save_story: "save_story {} — checks the story with Story Studio's own rules and saves it as a DRAFT (updates the loaded story, else creates a new one). Returns the id and the Story Studio link.",
} as const;

export type StoryToolId = keyof typeof STORY_TOOL_DESCRIPTIONS;

type StudioPort = Readonly<{ get<T>(path: string): Promise<T>; post<T>(path: string, body: unknown): Promise<T>; put<T>(path: string, body: unknown): Promise<T> }>;
type EditorPort = Readonly<{ review(input: Readonly<{ title: string; theme: string; bible: Bible; reading: string; keys: readonly string[]; language?: string }>): Promise<Critique> }>;

/** Tools that work before a story is loaded. */
const READ_ONLY: ReadonlySet<StoryToolId> = new Set(["craft_guide", "list_stories", "load_story", "show_draft"]);

/** What the run did, for the final answer. */
export class StoryTally {
  saved: { id: string; url: string; created: boolean } | null = null;
  critiques: Critique[] = [];
}

/** The draft and every Story Studio read and write of one run. */
export class StoryTools implements IToolSet {
  readonly ids: readonly StoryToolId[];
  private readonly used = { critiques: 0, saves: 0 };

  constructor(
    private readonly studio: StudioPort,
    private readonly editor: EditorPort,
    readonly draft: StoryDraft,
    private readonly progress: (message: string) => void,
    readonly tally: StoryTally,
    private readonly uiUrl: string,
    ids: readonly StoryToolId[],
    private readonly limits: StoryLimits = DEFAULT_STORY_LIMITS,
    /** Set when Story Studio started the run for one story: only that story may be loaded (titles can repeat). */
    private readonly pinnedId: string | null = null,
  ) {
    this.ids = ids;
  }

  async call(toolId: string, args: Record<string, unknown>): Promise<JsonValue> {
    if (!this.ids.includes(toolId as StoryToolId)) throw new ToolUseError(`Tool ${toolId} is not available here. Available: ${this.ids.join(", ")}.`);
    const d = this.draft;
    // /revise and /review work on a saved story: nothing may be written, read by the editor or saved before it is loaded,
    // or a revision would quietly become a second story.
    if (this.ids.includes("load_story") && d.id === null && !READ_ONLY.has(toolId as StoryToolId))
      throw new ToolUseError("Load the story first: call list_stories, then load_story with its id. This command works on a saved story.");
    switch (toolId as StoryToolId) {
      case "craft_guide":
        return { guide: craftGuide() };
      case "list_stories": {
        const res = await this.studio.get<{ templates: Template[] }>("/story-templates");
        return { stories: res.templates.map((t) => ({ id: t.id, title: t.title, status: t.status ?? "DRAFT", scenes: t.chapters.length, language: t.language ?? "en" })) };
      }
      case "load_story": {
        const id = String(args.id ?? "").trim();
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ToolUseError("id: the story id from list_stories.");
        if (this.pinnedId && id !== this.pinnedId)
          throw new ToolUseError(`This run works on the story with id ${this.pinnedId} (it is already loaded; call show_draft). Do not load another story.`);
        d.load(await this.studio.get<Template>(`/story-templates/${id}`));
        this.progress(`Loaded "${d.title}" (${d.scenes.length} scenes)`);
        return d.view() as JsonValue;
      }
      case "set_concept":
        d.setConcept(args);
        this.progress(`Concept: ${d.title}`);
        return { ok: true, title: d.title, language: d.language };
      case "set_bible":
        d.setBible(args);
        this.progress("Bible written");
        return { ok: true, bible: d.bible };
      case "set_graph": {
        const report = d.setGraph(args);
        this.progress(`Graph: ${report.scenes} scenes, ${report.endings} endings, ${report.paths} paths`);
        return { ok: true, scenes: report.scenes, endings: report.endings, paths: report.paths, longest: report.depth, warnings: report.warnings, toWrite: d.unwritten() };
      }
      case "write_scene": {
        const { warnings } = d.writeScene(args);
        const left = d.unwritten();
        this.progress(`Scene "${String(args.key)}" written${left.length ? ` (${left.length} left)` : ""}`);
        return { ok: true, warnings, stillToWrite: left };
      }
      case "set_room": {
        const { allowedStimuli } = d.setRoom(args);
        const left = d.roomless();
        this.progress(`Room of "${String(args.key)}" set${left.length ? ` (${left.length} scenes without a room)` : ""}`);
        return { ok: true, allowedStimuli, stillWithoutRoom: left };
      }
      case "show_draft":
        return d.view() as JsonValue;
      case "critique": {
        this.requireWritten();
        if (this.used.critiques >= this.limits.critiques) throw new ToolUseError(`The editor read this story ${this.limits.critiques} times already; fix what it said and save.`);
        this.used.critiques += 1;
        this.progress("The editor is reading the story…");
        const verdict = await this.editor.review({ title: d.title, theme: d.theme, bible: d.bible, reading: d.readingCopy(), keys: d.scenes.map((s) => s.key), language: LANGUAGE_NAME[d.language], ...(d.setting && !isAnySetting(d.setting) ? { setting: settingBrief(d.setting) } : {}) });
        this.tally.critiques.push(verdict);
        // Whole-story issues (continuity, the theme, a thread left hanging) name their scenes: those are rewritten too,
        // whatever their own score, or the story-level notes would be read and dropped.
        const named = verdict.story.flatMap((i) => i.scenes);
        const rewrite = [...new Set([...verdict.scenes.filter((s) => s.score < PASS_SCORE).map((s) => s.key), ...named])].filter((k) => d.scenes.some((s) => s.key === k));
        this.progress(`Editor: ${verdict.overall}/10${rewrite.length ? `, rewrite ${rewrite.join(", ")}` : ""}${verdict.themeIssue ? ", fix the theme" : ""}`);
        return { ...verdict, rewrite, passScore: PASS_SCORE, ...(verdict.themeIssue ? { fixTheme: verdict.themeIssue } : {}) } as unknown as JsonValue;
      }
      case "save_story":
        return this.save();
    }
  }

  private requireWritten(): void {
    const d = this.draft;
    if (!d.title) throw new ToolUseError("Call set_concept first.");
    if (!d.bible.secret) throw new ToolUseError("Call set_bible first.");
    if (d.scenes.length === 0) throw new ToolUseError("Call set_graph first.");
    const left = d.unwritten();
    if (left.length) throw new ToolUseError(`Write these scenes first (write_scene): ${left.join(", ")}.`);
  }

  private async save(): Promise<JsonValue> {
    this.requireWritten();
    const open = this.draft.missingEndings();
    if (open.length) throw new ToolUseError(`Write the closing page (write_scene, the button's "ending") of every button that ends the story: ${open.join(", ")}.`);
    if (this.used.saves >= this.limits.saves) throw new ToolUseError("The save limit for this run is spent.");
    this.used.saves += 1;
    const body = this.draft.toTemplate();
    // Same rules as Save, nothing stored: a refusal comes back to the model as an error to fix.
    const check = await this.studio.post<{ scenes: number; endings: number; paths: number; warnings: string[] }>("/story-templates/validate", body);
    const created = !this.draft.id;
    const saved = created
      ? await this.studio.post<{ id: string }>("/story-templates", body)
      : await this.studio.put<{ id: string }>(`/story-templates/${this.draft.id}`, body);
    this.draft.id = saved.id;
    const url = `${this.uiUrl}/stories/${saved.id}`;
    this.tally.saved = { id: saved.id, url, created };
    this.progress(`Saved as a draft: ${url}`);
    return {
      ok: true,
      id: saved.id,
      url,
      created,
      scenes: check.scenes,
      endings: check.endings,
      paths: check.paths,
      ...(this.draft.hadTranslations && Object.keys(this.draft.translations).length === 0 ? { note: "The old translation was removed (it no longer matched the texts). Translate again in Story Studio." } : {}),
    };
  }
}
