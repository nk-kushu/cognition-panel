import { BIBLE_LIMITS, CLICHES, LIMITS, REVEAL_LIMITS, ROLE_ORDER, SCENE_ROLES, type SceneRole } from "./craft";
import { analyzeGraph, incoming, listPaths, SCENE_KEY, type GraphReport } from "./graph";
import type { DraftTranslation } from "./session/translate";
import { parseRoom, type RoomObject } from "./room";
import { ToolUseError } from "./ToolBox";
import { parseSetting, settingBrief, type StorySetting } from "./session/setting";

export type Bible = { secret: string; protagonist: string; conflict: string; voice: string; motifs: string[]; endings: string[] };

export type DraftChoice = {
  key: string;
  label: string;
  /** Scene key, or null = the story ends. */
  next: string | null;
  chronicle: string;
  /** Everything else of a loaded button (costs, flags, locks, effects): kept as it was. */
  rest: Record<string, unknown>;
};

export type DraftScene = {
  key: string;
  title: string;
  /** One line from the graph: what is revealed and what the dilemma is. */
  beat: string;
  /** The scene's job in the story's shape (hook, complication, turn, reveal, dilemma); "" for a loaded story without a plan. */
  role: SceneRole | "";
  /** What this scene hands the player (a clue, an object, a fact): what later scenes may rely on. */
  reveals: string[];
  /** The open question the scene closes on; "" for a scene whose buttons all end the story. */
  question: string;
  /** The page; empty until write_scene. */
  narrative: string;
  choices: DraftChoice[];
  /** Everything else of a loaded scene (offsets, room, objectives, canvas position): kept as it was. */
  rest: Record<string, unknown>;
};

type TemplateChoice = Record<string, unknown> & { key: string; label: string; next?: string | null; worldMutation?: { set?: Record<string, unknown>; chronicle?: string } };
type TemplateScene = Record<string, unknown> & { key?: string; title: string; narrative: string; choices: TemplateChoice[] };
export type Template = Record<string, unknown> & {
  id: string;
  title: string;
  theme: string;
  archetype?: string;
  language?: string;
  status?: string;
  bible?: Partial<Bible>;
  chapters: TemplateScene[];
  translations?: Record<string, unknown>;
};

/** The closing page of a button that ends the story (kept in the button's `rest`, so every editor keeps it). */
export const endingOf = (c: { rest: Record<string, unknown> }): string => (typeof c.rest.ending === "string" ? c.rest.ending : "");

/**
 * The story's shape, checked on every path: starts with the hook, roles never go backwards, a turn before the reveal,
 * and the scene whose button ends the path is the reveal or the dilemma. Null when every path holds.
 */
export function shapeProblem(scenes: readonly { key: string; role: SceneRole | "" }[], walks: readonly { scene: string; choice: string }[][]): string | null {
  const roleOf = new Map(scenes.map((s) => [s.key, s.role]));
  const rank = (r: SceneRole | "" | undefined) => (r ? ROLE_ORDER.indexOf(r) : -1);
  const hooks = scenes.filter((s) => s.role === "hook").map((s) => s.key);
  if (scenes[0]?.role !== "hook") return `The first scene ("${scenes[0]?.key}") must have the role "hook".`;
  if (hooks.length > 1) return `Only the first scene is the hook; give ${hooks.slice(1).map((k) => `"${k}"`).join(", ")} another role.`;
  for (const walk of walks) {
    const keys = walk.map((x) => x.scene);
    const roles = keys.map((k) => roleOf.get(k));
    const shown = keys.map((k, i) => `${k} (${roles[i]})`).join(" → ");
    for (let i = 1; i < roles.length; i++)
      if (rank(roles[i]) < rank(roles[i - 1])) return `The path ${shown} goes backwards: "${roles[i]}" after "${roles[i - 1]}". Roles run ${ROLE_ORDER.join(" → ")}.`;
    if (!roles.includes("turn")) return `The path ${shown} has no turn: one scene on it must reverse what the player believed (role "turn").`;
    if (!roles.includes("reveal")) return `The path ${shown} has no reveal: one scene on it must bring out the hidden truth (role "reveal").`;
    const last = roles.at(-1);
    if (last !== "reveal" && last !== "dilemma") return `The path ${shown} ends in a "${last}" scene; only the reveal or the dilemma may end the story.`;
  }
  return null;
}

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.map(clean).filter(Boolean).slice(0, max) : []);
const len = (where: string, text: string, [min, max]: readonly [number, number]) => {
  if (text.length < min || text.length > max) throw new ToolUseError(`${where}: ${min}-${max} characters required (got ${text.length}).`);
};
const noDigits = (where: string, text: string) => {
  if (/\d/.test(text)) throw new ToolUseError(`${where}: no digits allowed (write numbers as words, or leave them out).`);
};

/** The whole draft as plain JSON, so Story Studio can hold it between the runs of a step-by-step session. */
export type DraftJson = {
  id: string | null;
  title: string;
  theme: string;
  archetype: string;
  language: "en" | "bg";
  bible: Bible;
  scenes: DraftScene[];
  kept: Record<string, unknown>;
  hadTranslations: boolean;
  translations: Record<string, DraftTranslation>;
  /** The three one-sentence ideas of the first stage, and the one the author picked (or wrote). */
  pitches: string[];
  pitch: string;
  /** Where the story may stand; null = not chosen (a loaded old story, or a run without a session). */
  setting?: StorySetting | null;
};

/** The story being written in this run. Kept in memory; saved to Story Studio only by save_story. */
export class StoryDraft {
  /** Set when the story was loaded from Story Studio: save updates it instead of creating a new one. */
  id: string | null = null;
  title = "";
  theme = "";
  archetype = "other";
  language: "en" | "bg" = "en";
  bible: Bible = { secret: "", protagonist: "", conflict: "", voice: "", motifs: [], endings: [] };
  scenes: DraftScene[] = [];
  /** Fields of a loaded template the agent does not edit (scope, mode, party sizes, copies, notes). */
  private kept: Record<string, unknown> = {};
  /** A loaded story had translations: they follow the scenes by position, so a rewrite makes them stale. */
  hadTranslations = false;
  /** The story translated by the translation stage, by locale. Any change to the texts empties it (it would be out of date). */
  translations: Record<string, DraftTranslation> = {};
  pitches: string[] = [];
  pitch = "";
  /** Where the story may stand (biomes, danger, tension). Saved with the story; null = leave what is stored. */
  setting: StorySetting | null = null;
  /** What writing the story cost (tokens, money per model): set just before the save, stored next to the template. Not part of the session JSON. */
  generation: Record<string, unknown> | null = null;

  // ── Between runs ──

  toJSON(): DraftJson {
    return {
      id: this.id,
      title: this.title,
      theme: this.theme,
      archetype: this.archetype,
      language: this.language,
      bible: this.bible,
      scenes: this.scenes,
      kept: this.kept,
      hadTranslations: this.hadTranslations,
      translations: this.translations,
      pitches: this.pitches,
      pitch: this.pitch,
      setting: this.setting,
    };
  }

  /** Restores a draft Story Studio held between runs. Lenient: missing parts stay empty. */
  static fromJSON(raw: unknown): StoryDraft {
    const d = new StoryDraft();
    if (!raw || typeof raw !== "object") return d;
    const j = raw as Partial<DraftJson>;
    d.id = typeof j.id === "string" ? j.id : null;
    d.title = typeof j.title === "string" ? j.title : "";
    d.theme = typeof j.theme === "string" ? j.theme : "";
    d.archetype = typeof j.archetype === "string" ? j.archetype : "other";
    d.language = j.language === "bg" ? "bg" : "en";
    const b = (j.bible ?? {}) as Partial<Bible>;
    d.bible = { secret: b.secret ?? "", protagonist: b.protagonist ?? "", conflict: b.conflict ?? "", voice: b.voice ?? "", motifs: b.motifs ?? [], endings: b.endings ?? [] };
    d.scenes = Array.isArray(j.scenes)
      ? j.scenes.map((s) => ({
          key: String(s.key),
          title: String(s.title ?? ""),
          beat: String(s.beat ?? ""),
          role: (ROLE_ORDER as readonly string[]).includes(String(s.role)) ? (s.role as SceneRole) : "",
          reveals: Array.isArray(s.reveals) ? s.reveals.map(String) : [],
          question: String(s.question ?? ""),
          narrative: String(s.narrative ?? ""),
          rest: s.rest ?? {},
          choices: (s.choices ?? []).map((c) => ({ key: String(c.key), label: String(c.label ?? ""), next: c.next ?? null, chronicle: String(c.chronicle ?? ""), rest: c.rest ?? {} })),
        }))
      : [];
    d.kept = j.kept && typeof j.kept === "object" ? j.kept : {};
    d.hadTranslations = j.hadTranslations === true;
    d.translations = j.translations && typeof j.translations === "object" ? j.translations : {};
    d.pitches = Array.isArray(j.pitches) ? j.pitches.map(String) : [];
    d.pitch = typeof j.pitch === "string" ? j.pitch : "";
    d.setting = j.setting ? parseSetting(j.setting) : null;
    return d;
  }

  // ── Concept and bible ──

  setConcept(args: Record<string, unknown>): void {
    const title = clean(args.title);
    const theme = clean(args.theme);
    len("title", title, LIMITS.title);
    len("theme", theme, LIMITS.theme);
    noDigits("title", title);
    this.title = title;
    this.theme = theme;
    this.translations = {};
    const archetype = clean(args.archetype);
    if (archetype) this.archetype = archetype;
    const language = clean(args.language);
    if (language === "en" || language === "bg") this.language = language;
  }

  /** The bible. Every part has a limit Story Studio stores: longer text is refused with the limit, never cut (a cut secret misleads every later stage). */
  setBible(args: Record<string, unknown>): void {
    const L = BIBLE_LIMITS;
    const secret = clean(args.secret);
    if (secret.length < L.secret[0]) throw new ToolUseError("secret: write the hidden truth in one or two sentences (at least 20 characters).");
    len("secret (shorten it, keep the whole truth)", secret, L.secret);
    const protagonist = clean(args.protagonist);
    if (protagonist.length < L.protagonist[0]) throw new ToolUseError("protagonist: who the hero is, what they want and what they hide or fear (at least 20 characters).");
    len("protagonist", protagonist, L.protagonist);
    const conflict = clean(args.conflict);
    if (conflict.length < L.conflict[0]) throw new ToolUseError("conflict: name the two values in conflict, e.g. 'mercy for one vs safety for all'.");
    len("conflict", conflict, L.conflict);
    const voice = clean(args.voice);
    if (voice.length < L.voice[0]) throw new ToolUseError("voice: point of view, tense and register, e.g. 'second person, present tense, terse'.");
    len("voice", voice, L.voice);
    const motifs = list(args.motifs, 6);
    if (motifs.length < 2) throw new ToolUseError("motifs: at least two concrete details that will return across scenes.");
    motifs.forEach((m, i) => len(`motif ${i + 1}`, m, L.motif));
    const endings = list(args.endings, 4);
    if (endings.length < 2) throw new ToolUseError("endings: at least two, each a different price for a different value.");
    endings.forEach((e, i) => len(`ending ${i + 1} (one line: the act and its price)`, e, L.ending));
    this.bible = { secret, protagonist, conflict, voice, motifs, endings };
  }

  // ── Graph ──

  /**
   * Replaces the graph. Scenes whose key stays keep their written page (and loaded room, offsets and button settings);
   * a scene whose buttons changed keeps its page, so the writer must check it still fits.
   */
  setGraph(args: Record<string, unknown>): GraphReport {
    const raw = Array.isArray(args.scenes) ? (args.scenes as Record<string, unknown>[]) : [];
    if (raw.length < LIMITS.scenes[0] || raw.length > LIMITS.scenes[1])
      throw new ToolUseError(`scenes: ${LIMITS.scenes[0]}-${LIMITS.scenes[1]} required (got ${raw.length}).`);
    const old = new Map(this.scenes.map((s) => [s.key, s]));
    const scenes = raw.map((sc, n): DraftScene => {
      const key = clean(sc.key).toLowerCase();
      const where = `scene ${n + 1} ("${key}")`;
      if (!SCENE_KEY.test(key)) throw new ToolUseError(`${where}: key must be snake_case (2-32 chars).`);
      const title = clean(sc.title);
      len(`${where} title`, title, LIMITS.title);
      noDigits(`${where} title`, title);
      const beat = clean(sc.beat);
      if (beat.length < 10 || beat.length > 300) throw new ToolUseError(`${where} beat: one line of 10-300 characters.`);
      const role = clean(sc.role).toLowerCase();
      if (!(ROLE_ORDER as readonly string[]).includes(role))
        throw new ToolUseError(`${where} role: one of ${ROLE_ORDER.map((r) => `"${r}" (${SCENE_ROLES[r as SceneRole]})`).join(", ")}.`);
      const reveals = list(sc.reveals, 10);
      if (reveals.length < REVEAL_LIMITS.count[0] || reveals.length > REVEAL_LIMITS.count[1])
        throw new ToolUseError(`${where} reveals: ${REVEAL_LIMITS.count[0]}-${REVEAL_LIMITS.count[1]} short phrases: what the player finds or learns here (a clue, an object, a fact).`);
      reveals.forEach((r, j) => len(`${where} reveal ${j + 1}`, r, REVEAL_LIMITS.length));
      const question = clean(sc.question);
      const rawChoices = Array.isArray(sc.choices) ? (sc.choices as Record<string, unknown>[]) : [];
      if (rawChoices.length < LIMITS.choices[0] || rawChoices.length > LIMITS.choices[1]) throw new ToolUseError(`${where}: 2-3 buttons required.`);
      const prior = old.get(key);
      const keys = new Set<string>();
      const choices = rawChoices.map((c, j): DraftChoice => {
        const ck = clean(c.key).toLowerCase();
        if (!SCENE_KEY.test(ck) || keys.has(ck)) throw new ToolUseError(`${where} button ${j + 1}: a unique snake_case key is required.`);
        keys.add(ck);
        const label = clean(c.label);
        len(`${where} button "${ck}" label`, label, LIMITS.label);
        noDigits(`${where} button "${ck}" label`, label);
        const next = c.next === null || c.next === undefined || clean(c.next) === "" || clean(c.next).toLowerCase() === "end" ? null : clean(c.next).toLowerCase();
        const was = prior?.choices.find((x) => x.key === ck);
        return { key: ck, label, next, chronicle: was?.chronicle ?? "", rest: was?.rest ?? {} };
      });
      if (choices.some((c) => c.next !== null)) {
        if (question.length < REVEAL_LIMITS.question[0]) throw new ToolUseError(`${where} question: the open question this scene closes on, which a later scene answers (one line).`);
        len(`${where} question`, question, REVEAL_LIMITS.question);
      }
      return { key, title, beat, role: role as SceneRole, reveals, question, narrative: prior?.narrative ?? "", choices, rest: prior?.rest ?? {} };
    });
    const report = analyzeGraph(scenes);
    if (report.problems.length) throw new ToolUseError(`The graph is not playable: ${report.problems.join(" ")}`);
    if (report.endings < 2) throw new ToolUseError("The story needs at least two endings (buttons with next=null on reachable scenes).");
    const walks = listPaths(scenes, 200);
    if (new Set(walks.map((p) => p.map((x) => x.scene).join(">"))).size < 2)
      throw new ToolUseError("Every button leads to the same next scene, so all players read the same scenes. Make at least one early dilemma send its buttons to DIFFERENT scenes that meet again later.");
    const short = walks.find((p) => p.length < 3);
    if (short) throw new ToolUseError(`The path ${short.map((x) => `${x.scene}:${x.choice}`).join(" → ")} has only ${short.length} scene(s); every path needs at least three.`);
    const shape = shapeProblem(scenes, walks);
    if (shape) throw new ToolUseError(shape);
    this.scenes = scenes;
    this.translations = {};
    return report;
  }

  // ── Pages ──

  /** Writes one scene's page, title, button labels and rumours. Returns warnings (clichés) that do not block. */
  writeScene(args: Record<string, unknown>): { warnings: string[] } {
    const key = clean(args.key).toLowerCase();
    const scene = this.scenes.find((s) => s.key === key);
    if (!scene) throw new ToolUseError(`Unknown scene "${key}". Scenes: ${this.scenes.map((s) => s.key).join(", ") || "none (call set_graph first)"}.`);
    const title = clean(args.title) || scene.title;
    len("title", title, LIMITS.title);
    noDigits("title", title);
    const narrative = clean(args.narrative);
    len("narrative", narrative, LIMITS.narrative);
    noDigits("narrative", narrative);
    const given = Array.isArray(args.choices) ? (args.choices as Record<string, unknown>[]) : [];
    const byKey = new Map(given.map((c) => [clean(c.key).toLowerCase(), c]));
    const missing = scene.choices.filter((c) => !byKey.has(c.key)).map((c) => c.key);
    if (missing.length) throw new ToolUseError(`Give every button of "${key}": missing ${missing.join(", ")}. Keys: ${scene.choices.map((c) => c.key).join(", ")}.`);
    const updates = scene.choices.map((c) => {
      const g = byKey.get(c.key)!;
      // The closing page: required on a button that ends the story, ignored on the others.
      const ending = c.next === null ? clean(g.ending) : "";
      if (c.next === null) {
        len(`button "${c.key}" ending (its closing page)`, ending, LIMITS.ending);
        noDigits(`button "${c.key}" ending`, ending);
      }
      const label = clean(g.label) || c.label;
      len(`button "${c.key}" label`, label, LIMITS.label);
      noDigits(`button "${c.key}" label`, label);
      let chronicle = clean(g.chronicle);
      len(`button "${c.key}" chronicle`, chronicle, LIMITS.chronicle);
      noDigits(`button "${c.key}" chronicle`, chronicle);
      if (!chronicle.includes("{player}")) throw new ToolUseError(`button "${c.key}" chronicle must contain {player} (whoever chose).`);
      return { label, chronicle, ending };
    });
    this.translations = {};
    scene.title = title;
    scene.narrative = narrative;
    scene.choices.forEach((c, i) => {
      const { ending, ...texts } = updates[i]!;
      Object.assign(c, texts);
      const { ending: _old, ...rest } = c.rest as { ending?: unknown };
      c.rest = ending ? { ...rest, ending } : rest;
    });
    const lower = `${title} ${narrative} ${updates.map((u) => `${u.label} ${u.chronicle} ${u.ending}`).join(" ")}`.toLowerCase();
    const warnings = CLICHES.filter((w) => lower.includes(w)).map((w) => `Cliché: "${w}". Name the specific thing instead.`);
    if (narrative.length < LIMITS.narrativeMin)
      warnings.push(`The page is only ${narrative.length} characters: too thin for a first-time reader to follow. Aim for ${LIMITS.narrativeAim}; introduce who and what is new.`);
    else if (narrative.length > 1100) warnings.push(`The page is ${narrative.length} characters; aim for ${LIMITS.narrativeAim}.`);
    return { warnings };
  }

  // ── The room ──

  /** Puts the physical room into one scene: objects with physics tags, the forces players may use, an optional lock and button effects. */
  setRoom(args: Record<string, unknown>): { allowedStimuli: string[] } {
    const key = clean(args.key).toLowerCase();
    const scene = this.scenes.find((s) => s.key === key);
    if (!scene) throw new ToolUseError(`Unknown scene "${key}". Scenes: ${this.scenes.map((s) => s.key).join(", ") || "none (call set_graph first)"}.`);
    const room = parseRoom(args, scene.choices.map((c) => c.key));
    scene.rest = { ...scene.rest, environment: room.environment, allowedStimuli: room.allowedStimuli };
    for (const c of scene.choices) {
      const { requiresWorld: _r, effects: _e, ...rest } = c.rest as { requiresWorld?: unknown; effects?: unknown };
      const mine = room.effects.filter((e) => e.choiceKey === c.key).map((e) => e.effect);
      c.rest = {
        ...rest,
        ...(room.locked?.choiceKey === c.key ? { requiresWorld: room.locked.requiresWorld } : {}),
        ...(mine.length ? { effects: mine } : {}),
      };
    }
    // Object names are translated texts too.
    this.translations = {};
    return { allowedStimuli: room.allowedStimuli };
  }

  /** Buttons that end the story without a closing page, as "scene.button". */
  missingEndings(): string[] {
    return this.scenes.flatMap((s) => s.choices.filter((c) => c.next === null && !endingOf(c)).map((c) => `${s.key}.${c.key}`));
  }

  /** Scenes that have no room yet (nothing a player can act on). */
  roomless(): string[] {
    return this.scenes.filter((s) => !((s.rest as { environment?: unknown[] }).environment?.length)).map((s) => s.key);
  }

  /** The room of a scene for show_draft and the chat, or null. */
  roomOf(key: string): { objects: RoomObject[]; forces: string[]; locked: string | null; effects: string[] } | null {
    const s = this.scenes.find((x) => x.key === key);
    const rest = (s?.rest ?? {}) as { environment?: RoomObject[]; allowedStimuli?: string[] };
    if (!s || !rest.environment?.length) return null;
    const lock = s.choices.find((c) => (c.rest as { requiresWorld?: unknown }).requiresWorld);
    const req = lock ? ((lock.rest as { requiresWorld: { objectId: string; tag: string; has?: boolean } }).requiresWorld) : null;
    const nameOf = (id: string) => rest.environment!.find((o) => o.id === id)?.name ?? id;
    return {
      objects: rest.environment,
      forces: rest.allowedStimuli ?? [],
      locked: lock && req ? `"${lock.label}" (${lock.key}) when ${nameOf(req.objectId)} is ${req.has === false ? "not " : ""}${req.tag}` : null,
      effects: s.choices.flatMap((c) =>
        ((c.rest as { effects?: { objectId: string; addTags?: string[]; removeTags?: string[]; hpDelta?: number }[] }).effects ?? []).map(
          (e) => `"${c.label}" → ${nameOf(e.objectId)}: ${[...(e.addTags ?? []).map((t) => `+${t}`), ...(e.removeTags ?? []).map((t) => `-${t}`), ...(e.hpDelta ? [`HP ${e.hpDelta > 0 ? "+" : ""}${e.hpDelta}`] : [])].join(", ")}`,
        ),
      ),
    };
  }

  // ── Reading ──

  graph(): GraphReport {
    return analyzeGraph(this.scenes);
  }

  unwritten(): string[] {
    return this.scenes.filter((s) => s.narrative.length < LIMITS.narrative[0] || s.choices.some((c) => !c.chronicle)).map((s) => s.key);
  }

  /** How players arrive at a scene: "after 'Lift the lid' in The Vault". */
  arrivals(key: string): string[] {
    return incoming(this.scenes, key).map((a) => {
      const from = this.scenes.find((s) => s.key === a.scene);
      return `after "${from?.choices.find((c) => c.key === a.choice)?.label ?? a.choice}" in "${from?.title ?? a.scene}"`;
    });
  }

  /**
   * What a player knows on entering a scene: `sure` = revealed on EVERY path that reaches it (a page may rely on it),
   * `some` = revealed on only some of those paths (a page must not assume it). The scene's own reveals are not included.
   */
  knowledge(key: string): { sure: string[]; some: string[] } {
    const byKey = new Map(this.scenes.map((s) => [s.key, s]));
    const befores: string[][] = [];
    for (const path of listPaths(this.scenes, 200)) {
      const at = path.findIndex((x) => x.scene === key);
      if (at >= 0) befores.push(path.slice(0, at).flatMap((x) => byKey.get(x.scene)?.reveals ?? []));
    }
    if (befores.length === 0) return { sure: [], some: [] };
    const all = [...new Set(befores.flat())];
    const sure = all.filter((r) => befores.every((b) => b.includes(r)));
    return { sure, some: all.filter((r) => !sure.includes(r)) };
  }

  /** Compact view for the model: what exists, what is missing, how scenes connect. */
  view(): Record<string, unknown> {
    const report = this.graph();
    return {
      id: this.id,
      title: this.title,
      theme: this.theme,
      language: this.language,
      ...(this.setting ? { whereItStands: settingBrief(this.setting) } : {}),
      bible: this.bible,
      graph: { scenes: report.scenes, endings: report.endings, paths: report.paths, longest: report.depth, problems: report.problems, warnings: report.warnings },
      unwritten: this.unwritten(),
      withoutRoom: this.roomless(),
      scenes: this.scenes.map((s, i) => ({
        key: s.key,
        start: i === 0,
        title: s.title,
        beat: s.beat,
        role: s.role || null,
        reveals: s.reveals,
        question: s.question || null,
        arrivals: i === 0 ? ["every player starts here"] : this.arrivals(s.key),
        playerSurelyKnows: this.knowledge(s.key).sure,
        onlySomePlayersKnow: this.knowledge(s.key).some,
        page: s.narrative || null,
        buttons: s.choices.map((c) => ({ key: c.key, label: c.label, leadsTo: c.next ?? "END", rumour: c.chronicle || null, ...(c.next === null ? { closingPage: endingOf(c) || null } : {}) })),
        room: this.roomOf(s.key),
      })),
    };
  }

  /** The story as a reader meets it, path by path, for the editor. */
  readingCopy(maxPaths = 12): string {
    const byKey = new Map(this.scenes.map((s) => [s.key, s]));
    const scenes = this.scenes
      .map((s) => {
        const k = this.knowledge(s.key);
        const known = `Every player arriving surely knows: ${k.sure.join("; ") || "nothing yet"}.${k.some.length ? ` Only SOME players arriving know (the page must not assume it): ${k.some.join("; ")}.` : ""}`;
        return `[${s.key}] ${s.title}\n${known}\nPlanned: role ${s.role ? `${s.role} (${SCENE_ROLES[s.role]})` : "-"}; reveals ${s.reveals.join("; ") || "-"}; closes on the question: ${s.question || "(an ending scene)"}\n${s.narrative}\nButtons: ${s.choices.map((c) => `"${c.label}" → ${c.next ?? "END"} (rumour: ${c.chronicle})${c.next === null ? `\n  Closing page after "${c.label}": ${endingOf(c) || "(not written)"}` : ""}`).join("; ")}`;
      })
      .join("\n\n");
    const paths = listPaths(this.scenes, maxPaths)
      .map((p, n) => `Path ${n + 1}: ${p.map((x) => `${byKey.get(x.scene)?.title ?? x.scene} ▶ "${byKey.get(x.scene)?.choices.find((c) => c.key === x.choice)?.label ?? x.choice}"`).join(" → ")} → END`)
      .join("\n");
    return `SCENES\n\n${scenes}\n\nPATHS A PLAYER CAN TAKE\n${paths}`;
  }

  // ── Story Studio ──

  /** Loads a saved story; keeps every field the agent does not edit. */
  load(t: Template): void {
    this.id = t.id;
    this.title = t.title;
    this.theme = t.theme;
    this.archetype = t.archetype ?? "other";
    this.language = t.language === "bg" ? "bg" : "en";
    const b = t.bible ?? {};
    this.bible = { secret: b.secret ?? "", protagonist: b.protagonist ?? "", conflict: b.conflict ?? "", voice: b.voice ?? "", motifs: b.motifs ?? [], endings: b.endings ?? [] };
    this.hadTranslations = Object.keys(t.translations ?? {}).length > 0;
    this.setting = t.setting ? parseSetting(t.setting) : null;
    const { id: _id, title: _t, theme: _th, archetype: _a, language: _l, bible: _b, chapters: _c, translations: _tr, status: _s, liveInstances: _li, createdAt: _ca, updatedAt: _ua, setting: _st, ...kept } = t;
    this.kept = kept;
    this.scenes = t.chapters.map((c, i) => {
      const { key, title, narrative, choices, ...rest } = c;
      return {
        key: key || `s${i + 1}`,
        title,
        beat: narrative.slice(0, 200),
        // A saved story has no plan: a new set_graph adds it.
        role: "",
        reveals: [],
        question: "",
        narrative,
        rest,
        choices: choices.map((ch) => {
          const { key: k, label, next, worldMutation, ...more } = ch;
          return { key: k, label, next: next ?? null, chronicle: worldMutation?.chronicle ?? "", rest: { ...more, set: worldMutation?.set ?? {} } };
        }),
      };
    });
  }

  /** The body Story Studio's Save takes. Translations are dropped: they follow the old texts by position. */
  toTemplate(): Record<string, unknown> {
    return {
      ...this.kept,
      title: this.title,
      theme: this.theme,
      archetype: this.archetype,
      language: this.language,
      bible: this.bible,
      translations: this.translations,
      ...(this.setting ? { setting: this.setting } : {}),
      ...(this.generation ? { generation: this.generation } : {}),
      chapters: this.scenes.map((s, i) => {
        const { offsetX, offsetY, ...rest } = s.rest as { offsetX?: number; offsetY?: number };
        return {
          ...rest,
          key: s.key,
          title: s.title,
          narrative: s.narrative,
          // New scenes: one cell east of the scene before them; loaded scenes keep their own offsets.
          offsetX: offsetX ?? (i === 0 ? 0 : 1),
          offsetY: offsetY ?? 0,
          objectives: (rest as { objectives?: unknown }).objectives ?? [],
          choices: s.choices.map((c) => {
            const { set, ...more } = c.rest as { set?: Record<string, unknown> };
            return { ...more, key: c.key, label: c.label, next: c.next, worldMutation: { set: set ?? {}, chronicle: c.chronicle } };
          }),
        };
      }),
    };
  }
}
