/**
 * Browser-side audio plumbing for live meeting capture. No React here, so it can be tested on its own.
 *
 * ChunkRecorder records one audio stream (the user's microphone, or the Google Meet tab's sound) in short,
 * self-contained pieces. A piece ends at a natural pause in speech (or after MAX_CHUNK_MS), so words are rarely
 * cut in half, and pieces with no speech in them are dropped instead of being sent for transcription.
 */

export type Speaker = 'Me' | 'Client'

export const MIN_CHUNK_MS = 4_000
export const MAX_CHUNK_MS = 15_000
export const PAUSE_MS = 700
/** RMS level (0..1) above which a piece counts as containing speech. */
export const SPEECH_LEVEL = 0.015
const POLL_MS = 100

export function pickAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t
  }
  return ''
}

/** RMS of 8-bit time-domain samples (128 = silence), 0..1. */
export function rmsLevel(samples: Uint8Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const s of samples) {
    const v = (s - 128) / 128
    sum += v * v
  }
  return Math.sqrt(sum / samples.length)
}

/** Decides when the current piece should end. Pure, so the pause logic is testable. */
export function shouldCut(elapsedMs: number, silentForMs: number, hadSpeech: boolean): boolean {
  if (elapsedMs >= MAX_CHUNK_MS) return true
  return hadSpeech && elapsedMs >= MIN_CHUNK_MS && silentForMs >= PAUSE_MS
}

// Whisper's well-known inventions on near-silent audio. Dropped when they are the whole transcript of a piece.
const PHANTOM = new Set([
  'thank you', 'thank you.', 'thanks for watching', 'thanks for watching!', 'thank you for watching', 'you', 'bye',
  'bye.', '.', 'okay.', 'so', 'subtitles by the amara.org community',
])

/** A trailing-off scrap such as "The user can..." (no real content), which speech to text makes up on unclear audio. */
export function isFragment(line: string): boolean {
  const words = line.replace(/[.…!?,]+$/, '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  return /(\.\.\.|…)$/.test(line.trim()) && words.length < 6
}

/** Splits a transcript into sentences, one per line in the input box; drops phantom phrases and scraps. */
export function transcriptLines(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean || PHANTOM.has(clean.toLowerCase())) return []
  return clean
    .split(/(?<=[.!?…])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.trim())
    .filter((s) => s && !PHANTOM.has(s.toLowerCase()) && !isFragment(s))
}

/** Same sentence, ignoring case, spacing and end punctuation; used to skip a line that was just added. */
export const sameLine = (a: string, b: string) => {
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9\u0900-\u0aff ]/g, '').replace(/\s+/g, ' ').trim()
  return norm(a) === norm(b)
}

export class ChunkRecorder {
  private running = false
  private recorder: MediaRecorder | null = null
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private poll: ReturnType<typeof setInterval> | null = null
  private parts: Blob[] = []
  private startedAt = 0
  private silentSince = 0
  private hadSpeech = false
  private readonly mimeType = pickAudioMimeType()

  constructor(
    private readonly stream: MediaStream,
    readonly speaker: Speaker,
    private readonly onChunk: (audio: Blob, speaker: Speaker) => void,
    private readonly onLevel: (level: number, speaker: Speaker) => void = () => {},
  ) {}

  start() {
    if (this.running) return
    this.running = true
    try {
      this.ctx = new AudioContext()
      const source = this.ctx.createMediaStreamSource(this.stream)
      this.analyser = this.ctx.createAnalyser()
      this.analyser.fftSize = 1024
      source.connect(this.analyser) // not to ctx.destination: the meeting is already audible, never play it twice
    } catch {
      this.analyser = null // no level meter; every piece is sent
    }
    this.poll = setInterval(() => this.tick(), POLL_MS)
    this.segment()
  }

  stop() {
    this.running = false
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop() // flushes the last piece
    void this.ctx?.close().catch(() => {})
    this.ctx = null
  }

  private segment() {
    if (!this.running) return
    this.parts = []
    this.hadSpeech = !this.analyser
    this.startedAt = Date.now()
    this.silentSince = this.startedAt
    const rec = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined)
    this.recorder = rec
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) this.parts.push(e.data)
    }
    rec.onstop = () => {
      const blob = new Blob(this.parts, { type: rec.mimeType || this.mimeType || 'audio/webm' })
      if (this.hadSpeech && blob.size > 1_000) this.onChunk(blob, this.speaker)
      this.segment() // next piece, if still running
    }
    rec.start()
  }

  private tick() {
    const now = Date.now()
    if (this.analyser) {
      const buf = new Uint8Array(this.analyser.fftSize)
      this.analyser.getByteTimeDomainData(buf)
      const level = rmsLevel(buf)
      this.onLevel(level, this.speaker)
      if (level >= SPEECH_LEVEL) {
        this.hadSpeech = true
        this.silentSince = now
      }
    }
    if (this.recorder?.state === 'recording' && shouldCut(now - this.startedAt, now - this.silentSince, this.hadSpeech)) {
      this.recorder.stop()
    }
  }
}

/* ---------- the browser's own speech recognition (Chrome, Edge, Safari) ---------- */

type SpeechResult = { isFinal: boolean; 0: { transcript: string } }
export type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { resultIndex: number; results: ArrayLike<SpeechResult> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}

export function speechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}
