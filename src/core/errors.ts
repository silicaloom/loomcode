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

export class EvidenceError extends LoomError {
  constructor(
    message: string,
    path: string,
    nextAction = "Inspect the evidence record, correct the reported field, and re-sign or regenerate it with valid plugin or developer keys.",
  ) {
    super(message, {
      code: "EVIDENCE_INVALID",
      path,
      nextAction,
    });
  }
}

export class GitError extends LoomError {
  constructor(
    message: string,
    options: {
      path: string;
      nextAction: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: "GIT_FAILED",
      path: options.path,
      nextAction: options.nextAction,
      context: options.context,
    });
  }
}

export class WorkspaceError extends LoomError {
  constructor(
    message: string,
    options: {
      code: string;
      path: string;
      nextAction: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code,
      path: options.path,
      nextAction: options.nextAction,
      context: options.context,
    });
  }
}

export class KeyError extends LoomError {
  constructor(
    message: string,
    options: {
      code: string;
      path: string;
      nextAction: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code,
      path: options.path,
      nextAction: options.nextAction,
      context: options.context,
    });
  }
}

export class GitHubError extends LoomError {
  readonly status?: number;

  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      status?: number;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "GITHUB_ERROR",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Inspect the GitHub authentication, permissions, and repository state, then retry the operation.",
      context: options.context,
    });
    this.status = options.status;
  }
}

export class SandboxError extends LoomError {
  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "SANDBOX_INVALID",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Fix the sandbox request or platform configuration and retry verification.",
      context: options.context,
    });
  }
}

export class SandboxUnavailableError extends LoomError {
  constructor(
    message: string,
    options: {
      path?: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    } = {},
  ) {
    super(message, {
      code: "SANDBOX_UNAVAILABLE",
      path: options.path ?? "sandbox",
      nextAction:
        options.nextAction ??
        "Ensure the platform OS sandbox is available and permitted, then retry; verification fails closed without it.",
      context: options.context,
    });
  }
}

export class LockError extends LoomError {
  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "LOCK_INVALID",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Inspect the project lock and guard configuration, then retry the lock operation.",
      context: options.context,
    });
  }
}

export class StateError extends LoomError {
  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "STATE_INVALID",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Rebuild derived state from signed evidence, Git state, and GitHub state before trusting it.",
      context: options.context,
    });
  }
}

export class VerificationError extends LoomError {
  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "VERIFICATION_INVALID",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Fix the verification request or configuration and retry the verification run.",
      context: options.context,
    });
  }
}

export class ReconcileError extends LoomError {
  constructor(
    message: string,
    options: {
      code?: string;
      path: string;
      nextAction?: string;
      context?: Record<string, unknown>;
    },
  ) {
    super(message, {
      code: options.code ?? "RECONCILE_INVALID",
      path: options.path,
      nextAction:
        options.nextAction ??
        "Provide valid reconciliation dependencies and retry status or resume.",
      context: options.context,
    });
  }
}
