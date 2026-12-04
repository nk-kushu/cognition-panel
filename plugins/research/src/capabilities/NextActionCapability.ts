import { RESEARCH_TOOL_DESCRIPTIONS } from "../ResearchTools";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";

const TOOLS = ["next_action_brief", "save_next_action"] as const;

/**
 * Writes the app's next-action report for the research loop. cognition gives the instructions and the material
 * (next_action_brief) and checks and saves the result (save_next_action); the model only writes the JSON.
 */
export class NextActionCapability implements ICapability {
  readonly id = "next-action";
  readonly command = "/next-action";
  readonly model = "main" as const;
  readonly whenToUse =
    'The loop asks for the next-action report: the biggest blind spot and 1–5 tasks (Google search, AI prompt, source to upload). Examples: "/next-action", "write the next-action report", "what is missing? save it as a report"';

  instructions(): string {
    return `You write the next-action report of a product idea for the cognition platform.

1. Call next_action_brief.
   - If it answers {"final":{…}}, no report is needed: do not call save_next_action. Finish with an answer that says why (the questions to clarify the idea, or that nothing is missing).
2. Follow brief.systemPrompt as your rules and brief.prompt as your material. Write ONE JSON object that matches brief.outputSchema exactly.
3. Call save_next_action with {"result": <that object>}.
   - If it answers with an error, fix exactly what it names and call save_next_action again (at most 3 saves). Never invent facts to pass the check.
4. Finish with {"answer": "<markdown>"} in English: one or two lines on what you saved.

Tools (one call per action):
${TOOLS.map((id) => RESEARCH_TOOL_DESCRIPTIONS[id]).join("\n")}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.research(TOOLS)]);
  }
}
