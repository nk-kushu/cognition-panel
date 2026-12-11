import { STORY_TOOL_DESCRIPTIONS, type StoryToolId } from "../StoryTools";

/** The tool lines for a capability's instructions. */
export const toolLines = (ids: readonly StoryToolId[]) => ids.map((id) => STORY_TOOL_DESCRIPTIONS[id]).join("\n");
