// Where the story stands in the game world, chosen on the new-story page (or stored on a saved story).
// The world's math decides the cell (biome, danger); the writer uses it as the stage and the atmosphere.
// Story Studio only places the story on cells that match (world_core_service: settingMismatch), so the text
// must never contradict it. Same shape as StorySetting in @game/contracts.

export const BIOMES = ["plains", "forest", "mountains", "desert", "swamp", "coast"] as const;
export type Biome = (typeof BIOMES)[number];
export const QUEST_KINDS = ["escort", "anomaly", "faction_clash"] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];
export const DANGER_MAX = 10;

export type StorySetting = Readonly<{ biomes: readonly Biome[]; dangerMin: number; dangerMax: number; questKind: QuestKind | null }>;
export const ANY_SETTING: StorySetting = { biomes: [], dangerMin: 0, dangerMax: DANGER_MAX, questKind: null };

const BIOME_LOOK: Record<Biome, string> = {
  plains: "plains: open grassland, wind, wide skies, farmsteads and roads, nowhere to hide",
  forest: "forest: old trees, shade, moss and undergrowth, sounds without sources, paths that close behind you",
  mountains: "mountains: rock, thin cold air, cliffs, passes and mines, echoes, weather that turns fast",
  desert: "desert: sand and stone, heat by day and cold by night, thirst, ruins half buried, mirages",
  swamp: "swamp: black water, reeds, mist, rot and insects, ground that gives way, lights over the water",
  coast: "coast: shore and cliffs, salt wind, tides, wrecks, fishing villages, what the sea brings in",
};

const QUEST_LOOK: Record<QuestKind, string> = {
  escort: "escort: someone or something must be brought safely through dangerous land",
  anomaly: "anomaly: the world itself is wrong here (chaos, a rift, an unnatural event) and must be faced",
  faction_clash: "faction clash: a contested border where two peoples or factions hold almost equal power",
};

const clamp = (v: unknown, fallback: number) => (typeof v === "number" && Number.isInteger(v) ? Math.min(DANGER_MAX, Math.max(0, v)) : fallback);

/** Lenient: anything unknown or missing means "any". */
export function parseSetting(raw: unknown): StorySetting {
  if (!raw || typeof raw !== "object") return ANY_SETTING;
  const s = raw as Record<string, unknown>;
  const biomes = Array.isArray(s.biomes) ? [...new Set(s.biomes.filter((b): b is Biome => BIOMES.includes(b as Biome)))] : [];
  let dangerMin = clamp(s.dangerMin, 0);
  let dangerMax = clamp(s.dangerMax, DANGER_MAX);
  if (dangerMin > dangerMax) [dangerMin, dangerMax] = [dangerMax, dangerMin];
  const questKind = QUEST_KINDS.includes(s.questKind as QuestKind) ? (s.questKind as QuestKind) : null;
  return { biomes, dangerMin, dangerMax, questKind };
}

export const isAnySetting = (s: StorySetting): boolean => !s.biomes.length && s.dangerMin === 0 && s.dangerMax === DANGER_MAX && !s.questKind;

function dangerLook(min: number, max: number): string {
  if (max === 0) return "a safe oasis (a town, sanctuary or outpost): no open violence, the danger is social, hidden or coming";
  if (max <= 3) return "the near wilderness: real but modest dangers (bandits, wild beasts, bad weather), help is within reach";
  if (min >= 7) return "no man's land far from any oasis: the deadliest places, rare treasures, nobody comes to help";
  if (min >= 4) return "deep wilderness: serious threats, few travellers, every mistake costs";
  return "from near the settlements out into the wilderness: the threat should match how far the scenes are from safety";
}

/** The lines added to every stage's instructions. */
export function settingBrief(setting: StorySetting): string {
  if (isAnySetting(setting)) {
    return "Where it stands: the author left the place open. Do not tie the story to one specific landscape (no named biome, no sea or desert the plot depends on): it may be placed on any cell of the world.";
  }
  const lines = ["Where it stands (the game places this story ONLY on map cells that match; the text must never contradict it):"];
  lines.push(
    setting.biomes.length
      ? `- Landscape: ${setting.biomes.map((b) => BIOME_LOOK[b]).join("; or ")}.${setting.biomes.length > 1 ? " Write so the scenes fit every one of these landscapes." : " Make this landscape felt in every scene (sounds, smells, ground, weather)."} Never move the story to a landscape not listed.`
      : "- Landscape: any. Do not tie the story to one landscape.",
  );
  lines.push(`- Danger ${setting.dangerMin === setting.dangerMax ? setting.dangerMin : `${setting.dangerMin}-${setting.dangerMax}`} on a 0-10 scale: ${dangerLook(setting.dangerMin, setting.dangerMax)}.`);
  if (setting.questKind) lines.push(`- The tension: ${QUEST_LOOK[setting.questKind]}.`);
  return lines.join("\n");
}
