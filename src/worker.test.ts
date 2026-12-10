// Real worker tests using mountWorker + mockHost against a temporary Git repo.
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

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

test('worker detects pending commit, updates status bar and pushes via command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-git-sync-worker-'))
  const remoteDir = join(root, 'remote.git')
  const repoDir = join(root, 'repo')

  try {
    await git(root, ['init', '--bare', remoteDir])
    await git(root, ['clone', remoteDir, repoDir])
    await git(repoDir, ['checkout', '-b', 'main'])
    writeFileSync(join(repoDir, 'base.txt'), 'v1\n')
    await git(repoDir, ['add', 'base.txt'])
    await git(repoDir, ['commit', '-m', 'base'])
    await git(repoDir, ['push', '-u', 'origin', 'main'])

    // New commit pending push.
    writeFileSync(join(repoDir, 'change.txt'), 'v2\n')
    await git(repoDir, ['add', 'change.txt'])
    await git(repoDir, ['commit', '-m', 'feature listo'])

    const host = mockHost({
      settings: { autoFetchMinutes: 0, notifyOnSuccess: true, pullRequests: false },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-1',
              kind: 'worktree',
              name: 'main',
              project: null,
              projectId: 'proj-1',
              path: repoDir,
              branch: 'main',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': {
          projects: [
            {
              id: 'proj-1',
              name: 'mi-proyecto',
              kind: 'git',
              hostId: 'local',
              path: repoDir
            }
          ],
          truncated: false
        },
        'workspace.readContext': {
          workspaceId: 'ws-1',
          branch: 'main',
          displayName: 'main',
          terminals: []
        },
        'statusBar.update': { ok: true },
        'notifications.show': { delivered: true }
      }
    })

    const worker = await mountWorker(main, { host })

    const initial = await worker.request('sync.getState')
    assert.equal(initial.activeWorkspaceId, 'ws-1')
    assert.equal(initial.workspaces[0]?.project, 'mi-proyecto')
    assert.equal(initial.workspaces[0]?.action, 'push')
    assert.equal(initial.workspaces[0]?.ahead, 1)

    const pendingHash = initial.workspaces[0]?.pendingCommits[0]?.hash
    assert.ok(pendingHash)
    const commitDetail = await worker.request('sync.getCommitDetail', {
      workspaceId: 'ws-1',
      hash: pendingHash
    })
    assert.equal(commitDetail.subject, 'feature listo')
    assert.equal(commitDetail.files[0]?.path, 'change.txt')
    assert.equal(commitDetail.files[0]?.oldPath, null)
    const fileDiff = await worker.request('sync.getCommitFileDiff', {
      workspaceId: 'ws-1',
      hash: pendingHash,
      filePath: 'change.txt'
    })
    assert.match(fileDiff.diff, /\+v2/)

    const statusCallsBefore = host.callsOf('statusBar.update') as { text?: string }[]
    assert.ok(statusCallsBefore.some((c) => c.text === 'Push origin ↑1'))

    // Run the primary command (same one the status bar button triggers).
    const cmdResult = await worker.command('git.syncActive')
    assert.match(String(cmdResult), /Cambios subidos/i)

    const afterPush = await worker.request('sync.getState')
    assert.equal(afterPush.workspaces[0]?.action, 'fetch')
    assert.equal(afterPush.workspaces[0]?.ahead, 0)
    assert.ok(afterPush.workspaces[0]?.lastFetchedAt !== null)

    const statusCallsAfter = host.callsOf('statusBar.update') as { text?: string }[]
    assert.equal(statusCallsAfter.at(-1)?.text, 'Fetch origin')

    // New commit + agent-done event -> auto refresh.
    writeFileSync(join(repoDir, 'agente.txt'), 'v3\n')
    await git(repoDir, ['add', 'agente.txt'])
    await git(repoDir, ['commit', '-m', 'commit de agente'])

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'pane-1',
      state: 'done',
      receivedAt: Date.now()
    })

    // Poll instead of a fixed sleep: 400ms debounce + git inspection time varies by machine.
    let afterAgent = await worker.request('sync.getState')
    for (let waited = 0; afterAgent.workspaces[0]?.action !== 'push' && waited < 5000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      afterAgent = await worker.request('sync.getState')
    }
    assert.equal(afterAgent.workspaces[0]?.action, 'push')
    assert.equal(afterAgent.workspaces[0]?.ahead, 1)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
