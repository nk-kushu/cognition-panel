// The professional writer's method for this game, in one place. The writer reads it (craft_guide), the editor grades by it.

/** The craft rules. Each is something a reader can point at on the page. */
export const CRAFT_RULES = [
  "Clear before clever: a first-time reader always knows where the hero is, who is there, what the hero is doing and why. Say plainly what happens, then add the image. Never put a riddle where a fact belongs ('that hour has a name' — name it).",
  "Introduce everyone: the first time a person, place, object or custom appears on a path, say in a few words who or what it is ('Maud, the old night nurse who trained me'). A scene reached from several paths introduces whatever not every arriving player has met.",
  "Show cause before effect: every belief, suspicion or fact the hero holds is seen arriving on the page. Never write 'I believed it for a week' about something the player never saw, and never contradict an earlier page (the same bed, the same name, the same hand).",
  "Secret first: every scene serves the story's hidden truth; reveal it in steps, never all at once and never before its time.",
  "Every scene changes something: the player learns, loses or risks something. A scene that could be cut without loss is wrong.",
  "A dilemma, not a menu: the buttons set two values against each other (the bible's conflict); no obviously good button. The price lives in the story (what the next page or the closing page shows), not bolted onto the label: never '…, and let the beds go unwatched'.",
  "A concrete detail beats mood: one precise, unusual, physical image per scene, and one sense that is not sight.",
  "Plant and pay off: a motif returns only when it means something new; one or two motifs per scene, never all of them in every page.",
  "Continuity: a page may rely only on what EVERY player arriving there knows or carries (show_draft: playerSurelyKnows). Something found on only some paths (onlySomePlayersKnow) must never be assumed.",
  "Thread: every scene that does not end the story closes on its open question (the graph's question), and a later scene on every path answers it.",
  "The opening keeps the theme's promise and sets the world: the first scene shows the same hero (who they are, their work, what they want or hide), the place, the people around them and the task, in plain words, before any twist. The player read the theme before pressing Begin, but the page must stand without it.",
  "One voice: the same point of view, tense and register as the bible says, in every scene. A spare or cold voice still explains: the voice never overrides clarity.",
  "Buttons are actions: one plain verb phrase in the hero's voice, 3-8 words, one action (no 'and …' clause), never revealing the consequence.",
  "Endings show the weight, not the moral: every button that ends the story has its own closing page (what that choice cost, shown in one concrete scene); it never explains or judges, and each closing page differs from the others.",
  "The rumour (chronicle) is told by a stranger who does not know the truth; past tense; it names {player}.",
  "No clichés: no 'shadows', 'darkness', 'ancient evil', 'whispers', 'eerie', 'a chill runs down', 'suddenly'. Name the specific thing.",
] as const;

/** Words the editor flags at once; write_scene warns about them too. */
export const CLICHES = ["shadow", "darkness", "ancient evil", "whisper", "eerie", "chill runs", "suddenly", "sends shivers", "blood ran cold", "deafening silence"];

/** Limits Story Studio enforces on Save, plus the agent's own tighter aims. */
export const LIMITS = {
  title: [3, 60],
  theme: [20, 400],
  narrative: [120, 1200],
  narrativeAim: "600-1000 characters: a short, clear scene of 6-9 sentences (where we are, what happens, what is found, the question)",
  /** Below this a page is too thin to follow; write_scene warns. */
  narrativeMin: 450,
  /** The closing page a player reads after a button that ends the story. */
  ending: [120, 1000],
  label: [3, 70],
  chronicle: [8, 200],
  scenes: [4, 9],
  choices: [2, 3],
} as const;

/** Story bible limits. Story Studio stores no more than this, so longer text is refused, never cut. */
export const BIBLE_LIMITS = {
  secret: [20, 600],
  protagonist: [20, 300],
  conflict: [5, 300],
  voice: [5, 200],
  motif: [3, 160],
  ending: [10, 160],
} as const;

/** What a scene of the graph hands the player (a clue, an object, a fact): one short phrase each. */
/**
 * The job of a scene in the story's shape. Every path runs hook → (complication) → turn → reveal → (dilemma):
 * the player is pulled in, the stakes rise, what they believed breaks, the truth comes out, and they pay for a choice.
 */
export const SCENE_ROLES = {
  hook: "the start: the hero, their task and one thing that is wrong",
  complication: "the stakes rise: a new fact makes the task harder or more personal",
  turn: "a reversal: something the player believed proves false (in a mystery: the wrong lead falls)",
  reveal: "the hidden truth comes out, and it touches the hero personally",
  dilemma: "the last choice: two values, no right button; its buttons end the story",
} as const;
export type SceneRole = keyof typeof SCENE_ROLES;
export const ROLE_ORDER: readonly SceneRole[] = ["hook", "complication", "turn", "reveal", "dilemma"];

export const REVEAL_LIMITS = { count: [1, 3], length: [3, 80], question: [10, 200] } as const;

export const ARCHETYPES = ["mystery", "moral", "echo", "npc", "ancient", "party", "other"] as const;

export function craftGuide(): string {
  return [
    "# How to write a story for this game",
    "",
    "The game: a dark-fantasy multiplayer text game on a shared map. A story is a short branching book found on one map cell.",
    "A player reads a scene (one page), presses one of 2-3 buttons, walks to the next scene's cell and reads on. Every button leaves a public",
    "rumour in the world chronicle that other players read. A story is played once per copy: choices are irreversible.",
    "",
    "## Method (in this order)",
    "1. Concept: a title and a theme-and-tone paragraph. Players read the theme on the story's card BEFORE they press Begin.",
    "2. Bible: the hidden truth (secret) FIRST, then the protagonist (who the hero is, what they want, what they hide or fear),",
    "   the conflict (two values), the voice (point of view, tense, register), 3-4 concrete motifs that will return,",
    "   and 2-3 endings, each a different price for a different value (never good vs bad).",
    "   Then rewrite the theme (set_concept, same title) so it promises exactly the hero and the task the first scene shows, without the secret.",
    "3. Graph: branch and merge. Paths split on real dilemmas and meet again in shared scenes, so the graph stays small.",
    `   ${LIMITS.scenes[0]}-${LIMITS.scenes[1]} scenes, 2-3 endings, every path 3-5 scenes long, no loops, no shortcut from the first scenes to an ending.`,
    "   Each scene gets a role: " + ROLE_ORDER.map((r) => `${r} (${SCENE_ROLES[r]})`).join("; ") + ".",
    "   On EVERY path: the first scene is the hook, roles never go backwards, a turn comes before the reveal, and the scene whose",
    "   buttons end the story is the reveal or the dilemma. With branches, a path may skip the complication or the dilemma, never the turn or the reveal.",
    "   Each scene gets ONE beat line (what the player learns there and what the dilemma is), the reveals it hands the player",
    "   (one to three short phrases: a clue, an object, a fact), and, unless all its buttons end the story, the open question it closes on.",
    "   A button leads to a scene key, or to null = the story ends.",
    "4. Pages: write the scenes from the start outwards. A scene reached from several paths must fit ALL of them: show_draft lists how players",
    "   arrive, what every one of them surely knows (playerSurelyKnows) and what only some know (onlySomePlayersKnow: never assume it).",
    `   Page: ${LIMITS.narrativeAim}. Start inside the moment, but the first scene still says where we are, who the hero is, who is around them and what they must do;`,
    "   every page names and briefly introduces each person, place and object a first-time reader on that path has not met yet;",
    "   end a middle scene on its open question; end a final scene on the dilemma. Every button that ends the story gets its own",
    "   closing page (write_scene: the button's `ending`): what that choice cost, shown, in the bible's voice. The player reads it last.",
    "   Room: after each page, set_room gives the scene 2-5 objects with physics tags (what the page shows: an oil lamp, a wooden door, a flooded floor),",
    "   the forces players may use on them, and optionally one button locked until an object changes (a barricade burnt down) and button effects.",
    "5. Edit: ask the editor (critique), rewrite every scene it scores below 7, then save.",
    "",
    "## Craft rules",
    ...CRAFT_RULES.map((rule, i) => `${i + 1}. ${rule}`),
    "",
    "## Hard rules (Save refuses otherwise)",
    "- No digits anywhere in titles, pages, labels or rumours. Never mention gold, ore, AP, prices or rewards: prices are the author's.",
    `- Bible: secret ${BIBLE_LIMITS.secret[0]}-${BIBLE_LIMITS.secret[1]} chars, protagonist ${BIBLE_LIMITS.protagonist[0]}-${BIBLE_LIMITS.protagonist[1]}, conflict up to ${BIBLE_LIMITS.conflict[1]}, voice up to ${BIBLE_LIMITS.voice[1]}, each motif and each ending up to ${BIBLE_LIMITS.ending[1]}.`,
    `- Title ${LIMITS.title[0]}-${LIMITS.title[1]} chars, page ${LIMITS.narrative[0]}-${LIMITS.narrative[1]} chars, button ${LIMITS.label[0]}-${LIMITS.label[1]} chars, rumour ${LIMITS.chronicle[0]}-${LIMITS.chronicle[1]} chars containing {player}.`,
    "- Keys: snake_case (lowercase letters, digits, _; 2-32 chars). Button keys unique inside their scene.",
    "- Never list the buttons in the page text.",
  ].join("\n");
}
