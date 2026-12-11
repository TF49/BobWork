/** System notifications Main shows for the Host: skipped while the app's window has focus, and focusing it on click. */
import { Notification } from 'electron'

/**
 * Show one notification unless the app is in front.
 * @param notification - title and text.
 * @param focused - whether the app's window has focus now.
 * @param open - brings the app's window to the front when the notification is clicked.
 * @returns whether the notification was shown.
 */
export function showDesktopNotification(notification: { title: string; body: string }, focused: () => boolean, open: () => void): boolean {
  if (!Notification.isSupported() || focused()) return false
  const shown = new Notification({ title: notification.title, body: notification.body })
  // Hold the notification until it is clicked or closed, so its click handler survives garbage collection.
  held.add(shown)
  shown.on('click', () => { held.delete(shown); open() })
  shown.on('close', () => { held.delete(shown) })
  shown.show()
  return true
}

/** Notifications on screen, kept reachable while they can still be clicked. */
const held = new Set<Notification>()
