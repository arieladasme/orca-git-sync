// Operaciones Git locales sin intérprete de shell (execFile), seguras contra cuelgues e inyección.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { parseUnifiedDiff } from './diff'
import { formatRelativeTime, STRINGS, type Lang } from './i18n'
import type {
  CommitDetail,
  CommitFileChange,
  CommitFileDiff,
  CommitFileStatus,
  DiffLine,
  PendingCommit,
  RunnableGitAction,
  SyncAction,
  WorkspaceSyncState
} from './protocol'

const execFileAsync = promisify(execFile)

const READ_TIMEOUT_MS = 15_000
const NETWORK_TIMEOUT_MS = 60_000
const MAX_BUFFER_BYTES = 2 * 1024 * 1024
const MAX_DIFF_CHARS = 40_000
const MAX_DIFF_LINES = 500
const SAFE_REMOTE_PATTERN = /^[A-Za-z0-9._-]+$/
const SAFE_HASH_PATTERN = /^[0-9a-f]{4,40}$/i

// Variables que impiden prompts interactivos que colgarían el worker.
const SAFE_GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_OPTIONAL_LOCKS: '0'
}

export type ParsedStatusV2 = {
  oid: string | null
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  dirtyCount: number
  detached: boolean
}

export type RepoInspection = {
  isGitRepo: boolean
  branch: string | null
  upstream: string | null
  remoteName: string | null
  ahead: number
  behind: number
  dirtyCount: number
  detached: boolean
  action: SyncAction
  pendingCommits: PendingCommit[]
  error: string | null
}

export function isLocalHost(hostId: string | null): boolean {
  return hostId === null || hostId === 'local'
}

export function isSafeRemoteName(name: string | null | undefined): name is string {
  return typeof name === 'string' && name.length > 0 && !name.startsWith('-') && SAFE_REMOTE_PATTERN.test(name)
}

export function isSafeCommitHash(hash: string | null | undefined): hash is string {
  return typeof hash === 'string' && SAFE_HASH_PATTERN.test(hash)
}

/** Limpia errores de Git redactando posibles credenciales embebidas en URLs remotas. */
export function sanitizeGitError(err: unknown): string {
  const raw =
    typeof err === 'object' && err !== null && 'stderr' in err && typeof err.stderr === 'string' && err.stderr.trim()
      ? err.stderr
      : err instanceof Error
        ? err.message
        : String(err)

  const redacted = raw.replace(/(https?:\/\/)[^@\s/]+@/gi, '$1***@')
  const firstMeaningful = redacted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 2)
    .join(' — ')

  const clean = firstMeaningful || 'Error desconocido al ejecutar Git.'
  return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean
}

/** Parsea la salida de `git status --porcelain=v2 --branch`. */
export function parsePorcelainV2(stdout: string): ParsedStatusV2 {
  let oid: string | null = null
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  let dirtyCount = 0
  let detached = false

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue

    if (rawLine.startsWith('# branch.oid ')) {
      const value = rawLine.slice('# branch.oid '.length).trim()
      oid = value === '(initial)' ? null : value
      continue
    }

    if (rawLine.startsWith('# branch.head ')) {
      const value = rawLine.slice('# branch.head '.length).trim()
      if (value === '(detached)') {
        detached = true
        branch = null
      } else {
        branch = value
      }
      continue
    }

    if (rawLine.startsWith('# branch.upstream ')) {
      upstream = rawLine.slice('# branch.upstream '.length).trim() || null
      continue
    }

    if (rawLine.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(rawLine)
      if (match) {
        ahead = Number(match[1])
        behind = Number(match[2])
      }
      continue
    }

    if (
      rawLine.startsWith('1 ') ||
      rawLine.startsWith('2 ') ||
      rawLine.startsWith('u ') ||
      rawLine.startsWith('? ')
    ) {
      dirtyCount += 1
    }
  }

  return { oid, branch, upstream, ahead, behind, dirtyCount, detached }
}

/** Máquina de estados estilo GitHub Desktop. */
export function computeSyncAction(parsed: ParsedStatusV2, remoteName: string | null): SyncAction {
  if (parsed.detached || !parsed.branch) return 'detached'
  if (!remoteName) return 'no-remote'
  if (!parsed.upstream) return 'publish'
  if (parsed.ahead > 0 && parsed.behind > 0) return 'diverged'
  if (parsed.ahead > 0) return 'push'
  if (parsed.behind > 0) return 'pull'
  return 'fetch'
}

export function resolvePrimaryAction(action: SyncAction): RunnableGitAction | null {
  if (action === 'publish' || action === 'push' || action === 'pull' || action === 'fetch') {
    return action
  }
  if (action === 'diverged') return 'pull'
  return null
}

async function execGit(cwd: string, args: string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: SAFE_GIT_ENV,
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true
  })
  return stdout
}

async function detectRemoteName(repoPath: string, upstream: string | null): Promise<string | null> {
  if (upstream) {
    const slash = upstream.indexOf('/')
    if (slash > 0) {
      const candidate = upstream.slice(0, slash)
      if (isSafeRemoteName(candidate)) return candidate
    }
  }

  const stdout = await execGit(repoPath, ['--no-optional-locks', 'remote'], READ_TIMEOUT_MS)
  const remotes = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => isSafeRemoteName(line))

  if (remotes.includes('origin')) return 'origin'
  return remotes[0] ?? null
}

async function listPendingCommits(
  repoPath: string,
  upstream: string | null,
  limit = 10
): Promise<PendingCommit[]> {
  const format = '%h%x1f%s%x1f%an%x1f%ct'
  const args = upstream
    ? ['--no-optional-locks', 'log', `${upstream}..HEAD`, '-n', String(limit), `--format=${format}`]
    : ['--no-optional-locks', 'log', 'HEAD', '-n', String(limit), '--not', '--remotes', `--format=${format}`]

  try {
    const stdout = await execGit(repoPath, args, READ_TIMEOUT_MS)
    const commits: PendingCommit[] = []
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue
      const [hash, subject, author, epochStr] = line.split('\x1f')
      if (!hash) continue
      const epochSec = Number(epochStr)
      commits.push({
        hash,
        subject: subject || '(sin mensaje)',
        author: author || 'Desconocido',
        timestampMs: Number.isFinite(epochSec) ? epochSec * 1000 : Date.now()
      })
    }
    return commits
  } catch {
    // Repositorio recién inicializado sin commits (HEAD aún no existe).
    return []
  }
}

/** Inspecciona el estado local de un repositorio Git sin tocar la red. */
export async function inspectGitRepo(repoPath: string): Promise<RepoInspection> {
  if (!repoPath || !existsSync(repoPath)) {
    return {
      isGitRepo: false,
      branch: null,
      upstream: null,
      remoteName: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      detached: false,
      action: 'unsupported',
      pendingCommits: [],
      error: 'La carpeta del workspace no existe en este equipo.'
    }
  }

  try {
    const statusOut = await execGit(
      repoPath,
      ['--no-optional-locks', 'status', '--porcelain=v2', '--branch'],
      READ_TIMEOUT_MS
    )
    const parsed = parsePorcelainV2(statusOut)
    const remoteName = await detectRemoteName(repoPath, parsed.upstream)
    const action = computeSyncAction(parsed, remoteName)

    const shouldListCommits =
      parsed.oid !== null && (parsed.ahead > 0 || (action === 'publish' && Boolean(parsed.branch)))
    const pendingCommits = shouldListCommits
      ? await listPendingCommits(repoPath, parsed.upstream)
      : []

    return {
      isGitRepo: true,
      branch: parsed.branch,
      upstream: parsed.upstream,
      remoteName,
      ahead: parsed.ahead,
      behind: parsed.behind,
      dirtyCount: parsed.dirtyCount,
      detached: parsed.detached,
      action,
      pendingCommits,
      error: null
    }
  } catch (err) {
    const message = sanitizeGitError(err)
    const notGit = /not a git repository/i.test(message)
    return {
      isGitRepo: !notGit,
      branch: null,
      upstream: null,
      remoteName: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      detached: false,
      action: notGit ? 'unsupported' : 'error',
      pendingCommits: [],
      error: notGit ? null : message
    }
  }
}

function parseStatusCode(code: string): CommitFileStatus {
  const first = code.charAt(0).toUpperCase()
  if (first === 'A' || first === 'M' || first === 'D' || first === 'R' || first === 'C' || first === 'T') {
    return first
  }
  return 'U'
}

/** Parsea las salidas de `--name-status` y `--numstat` de `git show`. */
export function parseCommitFiles(nameStatusOut: string, numstatOut: string): CommitFileChange[] {
  const statusMap = new Map<string, { status: CommitFileStatus; oldPath?: string }>()
  for (const rawLine of nameStatusOut.split(/\r?\n/)) {
    if (!rawLine.trim()) continue
    const parts = rawLine.split('\t')
    const code = parts[0]
    if (!code) continue
    const status = parseStatusCode(code)
    if ((status === 'R' || status === 'C') && parts.length >= 3) {
      statusMap.set(parts[2], { status, oldPath: parts[1] })
    } else if (parts[1]) {
      statusMap.set(parts[1], { status })
    }
  }

  const files: CommitFileChange[] = []
  const seen = new Set<string>()

  for (const rawLine of numstatOut.split(/\r?\n/)) {
    if (!rawLine.trim()) continue
    const parts = rawLine.split('\t')
    if (parts.length < 3) continue
    const addedRaw = parts[0]
    const deletedRaw = parts[1]
    // En renames con -z desactivado git numstat puede venir como `old => new` o `{dir/old => dir/new}` o con tabs.
    const rawPath = parts.slice(2).join('\t')
    const binary = addedRaw === '-' || deletedRaw === '-'
    const added = binary ? 0 : Number(addedRaw) || 0
    const deleted = binary ? 0 : Number(deletedRaw) || 0

    let resolvedPath = rawPath
    let meta = statusMap.get(resolvedPath)
    if (!meta) {
      // Buscar coincidencia cuando numstat usa notación de rename con `=>`.
      for (const [candidate, info] of statusMap.entries()) {
        if (info.oldPath && rawPath.includes('=>') && rawPath.includes(candidate.split('/').pop() ?? '')) {
          resolvedPath = candidate
          meta = info
          break
        }
      }
    }

    seen.add(resolvedPath)
    files.push({
      path: resolvedPath,
      oldPath: meta?.oldPath ?? null,
      status: meta?.status ?? 'M',
      added,
      deleted,
      binary
    })
  }

  // Asegurar archivos que aparezcan solo en name-status (ej. cambios de modo sin líneas modificadas).
  for (const [path, meta] of statusMap.entries()) {
    if (seen.has(path)) continue
    files.push({
      path,
      oldPath: meta.oldPath ?? null,
      status: meta.status,
      added: 0,
      deleted: 0,
      binary: false
    })
  }

  return files
}

function trimDiffOutput(raw: string): { diff: string; lines: DiffLine[]; truncated: boolean } {
  const clean = raw.trimEnd()
  if (!clean) {
    return {
      diff: '(Sin diferencias de texto o archivo binario)',
      lines: [],
      truncated: false
    }
  }
  const truncatedByChars = clean.length > MAX_DIFF_CHARS
  const sliced = truncatedByChars ? clean.slice(0, MAX_DIFF_CHARS) : clean
  const parsed = parseUnifiedDiff(sliced)
  const truncatedByLines = parsed.length > MAX_DIFF_LINES
  const lines = truncatedByLines ? parsed.slice(0, MAX_DIFF_LINES) : parsed
  const truncated = truncatedByChars || truncatedByLines
  return {
    diff: truncated ? `${sliced}\n\n... [Diff truncado por tamaño]` : sliced,
    lines,
    truncated
  }
}

/** Obtiene el diff de un archivo específico dentro de un commit. */
export async function getCommitFileDiff(
  repoPath: string,
  hash: string,
  filePath: string
): Promise<CommitFileDiff> {
  if (!isSafeCommitHash(hash)) {
    throw new Error('Hash de commit inválido.')
  }
  if (!filePath || filePath.includes('\0')) {
    throw new Error('Ruta de archivo inválida.')
  }

  const raw = await execGit(
    repoPath,
    ['--no-optional-locks', 'show', '--format=', '--patch', '--unified=3', hash, '--', filePath],
    READ_TIMEOUT_MS
  )
  const { diff, lines, truncated } = trimDiffOutput(raw)
  return { filePath, diff, lines, truncated }
}

/** Obtiene mensaje completo, archivos modificados, totales y diff del primer archivo de un commit. */
export async function inspectCommitDetail(repoPath: string, hash: string): Promise<CommitDetail> {
  if (!isSafeCommitHash(hash)) {
    throw new Error('Hash de commit inválido.')
  }

  const [metaOut, nameStatusOut, numstatOut] = await Promise.all([
    execGit(
      repoPath,
      ['--no-optional-locks', 'show', '--no-patch', '--format=%h%x1f%s%x1f%b%x1f%an%x1f%ct', hash],
      READ_TIMEOUT_MS
    ),
    execGit(
      repoPath,
      ['--no-optional-locks', 'show', '--format=', '--name-status', '-M', hash],
      READ_TIMEOUT_MS
    ),
    execGit(
      repoPath,
      ['--no-optional-locks', 'show', '--format=', '--numstat', '-M', hash],
      READ_TIMEOUT_MS
    )
  ])

  const [shortHash, subject, body, author, epochStr] = metaOut.split('\x1f')
  const epochSec = Number((epochStr ?? '').trim())
  const files = parseCommitFiles(nameStatusOut, numstatOut)
  const totalAdded = files.reduce((sum, f) => sum + f.added, 0)
  const totalDeleted = files.reduce((sum, f) => sum + f.deleted, 0)

  const firstFile = files[0]?.path ?? null
  let diff = ''
  let diffLines: DiffLine[] = []
  let diffTruncated = false
  if (firstFile) {
    const fileDiff = await getCommitFileDiff(repoPath, hash, firstFile)
    diff = fileDiff.diff
    diffLines = fileDiff.lines
    diffTruncated = fileDiff.truncated
  }

  return {
    hash: (shortHash ?? hash).trim(),
    subject: (subject ?? '').trim() || '(sin mensaje)',
    body: (body ?? '').trim(),
    author: (author ?? '').trim() || 'Desconocido',
    timestampMs: Number.isFinite(epochSec) && epochSec > 0 ? epochSec * 1000 : Date.now(),
    totalAdded,
    totalDeleted,
    files,
    selectedFile: firstFile,
    diff,
    diffLines,
    diffTruncated
  }
}

/** Runs fetch, push, pull (--rebase --autostash) or publish on the local repo. Never uses --force. */
export async function runGitAction(
  repoPath: string,
  action: RunnableGitAction,
  remoteName: string | null
): Promise<void> {
  const remote = isSafeRemoteName(remoteName) ? remoteName : 'origin'

  switch (action) {
    case 'fetch':
      await execGit(repoPath, ['fetch', '--prune', remote], NETWORK_TIMEOUT_MS)
      return
    case 'push':
      await execGit(repoPath, ['push'], NETWORK_TIMEOUT_MS)
      return
    case 'pull':
      // No local commits = fast-forward; diverged = replay unpushed local commits on top of
      // the remote. Autostash protects uncommitted changes.
      try {
        await execGit(repoPath, ['pull', '--rebase', '--autostash'], NETWORK_TIMEOUT_MS)
      } catch (err) {
        // Conflict: abort so the repo is left as it was; the user resolves manually.
        await execGit(repoPath, ['rebase', '--abort'], READ_TIMEOUT_MS).catch(() => {})
        throw err
      }
      {
        // If re-applying the autostash conflicts, git exits 0 but leaves conflict markers
        // and keeps the changes in the stash: surface it instead of reporting success.
        const conflicted = (
          await execGit(repoPath, ['diff', '--name-only', '--diff-filter=U'], READ_TIMEOUT_MS)
        )
          .split(/\r?\n/)
          .filter(Boolean)
        if (conflicted.length > 0) {
          throw new Error(
            `Pull completed, but your uncommitted changes conflict in: ${conflicted.join(', ')}. ` +
              'Resolve the conflict markers; your original changes are kept in git stash.'
          )
        }
      }
      return
    case 'publish':
      await execGit(repoPath, ['push', '-u', remote, 'HEAD'], NETWORK_TIMEOUT_MS)
      return
  }
}

export function formatRelativeMinutes(
  timestampMs: number | null,
  nowMs = Date.now(),
  lang: Lang = 'es'
): string {
  return formatRelativeTime(timestampMs, lang, nowMs)
}

export type StatusBarView = {
  visible: boolean
  icon: 'branch' | 'refresh' | 'upload' | 'download' | 'warning'
  text: string
  tone: 'neutral' | 'accent' | 'warning' | 'danger'
  tooltip: string
}

/** Calcula la apariencia exacta del botón en la barra de estado de Orca. */
export function buildStatusBarView(
  state: WorkspaceSyncState | null,
  nowMs = Date.now(),
  lang: Lang = 'es'
): StatusBarView {
  const t = STRINGS[lang]
  if (!state || !state.supported || !state.isGitRepo) {
    return {
      visible: false,
      icon: 'branch',
      text: 'Origin Sync',
      tone: 'neutral',
      tooltip: t.noLocalRepoTooltip
    }
  }

  const repoLabel = state.project || state.name
  const branchLabel = state.branch ?? t.detachedHead
  const fetchedLabel = formatRelativeTime(state.lastFetchedAt, lang, nowMs)
  const remoteLabel = state.remoteName ?? 'origin'

  if (state.busyAction) {
    return {
      visible: true,
      icon: 'refresh',
      text: t.busyStatus[state.busyAction],
      tone: 'accent',
      tooltip: `${repoLabel} (${branchLabel}) · ${t.inProgressTooltip}`
    }
  }

  switch (state.action) {
    case 'publish':
      return {
        visible: true,
        icon: 'upload',
        text: t.publishBranch,
        tone: 'accent',
        tooltip: t.publishTooltip(repoLabel, branchLabel, remoteLabel)
      }
    case 'push':
      return {
        visible: true,
        icon: 'upload',
        text: t.pushLabel(remoteLabel, state.ahead),
        tone: 'accent',
        tooltip: t.pushTooltip(repoLabel, branchLabel, state.ahead, fetchedLabel)
      }
    case 'pull':
      return {
        visible: true,
        icon: 'download',
        text: t.pullLabel(remoteLabel, state.behind),
        tone: 'warning',
        tooltip: t.pullTooltip(repoLabel, branchLabel, state.behind, fetchedLabel)
      }
    case 'diverged':
      return {
        visible: true,
        icon: 'warning',
        text: t.divergedLabel(state.behind, state.ahead),
        tone: 'danger',
        tooltip: t.divergedTooltip(repoLabel, branchLabel, fetchedLabel)
      }
    case 'no-remote':
      return {
        visible: true,
        icon: 'branch',
        text: t.noRemote,
        tone: 'neutral',
        tooltip: t.noRemoteTooltip(repoLabel, branchLabel)
      }
    case 'detached':
      return {
        visible: true,
        icon: 'warning',
        text: t.detachedHead,
        tone: 'warning',
        tooltip: t.detachedTooltip(repoLabel)
      }
    case 'error':
      return {
        visible: true,
        icon: 'warning',
        text: t.gitError,
        tone: 'danger',
        tooltip: t.errorTooltip(repoLabel, branchLabel, state.lastError ?? t.gitError)
      }
    case 'fetch':
    default:
      return {
        visible: true,
        icon: 'refresh',
        text: t.fetchLabel(remoteLabel),
        tone: 'neutral',
        tooltip: t.fetchTooltip(repoLabel, branchLabel, fetchedLabel)
      }
  }
}
