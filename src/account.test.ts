// Unit tests for remote parsing, gh account listing and the credential helper text (no gh needed).
import { assert, test } from 'orca/testing'
import {
  buildCredentialHelper,
  credentialArgs,
  forgetAccount,
  isSafeLogin,
  parseGhAccounts,
  parseGitHubRemote,
  pinnedAccount,
  repoAccount,
  setPinnedAccounts
} from './account'

test('parseGitHubRemote reads https and ssh github.com remotes only', () => {
  assert.equal(parseGitHubRemote('https://github.com/acme/hdr.git\n'), 'acme/hdr')
  assert.equal(parseGitHubRemote('https://user@github.com/acme/hdr'), 'acme/hdr')
  assert.equal(parseGitHubRemote('git@github.com:acme/hdr.git'), 'acme/hdr')
  assert.equal(parseGitHubRemote('ssh://git@github.com/acme/my.repo.git'), 'acme/my.repo')
  assert.equal(parseGitHubRemote('https://gitlab.com/acme/hdr.git'), null)
})

test('parseGhAccounts lists signed-in logins with the active one first', () => {
  const json = JSON.stringify({
    hosts: {
      'github.com': [
        { login: 'b', active: false, state: 'success' },
        { login: 'a', active: true, state: 'success' },
        { login: 'c', active: false, state: 'error' },
        { login: 'x;rm', active: false, state: 'success' }
      ]
    }
  })
  assert.deepEqual(parseGhAccounts(json), ['a', 'b'])
})

test('buildCredentialHelper pins the login and refuses unsafe ones', () => {
  const helper = buildCredentialHelper('C:\\Program Files\\GitHub CLI\\gh.exe', 'acme-dev')
  assert.ok(helper.includes("'C:/Program Files/GitHub CLI/gh.exe' auth token --hostname github.com --user acme-dev)"))
  assert.ok(helper.includes('echo username=acme-dev;'))
  assert.equal(isSafeLogin('$(evil)'), false)
  assert.throws(() => buildCredentialHelper('gh', 'a b'))
})

test('credentialArgs resets helpers and adds the login helper as git -c flags', async () => {
  const args = await credentialArgs('acme-dev')
  assert.equal(args.length, 4)
  assert.equal(args[0], '-c')
  assert.equal(args[1], 'credential.https://github.com.helper=')
  assert.ok(args[3].includes('--user acme-dev)'))
})

test('panel pin is used before git config and forgetAccount resolves it again', async () => {
  // A path that is not a repo: only the panel pin can answer, git is never asked.
  const path = '/nonexistent/orca-sync-pin-test'
  setPinnedAccounts({ [path]: 'acme-dev' })
  assert.equal(pinnedAccount(path), 'acme-dev')
  assert.equal(await repoAccount(path, 'origin'), 'acme-dev')

  setPinnedAccounts({ [path]: 'acme-bot' })
  assert.equal(await repoAccount(path, 'origin'), 'acme-dev', 'cached until forgotten')
  forgetAccount(path)
  assert.equal(await repoAccount(path, 'origin'), 'acme-bot')

  setPinnedAccounts({ [path]: '$(evil)' })
  forgetAccount(path)
  assert.notEqual(await repoAccount(path, 'origin'), '$(evil)')
  setPinnedAccounts({})
  forgetAccount(path)
})
