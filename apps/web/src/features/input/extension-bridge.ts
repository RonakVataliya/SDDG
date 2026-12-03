/**
 * Messages between this page and the SDDG Meeting Capture Chrome extension (extension/ in the repo).
 * The extension's content script relays them with window.postMessage on this page's own origin. The extension only
 * records audio; this page transcribes it with the user's session and consent and types it into the input box,
 * so the extension never holds credentials.
 */
export const FROM_EXTENSION = 'sddg-extension'
export const FROM_APP = 'sddg-app'

export type ExtensionMessage =
  | { source: typeof FROM_EXTENSION; type: 'ping'; id: string }
  | { source: typeof FROM_EXTENSION; type: 'chunk'; id: string; speaker: string; mime: string; data: string }
  | { source: typeof FROM_EXTENSION; type: 'state'; capturing: boolean; meetTitle?: string }
  | { source: typeof FROM_EXTENSION; type: 'show-consent' }

/** The message, if it really came from this window and from the extension's content script; otherwise null. */
export function extensionMessage(event: MessageEvent): ExtensionMessage | null {
  if (event.source !== window || event.origin !== window.location.origin) return null
  const d = event.data as { source?: unknown; type?: unknown } | null
  if (!d || d.source !== FROM_EXTENSION || typeof d.type !== 'string') return null
  return d as ExtensionMessage
}

export function postToExtension(message: Record<string, unknown>) {
  window.postMessage({ ...message, source: FROM_APP }, window.location.origin)
}

export function base64ToBlob(data: string, mime: string): Blob {
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime || 'audio/webm' })
}
