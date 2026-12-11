// Step-by-step writing: one run does one stage, shows the author the result and stops.
// The author answers "yes" (the next stage runs) or says what to change (the same stage runs again with the notes).
// Story Studio holds the draft and the stage between runs; this file decides what each stage may do and shows.
import { PASS_SCORE } from "../Editor";
import { listPaths } from "../graph";
import { endingOf, type StoryDraft } from "../StoryDraft";
import type { StoryToolId } from "../StoryTools";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "../capabilities/Capability";
import { toolLines } from "../capabilities/tools";
import { ROOM_RULES } from "../room";
import type { SceneRole } from "../craft";
import { DEFAULT_STYLE, parseStyle, styleBrief, type StoryStyle } from "./style";
import { LANGUAGE_NAME, type Locale } from "./translate";

/** `pitch` (three ideas) and `translate` (only when a translation was chosen) are code, not tool sessions. */
export const STAGES = ["pitch", "concept", "bible", "graph", "pages", "edit", "translate"] as const;
export type Stage = (typeof STAGES)[number];
/** After the last stage is approved the story is saved; `saved` is where the session ends. */
export type SessionStage = Stage | "saved";

export type Decision = "start" | "approve" | "change";

/** What Story Studio sends with every message of a session (configuration.session). */
export type Session = Readonly<{
  /** Language the story is written in. */
  language: Locale;
  /** The other language to translate the finished story into, or null. */
  translateTo: Locale | null;
  /** The kind of story the author asked for (types, tone, length, ending). */
  style: StoryStyle;
  /** The stage the author is answering about (the one shown last). */
  stage: SessionStage;
  decision: Decision;
  /** The idea (start) or the author's notes (change). */
  text: string;
  /** The draft as the last run left it (null at the start). */
  draft: unknown;
  /** The chat so far, oldest first, for context. */
  history: readonly { role: "user" | "agent"; text: string }[];
}>;

export const STAGE_LABEL: Record<SessionStage, string> = {
  pitch: "Ideas",
  concept: "Title and theme",
  bible: "Story bible",
  graph: "Scene graph",
  pages: "Pages",
  edit: "Editor's read",
  translate: "Translation",
  saved: "Saved",
};

/** Reads configuration.session; null when the run is not a step-by-step session. */
export function parseSession(raw: unknown): Session | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const stage = [...STAGES, "saved"].includes(String(s.stage)) ? (String(s.stage) as SessionStage) : "pitch";
  const decision = ["start", "approve", "change"].includes(String(s.decision)) ? (String(s.decision) as Decision) : "start";
  const history = Array.isArray(s.history)
    ? (s.history as { role?: unknown; text?: unknown }[])
        .filter((t) => (t.role === "user" || t.role === "agent") && typeof t.text === "string")
        .slice(-12)
        .map((t) => ({ role: t.role as "user" | "agent", text: String(t.text).slice(0, 4000) }))
    : [];
  const language: Locale = s.language === "bg" ? "bg" : "en";
  const translateTo: Locale | null = (s.translateTo === "en" || s.translateTo === "bg") && s.translateTo !== language ? s.translateTo : null;
  return { language, translateTo, style: parseStyle(s.style), stage, decision, text: typeof s.text === "string" ? s.text.slice(0, 4000) : "", draft: s.draft ?? null, history };
}

/** The stages of this story: the translation only when one was asked for. */
export const stagesFor = (translateTo: Locale | null): readonly Stage[] => STAGES.filter((s) => s !== "translate" || translateTo !== null);

/** A short "yes" in English or Bulgarian moves on; anything else is a note for the stage the author just saw. */
const YES = /^(y|yes|yep|yeah|ok|okay|sure|go|go on|continue|next|looks good|good|great|perfect|да|добре|ок|окей|продължи|продължавай|давай|харесва ми|супер)[.!]*$/i;
export function isYes(text: string): boolean {
  return YES.test(text.trim());
}

/** The stage this run works on: approving moves on, anything else redoes the stage the author saw. */
export function stageToRun(session: Session): SessionStage {
  if (session.decision === "start") return "pitch";
  if (session.decision === "change") return session.stage === "saved" ? "edit" : session.stage;
  const flow = stagesFor(session.translateTo);
  const at = flow.indexOf(session.stage as Stage);
  return at < 0 || at === flow.length - 1 ? "saved" : flow[at + 1]!;
}

const FOOTER = `Then answer in Bulgarian with {"answer": "<markdown>"}: two or three sentences on what you did and why (the author sees the full result
below your note, so do not repeat it). Do not ask a question; the question is added for you.`;

const RULES = "Every reply is ONE tool call. Do only the stage named under THIS RUN: never call tools of a later stage.";

/** The agent stages that are tool sessions (everything but the translation). */
export type AgentStage = Exclude<Stage, "translate" | "pitch">;

class StageCapability implements ICapability {
  readonly model = "main" as const;
  readonly whenToUse = "";
  constructor(
    readonly id: AgentStage,
    private readonly tools_: readonly StoryToolId[],
    private readonly task: (notes: string) => string,
    private readonly notes: string,
    private readonly language: Locale,
    private readonly guidance = "",
    private readonly style: StoryStyle = DEFAULT_STYLE,
  ) {}
  get command() {
    return `/${this.id}`;
  }
  instructions(): string {
    // Cache-friendly order: what is the same in every stage of a story comes first (the provider caches a repeated prefix),
    // what changes with the stage comes last.
    return `You are the head writer of a dark-fantasy multiplayer text game, writing a short branching story together with its author, one stage at a time.
${RULES}
Language: write every title, theme, bible entry, scene beat, page, button label and rumour of the story in ${LANGUAGE_NAME[this.language]}. Your short note to the author is in Bulgarian (the author is Bulgarian and reads the conversation in Bulgarian).

${styleBrief(this.style)}

THIS RUN: the stage "${STAGE_LABEL[this.id]}".
${this.task(this.notes)}
${this.guidance ? `The author's guidance for this stage (follow it): "${this.guidance}"\n` : ""}
${FOOTER}

Tools:
${toolLines(this.tools_)}`;
  }
  tools(context: CapabilityContext) {
    return new ToolBox([context.story(this.tools_)]);
  }
}

const redo = (notes: string, what: string) =>
  notes ? `The author saw your ${what} and asked for changes: "${notes}". Follow the author's notes exactly; keep what they did not ask to change.` : "";

/** The capability that runs one stage, with only that stage's tools. */
export function stageCapability(stage: AgentStage, notes: string, idea: string, language: Locale = "en", guidance = "", style: StoryStyle = DEFAULT_STYLE): ICapability {
  switch (stage) {
    case "concept":
      return new StageCapability(stage, ["craft_guide", "list_stories", "set_concept"], (n) =>
        [
          "1. craft_guide, then list_stories (do not repeat a title).",
          `2. set_concept: a title and a theme-and-tone paragraph, language "${language}". ${idea ? `The author's idea: "${idea}".` : "The author gave no idea: invent one."}`,
          redo(n, "title and theme"),
        ].filter(Boolean).join("\n"), notes, language, guidance, style);
    case "bible":
      return new StageCapability(stage, ["craft_guide", "show_draft", "set_bible", "set_concept"], (n) =>
        [
          "1. show_draft to read the approved title and theme; craft_guide for the method.",
          "2. set_bible: the hidden truth FIRST, then the protagonist (who, what they want, what they hide or fear), the conflict (two values), the voice, 3-4 concrete motifs, 2-3 endings (each a different price for a different value). Respect every limit: text over it is refused.",
          "3. set_concept with the SAME title: rewrite the theme so it matches the bible. Players read it before they press Begin, so it promises exactly the hero and the task the first scene will show, keeps the theme's hook and tone, and never gives the secret away.",
          redo(n, "bible"),
        ].filter(Boolean).join("\n"), notes, language, guidance, style);
    case "graph":
      return new StageCapability(stage, ["craft_guide", "show_draft", "set_graph"], (n) =>
        [
          "1. show_draft to read the approved concept and bible; craft_guide for the graph rules.",
          `2. set_graph: branch and merge, exactly ${style.scenes} scenes, 2-3 endings, every path 3-5 scenes. Each scene gets a role (hook, complication, turn, reveal, dilemma: craft_guide says what each does; on every path a turn comes before the reveal), a one-line beat, its reveals (one to three clues, objects or facts the player gets there) and the open question it closes on. Plan the thread: each question is answered by a later scene on every path. A scene where paths meet may build only on reveals that every path into it gives. Fix every error it returns and call it again.`,
          redo(n, "scene graph"),
        ].filter(Boolean).join("\n"), notes, language, guidance, style);
    case "pages":
      return new StageCapability(stage, ["craft_guide", "show_draft", "write_scene", "set_room"], (n) =>
        [
          "1. show_draft (it says how players arrive at each scene); craft_guide for the page rules.",
          n
            ? "2. Rewrite with write_scene (and set_room when the room changes) only the scenes the author's notes are about (all of them if the notes are general)."
            : "2. For every scene, from the start outwards: write_scene, then set_room for the same scene. A scene reached from several paths must fit every way in: use only its playerSurelyKnows, never its onlySomePlayersKnow. The first scene shows the hero and the task the theme promises, and sets the place, the hero's work and the people around them. Each page hands over its planned reveals and closes on its question.",
          "Write for a first-time reader: 600-1000 characters per page, plain about what happens, every new person, place and object introduced in a few words the first time it appears on that path. Button labels are one plain action, with no 'and …' cost clause.",
          "Every scene needs a room: things players can act on, built from what the page shows (a lamp of oil, a wooden door, a flooded floor).",
          ROOM_RULES,
          redo(n, "pages"),
        ].filter(Boolean).join("\n"), notes, language, guidance, style);
    case "edit":
      return new StageCapability(stage, ["show_draft", "critique", "write_scene", "set_room", "set_concept"], (n) =>
        [
          `1. critique: a separate editor model reads the story path by path. Rewrite with write_scene every scene in its "rewrite" list (scored below ${PASS_SCORE}, or named by a whole-story issue), fixing the whole-story issues too. If it returns "fixTheme", rewrite the theme with set_concept (same title).`,
          "2. You may critique once more after rewriting.",
          redo(n, "edited story"),
        ].filter(Boolean).join("\n"), notes, language, guidance, style);
  }
}

/** What the author reads after a stage: the actual content, built from the draft (not the model's summary). */
export function stageView(
  stage: SessionStage,
  draft: StoryDraft,
  lastCritique?: { overall: number; scenes: { key: string; score: number; issues: string[] }[]; story?: { issue: string; scenes: string[] }[]; themeIssue?: string },
  translateTo?: Locale | null,
): string {
  const bullets = (items: readonly string[]) => items.map((x) => `- ${x}`).join("\n");
  const titleOf = (key: string | null) => (key === null ? "КРАЙ" : (draft.scenes.find((s) => s.key === key)?.title ?? key));
  switch (stage) {
    case "pitch":
      return `${draft.pitches.map((p, i) => `**${i + 1}.** ${p}`).join("\n\n")}`;
    case "concept":
      return `### ${draft.title}\n${draft.theme}`;
    case "bible":
      return [
        `**Тема (виждат я играчите преди Begin):** ${draft.theme}`,
        `**Тайна:** ${draft.bible.secret}`,
        `**Герой:** ${draft.bible.protagonist}`,
        `**Конфликт:** ${draft.bible.conflict}`,
        `**Глас:** ${draft.bible.voice}`,
        `**Мотиви:**\n${bullets(draft.bible.motifs)}`,
        `**Краища:**\n${bullets(draft.bible.endings)}`,
      ].join("\n\n");
    case "graph": {
      const report = draft.graph();
      const scenes = draft.scenes
        .map((s, i) => `**${i === 0 ? "НАЧАЛО · " : ""}${s.title}** (${s.key})\n${s.beat}\n*Роля:* ${s.role ? ROLE_BG[s.role] : "—"} · *Дава:* ${s.reveals.join("; ") || "—"}${s.question ? `\n*Отворен въпрос:* ${s.question}` : ""}\n${s.choices.map((c) => `- "${c.label}" → ${titleOf(c.next)}`).join("\n")}`)
        .join("\n\n");
      const paths = listPaths(draft.scenes, 8)
        .map((p, n) => `${n + 1}. ${p.map((x) => titleOf(x.scene)).join(" → ")} → КРАЙ`)
        .join("\n");
      return `**${report.scenes} сцени · ${report.endings} края · ${report.paths} пътя**\n\n${scenes}\n\n**Пътища**\n${paths}`;
    }
    case "pages":
      return draft.scenes
        .map((s) => {
          const room = draft.roomOf(s.key);
          const roomLines = room
            ? [
                `*Предмети:* ${room.objects.map((o) => `${o.name} (${o.tags.join(", ")}, ${o.hp} HP)`).join(" · ")}`,
                `*Сили:* ${room.forces.join(", ")}`,
                ...(room.locked ? [`*Заключен бутон:* ${room.locked}`] : []),
                ...(room.effects.length ? [`*Ефекти:* ${room.effects.join("; ")}`] : []),
              ]
            : ["*Предмети:* няма"];
          const endings = s.choices.filter((c) => c.next === null && endingOf(c)).map((c) => `> *Край „${c.label}“:* ${endingOf(c)}`);
          return `**${s.title}**\n${s.narrative}\n${s.choices.map((c) => `- "${c.label}" → ${titleOf(c.next)}`).join("\n")}${endings.length ? `\n${endings.join("\n")}` : ""}\n${roomLines.join("\n")}`;
        })
        .join("\n\n");
    case "edit": {
      if (!lastCritique) return "Редакторът не отговори този път.";
      const scenes = lastCritique.scenes
        .map((s) => `- **${titleOf(s.key)}: ${s.score}/10**${s.issues.length ? `: ${s.issues[0]}` : ""}`)
        .join("\n");
      const story = lastCritique.story?.length ? `\n\n**Цялата история:**\n${lastCritique.story.map((i) => `- ${i.issue}${i.scenes.length ? ` (${i.scenes.map(titleOf).join(", ")})` : ""}`).join("\n")}` : "";
      const theme = lastCritique.themeIssue ? `\n\n**Тема ↔ начало:** ${lastCritique.themeIssue}` : "";
      return `**Редактор: ${lastCritique.overall}/10**\n${scenes}${story}${theme}`;
    }
    case "translate": {
      const t = translateTo ? draft.translations[translateTo] : undefined;
      if (!t) return "Все още няма превод.";
      const scenes = t.chapters
        .map((c, i) => `**${c.title}**${i === 0 ? " (начало)" : ""}\n${c.narrative}\n${c.choices.map((ch) => `- "${ch.label}"`).join("\n")}`)
        .join("\n\n");
      return `### ${t.title}\n${t.theme}\n\n${scenes}`;
    }
    case "saved":
      return "";
  }
}

/** One line per finished stage, for the progress panel next to the chat. */
export function stageSummary(
  stage: SessionStage,
  draft: StoryDraft,
  lastCritique?: { overall: number },
  translateTo?: Locale | null,
): string {
  switch (stage) {
    case "pitch":
      return draft.pitch ? (draft.pitch.length > 110 ? `${draft.pitch.slice(0, 107)}…` : draft.pitch) : "Four ideas";
    case "concept":
      return draft.title;
    case "bible":
      return draft.bible.secret.length > 110 ? `${draft.bible.secret.slice(0, 107)}…` : draft.bible.secret;
    case "graph": {
      const r = draft.graph();
      return `${r.scenes} scenes · ${r.endings} endings · ${r.paths} paths`;
    }
    case "pages":
      return `${draft.scenes.length - draft.unwritten().length} of ${draft.scenes.length} scenes written`;
    case "edit":
      return lastCritique ? `Editor's score ${lastCritique.overall}/10` : "Read by the editor";
    case "translate":
      return translateTo && draft.translations[translateTo] ? `${LANGUAGE_NAME[translateTo]}: ${draft.translations[translateTo]!.title}` : "";
    case "saved":
      return "Saved as a draft";
  }
}

/** The scene roles in the chat (the author reads Bulgarian). */
const ROLE_BG: Record<SceneRole, string> = { hook: "кука", complication: "усложнение", turn: "обрат", reveal: "разкритие", dilemma: "дилема" };

/** The stages' names in the chat (the author works in Bulgarian). */
const STAGE_LABEL_BG: Record<SessionStage, string> = {
  pitch: "идеите",
  concept: "заглавието и темата",
  bible: "библията на историята",
  graph: "графа на сцените",
  pages: "страниците",
  edit: "четенето на редактора",
  translate: "превода",
  saved: "записа",
};

/** The question that ends every stage (Bulgarian: the whole conversation with the author is). */
export function stageQuestion(stage: SessionStage, translateTo: Locale | null = null): string {
  if (stage === "saved") return "";
  if (stage === "pitch") return "**Коя избираш?** Кажи 1, 2, 3 или 4 (или я избери отляво), или ми кажи какво да променя в идеите.";
  const flow = stagesFor(translateTo);
  const at = flow.indexOf(stage as Stage);
  const next = at < 0 || at === flow.length - 1 ? "да запиша историята като чернова" : `да преминем към ${STAGE_LABEL_BG[flow[at + 1]!]}`;
  return `**Харесва ли ти?** Кажи „да“, ако искаш ${next}, или ми кажи какво да променя.`;
}
