import { auth } from '@/features/auth/auth'
import { env } from '@/lib/env'
import { ApiError } from './errors'

/**
 * Getting requirement text into the input box without starting AI extraction:
 * - extractDocumentText: the server reads a PDF / DOCX (no AI, nothing stored) and returns its text.
 * - transcribeChunk: one short chunk of meeting audio to text (speech to text only, nothing stored).
 * Both are multipart requests, so they go through fetch here rather than the typed JSON client.
 */

export type DocumentText = { filename: string; text: string; page_count: number; warning: string | null }

async function postForm<T>(path: string, form: FormData, signal?: AbortSignal, extraHeaders: Record<string, string> = {}): Promise<T> {
  const token = await auth.getAccessToken()
  const headers: Record<string, string> = { ...extraHeaders }
  if (token) headers.Authorization = `Bearer ${token}`
  // fetch is looked up per call so MSW can intercept it.
  const res = await globalThis.fetch(`${env.apiUrl.replace(/\/$/, '')}${path}`, { method: 'POST', body: form, headers, signal })
  if (res.status === 401) void auth.handleUnauthorized()
  let body: { detail?: unknown; code?: string } & Record<string, unknown> = {}
  try {
    body = await res.json()
  } catch {
    /* empty or not JSON */
  }
  if (res.ok) return body as T
  const detail = typeof body.detail === 'string' ? body.detail : `Request failed (${res.status}).`
  const error = new ApiError(res.status, detail, body.code, body)
  const retry = Number(res.headers.get('retry-after'))
  if (Number.isFinite(retry) && retry > 0) (error as ApiError & { retryAfter?: number }).retryAfter = retry
  throw error
}

export function extractDocumentText(projectId: string, file: File) {
  const form = new FormData()
  form.append('file', file, file.name)
  // x-filename: some test environments drop the multipart part's name (the server reads it from the part).
  return postForm<DocumentText>(`/projects/${encodeURIComponent(projectId)}/documents/extract-text`, form, undefined, {
    'x-filename': encodeURIComponent(file.name),
  })
}

export function transcribeChunk(projectId: string, audio: Blob, language = '', signal?: AbortSignal) {
  const form = new FormData()
  const ext = audio.type.includes('ogg') ? 'ogg' : audio.type.includes('mp4') ? 'mp4' : 'webm'
  form.append('audio', audio, `chunk.${ext}`)
  form.append('language', language)
  return postForm<{ text: string }>(`/projects/${encodeURIComponent(projectId)}/transcribe`, form, signal)
}

export const retryAfterSeconds = (e: unknown) => (e as { retryAfter?: number } | null)?.retryAfter ?? 20
