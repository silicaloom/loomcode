export interface LoomErrorDetails {
  code: string;
  path: string;
  nextAction: string;
  context?: Record<string, unknown>;
}

export class LoomError extends Error {
  readonly code: string;
  readonly path: string;
  readonly nextAction: string;
  readonly context?: Record<string, unknown>;

  constructor(message: string, details: LoomErrorDetails) {
    super(message);
    this.name = new.target.name;
    this.code = details.code;
    this.path = details.path;
    this.nextAction = details.nextAction;
    this.context = details.context;
  }
}

export class ConfigError extends LoomError {
  constructor(message: string, path: string) {
    super(message, {
      code: "CONFIG_INVALID",
      path,
      nextAction:
        "Fix the reported field in .loom/config.json or run /loom-init to regenerate defaults.",
    });
  }
}
