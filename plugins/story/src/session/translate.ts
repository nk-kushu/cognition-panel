// Translating a finished story: which texts go to the translator, and how the answer becomes the `translations` Story
// Studio stores. Keys, prices, flags and offsets are never translated: a translation only carries the player-facing texts,
// matched to the original by position (that is how Story Studio reads it).
import { endingOf, type StoryDraft } from "../StoryDraft";

export type Locale = "en" | "bg";
export const LOCALES: readonly Locale[] = ["en", "bg"];
export const LANGUAGE_NAME: Record<Locale, string> = { en: "English", bg: "Bulgarian" };
export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);
export const otherLocale = (l: Locale): Locale => (l === "en" ? "bg" : "en");

export type DraftTranslation = {
  title: string;
  theme: string;
  chapters: {
    title: string;
    narrative: string;
    objectives: { description: string }[];
    objects: { name: string }[];
    choices: { key: string; label: string; chronicle: string; ending?: string }[];
  }[];
};

type Loaded = { objectives?: { description?: string }[]; environment?: { name?: string }[] };

/** Every player-facing text of the story, in one fixed order. `buildTranslation` reads the answer in the same order. */
export function sourceTexts(draft: StoryDraft): string[] {
  const out = [draft.title, draft.theme];
  for (const s of draft.scenes) {
    const rest = s.rest as Loaded;
    out.push(s.title, s.narrative);
    for (const o of rest.objectives ?? []) out.push(o.description ?? "");
    for (const o of rest.environment ?? []) out.push(o.name ?? "");
    for (const c of s.choices) {
      out.push(c.label, c.chronicle);
      if (endingOf(c)) out.push(endingOf(c));
    }
  }
  return out;
}

/** The translated texts (same order and count as `sourceTexts`) as the structure Story Studio stores. */
export function buildTranslation(draft: StoryDraft, texts: readonly string[]): DraftTranslation {
  const expected = sourceTexts(draft).length;
  if (texts.length !== expected) throw new Error(`expected ${expected} translated texts, got ${texts.length}`);
  let i = 0;
  const next = () => texts[i++] as string;
  const title = next();
  const theme = next();
  return {
    title,
    theme,
    chapters: draft.scenes.map((s) => {
      const rest = s.rest as Loaded;
      return {
        title: next(),
        narrative: next(),
        objectives: (rest.objectives ?? []).map(() => ({ description: next() })),
        objects: (rest.environment ?? []).map(() => ({ name: next() })),
        choices: s.choices.map((c) => ({ key: c.key, label: next(), chronicle: next(), ...(endingOf(c) ? { ending: next() } : {}) })),
      };
    }),
  };
}
