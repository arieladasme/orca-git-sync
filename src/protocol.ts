// Typed contract shared between the worker (src/worker.ts) and the panel (panel/app.js).

export type SyncGitAction = 'fetch' | 'push' | 'pull' | 'publish'

/** Recovery actions: local except `update-default`, which merges the already-fetched default branch. */
export type RecoveryGitAction =
  | 'update-default'
  | 'stash-restore'
  | 'stash-discard'
  | 'resolve-mine'
  | 'resolve-incoming'
  | 'abort-operation'
  | 'create-pr'
  | 'undo-commit'

export type RunnableGitAction = SyncGitAction | RecoveryGitAction

export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

export type PullRequestChecks = 'none' | 'pending' | 'success' | 'failure'

export type PullRequestInfo = {
  number: number
  url: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
  checks: PullRequestChecks
  passed: number
  failed: number
  pending: number
}

/** `status`: `?` untracked, `U` conflicted, else the porcelain letter (M, A, D, R, C, T). */
export type DirtyFile = { status: string; path: string }

export type StashEntry = {
  hash: string
  timestampMs: number
}

export type SyncAction =
  | SyncGitAction
  | 'diverged'
  | 'conflicted'
  | 'no-remote'
  | 'detached'
  | 'unsupported'
  | 'error'

export type PendingCommit = {
  hash: string
  subject: string
  author: string
  timestampMs: number
}

export type CommitFileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U'

export type CommitFileChange = {
  path: string
  oldPath: string | null
  status: CommitFileStatus
  added: number
  deleted: number
  binary: boolean
}

export type DiffSegment = {
  text: string
  emph: boolean
}

export type DiffLine = {
  kind: 'hunk' | 'ctx' | 'add' | 'del' | 'meta'
  oldLine: number | null
  newLine: number | null
  segments: DiffSegment[]
}

export type CommitDetail = {
  hash: string
  subject: string
  body: string
  author: string
  timestampMs: number
  totalAdded: number
  totalDeleted: number
  files: CommitFileChange[]
  selectedFile: string | null
  diff: string
  diffLines: DiffLine[]
  diffTruncated: boolean
}

export type CommitFileDiff = {
  filePath: string
  diff: string
  lines: DiffLine[]
  truncated: boolean
}

export type WorkspaceSyncState = {
  workspaceId: string
  name: string
  project: string | null
  path: string
  hostId: string | null
  supported: boolean
  isGitRepo: boolean
  branch: string | null
  upstream: string | null
  remoteName: string | null
  ahead: number
  behind: number
  dirtyCount: number
  /** First uncommitted files (capped), for the panel's expandable list. */
  dirtyFiles: DirtyFile[]
  detached: boolean
  action: SyncAction
  busyAction: RunnableGitAction | null
  lastFetchedAt: number | null
  lastCheckedAt: number
  lastError: string | null
  pendingCommits: PendingCommit[]
  /** Files with conflict markers (e.g. after re-applying an autostash). */
  conflictedFiles: string[]
  /** Merge, rebase, cherry-pick or revert in progress, started outside the plugin. */
  operation: GitOperation | null
  /** Latest stash created by `--autostash`, offered for restore/discard. */
  autostash: StashEntry | null
  /** Remote default branch, e.g. `origin/main`. */
  defaultRef: string | null
  /** Commits on `defaultRef` missing from HEAD (0 when tracking it or on a long-lived branch). */
  behindDefault: number
  /** Commits on HEAD missing from `defaultRef` (0 when tracking it or on a long-lived branch): there is something to PR. */
  aheadOfDefault: number
  /**
   * GitHub pull request for the current branch, via `gh`. `null` = unknown or unavailable (hide);
   * `{ pr: null }` = GitHub repo with no PR for this branch yet (offer to create one).
   */
  github: { pr: PullRequestInfo | null } | null
  /** GitHub account this repo syncs with (panel pin, `git config orca-sync.account` or detected); null = gh's active one. */
  githubAccount: string | null
  /** Account pinned from the panel (plugin storage, not the repo); null = automatic. */
  githubAccountPin: string | null
}

export type SyncSnapshot = {
  activeWorkspaceId: string | null
  workspaces: WorkspaceSyncState[]
  languageSetting: 'auto' | 'en' | 'es' | 'ja' | 'zh'
  /** gh logins on github.com; the panel drops them as branch prefixes (`login/name`). */
  githubLogins: string[]
  updatedAt: number
}

export type RunActionInput = {
  workspaceId: string
  action: 'primary' | RunnableGitAction
  /** File path for resolve actions, stash hash for stash actions, expected default ref for `update-default` and `create-pr`. */
  target?: string
}

export type RunActionOutput = {
  ok: boolean
  message: string
  snapshot: SyncSnapshot
}

declare module 'orca' {
  interface PluginRequests {
    /** Returns the current sync state of the active workspace and other local repos. */
    'sync.getState': { input?: { locale?: string }; output: SyncSnapshot }
    /** Re-scans local Git state (no network) for one or all workspaces. */
    'sync.refresh': { input?: { workspaceId?: string }; output: SyncSnapshot }
    /** Runs the primary action or a specific Git action (sync or local recovery). */
    'sync.runAction': { input: RunActionInput; output: RunActionOutput }
    /** Clears a workspace's last error message. */
    'sync.clearError': { input: { workspaceId: string }; output: SyncSnapshot }
    /** Pins the repo's GitHub account in the plugin's storage; '' goes back to automatic. */
    'sync.setAccount': { input: { workspaceId: string; login: string }; output: SyncSnapshot }
    /** Returns a commit's full message, changed files and the first file's diff. */
    'sync.getCommitDetail': { input: { workspaceId: string; hash: string }; output: CommitDetail }
    /** Returns the diff of a single file within a commit. */
    'sync.getCommitFileDiff': {
      input: { workspaceId: string; hash: string; filePath: string }
      output: CommitFileDiff
    }
  }

  interface PluginPanelEvents {
    /** Broadcast to all open panels whenever sync state changes. */
    'sync.updated': SyncSnapshot
  }
}
