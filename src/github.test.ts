// Unit tests for gh JSON parsing and CI check aggregation (no network, no gh binary needed).
import { assert, test } from 'orca/testing'
import { headBranchFromUpstream, isSafeBranchName, parsePullRequest, pickPullRequest, summarizeChecks } from './github'

const run = (status: string, conclusion = '') => ({ __typename: 'CheckRun', status, conclusion })
const ctx = (state: string) => ({ __typename: 'StatusContext', state })

test('summarizeChecks aggregates CheckRun and StatusContext into one verdict', () => {
  assert.deepEqual(summarizeChecks([]), { checks: 'none', passed: 0, failed: 0, pending: 0 })
  assert.deepEqual(summarizeChecks(null), { checks: 'none', passed: 0, failed: 0, pending: 0 })

  assert.deepEqual(summarizeChecks([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), ctx('SUCCESS')]), {
    checks: 'success',
    passed: 3,
    failed: 0,
    pending: 0
  })

  // Any failure wins over pending; pending wins over success.
  assert.equal(summarizeChecks([run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS'), run('COMPLETED', 'TIMED_OUT')]).checks, 'failure')
  assert.equal(summarizeChecks([run('COMPLETED', 'SUCCESS'), run('QUEUED')]).checks, 'pending')
  assert.equal(summarizeChecks([ctx('PENDING'), ctx('SUCCESS')]).checks, 'pending')
  assert.equal(summarizeChecks([ctx('ERROR')]).checks, 'failure')
  assert.equal(summarizeChecks([run('COMPLETED', 'ACTION_REQUIRED')]).failed, 1)
})

test('parsePullRequest maps gh pr view JSON and rejects unexpected payloads', () => {
  const pr = parsePullRequest(
    JSON.stringify({
      number: 42,
      url: 'https://github.com/org/repo/pull/42',
      state: 'OPEN',
      isDraft: true,
      statusCheckRollup: [run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS')]
    })
  )
  assert.deepEqual(pr, {
    number: 42,
    url: 'https://github.com/org/repo/pull/42',
    state: 'OPEN',
    isDraft: true,
    checks: 'pending',
    passed: 1,
    failed: 0,
    pending: 1
  })

  const merged = parsePullRequest(
    JSON.stringify({ number: 7, url: 'https://github.com/o/r/pull/7', state: 'MERGED', isDraft: false, statusCheckRollup: [] })
  )
  assert.equal(merged.state, 'MERGED')
  assert.equal(merged.checks, 'none')

  // The URL is opened in the browser later: only https is accepted.
  assert.throws(() => parsePullRequest(JSON.stringify({ number: 1, url: 'javascript:alert(1)', state: 'OPEN' })))
  assert.throws(() => parsePullRequest(JSON.stringify({ url: 'https://x' })))
})

test('isSafeBranchName rejects option-like and malformed names', () => {
  assert.equal(isSafeBranchName('feat/orca-pr'), true)
  assert.equal(isSafeBranchName('release-1.2'), true)
  assert.equal(isSafeBranchName('--upload-pack=evil'), false)
  assert.equal(isSafeBranchName('a..b'), false)
  assert.equal(isSafeBranchName('with space'), false)
  assert.equal(isSafeBranchName(''), false)
})

test('pickPullRequest ignores forks and prefers an open PR over older merged ones', () => {
  const item = (number: number, state: string, isCrossRepository = false) => ({
    number,
    url: `https://github.com/o/r/pull/${number}`,
    state,
    isDraft: false,
    statusCheckRollup: [],
    isCrossRepository
  })
  assert.equal(pickPullRequest('[]'), null)
  // Newest first, as gh returns them: a fork's PR with the same branch name is skipped.
  assert.equal(pickPullRequest(JSON.stringify([item(30, 'OPEN', true), item(12, 'MERGED')]))?.number, 12)
  assert.equal(pickPullRequest(JSON.stringify([item(20, 'CLOSED'), item(18, 'OPEN')]))?.number, 18)
  assert.equal(pickPullRequest(JSON.stringify([item(5, 'OPEN', true)])), null)
})

test('headBranchFromUpstream uses the remote branch name, not the local one', () => {
  assert.equal(headBranchFromUpstream('origin/feat/x', 'origin'), 'feat/x')
  assert.equal(headBranchFromUpstream('origin/renamed-on-remote', 'origin'), 'renamed-on-remote')
  assert.equal(headBranchFromUpstream('fork/feat/x', 'origin'), null)
  assert.equal(headBranchFromUpstream(null, 'origin'), null)
  assert.equal(isSafeBranchName('HEAD'), false)
})

test('pickPullRequest reports checks of an older head commit as pending', () => {
  const pr = {
    number: 7,
    url: 'https://github.com/o/r/pull/7',
    state: 'OPEN',
    headRefOid: 'old',
    statusCheckRollup: [run('COMPLETED', 'SUCCESS')]
  }
  const json = JSON.stringify([pr])
  assert.equal(pickPullRequest(json, 'old')?.checks, 'success')
  assert.equal(pickPullRequest(json)?.checks, 'success')
  const stale = pickPullRequest(json, 'new')
  assert.equal(stale?.checks, 'pending')
  assert.equal(stale?.passed, 0)
})
