// Runs on SDDG pages. Passes messages between the extension and the SDDG web app through window.postMessage.
// The web app does the real work (transcription with the user's own session, the input box, the confirm step).
;(() => {
  if (window.__sddgMeetingCapture) return // injected twice (manifest + a later executeScript)
  window.__sddgMeetingCapture = true

  const FROM_EXTENSION = 'sddg-extension'
  const FROM_APP = 'sddg-app'
  const waiting = new Map()
  let seq = 0

  /** Posts to the page and waits for its answer with the same id. */
  function ask(message, timeoutMs) {
    const id = `${Date.now()}-${++seq}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        resolve(null)
      }, timeoutMs)
      waiting.set(id, (answer) => {
        clearTimeout(timer)
        waiting.delete(id)
        resolve(answer)
      })
      window.postMessage({ ...message, source: FROM_EXTENSION, id }, window.location.origin)
    })
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'ping') {
      ask({ type: 'ping' }, 2500).then((a) => sendResponse(a ? { ready: !!a.ready, project: a.project || '', canEdit: !!a.canEdit, consented: !!a.consented } : { ready: false }))
      return true
    }
    if (msg.type === 'chunk') {
      ask({ type: 'chunk', speaker: msg.speaker, mime: msg.mime, data: msg.data }, 3000).then((a) => sendResponse(a || { ok: false, error: 'not-ready' }))
      return true
    }
    if (msg.type === 'state' || msg.type === 'show-consent') {
      window.postMessage({ ...msg, source: FROM_EXTENSION }, window.location.origin)
      sendResponse({ ok: true })
      return false
    }
    return false
  })

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return
    const data = event.data
    if (!data || data.source !== FROM_APP) return
    if (data.id && waiting.has(data.id)) waiting.get(data.id)(data)
    else if (data.type === 'transcript' && Array.isArray(data.lines)) {
      chrome.runtime.sendMessage({ type: 'transcript', lines: data.lines.map(String).slice(0, 50) }).catch(() => {})
    } else if (data.type === 'stop') {
      // The page asks to stop (its Stop button, missing consent, repeated failures).
      chrome.runtime.sendMessage({ type: 'recorder-ended', reason: String(data.reason || '') }).catch(() => {})
    }
  })
})()
