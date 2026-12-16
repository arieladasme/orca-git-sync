# Origin Sync for Orca

![Origin Sync cover](images/cover.png)

Inspired by GitHub Desktop's smart sync workflow, built natively for [Orca](https://github.com/stablyai/orca) — a dynamic status bar button and a compact right-sidebar panel for one-click **Fetch**, **Push**, **Pull**, and **Publish**, plus an inline commit diff viewer across all your local workspaces.

Not affiliated with GitHub.

## Features

- **Smart status bar button:** automatically adapts to the focused workspace (`Publish branch`, `Push origin ↑N`, `Pull origin ↓M`, `Diverged ↓M ↑N`, or `Fetch origin`) with a live tooltip showing when you last fetched.
- **Inspect commits before pushing:** click any pending commit to read its full message, browse changed files with minimalist line stats (`+42 -9`), and review unified diffs with red/green line tints and inline word-level highlights.
- **Diverged branches, explained:** a diverged branch shows `↓5 to pull · ↑3 to push` with **Pull** as the main button and a collapsible *What does Pull do?* note. Pull rebases your unpushed commits on top and never pushes for you.
- **Uncommitted files at a glance:** click `N uncommitted` next to the branch to list those files with their status (`M`, `A`, `D`, `?`, …).
- **Conflict & stash recovery:** if your uncommitted changes clash with incoming ones, pick **Keep mine** or **Keep incoming** per file; the automatic stash stays listed under **Stashed changes** with **Restore** and a two-step **Discard**, so nothing is ever lost silently.
- **Update from main:** feature branches behind the remote default branch (e.g. Orca worktrees) get a one-click `Update from origin/main ↓N` (merge, never a rewrite of published history).
- **Pull requests & CI checks:** the active branch shows its GitHub pull request (`PR #128 · Open ✗ ✓5 ✗1 ●2`, click to open it) or a **Create pull request** button once the branch is published and has commits of its own. Other repos show a ✓/✗/● badge. Uses the [GitHub CLI](https://cli.github.com/) (`gh`) when installed and signed in, with the repo's own GitHub account (see below); hidden otherwise, and can be turned off in Settings. PRs from forks that reuse the branch name are ignored.
- **One GitHub account per repo:** with several accounts signed in to `gh`, each repo syncs with its own, never with `gh auth switch` (a global switch would race with agents working in other repos). The plugin picks the account that can push to the repo (or read it) and uses it for its own Fetch, Push, Pull and Publish only, through a credential helper passed to `git -c` (`gh auth token --user <login>`). **Nothing is written to your repo's `.git/config`**, so terminal git and agents keep their own credentials. PR lookups get that account's token through `GH_TOKEN`. The panel shows `@login`; to choose it yourself, pick it in that selector (saved in the plugin's own storage, not in the repo; *Auto* goes back to detection). `git config orca-sync.account <login>` also works (the plugin only reads it).
- **Multi-workspace overview:** other repos are sorted by urgency (*Needs attention*: diverged, conflicts, stash or errors; *To sync*: push/pull; *Not published* and *Up to date* collapsed), grouped by project, with `<login>/` branch prefixes dropped and a filter box past 15 repos. Sync any of them in one click.
- **Instant agent refresh:** listens to `agent.status.changed` (`done`) so commits created by your coding agents appear immediately.
- **Theme & language aware:** follows Orca's light/dark theme (`--orca-*`) and UI language automatically — supports **English**, **Español**, **日本語**, and **中文** (with an optional override in Settings).
- **Errors you can see:** any failure, including the ones that happen before git runs (a busy repo or a rejected request), shows up in the panel with a **Dismiss** button instead of a click that seems to do nothing.
- **Zero external dependencies:** runs purely on Node's standard library, your local `git` binary and, optionally, the GitHub CLI.

| Multi-workspace & themes | Commit diff inspector |
|---|---|
| ![Multi-workspace panel](images/screenshot-panel.png) | ![Commit diff inspector](images/screenshot-diff.png) |

## State machine

Read via `git status --porcelain=v2 --branch --no-optional-locks` (local, no network):

| Local vs `origin` | Button | On click |
|---|---|---|
| No upstream branch | `Publish branch` | `git push -u origin HEAD` |
| Ahead (`+N`, `-0`) | `Push origin ↑N` | `git push` |
| Behind (`+0`, `-M`) | `Pull origin ↓M` | `git pull --rebase --autostash` (fast-forward; uncommitted changes are stashed and re-applied) |
| Diverged (`+N`, `-M`) | `Diverged ↓M ↑N` | `git pull --rebase --autostash`; aborts on conflict leaving the repo untouched — **never force-pushes** |
| Up to date (`+0`, `-0`) | `Fetch origin` | `git fetch --prune origin` |
| Conflict markers or merge/rebase in progress | `Conflicts (N)` | Resolve per file from the panel (`checkout --ours/--theirs`), or abort a merge/rebase started elsewhere |

Extra actions in the panel:

| Condition | Action | Git |
|---|---|---|
| An autostash entry exists | `Restore` / `Discard` | `git stash pop` / `git stash drop` on that exact entry |
| Branch behind `origin/<default>` | `Update from origin/main ↓N` | `git merge --no-edit --autostash origin/main`; aborts on conflict. Not offered on long-lived branches (`main`, `develop`, `test`, `staging`, `production`, `release/*`, version branches like `13.0`) |
| Published branch, nothing to push, commits ahead of default, no PR | `Create pull request` | `gh pr create --fill --head <branch> --base <default>`; not offered on long-lived branches |
| Repo on github.com and 2+ accounts in `gh` | Use the repo's account (`@login` next to the branch) | `gh api repos/<owner>/<repo>` with each account's token (one that can push first), or the account picked in the panel, or your `orca-sync.account`; kept in memory, passed as `git -c` flags to each network command |
| Unpushed commits (commit list open) | `Undo last commit` (two-step confirm) | `git reset --soft HEAD~1`; refused if the commit is on any remote branch, is a merge or is the root commit |
| Branch has a PR | `PR #N · state · checks` | `gh pr list --head <branch> --state all --json …` (cached 60 s, 20 s while checks run, 5 min after a gh error; active workspace only) |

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
- Optional: [GitHub CLI](https://cli.github.com/) (`gh`), signed in, for pull requests, CI checks and one account per repo. With several accounts (`gh auth login` once per account), each repo uses its own; `gh auth switch` is never needed.
- Git authentication already configured on your machine (Git Credential Manager, `gh auth setup-git`, or an SSH agent). The plugin sets `GIT_TERMINAL_PROMPT=0` so it never hangs on interactive prompts.

## Security & scope

- **Local repositories only** (`hostId === 'local'` or `null`). Remote SSH/runtime workspaces are skipped safely.
- **Repo config:** read-only. It never writes to `.git/config`; the only key it reads is `orca-sync.account`. Versions 0.4.0 and 0.4.1 did write `orca-sync.account` and a `credential.https://github.com.helper` entry there; to remove them: `git config --local --unset-all credential.https://github.com.helper && git config --local --unset orca-sync.account`.
- **No tokens stored:** uses your system's existing Git credentials and redacts any credentials embedded in remote URLs if an error occurs. With several `gh` accounts, the helper asks gh for the token each time a command runs.
- **No shell interpolation:** executes `git` via `child_process.execFile` with strict validation on commit hashes and remote names.
- **Never destructive:** never runs `--force` or `--force-with-lease`, and uses a per-workspace lock to prevent duplicate pushes.
- **Minimal permissions:** only requests `workspace:read`, `agent:read`, `notifications:show`, `storage:own`, and `settings:own`.

## Settings

- **Language (`language`):** `Same as Orca (Auto)` by default, or `English`, `Español`, `日本語`, `中文`.
- **Background auto-fetch (`autoFetchMinutes`):** default `5` minutes (`0` disables automatic fetches).
- **Notify after Push / Pull / Publish (`notifyOnSuccess`):** default `true`.
- **GitHub pull requests (`pullRequests`):** default `true`. Shows the branch's PR and CI checks and offers to create one (needs `gh`).
- **GitHub account per repo:** not a setting: pick it in the `@login` selector next to the branch (shown with 2+ `gh` accounts), stored per repo in the plugin's storage. `git config orca-sync.account <login>` still pins it if you prefer (read only, lower priority). Without either, Origin Sync detects the account on each session.

## Development

```sh
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin dev watch .
```

`images/cover.png` and `images/screenshot-panel.png` are rendered from the real panel with demo data: `python tools/shots/render.py` (needs Playwright and Chrome).

## License

[MIT](LICENSE)
