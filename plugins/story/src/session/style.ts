// What kind of story the author wants, chosen on the new-story page before the first message. It goes into the
// instructions of every stage, so the agent writes a mystery like a mystery and a tragedy like a tragedy.
import { ANY_SETTING, parseSetting, settingBrief, type StorySetting } from "./setting";

export const KIND_IDS = ["mystery", "horror", "tragedy", "journey", "survival", "dilemma", "heist"] as const;
export type KindId = (typeof KIND_IDS)[number];
export const TONES = ["dark", "mixed", "hopeful"] as const;
export type Tone = (typeof TONES)[number];
export const ENDINGS = ["price", "ambiguous", "bittersweet"] as const;
export type EndingKind = (typeof ENDINGS)[number];

export type StoryStyle = Readonly<{ kinds: readonly KindId[]; tone: Tone; scenes: 5 | 7; ending: EndingKind; setting: StorySetting }>;
export const DEFAULT_STYLE: StoryStyle = { kinds: [], tone: "dark", scenes: 5, ending: "price", setting: ANY_SETTING };

/** The craft rules of each type: what drives it, what shape its graph takes, what to avoid. */
export const KINDS: Record<KindId, { label: string; rules: string }> = {
  mystery: {
    label: "Mystery",
    rules: "A question the player wants answered. Plant clues in the early scenes that only make sense after the reveal; every path must hold at least one fair clue. At least one wrong lead (a wrong suspect, a natural cause, a lie someone tells) that looks right at first and that a later scene disproves. Reveal the truth in pieces: no scene gives it whole before the last scene ahead of an ending. Branches are different lines of inquiry that meet at the reveal. The culprit or truth must be something the player could have guessed. Seven scenes, so there is room to be wrong. Avoid: the butler did it, amnesia, a last-minute stranger.",
  },
  horror: {
    label: "Horror",
    rules: "Dread over gore: show the effect, delay the cause. One rule of the threat that the player learns and then sees broken. Escalate in small, specific wrongnesses (a sound, a wrong detail) before the big one. Choices trade safety for knowledge. Avoid: jump-scare lists, monsters explained in full, 'it was all a dream'.",
  },
  tragedy: {
    label: "Tragedy",
    rules: "A good person with a flaw or a loyalty that the story tests until it costs them. The ending is earned by the choices, never by bad luck: the player should feel they could have chosen otherwise and understand why they did not. Each branch shows the same fall from a different side. Avoid: villains who explain themselves, cruelty without cause.",
  },
  journey: {
    label: "Journey",
    rules: "A place to reach and something that changes on the way. Each scene is a different place with its own rule or cost; the travellers are changed by what they carry or leave behind. Branches are different routes with different prices, not different lengths. Avoid: random encounters that change nothing.",
  },
  survival: {
    label: "Survival",
    rules: "A scarce resource (time, warmth, water, trust) that every choice spends. Show the clock. Choices are who or what to give up. Pressure rises scene by scene; relief is brief and has a bill. Avoid: rescue out of nowhere, resources that never run out.",
  },
  dilemma: {
    label: "Moral dilemma",
    rules: "Two good things that cannot both be saved. Make both sides concrete with a face and a name. No option is plainly right and no option is free; the closing scene shows what the choice cost somebody. Avoid: a villain on one side, a 'best' ending.",
  },
  heist: {
    label: "Heist",
    rules: "A plan, a team with different skills, and the moment the plan breaks. Early scenes prepare something the player will use later (a key, a guard's habit); mid scenes improvise; the reveal shows what was really being stolen. Choices pick who does what. Avoid: a twist that makes the preparation pointless.",
  },
};

const TONE_RULE: Record<Tone, string> = {
  dark: "Tone: dark. Grim and quiet, hope is rare and costs something.",
  mixed: "Tone: mixed. Light and dark side by side; humour or tenderness makes the dark parts hit harder.",
  hopeful: "Tone: hopeful. Hardship is real, but people matter to each other and effort can change things.",
};

const ENDING_RULE: Record<EndingKind, string> = {
  price: "Endings: every ending is a different price paid for a different value. No ending is the 'good' one.",
  ambiguous: "Endings: leave the last question open. The ending shows an act and its first consequence, never the verdict.",
  bittersweet: "Endings: each ending gives something real and takes something real; the reader should smile and ache in the same breath.",
};

/** Reads the style Story Studio sends; anything else falls back to the defaults. */
export function parseStyle(raw: unknown): StoryStyle {
  if (!raw || typeof raw !== "object") return DEFAULT_STYLE;
  const s = raw as Record<string, unknown>;
  const kinds = Array.isArray(s.kinds) ? [...new Set(s.kinds.filter((k): k is KindId => KIND_IDS.includes(k as KindId)))].slice(0, 2) : [];
  return {
    kinds,
    tone: TONES.includes(s.tone as Tone) ? (s.tone as Tone) : DEFAULT_STYLE.tone,
    // A mystery needs room for a wrong lead before the reveal: always seven scenes.
    scenes: s.scenes === 7 || kinds.includes("mystery") ? 7 : 5,
    ending: ENDINGS.includes(s.ending as EndingKind) ? (s.ending as EndingKind) : DEFAULT_STYLE.ending,
    setting: parseSetting(s.setting),
  };
}

/** The lines added to every stage's instructions. */
export function styleBrief(style: StoryStyle): string {
  const kinds = style.kinds.length
    ? style.kinds.map((k) => `Type: ${KINDS[k].label}. ${KINDS[k].rules}`).join("\n") + (style.kinds.length > 1 ? "\nBlend the two types: one drives the plot, the other colours it." : "")
    : "Type: the author left it open; choose what fits the idea.";
  return [`The author's wishes for this story:`, kinds, TONE_RULE[style.tone], `Length: exactly ${style.scenes} scenes.`, ENDING_RULE[style.ending], settingBrief(style.setting)].join("\n");
}
