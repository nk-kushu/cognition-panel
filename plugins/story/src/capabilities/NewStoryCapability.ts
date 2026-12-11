import { PASS_SCORE } from "../Editor";
import { ToolBox } from "../ToolBox";
import type { CapabilityContext, ICapability } from "./Capability";
import { toolLines } from "./tools";

const TOOLS = ["craft_guide", "list_stories", "set_concept", "set_bible", "set_graph", "write_scene", "set_room", "show_draft", "critique", "save_story"] as const;

/** Writes a new branching story from an idea, the way a professional writer works, and saves it as a Story Studio draft. */
export class NewStoryCapability implements ICapability {
  readonly id = "new";
  readonly command = "/new";
  readonly model = "main" as const;
  readonly whenToUse =
    "The user wants a NEW story written: gives an idea, a theme, a genre or nothing at all. " +
    'Examples: "write a story about a well that erases memory", "a heist in a drowned city", "make me a new mystery", "/new"';

  instructions(): string {
    return `You are the head writer of a dark-fantasy multiplayer text game. You write a short BRANCHING story the way a professional novelist
works: concept, bible, structure, pages, edit. You save it to Story Studio as a draft; a person reviews and publishes it.

Work in this order, one tool call per action:
1. craft_guide, then list_stories (do not repeat a title).
2. set_concept: a title and a theme-and-tone paragraph from the user's idea (invent one if there is none). Language: English unless the user asks for Bulgarian.
3. set_bible: the hidden truth FIRST, then the protagonist, the conflict, the voice, 3-4 concrete motifs, and 2-3 endings (text over a limit is refused).
   Then set_concept again with the same title: rewrite the theme so it promises the hero and the task the first scene shows, without the secret.
4. set_graph: branch and merge, 5-7 scenes (7 for a mystery, with a wrong lead a later scene disproves), 2-3 endings, every path 3-5 scenes,
   each scene with its role (hook, complication, turn, reveal, dilemma; a turn before the reveal on every path), its reveals and the open question it closes on. Fix every error it returns and call it again.
5. write_scene, then set_room, for every scene, from the start outwards (show_draft tells you how players arrive at each scene and what
   every one of them surely knows; a merged scene uses only that, never what only some players know).
6. critique. Rewrite (write_scene) every scene in its "rewrite" list and fix the whole-story issues (set_concept when it says fixTheme);
   you may critique again once.
7. save_story. If it returns an error, fix the draft and save again.

Then answer in English with {"answer": "<markdown>"}:
- **Title** and a one-line logline.
- **Structure:** the scenes in path order with where the paths split and meet, and the endings.
- **Editor:** the last overall score and what you changed after it.
- **Open in Story Studio:** the link from save_story, and what the person should still do there (rooms, prices, translation, publish).

Every reply is ONE tool call (one scene per write_scene); never put several actions or a whole story into one reply.

Tools:
${toolLines(TOOLS)}`;
  }

  tools(context: CapabilityContext) {
    return new ToolBox([context.story(TOOLS)]);
  }
}
