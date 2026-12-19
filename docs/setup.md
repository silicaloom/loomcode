# Setup

Local setup keeps trust anchors and credentials outside the repository. The security model is specified in [.loom/architecture/architecture.md](../.loom/architecture/architecture.md) and [.loom/design/design.md](../.loom/design/design.md). Project settings are read from [.loom/config.json](../.loom/config.json).

## Local trust and keys

Trust configuration lives outside the project at `~/.config/opencode/loomcode/trust.json` or in the OS credential store. Private keys live only in the OS keychain, credential store, or the plugin process memory broker.

- Provisioning creates an Ed25519 plugin evidence key on first initialization and binds the developer identity, key fingerprint, and key references in local trust config.
- Rotation adds a new key, makes it active, and retires the previous key so historical evidence still verifies.
- Revocation marks a key revoked so evidence from it fails gates and must be replaced.
- Backup should protect the credential-store entries and local trust file together; never copy private keys into the repository.

## GitHub authentication precedence

GitHub access resolves credentials in this fixed order and fails closed when a configured source is invalid:

1. A valid `GITHUB_TOKEN` environment variable.
2. An active OpenCode GitHub integration credential.
3. An authenticated `gh` CLI session.

The gateway validates identity and permissions before use and redacts tokens from errors and logs.

## Worktree root

Task and document worktrees are created outside the canonical checkout under `~/.local/share/opencode/loomcode/worktrees`, grouped by project and task identifier. Locks, local tag records, and session cache live under sibling paths in the local OpenCode data directory. Repository configuration cannot override trust roots, keys, environment allowlists, or the worktree root.
