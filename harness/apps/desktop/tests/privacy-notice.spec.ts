import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { DesktopPrivacyNotice } from '../src/privacy-notice.ts'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup(telemetry = false) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-privacy-'))
  roots.push(root)
  const markerPath = join(root, 'desktop', 'privacy-notice-acknowledged')
  const response = Promise.withResolvers<MessageBoxReturnValue>()
  const show = vi.fn<(options: MessageBoxOptions) => Promise<MessageBoxReturnValue>>(() => response.promise)
  const options = { markerPath, locale: () => resolveDesktopLocale('zh'), telemetry: () => telemetry, show }
  return { root, markerPath, response, show, options, notice: new DesktopPrivacyNotice(options) }
}

it('tells what leaves the machine once, joins repeated requests, and remembers acknowledgement across launches', async () => {
  const f = setup()
  const first = f.notice.present()
  const second = f.notice.present()
  expect(second).toBe(first)
  expect(f.show).toHaveBeenCalledExactlyOnceWith({ type: 'info', title: 'Bob Work', message: 'Bob Work 会从这台电脑发出哪些内容',
    detail: [
      '使用统计已关闭：Bob Work 不会把使用数据或对话内容发给任何统计服务。',
      '你发的消息，以及任务读取的文件和工具结果，会发给 Bob API 用来生成回复。',
      '联网搜索会把搜索词发给你选择的搜索引擎，默认是百度、必应和搜狗。可以在「插件」页的网页搜索设置里关闭联网搜索或更换搜索引擎。',
    ].join('\n\n'),
    buttons: ['知道了'], defaultId: 0, cancelId: -1 })
  f.response.resolve({ response: 0, checkboxChecked: false })
  await first
  expect(existsSync(f.markerPath)).toBe(true)
  await f.notice.present()
  await new DesktopPrivacyNotice(f.options).present()
  expect(f.show).toHaveBeenCalledOnce()
})

it('states that telemetry is on when the environment configures a collector', async () => {
  const f = setup(true)
  f.response.resolve({ response: 0, checkboxChecked: false })
  await f.notice.present()
  expect(f.show.mock.calls[0]?.[0].detail?.split('\n\n')[0]).toBe('此安装配置了使用统计，会把统计数据发到它的运行环境指定的地址。')
})

it('shows a replaced or closed notice again and never records it', async () => {
  const f = setup()
  f.response.resolve({ response: -1, checkboxChecked: false })
  await f.notice.present()
  expect(existsSync(f.markerPath)).toBe(false)
  f.show.mockResolvedValue({ response: 0, checkboxChecked: false })
  await f.notice.present()
  expect(f.show).toHaveBeenCalledTimes(2)
  expect(existsSync(f.markerPath)).toBe(true)
})

it('does not record a late acknowledgement after disposal and shows nothing afterwards', async () => {
  const f = setup()
  const open = f.notice.present()
  f.notice.dispose()
  f.response.resolve({ response: 0, checkboxChecked: false })
  await open
  expect(existsSync(f.markerPath)).toBe(false)
  await f.notice.present()
  expect(f.show).toHaveBeenCalledOnce()
})

it('keeps an acknowledgement for this run when the marker cannot be written', async () => {
  const f = setup()
  writeFileSync(join(f.root, 'desktop'), '')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  f.response.resolve({ response: 0, checkboxChecked: false })
  await f.notice.present()
  expect(warn).toHaveBeenCalledWith('desktop privacy: could not record the notice', expect.any(Error))
  await f.notice.present()
  expect(f.show).toHaveBeenCalledOnce()
})

it('contains a dialog failure and offers the notice again', async () => {
  const f = setup()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  f.response.reject(new Error('window closed'))
  await f.notice.present()
  expect(warn).toHaveBeenCalledWith('desktop privacy: notice unavailable', expect.any(Error))
  f.show.mockResolvedValue({ response: 0, checkboxChecked: false })
  await f.notice.present()
  expect(f.show).toHaveBeenCalledTimes(2)
})
