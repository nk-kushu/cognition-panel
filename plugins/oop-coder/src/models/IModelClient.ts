import type { ModelRole } from "./ModelPlan";

export type ChatMessage = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;

/** One call: the role picks the model, the label names the call in progress and errors. */
export type ModelCall = Readonly<{ role: ModelRole; label: string; messages: readonly ChatMessage[] }>;

/** `truncated` is true when the provider stopped at the output limit, so the text is incomplete. */
export type ModelReply = Readonly<{ text: string; truncated: boolean }>;

/** The only way the agents reach a model. Production uses OpenRouter; tests script the replies. */
export interface IModelClient {
  complete(call: ModelCall, signal: AbortSignal): Promise<ModelReply>;
}
