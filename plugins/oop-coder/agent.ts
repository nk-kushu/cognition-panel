import path from "node:path";
import { ExploreAgent, IntentAgent, type ConversationTurn } from "./src/ask/ExploreAgent";
import { CommandParser, type ParsedRequest } from "./src/CommandParser";
import { AppBrowser } from "./src/workspace/AppBrowser";
import { ProcessTestRunner } from "./src/execution/ProcessTestRunner";
import { PatternCatalog } from "./src/knowledge/PatternCatalog";
import { PromptLibrary } from "./src/knowledge/PromptLibrary";
import { LanguageRegistry } from "./src/languages/LanguageRegistry";
import type { IModelClient } from "./src/models/IModelClient";
import { ModelPlanResolver, type ModelPlan } from "./src/models/ModelPlan";
import { OpenRouterCatalog, OpenRouterClient } from "./src/models/OpenRouterClient";
import { UsageMeter, type TokenUsage } from "./src/models/UsageMeter";
import { OopCoder } from "./src/OopCoder";
import { AppScopeResolver, CognitionAppDirectory, cognitionApiUrl } from "./src/scope/AppScope";
import { RunSettingsResolver } from "./src/pipeline/RunSettings";
import { ReportRenderer } from "./src/ReportRenderer";
import { ProjectScanner } from "./src/workspace/ProjectScanner";

/** The parts of the runner's chat request this agent uses (see plugins/README.md). */
export type ChatRequest = Readonly<{
  message: string;
  workspace: string;
  signal: AbortSignal;
  progress(message: string): void;
  usage?(tokens: TokenUsage): void;
  /** Workspace-relative files the user attached to the message; read-only context for the design. */
  files?: readonly string[];
  /**
   * Set by cognition's app chat: `appId` and `appName`. With an `appId` the run works only in that app's folder (confirmed with
   * cognition). Optional: `models` (role → model id), `settings` (limits) and `cognitionApiUrl`.
   */
  configuration?: Readonly<Record<string, unknown>>;
  /** Present because the server lists this agent in AGENTS_WITH_PROVIDER_CREDENTIALS. */
  credentials?: Readonly<Record<string, string>>;
  /** Loaded by the server; `conversation` holds the thread's earlier turns. */
  host?: Readonly<{ conversation?: readonly ConversationTurn[] }>;
}>;

/**
 * The OOP coding agent, working inside one app's folder.
 *
 * - `/files` and `/read` look at the app: no model, no key.
 * - `/ask <question>`, or any text that is a question, is answered by a model that lists and reads the app's files (read-only).
 * - `/design` and `/build`, or text that clearly asks for code, run the pipeline: a strong Chinese model designs the object model and
 *   writes the hollow skeleton; light Chinese models write the tests first, then the method bodies; the tests run in a staged copy and
 *   failures are fixed in a bounded loop. The app changes only when everything is green.
 */
export async function chat(request: ChatRequest): Promise<string> {
  const parsed = new CommandParser().parse(request.message);
  const configuration = request.configuration ?? {};

  // Before any model call: which folder this run may touch. A chat on the wrong folder stops here.
  const scope = await new AppScopeResolver(new CognitionAppDirectory(cognitionApiUrl(configuration, process.env))).resolve(
    configuration,
    path.resolve(request.workspace),
    request.signal,
  );
  request.progress(scope.appId ? `App: ${scope.name} (writes stay inside it)` : `Project: ${scope.name}`);

  // Looking at the app needs no model and no key: list a folder or show files, read-only, inside the scope.
  if (parsed.kind === "files" || parsed.kind === "read") {
    const browser = await AppBrowser.open(scope.root);
    return parsed.kind === "files" ? browser.list(parsed.folder) : browser.read(parsed.paths);
  }

  const link = await connect(request, configuration);
  const library = new PromptLibrary(PatternCatalog.default());
  const conversation = earlierTurns(request.host?.conversation ?? [], request.message);
  try {
    const wanted = await decide(parsed, new IntentAgent(link.client, library), conversation, request);
    if (wanted.kind === "question") {
      const reader = await AppBrowser.open(scope.root, { maxEntries: 200, maxCharsPerFile: 8_000, maxFilesPerRead: 3 });
      return await new ExploreAgent(link.client, library, reader).answer({ question: wanted.text, conversation }, request.signal, request.progress);
    }

    const settings = new RunSettingsResolver().resolve(wanted.mode, configuration.settings);
    const coder = new OopCoder({
      model: link.client,
      runner: new ProcessTestRunner(),
      library,
      languages: LanguageRegistry.default(),
      scanner: new ProjectScanner(),
    });
    const report = await coder.run({
      task: wanted.text,
      workspace: scope.root,
      scope: scope.appId ? `app ${scope.name}` : `project ${scope.name}`,
      attached: request.files ?? [],
      settings,
      signal: request.signal,
      observer: {
        stage: (name) => request.progress(name),
        info: (message) => request.progress(`  ${message}`),
      },
    });
    return new ReportRenderer().render(report, wanted.mode, link.models);
  } finally {
    // Reported for failed runs too: a run that stops still spent its tokens.
    request.usage?.(link.meter.snapshot());
  }
}

type Wanted = Readonly<{ kind: "question"; text: string }> | Readonly<{ kind: "run"; mode: "design" | "build"; text: string }>;

/** An explicit command decides; free text goes to one cheap model call, and doubt means a question, which only reads. */
async function decide(parsed: ParsedRequest, intent: IntentAgent, conversation: readonly ConversationTurn[], request: ChatRequest): Promise<Wanted> {
  if (parsed.kind === "ask") return { kind: "question", text: parsed.question };
  if (parsed.kind === "run") return { kind: "run", mode: parsed.mode, text: parsed.task };
  if (parsed.kind !== "text") throw new Error(`Unexpected request ${parsed.kind}.`);
  const understood = await intent.run({ message: parsed.text, conversation }, request.signal);
  request.progress(understood === "question" ? "Reading the app to answer" : "Building");
  return understood === "question" ? { kind: "question", text: parsed.text } : { kind: "run", mode: "build", text: parsed.text };
}

/** The roles' models, checked against the OpenRouter catalog before the first paid call, and the client that calls them. */
async function connect(
  request: ChatRequest,
  configuration: Readonly<Record<string, unknown>>,
): Promise<Readonly<{ client: IModelClient; models: ModelPlan; meter: UsageMeter }>> {
  const models = new ModelPlanResolver(process.env).resolve(configuration.models);
  const apiKey = request.credentials?.openrouter || process.env.OPENROUTER_API_KEY;
  const catalog = await OpenRouterCatalog.load(apiKey, request.signal);
  catalog.assertAvailable(models);
  const meter = new UsageMeter();
  return { client: new OpenRouterClient({ apiKey: apiKey!, plan: models, catalog, meter }), models, meter };
}

/** The thread may already hold the current message as its last turn; the request carries it separately. */
function earlierTurns(conversation: readonly ConversationTurn[], message: string): ConversationTurn[] {
  const turns = conversation.filter((turn) => (turn.role === "user" || turn.role === "agent") && typeof turn.text === "string");
  const last = turns.at(-1);
  return last?.role === "user" && last.text.trim() === message.trim() ? turns.slice(0, -1) : [...turns];
}
