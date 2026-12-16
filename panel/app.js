// Origin Sync HTML panel: compact layout, safe DOM (createElement + textContent), i18n (en/es/ja/zh).
'use strict'

const root = document.getElementById('app')
const i18n = window.GIT_SYNC_I18N

const state = {
  snapshot: null,
  refreshing: false,
  pendingActions: new Map(), // workspaceId -> action
  feedback: null, // { workspaceId, ok, text, expiresAt }
  commitsOpen: true,
  syncedOpen: false,
  unpublishedOpen: false,
  dirtyOpen: false,
  filter: '',
  wrapDiff: true,
  selectedCommit: null, // { workspaceId, hash, loading, loadingFile, detail, error }
  armedConfirm: null // "workspaceId:action:target" of a two-step button awaiting its second click
}

let feedbackTimer = null
const CONFIRM_WINDOW_MS = 4000

function currentLang() {
  const setting = state.snapshot && state.snapshot.languageSetting
  return i18n.resolveLang(setting, window.orca && window.orca.locale)
}

function t() {
  const lang = currentLang()
  document.documentElement.lang = lang
  return { lang, s: i18n.dicts[lang] || i18n.dicts.en }
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function svgIcon(name, spinning) {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  if (spinning) svg.setAttribute('class', 'spin')

  const addPath = (d) => {
    const p = document.createElementNS(NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }

  switch (name) {
    case 'upload':
      addPath('M8 12V3M4.5 6.5L8 3l3.5 3.5M3 13.5h10')
      break
    case 'download':
      addPath('M8 3v9M4.5 8.5L8 12l3.5-3.5M3 13.5h10')
      break
    case 'refresh':
      addPath('M13.5 8a5.5 5.5 0 1 1-1.35-3.6M13.5 2.5v2.75h-2.75')
      break
    case 'close':
      addPath('M4 4l8 8M12 4l-8 8')
      break
    case 'chevron-down':
      addPath('M4 6l4 4 4-4')
      break
    case 'chevron-right':
      addPath('M6 4l4 4-4 4')
      break
    default:
      addPath('M5 3.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM11 9.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM5 6.5v6M5 9.5c0-1.5 1.5-2 3-2s3-.5 3-2')
  }
  return svg
}

function formatRepoTitle(ws) {
  const project = typeof ws.project === 'string' ? ws.project.trim() : ''
  if (!project) return ws.name
  if (ws.name && ws.name !== project && ws.name !== ws.branch) {
    return `${project} · ${ws.name}`
  }
  return project
}

function logins() {
  return (state.snapshot && state.snapshot.githubLogins) || []
}

/** Branch without a leading gh login (Orca names worktree branches `<login>/<name>`). */
function displayBranch(branch) {
  if (!branch) return branch
  const slash = branch.indexOf('/')
  return slash > 0 && logins().includes(branch.slice(0, slash)) ? branch.slice(slash + 1) : branch
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Worktree name without the project's name in it ("Ticket 241 hdr" -> "Ticket 241"); null if nothing left. */
function worktreeLabel(ws) {
  const project = typeof ws.project === 'string' ? ws.project.trim() : ''
  let name = (ws.name || '').trim()
  if (project) {
    // "zona-promo" also matches "zona promo" in the worktree name.
    const words = project.split(/[-_\s]+/).map(escapeRegExp).join('[-_\\s]+')
    name = name.replace(new RegExp(`(^|\\s)${words}(?=\\s|$)`, 'ig'), ' ').replace(/\s+/g, ' ').trim()
  }
  if (!name || name === ws.branch || name === displayBranch(ws.branch)) return null
  return name.charAt(0).toUpperCase() + name.slice(1)
}

function getPrimaryMeta(ws, s) {
  const remote = ws.remoteName || 'origin'
  switch (ws.action) {
    case 'publish':
      return {
        label: s.publishBranch,
        shortLabel: s.publishBranch,
        icon: 'upload',
        tone: 'accent',
        action: 'publish'
      }
    case 'push':
      return {
        label: s.push(remote, ws.ahead),
        shortLabel: s.pushShort(ws.ahead),
        icon: 'upload',
        tone: 'accent',
        action: 'push'
      }
    case 'pull':
    case 'diverged':
      return {
        label: s.pull(remote, ws.behind),
        shortLabel: ws.action === 'diverged' ? `↓${ws.behind} ↑${ws.ahead}` : s.pullShort(ws.behind),
        icon: 'download',
        tone: ws.action === 'diverged' ? 'danger' : 'warning',
        action: 'pull'
      }
    case 'fetch':
      return {
        label: s.fetch(remote),
        shortLabel: s.fetchShort,
        icon: 'refresh',
        tone: 'neutral',
        action: 'fetch'
      }
    default:
      return null
  }
}

function effectiveBusy(ws) {
  return ws.busyAction || state.pendingActions.get(ws.workspaceId) || null
}

function isPendingWorkspace(ws) {
  return (
    ws.action === 'push' ||
    ws.action === 'pull' ||
    ws.action === 'publish' ||
    ws.action === 'diverged' ||
    ws.action === 'conflicted' ||
    Boolean(ws.autostash)
  )
}

function setTransientFeedback(workspaceId, ok, text) {
  if (feedbackTimer) {
    clearTimeout(feedbackTimer)
    feedbackTimer = null
  }
  state.feedback = { workspaceId, ok, text }
  if (ok) {
    feedbackTimer = setTimeout(() => {
      if (state.feedback && state.feedback.workspaceId === workspaceId && state.feedback.ok) {
        state.feedback = null
        render()
      }
    }, 4500)
  }
}

async function loadState() {
  const { s } = t()
  try {
    const locale = window.orca && window.orca.locale ? window.orca.locale : undefined
    state.snapshot = await window.orca.plugin.request('sync.getState', locale ? { locale } : undefined)
  } catch (err) {
    setTransientFeedback('', false, err instanceof Error ? err.message : s.loadError)
  }
  render()
}

async function refreshAll() {
  if (state.refreshing) return
  state.refreshing = true
  render()
  try {
    state.snapshot = await window.orca.plugin.request('sync.refresh')
  } finally {
    state.refreshing = false
    render()
  }
}

async function runWorkspaceAction(workspaceId, action, target) {
  const { s } = t()
  state.feedback = null
  state.pendingActions.set(workspaceId, action)
  render()
  try {
    const result = await window.orca.plugin.request(
      'sync.runAction',
      // Orca validates input as strict JSON: an undefined key is rejected as "Invalid input".
      target === undefined ? { workspaceId, action } : { workspaceId, action, target },
      { timeoutMs: 65_000 }
    )
    state.snapshot = result.snapshot
    setTransientFeedback(workspaceId, result.ok, result.message)
  } catch (err) {
    setTransientFeedback(workspaceId, false, err instanceof Error ? err.message : s.actionError)
  } finally {
    state.pendingActions.delete(workspaceId)
  }
  render()
}

/** Native select to pin the repo's GitHub account; '' = automatic (the detected one). */
function renderAccountPicker(ws, s) {
  const select = el('select', 'account-note account-select')
  select.title = s.accountTooltip
  select.setAttribute('aria-label', s.accountTooltip)
  const auto = el('option', '', ws.githubAccount && !ws.githubAccountPin ? s.accountAuto(`@${ws.githubAccount}`) : s.accountAuto(''))
  auto.value = ''
  select.appendChild(auto)
  for (const login of logins()) {
    const option = el('option', '', `@${login}`)
    option.value = login
    select.appendChild(option)
  }
  select.value = ws.githubAccountPin || ''
  select.addEventListener('change', () => setAccount(ws.workspaceId, select.value))
  return select
}

async function setAccount(workspaceId, login) {
  const { s } = t()
  try {
    state.snapshot = await window.orca.plugin.request('sync.setAccount', { workspaceId, login }, { timeoutMs: 65_000 })
  } catch (err) {
    setTransientFeedback(workspaceId, false, err instanceof Error ? err.message : s.actionError)
  }
  render()
}

async function clearWorkspaceError(workspaceId) {
  state.snapshot = await window.orca.plugin.request('sync.clearError', { workspaceId })
  if (state.feedback && state.feedback.workspaceId === workspaceId) {
    state.feedback = null
  }
  render()
}

async function toggleCommit(workspaceId, hash) {
  const { s } = t()
  const cur = state.selectedCommit
  if (cur && cur.workspaceId === workspaceId && cur.hash === hash) {
    state.selectedCommit = null
    render()
    return
  }

  state.selectedCommit = {
    workspaceId,
    hash,
    loading: true,
    loadingFile: false,
    detail: null,
    error: null
  }
  render()

  try {
    const detail = await window.orca.plugin.request('sync.getCommitDetail', { workspaceId, hash })
    if (
      !state.selectedCommit ||
      state.selectedCommit.workspaceId !== workspaceId ||
      state.selectedCommit.hash !== hash
    ) {
      return
    }
    state.selectedCommit = {
      workspaceId,
      hash,
      loading: false,
      loadingFile: false,
      detail,
      error: null
    }
  } catch (err) {
    state.selectedCommit = {
      workspaceId,
      hash,
      loading: false,
      loadingFile: false,
      detail: null,
      error: err instanceof Error ? err.message : s.commitErrorTitle
    }
  }
  render()
}

async function selectCommitFile(workspaceId, hash, filePath) {
  const { s } = t()
  const cur = state.selectedCommit
  if (!cur || !cur.detail || cur.workspaceId !== workspaceId || cur.hash !== hash) return
  if (cur.detail.selectedFile === filePath && !cur.loadingFile) return

  cur.loadingFile = true
  cur.detail = { ...cur.detail, selectedFile: filePath }
  render()

  try {
    const res = await window.orca.plugin.request('sync.getCommitFileDiff', {
      workspaceId,
      hash,
      filePath
    })
    if (
      !state.selectedCommit ||
      !state.selectedCommit.detail ||
      state.selectedCommit.workspaceId !== workspaceId ||
      state.selectedCommit.hash !== hash
    ) {
      return
    }
    state.selectedCommit.loadingFile = false
    state.selectedCommit.detail = {
      ...state.selectedCommit.detail,
      selectedFile: res.filePath,
      diff: res.diff,
      diffLines: res.lines,
      diffTruncated: res.truncated
    }
  } catch (err) {
    if (state.selectedCommit) {
      state.selectedCommit.loadingFile = false
      state.selectedCommit.error = err instanceof Error ? err.message : s.diffError
    }
  }
  render()
}

function renderDiffViewer(detail, loadingFile, s) {
  const box = el('div', 'diff-box')

  const toolbar = el('div', 'diff-toolbar')
  toolbar.appendChild(el('span', 'diff-filename', detail.selectedFile))
  const wrapBtn = el('button', 'btn-ghost', state.wrapDiff ? s.wrapOn : s.wrapOff)
  wrapBtn.type = 'button'
  wrapBtn.addEventListener('click', () => {
    state.wrapDiff = !state.wrapDiff
    render()
  })
  toolbar.appendChild(wrapBtn)
  box.appendChild(toolbar)

  if (loadingFile) {
    box.appendChild(el('div', 'diff-empty', s.loadingDiff))
    return box
  }

  const lines = Array.isArray(detail.diffLines) ? detail.diffLines : []
  if (lines.length === 0) {
    box.appendChild(el('div', 'diff-empty', detail.diff || s.emptyDiff))
    return box
  }

  const scroll = el('div', state.wrapDiff ? 'diff-scroll' : 'diff-scroll nowrap')
  for (const line of lines) {
    const row = el('div', `diff-row ${line.kind}`)
    if (line.kind === 'hunk' || line.kind === 'meta') {
      const text = (line.segments || []).map((seg) => seg.text).join('')
      row.appendChild(el('div', 'diff-code', text))
      scroll.appendChild(row)
      continue
    }

    row.appendChild(el('div', 'diff-num', line.oldLine !== null ? line.oldLine : ''))
    row.appendChild(el('div', 'diff-num', line.newLine !== null ? line.newLine : ''))
    const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ''
    row.appendChild(el('div', 'diff-sign', sign))

    const codeCell = el('div', 'diff-code')
    const segments = Array.isArray(line.segments) ? line.segments : []
    if (segments.length === 0) {
      codeCell.textContent = ' '
    } else {
      for (const seg of segments) {
        if (seg.emph && (line.kind === 'add' || line.kind === 'del')) {
          codeCell.appendChild(
            el('span', line.kind === 'add' ? 'emph-add' : 'emph-del', seg.text)
          )
        } else {
          codeCell.appendChild(document.createTextNode(seg.text))
        }
      }
    }
    row.appendChild(codeCell)
    scroll.appendChild(row)
  }

  box.appendChild(scroll)

  if (detail.diffTruncated) {
    box.appendChild(el('div', 'diff-truncated', s.diffTruncated))
  }
  return box
}

function renderCommitInspector(selected, lang, s) {
  const wrap = el('div', 'inspector')

  if (selected.loading) {
    wrap.appendChild(el('div', 'diff-empty', s.loadingCommit))
    return wrap
  }

  if (selected.error) {
    const callout = el('div', 'callout danger')
    callout.appendChild(el('div', 'callout-title', s.commitErrorTitle))
    callout.appendChild(el('div', '', selected.error))
    wrap.appendChild(callout)
    return wrap
  }

  const detail = selected.detail
  if (!detail) return wrap

  const closeBtn = el('button', 'icon-btn')
  closeBtn.type = 'button'
  closeBtn.title = s.closeDetail
  closeBtn.setAttribute('aria-label', s.closeDetail)
  closeBtn.appendChild(svgIcon('close'))
  closeBtn.addEventListener('click', () => {
    state.selectedCommit = null
    render()
  })

  if (detail.body) {
    const head = el('div', 'inspector-head')
    head.appendChild(el('div', 'inspector-body', detail.body))
    head.appendChild(closeBtn)
    wrap.appendChild(head)
  }

  const meta = el('div', 'inspector-meta')
  meta.appendChild(el('span', '', i18n.formatRelative(detail.timestampMs, lang)))

  const rightMeta = el('span', 'diff-stats')
  rightMeta.appendChild(el('span', 'stat-add', `+${detail.totalAdded}`))
  rightMeta.appendChild(el('span', 'stat-del', `-${detail.totalDeleted}`))
  if (!detail.body) rightMeta.appendChild(closeBtn)
  meta.appendChild(rightMeta)
  wrap.appendChild(meta)

  wrap.appendChild(el('div', 'files-label', s.filesChanged(detail.files.length)))

  if (detail.files.length > 0) {
    const list = el('div', 'file-list')
    for (const file of detail.files) {
      const btn = el(
        'button',
        `file-item${detail.selectedFile === file.path ? ' selected' : ''}`
      )
      btn.type = 'button'
      btn.title = file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path

      const left = el('span', 'file-left')
      left.appendChild(el('span', `file-status ${file.status}`, file.status))
      left.appendChild(el('span', 'file-path', file.path))
      btn.appendChild(left)

      const right = el('span', 'file-stats')
      if (file.binary) {
        right.appendChild(el('span', '', 'bin'))
      } else {
        if (file.added > 0) right.appendChild(el('span', 'stat-add', `+${file.added}`))
        if (file.deleted > 0) right.appendChild(el('span', 'stat-del', `-${file.deleted}`))
      }
      btn.appendChild(right)

      btn.addEventListener('click', () =>
        selectCommitFile(selected.workspaceId, detail.hash, file.path)
      )
      list.appendChild(btn)
    }
    wrap.appendChild(list)
  }

  if (detail.selectedFile) {
    wrap.appendChild(renderDiffViewer(detail, selected.loadingFile, s))
  }

  return wrap
}

/**
 * Ghost button bound to a worker action. `confirmLabel` makes it two-step: the first click arms
 * it (label changes) and only a second click within a few seconds runs the action.
 */
function actionButton(ws, s, action, label, opts = {}) {
  const busy = effectiveBusy(ws)
  const confirmKey = `${ws.workspaceId}:${action}:${opts.target || ''}`
  const armed = opts.confirmLabel && state.armedConfirm === confirmKey
  const btn = el('button', 'btn-ghost')
  btn.type = 'button'
  btn.disabled = busy !== null
  if (opts.icon || busy === action) {
    btn.appendChild(svgIcon(busy === action ? 'refresh' : opts.icon, busy === action))
  }
  btn.appendChild(
    document.createTextNode(busy === action ? s.busyShort[action] : armed ? opts.confirmLabel : label)
  )
  btn.addEventListener('click', () => {
    if (opts.confirmLabel && !armed) {
      state.armedConfirm = confirmKey
      setTimeout(() => {
        if (state.armedConfirm === confirmKey) {
          state.armedConfirm = null
          render()
        }
      }, CONFIRM_WINDOW_MS)
      render()
      return
    }
    state.armedConfirm = null
    runWorkspaceAction(ws.workspaceId, action, opts.target)
  })
  return btn
}

function renderConflicts(ws, s) {
  const callout = el('div', 'callout danger')
  callout.appendChild(el('div', 'callout-title', s.conflictsTitle(ws.conflictedFiles.length)))
  if (ws.operation) {
    // Merge/rebase started outside the plugin: per-file sides differ, so only offer abort.
    callout.appendChild(el('div', '', s.operationBody(ws.operation)))
    callout.appendChild(
      actionButton(ws, s, 'abort-operation', s.abortOperation(ws.operation), {
        icon: 'close',
        confirmLabel: s.confirmAbort
      })
    )
    return callout
  }
  callout.appendChild(el('div', '', s.conflictsBody))
  const list = el('div', 'conflict-list')
  for (const file of ws.conflictedFiles) {
    const row = el('div', 'conflict-row')
    row.appendChild(el('span', 'file-path', file))
    const actions = el('span', 'callout-actions')
    actions.appendChild(actionButton(ws, s, 'resolve-mine', s.keepMine, { target: file }))
    actions.appendChild(actionButton(ws, s, 'resolve-incoming', s.keepIncoming, { target: file }))
    row.appendChild(actions)
    list.appendChild(row)
  }
  callout.appendChild(list)
  return callout
}

function renderAutostash(ws, lang, s) {
  const callout = el('div', 'callout')
  callout.appendChild(el('div', 'callout-title', s.stashTitle))
  callout.appendChild(el('div', '', s.stashBody(i18n.formatRelative(ws.autostash.timestampMs, lang))))
  const actions = el('div', 'callout-actions')
  const target = ws.autostash.hash
  actions.appendChild(actionButton(ws, s, 'stash-restore', s.stashRestore, { icon: 'download', target }))
  actions.appendChild(
    actionButton(ws, s, 'stash-discard', s.stashDiscard, {
      icon: 'close',
      target,
      confirmLabel: s.stashConfirmDiscard
    })
  )
  callout.appendChild(actions)
  return callout
}

const CHECK_GLYPH = { success: '✓', failure: '✗', pending: '●' }

function checksBadge(pr, s) {
  if (pr.checks === 'none') return null
  const badge = el('span', `checks checks-${pr.checks}`, CHECK_GLYPH[pr.checks])
  badge.title = s.checksTooltip(pr.passed, pr.failed, pr.pending)
  return badge
}

/** Existing PR (opens on GitHub) or, for a published branch with its own commits, "Create". */
function renderPullRequest(ws, s) {
  if (!ws.github) return null
  const pr = ws.github.pr
  const frag = document.createDocumentFragment()
  if (pr) {
    const btn = el('button', 'pr-row')
    btn.type = 'button'
    btn.title = s.prOpenTooltip
    btn.appendChild(el('span', 'pr-number', s.prLabel(pr.number)))
    const stateKey = pr.state === 'OPEN' && pr.isDraft ? 'DRAFT' : pr.state
    btn.appendChild(el('span', `pr-state pr-${stateKey.toLowerCase()}`, s.prState[stateKey]))
    const badge = checksBadge(pr, s)
    if (badge) {
      btn.appendChild(badge)
      const counts = [pr.passed && `✓${pr.passed}`, pr.failed && `✗${pr.failed}`, pr.pending && `●${pr.pending}`]
      btn.appendChild(el('span', 'pr-counts', counts.filter(Boolean).join(' ')))
    }
    // openExternal needs this click as its user gesture; Orca asks once per host.
    btn.addEventListener('click', () => {
      if (window.orca.shell) window.orca.shell.openExternal(pr.url).catch(() => {})
    })
    frag.appendChild(btn)
  }
  // Merged/closed PRs stay visible, but new work on the branch can still get a new PR.
  const canCreate =
    (!pr || pr.state !== 'OPEN') &&
    ws.upstream &&
    ws.ahead === 0 &&
    ws.aheadOfDefault > 0 &&
    ws.defaultRef &&
    ws.action !== 'conflicted'
  if (canCreate) {
    frag.appendChild(actionButton(ws, s, 'create-pr', s.createPr, { icon: 'upload', target: ws.defaultRef }))
  }
  return frag.childNodes.length > 0 ? frag : null
}

function renderActiveSection(ws, lang, s) {
  const frag = document.createDocumentFragment()
  const title = formatRepoTitle(ws)

  if (!ws.supported) {
    const box = el('div', 'empty')
    box.appendChild(el('strong', '', title))
    box.appendChild(document.createTextNode(s.remoteUnsupported))
    frag.appendChild(box)
    return frag
  }

  if (!ws.isGitRepo) {
    const box = el('div', 'empty')
    box.appendChild(el('strong', '', title))
    box.appendChild(document.createTextNode(s.notGitRepo))
    frag.appendChild(box)
    return frag
  }

  const zone = el('section', 'active-zone')
  const head = el('div', 'active-head')
  head.appendChild(el('span', 'repo-title', title))

  const metaInline = el('span', 'meta-inline')
  const branchTag = el('span', 'branch-tag', displayBranch(ws.branch) || s.detachedHead)
  if (ws.branch) branchTag.title = ws.branch
  metaInline.appendChild(branchTag)
  if (ws.dirtyCount > 0) {
    const dirty = el('button', 'dirty-note dirty-toggle', `· ${s.uncommitted(ws.dirtyCount)}`)
    dirty.type = 'button'
    dirty.setAttribute('aria-expanded', String(state.dirtyOpen))
    dirty.addEventListener('click', () => {
      state.dirtyOpen = !state.dirtyOpen
      render()
    })
    metaInline.appendChild(dirty)
  }
  if (logins().length >= 2) {
    metaInline.appendChild(renderAccountPicker(ws, s))
  } else if (ws.githubAccount) {
    const account = el('span', 'account-note', `· @${ws.githubAccount}`)
    account.title = s.accountTooltip
    metaInline.appendChild(account)
  }
  head.appendChild(metaInline)
  zone.appendChild(head)
  if (state.dirtyOpen && ws.dirtyFiles && ws.dirtyFiles.length > 0) {
    zone.appendChild(renderDirtyFiles(ws, s))
  }

  const remote = ws.remoteName || 'origin'
  const primary = getPrimaryMeta(ws, s)
  const busy = effectiveBusy(ws)
  const isBusy = busy !== null

  if (ws.action === 'diverged') {
    const callout = el('div', 'callout danger')
    callout.appendChild(el('div', 'callout-title', s.divergedTitle))
    callout.appendChild(el('div', 'diverged-counts', s.divergedCounts(ws.behind, ws.ahead)))
    const pullBtn = el('button', 'btn-primary warning')
    pullBtn.type = 'button'
    pullBtn.disabled = isBusy
    pullBtn.appendChild(svgIcon(busy === 'pull' ? 'refresh' : 'download', busy === 'pull'))
    pullBtn.appendChild(document.createTextNode(busy === 'pull' ? s.busy.pull : primary.label))
    pullBtn.addEventListener('click', () => runWorkspaceAction(ws.workspaceId, 'pull'))
    callout.appendChild(pullBtn)
    const help = el('details', 'callout-help')
    help.appendChild(el('summary', '', s.divergedHelp))
    help.appendChild(el('div', '', s.divergedExplain))
    callout.appendChild(help)
    zone.appendChild(callout)
  } else if (ws.action === 'conflicted') {
    zone.appendChild(renderConflicts(ws, s))
  } else if (ws.action === 'no-remote') {
    const callout = el('div', 'callout')
    callout.appendChild(el('div', 'callout-title', s.noRemoteTitle))
    callout.appendChild(el('div', '', s.noRemoteBody))
    zone.appendChild(callout)
  } else if (ws.action === 'detached') {
    const callout = el('div', 'callout')
    callout.appendChild(el('div', 'callout-title', s.detachedTitle))
    callout.appendChild(el('div', '', s.detachedBody))
    zone.appendChild(callout)
  } else if (primary) {
    const btn = el('button', `btn-primary ${primary.tone}`)
    btn.type = 'button'
    btn.disabled = isBusy
    btn.appendChild(svgIcon(busy ? 'refresh' : primary.icon, Boolean(busy)))
    btn.appendChild(document.createTextNode(busy ? s.busy[busy] : primary.label))
    btn.addEventListener('click', () => runWorkspaceAction(ws.workspaceId, primary.action))
    zone.appendChild(btn)
  }

  const subRow = el('div', 'sub-row')
  const hasOkFeedback = state.feedback && state.feedback.workspaceId === ws.workspaceId && state.feedback.ok
  const statusText = hasOkFeedback
    ? state.feedback.text
    : ws.lastFetchedAt
      ? s.lastFetched(i18n.formatRelative(ws.lastFetchedAt, lang))
      : s.notFetchedYet
  subRow.appendChild(el('span', `sub-status${hasOkFeedback ? ' ok' : ''}`, statusText))

  if (ws.remoteName && primary && primary.action !== 'fetch') {
    const fetchGhost = el('button', 'btn-ghost')
    fetchGhost.type = 'button'
    fetchGhost.disabled = isBusy
    fetchGhost.appendChild(svgIcon('refresh', busy === 'fetch'))
    fetchGhost.appendChild(
      document.createTextNode(busy === 'fetch' ? s.busyShort.fetch : s.fetchShort)
    )
    fetchGhost.addEventListener('click', () => runWorkspaceAction(ws.workspaceId, 'fetch'))
    subRow.appendChild(fetchGhost)
  }
  if (ws.behindDefault > 0 && ws.defaultRef && ws.action !== 'conflicted') {
    subRow.appendChild(
      actionButton(ws, s, 'update-default', s.updateFrom(ws.defaultRef, ws.behindDefault), {
        icon: 'download',
        target: ws.defaultRef
      })
    )
  }
  zone.appendChild(subRow)

  const prNode = renderPullRequest(ws, s)
  if (prNode) zone.appendChild(prNode)

  if (ws.autostash && ws.action !== 'conflicted') {
    zone.appendChild(renderAutostash(ws, lang, s))
  }

  // Failures before git runs (busy, workspace gone, request timeout) only come back as feedback.
  const failedFeedback =
    state.feedback && state.feedback.workspaceId === ws.workspaceId && !state.feedback.ok
      ? state.feedback.text
      : null
  const errorText = ws.lastError || failedFeedback
  if (errorText) {
    const errBox = el('div', 'callout danger')
    const errHead = el('div', 'callout-head')
    errHead.appendChild(el('span', 'callout-title', s.gitErrorTitle))
    const dismiss = el('button', 'btn-ghost', s.dismiss)
    dismiss.type = 'button'
    dismiss.addEventListener('click', () => clearWorkspaceError(ws.workspaceId))
    errHead.appendChild(dismiss)
    errBox.appendChild(errHead)
    errBox.appendChild(el('div', '', errorText))
    zone.appendChild(errBox)
  }

  frag.appendChild(zone)

  if (ws.pendingCommits.length > 0) {
    const sec = el('section', 'section')
    const count = ws.ahead > 0 ? ws.ahead : ws.pendingCommits.length
    const toggle = el('button', 'section-toggle')
    toggle.type = 'button'
    const left = el('span', 'toggle-left')
    left.appendChild(svgIcon(state.commitsOpen ? 'chevron-down' : 'chevron-right'))
    left.appendChild(document.createTextNode(s.commitsToPush(count)))
    toggle.appendChild(left)
    toggle.addEventListener('click', () => {
      state.commitsOpen = !state.commitsOpen
      render()
    })
    sec.appendChild(toggle)

    if (state.commitsOpen) {
      const selected =
        state.selectedCommit &&
        state.selectedCommit.workspaceId === ws.workspaceId &&
        ws.pendingCommits.some((c) => c.hash === state.selectedCommit.hash)
          ? state.selectedCommit
          : null

      const list = el('div', 'commit-list')
      for (const commit of ws.pendingCommits) {
        const item = el(
          'button',
          `commit-item${selected && selected.hash === commit.hash ? ' selected' : ''}`
        )
        item.type = 'button'
        item.appendChild(el('span', 'commit-subject', commit.subject))
        item.appendChild(el('span', 'commit-sub', `${commit.hash} · ${commit.author}`))
        item.addEventListener('click', () => toggleCommit(ws.workspaceId, commit.hash))
        list.appendChild(item)
      }
      sec.appendChild(list)

      // Undo only the newest commit (HEAD); the worker re-checks that it is not on the remote.
      if (ws.action !== 'conflicted' && !ws.operation) {
        const undo = actionButton(ws, s, 'undo-commit', s.undoCommit, {
          icon: 'close',
          target: ws.pendingCommits[0].hash,
          confirmLabel: s.confirmUndo
        })
        undo.title = s.undoTooltip
        const row = el('div', 'undo-row')
        row.appendChild(undo)
        sec.appendChild(row)
      }

      if (selected) {
        sec.appendChild(renderCommitInspector(selected, lang, s))
      }
    }
    frag.appendChild(sec)
  }

  return frag
}

function renderDirtyFiles(ws, s) {
  const list = el('div', 'file-list dirty-list')
  for (const file of ws.dirtyFiles) {
    const row = el('div', 'file-item')
    const left = el('span', 'file-left')
    const code = file.status === '?' ? 'A' : file.status
    left.appendChild(el('span', `file-status ${code}`, file.status))
    const path = el('span', 'file-path', file.path)
    path.title = file.path
    left.appendChild(path)
    row.appendChild(left)
    list.appendChild(row)
  }
  const hidden = ws.dirtyCount - ws.dirtyFiles.length
  if (hidden > 0) list.appendChild(el('div', 'file-item more-files', s.moreFiles(hidden)))
  return list
}

/** `grouped`: the row sits under its project's heading, so the project name is left out. */
function renderRepoRow(ws, s, compactFetch, grouped) {
  const row = el('div', `repo-row${grouped ? ' grouped' : ''}`)
  const info = el('div', 'repo-info')
  const label = worktreeLabel(ws)
  const branchText = displayBranch(ws.branch) || s.detachedHead
  const project = (ws.project || '').trim() || ws.name
  const title = grouped ? label || branchText : label ? `${project} · ${label}` : project
  const name = el('span', 'repo-name', title)
  const rowBadge = ws.github && ws.github.pr ? checksBadge(ws.github.pr, s) : null
  if (rowBadge) name.appendChild(rowBadge)
  info.appendChild(name)
  const subParts = grouped && !label ? [] : [branchText]
  if (ws.dirtyCount > 0) subParts.push(s.uncommitted(ws.dirtyCount))
  if (subParts.length > 0) {
    const sub = el('span', 'repo-sub', subParts.join(' · '))
    if (ws.branch) sub.title = ws.branch
    info.appendChild(sub)
  }
  row.appendChild(info)

  const primary = getPrimaryMeta(ws, s)
  const busy = effectiveBusy(ws)
  const isBusy = busy !== null

  if (primary && compactFetch && primary.action === 'fetch') {
    // In the "Up to date" list, a discreet icon button avoids repeating identical text buttons.
    const iconBtn = el('button', 'icon-btn')
    iconBtn.type = 'button'
    iconBtn.title = primary.label
    iconBtn.setAttribute('aria-label', `${primary.label} (${formatRepoTitle(ws)})`)
    iconBtn.disabled = isBusy
    iconBtn.appendChild(svgIcon('refresh', Boolean(busy)))
    iconBtn.addEventListener('click', () => runWorkspaceAction(ws.workspaceId, 'fetch'))
    row.appendChild(iconBtn)
  } else if (primary) {
    const btn = el('button', `btn-mini ${primary.tone}`)
    if (ws.action === 'diverged') btn.title = s.divergedTitle
    btn.type = 'button'
    btn.disabled = isBusy
    // The diverged label already carries its arrows.
    if (busy || ws.action !== 'diverged') btn.appendChild(svgIcon(busy ? 'refresh' : primary.icon, Boolean(busy)))
    btn.appendChild(document.createTextNode(busy ? s.busyShort[busy] : primary.shortLabel))
    btn.addEventListener('click', () => runWorkspaceAction(ws.workspaceId, primary.action))
    row.appendChild(btn)
  } else {
    row.appendChild(
      el(
        'span',
        `repo-muted-tag${ws.action === 'conflicted' ? ' danger' : ''}`,
        ws.action === 'no-remote'
          ? s.noRemoteShort
          : ws.action === 'conflicted'
            ? s.conflictsShort
            : s.reviewShort
      )
    )
  }

  return row
}

function render() {
  const { lang, s } = t()
  // render() rebuilds the DOM; keep typing in the filter box uninterrupted.
  const filterHadFocus = document.activeElement && document.activeElement.id === 'repo-filter'
  root.replaceChildren()

  const header = el('header', 'header')
  header.appendChild(el('h1', '', 'Origin Sync'))
  const refreshBtn = el('button', 'icon-btn')
  refreshBtn.type = 'button'
  refreshBtn.title = s.refreshTooltip
  refreshBtn.setAttribute('aria-label', s.refreshAria)
  refreshBtn.disabled = state.refreshing
  refreshBtn.appendChild(svgIcon('refresh', state.refreshing))
  refreshBtn.addEventListener('click', refreshAll)
  header.appendChild(refreshBtn)
  root.appendChild(header)

  const snap = state.snapshot
  if (!snap) {
    root.appendChild(el('div', 'empty', s.loadingStatus))
    return
  }

  const active =
    (snap.activeWorkspaceId
      ? snap.workspaces.find((w) => w.workspaceId === snap.activeWorkspaceId)
      : null) || null

  if (active) {
    root.appendChild(renderActiveSection(active, lang, s))
  } else {
    const empty = el('div', 'empty')
    empty.appendChild(el('strong', '', s.noActiveTitle))
    empty.appendChild(document.createTextNode(s.noActiveDesc))
    root.appendChild(empty)
  }

  const others = snap.workspaces.filter(
    (w) => w.workspaceId !== (active && active.workspaceId) && w.supported && w.isGitRepo
  )
  if (others.length > FILTER_MIN_REPOS) root.appendChild(renderFilter(s))
  const query = others.length > FILTER_MIN_REPOS ? state.filter.trim().toLowerCase() : ''
  const shown = query
    ? others.filter((w) => [w.project, w.name, w.branch].some((v) => v && v.toLowerCase().includes(query)))
    : others

  const attention = []
  const toSync = []
  const unpublished = []
  const upToDate = []
  for (const ws of shown) {
    if (ws.action === 'diverged' || ws.action === 'conflicted' || ws.autostash || ws.lastError) attention.push(ws)
    else if (ws.action === 'push' || ws.action === 'pull') toSync.push(ws)
    else if (ws.action === 'publish') unpublished.push(ws)
    else upToDate.push(ws)
  }

  if (query && shown.length === 0) root.appendChild(el('div', 'empty', s.noMatches))
  if (attention.length > 0) root.appendChild(renderFixedSection(s.needsAttention, attention, s, 'attention'))
  if (toSync.length > 0) root.appendChild(renderFixedSection(s.toSync, toSync, s))
  // While filtering, collapsed sections open so matches are visible.
  if (unpublished.length > 0) {
    root.appendChild(renderToggleSection(s.unpublished(unpublished.length), unpublished, s, 'unpublishedOpen', Boolean(query), false))
  }
  if (upToDate.length > 0) {
    root.appendChild(renderToggleSection(s.otherUpToDate(upToDate.length), upToDate, s, 'syncedOpen', Boolean(query), true))
  }

  if (filterHadFocus) {
    const input = document.getElementById('repo-filter')
    if (input) {
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }
  }
}

const FILTER_MIN_REPOS = 15

function renderFilter(s) {
  const input = el('input', 'repo-filter')
  input.id = 'repo-filter'
  input.type = 'search'
  input.placeholder = s.filterPlaceholder
  input.setAttribute('aria-label', s.filterPlaceholder)
  input.value = state.filter
  input.addEventListener('input', () => {
    state.filter = input.value
    render()
  })
  return input
}

/** Rows grouped under a project heading when a project has several of them in the list. */
function renderRepoList(list, s, compactFetch) {
  const box = el('div', 'repo-list')
  const byProject = new Map()
  for (const ws of list) {
    const key = (ws.project || '').trim() || ws.name
    if (!byProject.has(key)) byProject.set(key, [])
    byProject.get(key).push(ws)
  }
  for (const [project, items] of byProject) {
    const grouped = items.length > 1
    if (grouped) {
      const head = el('div', 'project-head')
      head.appendChild(el('span', '', project))
      head.appendChild(el('span', 'count-num', String(items.length)))
      box.appendChild(head)
    }
    for (const ws of items) box.appendChild(renderRepoRow(ws, s, compactFetch, grouped))
  }
  return box
}

function renderFixedSection(title, list, s, tone) {
  const sec = el('section', 'section')
  const bar = el('div', `section-bar${tone ? ` ${tone}` : ''}`)
  bar.appendChild(el('span', '', title))
  bar.appendChild(el('span', 'count-num', String(list.length)))
  sec.appendChild(bar)
  sec.appendChild(renderRepoList(list, s, false))
  return sec
}

function renderToggleSection(title, list, s, openKey, forceOpen, compactFetch) {
  const open = forceOpen || state[openKey]
  const sec = el('section', 'section')
  const toggle = el('button', 'section-toggle')
  toggle.type = 'button'
  toggle.setAttribute('aria-expanded', String(open))
  const left = el('span', 'toggle-left')
  left.appendChild(svgIcon(open ? 'chevron-down' : 'chevron-right'))
  left.appendChild(document.createTextNode(title))
  toggle.appendChild(left)
  toggle.addEventListener('click', () => {
    state[openKey] = !state[openKey]
    render()
  })
  sec.appendChild(toggle)
  if (open) sec.appendChild(renderRepoList(list, s, compactFetch))
  return sec
}

window.orca.plugin.on('sync.updated', (next) => {
  state.snapshot = next
  render()
})

setInterval(() => {
  if (state.snapshot) render()
}, 30_000)

render()
void loadState()
