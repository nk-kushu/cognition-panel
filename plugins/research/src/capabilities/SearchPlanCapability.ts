import { RESEARCH_TOOL_DESCRIPTIONS } from "../ResearchTools";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";

const TOOLS = ["search_plan_brief", "save_search_plan"] as const;

/**
 * Writes the app's search plan for the research loop. cognition gives the instructions and the material
 * (search_plan_brief) and checks and saves the result (save_search_plan); the model only writes the JSON.
 */
export class SearchPlanCapability implements ICapability {
  readonly id = "search-plan";
  readonly command = "/search-plan";
  readonly model = "main" as const;
  readonly whenToUse =
    'The loop asks for a new search plan: exact Google searches and AI prompts per research section, written from the idea. Examples: "/search-plan", "write the search plan", "rewrite the search plan"';

  instructions(): string {
    return `You write the search plan of a product idea for the cognition platform.

1. Call search_plan_brief.
   - If it refuses because the idea is unclear, finish at once with an answer that repeats what is missing and asks the user to describe the idea in the Idea tab.
2. Follow brief.systemPrompt as your rules and brief.prompt as your material. Write ONE JSON object that matches brief.outputSchema exactly.
3. Call save_search_plan with {"result": <that object>}.
   - If it answers with an error, fix exactly what it names and call save_search_plan again (at most 3 saves). Never invent facts to pass the check.
4. Finish with {"answer": "<markdown>"} in English: one or two lines on what you saved.

Tools (one call per action):
${TOOLS.map((id) => RESEARCH_TOOL_DESCRIPTIONS[id]).join("\n")}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.research(TOOLS)]);
  }
}
