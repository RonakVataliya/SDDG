// The recorder. Runs in a hidden extension page because a service worker cannot use audio.
// - Tab audio (the client, in Google Meet) is captured with the stream id the popup got from chrome.tabCapture,
//   and played back so you still hear the meeting (capturing a tab mutes it otherwise).
// - The microphone (you) is recorded separately, so the SDDG page can label who said each line.
import { ChunkRecorder } from './chunker.js'

let ctx = null
let streams = []
let recorders = []

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })

async function sendChunk(blob, speaker) {
  chrome.runtime.sendMessage({ type: 'chunk', speaker, mime: blob.type, data: await toBase64(blob) })
}

async function start({ streamId, mic }) {
  await stop()
  ctx = new AudioContext()
  const tab = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  })
  streams.push(tab)
  ctx.createMediaStreamSource(tab).connect(ctx.destination) // keep the meeting audible
  tab.getAudioTracks()[0].addEventListener('ended', () =>
    chrome.runtime.sendMessage({ type: 'recorder-ended', reason: 'The meeting tab stopped sharing audio.' }),
  )
  recorders.push(new ChunkRecorder(tab, 'Client', ctx, sendChunk))
  if (mic) {
    let micStream
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      await stop()
      throw new Error(
        e?.name === 'NotAllowedError'
          ? 'The extension may not use your microphone yet. Press "Allow microphone" in the popup, or turn the microphone off.'
          : `Could not open the microphone (${e?.name || e}).`,
      )
    }
    streams.push(micStream)
    recorders.push(new ChunkRecorder(micStream, 'Me', ctx, sendChunk))
  }
  recorders.forEach((r) => r.start())
}

async function stop() {
  await Promise.all(recorders.map((r) => r.stop()))
  recorders = []
  streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
  streams = []
  await ctx?.close().catch(() => {})
  ctx = null
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false
  const job = msg.type === 'start' ? start(msg) : msg.type === 'stop' ? stop() : null
  if (!job) return false
  job.then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message || String(e) }))
  return true
})
