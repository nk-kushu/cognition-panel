import {
  Agent,
  AgentRuntimeFactory,
  DefaultAgentAssignmentPolicy,
  ExecutorRegistration,
  ExecutorRegistry,
  JsonValueContract,
  StepPolicyRegistry,
  StructuredTaskExecutor,
  TaskInputContract,
  WorkflowPolicyRegistry,
  type AgentModelBinding,
  type IAgentSetupInput,
  type IAgentWorkflow,
  type IPolicy,
  type IScopedDebugRecorderFactory,
} from "kushibot";
import {
  StoryAnswerContract,
  StoryRequestContract,
  type StoryAnswer,
  type StoryRequest,
} from "./StoryRequest";
import type { CapabilityContext, CapabilityModel, ICapability } from "./capabilities/Capability";
import type { CapabilityRegistry } from "./capabilities/CapabilityRegistry";
import { CapabilityRouter } from "./routing/CapabilityRouter";
import { withWorldLore } from "./WorldLore";

export type StoryModels = Readonly<Record<CapabilityModel, AgentModelBinding>>;

/** What every capability may use, fixed for one chat message. */
export type StoryEnvironment = CapabilityContext & Readonly<{ progress(message: string): void }>;

/** Routes the message to one capability (step 0), then runs that capability as a single session step. */
class StoryWorkflow implements IPolicy<IAgentSetupInput<StoryRequest>, IAgentWorkflow<StoryAnswer>> {
  private readonly router: CapabilityRouter;
  constructor(
    private readonly registry: CapabilityRegistry,
    private readonly models: StoryModels,
    private readonly environment: StoryEnvironment,
    /** A step-by-step session names its stage; then no routing happens. */
    private readonly fixed: ICapability | null = null,
    /** The game's world lore block, put in front of the capability's instructions ("" = none). */
    private readonly lore: string = "",
  ) {
    this.router = new CapabilityRouter(registry);
  }

  async apply({ task, runtime }: IAgentSetupInput<StoryRequest>): Promise<IAgentWorkflow<StoryAnswer>> {
    const route = this.fixed
      ? { capability: this.fixed, message: task.message, source: "command" as const }
      : await this.router.route(task, runtime, this.models.fast);
    const { capability } = route;
    this.environment.progress(`Capability: ${capability.id} (${route.source})`);
    const context: CapabilityContext = { story: this.environment.story };

    const json = new JsonValueContract();
    const tasks = new TaskInputContract(json);
    const answers = new StoryAnswerContract();
    const factory = runtime.createTaskFactory(
      answers,
      {
        apply: async () => ({
          instructions: withWorldLore(this.lore, capability.instructions()),
          input: { message: route.message, conversation: task.conversation.slice(-10) },
          tools: capability.tools(context),
          acceptance: { apply: async () => ({ accepted: true, feedback: "Accepted." }) },
        }),
      },
      this.models[capability.model],
    );
    const executors = new ExecutorRegistry();
    executors.register(
      new ExecutorRegistration({
        id: capability.id,
        version: "1",
        input: tasks,
        result: answers,
        executor: new StructuredTaskExecutor({
          input: tasks,
          result: answers,
          policy: new DefaultAgentAssignmentPolicy(`Handle the user's message as ${capability.id}.`),
          factory,
          json,
          clock: runtime.clock,
        }),
        json,
        clock: runtime.clock,
      }),
    );
    const policies = new StepPolicyRegistry();
    const inputRef = { id: `${capability.id}-input`, version: "1" };
    const acceptRef = { id: `${capability.id}-accept`, version: "1" };
    policies.registerInput(inputRef, {
      apply: async () => ({ goal: route.message, acceptanceCriteria: ["Return a markdown summary of the story work"], sourceRefs: [], filePaths: [] }),
    });
    policies.registerAcceptance(acceptRef, { apply: async () => ({ status: "accepted" }) });
    const workflowPolicies = new WorkflowPolicyRegistry();
    const completionPolicy = { id: "story-complete", version: "1" };
    workflowPolicies.registerCompletion(completionPolicy, { apply: async () => ({ accepted: true }) });
    return {
      definition: {
        id: "story-agent",
        version: "1",
        maxTotalAttempts: 1,
        transitions: [],
        steps: [
          {
            id: capability.id,
            dependencies: [],
            executor: executors.resolve(capability.id, "1").metadata,
            inputPolicy: inputRef,
            acceptancePolicy: acceptRef,
            maxAttempts: 1,
          },
        ],
      },
      executors,
      policies,
      workflowPolicies,
      completionPolicy,
      evidence: { apply: async () => true },
      resultPolicy: {
        apply: async (result) => {
          const checked = await answers.validate(result.results[0]?.result);
          if (!checked.valid) throw new Error("The story agent returned no answer.");
          return checked.value;
        },
      },
      resultContract: answers,
    };
  }
}

export function createStoryAgent(
  options: Readonly<{
    registry: CapabilityRegistry;
    /** Run this capability instead of routing the message (a stage of a step-by-step session). */
    capability?: ICapability;
    models: StoryModels;
    environment: StoryEnvironment;
    /** The game's world lore block (Game Admin → World Lore); every capability writes inside this canon. */
    lore?: string;
    debug?: IScopedDebugRecorderFactory;
  }>,
): Agent<StoryRequest, StoryAnswer> {
  return new Agent({
    id: "story-agent",
    requestContract: new StoryRequestContract(),
    workflow: new StoryWorkflow(options.registry, options.models, options.environment, options.capability ?? null, options.lore ?? ""),
    runtime: new AgentRuntimeFactory({
      gateway: options.models.main.gateway,
      profile: options.models.main.profile,
      // A story: about 15 setup and writing turns, a critique, a rewrite of the weak scenes, a second critique and a save.
      maxTurns: 60,
      timeoutMs: 30 * 60_000,
      modelTimeoutMs: 240_000,
      limits: { modelCalls: 60, toolCalls: 70 },
      // Later model turns a tool's output stays in full before a short note replaces it. The guide and the editor's notes
      // are needed while writing and rewriting; the story list and a draft view are read once and then refreshed.
      observationRetention: { craft_guide: 40, critique: 20, load_story: 20, show_draft: 4, list_stories: 2 },
      ...(options.debug ? { debug: options.debug } : {}),
    }),
  });
}
