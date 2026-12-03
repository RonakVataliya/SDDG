// Records one audio stream in short, self-contained pieces that end at a natural pause in speech (or after
// MAX_CHUNK_MS). Pieces with no speech are dropped. Same rules as the web app's own live capture.
export const MIN_CHUNK_MS = 4000
export const MAX_CHUNK_MS = 15000
export const PAUSE_MS = 700
export const SPEECH_LEVEL = 0.015
const POLL_MS = 100

export function pickMimeType() {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) if (MediaRecorder.isTypeSupported(t)) return t
  return ''
}

export function rmsLevel(samples) {
  if (!samples.length) return 0
  let sum = 0
  for (const s of samples) {
    const v = (s - 128) / 128
    sum += v * v
  }
  return Math.sqrt(sum / samples.length)
}

export function shouldCut(elapsedMs, silentForMs, hadSpeech) {
  if (elapsedMs >= MAX_CHUNK_MS) return true
  return hadSpeech && elapsedMs >= MIN_CHUNK_MS && silentForMs >= PAUSE_MS
}

export class ChunkRecorder {
  constructor(stream, speaker, ctx, onChunk) {
    Object.assign(this, { stream, speaker, onChunk, running: false, recorder: null, parts: [], mime: pickMimeType() })
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(this.analyser)
  }

  start() {
    this.running = true
    this.poll = setInterval(() => this.tick(), POLL_MS)
    this.segment()
  }

  /** Stops and resolves once the last piece has been handed over. */
  stop() {
    this.running = false
    clearInterval(this.poll)
    if (!this.recorder || this.recorder.state === 'inactive') return Promise.resolve()
    return new Promise((resolve) => {
      this.flushed = resolve
      this.recorder.stop()
    })
  }

  segment() {
    this.parts = []
    this.hadSpeech = false
    this.startedAt = this.silentSince = Date.now()
    const rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime } : undefined)
    this.recorder = rec
    rec.ondataavailable = (e) => e.data.size && this.parts.push(e.data)
    rec.onstop = async () => {
      const blob = new Blob(this.parts, { type: rec.mimeType || this.mime || 'audio/webm' })
      if (this.hadSpeech && blob.size > 1000) await this.onChunk(blob, this.speaker)
      if (this.running) this.segment()
      else this.flushed?.()
    }
    rec.start()
  }

  tick() {
    const now = Date.now()
    const buf = new Uint8Array(this.analyser.fftSize)
    this.analyser.getByteTimeDomainData(buf)
    if (rmsLevel(buf) >= SPEECH_LEVEL) {
      this.hadSpeech = true
      this.silentSince = now
    }
    if (this.recorder?.state === 'recording' && shouldCut(now - this.startedAt, now - this.silentSince, this.hadSpeech)) this.recorder.stop()
  }
}
