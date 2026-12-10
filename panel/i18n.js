// Traducciones del panel HTML (en, es, ja, zh). Por defecto sigue el idioma de Orca (window.orca.locale).
'use strict'

window.GIT_SYNC_I18N = (() => {
  const dicts = {
    en: {
      refreshTooltip: 'Rescan local Git status (no network)',
      refreshAria: 'Refresh local status',
      loadingStatus: 'Loading Git status...',
      noActiveTitle: 'No active workspace',
      noActiveDesc: 'Select a local workspace in Orca to inspect its Git sync status.',
      remoteUnsupported: 'Remote workspace (SSH/runtime). Origin Sync currently supports local repositories only.',
      notGitRepo: 'This folder is not a Git repository.',
      detachedHead: 'Detached HEAD',
      uncommitted: (n) => `${n} uncommitted`,
      publishBranch: 'Publish branch',
      push: (r, n) => `Push ${r} ↑${n}`,
      pushShort: (n) => `Push ↑${n}`,
      pull: (r, n) => `Pull ${r} ↓${n}`,
      pullShort: (n) => `Pull ↓${n}`,
      fetch: (r) => `Fetch ${r}`,
      fetchShort: 'Fetch',
      busy: {
        publish: 'Publishing branch...',
        push: 'Pushing changes...',
        pull: 'Pulling changes...',
        fetch: 'Fetching origin...'
      },
      busyShort: {
        publish: 'Publishing...',
        push: 'Pushing...',
        pull: 'Pulling...',
        fetch: 'Fetching...'
      },
      lastFetched: (rel) => `Last fetched ${rel}`,
      never: 'never',
      justNow: 'just now',
      divergedTitle: 'Branch diverged',
      divergedBody: (b, a) => `${b} commit(s) behind and ${a} ahead. Pull rebases your local commits on top; on conflict it is aborted and the repo is left untouched. Never force-pushes.`,
      noRemoteTitle: 'No remote configured',
      noRemoteBody: 'Add a remote (e.g. origin) to enable Fetch, Push and Pull.',
      noRemoteShort: 'No remote',
      detachedTitle: 'Detached HEAD',
      detachedBody: 'Switch to a local branch before syncing.',
      reviewShort: 'Check',
      gitErrorTitle: 'Git error',
      dismiss: 'Dismiss',
      commitsToPush: (n) => `Commits to push (${n})`,
      loadingCommit: 'Loading commit changes...',
      commitErrorTitle: 'Could not read commit',
      closeDetail: 'Close commit details',
      filesChanged: (n) => `${n} changed file${n === 1 ? '' : 's'}`,
      wrapOn: 'No wrap',
      wrapOff: 'Wrap lines',
      loadingDiff: 'Loading diff...',
      emptyDiff: '(No text differences or binary file)',
      diffTruncated: 'Diff truncated to keep the panel responsive.',
      otherPending: 'Other repos with pending sync',
      otherUpToDate: (n) => `Up to date (${n})`,
      loadError: 'Could not load Git status.',
      actionError: 'Failed to run Git action.',
      diffError: 'Could not load file diff.'
    },
    es: {
      refreshTooltip: 'Re-escanear estado Git local (sin red)',
      refreshAria: 'Actualizar estado local',
      loadingStatus: 'Cargando estado Git...',
      noActiveTitle: 'Sin workspace activo',
      noActiveDesc: 'Selecciona un workspace local en Orca para ver su sincronización.',
      remoteUnsupported: 'Workspace remoto (SSH/runtime). En esta versión Origin Sync solo opera en repositorios locales.',
      notGitRepo: 'Esta carpeta no es un repositorio Git.',
      detachedHead: 'HEAD desacoplado',
      uncommitted: (n) => `${n} sin commit`,
      publishBranch: 'Publish branch',
      push: (r, n) => `Push ${r} ↑${n}`,
      pushShort: (n) => `Push ↑${n}`,
      pull: (r, n) => `Pull ${r} ↓${n}`,
      pullShort: (n) => `Pull ↓${n}`,
      fetch: (r) => `Fetch ${r}`,
      fetchShort: 'Fetch',
      busy: {
        publish: 'Publicando rama...',
        push: 'Subiendo cambios...',
        pull: 'Descargando cambios...',
        fetch: 'Consultando origin...'
      },
      busyShort: {
        publish: 'Publicando...',
        push: 'Subiendo...',
        pull: 'Bajando...',
        fetch: 'Consultando...'
      },
      lastFetched: (rel) => `Último fetch: ${rel}`,
      never: 'nunca',
      justNow: 'hace unos segundos',
      divergedTitle: 'Rama divergida',
      divergedBody: (b, a) => `Hay ${b} commit(s) por bajar y ${a} por subir. Pull reaplica tus commits locales encima (rebase); si hay conflicto se aborta y el repo queda intacto. Nunca se fuerza push.`,
      noRemoteTitle: 'Sin remoto configurado',
      noRemoteBody: 'Configura un remoto (ej. origin) para habilitar Fetch, Push y Pull.',
      noRemoteShort: 'Sin remoto',
      detachedTitle: 'HEAD desacoplado',
      detachedBody: 'Cambia a una rama local antes de sincronizar.',
      reviewShort: 'Revisar',
      gitErrorTitle: 'Error de Git',
      dismiss: 'Ocultar',
      commitsToPush: (n) => `Commits por subir (${n})`,
      loadingCommit: 'Cargando cambios del commit...',
      commitErrorTitle: 'No se pudo leer el commit',
      closeDetail: 'Cerrar detalle del commit',
      filesChanged: (n) => `${n} archivo${n === 1 ? '' : 's'} cambiado${n === 1 ? '' : 's'}`,
      wrapOn: 'Sin ajuste',
      wrapOff: 'Ajustar líneas',
      loadingDiff: 'Cargando diff...',
      emptyDiff: '(Sin diferencias de texto o archivo binario)',
      diffTruncated: 'Diff truncado para mantener el panel ágil.',
      otherPending: 'Otros repos pendientes',
      otherUpToDate: (n) => `Al día (${n})`,
      loadError: 'No se pudo cargar el estado Git.',
      actionError: 'Error al ejecutar la acción Git.',
      diffError: 'No se pudo cargar el diff del archivo.'
    },
    ja: {
      refreshTooltip: 'ローカル Git 状態を再取得（ネットワーク未使用）',
      refreshAria: 'ローカル状態を更新',
      loadingStatus: 'Git 状態を読み込み中...',
      noActiveTitle: 'アクティブなワークスペースなし',
      noActiveDesc: 'ローカルのワークスペースを選択すると同期状態が表示されます。',
      remoteUnsupported: 'リモートワークスペース（SSH/runtime）。現在はローカルリポジトリのみ対応しています。',
      notGitRepo: 'このフォルダは Git リポジトリではありません。',
      detachedHead: 'Detached HEAD',
      uncommitted: (n) => `未コミット ${n} 件`,
      publishBranch: 'ブランチを公開',
      push: (r, n) => `Push ${r} ↑${n}`,
      pushShort: (n) => `Push ↑${n}`,
      pull: (r, n) => `Pull ${r} ↓${n}`,
      pullShort: (n) => `Pull ↓${n}`,
      fetch: (r) => `Fetch ${r}`,
      fetchShort: 'Fetch',
      busy: {
        publish: 'ブランチを公開中...',
        push: 'プッシュ中...',
        pull: 'プル中...',
        fetch: 'origin を取得中...'
      },
      busyShort: {
        publish: '公開中...',
        push: '送信中...',
        pull: '取得中...',
        fetch: '取得中...'
      },
      lastFetched: (rel) => `最終取得: ${rel}`,
      never: '未取得',
      justNow: 'たった今',
      divergedTitle: 'ブランチが分岐しています',
      divergedBody: (b, a) => `未取得 ${b} 件・未プッシュ ${a} 件。プルでローカルコミットをリベースします。競合時は中止し、リポジトリは元のままです（強制プッシュは行いません）。`,
      noRemoteTitle: 'リモート未設定',
      noRemoteBody: 'Fetch / Push / Pull を使うにはリモート（origin 等）を設定してください。',
      noRemoteShort: 'リモートなし',
      detachedTitle: 'Detached HEAD',
      detachedBody: '同期する前にローカルブランチへ切り替えてください。',
      reviewShort: '確認',
      gitErrorTitle: 'Git エラー',
      dismiss: '閉じる',
      commitsToPush: (n) => `未プッシュのコミット (${n})`,
      loadingCommit: 'コミット内容を読み込み中...',
      commitErrorTitle: 'コミットを読み込めませんでした',
      closeDetail: 'コミット詳細を閉じる',
      filesChanged: (n) => `変更ファイル ${n} 件`,
      wrapOn: '折り返し解除',
      wrapOff: '折り返す',
      loadingDiff: '差分を読み込み中...',
      emptyDiff: '（テキスト差分なし、またはバイナリファイル）',
      diffTruncated: '軽快な表示のため差分を途中で省略しました。',
      otherPending: '同期待ちのリポジトリ',
      otherUpToDate: (n) => `最新 (${n})`,
      loadError: 'Git 状態を読み込めませんでした。',
      actionError: 'Git 操作の実行に失敗しました。',
      diffError: 'ファイルの差分を読み込めませんでした。'
    },
    zh: {
      refreshTooltip: '重新扫描本地 Git 状态（不联网）',
      refreshAria: '刷新本地状态',
      loadingStatus: '正在加载 Git 状态...',
      noActiveTitle: '没有活动工作区',
      noActiveDesc: '在 Orca 中选择一个本地工作区即可查看同步状态。',
      remoteUnsupported: '远程工作区（SSH/runtime）。当前版本仅支持本地仓库。',
      notGitRepo: '此文件夹不是 Git 仓库。',
      detachedHead: '分离头指针',
      uncommitted: (n) => `${n} 项未提交`,
      publishBranch: '发布分支',
      push: (r, n) => `推送 ${r} ↑${n}`,
      pushShort: (n) => `推送 ↑${n}`,
      pull: (r, n) => `拉取 ${r} ↓${n}`,
      pullShort: (n) => `拉取 ↓${n}`,
      fetch: (r) => `获取 ${r}`,
      fetchShort: '获取',
      busy: {
        publish: '正在发布分支...',
        push: '正在推送更改...',
        pull: '正在拉取更改...',
        fetch: '正在获取 origin...'
      },
      busyShort: {
        publish: '发布中...',
        push: '推送中...',
        pull: '拉取中...',
        fetch: '获取中...'
      },
      lastFetched: (rel) => `上次获取：${rel}`,
      never: '从未',
      justNow: '刚刚',
      divergedTitle: '分支已分叉',
      divergedBody: (b, a) => `落后 ${b} 个提交，领先 ${a} 个提交。拉取会将本地提交变基到远程之上；如有冲突则中止，仓库保持不变。不会强制推送。`,
      noRemoteTitle: '未配置远程仓库',
      noRemoteBody: '配置远程仓库（如 origin）后即可使用获取、推送和拉取。',
      noRemoteShort: '无远程',
      detachedTitle: '分离头指针',
      detachedBody: '同步前请先切换到本地分支。',
      reviewShort: '查看',
      gitErrorTitle: 'Git 错误',
      dismiss: '隐藏',
      commitsToPush: (n) => `待推送提交 (${n})`,
      loadingCommit: '正在加载提交更改...',
      commitErrorTitle: '无法读取提交',
      closeDetail: '关闭提交详情',
      filesChanged: (n) => `${n} 个更改的文件`,
      wrapOn: '取消换行',
      wrapOff: '自动换行',
      loadingDiff: '正在加载差异...',
      emptyDiff: '（无文本差异或为二进制文件）',
      diffTruncated: '为保持面板流畅，差异内容已截断。',
      otherPending: '其他待同步仓库',
      otherUpToDate: (n) => `已是最新 (${n})`,
      loadError: '无法加载 Git 状态。',
      actionError: '执行 Git 操作失败。',
      diffError: '无法加载文件差异。'
    }
  }

  function resolveLang(setting, hostLocale) {
    if (setting && dicts[setting]) return setting
    const raw = String(hostLocale || navigator.language || 'en').toLowerCase()
    if (raw.startsWith('es')) return 'es'
    if (raw.startsWith('ja')) return 'ja'
    if (raw.startsWith('zh')) return 'zh'
    return 'en'
  }

  function formatRelative(timestampMs, lang) {
    const t = dicts[lang] || dicts.en
    if (!timestampMs) return t.never
    const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000))
    if (diffSec < 45) return t.justNow
    try {
      const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'long' })
      const mins = Math.floor(diffSec / 60)
      if (mins < 60) return rtf.format(-mins, 'minute')
      const hours = Math.floor(mins / 60)
      if (hours < 24) return rtf.format(-hours, 'hour')
      const days = Math.floor(hours / 24)
      return rtf.format(-days, 'day')
    } catch {
      return `${Math.floor(diffSec / 60)}m`
    }
  }

  return { dicts, resolveLang, formatRelative }
})()
