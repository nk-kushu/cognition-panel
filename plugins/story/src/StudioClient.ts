import { ToolUseError } from "./ToolBox";

/** Game Admin's API (it adds the admin key itself), reached from the panel container. */
export const DEFAULT_STUDIO_API_URL = "http://host.docker.internal:3001/api";
/** Where a person opens a saved story in Story Studio (their browser, not the container). */
export const DEFAULT_STUDIO_UI_URL = "http://localhost:3001/admin";

/** Story Studio refused the request (4xx): told to the model so it can correct the next call. */
export class StudioRejected extends ToolUseError {}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Env = Readonly<Record<string, string | undefined>>;

const pick = (configured: unknown, env: string | undefined, fallback: string) =>
  ((typeof configured === "string" ? configured.trim() : "") || env?.trim() || fallback).replace(/\/+$/, "");

/** The API base: run configuration, then STORY_STUDIO_API_URL, then the Docker host default. */
export function studioApiUrl(configuration: Readonly<Record<string, unknown>>, env: Env): string {
  return pick(configuration.storyStudioApiUrl, env.STORY_STUDIO_API_URL, DEFAULT_STUDIO_API_URL);
}

/** The browser base for links in the answer: run configuration, then STORY_STUDIO_URL, then localhost. */
export function studioUiUrl(configuration: Readonly<Record<string, unknown>>, env: Env): string {
  return pick(configuration.storyStudioUrl, env.STORY_STUDIO_URL, DEFAULT_STUDIO_UI_URL);
}

/** JSON over HTTP to Story Studio. A 4xx becomes StudioRejected (the model fixes it); anything else stops the run. */
export class StudioClient {
  constructor(
    private readonly baseUrl: string,
    private readonly signal: AbortSignal,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  put<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>("PUT", path, body);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const endpoint = `${method} ${path}`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(60_000)]),
      });
    } catch (error) {
      if (this.signal.aborted) throw error;
      throw new Error(
        `Story Studio is unreachable (${endpoint} at ${this.baseUrl}): ${error instanceof Error ? error.message : String(error)}. Is the text-based-game stack running?`,
      );
    }
    if (response.status >= 400 && response.status < 500) throw new StudioRejected(await errorMessage(response, endpoint));
    if (!response.ok) throw new Error(`Story Studio failed: ${await errorMessage(response, endpoint)}`);
    if (response.status === 204) return null as T;
    return (await response.json()) as T;
  }
}

async function errorMessage(response: Response, endpoint: string): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    const message = typeof parsed.message === "string" ? parsed.message : typeof parsed.error === "string" ? parsed.error : "";
    if (message) return `${message} (${endpoint}, HTTP ${response.status})`;
  } catch {
    // not JSON
  }
  return `${endpoint} returned HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`;
}
