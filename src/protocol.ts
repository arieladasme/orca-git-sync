// Typed contract shared between the worker (src/worker.ts) and the panel (panel/app.js).

export type RunnableGitAction = 'fetch' | 'push' | 'pull' | 'publish'

export type SyncAction =
  | RunnableGitAction
  | 'diverged'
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
  detached: boolean
  action: SyncAction
  busyAction: RunnableGitAction | null
  lastFetchedAt: number | null
  lastCheckedAt: number
  lastError: string | null
  pendingCommits: PendingCommit[]
}

export type SyncSnapshot = {
  activeWorkspaceId: string | null
  workspaces: WorkspaceSyncState[]
  languageSetting: 'auto' | 'en' | 'es' | 'ja' | 'zh'
  updatedAt: number
}

export type RunActionInput = {
  workspaceId: string
  action: 'primary' | RunnableGitAction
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
    /** Runs the primary action or a specific Git action (fetch, push, pull, publish). */
    'sync.runAction': { input: RunActionInput; output: RunActionOutput }
    /** Clears a workspace's last error message. */
    'sync.clearError': { input: { workspaceId: string }; output: SyncSnapshot }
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
