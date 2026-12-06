// 技术验证用的 Harness 插件：补上 sdk 档缺的「逐字输出」和「取消」。
// - 监听运行时内部的 agent/assistant-stream 事件，转成 JSON-RPC 通知 bob.stream 写到 stdout
// - 在 stdin 上旁听 JSON-RPC 通知 bob/cancel {sessionId}，调用 agent.cancel({kind:'user'})
// 注意：这是验证写法。正式实现应当自带一个服务端插件（替换 sdk-jsonrpc-server），
// 而不是和它共用 stdin/stdout。
export const name = 'bob-bridge'

export function apply(ctx) {
  const agents = new Map() // sessionId -> agent
  const notify = (method, params) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  const remember = (agent) => { if (agent?.session?.id) agents.set(String(agent.session.id), agent) }

  ctx.on('agent/status', ({ agent }) => remember(agent))
  ctx.on('agent/disposed', ({ agent }) => { if (agent?.session?.id) agents.delete(String(agent.session.id)) })
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    remember(agent)
    notify('bob.stream', { sessionId: String(agent.session.id), frame })
  })

  let buf = ''
  const onData = (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      if (!line.includes('"bob/')) continue
      let m
      try { m = JSON.parse(line) } catch { continue }
      if (m.method === 'bob/cancel') {
        const agent = agents.get(String(m.params?.sessionId))
        if (agent) agent.cancel({ kind: 'user' })
        notify('bob.cancel.ack', { sessionId: m.params?.sessionId, found: Boolean(agent) })
      }
    }
  }
  process.stdin.on('data', onData)
  ctx.effect(() => () => { process.stdin.off('data', onData) }, 'bob-bridge.stdin')
}
