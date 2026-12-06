// 技术验证：作为「外部界面」通过 stdio JSON-RPC 驱动 Harness 的 sdk 档。
// 用法：node drive-sdk.mjs <harness-src> <work-root> <port> <scenario>
//   scenario: text | tool-allow | tool-reject | slow-kill | resume
//   环境变量：SPIKE_SESSION 指定会话 id，SPIKE_MODEL 指定模型，SPIKE_ARGS 指定工具参数
// 所有目录（HOME、DSH_HOME、工作区）都放在 <work-root> 下，不碰真实的 ~/.dsh。
// Key 只通过子进程环境变量传入，是假值。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const [src, root, port, scenario = 'text', profile = 'sdk'] = process.argv.slice(2)
const home = path.join(root, 'home')
const dshHome = path.join(root, 'dsh-home')
const ws = path.join(root, 'workspace')
for (const d of [home, dshHome, ws]) fs.mkdirSync(d, { recursive: true })

const patch = path.join(root, 'spike.patch.yml')
fs.writeFileSync(patch, `
- id: session-log-deepseek
  disabled: true
- insert:
    - id: llm-pi-ai-bob
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: bob
        displayName: Bob API
        apiKeyEnv: BOB_WORK_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${port}/v1
        models:
          - id: mock-model
          - id: mock-model-2
${process.env.SPIKE_PLUGIN ? `    - id: bob-bridge\n      name: '${process.env.SPIKE_PLUGIN}'\n` : ''}`)

const FAKE_KEY = 'sk-fake-bobwork-spike-0000'
const t0 = Date.now()
const stamp = () => String(Date.now() - t0).padStart(6) + 'ms'
// <harness-src> 是文件时当作打包好的运行时直接执行。
const packaged = fs.statSync(src).isFile()
const child = spawn(packaged ? src : process.execPath, [...(packaged ? [] : ['--import', 'tsx/esm', path.join(src, 'apps/cli/src/bin.ts')]), '--profile', profile, '--patch', patch], {
  cwd: packaged ? root : src,
  env: { PATH: process.env.PATH, HOME: home, DSH_HOME: dshHome, DSH_AGENTS_HOME: path.join(root, 'agents-home'), DSH_TELEMETRY_DISABLED: '1', BOB_WORK_KEY: FAKE_KEY, TMPDIR: process.env.TMPDIR },
  stdio: ['pipe', 'pipe', 'pipe'],
})
child.stderr.on('data', (d) => process.stdout.write(`[stderr] ${String(d).slice(0, 600)}`))
child.on('exit', (code, sig) => { console.log(stamp(), 'runtime exit', code, sig); process.exit(0) })

setTimeout(() => { console.log(stamp(), 'HARD TIMEOUT'); child.kill('SIGKILL'); process.exit(2) }, Number(process.env.SPIKE_TIMEOUT ?? 90000))

let nextId = 1
const pending = new Map()
const send = (o) => child.stdin.write(JSON.stringify(o) + '\n')
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject })
  send({ jsonrpc: '2.0', id, method, params })
})
const brief = (o) => { const s = JSON.stringify(o); return s.length > 420 ? s.slice(0, 420) + '…' : s }

let idleResolve
let buf = ''
child.stdout.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    let m
    try { m = JSON.parse(line) } catch { console.log(stamp(), '[non-json stdout]', line.slice(0, 200)); continue }
    if (m.id !== undefined && m.method) {
      console.log(stamp(), 'SERVER REQUEST', m.method, brief(m.params))
      if (m.method === 'approval/request') {
        const outcome = scenario === 'tool-reject' ? 'rejected' : 'allowed-once'
        console.log(stamp(), '  -> reply', outcome)
        send({ jsonrpc: '2.0', id: m.id, result: { outcome } })
      } else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'unhandled' } })
    } else if (m.id !== undefined) {
      const p = pending.get(m.id); pending.delete(m.id)
      if (m.error) p?.reject(new Error(JSON.stringify(m.error))); else p?.resolve(m.result)
    } else {
      if (m.method === 'session.event') {
        const e = m.params?.event ?? m.params
        console.log(stamp(), 'event', e?.type, brief(e?.data ?? e))
      } else {
        if (m.method === 'bob.stream') {
          const f = m.params.frame
          console.log(stamp(), 'STREAM', f.type, f.type === 'chunk' ? brief(f.chunk) : '')
        } else console.log(stamp(), 'notify', m.method, brief(m.params))
        if (m.method === 'session.status' && m.params?.status === 'idle') idleResolve?.()
      }
    }
  }
})

const SESSION = process.env.SPIKE_SESSION ?? `spike-${scenario}-${Date.now()}`
const untilIdle = () => new Promise((r) => { idleResolve = r })
const prompt = async (text) => {
  const idle = untilIdle()
  console.log(stamp(), 'PROMPT', text.slice(0, 120))
  console.log(stamp(), 'prompt receipt', brief(await request('session/prompt', { sessionId: SESSION, contentBlocks: [{ type: 'text', text }] })))
  return idle
}

try {
  console.log(stamp(), 'initialize ->', brief(await request('initialize', { cwd: ws, provider: 'bob', model: process.env.SPIKE_MODEL ?? 'mock-model', approvalRequests: true })))
  if (scenario === 'resume') {
    // 进程重启后恢复同一会话（可换模型），再发一条消息
    console.log(stamp(), 'resume ->', brief(await request('session/resume', { sessionId: SESSION })))
    await prompt('继续')
  } else if (scenario === 'text') {
    await prompt('你好')
  } else if (scenario === 'tool-allow' || scenario === 'tool-reject') {
    const tool = process.env.SPIKE_TOOL ?? 'bash'
    const args = process.env.SPIKE_ARGS ?? JSON.stringify({ command: 'echo spike > spike-out.txt && cat spike-out.txt' })
    await prompt(`RUN_TOOL ${tool} ${args}`)
    console.log(stamp(), 'workspace files:', fs.readdirSync(ws))
  } else if (scenario === 'slow-cancel') {
    // 不杀进程的急停：发 bob/cancel 通知，随后在同一进程里再发一条消息
    const p = prompt('SLOW 请慢慢回复')
    await new Promise((r) => setTimeout(r, 4000))
    console.log(stamp(), 'SEND bob/cancel')
    send({ jsonrpc: '2.0', method: 'bob/cancel', params: { sessionId: SESSION } })
    await p
    console.log(stamp(), 'after cancel: runtime still alive')
  } else if (scenario === 'slow-kill') {
    const p = prompt('SLOW 请慢慢回复')
    await new Promise((r) => setTimeout(r, 4000))
    console.log(stamp(), 'KILL runtime (SIGTERM) to stop the turn')
    child.kill('SIGTERM')
    await p
  }
  console.log(stamp(), 'shutdown ->', brief(await request('shutdown')))
} catch (e) {
  console.log(stamp(), 'ERROR', e.message)
  child.kill()
}
setTimeout(() => child.kill(), 3000)
