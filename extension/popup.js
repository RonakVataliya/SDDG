import { SDDG_HOME } from './shared.js'

const $ = (id) => document.getElementById(id)
let activeTab = null
let sddgTabs = []
let timer = null

const showError = (text) => {
  $('error').textContent = text || ''
  $('error').hidden = !text
}

async function micAllowed() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state === 'granted'
  } catch {
    return false
  }
}

function renderState(state) {
  $('start').hidden = state.capturing
  $('stop').hidden = !state.capturing
  $('live').hidden = !state.capturing && state.lines.length === 0
  $('mic').disabled = state.capturing
  $('sent').textContent = `${state.sent} ${state.sent === 1 ? 'part' : 'parts'} sent${state.waiting ? ` · ${state.waiting} waiting` : ''}`
  $('lines').replaceChildren(
    ...state.lines.slice(-12).map((l) => {
      const li = document.createElement('li')
      li.textContent = l.text
      return li
    }),
  )
  $('lines').scrollTop = $('lines').scrollHeight
  clearInterval(timer)
  if (state.capturing) {
    const tick = () => {
      const s = Math.floor((Date.now() - state.startedAt) / 1000)
      $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    }
    tick()
    timer = setInterval(tick, 1000)
    $('meet').textContent = `Capturing: ${state.meetTitle || 'meeting tab'}`
    $('meetWarn').hidden = true
    $('sddg').innerHTML = ''
    $('sddg').append(Object.assign(document.createElement('span'), { className: 'ok', textContent: `Sending to: ${state.project || 'your SDDG project'}` }))
  }
  if (state.error) showError(state.error)
}

function renderSddg() {
  const ready = sddgTabs.find((t) => t.ready)
  $('openSddg').hidden = sddgTabs.length > 0
  if (ready) {
    $('sddg').className = ready.consented && ready.canEdit ? 'ok' : 'warn'
    $('sddg').textContent = !ready.canEdit
      ? `${ready.project}: your role cannot add requirements.`
      : ready.consented
        ? `Ready: ${ready.project} (Requirements page)`
        : `${ready.project}: agree to AI processing in SDDG first.`
  } else if (sddgTabs.length) {
    $('sddg').className = 'warn'
    $('sddg').textContent = 'SDDG is open, but not on a project\'s Requirements page ("Type, paste or capture live").'
  } else {
    $('sddg').className = 'muted'
    $('sddg').textContent = 'No SDDG tab is open. Open your project\'s Requirements page.'
  }
  $('start').disabled = !ready || !activeTab || /^https?:\/\/(localhost|127\.0\.0\.1):5173|sddg-eight\.vercel\.app/.test(activeTab.url || '')
}

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: 'status' })
  if (!res?.ok) return showError(res?.error || 'The extension is not responding.')
  sddgTabs = res.sddg
  if (!res.state.capturing) renderSddg()
  renderState(res.state)
}

async function init() {
  ;[activeTab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const url = activeTab?.url || ''
  $('meet').textContent = activeTab ? `This tab: ${activeTab.title || url}` : 'No tab'
  $('meetWarn').hidden = /^https:\/\/meet\.google\.com\//.test(url)
  if (/sddg-eight\.vercel\.app|localhost:5173|127\.0\.0\.1:5173/.test(url)) {
    $('meetWarn').hidden = true
    $('meet').textContent = 'Open this popup from the Google Meet tab to capture the meeting.'
  }
  $('allowMic').hidden = !$('mic').checked || (await micAllowed())
  await refresh()
}

$('mic').addEventListener('change', async () => {
  $('allowMic').hidden = !$('mic').checked || (await micAllowed())
})
$('allowMic').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }))
$('openSddg').addEventListener('click', () => chrome.tabs.create({ url: SDDG_HOME }))

$('start').addEventListener('click', async () => {
  showError('')
  if ($('mic').checked && !(await micAllowed())) {
    showError('Allow the microphone first (link above), or untick "Include my microphone".')
    $('allowMic').hidden = false
    return
  }
  $('start').disabled = true
  try {
    // Must happen here, from the popup the user opened on this tab: that is what allows capturing it.
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: activeTab.id })
    const res = await chrome.runtime.sendMessage({ type: 'start', meetTabId: activeTab.id, meetTitle: activeTab.title, streamId, mic: $('mic').checked })
    if (!res?.ok) throw new Error(res?.error || 'Could not start.')
    await refresh()
  } catch (e) {
    showError(e.message || String(e))
    $('start').disabled = false
  }
})

$('stop').addEventListener('click', async () => {
  $('stop').disabled = true
  await chrome.runtime.sendMessage({ type: 'stop' })
  $('stop').disabled = false
  await refresh()
})

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.state?.newValue) renderState(changes.state.newValue)
})

init()
