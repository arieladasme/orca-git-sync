// Contrato tipado compartido entre el worker (src/worker.ts) y el panel (src/panel.tsx).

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
    /** Devuelve el estado actual de sincronización del workspace activo y los demás repos locales. */
    'sync.getState': { input?: { locale?: string }; output: SyncSnapshot }
    /** Re-escanea estado Git local (sin red) de uno o todos los workspaces. */
    'sync.refresh': { input?: { workspaceId?: string }; output: SyncSnapshot }
    /** Ejecuta la acción principal o una acción Git puntual (fetch, push, pull, publish). */
    'sync.runAction': { input: RunActionInput; output: RunActionOutput }
    /** Limpia el último mensaje de error de un workspace. */
    'sync.clearError': { input: { workspaceId: string }; output: SyncSnapshot }
    /** Devuelve mensaje completo, archivos cambiados y diff del primer archivo de un commit. */
    'sync.getCommitDetail': { input: { workspaceId: string; hash: string }; output: CommitDetail }
    /** Devuelve el diff puntual de un archivo dentro de un commit. */
    'sync.getCommitFileDiff': {
      input: { workspaceId: string; hash: string; filePath: string }
      output: CommitFileDiff
    }
  }

  interface PluginPanelEvents {
    /** Publicado a todos los paneles abiertos cada vez que cambia el estado de sincronización. */
    'sync.updated': SyncSnapshot
  }
}
