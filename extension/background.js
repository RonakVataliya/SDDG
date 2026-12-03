// Background worker: connects the recorder (offscreen document) with the SDDG tab.
// Audio pieces go to the SDDG page, which transcribes them with the signed-in user's own session and AI consent and
// types the text into the requirement box. This worker never sees credentials or calls any API itself.
import { MAX_LINES, SDDG_URL_PATTERNS } from './shared.js'

const IDLE = { capturing: false, meetTabId: null, meetTitle: '', sddgTabId: null, project: '', startedAt: 0, sent: 0, waiting: 0, lines: [], error: '' }
let pending = [] // pieces the SDDG page could not take yet (kept in memory only)

const getState = async () => ({ ...IDLE, ...(await chrome.storage.session.get('state')).state })
const setState = async (patch) => {
  const next = { ...(await getState()), ...patch }
  await chrome.storage.session.set({ state: next })
  return next
}

/** Asks one tab's content script (injecting it if the tab was open before the extension was installed). */
async function ping(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'ping' })
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
      return await chrome.tabs.sendMessage(tabId, { type: 'ping' })
    } catch {
      return null
    }
  }
}

/** Every open SDDG tab and what it says about itself; the ones ready to receive come first. */
async function findSddgTabs() {
  const tabs = await chrome.tabs.query({ url: SDDG_URL_PATTERNS })
  const answers = await Promise.all(tabs.map(async (t) => ({ tabId: t.id, title: t.title, url: t.url, ...((await ping(t.id)) || { ready: false }) })))
  return answers.sort((a, b) => Number(b.ready) - Number(a.ready))
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Records the meeting tab and the microphone while capture is on.',
  })
}

async function closeOffscreen() {
  if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument().catch(() => {})
}

async function tellSddg(message) {
  const { sddgTabId } = await getState()
  if (sddgTabId == null) return null
  try {
    return await chrome.tabs.sendMessage(sddgTabId, message)
  } catch {
    return null
  }
}

/** Sends one piece to the SDDG page; on failure keeps it to retry with the next one. */
async function deliver(piece) {
  pending.push(piece)
  const delivered = []
  for (const p of pending) {
    const answer = await tellSddg({ type: 'chunk', ...p })
    if (answer?.ok) {
      delivered.push(p)
      continue
    }
    if (answer?.error === 'consent') {
      pending = []
      await stop('Agree to AI processing in the SDDG tab, then start again.')
      return
    }
    break // page not ready (navigated away, reloading): keep the rest in order
  }
  pending = pending.filter((p) => !delivered.includes(p)).slice(-40)
  const s = await getState()
  await setState({
    sent: s.sent + delivered.length,
    waiting: pending.length,
    error: pending.length ? 'The SDDG tab is not on the Requirements page. Go back to it; waiting parts will be sent.' : s.error.startsWith('The SDDG tab') ? '' : s.error,
  })
}

async function start({ meetTabId, meetTitle, streamId, mic }) {
  const sddg = (await findSddgTabs()).find((t) => t.ready)
  if (!sddg) throw new Error('Open your project in SDDG, on Requirements > "Type, paste or capture live", then try again.')
  if (!sddg.canEdit) throw new Error('Your role on this SDDG project cannot add requirements.')
  if (!sddg.consented) {
    await chrome.tabs.sendMessage(sddg.tabId, { type: 'show-consent' }).catch(() => {})
    throw new Error('Agree to AI processing in the SDDG tab first (it is asking now), then press Start again.')
  }
  pending = []
  await ensureOffscreen()
  const answer = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId, mic })
  if (!answer?.ok) {
    await closeOffscreen()
    throw new Error(answer?.error || 'Could not start recording.')
  }
  await setState({ ...IDLE, capturing: true, meetTabId, meetTitle, sddgTabId: sddg.tabId, project: sddg.project, startedAt: Date.now() })
  await tellSddg({ type: 'state', capturing: true, meetTitle })
}

async function stop(error = '') {
  const s = await getState()
  if (!s.capturing && !(await chrome.offscreen.hasDocument())) return
  await setState({ capturing: false, error })
  if (await chrome.offscreen.hasDocument()) {
    // The recorder flushes its last piece before answering; give it a moment, then close it either way.
    await Promise.race([
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' }).catch(() => {}),
      new Promise((r) => setTimeout(r, 4000)),
    ])
    await closeOffscreen()
  }
  await tellSddg({ type: 'state', capturing: false })
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return false // for the recorder, not for us
  const reply = (p) => p.then(sendResponse, (e) => sendResponse({ ok: false, error: e.message || String(e) }))
  switch (msg.type) {
    case 'status':
      reply((async () => ({ ok: true, state: await getState(), sddg: await findSddgTabs() }))())
      return true
    case 'start':
      reply(start(msg).then(() => ({ ok: true })))
      return true
    case 'stop':
      reply(stop().then(() => ({ ok: true })))
      return true
    case 'open-sddg-consent':
      reply(chrome.tabs.sendMessage(msg.tabId, { type: 'show-consent' }).then(() => ({ ok: true })))
      return true
    case 'chunk': // from the recorder
      void deliver({ speaker: msg.speaker, mime: msg.mime, data: msg.data })
      return false
    case 'recorder-ended': // the user pressed Chrome's "Stop sharing", or the meeting tab went away
      void stop(msg.reason || '')
      return false
    case 'transcript': // from the SDDG page via its content script
      void getState().then((s) => setState({ lines: [...s.lines, ...msg.lines.map((text) => ({ text, at: Date.now() }))].slice(-MAX_LINES) }))
      return false
    default:
      return false
  }
})

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await getState()
  if (!s.capturing) return
  if (tabId === s.meetTabId) await stop('The meeting tab was closed.')
  else if (tabId === s.sddgTabId) await stop('The SDDG tab was closed, so capture stopped.')
})
