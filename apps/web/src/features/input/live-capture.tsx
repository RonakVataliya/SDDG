import { MicIcon, MonitorSpeakerIcon, SquareIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { retryAfterSeconds, transcribeChunk } from '@/api/capture'
import { ApiError, errorMessage } from '@/api/errors'
import { useConsent } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Notice } from '@/components/ui/notice'
import { ConsentDialog } from '@/features/privacy/consent-dialog'
import { cn } from '@/lib/utils'
import { base64ToBlob, extensionMessage, postToExtension } from './extension-bridge'
import { ChunkRecorder, sameLine, speechRecognitionCtor, transcriptLines, type SpeechRecognitionLike, type Speaker } from './audio-capture'

type Mode = 'mic' | 'meeting'

const LANGUAGES = [
  { id: 'auto', label: 'Detect language', whisper: '', browser: '' },
  { id: 'en-IN', label: 'English (India)', whisper: 'en', browser: 'en-IN' },
  { id: 'en-US', label: 'English (US)', whisper: 'en', browser: 'en-US' },
  { id: 'en-GB', label: 'English (UK)', whisper: 'en', browser: 'en-GB' },
  { id: 'hi-IN', label: 'Hindi', whisper: 'hi', browser: 'hi-IN' },
  { id: 'gu-IN', label: 'Gujarati', whisper: 'gu', browser: 'gu-IN' },
] as const

const MAX_FAILURES_IN_A_ROW = 3

/**
 * Live capture for a client meeting: what is said is typed into the requirement box as it is heard. It never
 * starts AI extraction; the text waits in the box until the user and the client confirm it.
 *
 * - Microphone: the browser's own speech recognition when it has one (live words as you speak), otherwise
 *   speech to text on the server.
 * - Google Meet tab + microphone: the user shares the Meet tab with its audio. The tab's sound (the client) and
 *   the microphone (the user) are recorded separately, so each line can be labelled with who said it.
 */
export function LiveCapture({
  projectId,
  projectName = '',
  disabled,
  onText,
  onActiveChange,
}: {
  projectId: string
  /** Shown in the Chrome extension so the user sees which project the meeting goes into. */
  projectName?: string
  disabled?: boolean
  /** New lines for the requirement box, already split into sentences (and labelled, if the user chose that). */
  onText: (lines: string[]) => void
  onActiveChange?: (active: boolean) => void
}) {
  const consent = useConsent()
  const [mode, setMode] = useState<Mode>('meeting')
  const [language, setLanguage] = useState<(typeof LANGUAGES)[number]['id']>('en-IN')
  const [active, setActive] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [interim, setInterim] = useState('')
  const [levels, setLevels] = useState<Record<Speaker, number>>({ Me: 0, Client: 0 })
  const [speakers, setSpeakers] = useState<Speaker[]>([])
  const [pending, setPending] = useState(0)
  const [heard, setHeard] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const [consentOpen, setConsentOpen] = useState(false)
  // Who asked for consent: this panel's Start (start right after agreeing) or the extension (it starts itself).
  const consentFor = useRef<'local' | 'extension'>('local')
  const askConsent = (forWhom: 'local' | 'extension') => {
    consentFor.current = forWhom
    setConsentOpen(true)
  }
  const [labelSpeakers, setLabelSpeakers] = useState(false)
  // Capture driven by the SDDG Meeting Capture Chrome extension (it records; this page transcribes).
  const [extension, setExtension] = useState<{ active: boolean; meetTitle: string }>({ active: false, meetTitle: '' })
  const extensionActive = useRef(false)
  extensionActive.current = extension.active

  const streams = useRef<MediaStream[]>([])
  const recorders = useRef<ChunkRecorder[]>([])
  const recognition = useRef<SpeechRecognitionLike | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const failures = useRef(0)
  const activeRef = useRef(false)
  const abort = useRef<AbortController | null>(null)
  // The last lines added: the same sentence heard again (echo through the mic, a re-sent piece) is skipped.
  const recent = useRef<string[]>([])
  function emit(text: string, speaker: Speaker) {
    const lines = transcriptLines(text).filter((l) => !recent.current.some((r) => sameLine(r, l)))
    if (lines.length === 0) return
    recent.current = [...recent.current, ...lines].slice(-8)
    setHeard((n) => n + 1)
    const out = labelSpeakers ? lines.map((l) => `${speaker}: ${l}`) : lines
    onText(out)
    if (extensionActive.current) postToExtension({ type: 'transcript', lines: out }) // shown in the extension popup
  }
  const emitRef = useRef(emit) // read by callbacks created earlier, so they use this render's labelSpeakers and onText
  emitRef.current = emit

  const lang = LANGUAGES.find((l) => l.id === language)!
  const browserSpeech = speechRecognitionCtor()
  const usesServer = mode === 'meeting' || !browserSpeech

  const stop = useCallback(() => {
    activeRef.current = false
    recognition.current?.stop()
    recognition.current = null
    recorders.current.forEach((r) => r.stop()) // each flushes its last piece into the queue
    recorders.current = []
    streams.current.forEach((s) => s.getTracks().forEach((t) => t.stop()))
    streams.current = []
    setActive(false)
    setInterim('')
    setLevels({ Me: 0, Client: 0 })
  }, [])

  /** Ends capture wherever it runs: here, or in the Chrome extension (which is asked to stop). */
  const stopAll = useCallback(
    (reason = '') => {
      stop()
      if (extensionActive.current) {
        postToExtension({ type: 'stop', reason })
        setExtension((x) => ({ ...x, active: false }))
      }
    },
    [stop],
  )

  // The page tells its parent while anything is capturing, so it can hold back Extract requirements meanwhile.
  const reported = useRef(false)
  useEffect(() => {
    const now = active || extension.active
    if (now !== reported.current) {
      reported.current = now
      onActiveChange?.(now)
    }
  }, [active, extension.active, onActiveChange])

  // Release the microphone and the shared tab if the user leaves the page mid-meeting.
  useEffect(
    () => () => {
      abort.current?.abort()
      stop()
    },
    [stop],
  )

  const running = active || extension.active
  useEffect(() => {
    if (!running) return
    const started = Date.now()
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [running])

  /** Pieces are transcribed one at a time, in the order they were recorded, so lines keep their order. */
  const enqueue = useCallback(
    (audio: Blob, speaker: Speaker) => {
      setPending((n) => n + 1)
      queue.current = queue.current.then(async () => {
        const send = () => transcribeChunk(projectId, audio, lang.whisper, abort.current?.signal)
        try {
          let result: { text: string }
          try {
            result = await send()
          } catch (e) {
            if (!(e instanceof ApiError && e.status === 429)) throw e
            const wait = retryAfterSeconds(e)
            setStatus(`Speech to text is busy; continuing in about ${wait} s. Nothing is lost.`)
            await new Promise((r) => setTimeout(r, wait * 1000))
            result = await send()
          }
          failures.current = 0
          setStatus(null)
          emitRef.current(result.text, speaker)
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return
          if (e instanceof ApiError && e.code === 'consent_required') {
            stopAll('Agree to AI processing in the SDDG tab, then start again.')
            askConsent(extensionActive.current ? 'extension' : 'local')
            return
          }
          failures.current += 1
          setError(`A part of the meeting could not be transcribed: ${errorMessage(e)}`)
          if (failures.current >= MAX_FAILURES_IN_A_ROW && (activeRef.current || extensionActive.current)) {
            const why = `Capture stopped after ${MAX_FAILURES_IN_A_ROW} failed attempts: ${errorMessage(e)}`
            stopAll(why)
            setError(why)
          }
        } finally {
          setPending((n) => n - 1)
        }
      })
    },
    [projectId, lang.whisper, stopAll],
  )

  // Requests from the Chrome extension's content script (see extension-bridge.ts).
  const consented = !!consent.data?.consented
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const msg = extensionMessage(event)
      if (!msg) return
      if (msg.type === 'ping') {
        postToExtension({ type: 'pong', id: msg.id, ready: true, project: projectName, canEdit: !disabled, consented })
      } else if (msg.type === 'chunk') {
        if (disabled || !consented) {
          postToExtension({ type: 'chunk-ack', id: msg.id, ok: false, error: disabled ? 'not-allowed' : 'consent' })
          if (!consented) askConsent('extension')
          return
        }
        let audio: Blob
        try {
          audio = base64ToBlob(msg.data, msg.mime)
        } catch {
          postToExtension({ type: 'chunk-ack', id: msg.id, ok: false, error: 'bad-audio' })
          return
        }
        if (!abort.current || abort.current.signal.aborted) abort.current = new AbortController()
        setExtension((x) => (x.active ? x : { ...x, active: true }))
        enqueue(audio, msg.speaker === 'Me' ? 'Me' : 'Client')
        postToExtension({ type: 'chunk-ack', id: msg.id, ok: true })
      } else if (msg.type === 'state') {
        if (msg.capturing) {
          failures.current = 0
          setError(null)
          setElapsed(0)
        }
        setExtension({ active: msg.capturing, meetTitle: msg.meetTitle ?? '' })
      } else if (msg.type === 'show-consent') {
        askConsent('extension')
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [consented, disabled, enqueue, projectName])

  const onLevel = useCallback((level: number, speaker: Speaker) => {
    setLevels((l) => (Math.abs(l[speaker] - level) < 0.004 ? l : { ...l, [speaker]: level }))
  }, [])

  function startBrowserSpeech() {
    const Ctor = browserSpeech!
    const rec = new Ctor()
    rec.lang = lang.browser || navigator.language
    rec.continuous = true
    rec.interimResults = true
    rec.onresult = (e) => {
      let partial = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) {
          const said = r[0].transcript.trim()
          // The browser gives no punctuation; end each phrase as a sentence of its own.
          if (said) emitRef.current(/[.!?]$/.test(said) ? said : `${said[0].toUpperCase()}${said.slice(1)}.`, 'Me')
        } else partial += r[0].transcript
      }
      setInterim(partial)
    }
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return
      const messages: Record<string, string> = {
        'not-allowed': 'Microphone access was blocked. Allow it in the browser’s address bar, then start again.',
        'audio-capture': 'No microphone was found.',
        network: 'The browser’s speech service is unreachable. Check the connection, or use the Google Meet mode.',
      }
      setError(messages[e.error] ?? `Speech recognition stopped (${e.error}).`)
      stop()
    }
    // Browsers end recognition after a silence or about a minute; keep it going until the user stops.
    rec.onend = () => {
      if (activeRef.current && recognition.current === rec) {
        try {
          rec.start()
        } catch {
          /* already restarting */
        }
      }
    }
    recognition.current = rec
    rec.start()
  }

  async function start() {
    setError(null)
    setStatus(null)
    if (usesServer && !consent.data?.consented) {
      askConsent('local')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot record audio. Use a recent Chrome, Edge or Firefox.')
      return
    }
    setStarting(true)
    failures.current = 0
    abort.current = new AbortController()
    try {
      if (mode === 'meeting') {
        if (!navigator.mediaDevices.getDisplayMedia) throw new Error('This browser cannot share a tab’s audio. Use Chrome or Edge.')
        // Chrome only offers tab audio together with video; the video track is dropped straight away.
        const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
        display.getVideoTracks().forEach((t) => t.stop())
        const tabAudio = display.getAudioTracks()
        if (tabAudio.length === 0) {
          display.getTracks().forEach((t) => t.stop())
          throw new Error('No audio was shared. Start again, pick the Google Meet tab and turn on “Also share tab audio”.')
        }
        const tab = new MediaStream(tabAudio)
        streams.current.push(display, tab)
        // The user pressing the browser's own "Stop sharing" ends the capture too.
        tabAudio[0].addEventListener('ended', () => activeRef.current && stop())
        const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        streams.current.push(mic)
        recorders.current = [new ChunkRecorder(tab, 'Client', enqueue, onLevel), new ChunkRecorder(mic, 'Me', enqueue, onLevel)]
        setSpeakers(['Client', 'Me'])
      } else if (browserSpeech) {
        startBrowserSpeech()
        setSpeakers(['Me'])
      } else {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
        streams.current.push(mic)
        recorders.current = [new ChunkRecorder(mic, 'Me', enqueue, onLevel)]
        setSpeakers(['Me'])
      }
      activeRef.current = true
      recorders.current.forEach((r) => r.start())
      setElapsed(0)
      setActive(true)
    } catch (e) {
      stop()
      const name = e instanceof DOMException ? e.name : ''
      setError(
        name === 'NotAllowedError'
          ? 'Permission was refused, or the share window was closed. Start again and allow access.'
          : name === 'NotFoundError'
            ? 'No microphone was found.'
            : errorMessage(e),
      )
    } finally {
      setStarting(false)
    }
  }

  const minutes = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`
  const modeButton = (m: Mode, label: string, Icon: typeof MicIcon) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === m}
      disabled={active || starting}
      onClick={() => setMode(m)}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12.5px] font-medium text-ink-2 disabled:opacity-60',
        mode === m && 'bg-field text-ink shadow-sm',
      )}
    >
      <Icon className="size-3.5" aria-hidden /> {label}
    </button>
  )

  return (
    <section aria-label="Live meeting capture" className="rounded-xl border border-rule bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl">
          <h3 className="font-sans text-[14px] font-semibold tracking-normal">Capture requirements from a meeting</h3>
          <p className="mt-0.5 text-[12.5px] text-slate">
            What you or your client say is typed into the box below as it is heard. Nothing is sent to the AI extractor
            until you both confirm the text.
          </p>
        </div>
        <div role="radiogroup" aria-label="What to listen to" className="flex rounded-[9px] bg-rule p-[3px]">
          {modeButton('meeting', 'Google Meet tab + my mic', MonitorSpeakerIcon)}
          {modeButton('mic', 'My microphone', MicIcon)}
        </div>
      </div>

      {!running && (
        <p className="mt-2 text-[12px] text-slate">
          {mode === 'meeting'
            ? 'When you start, choose the Google Meet tab and turn on “Also share tab audio”. Wear headphones so the client’s voice is not picked up twice.'
            : browserSpeech
              ? 'Uses your browser’s speech recognition, so words appear while you speak.'
              : 'Your browser has no built-in speech recognition, so the audio is transcribed on the server in short parts.'}
          {usesServer && ' Audio is sent to the speech-to-text provider and is not stored.'}{' '}
          You can also start it from the Google Meet tab with the SDDG Meeting Capture Chrome extension; its text arrives here.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
          Language
          <select
            value={language}
            disabled={running || starting}
            onChange={(e) => setLanguage(e.target.value as typeof language)}
            className="h-8 rounded-md border border-rule bg-field px-2 text-[12.5px]"
          >
            {LANGUAGES.filter((l) => l.id !== 'auto' || usesServer).map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        {(mode === 'meeting' || extension.active) && (
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <Checkbox checked={labelSpeakers} onCheckedChange={(v) => setLabelSpeakers(v === true)} />
            Start each line with who said it
          </label>
        )}
        <div className="ml-auto flex items-center gap-2">
          {running ? (
            <Button variant="danger" size="sm" onClick={() => stopAll()}>
              <SquareIcon className="size-3.5" /> Stop capture
            </Button>
          ) : (
            <Button size="sm" disabled={disabled || starting || consent.isPending} onClick={() => void start()}>
              {mode === 'meeting' ? <MonitorSpeakerIcon /> : <MicIcon />}
              {starting ? 'Starting…' : 'Start capture'}
            </Button>
          )}
        </div>
      </div>

      {(running || pending > 0) && (
        <div className="mt-3 space-y-2 rounded-lg bg-paper px-3 py-2.5 text-[12.5px]" aria-live="polite">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {running && (
              <span className="flex items-center gap-1.5 font-medium text-danger">
                <span className="size-2 animate-pulse rounded-full bg-danger" aria-hidden /> Listening · {minutes}
              </span>
            )}
            {extension.active && (
              <span className="text-ink-2">
                From the Chrome extension{extension.meetTitle ? `: ${extension.meetTitle}` : ''}
              </span>
            )}
            {active && speakers.length > 0 && recorders.current.length > 0 &&
              speakers.map((s) => <LevelMeter key={s} label={s === 'Me' ? 'You' : 'Client'} level={levels[s]} />)}
            <span className="text-slate">
              {heard} {heard === 1 ? 'part' : 'parts'} added
              {pending > 0 && ` · transcribing ${pending}…`}
            </span>
          </div>
          {interim && <p className="text-slate italic">“{interim}”</p>}
          {status && <p className="text-amber">{status}</p>}
        </div>
      )}

      {!running && pending === 0 && status && <p className="mt-3 text-[12.5px] text-ink-2">{status}</p>}
      {error && <Notice tone="error" title={error} className="mt-3" />}

      <ConsentDialog
        open={consentOpen}
        onOpenChange={setConsentOpen}
        onConsented={() => {
          if (consentFor.current === 'local') void start()
          else setStatus('Thanks. Press Start capture in the Chrome extension again.')
        }}
        renewal={consent.data ? !!consent.data.policy_version : true}
      />
    </section>
  )
}

function LevelMeter({ label, level }: { label: string; level: number }) {
  const bars = 5
  const lit = Math.min(bars, Math.round(Math.sqrt(level / 0.25) * bars))
  return (
    <span className="flex items-center gap-1.5 text-ink-2" aria-label={`${label} audio level`}>
      {label}
      <span className="flex items-end gap-[2px]" aria-hidden>
        {Array.from({ length: bars }, (_, i) => (
          <span key={i} className={cn('w-[3px] rounded-sm', i < lit ? 'bg-success' : 'bg-rule-strong')} style={{ height: 4 + i * 2 }} />
        ))}
      </span>
    </span>
  )
}
