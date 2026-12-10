# Origin Sync for Orca

![Origin Sync cover](images/cover.png)

Inspired by GitHub Desktop's smart sync workflow, built natively for [Orca](https://github.com/stablyai/orca) — a dynamic status bar button and a compact right-sidebar panel for one-click **Fetch**, **Push**, **Pull**, and **Publish**, plus an inline commit diff viewer across all your local workspaces.

Not affiliated with GitHub.

## Features

- **Smart status bar button:** automatically adapts to the focused workspace (`Publish branch`, `Push origin ↑N`, `Pull origin ↓M`, `Diverged ↓M ↑N`, or `Fetch origin`) with a live tooltip showing when you last fetched.
- **Inspect commits before pushing:** click any pending commit to read its full message, browse changed files with minimalist line stats (`+42 -9`), and review unified diffs with red/green line tints and inline word-level highlights.
- **Multi-workspace overview:** see all open local Git workspaces with pending pushes, pulls, or unpublished branches and sync any of them in one click.
- **Instant agent refresh:** listens to `agent.status.changed` (`done`) so commits created by your coding agents appear immediately.
- **Theme & language aware:** follows Orca's light/dark theme (`--orca-*`) and UI language automatically — supports **English**, **Español**, **日本語**, and **中文** (with an optional override in Settings).
- **Zero external dependencies:** runs purely on Node's standard library and your local `git` binary.

| Multi-workspace & themes | Commit diff inspector |
|---|---|
| ![Multi-workspace panel](images/screenshot-panel.png) | ![Commit diff inspector](images/screenshot-diff.png) |

## State machine

Read via `git status --porcelain=v2 --branch --no-optional-locks` (local, no network):

| Local vs `origin` | Button | On click |
|---|---|---|
| No upstream branch | `Publish branch` | `git push -u origin HEAD` |
| Ahead (`+N`, `-0`) | `Push origin ↑N` | `git push` |
| Behind (`+0`, `-M`) | `Pull origin ↓M` | `git pull --ff-only` |
| Diverged (`+N`, `-M`) | `Diverged ↓M ↑N` | `git pull --rebase --autostash`; aborts on conflict leaving the repo untouched — **never force-pushes** |
| Up to date (`+0`, `-0`) | `Fetch origin` | `git fetch --prune origin` |

## Installation

From GitHub:

```sh
orca plugin install arieladasme/orca-git-sync
```

Or from the Orca Community Plugins catalog (once published):

```sh
orca plugin install arieladasme.git-sync
```

> Orca will show the plugin's permissions and ask you to confirm with `--approve <fingerprint>` on first install.

## Requirements

- Orca `>= 1.4.248`.
- `git` available on `PATH`.
- Git authentication already configured on your machine (Git Credential Manager, `gh auth setup-git`, or an SSH agent). The plugin sets `GIT_TERMINAL_PROMPT=0` so it never hangs on interactive prompts.

## Security & scope

- **Local repositories only** (`hostId === 'local'` or `null`). Remote SSH/runtime workspaces are skipped safely.
- **No tokens stored:** uses your system's existing Git credentials and redacts any credentials embedded in remote URLs if an error occurs.
- **No shell interpolation:** executes `git` via `child_process.execFile` with strict validation on commit hashes and remote names.
- **Never destructive:** never runs `--force` or `--force-with-lease`, and uses a per-workspace lock to prevent duplicate pushes.
- **Minimal permissions:** only requests `workspace:read`, `agent:read`, `notifications:show`, `storage:own`, and `settings:own`.

## Settings

- **Language (`language`):** `Same as Orca (Auto)` by default, or `English`, `Español`, `日本語`, `中文`.
- **Background auto-fetch (`autoFetchMinutes`):** default `5` minutes (`0` disables automatic fetches).
- **Notify after Push / Pull / Publish (`notifyOnSuccess`):** default `true`.

## Development

```sh
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin dev watch .
```

## License

[MIT](LICENSE)
