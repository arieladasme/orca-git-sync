// Local Git operations via execFile (no shell), hardened against hangs and injection.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseUnifiedDiff } from './diff'
import { createPullRequest, headBranchFromUpstream } from './github'
import { formatRelativeTime, STRINGS, type Lang } from './i18n'
import type {
  CommitDetail,
  CommitFileChange,
  DirtyFile,
  CommitFileDiff,
  CommitFileStatus,
  DiffLine,
  GitOperation,
  PendingCommit,
  RunnableGitAction,
  StashEntry,
  SyncAction,
  WorkspaceSyncState
} from './protocol'

const execFileAsync = promisify(execFile)

const READ_TIMEOUT_MS = 15_000
const NETWORK_TIMEOUT_MS = 60_000
const MAX_BUFFER_BYTES = 2 * 1024 * 1024
const MAX_DIFF_CHARS = 40_000
const MAX_DIFF_LINES = 500
const MAX_DIRTY_FILES = 50
const SAFE_REMOTE_PATTERN = /^[A-Za-z0-9._-]+$/
const SAFE_HASH_PATTERN = /^[0-9a-f]{4,40}$/i

// Disable interactive prompts that would hang the worker.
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
  dirtyFiles: DirtyFile[]
  detached: boolean
  conflictedFiles: string[]
}

export type RepoInspection = {
  isGitRepo: boolean
  branch: string | null
  upstream: string | null
  remoteName: string | null
  ahead: number
  behind: number
  dirtyCount: number
  dirtyFiles: DirtyFile[]
  detached: boolean
  action: SyncAction
  pendingCommits: PendingCommit[]
  conflictedFiles: string[]
  operation: GitOperation | null
  autostash: StashEntry | null
  defaultRef: string | null
  behindDefault: number
  aheadOfDefault: number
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

/** Cleans Git errors, redacting credentials embedded in remote URLs. */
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

  const clean = firstMeaningful || 'Unknown error while running Git.'
  return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean
}

/** Parses `git status --porcelain=v2 --branch [-z]` output (NUL- or newline-separated). */
export function parsePorcelainV2(stdout: string): ParsedStatusV2 {
  let oid: string | null = null
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  let dirtyCount = 0
  const dirtyFiles: DirtyFile[] = []
  let detached = false
  const conflictedFiles: string[] = []

  const nulSeparated = stdout.includes('\0')
  const records = nulSeparated ? stdout.split('\0') : stdout.split(/\r?\n/)
  for (let i = 0; i < records.length; i++) {
    const rawLine = records[i] ?? ''
    if (!rawLine) continue
    // With -z, a rename/copy record is followed by its original path as a separate record.
    if (nulSeparated && rawLine.startsWith('2 ')) i++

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

    if (rawLine.startsWith('u ')) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const path = rawLine.split(' ').slice(10).join(' ')
      if (path) conflictedFiles.push(path)
    }

    if (
      rawLine.startsWith('1 ') ||
      rawLine.startsWith('2 ') ||
      rawLine.startsWith('u ') ||
      rawLine.startsWith('? ')
    ) {
      dirtyCount += 1
      if (dirtyFiles.length < MAX_DIRTY_FILES) {
        // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>; 2 adds <score> before the path.
        const fields = rawLine.split(' ')
        const kind = rawLine[0]
        const path = kind === '?' ? rawLine.slice(2) : fields.slice(kind === '1' ? 8 : kind === '2' ? 9 : 10).join(' ')
        const xy = fields[1] ?? ''
        const status = kind === '?' ? '?' : kind === 'u' ? 'U' : xy[0] !== '.' ? xy[0] : xy[1]
        if (path) dirtyFiles.push({ status, path })
      }
    }
  }

  return { oid, branch, upstream, ahead, behind, dirtyCount, dirtyFiles, detached, conflictedFiles }
}

/** GitHub Desktop-style sync state machine. */
export function computeSyncAction(
  parsed: ParsedStatusV2,
  remoteName: string | null,
  operation: GitOperation | null = null
): SyncAction {
  // Checked before detached: a rebase in progress also reports a detached HEAD.
  if (operation || parsed.conflictedFiles.length > 0) return 'conflicted'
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

export async function execGit(cwd: string, args: string[], timeoutMs: number, prefix: string[] = []): Promise<string> {
  const { stdout } = await execFileAsync('git', [...prefix, ...args], {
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
        subject: subject || '(no message)',
        author: author || 'Unknown',
        timestampMs: Number.isFinite(epochSec) ? epochSec * 1000 : Date.now()
      })
    }
    return commits
  } catch {
    // Freshly initialized repo with no commits (HEAD does not exist yet).
    return []
  }
}

const OPERATION_MARKERS: ReadonlyArray<[string, GitOperation]> = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert']
]

/**
 * Detects a merge/rebase/cherry-pick/revert in progress. Each supports `git <op> --abort`.
 * Uses `--git-path` so it also works inside worktrees.
 */
async function detectOperation(repoPath: string): Promise<GitOperation | null> {
  const out = await execGit(
    repoPath,
    ['rev-parse', ...OPERATION_MARKERS.flatMap(([marker]) => ['--git-path', marker])],
    READ_TIMEOUT_MS
  )
  const paths = out.split(/\r?\n/)
  for (const [index, [, operation]] of OPERATION_MARKERS.entries()) {
    const markerPath = paths[index]?.trim()
    if (markerPath && existsSync(resolve(repoPath, markerPath))) return operation
  }
  return null
}

/** Refuses to start a sync on top of an operation the user started; aborting it would lose their work. */
async function assertNoOperation(repoPath: string): Promise<void> {
  const operation = await detectOperation(repoPath)
  if (operation) throw new Error(`A ${operation} is in progress. Finish or abort it first.`)
}

type StashListEntry = StashEntry & { ref: string; subject: string }

async function listStashes(repoPath: string): Promise<StashListEntry[]> {
  const out = await execGit(
    repoPath,
    ['--no-optional-locks', 'stash', 'list', '--format=%H%x1f%gd%x1f%ct%x1f%gs'],
    READ_TIMEOUT_MS
  )
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = '', ref = '', epochStr = '', subject = ''] = line.split('\x1f')
      return { hash, ref, subject, timestampMs: Number(epochStr) * 1000 }
    })
}

/** Latest stash created by `--autostash` (pull or update); other stashes belong to the user. */
async function findLatestAutostash(repoPath: string): Promise<StashEntry | null> {
  const entry = (await listStashes(repoPath)).find((s) => s.subject === 'autostash')
  return entry ? { hash: entry.hash, timestampMs: entry.timestampMs } : null
}

/** Remote default branch as `<remote>/<name>`, e.g. `origin/main`. */
async function detectDefaultRef(repoPath: string, remote: string): Promise<string | null> {
  const head = await execGit(
    repoPath,
    ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`],
    READ_TIMEOUT_MS
  ).catch(() => '')
  if (head.trim()) return head.trim()
  for (const name of ['main', 'master']) {
    const ok = await execGit(
      repoPath,
      ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}`],
      READ_TIMEOUT_MS
    ).then(
      () => true,
      () => false
    )
    if (ok) return `${remote}/${name}`
  }
  return null
}

/**
 * Environment and version branches (`test`, `staging`, `13.0`...) are promoted through reviewed
 * merges, so the panel never offers a one-click merge of the default branch into them.
 */
// ponytail: fixed name list; make it a setting if users ask for other names.
const LONG_LIVED_BRANCH =
  /^(main|master|trunk|dev|develop|development|test|testing|qa|uat|stage|staging|preprod|pre-prod|prod|production|release(\/.*)?|\d+(\.\d+)*)$/i

export function isLongLivedBranch(branch: string | null): boolean {
  return Boolean(branch && LONG_LIVED_BRANCH.test(branch))
}

async function assertNotLongLived(repoPath: string): Promise<void> {
  const branch = (
    await execGit(repoPath, ['symbolic-ref', '--quiet', '--short', 'HEAD'], READ_TIMEOUT_MS).catch(() => '')
  ).trim()
  if (isLongLivedBranch(branch)) {
    throw new Error(`"${branch}" is a long-lived branch: merge or open pull requests for it from the terminal.`)
  }
}

/**
 * Commits HEAD has that the remote default branch lacks (ahead) and vice versa (behind), in one
 * call. Both 0 when HEAD tracks the default branch itself.
 */
async function compareWithDefault(
  repoPath: string,
  defaultRef: string | null,
  upstream: string | null
): Promise<{ ahead: number; behind: number }> {
  if (!defaultRef || defaultRef === upstream) return { ahead: 0, behind: 0 }
  const out = await execGit(
    repoPath,
    ['--no-optional-locks', 'rev-list', '--left-right', '--count', `HEAD...${defaultRef}`],
    READ_TIMEOUT_MS
  ).catch(() => '0\t0')
  const [ahead = 0, behind = 0] = out.trim().split(/\s+/).map((n) => Number(n) || 0)
  return { ahead, behind }
}

/** Unmerged paths, relative to the repo root (NUL-separated so non-ASCII names aren't quoted). */
async function listConflictedFiles(repoPath: string): Promise<string[]> {
  const out = await execGit(repoPath, ['diff', '--name-only', '-z', '--diff-filter=U'], READ_TIMEOUT_MS)
  return out.split('\0').filter(Boolean)
}

const CONFLICT_MARKER = /^<{7}( |$)/m

/**
 * Re-applying an autostash that conflicts makes git exit 0 but leave conflict markers and keep
 * the changes in the stash: surface it instead of reporting success.
 */
async function assertNoConflicts(repoPath: string, operationLabel: string): Promise<void> {
  const conflicted = await listConflictedFiles(repoPath)
  if (conflicted.length > 0) {
    throw new Error(
      `${operationLabel} completed, but your uncommitted changes conflict in: ${conflicted.join(', ')}. ` +
        'Resolve them from the panel; your original changes are kept in git stash.'
    )
  }
}

const NO_EXTRAS = {
  dirtyFiles: [],
  conflictedFiles: [],
  operation: null,
  autostash: null,
  defaultRef: null,
  behindDefault: 0,
  aheadOfDefault: 0
} satisfies Partial<RepoInspection>

/** Inspects local Git repo state without touching the network. */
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
      ...NO_EXTRAS,
      error: 'Workspace folder does not exist on this machine.'
    }
  }

  try {
    const statusOut = await execGit(
      repoPath,
      ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z'],
      READ_TIMEOUT_MS
    )
    const parsed = parsePorcelainV2(statusOut)
    // Independent lookups run in parallel: each git spawn costs ~50-100 ms on Windows.
    const remoteName = await detectRemoteName(repoPath, parsed.upstream)
    const [operation, autostash, defaultInfo] = await Promise.all([
      detectOperation(repoPath),
      findLatestAutostash(repoPath).catch(() => null),
      (async () => {
        const ref = remoteName ? await detectDefaultRef(repoPath, remoteName) : null
        return { ref, ...(await compareWithDefault(repoPath, ref, parsed.upstream)) }
      })()
    ])
    const action = computeSyncAction(parsed, remoteName, operation)
    const defaultRef = defaultInfo.ref
    // Long-lived branches are promoted by cherry-pick/squash, so ancestry counts are noise there:
    // 0 hides both "Update from <default>" and "Create pull request".
    const longLived = isLongLivedBranch(parsed.branch)
    const behindDefault = longLived ? 0 : defaultInfo.behind
    const aheadOfDefault = longLived ? 0 : defaultInfo.ahead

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
      dirtyFiles: parsed.dirtyFiles,
      detached: parsed.detached,
      action,
      pendingCommits,
      conflictedFiles: parsed.conflictedFiles,
      operation,
      autostash,
      defaultRef,
      behindDefault,
      aheadOfDefault,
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
      ...NO_EXTRAS,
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

/** Parses `--name-status` and `--numstat` output from `git show`. */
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
    // Without -z, numstat renames may appear as `old => new`, `{dir/old => dir/new}` or tab-separated.
    const rawPath = parts.slice(2).join('\t')
    const binary = addedRaw === '-' || deletedRaw === '-'
    const added = binary ? 0 : Number(addedRaw) || 0
    const deleted = binary ? 0 : Number(deletedRaw) || 0

    let resolvedPath = rawPath
    let meta = statusMap.get(resolvedPath)
    if (!meta) {
      // Match entries when numstat uses `=>` rename notation.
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

  // Include files present only in name-status (e.g. mode changes with no line changes).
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
      diff: '(No text changes or binary file)',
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
    diff: truncated ? `${sliced}\n\n... [Diff truncated due to size]` : sliced,
    lines,
    truncated
  }
}

/** Returns the diff of a single file within a commit. */
export async function getCommitFileDiff(
  repoPath: string,
  hash: string,
  filePath: string
): Promise<CommitFileDiff> {
  if (!isSafeCommitHash(hash)) {
    throw new Error('Invalid commit hash.')
  }
  if (!filePath || filePath.includes('\0')) {
    throw new Error('Invalid file path.')
  }

  const raw = await execGit(
    repoPath,
    ['--no-optional-locks', 'show', '--format=', '--patch', '--unified=3', hash, '--', filePath],
    READ_TIMEOUT_MS
  )
  const { diff, lines, truncated } = trimDiffOutput(raw)
  return { filePath, diff, lines, truncated }
}

/** Returns a commit's full message, changed files, totals and the first file's diff. */
export async function inspectCommitDetail(repoPath: string, hash: string): Promise<CommitDetail> {
  if (!isSafeCommitHash(hash)) {
    throw new Error('Invalid commit hash.')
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
    subject: (subject ?? '').trim() || '(no message)',
    body: (body ?? '').trim(),
    author: (author ?? '').trim() || 'Unknown',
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

/**
 * Runs a sync or local recovery action on the local repo. Never uses --force.
 * `target` is the file path for resolve actions and the stash hash for stash actions.
 * `ghToken` is the repo's own GitHub account token for gh calls (create-pr); `gitAuth` holds the
 * `git -c` flags that authenticate network commands as that account.
 */
export async function runGitAction(
  repoPath: string,
  action: RunnableGitAction,
  remoteName: string | null,
  target?: string,
  ghToken?: string,
  gitAuth: string[] = []
): Promise<void> {
  const remote = isSafeRemoteName(remoteName) ? remoteName : 'origin'

  switch (action) {
    case 'fetch':
      await execGit(repoPath, ['fetch', '--prune', remote], NETWORK_TIMEOUT_MS, gitAuth)
      return
    case 'push':
      await execGit(repoPath, ['push'], NETWORK_TIMEOUT_MS, gitAuth)
      return
    case 'pull':
      // No local commits = fast-forward; diverged = replay unpushed local commits on top of
      // the remote. Autostash protects uncommitted changes.
      await assertNoOperation(repoPath)
      try {
        await execGit(repoPath, ['pull', '--rebase', '--autostash'], NETWORK_TIMEOUT_MS, gitAuth)
      } catch (err) {
        // Conflict: abort the rebase this pull started (none existed before, see the guard above).
        if ((await detectOperation(repoPath)) === 'rebase') {
          await execGit(repoPath, ['rebase', '--abort'], READ_TIMEOUT_MS).catch(() => {})
        }
        throw err
      }
      await assertNoConflicts(repoPath, 'Pull')
      return
    case 'publish':
      await execGit(repoPath, ['push', '-u', remote, 'HEAD'], NETWORK_TIMEOUT_MS, gitAuth)
      return
    case 'update-default': {
      // Merge rather than rebase: the branch may already be published and we never force-push.
      await assertNoOperation(repoPath)
      await assertNotLongLived(repoPath)
      const defaultRef = await detectDefaultRef(repoPath, remote)
      if (!defaultRef) throw new Error('Could not find the default branch on the remote.')
      // The panel sends the ref it displayed; refuse if it changed meanwhile.
      if (target && target !== defaultRef) {
        throw new Error('The default branch changed. Refresh and try again.')
      }
      try {
        await execGit(repoPath, ['merge', '--no-edit', '--autostash', defaultRef], NETWORK_TIMEOUT_MS)
      } catch (err) {
        // Abort only the merge this action started; --abort also re-applies the autostash.
        if ((await detectOperation(repoPath)) === 'merge') {
          await execGit(repoPath, ['merge', '--abort'], READ_TIMEOUT_MS).catch(() => {})
        }
        throw err
      }
      await assertNoConflicts(repoPath, 'Update')
      return
    }
    case 'stash-restore':
    case 'stash-discard': {
      // Resolve the ref from the hash at run time: stash indices shift as entries are added.
      // Only autostash entries: other stashes belong to the user and are never touched.
      const entry = isSafeCommitHash(target)
        ? (await listStashes(repoPath)).find((s) => s.hash === target && s.subject === 'autostash')
        : undefined
      if (!entry) throw new Error('The stashed changes no longer exist.')
      // Re-check right before acting: another process may have pushed a stash and shifted indices.
      const current = await execGit(repoPath, ['rev-parse', '--verify', '--quiet', entry.ref], READ_TIMEOUT_MS)
        .then((out) => out.trim())
        .catch(() => '')
      if (current !== entry.hash) throw new Error('The stash list changed. Refresh and try again.')
      if (action === 'stash-discard') {
        await execGit(repoPath, ['stash', 'drop', entry.ref], READ_TIMEOUT_MS)
        return
      }
      try {
        await execGit(repoPath, ['stash', 'pop', entry.ref], READ_TIMEOUT_MS)
      } catch (err) {
        // On conflict git keeps the stash entry; report it in plain words.
        await assertNoConflicts(repoPath, 'Restore')
        throw err
      }
      return
    }
    case 'resolve-mine':
    case 'resolve-incoming': {
      // Only conflicts left by applying a stash: ours = HEAD (incoming), theirs = stash (mine).
      // During a merge/rebase the sides differ, so that case is left to the terminal.
      await assertNoOperation(repoPath)
      if (!target || !(await listConflictedFiles(repoPath)).includes(target)) {
        throw new Error('That file is not in conflict.')
      }
      // The discarded side must still exist somewhere: require the autostash backup.
      if (!(await findLatestAutostash(repoPath))) {
        throw new Error('No stashed backup found for this conflict. Resolve it in your editor.')
      }
      // Paths are relative to the repo root; the workspace may be a subfolder.
      const root = (await execGit(repoPath, ['rev-parse', '--show-toplevel'], READ_TIMEOUT_MS)).trim()
      const absolute = resolve(root, target)
      if (existsSync(absolute)) {
        const content = readFileSync(absolute, 'utf8')
        // Text file without markers = already edited by hand; checkout would overwrite that work.
        if (!content.includes('\0') && !CONFLICT_MARKER.test(content)) {
          throw new Error('This file was already edited by hand. Finish it in your editor.')
        }
      }
      const side = action === 'resolve-mine' ? '--theirs' : '--ours'
      // --literal-pathspecs: a name like `*` or `a[1].txt` must not match other files.
      await execGit(root, ['--literal-pathspecs', 'checkout', side, '--', target], READ_TIMEOUT_MS)
      // Unstage so the file ends up as a plain uncommitted change.
      await execGit(root, ['--literal-pathspecs', 'reset', '-q', '--', target], READ_TIMEOUT_MS)
      return
    }
    case 'create-pr': {
      await assertNotLongLived(repoPath)
      // Base = the default branch the panel showed (`origin/main` -> `main`), re-validated here.
      const defaultRef = await detectDefaultRef(repoPath, remote)
      if (!defaultRef || target !== defaultRef) {
        throw new Error('The default branch changed. Refresh and try again.')
      }
      // Head = the branch as named on the remote (`git push -u origin local:other` renames it).
      const upstream = (
        await execGit(repoPath, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], READ_TIMEOUT_MS)
      ).trim()
      const head = headBranchFromUpstream(upstream, remote)
      if (!head) throw new Error('Publish this branch to the default remote first.')
      await createPullRequest(repoPath, head, defaultRef.slice(remote.length + 1), ghToken)
      return
    }
    case 'undo-commit': {
      // Soft reset: the commit's changes stay staged. Only for a commit no remote branch has,
      // so shared history is never rewritten.
      await assertNoOperation(repoPath)
      if ((await listConflictedFiles(repoPath)).length > 0) throw new Error('Resolve the conflicts first.')
      const head = (await execGit(repoPath, ['rev-parse', 'HEAD'], READ_TIMEOUT_MS)).trim()
      // The panel sends the (abbreviated) hash it displayed; refuse if HEAD moved meanwhile.
      if (!isSafeCommitHash(target) || !head.startsWith(target)) {
        throw new Error('The last commit changed. Refresh and try again.')
      }
      const parents = (await execGit(repoPath, ['rev-list', '--parents', '-n', '1', 'HEAD'], READ_TIMEOUT_MS))
        .trim()
        .split(' ').length - 1
      if (parents === 0) throw new Error('The first commit of a repository cannot be undone.')
      if (parents > 1) throw new Error('Merge commits cannot be undone from the panel.')
      const onRemote = (await execGit(repoPath, ['branch', '-r', '--contains', 'HEAD'], READ_TIMEOUT_MS)).trim()
      if (onRemote) throw new Error('This commit is already on the remote; undoing it would rewrite shared history.')
      await execGit(repoPath, ['reset', '--soft', 'HEAD~1'], READ_TIMEOUT_MS)
      return
    }
    case 'abort-operation': {
      const operation = await detectOperation(repoPath)
      if (!operation) throw new Error('No merge, rebase, cherry-pick or revert in progress.')
      await execGit(repoPath, [operation, '--abort'], READ_TIMEOUT_MS)
      return
    }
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

/** Computes the exact appearance of the Orca status bar button. */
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
    case 'conflicted':
      return {
        visible: true,
        icon: 'warning',
        text: t.conflictedLabel(state.conflictedFiles.length),
        tone: 'danger',
        tooltip: t.conflictedTooltip(repoLabel, branchLabel)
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
