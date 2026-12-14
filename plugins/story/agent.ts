import { randomUUID } from "node:crypto";
import type { IScopedDebugRecorderFactory } from "kushibot";
import { CapabilityRegistry } from "./src/capabilities/CapabilityRegistry";
import { Editor } from "./src/Editor";
import { chosenModels, OpenRouterModels } from "./src/OpenRouterModel";
import { createStoryAgent } from "./src/StoryAgent";
import { StoryDraft, type Template } from "./src/StoryDraft";
import type { ConversationTurn } from "./src/StoryRequest";
import { StoryTally, StoryTools, type StoryToolId } from "./src/StoryTools";
import { StudioClient, studioApiUrl, studioUiUrl } from "./src/StudioClient";
import { isYes, STAGE_LABEL, stageCapability, stageQuestion, stageSummary, stageToRun, stageView, type AgentStage, type Decision, type Session, type SessionStage } from "./src/session/stages";
import { buildTranslation, isLocale, LANGUAGE_NAME, sourceTexts, type Locale } from "./src/session/translate";
import { Translator } from "./src/Translator";
import { mergeUsage, parseUsage, UsageLedger, type UsageSummary } from "./src/Ledger";
import { Pitcher } from "./src/Pitcher";
import { loadWorldLore } from "./src/WorldLore";
import { Rendition } from "./src/Rendition";
import { parseStyle } from "./src/session/style";


/** The editor grading with the writer's own model misses the writer's blind spots. */
const SAME_EDITOR = "Warning: the editor uses the same model as the writer, so its read is not independent. Pick a stronger editor in Story Studio's model settings.";

/** The parts of the runner's chat request this agent uses (see plugins/README.md). */
type ChatRequest = Readonly<{
  message: string;
  workspace: string;
  signal: AbortSignal;
  progress(message: string): void;
  /** Token counts for the run's event stream; absent on an older server. */
  usage?(tokens: Readonly<{ modelCalls: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number }>): void;
  /** Optional: `storyStudioApiUrl`, `storyStudioUrl`. */
  configuration?: Readonly<Record<string, unknown>>;
  /** Present because the server lists this agent in AGENTS_WITH_PROVIDER_CREDENTIALS: `openrouter`, the key saved in the panel. */
  credentials?: Readonly<Record<string, string>>;
  debug?: IScopedDebugRecorderFactory;
  /** Loaded by the server; `conversation` holds the thread's earlier turns. */
  host?: Readonly<{ conversation?: readonly ConversationTurn[] }>;
}>;

/**
 * The story agent: writes branching stories for the text-based game the way a professional writer works
 * (concept, bible, graph, pages, an editor's read, rewrite) and saves them as drafts in Story Studio.
 * /new writes one, /revise improves a saved one, /review only reads.
 */
export async function chat(request: ChatRequest): Promise<string> {
  const configuration = request.configuration ?? {};
  const studio = new StudioClient(studioApiUrl(configuration, process.env), request.signal);
  // Story Studio's chat names its writing session: then each message is one stage of a step-by-step story.
  const sessionId = typeof configuration.storySessionId === "string" && /^[0-9a-f-]{36}$/i.test(configuration.storySessionId) ? configuration.storySessionId : null;
  if (sessionId) return chatTurn(request, configuration, studio, sessionId);

  const apiKey = request.credentials?.openrouter || process.env.OPENROUTER_API_KEY;
  const models = await OpenRouterModels.load(apiKey, request.signal);
  const chosen = chosenModels(configuration);
  request.progress(`Models: ${chosen.main} (writer), ${chosen.editor} (editor), ${chosen.fast} (routing)`);
  if (chosen.editor === chosen.main) request.progress(SAME_EDITOR);

  // The game's canon: every idea, scene and review stays inside the same world as the generated cells.
  const lore = await loadWorldLore(studio, request.progress);
  const editor = new Editor(models.bind("editor", chosen.editor, "the editor model"), request.signal, lore);
  const tally = new StoryTally();
  const draft = new StoryDraft();
  const ui = studioUiUrl(configuration, process.env);
  // Story Studio names the story it started the run for; it is loaded up front, so a repeated title cannot pick the wrong one.
  const pinnedId = typeof configuration.storyId === "string" && /^[0-9a-f-]{36}$/i.test(configuration.storyId) ? configuration.storyId : null;
  if (pinnedId) {
    draft.load(await studio.get<Template>(`/story-templates/${pinnedId}`));
    request.progress(`Loaded "${draft.title}" (${draft.scenes.length} scenes)`);
  }
  const agent = createStoryAgent({
    registry: CapabilityRegistry.default(),
    models: {
      main: models.bind("main", chosen.main, "the writer model"),
      fast: models.bind("fast", chosen.fast, "the routing model"),
    },
    environment: {
      // One draft and one tally per run, shared by every tool box a capability builds.
      story: (ids) => new StoryTools(studio, editor, draft, request.progress, tally, ui, ids, undefined, pinnedId),
      progress: request.progress,
    },
    lore,
    ...(request.debug ? { debug: request.debug } : {}),
  });
  const run = await agent.run(
    { message: request.message, conversation: earlierTurns(request.host?.conversation ?? [], request.message) },
    { signal: request.signal, onProgress: request.progress },
  );
  // Reported for failed runs too (a run that stops still spent its tokens), with the editor's calls added.
  request.usage?.(add(run.modelTokens, editor.spent));
  if (run.result) return run.result.answer;
  const saved = tally.saved ? ` It had already saved the draft: ${tally.saved.url}` : "";
  throw new Error(`The story agent stopped without an answer (${JSON.stringify(run.outcome).slice(0, 500)}).${saved}`);
}

type Tokens = Readonly<{ modelCalls: number; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number }>;
const add = (a: Tokens, b: Tokens): Tokens => ({
  modelCalls: a.modelCalls + b.modelCalls,
  inputTokens: a.inputTokens + b.inputTokens,
  cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  reasoningTokens: a.reasoningTokens + b.reasoningTokens,
});

/** The thread may already hold the current message as its last turn; the request carries it separately. */
function earlierTurns(conversation: readonly ConversationTurn[], message: string): ConversationTurn[] {
  const turns = conversation.filter((turn) => (turn.role === "user" || turn.role === "agent") && typeof turn.text === "string");
  const last = turns.at(-1);
  return last?.role === "user" && last.text.trim() === message.trim() ? turns.slice(0, -1) : turns;
}

/** What a step-by-step run gives back to Story Studio, which keeps it until the author answers. */
export type SessionReply = Readonly<{
  /** Markdown for the chat: the agent's note, the stage's content and the question. */
  answer: string;
  /** The stage just shown (the author answers about it), or "saved" when the story is saved. */
  stage: SessionStage;
  /** One line about the stage just finished, for the progress panel. */
  summary: string;
  draft: ReturnType<StoryDraft["toJSON"]>;
  done: boolean;
  savedStoryId?: string;
  url?: string;
}>;

/** One stage of a step-by-step session: do it, show what is in the draft now, ask. */
async function runStage(
  request: ChatRequest,
  configuration: Readonly<Record<string, unknown>>,
  studio: StudioClient,
  session: Session,
  ledger: UsageLedger,
  prior: UsageSummary,
): Promise<SessionReply> {
  const draft = StoryDraft.fromJSON(session.draft);
  // The author chose the language and the place before the first message; the model never decides them.
  draft.language = session.language;
  draft.setting = session.style.setting;
  const stage = stageToRun(session);
  const tally = new StoryTally();
  const ui = studioUiUrl(configuration, process.env);
  const models = await OpenRouterModels.load(request.credentials?.openrouter || process.env.OPENROUTER_API_KEY, request.signal, ledger);
  const chosen = chosenModels(configuration);
  request.progress(`Models: ${chosen.main} (writer), ${chosen.editor} (editor)`);
  if (chosen.editor === chosen.main) request.progress(SAME_EDITOR);
  // Translation and saving only move text that already follows the canon: no lore needed there.
  const lore = stage === "translate" || stage === "saved" ? "" : await loadWorldLore(studio, request.progress);
  const editor = new Editor(models.bind("editor", chosen.editor, "the editor model"), request.signal, lore);
  // Stages that are one direct model call (ideas, translation) have no kushibot agent run: they record their own trace.
  const recorder = (name: string) =>
    request.debug?.create({ scope: { scopeId: name, projectId: name }, identity: { operationId: randomUUID() } }) ?? null;
  // The author works in Bulgarian: when the text on show is English (the original of an English story, or an English translation),
  // the chat gives it with its Bulgarian rendition.
  const rendition = new Rendition(models.bind("main", chosen.main, "the writer model", "none"), request.signal, recorder("story.bulgarian"));
  const show = async (view: string, english: boolean): Promise<string> => {
    if (!english || !view.trim()) return view;
    request.progress("Превод на български…");
    const bg = await rendition.bulgarian(view);
    request.usage?.(rendition.spent);
    return bg ? `**Оригинал (English)**\n\n${view}\n\n**Превод на български**\n\n${bg}` : view;
  };
  const tools = (ids: readonly StoryToolId[]) => new StoryTools(studio, editor, draft, request.progress, tally, ui, ids);

  if (stage === "pitch") {
    request.progress("Pitching four ideas…");
    const pitcher = new Pitcher(models.bind("main", chosen.main, "the writer model", "none"), request.signal, recorder("story.pitch"), lore);
    try {
      const again = session.decision === "change";
      // The page's "Suggest ideas" button sends "Suggest ideas" or "Suggest ideas: <what it is about>".
      const said = session.text.replace(/^suggest ideas:?\s*/i, "").trim();
      draft.pitches = await pitcher.pitch(session.language, session.style, again ? "" : said, again ? said : "", draft.pitches);
      draft.pitch = "";
    } finally {
      request.usage?.(add(pitcher.spent, editor.spent));
    }
    return {
      answer: ["Четири различни посоки:", await show(stageView(stage, draft), session.language === "en"), stageQuestion(stage, session.translateTo)].join("\n\n"),
      stage,
      summary: stageSummary(stage, draft),
      draft: draft.toJSON(),
      done: false,
    };
  }

  if (stage === "translate") {
    const to = session.translateTo as Locale;
    request.progress(`Translating into ${LANGUAGE_NAME[to]}…`);
    const translator = new Translator(models.bind("main", chosen.main, "the writer model", "none"), request.signal, recorder("story.translate"));
    try {
      const texts = await translator.translate(draft.language, to, sourceTexts(draft), session.decision === "change" ? session.text : "");
      draft.translations = { ...draft.translations, [to]: buildTranslation(draft, texts) };
    } finally {
      request.usage?.(add(translator.spent, editor.spent));
    }
    return {
      answer: [`Преведох историята на **${to === "en" ? "английски" : "български"}**, текст по текст, със същите ключове, бутони и връзки.`, await show(stageView(stage, draft, undefined, to), to === "en"), stageQuestion(stage, session.translateTo)].join("\n\n"),
      stage,
      summary: stageSummary(stage, draft, undefined, to),
      draft: draft.toJSON(),
      done: false,
    };
  }

  if (stage === "saved") {
    request.progress("Saving the story as a draft…");
    // What the whole story cost goes into the database next to the template.
    draft.generation = { ...mergeUsage(prior, ledger.snapshot()), writtenAt: new Date().toISOString() };
    const out = (await tools(["save_story"]).call("save_story", {})) as { id?: string; url?: string; error?: string };
    if (!out.id) throw new Error(`Story Studio не запази историята: ${out.error ?? "няма id"}`);
    return {
      answer: `**Записана като чернова.** Отвори я в Story Studio, за да добавиш стаи и цени и да я публикуваш.\n\n[Отвори историята](${out.url})`,
      stage: "saved",
      summary: stageSummary("saved", draft),
      draft: draft.toJSON(),
      done: true,
      savedStoryId: out.id,
      url: out.url,
    };
  }

  request.progress(`${STAGE_LABEL[stage]}${session.decision === "change" ? " (with your notes)" : ""}…`);
  const agent = createStoryAgent({
    registry: CapabilityRegistry.default(),
    models: { main: models.bind("main", chosen.main, "the writer model"), fast: models.bind("fast", chosen.fast, "the routing model") },
    environment: { story: (ids) => tools(ids), progress: request.progress },
    capability: stageCapability(
      stage as AgentStage,
      session.decision === "change" ? session.text : "",
      // The idea the author picked (or wrote) in the first stage; the first of the four if they just said yes.
      draft.pitch || draft.pitches[0] || "",
      session.language,
      session.decision === "approve" ? session.text : "",
      session.style,
    ),
    lore,
    ...(request.debug ? { debug: request.debug } : {}),
  });
  // A cheap model now and then answers before it has called the stage's tool: checked in code, and it gets one more try
  // with the reason, so the author does not have to resend the message.
  const message = `[${stage}] ${session.decision}${session.text ? `: ${session.text}` : ""}`;
  let run = await agent.run({ message, conversation: session.history }, { signal: request.signal, onProgress: request.progress });
  request.usage?.(add(run.modelTokens, editor.spent));
  draft.language = session.language;
  let missing = unfinished(stage, draft, tally, session.translateTo);
  if (!run.result || missing) {
    request.progress(`The stage is not done yet (${missing ?? "no answer"}): trying once more…`);
    run = await agent.run(
      { message: `${message}\n\nYour previous attempt ended before this stage was done (${missing ?? "no final answer"}). Do the stage now: call its tool first, then answer.`, conversation: session.history },
      { signal: request.signal, onProgress: request.progress },
    );
    request.usage?.(run.modelTokens);
    draft.language = session.language;
    missing = unfinished(stage, draft, tally, session.translateTo);
  }
  if (!run.result || missing) {
    throw new Error(`Агентът не завърши стъпката „${STAGE_LABEL[stage]}“${missing ? ` (${missing})` : ""}. Изпрати съобщението отново, за да опита пак.`);
  }
  return {
    answer: [run.result.answer.trim(), await show(stageView(stage, draft, tally.critiques.at(-1)), session.language === "en"), stageQuestion(stage, session.translateTo)].filter(Boolean).join("\n\n"),
    stage,
    summary: stageSummary(stage, draft, tally.critiques.at(-1)),
    draft: draft.toJSON(),
    done: false,
  };
}

/** Why a stage is not done, or null. Checked in code: a model's "done" is not enough. */
function unfinished(stage: SessionStage, draft: StoryDraft, tally: StoryTally, translateTo: Locale | null): string | null {
  switch (stage) {
    case "pitch":
      return draft.pitches.length ? null : "there are no ideas yet";
    case "concept":
      return draft.title ? null : "there is no title yet";
    case "bible":
      return draft.bible.secret ? null : "the bible is empty";
    case "graph":
      return draft.scenes.length ? null : "there is no scene graph yet";
    case "pages": {
      const left = draft.unwritten();
      if (left.length) return `scenes still unwritten: ${left.join(", ")}`;
      const open = draft.missingEndings();
      if (open.length) return `buttons that end the story without a closing page (write_scene "ending"): ${open.join(", ")}`;
      const bare = draft.roomless();
      return bare.length ? `scenes without a room (set_room): ${bare.join(", ")}` : null;
    }
    case "edit":
      return tally.critiques.length ? null : "the editor did not read the story";
    case "translate":
      return translateTo && draft.translations[translateTo] ? null : "there is no translation yet";
    default:
      return null;
  }
}

type SavedSession = {
  stage: SessionStage | null;
  draft: unknown;
  done: boolean;
  savedStoryId: string | null;
  language?: unknown;
  translateTo?: unknown;
  /** Tokens and money spent on this story so far (see Ledger.ts). */
  usage?: unknown;
  /** The kind of story chosen on the new-story page. */
  style?: unknown;
  /** One line per finished stage, for Story Studio's progress panel. */
  summaries?: Record<string, string>;
  /** The author moved on by hand (Story Studio's "Next step"): the stage after `stage` runs on the next message. */
  approved?: boolean;
};

/**
 * One message of Story Studio's chat. The session (stage + draft) lives in Story Studio; this reads it, decides what the
 * author's message means (the idea, a "yes", or notes), runs one stage, saves the session back and answers.
 */
async function chatTurn(request: ChatRequest, configuration: Readonly<Record<string, unknown>>, studio: StudioClient, sessionId: string): Promise<string> {
  const path = `/story-agent/sessions/${sessionId}`;
  const saved = await studio.get<SavedSession>(path);
  const text = request.message.trim();
  if (saved.done) {
    return `Тази история вече е записана${saved.savedStoryId ? ` ([отвори я](${studioUiUrl(configuration, process.env)}/stories/${saved.savedStoryId}))` : ""}. Натисни **New story**, за да напишеш друга.`;
  }
  // After a hand-made "Next step" any message starts the next stage (the text, if it is not a bare "yes", guides it).
  const byHand = saved.stage !== null && saved.approved === true;
  // "1", "2" or "3" after the ideas picks one and moves on.
  let draftRaw: unknown = saved.draft;
  let picked = false;
  const number = saved.stage === "pitch" && !byHand ? /^\s*([1-4])\s*[.)]?\s*$/.exec(text) : null;
  if (number) {
    const d = StoryDraft.fromJSON(saved.draft);
    const chosen = d.pitches[Number(number[1]) - 1];
    if (chosen) {
      d.pitch = chosen;
      draftRaw = d.toJSON();
      picked = true;
    }
  }
  const decision: Decision = saved.stage === null ? "start" : byHand || picked || isYes(text) ? "approve" : "change";
  // The languages the author chose on the new-story page: the session first, the run's configuration as a fallback.
  const language: Locale = isLocale(saved.language) ? saved.language : isLocale(configuration.language) ? configuration.language : "en";
  const wanted = isLocale(saved.translateTo) ? saved.translateTo : isLocale(configuration.translateTo) ? configuration.translateTo : null;
  const session: Session = {
    language,
    translateTo: wanted && wanted !== language ? wanted : null,
    stage: saved.stage ?? "pitch",
    decision,
    text: decision === "approve" ? (byHand && !isYes(text) ? text : "") : text,
    style: parseStyle(saved.style ?? configuration.style),
    draft: draftRaw,
    history: earlierTurns(request.host?.conversation ?? [], request.message),
  };
  const prior = parseUsage(saved.usage);
  const ledger = new UsageLedger();
  let reply: SessionReply;
  try {
    reply = await runStage(request, configuration, studio, session, ledger, prior);
  } catch (error) {
    // A stage that failed still cost money: keep it in the story's total.
    const spent = ledger.snapshot();
    if (spent.calls > 0) await studio.put(path, { ...saved, usage: mergeUsage(prior, spent) }).catch(() => undefined);
    throw error;
  }
  await studio.put(path, {
    usage: mergeUsage(prior, ledger.snapshot()),
    stage: reply.stage,
    draft: reply.draft,
    done: reply.done,
    savedStoryId: reply.savedStoryId ?? null,
    language: session.language,
    translateTo: session.translateTo,
    style: session.style,
    summaries: { ...(saved.summaries ?? {}), [reply.stage]: reply.summary },
  });
  return reply.answer;
}
