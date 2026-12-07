/** Notification text in both languages: placeholders, durations, and cut texts. */
import { expect, it } from 'vitest'
import { clip, formatDuration, notifyText } from '../src/text.ts'

it('fills placeholders in the configured language and keeps one without a value', () => {
  expect(notifyText('zh')('taskDone.body', { task: '周报', duration: '3 秒' })).toBe('周报，用时 3 秒')
  expect(notifyText('en')('taskDone.body', { task: 'Report', duration: '3 s' })).toBe('Report, took 3 s')
  expect(notifyText('en')('failed.body', { task: 'Report' })).toBe('Report: {error}')
  expect(notifyText('en')('task.untitled')).toBe('Conversation task')
})

it('reads durations as seconds, minutes and seconds, or hours and minutes', () => {
  const t = notifyText('en')
  expect(formatDuration(-5, t)).toBe('0 s')
  expect(formatDuration(59_400, t)).toBe('59 s')
  expect(formatDuration(125_000, t)).toBe('2 min 5 s')
  expect(formatDuration(3_725_000, t)).toBe('1 h 2 min')
  expect(formatDuration(3_725_000, notifyText('zh'))).toBe('1 小时 2 分')
})

it('cuts long texts by characters and ends them with an ellipsis', () => {
  expect(clip('短文本', 3)).toBe('短文本')
  expect(clip('四个汉字', 3)).toBe('四个…')
  expect(clip('👍👍👍', 2)).toBe('👍…')
  expect(clip('👨‍👩‍👧👨‍👩‍👧', 1)).toBe('…')
  expect(clip('👨‍👩‍👧👨‍👩‍👧', 2)).toBe('👨‍👩‍👧👨‍👩‍👧')
  expect(clip('text', 0)).toBe('')
})
