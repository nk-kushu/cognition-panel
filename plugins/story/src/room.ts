// The physical room of a scene: objects with physics tags that players act on (free actions with a force such as fire),
// an optional button locked until an object reaches a state, and buttons that leave a mark on an object.
// The rules are a copy of world_core_service's domain/physics.rules.ts (applyStimulus, meetsWorldRequirement) and
// domain/scene.rules.ts (explore, checkScene): keep them in step. Story Studio runs the real ones again on save.
import { ToolUseError } from "./ToolBox";

export const TAGS = ["wood", "oil", "water", "wet", "metal", "stone", "ice", "human", "burning", "destroyed"] as const;
export type Tag = (typeof TAGS)[number];
export const STIMULI = ["fire", "water", "lightning", "cold"] as const;
export type Stimulus = (typeof STIMULI)[number];
/** What a room may start with, which states a button may wait for, and what a button may add or remove. */
export const START_TAGS: readonly Tag[] = ["wood", "oil", "water", "wet", "metal", "stone", "human"];
export const UNLOCK_TAGS: readonly Tag[] = ["destroyed", "burning", "wet", "ice"];
const EFFECT_TAGS: readonly Tag[] = [...START_TAGS, "burning", "destroyed", "ice"];

export type RoomObject = { id: string; name: string; hp: number; tags: Tag[] };
export type WorldRequirement = { objectId: string; tag: Tag; has?: false };
export type ObjectEffect = { objectId: string; addTags?: Tag[]; removeTags?: Tag[]; hpDelta?: number };

const OBJECT_ID = /^[a-z][a-z0-9_]{1,31}$/;
const DAMAGE = { areaFire: 20, burn: 20, shock: 25 } as const;
const SEARCH_DEPTH = 3;
const MAX_STATES = 4000;

const has = (o: RoomObject, tag: Tag) => o.tags.includes(tag);
const alive = (o: RoomObject) => !has(o, "destroyed");
const addTag = (o: RoomObject, tag: Tag) => { if (!o.tags.includes(tag)) o.tags.push(tag); };
const dropTag = (o: RoomObject, tag: Tag) => { o.tags = o.tags.filter((t) => t !== tag); };
const destroy = (o: RoomObject) => { o.hp = 0; addTag(o, "destroyed"); };

/** One force on one object: the game's five rules and the room fire chain reaction. */
export function applyStimulus(input: readonly RoomObject[], targetId: string, stimulus: Stimulus): { objects: RoomObject[]; changed: boolean } {
  const objects = input.map((o) => ({ ...o, tags: [...o.tags] }));
  const target = objects.find((o) => o.id === targetId);
  if (!target || !alive(target)) return { objects, changed: false };
  const flammable = has(target, "wood") && !has(target, "wet");
  let changed = false;
  let areaFire = false;
  if (stimulus === "fire" && has(target, "burning")) {
    // already burning: nothing new
  } else if (stimulus === "fire" && has(target, "oil")) {
    addTag(target, "burning");
    areaFire = true;
    changed = true;
  } else if (stimulus === "fire" && flammable) {
    destroy(target);
    changed = true;
  } else if (stimulus === "fire" && has(target, "human")) {
    target.hp = Math.max(0, target.hp - DAMAGE.burn);
    addTag(target, "burning");
    changed = true;
  } else if (stimulus === "water" && has(target, "burning")) {
    dropTag(target, "burning");
    addTag(target, "wet");
    changed = true;
  } else if (stimulus === "lightning" && (has(target, "water") || has(target, "wet") || has(target, "metal"))) {
    target.hp = Math.max(0, target.hp - DAMAGE.shock);
    changed = true;
  } else if (stimulus === "cold" && has(target, "water")) {
    dropTag(target, "water");
    addTag(target, "ice");
    changed = true;
  }
  if (areaFire) {
    for (const o of objects) {
      if (o.id === target.id || !alive(o)) continue;
      if (has(o, "human") && o.hp > 0) o.hp = Math.max(0, o.hp - DAMAGE.areaFire);
      if (has(o, "wood") && !has(o, "wet")) destroy(o);
    }
  }
  return { objects, changed };
}

export function meetsRequirement(objects: readonly RoomObject[], req: WorldRequirement): boolean {
  const obj = objects.find((o) => o.id === req.objectId);
  const holds = obj ? obj.tags.includes(req.tag) : false;
  return Boolean(obj) && holds === (req.has !== false);
}

const keyOf = (objects: readonly RoomObject[]) => JSON.stringify(objects.map((o) => [o.id, o.hp, [...o.tags].sort()]));

/** Every room state the offered forces can reach (a few actions deep), and the forces that change anything. */
export function explore(start: readonly RoomObject[], allowed: readonly Stimulus[]): { states: RoomObject[][]; useful: Set<Stimulus> } {
  const first = start.map((o) => ({ ...o, tags: [...o.tags] }));
  const seen = new Map<string, RoomObject[]>([[keyOf(first), first]]);
  const useful = new Set<Stimulus>();
  let frontier: RoomObject[][] = [first];
  for (let step = 0; step < SEARCH_DEPTH && frontier.length > 0 && seen.size < MAX_STATES; step++) {
    const next: RoomObject[][] = [];
    for (const state of frontier)
      for (const target of state)
        for (const stimulus of allowed) {
          const r = applyStimulus(state, target.id, stimulus);
          if (!r.changed) continue;
          useful.add(stimulus);
          const k = keyOf(r.objects);
          if (!seen.has(k)) {
            seen.set(k, r.objects);
            next.push(r.objects);
          }
        }
    frontier = next;
  }
  return { states: [...seen.values()], useful };
}

/** Why the scene's room does not work, or null (same checks as Story Studio's save). */
export function checkScene(objects: readonly RoomObject[], allowed: readonly Stimulus[], choices: readonly { key: string; requiresWorld?: WorldRequirement }[]): string | null {
  const locked = choices.filter((c) => c.requiresWorld);
  if (allowed.length === 0 && locked.length === 0) return null;
  const reach = explore(objects, allowed);
  for (const stimulus of allowed) if (!reach.useful.has(stimulus)) return `the force "${stimulus}" changes nothing in this room; drop it or add an object it can affect.`;
  for (const c of locked) {
    const req = c.requiresWorld!;
    if (!reach.states.some((s) => meetsRequirement(s, req))) {
      const own = new Set(objects.find((o) => o.id === req.objectId)?.tags ?? []);
      const can = new Set<string>();
      for (const s of reach.states) for (const t of s.find((o) => o.id === req.objectId)?.tags ?? []) if (!own.has(t)) can.add(t);
      return `button "${c.key}" waits for ${req.objectId} to be ${req.tag}, but no sequence of the offered forces (${allowed.join(", ") || "none"}) can do that.${can.size ? ` With them ${req.objectId} can become: ${[...can].join(", ")}.` : ` With them ${req.objectId} cannot change at all.`}`;
    }
  }
  if (locked.length > 0 && locked.length === choices.length) return "at least one button must work without changing the room, or players could get stuck.";
  return null;
}

export type Room = {
  environment: RoomObject[];
  allowedStimuli: Stimulus[];
  locked: { choiceKey: string; requiresWorld: WorldRequirement } | null;
  effects: { choiceKey: string; effect: ObjectEffect }[];
};

const clean = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const isTag = (v: string): v is Tag => (TAGS as readonly string[]).includes(v);
const isStimulus = (v: string): v is Stimulus => (STIMULI as readonly string[]).includes(v);
const rec = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The model's set_room arguments, checked against the real rules. Throws ToolUseError with a reason it can fix. */
export function parseRoom(args: Record<string, unknown>, buttonKeys: readonly string[]): Room {
  const rawObjects = Array.isArray(args.objects) ? args.objects.map(rec) : [];
  if (rawObjects.length < 2 || rawObjects.length > 5) throw new ToolUseError("objects: 2-5 things that stand in this scene.");
  const ids = new Set<string>();
  const environment = rawObjects.map((o, i): RoomObject => {
    const w = `objects[${i + 1}]`;
    const id = clean(o.id).toLowerCase();
    if (!OBJECT_ID.test(id) || ids.has(id)) throw new ToolUseError(`${w}.id: a unique snake_case id (2-32 chars).`);
    ids.add(id);
    const name = clean(o.name);
    if (name.length < 2 || name.length > 40) throw new ToolUseError(`${w}.name: 2-40 characters, in the story's language.`);
    if (/\d/.test(name)) throw new ToolUseError(`${w}.name: no digits.`);
    const hp = Number(o.hp ?? 10);
    if (!Number.isInteger(hp) || hp < 1 || hp > 100) throw new ToolUseError(`${w}.hp: a whole number 1-100.`);
    const tags = [...new Set((Array.isArray(o.tags) ? o.tags : []).map((t) => clean(t).toLowerCase()))];
    if (tags.length === 0) throw new ToolUseError(`${w}.tags: at least one material from ${START_TAGS.join(", ")}.`);
    const bad = tags.find((t) => !(START_TAGS as readonly string[]).includes(t));
    if (bad) throw new ToolUseError(`${w}.tags: "${bad}" cannot be a starting tag; use ${START_TAGS.join(", ")}.`);
    return { id, name, hp, tags: tags as Tag[] };
  });

  const offered = [...new Set((Array.isArray(args.allowed_stimuli) ? args.allowed_stimuli : []).map((s) => clean(s).toLowerCase()))];
  const badForce = offered.find((s) => !isStimulus(s));
  if (badForce) throw new ToolUseError(`allowed_stimuli: unknown force "${badForce}"; use ${STIMULI.join(", ")}.`);
  // A force that changes nothing here is dropped rather than refused.
  const { useful } = explore(environment, offered as Stimulus[]);
  const allowedStimuli = (offered as Stimulus[]).filter((s) => useful.has(s));
  if (allowedStimuli.length === 0)
    throw new ToolUseError(`allowed_stimuli: none of (${offered.join(", ") || "nothing"}) changes anything here. Give the objects materials the forces act on: fire burns dry wood and ignites oil, water puts out burning things, lightning hurts water/wet/metal, cold freezes water.`);

  let locked: Room["locked"] = null;
  const l = rec(args.locked);
  if (args.locked) {
    const choiceKey = clean(l.choice).toLowerCase();
    const objectId = clean(l.object).toLowerCase();
    const tag = clean(l.tag).toLowerCase();
    if (!buttonKeys.includes(choiceKey)) throw new ToolUseError(`locked.choice: one of this scene's buttons (${buttonKeys.join(", ")}).`);
    if (!ids.has(objectId)) throw new ToolUseError(`locked.object: one of the objects (${[...ids].join(", ")}).`);
    if (!(UNLOCK_TAGS as readonly string[]).includes(tag)) throw new ToolUseError(`locked.tag: one of ${UNLOCK_TAGS.join(", ")}.`);
    locked = { choiceKey, requiresWorld: { objectId, tag: tag as Tag } };
  }

  const rawEffects = Array.isArray(args.effects) ? args.effects.map(rec) : [];
  if (rawEffects.length > 3) throw new ToolUseError("effects: at most 3 in a scene.");
  const effects: Room["effects"] = [];
  rawEffects.forEach((e, i) => {
    const w = `effects[${i + 1}]`;
    const choiceKey = clean(e.choice).toLowerCase();
    const objectId = clean(e.object).toLowerCase();
    if (!buttonKeys.includes(choiceKey)) throw new ToolUseError(`${w}.choice: one of this scene's buttons (${buttonKeys.join(", ")}).`);
    if (!ids.has(objectId)) throw new ToolUseError(`${w}.object: one of the objects (${[...ids].join(", ")}).`);
    const tags = (field: string) => {
      const got = [...new Set((Array.isArray(e[field]) ? (e[field] as unknown[]) : []).map((t) => clean(t).toLowerCase()))];
      const bad = got.find((t) => !(EFFECT_TAGS as readonly string[]).includes(t));
      if (bad) throw new ToolUseError(`${w}.${field}: unknown tag "${bad}".`);
      return got as Tag[];
    };
    const add = tags("add_tags");
    const remove = tags("remove_tags");
    const delta = Number(e.hp_delta ?? 0);
    if (!Number.isInteger(delta) || Math.abs(delta) > 100) throw new ToolUseError(`${w}.hp_delta: a whole number from -100 to 100.`);
    const effect: ObjectEffect = { objectId };
    if (add.length) effect.addTags = add;
    if (remove.length) effect.removeTags = remove;
    if (delta) effect.hpDelta = delta;
    if (effect.addTags || effect.removeTags || effect.hpDelta) effects.push({ choiceKey, effect });
  });

  const problem = checkScene(environment, allowedStimuli, buttonKeys.map((key) => (locked?.choiceKey === key ? { key, requiresWorld: locked.requiresWorld } : { key })));
  if (problem) throw new ToolUseError(problem);
  if (locked) {
    const self = effects.find((x) => x.choiceKey === locked!.choiceKey && x.effect.objectId === locked!.requiresWorld.objectId && x.effect.addTags?.includes(locked!.requiresWorld.tag));
    if (self) throw new ToolUseError(`button "${locked.choiceKey}" waits for ${self.effect.objectId} to be ${locked.requiresWorld.tag}, but its own effect makes it so: drop the lock or that effect.`);
  }
  return { environment, allowedStimuli, locked, effects };
}

/** The rules for the model, in the tool's description and the craft guide. */
export const ROOM_RULES = [
  `Objects: 2-5 things that stand in the scene (the page shows or implies them), each a snake_case id, a short name in the story's language, hp 1-100 and tags from: ${START_TAGS.join(", ")} (human = a creature; metal armour conducts lightning).`,
  `Forces (allowed_stimuli) the player can bring here, from: ${STIMULI.join(", ")}: only what the scene plausibly offers (a torch = fire, a leaking pipe = water).`,
  "The fixed rules: fire on oil ignites the room (dry wood everywhere burns down, creatures are hurt); fire on dry wood destroys it; fire on a creature burns it; water on a burning thing puts it out and makes it wet (wet wood never burns); lightning hurts water, wet and metal things; cold freezes water into ice; fire does nothing to stone.",
  `Optional lock: ONE button that works only once an object reaches a state (${UNLOCK_TAGS.join(", ")}) the forces can really produce, e.g. a wooden barricade + fire -> destroyed. Metal, stone and creatures are never destroyed. Never lock every button.`,
  "Optional effects (at most 3): a button leaves a lasting mark on an object (add_tags, remove_tags, hp_delta), e.g. 'pay the toll' makes the barricade destroyed. A locked button must not create its own unlocking state.",
].join("\n");
