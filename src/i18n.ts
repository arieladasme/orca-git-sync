// Worker translations (status bar, notifications, messages) for en, es, ja, zh.
import type { RecoveryGitAction, RunnableGitAction, SyncGitAction } from './protocol'

export type Lang = 'en' | 'es' | 'ja' | 'zh'

export function resolveLang(setting?: unknown, hostLocale?: string | null): Lang {
  if (setting === 'en' || setting === 'es' || setting === 'ja' || setting === 'zh') {
    return setting
  }
  const raw = (hostLocale || Intl.DateTimeFormat().resolvedOptions().locale || 'en').toLowerCase()
  if (raw.startsWith('es')) return 'es'
  if (raw.startsWith('ja')) return 'ja'
  if (raw.startsWith('zh')) return 'zh'
  return 'en'
}

export function formatRelativeTime(timestampMs: number | null, lang: Lang, nowMs = Date.now()): string {
  if (!timestampMs) return STRINGS[lang].never
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'long' })
  if (diffSec < 45) return STRINGS[lang].justNow
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return rtf.format(-mins, 'minute')
  const hours = Math.floor(mins / 60)
  if (hours < 24) return rtf.format(-hours, 'hour')
  const days = Math.floor(hours / 24)
  return rtf.format(-days, 'day')
}

const SYNC_ACTIONS: ReadonlySet<RunnableGitAction> = new Set<SyncGitAction>(['fetch', 'push', 'pull', 'publish'])

function isSyncAction(action: RunnableGitAction): action is SyncGitAction {
  return SYNC_ACTIONS.has(action)
}

/** Success message for any action: sync actions mention remote/branch, recovery ones are fixed text. */
export function actionDoneMessage(
  lang: Lang,
  action: RunnableGitAction,
  remote: string,
  branch: string | null
): string {
  const t = STRINGS[lang]
  return isSyncAction(action) ? t.actionDone(action, remote, branch) : t.recoveryDone[action]
}

export type WorkerStrings = {
  never: string
  justNow: string
  noLocalRepoTooltip: string
  detachedHead: string
  noRemote: string
  gitError: string
  inProgressTooltip: string
  publishBranch: string
  pushLabel: (remote: string, n: number) => string
  pullLabel: (remote: string, n: number) => string
  fetchLabel: (remote: string) => string
  divergedLabel: (behind: number, ahead: number) => string
  busyStatus: Record<RunnableGitAction, string>
  recoveryDone: Record<RecoveryGitAction, string>
  conflictedLabel: (files: number) => string
  conflictedTooltip: (repo: string, branch: string) => string
  conflictedMsg: string
  publishTooltip: (repo: string, branch: string, remote: string) => string
  pushTooltip: (repo: string, branch: string, n: number, fetched: string) => string
  pullTooltip: (repo: string, branch: string, n: number, fetched: string) => string
  divergedTooltip: (repo: string, branch: string, fetched: string) => string
  noRemoteTooltip: (repo: string, branch: string) => string
  detachedTooltip: (repo: string) => string
  errorTooltip: (repo: string, branch: string, err: string) => string
  fetchTooltip: (repo: string, branch: string, fetched: string) => string
  actionDone: (action: SyncGitAction, remote: string, branch: string | null) => string
  noRemoteMsg: string
  detachedMsg: string
  manualRequiredTitle: string
  errorTitle: (action: RunnableGitAction) => string
  busyError: string
  notFoundError: string
  unsupportedError: string
  noFocusedSync: string
  noFocusedFetch: string
}

export const STRINGS: Record<Lang, WorkerStrings> = {
  en: {
    never: 'never',
    justNow: 'just now',
    noLocalRepoTooltip: 'Origin Sync: no local Git repository focused',
    detachedHead: 'Detached HEAD',
    noRemote: 'No remote',
    gitError: 'Git error',
    inProgressTooltip: 'Operation in progress...',
    publishBranch: 'Publish branch',
    pushLabel: (r, n) => `Push ${r} ↑${n}`,
    pullLabel: (r, n) => `Pull ${r} ↓${n}`,
    fetchLabel: (r) => `Fetch ${r}`,
    divergedLabel: (b, a) => `Diverged ↓${b} ↑${a}`,
    busyStatus: { fetch: 'Fetching...', push: 'Pushing...', pull: 'Pulling...', publish: 'Publishing...', 'update-default': 'Updating...', 'stash-restore': 'Restoring...', 'stash-discard': 'Discarding...', 'resolve-mine': 'Resolving...', 'resolve-incoming': 'Resolving...', 'abort-operation': 'Aborting...', 'create-pr': 'Creating PR...', 'undo-commit': 'Undoing...' },
    recoveryDone: {
      'update-default': 'Merged the default branch into this branch.',
      'stash-restore': 'Stashed changes restored.',
      'stash-discard': 'Stashed changes discarded.',
      'resolve-mine': 'Kept your version.',
      'resolve-incoming': 'Kept the incoming version.',
      'abort-operation': 'Merge/rebase aborted.',
      'create-pr': 'Pull request created.',
      'undo-commit': 'Commit undone; its changes are staged.'
    },
    conflictedLabel: (n) => (n > 0 ? `Conflicts (${n})` : 'Merge/rebase in progress'),
    conflictedTooltip: (repo, br) => `${repo} (${br}) · Resolve conflicts from the Origin Sync panel`,
    conflictedMsg: 'Resolve the conflicts from the Origin Sync panel before syncing.',
    publishTooltip: (repo, br, r) => `${repo} (${br}) · Local branch without upstream · Click to publish to ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) to push · Last fetched ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) to pull · Last fetched ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · Diverged: click to pull with rebase · Last fetched ${f}`,
    noRemoteTooltip: (repo, br) => `${repo} (${br}) · Configure an origin remote to sync`,
    detachedTooltip: (repo) => `${repo} · Switch to a branch to sync`,
    errorTooltip: (repo, br, e) => `${repo} (${br}) · ${e}`,
    fetchTooltip: (repo, br, f) => `${repo} (${br}) · Up to date · Last fetched ${f}`,
    actionDone: (a, r, br) => {
      const b = br ? ` (${br})` : ''
      if (a === 'publish') return `Branch published to ${r}${b}.`
      if (a === 'push') return `Pushed changes to ${r}${b}.`
      if (a === 'pull') return `Pulled changes from ${r}${b}.`
      return `Fetched ${r}${b}.`
    },
    noRemoteMsg: 'This repository has no configured remote (e.g. origin).',
    detachedMsg: 'Switch to a local branch before syncing.',
    manualRequiredTitle: 'Origin Sync: manual action required',
    errorTitle: (a) => `Origin Sync: ${a} failed`,
    busyError: 'A Git operation is already running in this workspace.',
    notFoundError: 'Selected workspace was not found.',
    unsupportedError: 'This workspace is not a supported local Git repository.',
    noFocusedSync: 'No focused workspace to sync.',
    noFocusedFetch: 'No focused workspace to fetch.'
  },
  es: {
    never: 'nunca',
    justNow: 'hace unos segundos',
    noLocalRepoTooltip: 'Origin Sync: sin repositorio Git local enfocado',
    detachedHead: 'HEAD desacoplado',
    noRemote: 'Sin remoto',
    gitError: 'Error Git',
    inProgressTooltip: 'Operación en curso...',
    publishBranch: 'Publish branch',
    pushLabel: (r, n) => `Push ${r} ↑${n}`,
    pullLabel: (r, n) => `Pull ${r} ↓${n}`,
    fetchLabel: (r) => `Fetch ${r}`,
    divergedLabel: (b, a) => `Divergido ↓${b} ↑${a}`,
    busyStatus: { fetch: 'Fetching...', push: 'Pushing...', pull: 'Pulling...', publish: 'Publishing...', 'update-default': 'Actualizando...', 'stash-restore': 'Restaurando...', 'stash-discard': 'Descartando...', 'resolve-mine': 'Resolviendo...', 'resolve-incoming': 'Resolviendo...', 'abort-operation': 'Abortando...', 'create-pr': 'Creando PR...', 'undo-commit': 'Deshaciendo...' },
    recoveryDone: {
      'update-default': 'Rama principal integrada en esta rama.',
      'stash-restore': 'Cambios guardados restaurados.',
      'stash-discard': 'Cambios guardados descartados.',
      'resolve-mine': 'Se mantuvo tu versión.',
      'resolve-incoming': 'Se mantuvo la versión entrante.',
      'abort-operation': 'Merge/rebase abortado.',
      'create-pr': 'Pull request creado.',
      'undo-commit': 'Commit deshecho; sus cambios quedaron en staging.'
    },
    conflictedLabel: (n) => (n > 0 ? `Conflictos (${n})` : 'Merge/rebase en curso'),
    conflictedTooltip: (repo, br) => `${repo} (${br}) · Resuelve los conflictos desde el panel de Origin Sync`,
    conflictedMsg: 'Resuelve los conflictos desde el panel de Origin Sync antes de sincronizar.',
    publishTooltip: (repo, br, r) => `${repo} (${br}) · Rama local sin upstream · Clic para publicar en ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) por subir · Último fetch ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) por bajar · Último fetch ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · Rama divergida: clic para pull con rebase · Último fetch ${f}`,
    noRemoteTooltip: (repo, br) => `${repo} (${br}) · Configura un remoto origin para sincronizar`,
    detachedTooltip: (repo) => `${repo} · Cambia a una rama para sincronizar`,
    errorTooltip: (repo, br, e) => `${repo} (${br}) · ${e}`,
    fetchTooltip: (repo, br, f) => `${repo} (${br}) · Al día · Último fetch ${f}`,
    actionDone: (a, r, br) => {
      const b = br ? ` (${br})` : ''
      if (a === 'publish') return `Rama publicada en ${r}${b}.`
      if (a === 'push') return `Cambios subidos a ${r}${b}.`
      if (a === 'pull') return `Cambios descargados desde ${r}${b}.`
      return `Fetch completado en ${r}${b}.`
    },
    noRemoteMsg: 'Este repositorio no tiene remoto configurado (ej. origin).',
    detachedMsg: 'Cambia a una rama activa antes de sincronizar.',
    manualRequiredTitle: 'Origin Sync: acción manual requerida',
    errorTitle: (a) => `Origin Sync: error en ${a}`,
    busyError: 'Ya hay una operación Git en curso en este workspace.',
    notFoundError: 'No se encontró el workspace seleccionado.',
    unsupportedError: 'Este workspace no es un repositorio Git local soportado.',
    noFocusedSync: 'No hay un workspace enfocado para sincronizar.',
    noFocusedFetch: 'No hay un workspace enfocado para hacer fetch.'
  },
  ja: {
    never: '未取得',
    justNow: 'たった今',
    noLocalRepoTooltip: 'Origin Sync: ローカル Git リポジトリが選択されていません',
    detachedHead: 'Detached HEAD',
    noRemote: 'リモートなし',
    gitError: 'Git エラー',
    inProgressTooltip: '処理中...',
    publishBranch: 'ブランチを公開',
    pushLabel: (r, n) => `Push ${r} ↑${n}`,
    pullLabel: (r, n) => `Pull ${r} ↓${n}`,
    fetchLabel: (r) => `Fetch ${r}`,
    divergedLabel: (b, a) => `分岐 ↓${b} ↑${a}`,
    busyStatus: { fetch: '取得中...', push: 'プッシュ中...', pull: 'プル中...', publish: '公開中...', 'update-default': '更新中...', 'stash-restore': '復元中...', 'stash-discard': '破棄中...', 'resolve-mine': '解決中...', 'resolve-incoming': '解決中...', 'abort-operation': '中止中...', 'create-pr': 'PR 作成中...', 'undo-commit': '取り消し中...' },
    recoveryDone: {
      'update-default': 'デフォルトブランチをこのブランチにマージしました。',
      'stash-restore': '退避した変更を復元しました。',
      'stash-discard': '退避した変更を破棄しました。',
      'resolve-mine': '自分の変更を採用しました。',
      'resolve-incoming': '取り込んだ変更を採用しました。',
      'abort-operation': 'マージ/リベースを中止しました。',
      'create-pr': 'プルリクエストを作成しました。',
      'undo-commit': 'コミットを取り消しました。変更はステージされています。'
    },
    conflictedLabel: (n) => (n > 0 ? `競合 (${n})` : 'マージ/リベース進行中'),
    conflictedTooltip: (repo, br) => `${repo} (${br}) · Origin Sync パネルで競合を解決してください`,
    conflictedMsg: '同期する前に Origin Sync パネルで競合を解決してください。',
    publishTooltip: (repo, br, r) => `${repo} (${br}) · 上流未設定 · クリックして ${r} へ公開`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · 未プッシュ ${n} 件 · 最終取得: ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · 未取得 ${n} 件 · 最終取得: ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · 分岐あり: クリックでリベース付きプル · 最終取得: ${f}`,
    noRemoteTooltip: (repo, br) => `${repo} (${br}) · 同期するにはリモート origin を設定してください`,
    detachedTooltip: (repo) => `${repo} · 同期するにはブランチへ切り替えてください`,
    errorTooltip: (repo, br, e) => `${repo} (${br}) · ${e}`,
    fetchTooltip: (repo, br, f) => `${repo} (${br}) · 最新 · 最終取得: ${f}`,
    actionDone: (a, r, br) => {
      const b = br ? ` (${br})` : ''
      if (a === 'publish') return `${r}${b} にブランチを公開しました。`
      if (a === 'push') return `${r}${b} にプッシュしました。`
      if (a === 'pull') return `${r}${b} からプルしました。`
      return `${r}${b} をフェッチしました。`
    },
    noRemoteMsg: 'リモート（origin など）が設定されていません。',
    detachedMsg: '同期する前にブランチへ切り替えてください。',
    manualRequiredTitle: 'Origin Sync: 手動対応が必要です',
    errorTitle: (a) => `Origin Sync: ${a} に失敗しました`,
    busyError: 'このワークスペースではすでに Git 操作を実行中です。',
    notFoundError: '選択されたワークスペースが見つかりません。',
    unsupportedError: 'サポートされているローカル Git リポジトリではありません。',
    noFocusedSync: '同期対象のワークスペースがありません。',
    noFocusedFetch: 'フェッチ対象のワークスペースがありません。'
  },
  zh: {
    never: '从未',
    justNow: '刚刚',
    noLocalRepoTooltip: 'Origin Sync: 未聚焦本地 Git 仓库',
    detachedHead: '分离头指针',
    noRemote: '无远程仓库',
    gitError: 'Git 错误',
    inProgressTooltip: '正在执行...',
    publishBranch: '发布分支',
    pushLabel: (r, n) => `推送 ${r} ↑${n}`,
    pullLabel: (r, n) => `拉取 ${r} ↓${n}`,
    fetchLabel: (r) => `获取 ${r}`,
    divergedLabel: (b, a) => `已分叉 ↓${b} ↑${a}`,
    busyStatus: { fetch: '获取中...', push: '推送中...', pull: '拉取中...', publish: '发布中...', 'update-default': '更新中...', 'stash-restore': '恢复中...', 'stash-discard': '丢弃中...', 'resolve-mine': '解决中...', 'resolve-incoming': '解决中...', 'abort-operation': '中止中...', 'create-pr': '正在创建 PR...', 'undo-commit': '撤销中...' },
    recoveryDone: {
      'update-default': '已将默认分支合并到当前分支。',
      'stash-restore': '已恢复暂存的更改。',
      'stash-discard': '已丢弃暂存的更改。',
      'resolve-mine': '已保留你的版本。',
      'resolve-incoming': '已保留传入的版本。',
      'abort-operation': '已中止合并/变基。',
      'create-pr': '已创建拉取请求。',
      'undo-commit': '已撤销提交，更改已暂存。'
    },
    conflictedLabel: (n) => (n > 0 ? `冲突 (${n})` : '合并/变基进行中'),
    conflictedTooltip: (repo, br) => `${repo} (${br}) · 请在 Origin Sync 面板中解决冲突`,
    conflictedMsg: '同步前请先在 Origin Sync 面板中解决冲突。',
    publishTooltip: (repo, br, r) => `${repo} (${br}) · 未设置上游分支 · 点击发布到 ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} 个提交待推送 · 上次获取: ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} 个提交待拉取 · 上次获取: ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · 分支已分叉：点击以变基方式拉取 · 上次获取: ${f}`,
    noRemoteTooltip: (repo, br) => `${repo} (${br}) · 请配置 origin 远程仓库以同步`,
    detachedTooltip: (repo) => `${repo} · 请切换到分支后再同步`,
    errorTooltip: (repo, br, e) => `${repo} (${br}) · ${e}`,
    fetchTooltip: (repo, br, f) => `${repo} (${br}) · 已是最新 · 上次获取: ${f}`,
    actionDone: (a, r, br) => {
      const b = br ? ` (${br})` : ''
      if (a === 'publish') return `已将分支发布到 ${r}${b}。`
      if (a === 'push') return `已推送更改到 ${r}${b}。`
      if (a === 'pull') return `已从 ${r}${b} 拉取更改。`
      return `已完成 ${r}${b} 获取。`
    },
    noRemoteMsg: '此仓库尚未配置远程仓库（例如 origin）。',
    detachedMsg: '同步前请先切换到本地分支。',
    manualRequiredTitle: 'Origin Sync: 需要手动处理',
    errorTitle: (a) => `Origin Sync: ${a} 失败`,
    busyError: '此工作区正在执行 Git 操作。',
    notFoundError: '未找到选中的工作区。',
    unsupportedError: '此工作区不是受支持的本地 Git 仓库。',
    noFocusedSync: '没有可同步的活动工作区。',
    noFocusedFetch: '没有可获取的活动工作区。'
  }
}
