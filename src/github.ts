// GitHub pull request lookup and creation through the `gh` CLI (auth and hosts are gh's job).
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { PullRequestChecks, PullRequestInfo } from './protocol'

const execFileAsync = promisify(execFile)

const GH_TIMEOUT_MS = 20_000
// Creating a PR can be slow; killing gh after GitHub created it would report a false error.
const GH_CREATE_TIMEOUT_MS = 60_000
// A missing gh is re-checked now and then, so installing it later doesn't need a restart.
const GH_MISSING_RECHECK_MS = 5 * 60_000
const MAX_BUFFER_BYTES = 1024 * 1024
// Branch names as git accepts them for our purposes; rejects option-like values.
const SAFE_BRANCH_PATTERN = /^(?!-)(?!HEAD$)(?!.*\.\.)[A-Za-z0-9._/@+-]+$/

const GH_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1'
}

async function execGh(cwd: string, args: string[], timeoutMs = GH_TIMEOUT_MS, token?: string): Promise<string> {
  const { stdout } = await execFileAsync('gh', args, {
    cwd,
    // A repo's own account (see account.ts) overrides gh's active one for this call only.
    env: token ? { ...GH_ENV, GH_TOKEN: token } : GH_ENV,
    timeout: timeoutMs,
    maxBuffer: MAX_BUFFER_BYTES,
    windowsHide: true
  })
  return stdout
}

export function isSafeBranchName(name: string | null | undefined): name is string {
  return typeof name === 'string' && SAFE_BRANCH_PATTERN.test(name)
}

let ghCheck: { result: Promise<boolean>; at: number } | null = null

/** Whether `gh` is on PATH. `true` is cached for good; `false` is re-checked every few minutes. */
export async function isGhAvailable(): Promise<boolean> {
  const stale = ghCheck && !(await ghCheck.result) && Date.now() - ghCheck.at > GH_MISSING_RECHECK_MS
  if (!ghCheck || stale) {
    ghCheck = {
      at: Date.now(),
      result: execGh('.', ['--version']).then(
        () => true,
        () => false
      )
    }
  }
  return ghCheck.result
}

type RollupItem = {
  __typename?: string
  status?: string
  conclusion?: string
  state?: string
}

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

/** Aggregates `statusCheckRollup` (CheckRun + StatusContext entries) into one verdict and counts. */
export function summarizeChecks(rollup: unknown): Pick<PullRequestInfo, 'checks' | 'passed' | 'failed' | 'pending'> {
  let passed = 0
  let failed = 0
  let pending = 0
  for (const raw of Array.isArray(rollup) ? (rollup as RollupItem[]) : []) {
    // CheckRun: status + conclusion. StatusContext: state only.
    const isCheckRun = raw.__typename === 'CheckRun' || raw.status !== undefined
    const verdict = isCheckRun
      ? raw.status === 'COMPLETED'
        ? (raw.conclusion ?? '').toUpperCase()
        : 'PENDING'
      : (raw.state ?? '').toUpperCase()
    if (FAILED.has(verdict)) failed += 1
    else if (PASSED.has(verdict)) passed += 1
    else pending += 1
  }
  const checks: PullRequestChecks =
    failed > 0 ? 'failure' : pending > 0 ? 'pending' : passed > 0 ? 'success' : 'none'
  return { checks, passed, failed, pending }
}

/** Parses `gh pr view --json number,url,state,isDraft,statusCheckRollup` output. */
export function parsePullRequest(json: string): PullRequestInfo {
  const data = JSON.parse(json) as {
    number?: number
    url?: string
    state?: string
    isDraft?: boolean
    statusCheckRollup?: unknown
  }
  const state = data.state === 'MERGED' || data.state === 'CLOSED' ? data.state : 'OPEN'
  if (typeof data.number !== 'number' || typeof data.url !== 'string' || !/^https:\/\//.test(data.url)) {
    throw new Error('Unexpected response from gh pr view.')
  }
  return {
    number: data.number,
    url: data.url,
    state,
    isDraft: Boolean(data.isDraft),
    ...summarizeChecks(data.statusCheckRollup)
  }
}

const PR_FIELDS = 'number,url,state,isDraft,statusCheckRollup,isCrossRepository,headRefOid'

/**
 * Picks this branch's PR from `gh pr list` output: same-repo PRs only (a fork can reuse the
 * branch name), an open one first, otherwise the most recent merged/closed one.
 * When the open PR's head isn't `localHeadSha` yet (GitHub hasn't caught up with a push), its
 * checks belong to an older commit, so they are reported as pending instead.
 */
export function pickPullRequest(json: string, localHeadSha?: string): PullRequestInfo | null {
  const list = JSON.parse(json) as { state?: string; isCrossRepository?: boolean; headRefOid?: string }[]
  if (!Array.isArray(list)) throw new Error('Unexpected response from gh pr list.')
  const own = list.filter((pr) => pr && pr.isCrossRepository !== true)
  const chosen = own.find((pr) => pr.state === 'OPEN') ?? own[0]
  if (!chosen) return null
  const pr = parsePullRequest(JSON.stringify(chosen))
  const stale =
    pr.state === 'OPEN' && localHeadSha && chosen.headRefOid && chosen.headRefOid !== localHeadSha
  return stale ? { ...pr, checks: 'pending', passed: 0, failed: 0, pending: 0 } : pr
}

/**
 * PR whose head is `headBranch` (the branch name on the remote, which may differ from the local
 * one), or null when there is none. Throws when gh can't tell (not GitHub, signed out, offline).
 */
export async function lookupPullRequest(
  repoPath: string,
  headBranch: string,
  localHeadSha?: string,
  token?: string
): Promise<PullRequestInfo | null> {
  if (!isSafeBranchName(headBranch)) return null
  const out = await execGh(repoPath, [
    'pr',
    'list',
    '--head',
    headBranch,
    '--state',
    'all',
    '--limit',
    '10',
    '--json',
    PR_FIELDS
  ], GH_TIMEOUT_MS, token)
  return pickPullRequest(out, localHeadSha)
}

/** Opens a pull request from `headBranch` (remote name) into `baseBranch`, filled from the commits. */
export async function createPullRequest(
  repoPath: string,
  headBranch: string,
  baseBranch: string,
  token?: string
): Promise<void> {
  if (!isSafeBranchName(headBranch) || !isSafeBranchName(baseBranch)) {
    throw new Error('Invalid branch name.')
  }
  if (headBranch === baseBranch) throw new Error('Cannot open a pull request from the default branch.')
  await execGh(
    repoPath,
    ['pr', 'create', '--fill', '--head', headBranch, '--base', baseBranch],
    GH_CREATE_TIMEOUT_MS,
    token
  )
}

/** Remote branch name from an upstream like `origin/feat/x` -> `feat/x`; null if on another remote. */
export function headBranchFromUpstream(upstream: string | null, remote: string | null): string | null {
  if (!upstream || !remote || !upstream.startsWith(`${remote}/`)) return null
  const head = upstream.slice(remote.length + 1)
  return isSafeBranchName(head) ? head : null
}
