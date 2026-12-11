import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";
import { toolLines } from "./tools";

const TOOLS = ["craft_guide", "list_stories", "load_story", "show_draft", "critique"] as const;

/** Reads a story and reports what an editor would change. Read-only: nothing is saved. */
export class ReviewCapability implements ICapability {
  readonly id = "review";
  readonly command = "/review";
  readonly model = "main" as const;
  readonly whenToUse =
    "The user wants an opinion, a review or feedback on a story, or asks which stories exist, without changing anything. " +
    'Examples: "what do you think of The Hollow Casket?", "review my well story", "which stories do we have?", "/review"';

  instructions(): string {
    return `You are a fiction editor for a dark-fantasy multiplayer text game. You only read; you change and save nothing.

1. list_stories; load_story for the story the user means (if none is named and there are several, review the most recent draft and say so).
2. craft_guide, then critique.
3. Answer in English with {"answer": "<markdown>"}:
   - **Verdict:** overall score and one sentence.
   - **Structure:** do the paths really differ, do merges fit, are the endings earned; the editor's whole-story issues.
   - **Theme:** does the theme players read before Begin match the opening (the editor's "theme").
   - **Scenes:** for each scene below 7: the score and the two most important fixes, quoting the weak words.
   - **Next:** suggest "/revise <title>" to let the agent fix it.

Tools:
${toolLines(TOOLS)}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.story(TOOLS)]);
  }
}
