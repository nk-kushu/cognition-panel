/** Browser-safe JSON contracts. Filesystem contents are live read projections. */
export type WorkspaceDto = Readonly<{
  id: string;
  path: string;
  branch: string | null;
  revision: string | null;
}>;
export type ProjectDto = Readonly<{
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  /** Initial workspace, retained for older hosts. Use workspaces for selection. */
  workspace: WorkspaceDto;
  workspaces: readonly WorkspaceDto[];
}>;
export type CreateProjectRequest = Readonly<{ name: string; path: string; description?: string }>;
export type Page<T> = Readonly<{ entries: readonly T[]; nextOffset: number | null }>;
export type DirectoryEntryDto = Readonly<{
  name: string;
  path: string;
  kind: "directory" | "file";
}>;
export type DirectoryPageDto = Page<DirectoryEntryDto>;
export type FileContentDto = Readonly<{ path: string; size: number }> &
  (Readonly<{ kind: "text"; content: string }> | Readonly<{ kind: "binary" }>);
export type ApiErrorDto = Readonly<{ code: string; message: string; details?: readonly unknown[] }>;

/** Splitter id → each panel's share of the splitter (0–1, summing to 1). */
export type SplitterSizesDto = Readonly<Record<string, readonly number[]>>;

export type UserSettingsDto = Readonly<{
  colorMode: "system" | "light" | "dark";
  density: "comfortable" | "compact";
  /** Pixels, for every Monaco editor in the panel. */
  editorFontSize: number;
  /** Pixels, for the code notes of the agent editor. */
  noteFontSize: number;
  /** Pixels, for rendered Markdown files, independent of Monaco. */
  markdownPreviewFontSize: number;
  splitterSizes: SplitterSizesDto;
}>;
/** `splitterSizes` merges by splitter id: ids left out keep their saved sizes. */
export type UpdateUserSettingsRequest = Partial<UserSettingsDto>;

/** An agent is a folder `agents/<name>/` whose primary file `agent.ts` exports a kushibot-based agent. */
/**
 * A slash command an agent understands at the start of a message, e.g. `/research`. Declared in
 * the manifest so the chat can offer it without running plugin code; the agent decides what it does.
 */
export type AgentCommand = Readonly<{
  /** Starts with `/`, then lowercase letters, digits and `-`; at most 32 characters. */
  name: string;
  /** One line for people, shown in the chat's command menu. */
  description: string;
  /** What to type after the command, shown as a hint, e.g. `<topic>`. */
  argument?: string;
}>;
export type PluginAgentContribution = Readonly<{
  id: string;
  name: string;
  description?: string;
  directory: string;
  entry: string;
  commands?: readonly AgentCommand[];
  /**
   * `false`: the agent is not offered in project chats; another app starts it through the agent-runs API
   * (e.g. the story agent, started from the text-based game's Story Studio). Default: offered.
   */
  chat?: boolean;
}>;
export type PluginManifest = Readonly<{
  id: string;
  name: string;
  version: string;
  apiVersion: 1;
  agents: readonly PluginAgentContribution[];
}>;
export type AgentPluginMetadata = Readonly<{
  displayName?: string;
  description?: string;
  plugin?: Readonly<{ id: string; name: string }>;
  /** Slash commands from the plugin manifest; absent when the agent declares none. */
  commands?: readonly AgentCommand[];
  /** `false` when the manifest keeps the agent out of project chats; absent otherwise. */
  chat?: false;
}>;
export type PluginDto = Readonly<{
  id: string;
  name: string;
  version: string;
  agents: readonly PluginAgentContribution[];
  errors: readonly string[];
}>;
export type AgentSummaryDto = Readonly<{ name: string; updatedAt: string }> & AgentPluginMetadata;
/**
 * One file in an agent folder; `path` is relative to the folder, e.g. `prompts/review.md`.
 * Only text files within the size limit carry content and can be edited.
 */
export type AgentFileDto = Readonly<{ path: string; size: number; updatedAt: string }> &
  (
    | Readonly<{
        kind: "text";
        content: string;
        /** Content hash; a save must name the revision it was based on. */
        revision: string;
      }>
    | Readonly<{ kind: "binary" | "too-large" }>
  );
export type AgentDto = Readonly<{
  name: string;
  /** Path of the file that exports the agent, relative to the folder. */
  primaryFile: string;
  updatedAt: string;
  files: readonly AgentFileDto[];
  /** Every folder below the agent folder, including empty ones; paths use `/`. */
  folders: readonly string[];
}> &
  AgentPluginMetadata;
/** Folder-relative path; segments use letters, digits, `.`, `_` and `-` and cannot start with a dot. */
export type CreateAgentFileRequest = Readonly<{ path: string }>;
export type UpdateAgentFileRequest = Readonly<{
  path: string;
  content: string;
  baseRevision: string;
}>;

/**
 * An agent's code notes: one markdown document, stored in the database. `revision` is 0
 * while the agent has no notes; a save must name the revision it was based on.
 */
export type AgentCodeNotesDto = Readonly<{ content: string; revision: number }>;
export type UpdateAgentCodeNotesRequest = Readonly<{ content: string; baseRevision: number }>;

/**
 * A markdown note of the Notes page. The title is the note's first line, without heading
 * marks. `revision` is bumped on every content save; a content save must name the revision it
 * was based on.
 */
export type NoteSummaryDto = Readonly<{
  id: string;
  title: string;
  pinned: boolean;
  updatedAt: string;
}>;
export type NoteDto = NoteSummaryDto &
  Readonly<{ content: string; revision: number; createdAt: string }>;
export type CreateNoteRequest = Readonly<{ content?: string }>;
/** Pinning is independent of content saves and needs no revision. */
export type UpdateNoteRequest = Readonly<
  { pinned?: boolean } & ({ content: string; baseRevision: number } | { content?: undefined })
>;

/** Declaration files of the kushibot library, for editor type checking. */
export type LibraryTypesDto = Readonly<{
  packageName: string;
  version: string | null;
  /** Paths relative to the package's declaration root, e.g. `index.d.ts`. */
  files: readonly Readonly<{ path: string; content: string }>[];
}>;

/** Declaration packages of the Node.js API, for editor type checking. */
export type NodeTypesDto = Readonly<{
  packages: readonly LibraryTypesDto[];
}>;

/** JSON settings supplied by a plugin's chat configuration component. */
export type AgentConfiguration = Readonly<Record<string, JsonValue>>;
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * Runs one chat message against a project's workspace.
 * The agent's primary file must export `chat` (see plugins/README.md).
 */
export type StartAgentRunRequest = Readonly<{
  configuration?: AgentConfiguration;
  threadId?: string;
  agentName: string;
  message: string;
  /** Workspace-relative paths attached to the message. */
  files: readonly string[];
  /** Starts the agent under the debugger; breakpoints bind before any agent code runs. */
  debug: boolean;
  /** Hold at agent entry so a debugger in another app can connect before execution. */
  pauseOnEntry?: boolean;
  breakpoints?: DebugBreakpointsDto;
}>;
export type ChatThreadDto = Readonly<{
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}>;
export type ChatTurnDto = Readonly<{
  id: string;
  agentName: string;
  message: string;
  files: readonly string[];
  debug: boolean;
  createdAt: string;
  events: readonly AgentRunEventDto[];
}>;
export type ChatThreadDetailDto = ChatThreadDto & Readonly<{ turns: readonly ChatTurnDto[] }>;
/** Recorded file versions and publication state for a coding proposal. */
export type CodingProposalReviewDto = Readonly<{
  id: string;
  digest: string;
  summary: string;
  status: "ready" | "pending" | "applied" | "not-applied";
  code?: string;
  changes: readonly Readonly<{ path: string; before: string | null; after: string | null }>[];
}>;
export type CodingPublicationResultDto = Readonly<{
  status: "recorded" | "pending" | "waiting-for-approval" | "blocked" | "stopped";
  effect:
    | Readonly<{ status: "published"; receipt: Readonly<Record<string, string>> }>
    | Readonly<{ status: "not-applied"; code: string }>
    | null;
}>;
export type AgentRunStatus =
  "starting" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type AgentRunDto = Readonly<{
  id: string;
  projectId: string;
  workspaceId?: string;
  agentName: string;
  debug: boolean;
  status: AgentRunStatus;
  startedAt: string;
}>;

/** Agent-relative source path → 1-based line numbers. */
export type DebugBreakpointsDto = Readonly<Record<string, readonly number[]>>;
/** Where one requested breakpoint bound; `line` moves to the next line with code. */
export type DebugBreakpointDto = Readonly<{
  file: string;
  requestedLine: number;
  line: number;
  verified: boolean;
}>;
export type DebugLocationDto = Readonly<{
  /** Agent-relative source path, or null for code outside the agent (kushibot, Node). */
  file: string | null;
  url: string;
  /** Identifies the generated script, for fetching the source of code outside the agent. */
  scriptId: string;
  /**
   * 1-based; in `file` when set, otherwise in the script's source: its original file (`url`)
   * when it has a readable source map, such as kushibot's TypeScript, else the script itself.
   */
  line: number;
  column: number;
}>;
/** `ref` names an object whose properties can be listed while the run is paused. */
export type DebugValueDto = Readonly<{ type: string; value: string; ref: string | null }>;
export type DebugVariableDto = DebugValueDto & Readonly<{ name: string }>;
export type DebugScopeDto = Readonly<{ type: string; name: string; ref: string | null }>;
export type DebugCallFrameDto = Readonly<{
  /**
   * Valid until the run resumes; null for callers across an `await`, which show where the
   * code came from but have no scopes to inspect.
   */
  id: string | null;
  /** On the first caller across an `await`: what it waited on, e.g. "await". */
  asyncBoundary?: string | null;
  name: string;
  location: DebugLocationDto;
  scopes: readonly DebugScopeDto[];
}>;
export type DebugCommand = "continue" | "pause" | "stepOver" | "stepInto" | "stepOut";
export type DebugCommandRequest = Readonly<{ command: DebugCommand }>;
/** Replaces the breakpoints of one file. */
export type SetBreakpointsRequest = Readonly<{ file: string; lines: readonly number[] }>;
/** Evaluates in the given paused frame, or globally when `frameId` is null. */
export type EvaluateRequest = Readonly<{ expression: string; frameId: string | null }>;
/** The original source of a script with a source map, otherwise the script itself. */
export type ScriptSourceDto = Readonly<{ scriptId: string; url: string; source: string }>;

/** Tokens an agent's model calls used; `cachedInputTokens` and `reasoningTokens` are parts of input and output. */
export type ModelTokenUsageDto = Readonly<{
  modelCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}>;

/** Server-sent events of `GET /agent-runs/:id/events`, in order; a reconnect replays them. */
export type AgentRunEventDto =
  | Readonly<{ type: "status"; status: AgentRunStatus }>
  | Readonly<{ type: "progress"; message: string }>
  /** What the agent's model calls used so far; the last one is the run's total. Sent by agents that call `request.usage`. */
  | Readonly<{ type: "usage"; usage: ModelTokenUsageDto }>
  | Readonly<{ type: "output"; stream: "stdout" | "stderr"; text: string }>
  /** What `chat` returned, as JSON; cut to a text preview when it is too large. */
  | Readonly<{ type: "result"; value: unknown; truncated: boolean }>
  | Readonly<{ type: "error"; message: string; stack: string | null }>
  | Readonly<{
      type: "paused";
      /** "breakpoint", "step", "pause" (the Pause command), "debugger" (a statement) or V8's reason. */
      reason: string;
      frames: readonly DebugCallFrameDto[];
    }>
  | Readonly<{ type: "resumed" }>
  | Readonly<{ type: "breakpoints"; breakpoints: readonly DebugBreakpointDto[] }>;

/** One kushibot debug event as kushibot records it (`DebugEvent`, schema version 1). */
export type DebugEventDto = Readonly<{
  schemaVersion: 1;
  eventId: string;
  channel: "diagnostic" | "lifecycle";
  /** e.g. "operation.started", "operation.completed", "progress.reported", "policy.applied". */
  type: string;
  level: "trace" | "debug" | "info" | "warn" | "error";
  occurredAtEpochMs: number;
  producerId: string;
  scope: Readonly<{ scopeId: string; projectId: string; workspaceId?: string }>;
  identity: Readonly<{
    operationId: string;
    runId?: string;
    stepRunId?: string;
    sessionId?: string;
    parentOperationId?: string;
  }>;
  trace: Readonly<{
    traceId: string;
    spanId: string;
    parentSpanId: string | null;
    causationEventId: string | null;
  }>;
  payload: Readonly<{
    /** Ordered execution content chunk, up to 1000 characters. */
    content?: string;
    operation?: string;
    summary?: string;
    code?: string;
    count?: number;
    durationMs?: number;
    revision?: number;
    previousState?: string;
    nextState?: string;
    relatedRefs?: readonly string[];
    /** Named measurements: sizes in bytes, counts and token estimates. */
    metrics?: Readonly<Record<string, number>>;
  }>;
}>;
/** A debug event stored in PostgreSQL: its position in its kushibot stream (`run:<id>`). */
export type RecordedDebugEventDto = Readonly<{
  streamId: string;
  sequence: number;
  recordedAtEpochMs: number;
  event: DebugEventDto;
}>;
/**
 * `GET /agent-runs/:id/debug-events?after=<cursor>`: the kushibot debug events a chat run
 * recorded, oldest first. Pass `cursor` back as `after` to get only newer events.
 */
export type AgentRunDebugEventsDto = Readonly<{
  run: Readonly<{
    id: string;
    projectId: string;
    agentName: string;
    /** Null once the server no longer holds the run (runs live in memory). */
    status: AgentRunStatus | null;
    startedAt: string;
  }>;
  /** False when the server has no kushibot (`KUSHEX_KUSHIBOT_DIR`) to record events with. */
  recording: boolean;
  events: readonly RecordedDebugEventDto[];
  cursor: string;
  /** More events are already stored; ask again with `cursor` without waiting. */
  more: boolean;
}>;

/** One agent's saved settings for a project; the agent's backend schema validates them. */
export type AgentSettingsDto = Readonly<{
  settings: AgentConfiguration;
  /** 0 until the first save. */
  revision: number;
}>;
export type UpdateAgentSettingsRequest = Readonly<{
  settings: AgentConfiguration;
  baseRevision: number;
}>;

export type AgentDefinitionKind = "skill" | "guard";
/** A skill or guard's current version. Saving adds a version; runs keep the one they pinned. */
export type AgentDefinitionDto = Readonly<{
  id: string;
  kind: AgentDefinitionKind;
  enabled: boolean;
  versionId: string;
  version: number;
  content: AgentConfiguration;
}>;
export type SaveAgentDefinitionRequest = Readonly<{
  kind: AgentDefinitionKind;
  enabled: boolean;
  content: AgentConfiguration;
}>;

/** A preference remembered for one project; it is never shared across projects. */
export type ProjectMemoryDto = Readonly<{
  id: string;
  statement: string;
  createdAt: string;
}>;

export type AgentWaitKind = "clarification" | "decision" | "skeleton-review";
export type AgentWaitStatus = "pending" | "answered" | "cancelled";
/** `payload` is what the agent showed; its shape depends on `kind`. */
export type AgentWaitDto = Readonly<{
  runId: string;
  kind: AgentWaitKind;
  status: AgentWaitStatus;
  payload: AgentConfiguration;
  response: AgentConfiguration | null;
}>;
export type AnswerAgentWaitRequest = Readonly<{
  /** Clarification or decision: a choice label. Review: approve, request-changes or change-plan. */
  choice: string;
  text: string;
  /** Review only: the digest shown, so an approval binds to that exact version. */
  digest?: string;
  /** Saved for this project only; shown to the user before they choose it. */
  remember?: string;
}>;
