/** Base of every failure this agent reports to the user with a clear message. */
export class CoderError extends Error {
  override readonly name: string = "CoderError";
}

/** Bad settings: a model that is not Chinese, an unknown role, a missing key. */
export class ConfigurationError extends CoderError {
  override readonly name = "ConfigurationError";
}

/** The model provider failed: authentication, credit, rate limit, an unusable reply. */
export class ModelError extends CoderError {
  override readonly name = "ModelError";
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

/** A model reply that broke the agreed format. The role agent sends the issues back so the model can correct itself. */
export class ProtocolError extends CoderError {
  override readonly name = "ProtocolError";
  constructor(readonly issues: readonly string[]) {
    super(issues.join(" "));
  }
}

/** Generated files would overwrite something that already exists in the project. */
export class ConflictError extends CoderError {
  override readonly name = "ConflictError";
}

/** The run cannot continue (tests cannot be launched, the project is too large, a role gave up). */
export class RunFailure extends CoderError {
  override readonly name = "RunFailure";
}
