// Fake Orca host for README shots: real panel code, demo data only.
(() => {
  const q = new URLSearchParams(location.search)
  const theme = q.get('theme') || 'dark'
  const lang = q.get('lang') || 'en'
  const scene = q.get('scene') || 'overview'
  const vars = theme === 'dark'
    ? { background: '#131722', foreground: '#e6edf3', 'muted-foreground': '#8b949e', card: '#1a1f2b',
        accent: 'rgba(177,186,196,0.09)', border: 'rgba(240,246,252,0.10)', ring: '#58a6ff',
        primary: '#238636', 'primary-foreground': '#ffffff' }
    : { background: '#ffffff', foreground: '#1f2328', 'muted-foreground': '#656d76', card: '#f6f8fa',
        accent: 'rgba(128,128,128,0.11)', border: 'rgba(31,35,40,0.13)', ring: '#0969da',
        primary: '#1f883d', 'primary-foreground': '#ffffff' }
  if (theme === 'dark') document.documentElement.classList.add('dark')
  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('theme').textContent =
      ':root{' + Object.entries(vars).map(([k, v]) => `--orca-${k}:${v}`).join(';') + '}'
  })

  const now = Date.now()
  const min = 60_000
  let n = 0
  const ws = (o) => ({
    workspaceId: `ws${++n}`, name: o.project, path: `/demo/${n}`, hostId: 'local', supported: true,
    isGitRepo: true, upstream: `origin/${o.branch}`, remoteName: 'origin', ahead: 0, behind: 0,
    dirtyCount: 0, dirtyFiles: [], detached: false, action: 'fetch', busyAction: null,
    lastFetchedAt: now - 3 * min, lastCheckedAt: now, lastError: null, pendingCommits: [],
    conflictedFiles: [], operation: null, autostash: null, defaultRef: 'origin/main', behindDefault: 0,
    aheadOfDefault: 0, github: null, githubAccount: null, githubAccountPin: null, ...o
  })
  const commits = [
    { hash: '7c4e91a', subject: 'fix(webhooks): ignore cancelled orders on retry', author: 'octo-dev', timestampMs: now - 4 * min },
    { hash: '3a1f02b', subject: 'test(webhooks): add idempotency check', author: 'octo-dev', timestampMs: now - 9 * min }
  ]
  const pr = (number, state, checks, passed, failed, pending) =>
    ({ pr: { number, url: 'https://github.com/acme/demo/pull/' + number, state, isDraft: false, checks, passed, failed, pending } })

  const others = () => [
    ws({ project: 'web-client', name: 'web-client', branch: 'main', action: 'diverged', ahead: 1, behind: 3, githubAccount: 'acme-bot' }),
    ws({ project: 'acme-api', name: 'Ticket 214 acme api', branch: 'octo-dev/ticket-214', action: 'push', ahead: 3, github: pr(131, 'OPEN', 'success', 6, 0, 0) }),
    ws({ project: 'acme-api', name: 'Hotfix retries acme api', branch: 'octo-dev/hotfix-retries', action: 'pull', behind: 2 }),
    ws({ project: 'docs-site', name: 'docs-site', branch: 'main', action: 'push', ahead: 1, dirtyCount: 2 }),
    ...['cli-tools', 'acme-sdk', 'infra'].map((p) => ws({ project: p, name: p, branch: `octo-dev/${p}-spike`, action: 'publish' })),
    ...['design-tokens', 'mobile-app', 'status-page', 'billing', 'analytics'].map((p) => ws({ project: p, name: p, branch: 'main' }))
  ]

  let active
  let list
  if (scene === 'diverged') {
    active = ws({ project: 'web-client', name: 'web-client', branch: 'main', action: 'diverged', ahead: 1, behind: 3,
      dirtyCount: 3, githubAccount: 'acme-bot',
      dirtyFiles: [{ status: 'M', path: 'src/routes/checkout.tsx' }, { status: 'M', path: 'src/api/orders.ts' }, { status: '?', path: 'src/api/orders.test.ts' }],
      pendingCommits: [{ hash: 'e18b4c0', subject: 'feat(checkout): show order status badge', author: 'acme-bot', timestampMs: now - 30 * min }] })
    list = [active, ...others().slice(1)]
  } else {
    active = ws({ project: 'acme-api', name: 'acme-api', branch: 'feat/webhooks', action: 'push', ahead: 2, dirtyCount: 1,
      dirtyFiles: [{ status: 'M', path: 'src/webhooks/config.ts' }], pendingCommits: commits, githubAccount: 'octo-dev',
      github: pr(128, 'OPEN', 'pending', 5, 0, 2), aheadOfDefault: 2 })
    list = [active, ...others()]
  }
  const snapshot = { activeWorkspaceId: active.workspaceId, workspaces: list, languageSetting: lang,
    githubLogins: ['octo-dev', 'acme-bot'], updatedAt: now }

  window.orca = {
    locale: lang,
    shell: { openExternal: async () => {} },
    plugin: {
      on: () => {},
      request: async (name) => {
        if (name === 'sync.getState' || name === 'sync.refresh') return snapshot
        throw new Error('demo')
      }
    }
  }
})()
