/** Text of system notifications, IM messages, and stop-command replies, in the configured language. */

/** Languages of the Host's text. */
export type NotifyLanguage = 'zh' | 'en'

const zh = {
  'task.untitled': '对话任务',
  'taskDone.title': '任务完成',
  'taskDone.body': '{task}，用时 {duration}',
  'taskFailed.title': '任务失败',
  'scheduleFailed.title': '定时任务失败',
  'deliveryFailed.title': '定时任务没有运行',
  'failed.body': '{task}：{error}',
  'im.done': '【Bob Work】定时任务完成：{task}\n用时 {duration}',
  'im.report': '{text}\n\n{report}',
  'im.failed': '【Bob Work】定时任务失败：{task}\n{error}',
  'im.stopped': '【Bob Work】定时任务已停止：{task}',
  'im.blocked': '【Bob Work】定时任务已暂停：{task}\n请在 Bob Work 中处理后继续。',
  'im.deliveryFailed': '【Bob Work】定时任务没有运行：{task}\n{error}',
  'im.test': '【Bob Work】测试消息：这个群会收到定时任务的结果和失败通知。',
  'stop.none': '没有正在运行的任务。',
  'stop.list': '正在运行的任务：\n{tasks}\n\n发送“停止”停止全部任务，或发送“停止 1”停止第 1 个。',
  'stop.done': '已停止：\n{tasks}',
  'stop.unknown': '没有第 {index} 个任务。发送“任务”查看正在运行的任务。',
  'stop.help': '可以发送：\n任务：查看正在运行的任务\n停止：停止全部任务\n停止 2：停止第 2 个任务',
  'duration.seconds': '{s} 秒',
  'duration.minutes': '{m} 分 {s} 秒',
  'duration.hours': '{h} 小时 {m} 分',
}

const en: typeof zh = {
  'task.untitled': 'Conversation task',
  'taskDone.title': 'Task finished',
  'taskDone.body': '{task}, took {duration}',
  'taskFailed.title': 'Task failed',
  'scheduleFailed.title': 'Scheduled task failed',
  'deliveryFailed.title': 'Scheduled task did not run',
  'failed.body': '{task}: {error}',
  'im.done': '[Bob Work] Scheduled task finished: {task}\nTook {duration}',
  'im.report': '{text}\n\n{report}',
  'im.failed': '[Bob Work] Scheduled task failed: {task}\n{error}',
  'im.stopped': '[Bob Work] Scheduled task stopped: {task}',
  'im.blocked': '[Bob Work] Scheduled task paused: {task}\nOpen Bob Work to continue.',
  'im.deliveryFailed': '[Bob Work] Scheduled task did not run: {task}\n{error}',
  'im.test': '[Bob Work] Test message: this group will receive the results and failures of scheduled tasks.',
  'stop.none': 'No task is running.',
  'stop.list': 'Running tasks:\n{tasks}\n\nSend "stop" to stop them all, or "stop 1" to stop the first.',
  'stop.done': 'Stopped:\n{tasks}',
  'stop.unknown': 'There is no task {index}. Send "tasks" to list the running tasks.',
  'stop.help': 'You can send:\ntasks: list the running tasks\nstop: stop every task\nstop 2: stop the second task',
  'duration.seconds': '{s} s',
  'duration.minutes': '{m} min {s} s',
  'duration.hours': '{h} h {m} min',
}

/** Key of one text. */
export type NotifyTextKey = keyof typeof zh

/** Fill one text with its values. */
export type NotifyText = (key: NotifyTextKey, values?: Readonly<Record<string, string | number>>) => string

/**
 * Bind the text of one language.
 * @param language - the configured language.
 * @returns a function that fills one text's `{name}` placeholders.
 */
export function notifyText(language: NotifyLanguage): NotifyText {
  const dictionary = language === 'zh' ? zh : en
  return (key, values = {}) => dictionary[key].replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name]
    return value === undefined ? match : String(value)
  })
}

/**
 * Read a duration as hours and minutes, minutes and seconds, or seconds.
 * @param ms - the duration in milliseconds.
 * @param t - the bound text.
 * @returns the duration's text.
 */
export function formatDuration(ms: number, t: NotifyText): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return t('duration.seconds', { s: seconds })
  if (seconds < 3600) return t('duration.minutes', { m: Math.floor(seconds / 60), s: seconds % 60 })
  return t('duration.hours', { h: Math.floor(seconds / 3600), m: Math.floor(seconds % 3600 / 60) })
}

/**
 * Keep at most `max` characters of a text, counted as user-perceived characters, ending a cut text with an ellipsis.
 * @param text - the text.
 * @param max - most characters kept, the ellipsis included.
 * @returns the text, cut when longer.
 */
export function clip(text: string, max: number): string {
  const characters = Array.from(new Intl.Segmenter().segment(text), part => part.segment)
  if (characters.length <= max) return text
  return max <= 0 ? '' : `${characters.slice(0, max - 1).join('')}…`
}
