import type { RunContext } from "./RunContext";

/** One step of a run. Stages communicate only through the context. */
export interface IStage {
  readonly name: string;
  run(context: RunContext): Promise<void>;
}
