// 本地假模型服务：OpenAI Chat Completions 兼容，流式返回。
// 只用于技术验证，记录每个请求带的 Authorization 头（验证 Key 注入）和工具清单。
// 用法：node mock-llm.mjs <port> <log.jsonl>
import http from 'node:http'
import fs from 'node:fs'

const port = Number(process.argv[2] ?? 18080)
const logPath = process.argv[3] ?? './mock-llm.log.jsonl'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (o) => fs.appendFileSync(logPath, JSON.stringify({ t: Date.now(), ...o }) + '\n')

function lastUserText(messages) {
  // Harness 会在用户消息后追加若干 system-reminder 消息，所以把所有 user 文本拼起来找触发词
  return messages.filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(' ')))
    .filter((s) => !s.startsWith('<system-reminder>')).join(' ')
}

http
  .createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    if (req.url.endsWith('/models')) {
      log({ kind: 'models', auth: req.headers.authorization ?? null })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }, { id: 'mock-model-2', object: 'model' }] }))
      return
    }
    let j = {}
    try { j = JSON.parse(body) } catch {}
    const messages = j.messages ?? []
    const text = lastUserText(messages)
    const lastRole = messages.at(-1)?.role
    log({
      kind: 'chat', url: req.url, auth: req.headers.authorization ?? null, model: j.model, stream: j.stream,
      tools: (j.tools ?? []).map((t) => t.function?.name), lastRole, userText: text.slice(0, 200),
      toolSchemas: process.env.MOCK_DUMP_TOOLS ? j.tools : undefined,
    })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const id = 'chatcmpl-mock-' + Date.now()
    const send = (delta, finish = null, usage) =>
      res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: j.model,
        choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) }) + '\n\n')
    let aborted = false
    res.on('close', () => { if (!res.writableEnded) { aborted = true; log({ kind: 'client-closed-early' }) } })

    const wantTool = /RUN_TOOL/.test(text) && lastRole === 'user'
    if (wantTool) {
      const m = text.match(/RUN_TOOL\s+(\S+)\s+(\{.*\})/s)
      send({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_mock_1', type: 'function', function: { name: m?.[1] ?? 'bash', arguments: '' } }] })
      send({ tool_calls: [{ index: 0, function: { arguments: m?.[2] ?? '{}' } }] })
      send({}, 'tool_calls', { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 })
    } else {
      const slow = /SLOW/.test(text)
      const words = (slow ? Array.from({ length: 40 }, (_, i) => `w${i} `) : ['你好，', '这是', '假模型', '的回复。'])
      send({ role: 'assistant', content: '' })
      for (const w of words) {
        if (aborted) break
        send({ content: w })
        await sleep(slow ? 500 : 150)
      }
      if (!aborted) send({}, 'stop', { prompt_tokens: 100, completion_tokens: words.length, total_tokens: 100 + words.length })
    }
    if (!aborted) { res.write('data: [DONE]\n\n'); res.end() }
    log({ kind: 'chat-done', aborted })
  })
  .listen(port, '127.0.0.1', () => console.log('mock-llm listening on', port))
