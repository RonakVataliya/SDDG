/** Live capture with the browser's speech recognition (faked) and the Google Meet mode's error paths. */
import { QueryClientProvider } from '@tanstack/react-query'
import { act, configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { createQueryClient } from '@/lib/query-client'
import { server } from '@/mocks/node'
import { AI_SECTION_VERSION } from '@/features/privacy/policy'
import type { SpeechRecognitionLike } from './audio-capture'
import { LiveCapture } from './live-capture'

configure({ asyncUtilTimeout: 5000 })
vi.setConfig({ testTimeout: 20000 })
const API = 'http://localhost/api/v1'

let lastRecognition: FakeRecognition | null = null
class FakeRecognition implements SpeechRecognitionLike {
  lang = ''
  continuous = false
  interimResults = false
  onresult: SpeechRecognitionLike['onresult'] = null
  onerror: SpeechRecognitionLike['onerror'] = null
  onend: SpeechRecognitionLike['onend'] = null
  started = 0
  stopped = 0
  constructor() {
    lastRecognition = this // eslint-disable-line @typescript-eslint/no-this-alias
  }
  start() {
    this.started++
  }
  stop() {
    this.stopped++
  }
  say(transcript: string, isFinal: boolean) {
    this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] })
  }
}

function setup(consented = true) {
  localStorage.setItem('sddg.mock.session', JSON.stringify({ email: 'dev@sddg.test', accessToken: 'mock-token:dev@sddg.test' }))
  server.use(
    http.get(`${API}/me/consent`, () =>
      HttpResponse.json({
        consented,
        policy_version: consented ? AI_SECTION_VERSION : null,
        consented_at: null,
        current_policy_version: AI_SECTION_VERSION,
      }),
    ),
  )
  const lines: string[][] = []
  const active: boolean[] = []
  const qc = createQueryClient()
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <LiveCapture projectId="pr_1" onText={(l) => lines.push(l)} onActiveChange={(a) => active.push(a)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { lines, active }
}

const getUserMedia = vi.fn()
beforeEach(() => {
  lastRecognition = null
  ;(window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRecognition
  getUserMedia.mockReset()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
})
afterEach(() => {
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
})

describe('LiveCapture', () => {
  it('types what the microphone hears into the box, as sentences, and keeps listening until stopped', async () => {
    const user = userEvent.setup()
    const { lines, active } = setup()
    await user.click(screen.getByRole('radio', { name: /My microphone/ }))
    await user.click(await screen.findByRole('button', { name: /Start capture/ }))
    expect(lastRecognition?.started).toBe(1)
    expect(lastRecognition?.lang).toBe('en-IN')
    expect(active).toEqual([true])
    expect(screen.getByText(/Listening/)).toBeInTheDocument()

    act(() => lastRecognition!.say('the member can reserve', false))
    expect(screen.getByText('“the member can reserve”')).toBeInTheDocument()
    act(() => lastRecognition!.say('the member can reserve a book', true))
    expect(lines).toEqual([['The member can reserve a book.']])
    expect(screen.getByText(/1 part added/)).toBeInTheDocument()

    act(() => lastRecognition!.onend!()) // the browser ended recognition on its own: it restarts
    expect(lastRecognition!.started).toBe(2)

    await user.click(screen.getByRole('button', { name: /Stop capture/ }))
    expect(lastRecognition!.stopped).toBe(1)
    expect(active).toEqual([true, false])
  })

  it('stops with a clear message when the microphone is blocked', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('radio', { name: /My microphone/ }))
    await user.click(await screen.findByRole('button', { name: /Start capture/ }))
    act(() => lastRecognition!.onerror!({ error: 'not-allowed' }))
    expect(screen.getByText(/Microphone access was blocked/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Start capture/ })).toBeInTheDocument()
  })

  it('asks for AI consent before transcribing meeting audio', async () => {
    const user = userEvent.setup()
    setup(false)
    await waitFor(() => expect(screen.getByRole('button', { name: /Start capture/ })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /Start capture/ }))
    expect(await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })).toBeInTheDocument()
  })

  it('explains when the browser cannot share a tab or no tab audio was shared', async () => {
    const user = userEvent.setup()
    setup()
    await waitFor(() => expect(screen.getByRole('button', { name: /Start capture/ })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /Start capture/ }))
    expect(await screen.findByText(/cannot share a tab’s audio/)).toBeInTheDocument()

    const videoTrack = { stop: vi.fn() }
    const display = { getVideoTracks: () => [videoTrack], getAudioTracks: () => [], getTracks: () => [videoTrack] }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, getDisplayMedia: vi.fn().mockResolvedValue(display) },
    })
    await user.click(screen.getByRole('button', { name: /Start capture/ }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/No audio was shared/))
    expect(videoTrack.stop).toHaveBeenCalled()
  })
})

describe('LiveCapture with the Chrome extension', () => {
  const fromExtension = (data: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'sddg-extension', ...data }, origin: window.location.origin, source: window }))
    })
  const posted = () =>
    (window.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as Record<string, unknown>)

  beforeEach(() => {
    vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('answers pings, transcribes the audio it is sent into the box, and reports the lines back', async () => {
    const seen: string[] = []
    server.use(
      http.post(`${API}/projects/pr_1/transcribe`, async ({ request }) => {
        const form = await request.formData()
        seen.push((form.get('audio') as File).type)
        return HttpResponse.json({ text: 'The client wants invoices emailed. Payments are monthly.' })
      }),
    )
    const { lines, active } = setup()
    await waitFor(() => expect(screen.getByRole('button', { name: /Start capture/ })).toBeEnabled()) // consent loaded

    fromExtension({ type: 'ping', id: 'p1' })
    expect(posted()).toContainEqual(expect.objectContaining({ source: 'sddg-app', type: 'pong', id: 'p1', ready: true, canEdit: true, consented: true }))

    fromExtension({ type: 'state', capturing: true, meetTitle: 'Meet – abc-defg-hij' })
    expect(await screen.findByText('From the Chrome extension: Meet – abc-defg-hij')).toBeInTheDocument()
    expect(active).toEqual([true])

    fromExtension({ type: 'chunk', id: 'c1', speaker: 'Client', mime: 'audio/webm', data: btoa('fake-audio-bytes') })
    expect(posted()).toContainEqual(expect.objectContaining({ type: 'chunk-ack', id: 'c1', ok: true }))
    await waitFor(() => expect(lines).toEqual([['The client wants invoices emailed.', 'Payments are monthly.']]))
    expect(seen).toEqual(['audio/webm'])
    expect(posted()).toContainEqual(expect.objectContaining({ type: 'transcript', lines: ['The client wants invoices emailed.', 'Payments are monthly.'] }))

    // Stop on the page also stops the extension.
    await userEvent.setup().click(screen.getByRole('button', { name: /Stop capture/ }))
    expect(posted()).toContainEqual(expect.objectContaining({ source: 'sddg-app', type: 'stop' }))
    expect(active).toEqual([true, false])
  })

  it('refuses audio until AI consent is given, and ignores messages from anywhere else', async () => {
    const { lines } = setup(false)
    await waitFor(() => expect(screen.getByRole('button', { name: /Start capture/ })).toBeEnabled())
    fromExtension({ type: 'chunk', id: 'c1', speaker: 'Me', mime: 'audio/webm', data: btoa('x') })
    expect(posted()).toContainEqual(expect.objectContaining({ type: 'chunk-ack', id: 'c1', ok: false, error: 'consent' }))
    expect(await screen.findByRole('dialog', { name: 'Before we send your text to the AI' })).toBeInTheDocument()

    const before = posted().length
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'sddg-extension', type: 'ping', id: 'x' }, origin: 'https://evil.example', source: window }))
      window.dispatchEvent(new MessageEvent('message', { data: { source: 'other', type: 'ping', id: 'y' }, origin: window.location.origin, source: window }))
    })
    expect(posted().length).toBe(before)
    expect(lines).toEqual([])
  })
})
