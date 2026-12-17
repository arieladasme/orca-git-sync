// Origin Sync worker: status bar, lightweight polling, Orca events and Git actions.
import { basename } from 'node:path'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import {
  buildStatusBarView,
  getCommitFileDiff,
  inspectCommitDetail,
  inspectGitRepo,
  execGit,
  isLocalHost,
  resolvePrimaryAction,
  runGitAction,
  sanitizeGitError
} from './git'
import {
  credentialArgs,
  forgetAccount,
  ghLogins,
  isSafeLogin,
  knownAccount,
  pinnedAccount,
  repoAccount,
  setPinnedAccounts,
  tokenFor
} from './account'
import { headBranchFromUpstream, isGhAvailable, lookupPullRequest } from './github'
import { actionDoneMessage, resolveLang, STRINGS, type Lang } from './i18n'
import type {
  RunnableGitAction,
  PullRequestInfo,
  SyncSnapshot,
  WorkspaceSyncState
} from './protocol'

const STATUS_BAR_ID = 'git-sync-status'
const STORAGE_LAST_FETCHED = 'lastFetchedByPath'
// GitHub account chosen in the panel, by repo path.
const STORAGE_ACCOUNTS = 'githubAccountByPath'
const LOCAL_POLL_MS = 15_000
const AGENT_DONE_DEBOUNCE_MS = 400
// Actions that change history worth a desktop notification; quick local fixes show panel feedback only.
// PR lookups hit the network through gh: cache per branch, poll faster only while CI runs.
const PR_TTL_MS = 60_000
const PR_PENDING_TTL_MS = 20_000
// gh failing (not GitHub, signed out, offline) rarely fixes itself quickly: back off.
const PR_ERROR_TTL_MS = 5 * 60_000
// Entries for branches not looked at in this long are dropped.
const PR_CACHE_MAX_AGE_MS = 30 * 60_000
const PR_REFRESH_AFTER: ReadonlySet<RunnableGitAction> = new Set(['push', 'publish', 'pull', 'create-pr'])
const NOTIFY_ON_SUCCESS: ReadonlySet<RunnableGitAction> = new Set(['push', 'pull', 'publish', 'update-default'])

type HostWorkspace = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
}

let cleanupFn: (() => void) | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const disposables: Disposable[] = []
  const states = new Map<string, WorkspaceSyncState>()
  const busyByWorkspace = new Map<string, RunnableGitAction>()
  const lastErrorByWorkspace = new Map<string, string>()
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  // Keyed by `${path}\0${branch}`; value null = gh could not resolve this repo (hide the feature).
  const prCache = new Map<string, { github: { pr: PullRequestInfo | null } | null; checkedAt: number }>()
  const prLookups = new Set<string>()
  // Forced refreshes requested while a lookup was in flight; re-run once it finishes.
  const prForceQueued = new Set<string>()
  let lastPrError: string | null = null
  let githubLogins: string[] = []
  // First scan of every workspace; runs after activation so the worker is ready in time.
  let initialScan: Promise<SyncSnapshot> | null = null
  let pullRequestsEnabled = true

  let activeWorkspaceId: string | null = null
  let lastFetchedByPath: Record<string, number> = {}
  let hostLocale: string | null = null
  let languageSetting: 'auto' | 'en' | 'es' | 'ja' | 'zh' = 'auto'
  let autoFetchTimer: ReturnType<typeof setInterval> | null = null
  let localPollTimer: ReturnType<typeof setInterval> | null = null
  let disposed = false

  function currentLang(): Lang {
    return resolveLang(languageSetting, hostLocale)
  }

  async function loadPersistedFetches(): Promise<void> {
    try {
      const stored = await orca.storage.get(STORAGE_LAST_FETCHED)
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        const clean: Record<string, number> = {}
        for (const [key, val] of Object.entries(stored)) {
          if (typeof val === 'number' && Number.isFinite(val)) {
            clean[key] = val
          }
        }
        lastFetchedByPath = clean
      }
    } catch (err) {
      orca.log(`No se pudo leer historial de fetch: ${sanitizeGitError(err)}`)
    }
  }

  async function savePersistedFetches(): Promise<void> {
    try {
      await orca.storage.set(STORAGE_LAST_FETCHED, lastFetchedByPath)
    } catch (err) {
      orca.log(`No se pudo guardar historial de fetch: ${sanitizeGitError(err)}`)
    }
  }

  async function loadPinnedAccounts(): Promise<void> {
    try {
      const stored = await orca.storage.get(STORAGE_ACCOUNTS)
      const clean: Record<string, string> = {}
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const [key, val] of Object.entries(stored)) {
          if (isSafeLogin(val)) clean[key] = val
        }
      }
      setPinnedAccounts(clean)
    } catch (err) {
      orca.log(`Could not read pinned accounts: ${sanitizeGitError(err)}`)
    }
  }

  function snapshot(): SyncSnapshot {
    const list = Array.from(states.values()).sort((a, b) => {
      if (a.workspaceId === activeWorkspaceId) return -1
      if (b.workspaceId === activeWorkspaceId) return 1
      const projectCmp = (a.project ?? a.name).localeCompare(b.project ?? b.name)
      if (projectCmp !== 0) return projectCmp
      return (a.branch ?? a.name).localeCompare(b.branch ?? b.name)
    })
    return {
      activeWorkspaceId,
      workspaces: list,
      languageSetting,
      githubLogins,
      updatedAt: Date.now()
    }
  }

  async function updateStatusBar(): Promise<void> {
    if (disposed || !orca.host.has('statusBar.update')) return
    const activeState = activeWorkspaceId ? (states.get(activeWorkspaceId) ?? null) : null
    const view = buildStatusBarView(activeState, Date.now(), currentLang())
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        visible: view.visible,
        icon: view.icon,
        text: view.text,
        tone: view.tone,
        tooltip: view.tooltip
      })
    } catch {
      // May be unavailable outside desktop or in tests without a status bar.
    }
  }

  function broadcast(): void {
    if (disposed) return
    orca.panels.post('sync.updated', snapshot())
    void updateStatusBar()
  }

  function resolveProjectName(ws: HostWorkspace, projectsById: Map<string, string>): string {
    if (ws.project && ws.project.trim()) return ws.project.trim()
    if (ws.projectId) {
      const fromCatalog = projectsById.get(ws.projectId)
      if (fromCatalog) return fromCatalog
    }
    const folderName = basename(ws.path || '')
    return folderName || ws.name
  }

  async function inspectWorkspace(
    ws: HostWorkspace,
    projectsById: Map<string, string>
  ): Promise<WorkspaceSyncState> {
    const now = Date.now()
    const busyAction = busyByWorkspace.get(ws.id) ?? null
    const previousError = lastErrorByWorkspace.get(ws.id) ?? null
    const projectName = resolveProjectName(ws, projectsById)

    if (!isLocalHost(ws.hostId)) {
      return {
        workspaceId: ws.id,
        name: ws.name,
        project: projectName,
        path: ws.path,
        hostId: ws.hostId,
        supported: false,
        isGitRepo: false,
        branch: ws.branch,
        upstream: null,
        remoteName: null,
        ahead: 0,
        behind: 0,
        dirtyCount: 0,
        dirtyFiles: [],
        detached: false,
        action: 'unsupported',
        busyAction,
        lastFetchedAt: lastFetchedByPath[ws.path] ?? null,
        lastCheckedAt: now,
        lastError: null,
        pendingCommits: [],
        conflictedFiles: [],
        operation: null,
        autostash: null,
        defaultRef: null,
        behindDefault: 0,
        aheadOfDefault: 0,
        githubAccount: null,
        githubAccountPin: null,
        github: null
      }
    }

    const inspected = await inspectGitRepo(ws.path)
    return {
      workspaceId: ws.id,
      name: ws.name,
      project: projectName,
      path: ws.path,
      hostId: ws.hostId,
      supported: true,
      isGitRepo: inspected.isGitRepo,
      branch: inspected.branch ?? ws.branch,
      upstream: inspected.upstream,
      remoteName: inspected.remoteName,
      ahead: inspected.ahead,
      behind: inspected.behind,
      dirtyCount: inspected.dirtyCount,
      dirtyFiles: inspected.dirtyFiles,
      detached: inspected.detached,
      action: inspected.action,
      busyAction,
      lastFetchedAt: lastFetchedByPath[ws.path] ?? null,
      lastCheckedAt: now,
      lastError: inspected.error ?? previousError,
      pendingCommits: inspected.pendingCommits,
      conflictedFiles: inspected.conflictedFiles,
      operation: inspected.operation,
      autostash: inspected.autostash,
      defaultRef: inspected.defaultRef,
      behindDefault: inspected.behindDefault,
      aheadOfDefault: inspected.aheadOfDefault,
      githubAccount: knownAccount(ws.path),
      githubAccountPin: pinnedAccount(ws.path),
      github:
        pullRequestsEnabled && inspected.branch
          ? (prCache.get(prKey(ws.path, inspected.branch))?.github ?? null)
          : null
    }
  }

  async function refreshAll(onlyWorkspaceId?: string): Promise<SyncSnapshot> {
    let listed: HostWorkspace[] = []
    try {
      const result = await orca.host.call('workspace.list')
      listed = result.workspaces
    } catch (err) {
      orca.log(`Error al listar workspaces: ${sanitizeGitError(err)}`)
      return snapshot()
    }

    const projectsById = new Map<string, string>()
    if (orca.host.has('project.list')) {
      try {
        const res = await orca.host.call('project.list')
        for (const proj of res.projects) {
          if (proj.id && proj.name) projectsById.set(proj.id, proj.name)
        }
      } catch {
        // If project.list fails or is unavailable, resolveProjectName falls back to ws.project or basename(path).
      }
    }

    // Sync active context if we don't have an ID yet.
    if (!activeWorkspaceId) {
      try {
        const ctx = await orca.host.call('workspace.readContext')
        if (ctx?.workspaceId) {
          activeWorkspaceId = ctx.workspaceId
        } else if (ctx) {
          const match = listed.find(
            (w) => w.name === ctx.displayName && (w.branch === ctx.branch || !ctx.branch)
          )
          if (match) activeWorkspaceId = match.id
        }
      } catch {
        // No focused workspace yet.
      }
    }

    const activeIds = new Set(listed.map((w) => w.id))
    for (const id of Array.from(states.keys())) {
      if (!activeIds.has(id)) {
        states.delete(id)
        lastErrorByWorkspace.delete(id)
      }
    }

    const targets = onlyWorkspaceId
      ? listed.filter((w) => w.id === onlyWorkspaceId)
      : listed

    // Unbounded parallel scan of listed workspaces (typically <20).
    // If this grows past ~50, cap concurrency with a small worker queue.
    await Promise.all(
      targets.map(async (ws) => {
        const next = await inspectWorkspace(ws, projectsById)
        states.set(ws.id, next)
      })
    )

    broadcast()
    if (activeWorkspaceId) void refreshPullRequest(activeWorkspaceId)
    return snapshot()
  }

  function prKey(path: string, branch: string): string {
    return `${path}\0${branch}`
  }

  /** Looks up the active branch's PR in the background (TTL-cached) and broadcasts the result. */
  async function refreshPullRequest(workspaceId: string, force = false): Promise<void> {
    const ws = states.get(workspaceId)
    if (!ws || !ws.supported || !ws.isGitRepo || !ws.branch) return

    // Setting first, so turning it off hides the PR right away.
    const { pullRequests } = await readSettings()
    const head = headBranchFromUpstream(ws.upstream, ws.remoteName)
    if (!pullRequests || !head || !(await isGhAvailable())) {
      applyPullRequest(workspaceId, ws.branch, null)
      return
    }

    const key = prKey(ws.path, ws.branch)
    if (prLookups.has(key)) {
      if (force) prForceQueued.add(key)
      return
    }
    const cached = prCache.get(key)
    const ttl =
      cached?.github === null
        ? PR_ERROR_TTL_MS
        : cached?.github?.pr?.checks === 'pending'
          ? PR_PENDING_TTL_MS
          : PR_TTL_MS
    if (!force && cached && Date.now() - cached.checkedAt < ttl) return

    prLookups.add(key)
    let github: { pr: PullRequestInfo | null } | null
    try {
      // Local HEAD lets stale checks from the previous commit show as pending right after a push.
      const sha = await execGit(ws.path, ['rev-parse', 'HEAD'], 5_000).then((o) => o.trim(), () => undefined)
      github = { pr: await lookupPullRequest(ws.path, head, sha, await repoToken(ws.path, ws.remoteName)) }
      lastPrError = null
    } catch (err) {
      // Not a GitHub remote, signed out, offline...: hide the feature for this branch for a while.
      const reason = sanitizeGitError(err)
      if (reason !== lastPrError) orca.log(`PR lookup skipped for ${ws.branch}: ${reason}`)
      lastPrError = reason
      github = null
    } finally {
      prLookups.delete(key)
    }
    prunePrCache()
    prCache.set(key, { github, checkedAt: Date.now() })
    applyPullRequest(workspaceId, ws.branch, github)

    if (prForceQueued.delete(key)) void refreshPullRequest(workspaceId, true)
  }

  /** Token of the repo's own GitHub account, or undefined to use gh's active one. */
  async function repoToken(path: string, remoteName: string | null): Promise<string | undefined> {
    const login = await repoAccount(path, remoteName)
    return login ? tokenFor(login).catch(() => undefined) : undefined
  }

  /** `git -c` flags for the repo's own account; [] keeps git's configured credentials. */
  async function repoGitAuth(path: string, remoteName: string | null): Promise<string[]> {
    const login = await repoAccount(path, remoteName)
    return login ? credentialArgs(login).catch(() => []) : []
  }

  function prunePrCache(): void {
    const cutoff = Date.now() - PR_CACHE_MAX_AGE_MS
    for (const [key, entry] of prCache) {
      if (entry.checkedAt < cutoff) prCache.delete(key)
    }
  }

  function applyPullRequest(
    workspaceId: string,
    branch: string,
    github: { pr: PullRequestInfo | null } | null
  ): void {
    const current = states.get(workspaceId)
    // The branch may have changed while gh was running; drop stale answers.
    if (!current || current.branch !== branch) return
    if (JSON.stringify(current.github) === JSON.stringify(github)) return
    states.set(workspaceId, { ...current, github })
    broadcast()
  }

  async function notify(title: string, body: string): Promise<void> {
    try {
      await orca.host.call('notifications.show', { title, body })
    } catch {
      // Notifications are best-effort; they must never fail the Git action.
    }
  }

  async function readSettings(): Promise<{
    autoFetchMinutes: number
    notifyOnSuccess: boolean
    pullRequests: boolean
    language: 'auto' | 'en' | 'es' | 'ja' | 'zh'
  }> {
    try {
      const raw = await orca.settings.get()
      const mins = typeof raw.autoFetchMinutes === 'number' ? raw.autoFetchMinutes : 5
      const notifySuccess = typeof raw.notifyOnSuccess === 'boolean' ? raw.notifyOnSuccess : true
      const pullRequests = typeof raw.pullRequests === 'boolean' ? raw.pullRequests : true
      const rawLang = raw.language
      const language =
        rawLang === 'en' || rawLang === 'es' || rawLang === 'ja' || rawLang === 'zh'
          ? rawLang
          : 'auto'
      languageSetting = language
      pullRequestsEnabled = pullRequests
      return {
        autoFetchMinutes: Math.max(0, Math.min(60, Math.floor(mins))),
        notifyOnSuccess: notifySuccess,
        pullRequests,
        language
      }
    } catch {
      return { autoFetchMinutes: 5, notifyOnSuccess: true, pullRequests: true, language: 'auto' }
    }
  }

  async function executeAction(
    workspaceId: string,
    requested: 'primary' | RunnableGitAction,
    silent = false,
    target?: string
  ): Promise<{ ok: boolean; message: string; snapshot: SyncSnapshot }> {
    const t = STRINGS[currentLang()]
    let current = states.get(workspaceId)
    if (!current) {
      await refreshAll(workspaceId)
      current = states.get(workspaceId)
    }

    if (!current) {
      return { ok: false, message: t.notFoundError, snapshot: snapshot() }
    }

    if (!current.supported || !current.isGitRepo) {
      return { ok: false, message: t.unsupportedError, snapshot: snapshot() }
    }

    if (busyByWorkspace.has(workspaceId)) {
      return { ok: false, message: t.busyError, snapshot: snapshot() }
    }

    const resolved: RunnableGitAction | null =
      requested === 'primary' ? resolvePrimaryAction(current.action) : requested

    if (!resolved) {
      const message =
        current.action === 'conflicted'
          ? t.conflictedMsg
          : current.action === 'no-remote'
            ? t.noRemoteMsg
            : t.detachedMsg
      if (!silent) {
        await notify(t.manualRequiredTitle, `${current.project || current.name}: ${message}`)
      }
      return { ok: false, message, snapshot: snapshot() }
    }

    busyByWorkspace.set(workspaceId, resolved)
    lastErrorByWorkspace.delete(workspaceId)
    states.set(workspaceId, { ...current, busyAction: resolved, lastError: null })
    broadcast()

    try {
      // The repo's own GitHub account, used for this command only (nothing is written to the repo).
      const ghToken = await repoToken(current.path, current.remoteName)
      const gitAuth = await repoGitAuth(current.path, current.remoteName)
      await runGitAction(current.path, resolved, current.remoteName, target, ghToken, gitAuth)
      // Only network sync actions refresh "last fetched"; local recovery actions don't contact the remote.
      if (resolved === 'fetch' || resolved === 'pull' || resolved === 'push' || resolved === 'publish') {
        lastFetchedByPath[current.path] = Date.now()
        await savePersistedFetches()
      }
      busyByWorkspace.delete(workspaceId)
      await refreshAll(workspaceId)

      if (PR_REFRESH_AFTER.has(resolved)) void refreshPullRequest(workspaceId, true)
      const updated = states.get(workspaceId)
      const message = actionDoneMessage(
        currentLang(),
        resolved,
        updated?.remoteName ?? current.remoteName ?? 'origin',
        updated?.branch ?? current.branch
      )
      if (!silent && NOTIFY_ON_SUCCESS.has(resolved)) {
        const { notifyOnSuccess } = await readSettings()
        if (notifyOnSuccess) {
          await notify('Origin Sync', `${current.project || current.name}: ${message}`)
        }
      }
      return { ok: true, message, snapshot: snapshot() }
    } catch (err) {
      let reason = sanitizeGitError(err)
      busyByWorkspace.delete(workspaceId)
      lastErrorByWorkspace.set(workspaceId, reason)
      await refreshAll(workspaceId)
      const after = states.get(workspaceId)
      if (after?.action === 'conflicted') {
        // The conflicts callout already explains this, localized; don't stack a raw git error on it.
        reason = t.conflictedMsg
        lastErrorByWorkspace.delete(workspaceId)
        states.set(workspaceId, { ...after, lastError: null })
        broadcast()
      }
      if (!silent) {
        await notify(t.errorTitle(resolved), `${current.project || current.name}: ${reason}`)
      }
      return { ok: false, message: reason, snapshot: snapshot() }
    }
  }

  function scheduleWorkspaceRefresh(workspaceId: string): void {
    const existing = debounceTimers.get(workspaceId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      debounceTimers.delete(workspaceId)
      if (!disposed) void refreshAll(workspaceId)
    }, AGENT_DONE_DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    debounceTimers.set(workspaceId, timer)
  }

  async function configureAutoFetch(): Promise<void> {
    if (autoFetchTimer) {
      clearInterval(autoFetchTimer)
      autoFetchTimer = null
    }
    const { autoFetchMinutes } = await readSettings()
    if (autoFetchMinutes <= 0 || disposed) return

    autoFetchTimer = setInterval(() => {
      if (disposed || !activeWorkspaceId) return
      const active = states.get(activeWorkspaceId)
      if (!active || !active.supported || !active.isGitRepo || !active.remoteName) return
      if (busyByWorkspace.has(activeWorkspaceId)) return
      void executeAction(activeWorkspaceId, 'fetch', true)
    }, autoFetchMinutes * 60_000)

    if (typeof autoFetchTimer.unref === 'function') autoFetchTimer.unref()
  }

  // Panel request handlers.
  disposables.push(
    orca.panels.handle('sync.getState', async (input) => {
      if (input && typeof input.locale === 'string' && input.locale.trim()) {
        const nextLocale = input.locale.trim()
        if (nextLocale !== hostLocale) {
          hostLocale = nextLocale
          void updateStatusBar()
        }
      }
      if (states.size === 0) {
        return initialScan ? initialScan.then(() => snapshot()) : refreshAll()
      }
      return snapshot()
    }),
    orca.panels.handle('sync.refresh', async (input) => refreshAll(input?.workspaceId)),
    orca.panels.handle('sync.runAction', async ({ workspaceId, action, target }) =>
      executeAction(workspaceId, action, false, target)
    ),
    orca.panels.handle('sync.clearError', async ({ workspaceId }) => {
      lastErrorByWorkspace.delete(workspaceId)
      const current = states.get(workspaceId)
      if (current) {
        states.set(workspaceId, { ...current, lastError: null })
        broadcast()
      }
      return snapshot()
    }),
    orca.panels.handle('sync.setAccount', async ({ workspaceId, login }) => {
      const current = states.get(workspaceId)
      if (!current || !current.supported || !current.isGitRepo) {
        throw new Error('Workspace unavailable.')
      }
      // '' = automatic; anything else must be an account signed in to gh.
      if (login !== '' && !(await ghLogins()).includes(login)) {
        throw new Error('Unknown GitHub account.')
      }
      const stored = await orca.storage.get(STORAGE_ACCOUNTS)
      const pins: Record<string, string> =
        stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, string>) } : {}
      if (login) pins[current.path] = login
      else delete pins[current.path]
      await orca.storage.set(STORAGE_ACCOUNTS, pins)
      await loadPinnedAccounts()
      forgetAccount(current.path)
      await repoAccount(current.path, current.remoteName)
      await refreshAll(workspaceId)
      void refreshPullRequest(workspaceId, true)
      return snapshot()
    }),
    orca.panels.handle('sync.getCommitDetail', async ({ workspaceId, hash }) => {
      let current = states.get(workspaceId)
      if (!current) {
        await refreshAll(workspaceId)
        current = states.get(workspaceId)
      }
      if (!current || !current.supported || !current.isGitRepo) {
        throw new Error('Workspace unavailable for commit inspection.')
      }
      return inspectCommitDetail(current.path, hash)
    }),
    orca.panels.handle('sync.getCommitFileDiff', async ({ workspaceId, hash, filePath }) => {
      const current = states.get(workspaceId)
      if (!current || !current.supported || !current.isGitRepo) {
        throw new Error('Workspace unavailable for reading diffs.')
      }
      return getCommitFileDiff(current.path, hash, filePath)
    })
  )

  // Commands (including the status bar button click).
  disposables.push(
    orca.commands.register('git.syncActive', async () => {
      if (!activeWorkspaceId) {
        await refreshAll()
      }
      if (!activeWorkspaceId) {
        return STRINGS[currentLang()].noFocusedSync
      }
      const res = await executeAction(activeWorkspaceId, 'primary')
      return res.message
    }),
    orca.commands.register('git.fetchActive', async () => {
      if (!activeWorkspaceId) {
        await refreshAll()
      }
      if (!activeWorkspaceId) {
        return STRINGS[currentLang()].noFocusedFetch
      }
      const res = await executeAction(activeWorkspaceId, 'fetch')
      return res.message
    })
  )

  // Orca event subscriptions.
  disposables.push(
    orca.events.on('workspace.changed', async ({ context }) => {
      activeWorkspaceId = context?.workspaceId ?? null
      await refreshAll(activeWorkspaceId ?? undefined)
    }),
    orca.events.on('workspace.created', async () => {
      await refreshAll()
    }),
    orca.events.on('workspace.removed', async () => {
      await refreshAll()
    }),
    orca.events.on('agent.status.changed', (payload) => {
      if (payload.state !== 'done') return
      const targetId = payload.workspaceListId ?? payload.workspaceId ?? activeWorkspaceId
      if (targetId) scheduleWorkspaceRefresh(targetId)
    }),
    orca.settings.onDidChange(async () => {
      await configureAutoFetch()
      broadcast()
    })
  )

  await loadPersistedFetches()
  await loadPinnedAccounts()
  void ghLogins().then((l) => {
    githubLogins = l
    broadcast()
  })
  await configureAutoFetch()
  // Not awaited: with many worktrees the scan outlasts Orca's 10 s ready deadline on a cold start.
  initialScan = refreshAll().catch((err) => {
    orca.log(`Initial scan failed: ${sanitizeGitError(err)}`)
    return snapshot()
  })

  localPollTimer = setInterval(() => {
    if (!disposed && activeWorkspaceId && !busyByWorkspace.has(activeWorkspaceId)) {
      void refreshAll(activeWorkspaceId)
    }
  }, LOCAL_POLL_MS)
  if (typeof localPollTimer.unref === 'function') localPollTimer.unref()

  cleanupFn = () => {
    disposed = true
    if (autoFetchTimer) clearInterval(autoFetchTimer)
    if (localPollTimer) clearInterval(localPollTimer)
    for (const timer of debounceTimers.values()) clearTimeout(timer)
    debounceTimers.clear()
    for (const d of disposables) d.dispose()
  }
}

export function deactivate(): void {
  if (cleanupFn) {
    cleanupFn()
    cleanupFn = null
  }
}
