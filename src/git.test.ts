// Unit tests plus real integration tests against temporary Git repos.
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from 'orca/testing'
import {
  buildStatusBarView,
  computeSyncAction,
  getCommitFileDiff,
  isLongLivedBranch,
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

test('parsePorcelainV2 extracts branch, upstream, ahead/behind and modified files', () => {
  const sample = [
    '# branch.oid 1234567890abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +3 -1',
    '1 .M N... 100644 100644 100644 abc def src/a.ts',
    '? new.txt'
  ].join('\n')

  const parsed = parsePorcelainV2(sample)
  assert.equal(parsed.branch, 'main')
  assert.equal(parsed.upstream, 'origin/main')
  assert.equal(parsed.ahead, 3)
  assert.equal(parsed.behind, 1)
  assert.equal(parsed.dirtyCount, 2)
  assert.deepEqual(parsed.dirtyFiles, [
    { status: 'M', path: 'src/a.ts' },
    { status: '?', path: 'new.txt' }
  ])
  assert.equal(parsed.detached, false)
  assert.equal(computeSyncAction(parsed, 'origin'), 'diverged')
})

test('computeSyncAction covers the GitHub Desktop-style state machine', () => {
  const base = {
    oid: 'abc',
    branch: 'feat/sync',
    upstream: 'origin/feat/sync',
    ahead: 0,
    behind: 0,
    dirtyCount: 0,
    dirtyFiles: [],
    detached: false,
    conflictedFiles: [] as string[]
  }
  assert.equal(computeSyncAction(base, 'origin'), 'fetch')
  assert.equal(computeSyncAction({ ...base, ahead: 2 }, 'origin'), 'push')
  assert.equal(computeSyncAction({ ...base, behind: 4 }, 'origin'), 'pull')
  assert.equal(computeSyncAction({ ...base, ahead: 1, behind: 1 }, 'origin'), 'diverged')
  assert.equal(computeSyncAction({ ...base, upstream: null }, 'origin'), 'publish')
  assert.equal(computeSyncAction(base, null), 'no-remote')
  assert.equal(computeSyncAction({ ...base, detached: true, branch: null }, 'origin'), 'detached')
  // Conflicts win over everything, including the detached HEAD a rebase in progress reports.
  assert.equal(computeSyncAction({ ...base, conflictedFiles: ['a.ts'] }, 'origin'), 'conflicted')
  assert.equal(computeSyncAction({ ...base, detached: true, branch: null }, 'origin', 'rebase'), 'conflicted')
  assert.equal(resolvePrimaryAction('conflicted'), null)
})

test('sanitizeGitError redacts credentials in remote URLs and validates remote names', () => {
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

test('buildStatusBarView reflects text, icon and tone per state', () => {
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
    dirtyFiles: [],
    detached: false,
    action: 'push' as const,
    busyAction: null,
    lastFetchedAt: Date.now() - 120_000,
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

  const pushView = buildStatusBarView(base)
  assert.equal(pushView.visible, true)
  assert.equal(pushView.text, 'Push origin ↑2')
  assert.equal(pushView.tone, 'accent')
  assert.equal(pushView.icon, 'upload')

  const divergedView = buildStatusBarView({ ...base, action: 'diverged', ahead: 1, behind: 3 })
  assert.equal(divergedView.text, 'Divergido ↓3 ↑1')
  assert.equal(divergedView.tone, 'danger')
})

test('full real Git flow: publish -> push -> fetch -> pull -> diverged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-sync-test-'))
  const remoteDir = join(root, 'remote.git')
  const cloneA = join(root, 'clone-a')
  const cloneB = join(root, 'clone-b')

  try {
    await git(root, ['init', '--bare', '-b', 'main', remoteDir])
    await git(root, ['init', '-b', 'main', cloneA])
    await git(cloneA, ['remote', 'add', 'origin', remoteDir])

    writeFileSync(join(cloneA, 'README.md'), 'hello\n')
    await git(cloneA, ['add', 'README.md'])
    await git(cloneA, ['commit', '-m', 'initial commit'])

    // 1. New branch without upstream -> publish
    const beforePublish = await inspectGitRepo(cloneA)
    assert.equal(beforePublish.action, 'publish')
    assert.equal(beforePublish.pendingCommits.length, 1)
    assert.equal(beforePublish.pendingCommits[0]?.subject, 'initial commit')

    await runGitAction(cloneA, 'publish', beforePublish.remoteName)
    const afterPublish = await inspectGitRepo(cloneA)
    assert.equal(afterPublish.action, 'fetch')
    assert.equal(afterPublish.ahead, 0)

    // 2. New local commit -> push
    writeFileSync(join(cloneA, 'a.txt'), 'uno\n')
    await git(cloneA, ['add', 'a.txt'])
    await git(cloneA, ['commit', '-m', 'second commit'])

    const beforePush = await inspectGitRepo(cloneA)
    assert.equal(beforePush.action, 'push')
    assert.equal(beforePush.ahead, 1)
    await runGitAction(cloneA, 'push', beforePush.remoteName)
    assert.equal((await inspectGitRepo(cloneA)).action, 'fetch')

    // 3. Change in another clone -> fetch + pull in cloneA
    await git(root, ['clone', remoteDir, cloneB])
    writeFileSync(join(cloneB, 'b.txt'), 'remote\n')
    await git(cloneB, ['add', 'b.txt'])
    await git(cloneB, ['commit', '-m', 'remote change'])
    await git(cloneB, ['push'])

    await runGitAction(cloneA, 'fetch', 'origin')
    const beforePull = await inspectGitRepo(cloneA)
    assert.equal(beforePull.action, 'pull')
    assert.equal(beforePull.behind, 1)

    await runGitAction(cloneA, 'pull', 'origin')
    const afterPull = await inspectGitRepo(cloneA)
    assert.equal(afterPull.action, 'fetch')
    assert.equal(afterPull.behind, 0)

    // 4. Divergence -> detects 'diverged'
    writeFileSync(join(cloneA, 'local-div.txt'), 'a\n')
    await git(cloneA, ['add', 'local-div.txt'])
    await git(cloneA, ['commit', '-m', 'diverging local commit'])

    writeFileSync(join(cloneB, 'remote-div.txt'), 'b\n')
    await git(cloneB, ['add', 'remote-div.txt'])
    await git(cloneB, ['commit', '-m', 'diverging remote commit'])
    await git(cloneB, ['push'])

    await runGitAction(cloneA, 'fetch', 'origin')
    const diverged = await inspectGitRepo(cloneA)
    assert.equal(diverged.action, 'diverged')
    assert.equal(diverged.ahead, 1)
    assert.equal(diverged.behind, 1)
    assert.equal(resolvePrimaryAction(diverged.action), 'pull')

    // 5. Commit detail and per-file diff inspection
    const commitHash = diverged.pendingCommits[0]?.hash
    assert.ok(commitHash && isSafeCommitHash(commitHash))
    const detail = await inspectCommitDetail(cloneA, commitHash)
    assert.equal(detail.subject, 'diverging local commit')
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
    writeFileSync(join(cloneB, 'clash.txt'), 'remote\n')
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

test('parseCommitFiles and isSafeCommitHash validate stats and hash safety', () => {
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
    writeFileSync(join(origin, 'f.txt'), 'one\ntwo\nthree\nfour\nfive\n')
    await git(origin, ['add', 'f.txt'])
    await git(origin, ['commit', '-m', 'base'])
    await git(root, ['clone', origin, clone])

    // 1. GitHub Desktop "Stash changes and continue" case: same file, different lines
    writeFileSync(join(origin, 'f.txt'), 'ONE\ntwo\nthree\nfour\nfive\n')
    await git(origin, ['commit', '-am', 'remote line 1'])
    writeFileSync(join(clone, 'f.txt'), 'one\ntwo\nthree\nfour\nFIVE\n')
    await git(clone, ['fetch'])
    await runGitAction(clone, 'pull', 'origin')
    const clean = await inspectGitRepo(clone)
    assert.equal(clean.behind, 0)
    assert.equal(clean.dirtyCount, 1)

    // 2. Same line: pull lands, but the conflict is reported and the stash kept as backup
    writeFileSync(join(origin, 'f.txt'), 'ONE\ntwo\nthree\nfour\nremote\n')
    await git(origin, ['commit', '-am', 'remote line 5'])
    await git(clone, ['fetch'])
    await assert.rejects(runGitAction(clone, 'pull', 'origin'), /conflict in: f\.txt/)
    const { stdout } = await execFileAsync('git', ['stash', 'list'], { cwd: clone })
    assert.match(stdout, /autostash/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function gitOut(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

/** Origin repo on `main` with a 5-line file, plus a clone of it. */
async function setupOriginAndClone(prefix: string): Promise<{ root: string; origin: string; clone: string }> {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const origin = join(root, 'origin')
  const clone = join(root, 'clone')
  await git(root, ['init', '-b', 'main', origin])
  writeFileSync(join(origin, 'f.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  writeFileSync(join(origin, 'g.txt'), 'alpha\n')
  writeFileSync(join(origin, 'café.txt'), 'base\n')
  await git(origin, ['add', '.'])
  await git(origin, ['commit', '-m', 'base'])
  await git(root, ['clone', origin, clone])
  return { root, origin, clone }
}

test('autostash conflict: conflicted state, per-file resolve and stash discard', async () => {
  const { root, origin, clone } = await setupOriginAndClone('orca-git-sync-resolve-')
  try {
    writeFileSync(join(origin, 'f.txt'), 'one\ntwo\nthree\nfour\nremote\n')
    writeFileSync(join(origin, 'g.txt'), 'remote-alpha\n')
    writeFileSync(join(origin, 'café.txt'), 'remote\n')
    await git(origin, ['commit', '-am', 'remote edits'])
    writeFileSync(join(clone, 'f.txt'), 'one\ntwo\nthree\nfour\nlocal\n')
    writeFileSync(join(clone, 'g.txt'), 'local-alpha\n')
    writeFileSync(join(clone, 'café.txt'), 'local\n')
    await git(clone, ['fetch'])
    await assert.rejects(runGitAction(clone, 'pull', 'origin'))

    const conflicted = await inspectGitRepo(clone)
    assert.equal(conflicted.action, 'conflicted')
    // Non-ASCII names come through unquoted thanks to -z.
    assert.deepEqual([...conflicted.conflictedFiles].sort(), ['café.txt', 'f.txt', 'g.txt'])
    assert.equal(conflicted.operation, null)
    assert.ok(conflicted.autostash && isSafeCommitHash(conflicted.autostash.hash))

    // Guard rails: only conflicted paths and existing stashes are accepted.
    await assert.rejects(runGitAction(clone, 'resolve-mine', 'origin', 'nope.txt'), /not in conflict/)
    await assert.rejects(runGitAction(clone, 'stash-discard', 'origin', 'deadbeef'), /no longer exist/)

    // A conflicted file already edited by hand is never overwritten.
    writeFileSync(join(clone, 'g.txt'), 'merged by hand\n')
    await assert.rejects(runGitAction(clone, 'resolve-mine', 'origin', 'g.txt'), /edited by hand/)
    writeFileSync(join(clone, 'g.txt'), '<<<<<<< Updated upstream\nremote-alpha\n=======\nlocal-alpha\n>>>>>>> Stashed changes\n')

    await runGitAction(clone, 'resolve-mine', 'origin', 'f.txt')
    await runGitAction(clone, 'resolve-incoming', 'origin', 'g.txt')
    await runGitAction(clone, 'resolve-mine', 'origin', 'café.txt')
    assert.equal(readFileSync(join(clone, 'café.txt'), 'utf8').replace(/\r/g, ''), 'local\n')
    assert.equal(readFileSync(join(clone, 'f.txt'), 'utf8').replace(/\r/g, ''), 'one\ntwo\nthree\nfour\nlocal\n')
    assert.equal(readFileSync(join(clone, 'g.txt'), 'utf8').replace(/\r/g, ''), 'remote-alpha\n')

    const resolved = await inspectGitRepo(clone)
    assert.equal(resolved.action, 'fetch')
    assert.equal(resolved.conflictedFiles.length, 0)
    assert.equal(resolved.dirtyCount, 2)
    assert.ok(resolved.autostash, 'stash is kept as a backup until discarded')

    await runGitAction(clone, 'stash-discard', 'origin', resolved.autostash.hash)
    assert.equal((await inspectGitRepo(clone)).autostash, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('stash-restore re-applies an autostash entry and drops it', async () => {
  const { root, clone } = await setupOriginAndClone('orca-git-sync-restore-')
  try {
    writeFileSync(join(clone, 'g.txt'), 'saved\n')
    const hash = (await gitOut(clone, ['stash', 'create'])).trim()
    await git(clone, ['stash', 'store', '-m', 'autostash', hash])
    await git(clone, ['checkout', '--', 'g.txt'])

    const before = await inspectGitRepo(clone)
    assert.equal(before.autostash?.hash, hash)
    assert.equal(before.dirtyCount, 0)

    // A stash the user created by hand is never restored or dropped by the plugin.
    writeFileSync(join(clone, 'f.txt'), 'user wip\n')
    const userHash = (await gitOut(clone, ['stash', 'create'])).trim()
    await git(clone, ['stash', 'store', '-m', 'my wip', userHash])
    await git(clone, ['checkout', '--', 'f.txt'])
    await assert.rejects(runGitAction(clone, 'stash-discard', 'origin', userHash), /no longer exist/)
    assert.match(await gitOut(clone, ['stash', 'list']), /my wip/)

    await runGitAction(clone, 'stash-restore', 'origin', hash)
    assert.equal(readFileSync(join(clone, 'g.txt'), 'utf8').replace(/\r/g, ''), 'saved\n')
    const after = await inspectGitRepo(clone)
    assert.equal(after.autostash, null)
    assert.equal(after.dirtyCount, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('merge in progress: reported as conflicted and only abortable', async () => {
  const { root, clone } = await setupOriginAndClone('orca-git-sync-abort-')
  try {
    await git(clone, ['checkout', '-b', 'other'])
    writeFileSync(join(clone, 'g.txt'), 'other\n')
    await git(clone, ['commit', '-am', 'other side'])
    await git(clone, ['checkout', 'main'])
    writeFileSync(join(clone, 'g.txt'), 'main\n')
    await git(clone, ['commit', '-am', 'main side'])
    await assert.rejects(git(clone, ['merge', 'other']))

    const merging = await inspectGitRepo(clone)
    assert.equal(merging.operation, 'merge')
    assert.equal(merging.action, 'conflicted')
    await assert.rejects(runGitAction(clone, 'resolve-mine', 'origin', 'g.txt'), /Finish or abort/)
    await assert.rejects(runGitAction(clone, 'update-default', 'origin'), /merge is in progress/)
    await assert.rejects(runGitAction(clone, 'pull', 'origin'), /merge is in progress/)
    assert.equal((await inspectGitRepo(clone)).operation, 'merge', 'the user merge must survive')

    await runGitAction(clone, 'abort-operation', 'origin')
    const aborted = await inspectGitRepo(clone)
    assert.equal(aborted.operation, null)
    assert.equal(aborted.conflictedFiles.length, 0)

    // Cherry-pick conflicts are detected too (their ours/theirs differ, so abort-only).
    await assert.rejects(git(clone, ['cherry-pick', 'other']))
    assert.equal((await inspectGitRepo(clone)).operation, 'cherry-pick')
    await runGitAction(clone, 'abort-operation', 'origin')
    assert.equal((await inspectGitRepo(clone)).operation, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('update-default merges the remote default branch, aborting on conflict', async () => {
  const { root, origin, clone } = await setupOriginAndClone('orca-git-sync-update-')
  try {
    await git(clone, ['checkout', '-b', 'feat'])
    writeFileSync(join(clone, 'feat.txt'), 'feature\n')
    await git(clone, ['add', 'feat.txt'])
    await git(clone, ['commit', '-m', 'feature work'])

    writeFileSync(join(origin, 'main.txt'), 'main\n')
    await git(origin, ['add', 'main.txt'])
    await git(origin, ['commit', '-m', 'main moves on'])
    await git(clone, ['fetch'])

    const behind = await inspectGitRepo(clone)
    assert.equal(behind.defaultRef, 'origin/main')
    assert.equal(behind.behindDefault, 1)
    assert.equal(behind.aheadOfDefault, 1)

    await assert.rejects(runGitAction(clone, 'update-default', 'origin', 'origin/other'), /changed/)
    await runGitAction(clone, 'update-default', 'origin', 'origin/main')
    assert.equal((await inspectGitRepo(clone)).behindDefault, 0)

    // Same line changed on both sides -> merge aborted, branch left as it was.
    writeFileSync(join(clone, 'g.txt'), 'feat-alpha\n')
    await git(clone, ['commit', '-am', 'feat edits g'])
    writeFileSync(join(origin, 'g.txt'), 'main-alpha\n')
    await git(origin, ['commit', '-am', 'main edits g'])
    await git(clone, ['fetch'])
    const headBefore = (await gitOut(clone, ['rev-parse', 'HEAD'])).trim()

    await assert.rejects(runGitAction(clone, 'update-default', 'origin'))
    const afterConflict = await inspectGitRepo(clone)
    assert.equal(afterConflict.operation, null)
    assert.equal(afterConflict.conflictedFiles.length, 0)
    assert.equal(afterConflict.behindDefault, 1)
    assert.equal((await gitOut(clone, ['rev-parse', 'HEAD'])).trim(), headBefore)

    // Environment branch: button hidden and the action refused, even from a stale panel.
    await git(clone, ['checkout', '-b', 'test'])
    const env = await inspectGitRepo(clone)
    assert.equal(env.behindDefault, 0)
    assert.equal(env.aheadOfDefault, 0)
    await assert.rejects(runGitAction(clone, 'update-default', 'origin', 'origin/main'), /long-lived/)
    await assert.rejects(runGitAction(clone, 'create-pr', 'origin', 'origin/main'), /long-lived/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('isLongLivedBranch matches environment and version branches only', () => {
  for (const b of ['test', 'Staging', 'main', '13.0', '17', 'release/2.1', 'production']) {
    assert.equal(isLongLivedBranch(b), true, b)
  }
  for (const b of ['feat/test', 'fix-13.0-tax', 'testing-x', 'ticket-33959', null]) {
    assert.equal(isLongLivedBranch(b), false, String(b))
  }
})

test('parsePorcelainV2 lists unmerged paths as conflicted', () => {
  const parsed = parsePorcelainV2(
    [
      '# branch.oid abc',
      '# branch.head main',
      'u UU N... 100644 100644 100644 100644 h1 h2 h3 src/with space.ts',
      '1 .M N... 100644 100644 100644 abc def other.ts'
    ].join('\n')
  )
  assert.deepEqual(parsed.conflictedFiles, ['src/with space.ts'])
  assert.equal(parsed.dirtyCount, 2)

  const nul = parsePorcelainV2(
    [
      '# branch.head main',
      'u UU N... 100644 100644 100644 100644 h1 h2 h3 café.txt',
      '2 R. N... 100644 100644 100644 h1 h2 R100 new.txt',
      '1 looks-like-a-record.txt',
      ''
    ].join('\0')
  )
  assert.deepEqual(nul.conflictedFiles, ['café.txt'])
  assert.equal(nul.dirtyCount, 2, 'the origPath record after a rename is not counted')
  assert.deepEqual(nul.dirtyFiles, [
    { status: 'U', path: 'café.txt' },
    { status: 'R', path: 'new.txt' }
  ])
})

test('undo-commit soft-resets an unpushed commit and refuses a pushed one', async () => {
  const { root, clone } = await setupOriginAndClone('orca-git-sync-undo-')
  try {
    writeFileSync(join(clone, 'g.txt'), 'local\n')
    await git(clone, ['commit', '-am', 'local edit'])
    const before = await inspectGitRepo(clone)
    const hash = before.pendingCommits[0].hash
    await assert.rejects(runGitAction(clone, 'undo-commit', 'origin', 'deadbeef'), /changed/)

    await runGitAction(clone, 'undo-commit', 'origin', hash)
    assert.equal(await gitOut(clone, ['rev-parse', 'HEAD']), await gitOut(clone, ['rev-parse', 'origin/main']))
    // The changes survive, staged.
    assert.equal((await gitOut(clone, ['diff', '--cached', '--name-only'])).trim(), 'g.txt')

    await git(clone, ['commit', '-m', 'local edit again'])
    // Simulate a push: the commit is now on a remote-tracking branch.
    await git(clone, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
    const pushed = (await gitOut(clone, ['rev-parse', '--short', 'HEAD'])).trim()
    await assert.rejects(runGitAction(clone, 'undo-commit', 'origin', pushed), /already on the remote/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
