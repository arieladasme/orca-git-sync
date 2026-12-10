// Pruebas unitarias y de integración real con repositorios Git temporales.
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import {
  buildStatusBarView,
  computeSyncAction,
  getCommitFileDiff,
  inspectCommitDetail,
  inspectGitRepo,
  isSafeCommitHash,
  isSafeRemoteName,
  parseCommitFiles,
  parsePorcelainV2,
  resolvePrimaryAction,
  runGitAction,
  sanitizeGitError
} from './git'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_TERMINAL_PROMPT: '0'
    }
  })
}

test('parsePorcelainV2 extrae rama, upstream, ahead/behind y archivos modificados', () => {
  const sample = [
    '# branch.oid 1234567890abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +3 -1',
    '1 .M N... 100644 100644 100644 abc def src/a.ts',
    '? nuevo.txt'
  ].join('\n')

  const parsed = parsePorcelainV2(sample)
  assert.equal(parsed.branch, 'main')
  assert.equal(parsed.upstream, 'origin/main')
  assert.equal(parsed.ahead, 3)
  assert.equal(parsed.behind, 1)
  assert.equal(parsed.dirtyCount, 2)
  assert.equal(parsed.detached, false)
  assert.equal(computeSyncAction(parsed, 'origin'), 'diverged')
})

test('computeSyncAction cubre máquina de estados estilo GitHub Desktop', () => {
  const base = { oid: 'abc', branch: 'feat/sync', upstream: 'origin/feat/sync', ahead: 0, behind: 0, dirtyCount: 0, detached: false }
  assert.equal(computeSyncAction(base, 'origin'), 'fetch')
  assert.equal(computeSyncAction({ ...base, ahead: 2 }, 'origin'), 'push')
  assert.equal(computeSyncAction({ ...base, behind: 4 }, 'origin'), 'pull')
  assert.equal(computeSyncAction({ ...base, ahead: 1, behind: 1 }, 'origin'), 'diverged')
  assert.equal(computeSyncAction({ ...base, upstream: null }, 'origin'), 'publish')
  assert.equal(computeSyncAction(base, null), 'no-remote')
  assert.equal(computeSyncAction({ ...base, detached: true, branch: null }, 'origin'), 'detached')
})

test('sanitizeGitError redacta credenciales embebidas en URLs remotas y valida nombres de remoto', () => {
  const err = { stderr: 'fatal: unable to access https://usuario:supersecreto@github.com/org/repo.git/: 403' }
  const clean = sanitizeGitError(err)
  assert.ok(!clean.includes('supersecreto'))
  assert.ok(clean.includes('https://***@github.com/org/repo.git/'))

  assert.equal(isSafeRemoteName('origin'), true)
  assert.equal(isSafeRemoteName('upstream-2'), true)
  assert.equal(isSafeRemoteName('--upload-pack=evil'), false)
  assert.equal(isSafeRemoteName('-u'), false)
  assert.equal(isSafeRemoteName('bad name'), false)
})

test('buildStatusBarView refleja texto, ícono y tono según estado', () => {
  const base = {
    workspaceId: 'w1',
    name: 'mi-repo',
    project: null,
    path: 'C:/tmp/mi-repo',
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
    lastFetchedAt: Date.now() - 120_000,
    lastCheckedAt: Date.now(),
    lastError: null,
    pendingCommits: []
  }

  const pushView = buildStatusBarView(base)
  assert.equal(pushView.visible, true)
  assert.equal(pushView.text, 'Push origin ↑2')
  assert.equal(pushView.tone, 'accent')
  assert.equal(pushView.icon, 'upload')

  const divergedView = buildStatusBarView({ ...base, action: 'diverged', ahead: 1, behind: 3 })
  assert.equal(divergedView.text, 'Divergido ↓3 ↑1')
  assert.equal(divergedView.tone, 'danger')
})

test('flujo Git real completo: publish -> push -> fetch -> pull -> diverged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-sync-test-'))
  const remoteDir = join(root, 'remote.git')
  const cloneA = join(root, 'clone-a')
  const cloneB = join(root, 'clone-b')

  try {
    await git(root, ['init', '--bare', '-b', 'main', remoteDir])
    await git(root, ['init', '-b', 'main', cloneA])
    await git(cloneA, ['remote', 'add', 'origin', remoteDir])

    writeFileSync(join(cloneA, 'README.md'), 'hola\n')
    await git(cloneA, ['add', 'README.md'])
    await git(cloneA, ['commit', '-m', 'commit inicial'])

    // 1. Rama nueva sin upstream -> publish
    const beforePublish = await inspectGitRepo(cloneA)
    assert.equal(beforePublish.action, 'publish')
    assert.equal(beforePublish.pendingCommits.length, 1)
    assert.equal(beforePublish.pendingCommits[0]?.subject, 'commit inicial')

    await runGitAction(cloneA, 'publish', beforePublish.remoteName)
    const afterPublish = await inspectGitRepo(cloneA)
    assert.equal(afterPublish.action, 'fetch')
    assert.equal(afterPublish.ahead, 0)

    // 2. Nuevo commit local -> push
    writeFileSync(join(cloneA, 'a.txt'), 'uno\n')
    await git(cloneA, ['add', 'a.txt'])
    await git(cloneA, ['commit', '-m', 'segundo commit'])

    const beforePush = await inspectGitRepo(cloneA)
    assert.equal(beforePush.action, 'push')
    assert.equal(beforePush.ahead, 1)
    await runGitAction(cloneA, 'push', beforePush.remoteName)
    assert.equal((await inspectGitRepo(cloneA)).action, 'fetch')

    // 3. Cambio en otro clon -> fetch + pull en cloneA
    await git(root, ['clone', remoteDir, cloneB])
    writeFileSync(join(cloneB, 'b.txt'), 'remoto\n')
    await git(cloneB, ['add', 'b.txt'])
    await git(cloneB, ['commit', '-m', 'cambio remoto'])
    await git(cloneB, ['push'])

    await runGitAction(cloneA, 'fetch', 'origin')
    const beforePull = await inspectGitRepo(cloneA)
    assert.equal(beforePull.action, 'pull')
    assert.equal(beforePull.behind, 1)

    await runGitAction(cloneA, 'pull', 'origin')
    const afterPull = await inspectGitRepo(cloneA)
    assert.equal(afterPull.action, 'fetch')
    assert.equal(afterPull.behind, 0)

    // 4. Divergencia -> detecta 'diverged'
    writeFileSync(join(cloneA, 'local-div.txt'), 'a\n')
    await git(cloneA, ['add', 'local-div.txt'])
    await git(cloneA, ['commit', '-m', 'commit local divergente'])

    writeFileSync(join(cloneB, 'remoto-div.txt'), 'b\n')
    await git(cloneB, ['add', 'remoto-div.txt'])
    await git(cloneB, ['commit', '-m', 'commit remoto divergente'])
    await git(cloneB, ['push'])

    await runGitAction(cloneA, 'fetch', 'origin')
    const diverged = await inspectGitRepo(cloneA)
    assert.equal(diverged.action, 'diverged')
    assert.equal(diverged.ahead, 1)
    assert.equal(diverged.behind, 1)
    assert.equal(resolvePrimaryAction(diverged.action), 'pull')

    // 5. Inspección de detalle de commit y diff por archivo
    const commitHash = diverged.pendingCommits[0]?.hash
    assert.ok(commitHash && isSafeCommitHash(commitHash))
    const detail = await inspectCommitDetail(cloneA, commitHash)
    assert.equal(detail.subject, 'commit local divergente')
    assert.equal(detail.files.length, 1)
    assert.equal(detail.files[0]?.path, 'local-div.txt')
    assert.equal(detail.files[0]?.status, 'A')
    assert.equal(detail.totalAdded, 1)
    assert.match(detail.diff, /\+a/)

    const singleDiff = await getCommitFileDiff(cloneA, commitHash, 'local-div.txt')
    assert.match(singleDiff.diff, /\+a/)

    // 6. Pull with rebase + autostash resolves divergence without losing local changes
    writeFileSync(join(cloneA, 'dirty.txt'), 'uncommitted\n')
    await runGitAction(cloneA, 'pull', 'origin')
    const rebased = await inspectGitRepo(cloneA)
    assert.equal(rebased.behind, 0)
    assert.equal(rebased.ahead, 1)
    assert.equal(rebased.dirtyCount, 1)

    // 7. Conflict -> rebase aborted, repo left as it was
    writeFileSync(join(cloneA, 'clash.txt'), 'local\n')
    await git(cloneA, ['add', 'clash.txt'])
    await git(cloneA, ['commit', '-m', 'local conflict'])
    await git(cloneB, ['pull'])
    writeFileSync(join(cloneB, 'clash.txt'), 'remoto\n')
    await git(cloneB, ['add', 'clash.txt'])
    await git(cloneB, ['commit', '-m', 'remote conflict'])
    await git(cloneB, ['push'])
    await assert.rejects(runGitAction(cloneA, 'pull', 'origin'))
    const afterConflict = await inspectGitRepo(cloneA)
    assert.equal(afterConflict.action, 'diverged')
    assert.equal(afterConflict.dirtyCount, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('parseCommitFiles y isSafeCommitHash validan stats y seguridad del hash', () => {
  const files = parseCommitFiles(
    'M\tsrc/app.ts\nA\tsrc/new.ts\nD\told.txt\n',
    '10\t3\tsrc/app.ts\n25\t0\tsrc/new.ts\n-\t-\timg.png\n'
  )
  assert.equal(files.find((f) => f.path === 'src/app.ts')?.status, 'M')
  assert.equal(files.find((f) => f.path === 'src/app.ts')?.added, 10)
  assert.equal(files.find((f) => f.path === 'img.png')?.binary, true)
  assert.equal(files.find((f) => f.path === 'old.txt')?.status, 'D')

  assert.equal(isSafeCommitHash('1d8d2bc3'), true)
  assert.equal(isSafeCommitHash('--exec=evil'), false)
  assert.equal(isSafeCommitHash('abc'), false)
})

test('pull with uncommitted changes: clean autostash or reported conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-sync-stash-'))
  const origin = join(root, 'origin')
  const clone = join(root, 'clone')

  try {
    await git(root, ['init', '-b', 'main', origin])
    writeFileSync(join(origin, 'f.txt'), 'uno\ndos\ntres\ncuatro\ncinco\n')
    await git(origin, ['add', 'f.txt'])
    await git(origin, ['commit', '-m', 'base'])
    await git(root, ['clone', origin, clone])

    // 1. GitHub Desktop "Stash changes and continue" case: same file, different lines
    writeFileSync(join(origin, 'f.txt'), 'UNO\ndos\ntres\ncuatro\ncinco\n')
    await git(origin, ['commit', '-am', 'remote line 1'])
    writeFileSync(join(clone, 'f.txt'), 'uno\ndos\ntres\ncuatro\nCINCO\n')
    await git(clone, ['fetch'])
    await runGitAction(clone, 'pull', 'origin')
    const clean = await inspectGitRepo(clone)
    assert.equal(clean.behind, 0)
    assert.equal(clean.dirtyCount, 1)

    // 2. Same line: pull lands, but the conflict is reported and the stash kept as backup
    writeFileSync(join(origin, 'f.txt'), 'UNO\ndos\ntres\ncuatro\nremote\n')
    await git(origin, ['commit', '-am', 'remote line 5'])
    await git(clone, ['fetch'])
    await assert.rejects(runGitAction(clone, 'pull', 'origin'), /conflict in: f\.txt/)
    const { stdout } = await execFileAsync('git', ['stash', 'list'], { cwd: clone })
    assert.match(stdout, /autostash/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
