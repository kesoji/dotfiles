// cos-watch: CoS（chief of staff）の見張りを mod で動かす（試作）。
//
// - CoS のセッション（COS_CHIEF=1、または chief.json に記録されたセッション）でだけ動く。作業セッションやふつうの
//   claude では何もしない。COS_WATCH_MOD=0 で止められる（Bash の cos watch の手順に戻る）。
// - session.start で `cos watch --stream` を子プロセスとして動かし続ける。出来事の行（1行の JSON）が来たら、
//   その text（今の watch の出力と同じ「出来事の JSON ＋案内文」）で $.prompt.submit して CoS を起こす。
//   時間切れは無いので、何も起きなければ CoS は起きない。CoS が動いているあいだに来た出来事は、次の起こしにまとめる。
// - スキルのコードが更新されると、子は {"stream":"reload"} を出して自分で終わる（node は起動時にコードを読むため）。
//   そのときは落ちたと数えず・知らせずに、すぐ新しいコードの子を起こす。新しいコードが読み込めないと子は
//   {"stream":"reload-failed"} を出して古いコードのまま続ける。ステータスラインに出す。
// - 子プロセスが落ちたら $.clock.after で立て直す。lock を Bash の見張りが持っていれば、それが終わるまで待つ。
//   立て直せないときは $.ui.notify で鳴らす。
// - ステータスラインに見張りの生死・作業セッションの本数・受け箱の未対応の数・最後の Slack 見回りを出す
//   （cos status --json を 1 分ごと）。
// - mod の見張りが動いているあいだは、Bash の `cos watch` を止める（二重張りの防止。lock でも弾かれる）。
import type { EngineInterface, Register } from 'claude-code'

type Phase = 'off' | 'starting' | 'live' | 'reloading' | 'waiting-lock' | 'retrying' | 'dead'

type StreamLine = { stream: string; at?: string; pid?: number; events?: unknown[]; text?: string; files?: string[]; error?: string }

type Status = {
  workers?: { state: string }[]
  periodic?: { name: string; lastDone: string | null }[] | null
  inbox?: { ask: number; review: number; todo: number; tell: number; unacked: number; undelivered: number; error?: string }
  watch?: { pid: number | null; alive: boolean; stream: boolean }
}

const WATCH_CMD = /(^|[;&|(]\s*|\n\s*)(node\s+\S*)?cos(\.mjs)?["']?\s+watch\b/
const STATUS_EVERY_MS = 60_000
const LOCK_RETRY_MS = 10_000
const NOTIFY_AFTER_FAILS = 3
const RELOAD_DELAY_MS = 500

// 読み直し（reload）で作り直される。子プロセスも読み直しで止まり、session.start でまた張る。
const S = {
  isChief: false,
  phase: 'off' as Phase,
  childPid: null as number | null,
  fails: 0,
  notified: false,
  lastError: '',
  lockPid: null as number | null,
  status: null as Status | null,
  cosPath: '',
  childEnv: {} as Record<string, string>,
  // 起こす文のまとめ: CoS が動いているあいだに来た出来事は、次の起こしに入れる
  pending: [] as string[],
  submitting: false,
  // 子が {"stream":"reload"} を出した（このあとの終わりは落ちたのではない）
  reloading: false,
  // 新しいコードが読み込めず、古いコードのまま続けている理由（ステータスラインに出す）
  reloadError: '',
}


function ago(iso: string | null | undefined, nowMs: number) {
  if (!iso) return 'なし'
  const m = Math.round((nowMs - Date.parse(iso)) / 60_000)
  if (!(m >= 0)) return '?'
  return m < 60 ? `${m}分前` : m < 48 * 60 ? `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}前` : `${Math.floor(m / 1440)}日前`
}

async function draw($: EngineInterface) {
  if (!S.isChief) return
  const nowMs = await $.clock.now()
  const watch = {
    live: `見張り ● mod${S.reloadError ? `（新しいコードが読めず古いコードで続行: ${S.reloadError.slice(0, 60)}）` : ''}`,
    reloading: '見張り ↻ 新しいコードに入れ替え中',
    starting: '見張り … 起動中',
    'waiting-lock': `見張り ◐ Bash の見張り${S.lockPid ? `（pid ${S.lockPid}）` : ''}が動いている・mod は待機`,
    retrying: `見張り ▲ 立て直し中（${S.fails}回目）`,
    dead: `見張り ✗ 止まっている${S.lastError ? `: ${S.lastError.slice(0, 60)}` : ''}`,
    off: '見張り ✗ 動いていない',
  }[S.phase]
  const parts = [watch]
  if (S.status) {
    const n = (S.status.workers ?? []).filter((w) => w.state !== 'closed').length
    parts.push(`作業 ${n}本`)
    const ib = S.status.inbox
    if (ib && !ib.error) {
      const open = ib.ask + ib.review + ib.todo
      parts.push(`受け箱 未対応 ${open}（要返事${ib.ask}・確認${ib.review}・やること${ib.todo}）${ib.unacked ? `・指示未読 ${ib.unacked}` : ''}`)
    } else if (ib?.error) parts.push('受け箱 読めない')
    const slack = (S.status.periodic ?? []).find((p) => p.name === 'slack-check') ?? (S.status.periodic ?? [])[0]
    if (slack) parts.push(`${slack.name === 'slack-check' ? 'Slack 見回り' : slack.name} ${ago(slack.lastDone, nowMs)}`)
  }
  $.ui.status(`[CoS] ${parts.join(' ｜ ')}`)
}

async function refreshStatus($: EngineInterface) {
  try {
    const r = await $.process.run(['node', S.cosPath, 'status', '--json'], { env: S.childEnv, timeoutMs: 30_000 })
    if (r.exitCode === 0) S.status = JSON.parse(r.stdout) as Status
  } catch {
    // 表示だけなので、読めなければ前の値のまま
  }
  await draw($)
}

// CoS が空いている（idle）ときだけ起こす。動いている・承認などを待っているあいだに来た出来事はためておき、
// 空いたとき（session.state の idle）に1回の起こしにまとめる（$.prompt.submit はターンが始まった時点で返るので、
// 返ったあとに次を出すと、待っているあいだの出来事が別々のターンになっていた）。
async function flush($: EngineInterface) {
  if (S.submitting || S.pending.length === 0) return
  const st = (await $.session.info()).state?.status
  if (st !== undefined && st !== 'idle') return
  if (S.submitting || S.pending.length === 0) return
  S.submitting = true
  const texts = S.pending
  S.pending = []
  const text = [
    '[cos-watch] 見張りの出来事です（cos-watch の mod が起こしました。cos watch の出力と同じ内容です）。',
    ...texts,
  ].join('\n\n---\n\n')
  try {
    $.ui.log(`cos-watch: CoS を起こします（まとまり ${texts.length}）`, { to: 'debug' })
    await $.prompt.submit({ text })
  } catch (err) {
    // 入らなかった文は次の起こしに回す
    S.pending = [...texts, ...S.pending]
    $.ui.log(`cos-watch: CoS を起こせませんでした: ${String(err)}`, { to: 'debug' })
  } finally {
    S.submitting = false
  }
}

async function onLine($: EngineInterface, raw: string) {
  let line: StreamLine
  try {
    line = JSON.parse(raw) as StreamLine
  } catch {
    $.ui.log(`cos-watch: 読めない行: ${raw.slice(0, 200)}`, { to: 'debug' })
    return
  }
  if (line.stream === 'ready') {
    S.phase = 'live'
    S.childPid = line.pid ?? null
    S.fails = 0
    S.notified = false
    S.lastError = ''
    S.reloadError = ''
    await draw($)
    return
  }
  if (line.stream === 'reload') {
    S.reloading = true
    $.ui.log(`cos-watch: 見張りのコードが新しくなったので入れ替えます（${(line.files ?? []).join('・')}）`, { to: 'debug' })
    return
  }
  if (line.stream === 'reload-failed') {
    S.reloadError = `${(line.files ?? []).join('・')}: ${line.error ?? ''}`
    $.ui.log(`cos-watch: 新しいコードが読み込めないので入れ替えません: ${S.reloadError}`, { to: 'debug' })
    await draw($)
    return
  }
  if (line.text) {
    S.pending.push(line.text)
    void flush($)
    void refreshStatus($)
  }
}

function start($: EngineInterface) {
  if (!S.isChief || S.phase === 'starting' || S.phase === 'live') return
  S.reloading = false
  S.phase = 'starting'
  void draw($)
  void (async () => {
    let buf = ''
    let stderr = ''
    let code: number | null = null
    try {
      const child = $.process.spawn({ argv: ['node', S.cosPath, 'watch', '--stream'], env: S.childEnv })
      for (;;) {
        const r = await child.next()
        if (r.done) {
          code = r.value.code
          break
        }
        const piece = r.value
        if (piece.stream === 'stderr') {
          stderr = (stderr + piece.text).slice(-2000)
          continue
        }
        buf += piece.text
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const one = buf.slice(0, i)
          buf = buf.slice(i + 1)
          if (one.trim()) await onLine($, one)
        }
      }
    } catch (err) {
      stderr = `${stderr}\n${String(err)}`
    }
    const wasLive = (S.phase as Phase) === 'live'
    S.childPid = null
    if (S.reloading && code === 0) {
      // 新しいコードに入れ替えるための終わり。立て直しの失敗に数えない・知らせない
      S.reloading = false
      S.phase = 'reloading'
      await draw($)
      $.clock.after(RELOAD_DELAY_MS, () => start($))
      return
    }
    S.reloading = false
    const held = stderr.match(/もう動いています（pid (\d+)/)
    if (held) {
      // Bash の見張り（または別の mod）が lock を持っている。それが終わるまで静かに待つ
      S.lockPid = Number(held[1])
      S.phase = 'waiting-lock'
      await draw($)
      $.clock.after(LOCK_RETRY_MS, () => start($))
      return
    }
    S.lockPid = null
    S.fails = wasLive ? 1 : S.fails + 1
    S.lastError = (stderr.trim().split('\n').filter(Boolean).at(-1) ?? `終了コード ${code}`).slice(-80)
    $.ui.log(`cos-watch: 見張りが終わりました（終了コード ${code}）: ${stderr.trim().slice(-500)}`, { to: 'debug' })
    const delay = Math.min(5_000 * 2 ** (S.fails - 1), 300_000)
    S.phase = S.fails >= NOTIFY_AFTER_FAILS ? 'dead' : 'retrying'
    await draw($)
    if (S.fails >= NOTIFY_AFTER_FAILS && !S.notified) {
      S.notified = true
      const body = `見張り（cos watch --stream）を立て直せません。CoS が出来事で起きません: ${S.lastError}`
      const sent = await $.ui.notify(body, { title: 'CoS の見張りが止まっています' })
      // 端末に通知の道が無い（herdr・tmux など）ときは、CoS のいつもの知らせ（cos alert＝herdr の通知と音）で鳴らす
      if (!sent.isSent) {
        try {
          await $.process.run(['node', S.cosPath, 'alert', 'CoS の見張りが止まっています', body, '--level', 'urgent'], { env: S.childEnv, timeoutMs: 30_000 })
        } catch {
          // 鳴らせなくてもステータスラインには出ている
        }
      }
    }
    $.clock.after(delay, () => start($))
  })()
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if ((await $.env.get('COS_WATCH_MOD')) === '0') return started
    if (await $.env.get('COS_WORKER_ID')) return started
    S.cosPath = `${$.plugin.root}/../../scripts/cos.mjs`
    S.childEnv = await $.process.hookEnv()
    if ((await $.env.get('COS_CHIEF')) === '1') S.isChief = true
    else {
      try {
        const r = await $.process.run(['node', S.cosPath, 'is-chief'], { env: S.childEnv, timeoutMs: 15_000 })
        S.isChief = r.exitCode === 0
      } catch {
        S.isChief = false
      }
    }
    if (!S.isChief) return started
    start($)
    void refreshStatus($)
    $.clock.every(STATUS_EVERY_MS, () => void refreshStatus($))
    return started
  })

  // CoS が空いたら、ためておいた出来事で起こす
  on('session.state', async ($, e, next) => {
    const r = await next(e)
    if (S.isChief && e.status === 'idle') void flush($)
    return r
  })

  // mod の見張りが動いている（か、Bash の見張りが終わるのを待って引き継ぐ）あいだは、Bash の cos watch を張らせない
  // （lock でも弾かれるが、理由を CoS に返す。待っているあいだに張り直されると、mod がいつまでも引き継げない）。
  // 立て直せない（✗）・立て直し中（▲）のあいだは止めない＝CoS が Bash の見張りで代われる。
  on('tool.call', { tool: 'Bash' }, ($, e, next) => {
    if (S.isChief && (S.phase === 'live' || S.phase === 'starting' || S.phase === 'reloading' || S.phase === 'waiting-lock') && WATCH_CMD.test(e.command)) {
      return {
        deny: S.phase === 'waiting-lock'
          ? 'cos-watch の mod が、いま動いている Bash の見張りが終わるのを待って見張りを引き継ぎます（ステータスラインに「見張り ◐」）。Bash の cos watch は張り直さないでください。'
          : 'cos-watch の mod が見張り（cos watch --stream）を動かしています（ステータスラインに「見張り ● mod」）。Bash の cos watch は張らないでください。出来事が来れば mod が CoS を起こします。',
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
