// Language detection and translation tests for en, es, ja, zh.
import { assert, test } from 'orca/testing'
import { buildStatusBarView } from './git'
import { formatRelativeTime, resolveLang, STRINGS } from './i18n'

test('resolveLang follows Orca locale in auto mode and honors explicit override', () => {
  assert.equal(resolveLang('auto', 'es-CL'), 'es')
  assert.equal(resolveLang('auto', 'en-US'), 'en')
  assert.equal(resolveLang('auto', 'ja-JP'), 'ja')
  assert.equal(resolveLang('auto', 'zh-CN'), 'zh')
  assert.equal(resolveLang('auto', 'zh-TW'), 'zh')
  assert.equal(resolveLang('auto', 'fr-FR'), 'en')
  assert.equal(resolveLang('ja', 'es-CL'), 'ja')
  assert.equal(resolveLang('zh', 'en-US'), 'zh')
})

test('status bar and relative times produce valid text in all 4 languages', () => {
  const sample = {
    workspaceId: 'w1',
    name: 'main',
    project: 'devkit',
    path: 'C:/git/devkit',
    hostId: 'local',
    supported: true,
    isGitRepo: true,
    branch: 'main',
    upstream: 'origin/main',
    remoteName: 'origin',
    ahead: 2,
    behind: 0,
    dirtyCount: 0,
    dirtyFiles: [],
    detached: false,
    action: 'push' as const,
    busyAction: null,
    lastFetchedAt: Date.now() - 180_000,
    lastCheckedAt: Date.now(),
    lastError: null,
    pendingCommits: [],
    conflictedFiles: [],
    operation: null,
    autostash: null,
    defaultRef: null,
    behindDefault: 0,
    aheadOfDefault: 0,
    github: null,
    githubAccount: null,
    githubAccountPin: null
  }

  for (const lang of ['en', 'es', 'ja', 'zh'] as const) {
    assert.ok(STRINGS[lang].publishBranch.length > 0)
    const rel = formatRelativeTime(sample.lastFetchedAt, lang)
    assert.ok(rel.length > 0 && rel !== STRINGS[lang].never)
    const view = buildStatusBarView(sample, Date.now(), lang)
    assert.equal(view.visible, true)
    assert.ok(view.tooltip.includes('devkit'))
  }

  assert.equal(buildStatusBarView({ ...sample, action: 'publish' }, Date.now(), 'ja').text, 'ブランチを公開')
  assert.equal(buildStatusBarView({ ...sample, action: 'publish' }, Date.now(), 'zh').text, '发布分支')
})
