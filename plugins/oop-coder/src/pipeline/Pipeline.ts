import type { IStage } from "./IStage";
import { ContextStage, DeliverStage, DesignStage, ImplementStage, SkeletonStage, TestFirstStage, VerifyStage } from "./stages";
import type { RunContext } from "./RunContext";
import type { RunMode } from "./RunSettings";

/** Runs the stages in order, checking for a stop request between them. */
export class Pipeline {
  constructor(private readonly stages: readonly IStage[]) {}

  /** `design` stops after the tests are written; `build` goes on to the implementation and the test-and-fix loop. */
  static forMode(mode: RunMode): Pipeline {
    const planning = [new ContextStage(), new DesignStage(), new SkeletonStage(), new TestFirstStage()];
    return new Pipeline(mode === "design" ? [...planning, new DeliverStage()] : [...planning, new ImplementStage(), new VerifyStage(), new DeliverStage()]);
  }

  get names(): string[] {
    return this.stages.map((stage) => stage.name);
  }

  async run(context: RunContext): Promise<void> {
    for (const stage of this.stages) {
      context.signal.throwIfAborted();
      context.observer.stage(stage.name);
      await stage.run(context);
    }
  }
}
