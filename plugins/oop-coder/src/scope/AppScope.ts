import { ConfigurationError } from "../errors";

export const DEFAULT_COGNITION_API_URL = "http://host.docker.internal:3000/api";

/** The folder one run may read and write. */
export type AppScope = Readonly<{
  /** Cognition's id of the app, or undefined when the agent was opened on a plain project. */
  appId: string | undefined;
  name: string;
  /** Absolute path of the app's folder as this process sees it. */
  root: string;
}>;

export type KnownApp = Readonly<{ id: string; name: string; appDir: string }>;

/** Where the apps and their folders are recorded: cognition. */
export interface IAppDirectory {
  find(appId: string, signal: AbortSignal): Promise<KnownApp | undefined>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The cognition API base: run configuration, then COGNITION_API_URL, then the Docker host default. */
export function cognitionApiUrl(configuration: Readonly<Record<string, unknown>>, env: Readonly<Record<string, string | undefined>>): string {
  const configured = typeof configuration.cognitionApiUrl === "string" ? configuration.cognitionApiUrl.trim() : "";
  return (configured || env.COGNITION_API_URL?.trim() || DEFAULT_COGNITION_API_URL).replace(/\/+$/, "");
}

export class CognitionAppDirectory implements IAppDirectory {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async find(appId: string, signal: AbortSignal): Promise<KnownApp | undefined> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/local-apps`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ConfigurationError(
        `I cannot confirm which folder app ${appId} owns: cognition is unreachable at ${this.baseUrl} (${(error as Error).message}). Set COGNITION_API_URL for the panel.`,
      );
    }
    if (!response.ok) throw new ConfigurationError(`I cannot confirm which folder app ${appId} owns: cognition answered HTTP ${response.status}.`);
    const apps = (await response.json()) as KnownApp[];
    return Array.isArray(apps) ? apps.find((app) => app.id === appId) : undefined;
  }
}

/**
 * Decides which folder a run may touch. Started from an app's chat (`configuration.appId`), the run's folder must be exactly that
 * app's folder, confirmed with cognition: a chat opened on a parent folder, a neighbouring app or a mis-mapped mount is refused
 * instead of working there. Started on a plain project, the project's folder is the scope.
 */
export class AppScopeResolver {
  constructor(private readonly directory: IAppDirectory) {}

  async resolve(configuration: Readonly<Record<string, unknown>>, workspace: string, signal: AbortSignal): Promise<AppScope> {
    const appId = typeof configuration.appId === "string" ? configuration.appId.trim() : "";
    if (!appId) return { appId: undefined, name: lastSegment(workspace), root: workspace };
    const app = await this.directory.find(appId, signal);
    if (!app) throw new ConfigurationError(`Cognition has no app ${appId}, so I do not know which folder I may work in.`);
    if (!AppScopeResolver.sameFolder(app.appDir, workspace))
      throw new ConfigurationError(
        `This chat is open on ${workspace}, but the folder of ${app.name} is ${app.appDir}. I only work inside the app's own folder: open the chat from the app.`,
      );
    return { appId, name: app.name, root: workspace };
  }

  /**
   * The panel and cognition mount the same checkout under different roots (`/roots/PersonalProjects/...` against `/Users/me/PersonalProjects/...`),
   * so the paths are compared from the end. They must agree on the last folder and on up to three folders in all, and neither may be
   * a parent of the other: a parent or a child ends in a different folder name.
   */
  static sameFolder(appDir: string, workspace: string): boolean {
    const app = appDir.split("/").filter(Boolean);
    const work = workspace.split("/").filter(Boolean);
    let shared = 0;
    while (shared < app.length && shared < work.length && app[app.length - 1 - shared] === work[work.length - 1 - shared]) shared++;
    return shared > 0 && shared >= Math.min(3, app.length, work.length);
  }
}

function lastSegment(folder: string): string {
  return folder.split("/").filter(Boolean).at(-1) ?? folder;
}
