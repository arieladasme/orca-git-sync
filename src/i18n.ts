// Traducciones del worker (barra de estado, notificaciones y mensajes) en en, es, ja, zh.
import type { RunnableGitAction } from './protocol'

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
  publishTooltip: (repo: string, branch: string, remote: string) => string
  pushTooltip: (repo: string, branch: string, n: number, fetched: string) => string
  pullTooltip: (repo: string, branch: string, n: number, fetched: string) => string
  divergedTooltip: (repo: string, branch: string, fetched: string) => string
  noRemoteTooltip: (repo: string, branch: string) => string
  detachedTooltip: (repo: string) => string
  errorTooltip: (repo: string, branch: string, err: string) => string
  fetchTooltip: (repo: string, branch: string, fetched: string) => string
  actionDone: (action: RunnableGitAction, remote: string, branch: string | null) => string
  divergedMsg: (branch: string, behind: number, ahead: number) => string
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
    busyStatus: { fetch: 'Fetching...', push: 'Pushing...', pull: 'Pulling...', publish: 'Publishing...' },
    publishTooltip: (repo, br, r) => `${repo} (${br}) · Local branch without upstream · Click to publish to ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) to push · Last fetched ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) to pull · Last fetched ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · Diverged: manual merge or rebase needed · Last fetched ${f}`,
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
    divergedMsg: (br, b, a) => `Branch ${br} diverged (↓${b} ↑${a}). Resolve with manual rebase or merge.`,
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
    busyStatus: { fetch: 'Fetching...', push: 'Pushing...', pull: 'Pulling...', publish: 'Publishing...' },
    publishTooltip: (repo, br, r) => `${repo} (${br}) · Rama local sin upstream · Clic para publicar en ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) por subir · Último fetch ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} commit(s) por bajar · Último fetch ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · Rama divergida: requiere merge o rebase manual · Último fetch ${f}`,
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
    divergedMsg: (br, b, a) => `La rama ${br} está divergida (↓${b} ↑${a}). Resuelve con rebase o merge manual.`,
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
    busyStatus: { fetch: '取得中...', push: 'プッシュ中...', pull: 'プル中...', publish: '公開中...' },
    publishTooltip: (repo, br, r) => `${repo} (${br}) · 上流未設定 · クリックして ${r} へ公開`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · 未プッシュ ${n} 件 · 最終取得: ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · 未取得 ${n} 件 · 最終取得: ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · 分岐あり: 手動マージ/リベースが必要 · 最終取得: ${f}`,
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
    divergedMsg: (br, b, a) => `ブランチ ${br} が分岐しています (↓${b} ↑${a})。手動でマージまたはリベースしてください。`,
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
    busyStatus: { fetch: '获取中...', push: '推送中...', pull: '拉取中...', publish: '发布中...' },
    publishTooltip: (repo, br, r) => `${repo} (${br}) · 未设置上游分支 · 点击发布到 ${r}`,
    pushTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} 个提交待推送 · 上次获取: ${f}`,
    pullTooltip: (repo, br, n, f) => `${repo} (${br}) · ${n} 个提交待拉取 · 上次获取: ${f}`,
    divergedTooltip: (repo, br, f) => `${repo} (${br}) · 分支已分叉：请手动合并或变基 · 上次获取: ${f}`,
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
    divergedMsg: (br, b, a) => `分支 ${br} 已分叉 (↓${b} ↑${a})，请手动执行 rebase 或 merge。`,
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
