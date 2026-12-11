// Copy of text-based-game/services/world_core_service/src/domain/storyGraph.rules.ts (pure): the agent checks its
// graph with the same rules Story Studio's Save runs, before it ever calls the API. Keep the two in step.

/** Hard limits that keep a branching story writable and readable. */
export const MAX_SCENES = 12;
/** Longest path from the first scene to an ending, in scenes. */
export const MAX_DEPTH = 6;
/** Buttons that end the story (each is one ending a player can reach). */
export const MAX_ENDINGS = 8;
export const SCENE_KEY = /^[a-z][a-z0-9_]{1,31}$/;

export interface GraphChoice {
  key: string;
  /** Key of the scene this button leads to; null = the story ends here. */
  next: string | null;
}

export interface GraphScene {
  key: string;
  choices: GraphChoice[];
}

export interface GraphReport {
  scenes: number;
  /** Buttons that end the story, counted on reachable scenes only. */
  endings: number;
  /** Different start-to-end walks (capped at 9999). */
  paths: number;
  /** Longest walk, in scenes. */
  depth: number;
  /** Scene keys no walk from the first scene reaches. */
  unreachable: string[];
  /** Everything that makes the graph unplayable, in words the author can act on. Empty = fine. */
  problems: string[];
  /** Not wrong, but worth a look (e.g. a button that leads to the same scene as its sibling). */
  warnings: string[];
}

const PATH_CAP = 9999;

/**
 * Checks a story graph. The first scene is where every run starts.
 * Rules: unique keys, every `next` points to an existing scene, no loops, every scene reachable,
 * every walk ends (true by construction once there are no loops and every scene has a button),
 * and the size limits above.
 */
export function analyzeGraph(scenes: readonly GraphScene[]): GraphReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const byKey = new Map<string, GraphScene>();
  for (const s of scenes) {
    if (!SCENE_KEY.test(s.key)) problems.push(`Scene key "${s.key}" must be lowercase letters, digits and _ (2-32 chars).`);
    else if (byKey.has(s.key)) problems.push(`Scene key "${s.key}" is used twice.`);
    else byKey.set(s.key, s);
  }
  if (scenes.length === 0) problems.push("The story needs at least one scene.");
  if (scenes.length > MAX_SCENES) problems.push(`At most ${MAX_SCENES} scenes (has ${scenes.length}).`);

  for (const s of scenes) {
    if (s.choices.length === 0) problems.push(`Scene "${s.key}" has no buttons, so the player would be stuck.`);
    for (const c of s.choices) {
      if (c.next === null) continue;
      if (!byKey.has(c.next)) problems.push(`Button "${c.key}" in scene "${s.key}" leads to "${c.next}", which does not exist.`);
      else if (c.next === s.key) problems.push(`Button "${c.key}" in scene "${s.key}" leads back to the same scene.`);
    }
    // A final scene whose buttons all end the story is normal; a middle scene whose buttons all go to one scene is not a branch.
    const targets = s.choices.map((c) => c.next ?? "(end)");
    if (s.choices.length > 1 && new Set(targets).size === 1 && targets[0] !== "(end)") {
      warnings.push(`Every button of "${s.key}" leads to the same place; the choice only changes the world, not the story.`);
    }
  }

  // Loops: depth-first search with colours (white = unseen, grey = on the stack, black = done).
  const colour = new Map<string, 0 | 1 | 2>();
  const edges = (key: string) => (byKey.get(key)?.choices ?? []).map((c) => c.next).filter((n): n is string => n !== null && byKey.has(n));
  let loop: string | null = null;
  const visit = (key: string, stack: string[]) => {
    if (loop) return;
    colour.set(key, 1);
    for (const n of edges(key)) {
      if (loop) return;
      if (colour.get(n) === 1) {
        loop = [...stack.slice(stack.indexOf(n)), key, n].join(" → ");
        return;
      }
      if (!colour.get(n)) visit(n, [...stack, key]);
    }
    colour.set(key, 2);
  };
  for (const key of byKey.keys()) if (!colour.get(key)) visit(key, []);
  if (loop) problems.push(`The story loops: ${loop}. Every button must lead forward.`);

  const first = scenes[0]?.key;
  const reachable = new Set<string>();
  if (first && byKey.has(first)) {
    const queue = [first];
    while (queue.length) {
      const k = queue.shift()!;
      if (reachable.has(k)) continue;
      reachable.add(k);
      queue.push(...edges(k));
    }
  }
  const unreachable = [...byKey.keys()].filter((k) => !reachable.has(k));
  if (unreachable.length) problems.push(`No path reaches: ${unreachable.join(", ")}. Connect a button to ${unreachable.length > 1 ? "them" : "it"} or delete ${unreachable.length > 1 ? "them" : "it"}.`);

  let depth = 0;
  let paths = 0;
  let endings = 0;
  if (!loop && first && byKey.has(first)) {
    // Longest walk and number of walks, memoised per scene (safe: no loops).
    const memo = new Map<string, { depth: number; paths: number }>();
    const walk = (key: string): { depth: number; paths: number } => {
      const hit = memo.get(key);
      if (hit) return hit;
      let d = 0;
      let p = 0;
      for (const c of byKey.get(key)?.choices ?? []) {
        if (c.next === null || !byKey.has(c.next)) {
          p += 1;
          continue;
        }
        const sub = walk(c.next);
        d = Math.max(d, sub.depth);
        p += sub.paths;
      }
      const out = { depth: d + 1, paths: Math.min(p, PATH_CAP) };
      memo.set(key, out);
      return out;
    };
    const r = walk(first);
    depth = r.depth;
    paths = r.paths;
    for (const k of reachable) endings += (byKey.get(k)?.choices ?? []).filter((c) => c.next === null).length;
    if (depth > MAX_DEPTH) problems.push(`The longest path has ${depth} scenes; at most ${MAX_DEPTH}.`);
    if (endings > MAX_ENDINGS) problems.push(`The story has ${endings} ending buttons; at most ${MAX_ENDINGS}.`);
    if (endings === 0 && reachable.size > 0) problems.push("No button ends the story.");
  }

  return { scenes: scenes.length, endings, paths, depth, unreachable, problems, warnings };
}

/**
 * Old stories (and the AI generator) have no `next`: button i of scene n leads to scene n+1, the last scene ends it.
 * Returns the key the button leads to.
 */
export function linearNext(scenes: readonly { key: string }[], index: number): string | null {
  return scenes[index + 1]?.key ?? null;
}

/** Every start-to-end walk as a list of (scene key, button key), for reading a story path by path. Capped. */
export function listPaths(scenes: readonly GraphScene[], cap = 50): { scene: string; choice: string }[][] {
  const byKey = new Map(scenes.map((s) => [s.key, s]));
  const out: { scene: string; choice: string }[][] = [];
  const go = (key: string, trail: { scene: string; choice: string }[], seen: Set<string>) => {
    if (out.length >= cap || seen.has(key)) return;
    const s = byKey.get(key);
    if (!s) return;
    for (const c of s.choices) {
      const step = [...trail, { scene: key, choice: c.key }];
      if (c.next === null || !byKey.has(c.next)) out.push(step);
      else go(c.next, step, new Set([...seen, key]));
      if (out.length >= cap) return;
    }
  };
  if (scenes[0]) go(scenes[0].key, [], new Set());
  return out;
}

/** The scenes that lead into `key` (scene key + the button that leads there). */
export function incoming(scenes: readonly GraphScene[], key: string): { scene: string; choice: string }[] {
  return scenes.flatMap((s) => s.choices.filter((c) => c.next === key).map((c) => ({ scene: s.key, choice: c.key })));
}
