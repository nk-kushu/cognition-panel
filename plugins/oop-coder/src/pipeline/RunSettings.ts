import { ConfigurationError } from "../errors";

export type RunMode = "design" | "build";

/** The limits of one run. Every loop in the pipeline is bounded by one of these. */
export type RunSettings = Readonly<{
  mode: RunMode;
  /** Largest design the architect may return. */
  maxComponents: number;
  /** Test-and-fix rounds after the first test run. */
  maxFixRounds: number;
  /** A class that still fails after this many light-model fixes goes to the strong model. */
  arbiterAfter: number;
  /** Model calls and test processes that run at the same time. */
  parallelism: number;
  /** Explicit language ("typescript" or "python"); otherwise the project decides. */
  language: string | undefined;
}>;

export const DEFAULT_SETTINGS: Omit<RunSettings, "mode"> = {
  maxComponents: 8,
  maxFixRounds: 4,
  arbiterAfter: 2,
  parallelism: 3,
  language: undefined,
};

const RANGES: Readonly<Record<"maxComponents" | "maxFixRounds" | "arbiterAfter" | "parallelism", readonly [number, number]>> = {
  maxComponents: [1, 16],
  maxFixRounds: [0, 8],
  arbiterAfter: [0, 8],
  parallelism: [1, 6],
};

/** Reads `configuration.settings` and refuses values outside the safe ranges. */
export class RunSettingsResolver {
  resolve(mode: RunMode, configured: unknown): RunSettings {
    if (configured !== undefined && (typeof configured !== "object" || configured === null || Array.isArray(configured)))
      throw new ConfigurationError("configuration.settings must be an object.");
    const given = (configured ?? {}) as Record<string, unknown>;
    const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS, mode };
    for (const [key, [min, max]] of Object.entries(RANGES)) {
      if (given[key] === undefined) continue;
      const value = given[key];
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
        throw new ConfigurationError(`settings.${key} must be an integer from ${min} to ${max}.`);
      settings[key] = value;
    }
    if (given.language !== undefined) {
      if (typeof given.language !== "string") throw new ConfigurationError("settings.language must be a string.");
      settings.language = given.language;
    }
    return settings as RunSettings;
  }
}
