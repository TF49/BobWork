import { describe, expect, it } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import {
  applicationBundleName, displayFolder, formatReleaseDate, installerReadyConfirmation, releaseAvailablePrompt, releasePromptChoice,
  updateReadyConfirmation, upToDateDetail,
} from '../src/update-release-prompt.ts'
import type { GitHubReleaseCandidate } from '../src/updates/github/releases.ts'

const zh = resolveDesktopLocale('zh-CN')
const en = resolveDesktopLocale('en')
const release: GitHubReleaseCandidate = {
  version: '0.2.4', tag: 'v0.2.4', name: 'Bob Work v0.2.4', publishedAt: '2026-12-06T12:00:00Z',
  pageUrl: 'https://github.com/owner/app/releases/tag/v0.2.4',
  notes: "## What's Changed\n* 新增自动检查更新\n* 修复登录问题",
  installer: { name: 'BobWork-0.2.4-macos-arm64.dmg', url: 'https://github.com/owner/app/releases/download/v0.2.4/BobWork-0.2.4-macos-arm64.dmg', size: 1 },
}

describe('GitHub release prompts', () => {
  it('shows version, publication date, installed version, and notes with download, page, and skip choices', () => {
    expect(releaseAvailablePrompt(zh, release, '0.2.3')).toEqual({
      message: '发现新版本 0.2.4',
      detail: '发布日期：2026年12月6日\n当前版本：0.2.3\n\n更新说明：\n• 新增自动检查更新\n• 修复登录问题',
      buttons: ['下载安装包', '查看发布页', '跳过这个版本'],
      cancelId: 3,
    })
    expect(releaseAvailablePrompt(en, { ...release, notes: '' }, '0.2.3').detail).toBe('Released: December 6, 2026\nCurrent version: 0.2.3')
    expect([0, 1, 2, 3, 7].map(releasePromptChoice)).toEqual(['download', 'page', 'skip', 'later', 'later'])
  })

  it('offers a plain download when the application installs it itself', () => {
    expect(releaseAvailablePrompt(zh, release, '0.2.3', true).buttons).toEqual(['下载更新', '查看发布页', '跳过这个版本'])
  })

  it('says that a prepared update installs by itself now or on quit, with the notes when known', () => {
    expect(updateReadyConfirmation(zh, '0.2.4', release, 'darwin')).toEqual({
      message: '新版本 0.2.4 已准备就绪',
      detail: '更新期间应用将暂时关闭，完成后会自动打开。\n选择稍后更新时，下次退出应用会自动安装新版本。\n\n更新说明：\n• 新增自动检查更新\n• 修复登录问题',
    })
    expect(updateReadyConfirmation(en, '0.2.4', undefined, 'darwin').detail).toBe('The app will close during the update and reopen automatically when it is complete.\nIf you update later, the new version is installed the next time you quit the app.')
  })

  it('explains how to replace the application from the downloaded DMG', () => {
    expect(installerReadyConfirmation(zh, '0.2.4', '~/Downloads', 'DeepSeek Harness', 'darwin')).toEqual({
      message: '新版本 0.2.4 已下载',
      detail: '安装包已保存到 ~/Downloads。点「打开安装包并退出」后，Bob Work 会退出并打开安装包；把「DeepSeek Harness」拖到「应用程序」文件夹并选择「替换」，再重新打开即可。',
    })
    expect(installerReadyConfirmation(zh, '0.2.4', 'C:\\Users\\me\\Downloads', 'DeepSeek Harness', 'win32')).toEqual({
      message: '新版本 0.2.4 已下载',
      detail: '安装包已保存到 C:\\Users\\me\\Downloads。点「打开安装包并退出」后，Bob Work 会退出并运行安装程序；按提示装好后再打开即可。如果 Windows 提示「Windows 已保护你的电脑」，点「更多信息」，再点「仍要运行」。',
    })
    expect(applicationBundleName('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness', 'Bob Work')).toBe('DeepSeek Harness')
    expect(applicationBundleName('/usr/lib/bob-work/bob-work', 'Bob Work')).toBe('Bob Work')
    expect(displayFolder('/Users/me/Downloads', '/Users/me')).toBe('~/Downloads')
    expect(displayFolder('/Users/meow/Downloads', '/Users/me')).toBe('/Users/meow/Downloads')
  })

  it('names the newest published release when already up to date', () => {
    expect(upToDateDetail(zh, '0.2.4', release)).toBe('当前版本：0.2.4\n最新发布：0.2.4（2026年12月6日）')
    expect(upToDateDetail(zh, '0.2.4', undefined)).toBe('当前版本：0.2.4')
    expect(formatReleaseDate('not a date', zh)).toBe('not a date')
    expect(formatReleaseDate(undefined, zh)).toBe('—')
  })
})
