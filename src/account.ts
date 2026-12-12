// Per-repo GitHub account: lets each repo sync with its own gh account without `gh auth switch`
// (the active account is global, so switching it races with agents working in other repos).
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { execGit, isSafeRemoteName } from './git'

const execFileAsync = promisify(execFile)

const GH_TIMEOUT_MS = 20_000
const CACHE_TTL_MS = 60_000
// A repo no account can reach (not GitHub, offline...) is retried after this long.
const MISS_TTL_MS = 5 * 60_000
export const ACCOUNT_CONFIG_KEY = 'orca-sync.account'
const HELPER_KEY = 'credential.https://github.com.helper'
// GitHub logins; anything else is refused because it ends up inside a shell credential helper.
const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

export function isSafeLogin(login: unknown): login is string {
  return typeof login === 'string' && LOGIN_PATTERN.test(login)
}

/** `owner/repo` for a github.com remote URL (https or ssh), else null. */
export function parseGitHubRemote(url: string): string | null {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
    url.trim()
  )
  return m ? `${m[1]}/${m[2]}` : null
}

/** Logins from `gh auth status --json hosts`, active one first. */
export function parseGhAccounts(json: string): string[] {
  const data = JSON.parse(json) as { hosts?: Record<string, { login?: string; active?: boolean; state?: string }[]> }
  const list = (data.hosts?.['github.com'] ?? []).filter((a) => a.state === 'success' && isSafeLogin(a.login))
  list.sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)))
  return list.map((a) => a.login as string)
}

/**
 * Credential helper that hands git `login`'s token from gh, whatever account is active.
 * Answers only `get`, so git never asks gh to store or erase anything.
 */
export function buildCredentialHelper(ghPath: string, login: string): string {
  if (!isSafeLogin(login)) throw new Error('Invalid GitHub login.')
  const gh = `'${ghPath.replace(/\\/g, '/').replace(/'/g, '')}'`
  return `!f(){ [ "$1" = get ] || return 0; echo username=${login}; echo password=$(${gh} auth token --hostname github.com --user ${login}); }; f`
}

async function gh(args: string[], token?: string): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }
  if (token) env.GH_TOKEN = token
  const { stdout } = await execFileAsync('gh', args, { env, timeout: GH_TIMEOUT_MS, windowsHide: true })
  return stdout
}

// ponytail: tokens cached for the worker's lifetime; a revoked token shows as a failed lookup until restart.
const tokens = new Map<string, Promise<string>>()

/** gh's stored token for `login` (no account switch). */
export function tokenFor(login: string): Promise<string> {
  let p = tokens.get(login)
  if (!p) {
    p = gh(['auth', 'token', '--hostname', 'github.com', '--user', login]).then((o) => o.trim())
    p.catch(() => tokens.delete(login))
    tokens.set(login, p)
  }
  return p
}

let ghPathPromise: Promise<string> | null = null
function ghPath(): Promise<string> {
  // Absolute path, like `gh auth setup-git`: GUI git clients may not have gh on PATH.
  ghPathPromise ??= execFileAsync(process.platform === 'win32' ? 'where' : 'which', ['gh'], { windowsHide: true }).then(
    ({ stdout }) => stdout.split(/\r?\n/)[0].trim() || 'gh',
    () => 'gh'
  )
  return ghPathPromise as Promise<string>
}

async function installHelper(repoPath: string, login: string): Promise<void> {
  const helper = buildCredentialHelper(await ghPath(), login)
  await execGit(repoPath, ['config', '--local', '--unset-all', HELPER_KEY], 5_000).catch(() => '')
  // The empty entry drops the global helpers (gh's, which only knows the active account).
  await execGit(repoPath, ['config', '--local', '--add', HELPER_KEY, ''], 5_000)
  await execGit(repoPath, ['config', '--local', '--add', HELPER_KEY, helper], 5_000)
  await execGit(repoPath, ['config', '--local', ACCOUNT_CONFIG_KEY, login], 5_000)
}

let loginsPromise: Promise<string[]> | null = null
/** gh's github.com logins, active first (read once per worker; [] without gh). */
export function ghLogins(): Promise<string[]> {
  loginsPromise ??= gh(['auth', 'status', '--json', 'hosts']).then(parseGhAccounts, () => [])
  return loginsPromise as Promise<string[]>
}

/** First account (active one first) that can push to `slug`; else the first that can read it; else null. */
async function detectAccount(slug: string): Promise<string | null> {
  const accounts = await ghLogins()
  // One account: nothing to pick, leave git's setup alone.
  if (accounts.length < 2) return null
  let reader: string | null = null
  for (const login of accounts) {
    // Public repos are readable by every account: push access is what tells the owner apart.
    const canPush = await gh(['api', `repos/${slug}`, '--jq', '.permissions.push'], await tokenFor(login)).then(
      (o) => o.trim(),
      () => null
    )
    if (canPush === 'true') return login
    if (canPush !== null) reader ??= login
  }
  return reader
}

async function resolve(repoPath: string, remoteName: string | null): Promise<string | null> {
  const pinned = (await execGit(repoPath, ['config', '--get', ACCOUNT_CONFIG_KEY], 5_000).catch(() => '')).trim()
  if (isSafeLogin(pinned)) {
    // Pinned by hand (or the helper was removed): make git follow it too.
    const helpers = await execGit(repoPath, ['config', '--local', '--get-all', HELPER_KEY], 5_000).catch(() => '')
    if (!helpers.includes(`--user ${pinned})`)) await installHelper(repoPath, pinned)
    return pinned
  }
  const remote = isSafeRemoteName(remoteName) ? remoteName : 'origin'
  const url = await execGit(repoPath, ['remote', 'get-url', remote], 5_000).catch(() => '')
  const slug = parseGitHubRemote(url)
  if (!slug) return null
  const login = await detectAccount(slug)
  if (login) await installHelper(repoPath, login)
  return login
}

type CacheEntry = { login: Promise<string | null>; value: string | null; expires: number }
const cache = new Map<string, CacheEntry>()

/**
 * GitHub account pinned to this repo (`git config orca-sync.account`). When unset and gh holds
 * several accounts, detects the first with access and pins it with a repo-local credential helper,
 * so terminal git and agents in the repo use it too. null = use git's and gh's defaults.
 */
export function repoAccount(repoPath: string, remoteName: string | null): Promise<string | null> {
  const hit = cache.get(repoPath)
  if (hit && Date.now() < hit.expires) return hit.login
  const entry: CacheEntry = { login: resolve(repoPath, remoteName).catch(() => null), value: hit?.value ?? null, expires: Date.now() + CACHE_TTL_MS }
  cache.set(repoPath, entry)
  void entry.login.then((l) => {
    entry.value = l
    if (!l) entry.expires = Date.now() + MISS_TTL_MS
  })
  return entry.login
}

/** Last known account without starting a lookup (for the panel snapshot). */
export function knownAccount(repoPath: string): string | null {
  return cache.get(repoPath)?.value ?? null
}
