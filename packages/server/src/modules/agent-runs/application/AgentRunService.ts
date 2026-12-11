import type { AgentRunDto, StartAgentRunRequest } from "@kushex/contracts";
import { ConflictError } from "../../../errors/ConflictError.js";
import { NotFoundError } from "../../../errors/NotFoundError.js";
import type { ManagedResource } from "../../../shared/application/ManagedResource.js";
import type { RequestContext } from "../../../shared/application/RequestContext.js";
import type { AgentService } from "../../agents/public.js";
import type { WorkspacePathResolver, WorkspaceService } from "../../workspaces/public.js";
import type { AgentLauncher, AgentRunProcess } from "./AgentLauncher.js";
import { AgentRun } from "./AgentRun.js";
import type { ChatThreads } from "../../chat-threads/ChatThreads.js";

/** Receives the kushibot debug events a run's agent reports. */
export interface DebugEventRecorder {
  record(run: AgentRun, event: unknown): void;
}

type Limits = Readonly<{ maxActiveRuns: number; maxKeptRuns: number }>;

/** Agents trusted with the actor's saved provider keys (OpenRouter); other agents never receive them. */
const AGENTS_WITH_PROVIDER_CREDENTIALS: ReadonlySet<string> = new Set([
  "coding",
  "research",
  "cognition",
  "oop-coder",
  "story",
]);

/** Whether a run of this agent receives the actor's saved provider keys. */
export function receivesProviderCredentials(agentName: string): boolean {
  return AGENTS_WITH_PROVIDER_CREDENTIALS.has(agentName);
}

/** Loads what an agent needs from the database, scoped to a project the actor can access. */
export interface AgentHostContext {
  load(
    context: RequestContext,
    projectId: string,
    agentName: string,
    threadId: string | undefined,
  ): Promise<unknown>;
}

/** Saves a run's request for a human when it finishes with one. */
export interface AgentWaitRecorder {
  capture(run: AgentRun, threadId: string | undefined): void;
}

/**
 * Starts agent runs for the project chat and keeps them in memory: runs are for trying an
 * agent out, so they do not survive a server restart. One debug run at a time, because the
 * editor shows one debugger.
 */
export class AgentRunService implements ManagedResource {
  readonly name = "agent-runs";
  private readonly runs = new Map<string, AgentRun>();
  private readonly processes = new Map<string, AgentRunProcess>();
  private readonly limits: Limits;

  constructor(
    private readonly workspaces: WorkspaceService,
    private readonly paths: WorkspacePathResolver,
    private readonly agents: AgentService,
    private readonly launcher: AgentLauncher,
    private readonly debugEvents: DebugEventRecorder | null = null,
    limits: Partial<Limits> = {},
    private readonly threads: ChatThreads | null = null,
    private readonly codingProposals: Readonly<{
      create(context: RequestContext, projectId: string, runId: string): Promise<unknown>;
    }> | null = null,
    private readonly hostContext: AgentHostContext | null = null,
    private readonly waits: AgentWaitRecorder | null = null,
    private readonly credentials: {
      credentials(context: RequestContext): Promise<Record<string, string>>;
    } | null = null,
  ) {
    this.limits = { maxActiveRuns: 4, maxKeptRuns: 50, ...limits };
  }

  async launch(
    context: RequestContext,
    projectId: string,
    request: StartAgentRunRequest,
    /** Set when this launch answers a waiting run instead of starting a new one. */
    resume?: unknown,
  ): Promise<AgentRunDto> {
    const { workspace } = await this.workspaces.forProject(context, projectId);
    context = { ...context, workspaceId: workspace.id };
    const checkout = await this.paths.resolve(workspace.path);
    const entry = await this.agents.entry(request.agentName);
    const active = [...this.runs.values()].filter((run) => !run.finished);
    if (active.length >= this.limits.maxActiveRuns)
      throw new ConflictError("Too many agent runs are in progress; stop one first.");
    if (request.debug && active.some((run) => run.debug))
      throw new ConflictError("A debug session is already running; stop it first.");
    const host = await this.hostContext?.load(
      context,
      projectId,
      request.agentName,
      request.threadId,
    );
    const credentials =
      receivesProviderCredentials(request.agentName)
        ? await this.credentials?.credentials(context)
        : undefined;
    const run = new AgentRun(
      context.actor.id,
      projectId,
      request.agentName,
      request.debug,
      workspace.id,
    );
    this.waits?.capture(run, request.threadId);
    if (request.threadId) {
      if (!this.threads) throw new ConflictError("Chat thread storage is unavailable.");
      await this.threads.record(
        context,
        projectId,
        request.threadId,
        run,
        request,
        this.codingProposals
          ? async () => {
              await this.codingProposals!.create(context, projectId, run.id);
            }
          : undefined,
      );
    }
    this.keep(run);
    const process = this.launcher.launch({
      run,
      entry: entry.primaryFile,
      agentDirectory: entry.directory,
      workspace: checkout.absolute,
      message: request.message,
      threadId: request.threadId,
      files: request.files,
      configuration: request.configuration ?? {},
      ...(credentials ? { credentials } : {}),
      ...(host === undefined ? {} : { host }),
      ...(resume === undefined ? {} : { resume }),
      breakpoints: request.breakpoints ?? {},
      pauseOnEntry: request.debug && request.pauseOnEntry === true,
      recordDebugEvent: (event) => this.debugEvents?.record(run, event),
    });
    run.attach(process);
    this.processes.set(run.id, process);
    return run.dto;
  }

  find(context: RequestContext, id: string): AgentRun {
    const run = this.findLive(context, id);
    if (!run) throw new NotFoundError("Agent run not found.");
    return run;
  }

  /** The run while the server still holds it, otherwise null. */
  findLive(context: RequestContext, id: string): AgentRun | null {
    const run = this.runs.get(id);
    return run && run.actorId === context.actor.id ? run : null;
  }

  async start(): Promise<void> {}

  /** Ends every agent process; their runs are lost with the server anyway. */
  async stop(): Promise<void> {
    for (const process of this.processes.values()) process.kill();
    this.processes.clear();
  }

  /** Forgets the oldest finished runs past the limit. */
  private keep(run: AgentRun): void {
    this.runs.set(run.id, run);
    for (const [id, kept] of this.runs) {
      if (this.runs.size <= this.limits.maxKeptRuns) break;
      if (kept.finished) {
        this.runs.delete(id);
        this.processes.delete(id);
      }
    }
  }
}
