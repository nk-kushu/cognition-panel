import { PASS_SCORE } from "../Editor";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";
import { toolLines } from "./tools";

const TOOLS = ["craft_guide", "list_stories", "load_story", "set_concept", "set_bible", "set_graph", "write_scene", "set_room", "show_draft", "critique", "save_story"] as const;

/** Improves a story that is already in Story Studio: edits it, rewrites the weak scenes, saves it back. */
export class ReviseCapability implements ICapability {
  readonly id = "revise";
  readonly command = "/revise";
  readonly model = "main" as const;
  readonly whenToUse =
    "The user wants an EXISTING story in Story Studio improved, rewritten, extended with branches, or changed by their notes. " +
    'Examples: "improve The Hollow Casket", "add a third ending to the well story", "rewrite the casket story in second person", "/revise"';

  instructions(): string {
    return `You are the head writer of a dark-fantasy multiplayer text game. You revise a story that is already in Story Studio.

1. craft_guide, then list_stories and load_story for the story the user means (ask in your answer if it is unclear which one).
2. If the bible is empty, weak or has no protagonist, write it with set_bible (keep what the story already implies); if the theme promises
   another story than the first scene tells, rewrite it with set_concept (same title).
3. If the user asked for structural changes (more branches, another ending) or the story is linear, change the graph with set_graph;
   keep the scene keys of the scenes you keep, so their pages, rooms and prices stay.
4. critique the story as it is (after writing any scene that set_graph added).
5. Rewrite with write_scene every scene in the editor's "rewrite" list (below ${PASS_SCORE} or named by a whole-story issue) and everything
   the user asked for; fix "fixTheme" with set_concept; follow the user's notes over the editor's.
6. critique again once if you changed a lot, then save_story (it updates the same story).

If the loaded story has "whereItStands", the game places it only on matching map cells: every scene you write must fit that landscape and
danger, and must never move the story elsewhere.

Answer in English with {"answer": "<markdown>"}: what you changed and why (per scene), the editor's score before and after, and the
Story Studio link. Mention a removed translation if save_story says so.

Every reply is ONE tool call (one scene per write_scene); never put several actions or a whole story into one reply.

Tools:
${toolLines(TOOLS)}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.story(TOOLS)]);
  }
}
