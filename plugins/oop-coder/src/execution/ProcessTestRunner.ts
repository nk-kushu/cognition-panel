import { spawn } from "node:child_process";
import type { TestCommand } from "../languages/ILanguageProfile";
import type { ITestRunner, ProcessResult } from "./ITestRunner";

/** Only these variables reach generated code: the OpenRouter key and every other secret stay in the agent. */
const ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM", "SHELL", "USER", "LOGNAME", "NODE_OPTIONS", "SystemRoot", "PATHEXT", "COMSPEC", "TEMP", "TMP"];

export type RunnerLimits = Readonly<{ timeoutMs: number; maxOutputBytes: number }>;
export const DEFAULT_RUNNER_LIMITS: RunnerLimits = { timeoutMs: 120_000, maxOutputBytes: 400_000 };

/**
 * Runs argv without a shell, in its own process group, with a timeout and a capped output (the start and the end are kept:
 * failures are at the end, the command line is at the start). The generated code runs with the host's own permissions, which in
 * Docker means the backend container; there is no network or filesystem sandbox here.
 */
export class ProcessTestRunner implements ITestRunner {
  constructor(
    private readonly limits: RunnerLimits = DEFAULT_RUNNER_LIMITS,
    private readonly env: Readonly<Record<string, string | undefined>> = process.env,
  ) {}

  run(command: TestCommand, cwd: string, signal: AbortSignal): Promise<ProcessResult> {
    const started = Date.now();
    const text = command.argv.join(" ");
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const output = new BoundedOutput(this.limits.maxOutputBytes);
      const [program, ...args] = command.argv;
      const child = spawn(program!, args, {
        cwd,
        env: { ...this.sanitized(), CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", ...command.env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      let timedOut = false;
      let launchError: string | undefined;
      const kill = () => {
        try {
          if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, this.limits.timeoutMs);
      const onAbort = () => kill();
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => output.add(chunk));
      child.stderr.on("data", (chunk: Buffer) => output.add(chunk));
      child.on("error", (error) => {
        launchError = error.message;
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) return reject(signal.reason);
        resolve({ command: text, exitCode: code, timedOut, output: output.text(), launchError, durationMs: Date.now() - started });
      });
    });
  }

  private sanitized(): Record<string, string> {
    const clean: Record<string, string> = {};
    for (const key of ENV_ALLOWLIST) {
      const value = this.env[key];
      if (value !== undefined) clean[key] = value;
    }
    return clean;
  }
}

/** Keeps the first and the last part of a long output. */
class BoundedOutput {
  private head = Buffer.alloc(0);
  private tail = Buffer.alloc(0);
  private dropped = 0;
  constructor(private readonly max: number) {}

  add(chunk: Buffer): void {
    const headRoom = Math.floor(this.max / 4) - this.head.length;
    if (headRoom > 0) {
      this.head = Buffer.concat([this.head, chunk.subarray(0, headRoom)]);
      chunk = chunk.subarray(headRoom);
    }
    this.tail = Buffer.concat([this.tail, chunk]);
    const tailMax = this.max - Math.floor(this.max / 4);
    if (this.tail.length > tailMax) {
      this.dropped += this.tail.length - tailMax;
      this.tail = this.tail.subarray(this.tail.length - tailMax);
    }
  }

  text(): string {
    const gap = this.dropped ? `\n… ${this.dropped} bytes of output omitted …\n` : "";
    return this.head.toString("utf8") + gap + this.tail.toString("utf8");
  }
}
