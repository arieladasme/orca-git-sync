// Pruebas de detección de idioma y traducciones en en, es, ja, zh.
import { assert, test } from 'orca/testing'
import { buildStatusBarView } from './git'
import { formatRelativeTime, resolveLang, STRINGS } from './i18n'

test('resolveLang respeta idioma de Orca en modo auto y override explícito', () => {
  assert.equal(resolveLang('auto', 'es-CL'), 'es')
  assert.equal(resolveLang('auto', 'en-US'), 'en')
  assert.equal(resolveLang('auto', 'ja-JP'), 'ja')
  assert.equal(resolveLang('auto', 'zh-CN'), 'zh')
  assert.equal(resolveLang('auto', 'zh-TW'), 'zh')
  assert.equal(resolveLang('auto', 'fr-FR'), 'en')
  assert.equal(resolveLang('ja', 'es-CL'), 'ja')
  assert.equal(resolveLang('zh', 'en-US'), 'zh')
})

test('barra de estado y tiempos relativos producen textos válidos en los 4 idiomas', () => {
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
    detached: false,
    action: 'push' as const,
    busyAction: null,
    lastFetchedAt: Date.now() - 180_000,
    lastCheckedAt: Date.now(),
    lastError: null,
    pendingCommits: []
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
