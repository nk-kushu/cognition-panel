import type { StudioClient } from "./StudioClient";

/**
 * The game's global story (Game Admin → World Lore): the world bible and the current season, as the block
 * the game puts in front of its own prompts. Every story written here follows the same canon as the cells.
 *
 * Read once per run. A Story Studio without the lore (an older game) or a failed read gives "": the story is
 * still written, only without the canon, and the progress line says so.
 */
export async function loadWorldLore(studio: Pick<StudioClient, "get">, progress: (message: string) => void): Promise<string> {
  try {
    const view = await studio.get<{ rendered?: unknown }>("/world-lore");
    const lore = typeof view?.rendered === "string" ? view.rendered.trim() : "";
    progress(lore ? "World lore loaded" : "World lore is off: writing without it");
    return lore;
  } catch (error) {
    progress(`World lore unavailable (${error instanceof Error ? error.message : String(error)}): writing without it`);
    return "";
  }
}

/** The lore first (the same for every call, so the prompt cache stays warm), then the instructions. */
export function withWorldLore(lore: string, instructions: string): string {
  return lore.trim() ? `${lore.trim()}\n\n${instructions}` : instructions;
}
