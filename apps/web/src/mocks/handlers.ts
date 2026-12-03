/** MOCK ONLY. MSW handlers for the FE draft contract (src/api/openapi.draft.yaml). Delete once H3 is live. */
import { delay, http, HttpResponse, type HttpResponseResolver } from 'msw'
import { SAMPLE_REQUIREMENTS, SAMPLE_USER_STORIES, TEST_SRS_PDF_TEXT } from '@/features/input/sample'
import type { Flag } from '@/api/client'
import { AI_SECTION_VERSION } from '@/features/privacy/policy'
import { styleProblems, type DiagramStyle } from '@/features/viewer/style'
import { slugify } from '@/features/viewer/export-formats'
import { jpegToPdf } from '@/features/viewer/pdf'
import { env } from '@/lib/env'
import { advance, createJob, diagramView, getDb, markOutOfDate, membersOf, projectView, publicJob, resetModel, save, styleFor, touch, uid, type DiagramRow } from './db'
import { designHandlers } from './design'
import { useCaseHandlers } from './use-cases'
import { DRAWN_FROM, typeLabel } from '@/features/generate/diagram-types'
import { detectFlags } from './flags'
import { activityHandlers } from './activity'
import { adminHandlers } from './admin'
import { applyInstruction } from './edit'
import { layoutView } from './layout'
import { renderUseCase } from './render'
import { storiesHandlers } from './stories'
import { findTestFlag, testFlagView, testingHandlers, testFlagViews } from './testing'
import { acceptedProjects, collabHandlers } from './collab'
import { commentsHandlers } from './comments'
import { useCaseSource } from './source'
import { makeZip } from './zip'

const base = env.apiUrl.replace(/\/$/, '')
const u = (path: string) => `${base}${path}`
const fail = (status: number, detail: string, code?: string) => HttpResponse.json({ detail, code }, { status })

type ClientBody = { client_name?: string | null; contact_email?: string | null }
/** A project's client details, checked like the API's ProjectClient (used on create and on the client update):
 *  blank means none, the email must look like one and is stored lowercased. */
function clientFields(body: ClientBody) {
  const client_name = body.client_name?.trim() || null
  const contact = body.contact_email?.trim() || null
  // Same shape as the API's validation error (FastAPI puts a list in detail, not a string).
  if (contact && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact))
    return HttpResponse.json(
      { detail: [{ type: 'value_error', loc: ['body', 'contact_email'], msg: 'Value error, Enter a valid email address.' }] },
      { status: 422 },
    )
  return { client_name, contact_email: contact?.toLowerCase() ?? null }
}

let coldStartRemaining = env.mockColdStart ? 4 : 0

const MOCK_MEETING_LINES = [
  'The librarian shall be able to register a new member with their name and email.',
  'Members can search the catalogue by title, author or ISBN.',
  'The system shall send a reminder email two days before a book is due.',
  'A member can reserve a book that is currently on loan.',
  'The librarian shall see a list of overdue loans every morning.',
]
let mockMeetingIndex = 0

/** Resolves the caller from the bearer token: a mock token or a real Supabase JWT. */
function caller(request: Request): string | null {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return null
  if (token.startsWith('mock-token:')) return token.slice('mock-token:'.length)
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return (payload.email as string) ?? null
  } catch {
    return null
  }
}

type Ctx = { email: string; params: Record<string, string | readonly string[] | undefined>; request: Request }

/** Wraps a handler with latency, the cold-start simulation and the 401 check. */
function authed(fn: (ctx: Ctx) => Response | Promise<Response>): HttpResponseResolver {
  return async ({ request, params }) => {
    await delay(env.useMocks ? 250 : 0)
    if (coldStartRemaining > 0) {
      coldStartRemaining--
      return fail(503, 'Service is waking up')
    }
    const email = caller(request)
    if (!email) return fail(401, 'Your session has ended. Log in again.')
    return fn({ email, params, request })
  }
}

function ownedProject(email: string, id: unknown) {
  return getDb().projects.find((p) => p.id === id && p.owner === email)
}
const notFound = () => fail(404, 'Not found, or you do not have access to it.')
/** Mock user ids follow the API's DEV_AUTH_BYPASS form. */
const memberId = (email: string) => `dev:${email}`
function memberViews(pid: string, me: string) {
  const owner = getDb().projects.find((p) => p.id === pid)?.owner
  return membersOf(pid).map((m) => ({
    user_id: memberId(m.email), email: m.email, role: m.role, joined_at: m.joined_at,
    is_creator: m.email === owner, is_you: m.email === me,
  }))
}

export const handlers = [
  http.get(u('/health'), () => HttpResponse.json({ status: 'ok' })),
  // Requirement flags (issue #34) come before the Tests handlers: one flags table holds both the review flags and
  // the Tests feature's `untestable` questions, like the API.
  ...flagHandlers(),
  // Tests feature (stream 6): src/mocks/testing.ts
  ...testingHandlers({ u, authed, ownedProject, fail, notFound }),
  // Stories backlog (3.4): src/mocks/stories.ts
  ...storiesHandlers({ u, authed, ownedProject, fail, notFound }),
  // Admin console: src/mocks/admin.ts
  ...adminHandlers({ u, authed, fail }),
  // Project Activity tab: src/mocks/activity.ts
  ...activityHandlers({ u, authed, ownedProject, notFound }),
  // System design (Feature 4): src/mocks/design.ts
  ...designHandlers({ u, authed, ownedProject, fail, notFound }),
  // Use case descriptions (Analysis stage): src/mocks/use-cases.ts
  ...useCaseHandlers({ u, authed, ownedProject, fail, notFound }),
  // Bell, invitations and traceability: src/mocks/collab.ts
  ...collabHandlers({ u, authed, ownedProject, fail, notFound, projectView }, http),
  // Comments and issue reports: src/mocks/comments.ts
  ...commentsHandlers({ u, authed, ownedProject, fail, notFound }),

  http.get(
    u('/me/consent'),
    authed(({ email }) => {
      const c = getDb().consent[email]
      return HttpResponse.json({
        consented: c?.version === AI_SECTION_VERSION,
        policy_version: c?.version ?? null,
        consented_at: c?.at ?? null,
        current_policy_version: AI_SECTION_VERSION,
      })
    }),
  ),
  http.post(
    u('/me/consent'),
    authed(async ({ email, request }) => {
      const { policy_version } = (await request.json()) as { policy_version: string }
      const at = new Date().toISOString()
      getDb().consent[email] = { version: policy_version, at }
      save()
      return HttpResponse.json(
        { consented: policy_version === AI_SECTION_VERSION, policy_version, consented_at: at, current_policy_version: AI_SECTION_VERSION },
        { status: 201 },
      )
    }),
  ),

  http.get(
    u('/projects'),
    authed(({ email }) =>
      HttpResponse.json([
        ...getDb()
          .projects.filter((p) => p.owner === email)
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
          .map(projectView),
        // A project you joined through an invitation is in your list too, with the role you were given.
        ...acceptedProjects(email).map(({ project, role, joined_at, owner_email }) => ({
          ...projectView(project),
          role,
          joined_at,
          owner_email,
        })),
      ]),
    ),
  ),
  http.post(
    u('/projects'),
    authed(async ({ email, request }) => {
      const body = (await request.json()) as ClientBody & { name: string }
      const client = clientFields(body)
      if (client instanceof Response) return client
      const trimmed = (body.name ?? '').trim()
      if (trimmed.length < 1 || trimmed.length > 100) return fail(422, 'Project names must be 1–100 characters.')
      if (getDb().projects.some((p) => p.owner === email && p.name.toLowerCase() === trimmed.toLowerCase()))
        return fail(409, `You already have a project called “${trimmed}”.`, 'duplicate_name')
      const at = new Date().toISOString()
      const row = { id: uid('pr'), name: trimmed, owner: email, created_at: at, updated_at: at, confirmed_at: null, ...client }
      getDb().projects.push(row)
      save()
      return HttpResponse.json(projectView(row), { status: 201 })
    }),
  ),
  http.get(
    u('/projects/:project_id'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      return p ? HttpResponse.json(projectView(p)) : notFound()
    }),
  ),
  // Project settings (Feature 3.1): owner only, like routers/reporting.py and routers/clients.py.
  http.patch(
    u('/projects/:project_id'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const name = (((await request.json()) as { name?: string }).name ?? '').trim()
      if (!name) return fail(422, 'Project name must not be empty.')
      if (getDb().projects.some((x) => x.owner === email && x.id !== p.id && x.name.toLowerCase() === name.toLowerCase()))
        return fail(409, 'You already have a project with this name.')
      p.name = name
      touch(p.id)
      save()
      return HttpResponse.json(projectView(p))
    }),
  ),
  http.delete(
    u('/projects/:project_id'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const { confirm_name } = (await request.json()) as { confirm_name?: string }
      if ((confirm_name ?? '').trim() !== p.name) return fail(422, 'Type the project name to confirm.')
      // shortcut: child rows stay in the mock store but are unreachable without the project; prune them if it grows.
      getDb().projects = getDb().projects.filter((x) => x.id !== p.id)
      save()
      return new HttpResponse(null, { status: 204 })
    }),
  ),
  http.post(
    u('/projects/:project_id/archive'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      if (!p.archived_at) {
        p.archived_at = new Date().toISOString()
        p.archived_by = email
        touch(p.id)
        save()
      }
      return HttpResponse.json(projectView(p))
    }),
  ),
  http.delete(
    u('/projects/:project_id/archive'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      p.archived_at = p.archived_by = null
      touch(p.id)
      save()
      return HttpResponse.json(projectView(p))
    }),
  ),
  http.patch(
    u('/projects/:project_id/client'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const client = clientFields(await request.json())
      if (client instanceof Response) return client
      Object.assign(p, client)
      touch(p.id)
      save()
      return HttpResponse.json(projectView(p))
    }),
  ),

  // Members page: same rules as the API, including "a project always keeps an Owner".
  http.get(
    u('/projects/:project_id/members'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      return HttpResponse.json(memberViews(p.id, email))
    }),
  ),
  http.patch(
    u('/projects/:project_id/members/:member_id'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const { role } = (await request.json()) as { role: 'owner' | 'editor' | 'viewer' }
      const members = membersOf(p.id)
      const m = members.find((x) => memberId(x.email) === params.member_id)
      if (!m) return fail(404, 'That person is not a member of this project.')
      if (m.role === 'owner' && role !== 'owner' && members.filter((x) => x.role === 'owner').length === 1)
        return fail(409, 'A project needs at least one Owner. Make someone else an Owner first.')
      m.role = role
      save()
      return HttpResponse.json(memberViews(p.id, email))
    }),
  ),
  http.delete(
    u('/projects/:project_id/members/:member_id'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const members = membersOf(p.id)
      const i = members.findIndex((x) => memberId(x.email) === params.member_id)
      if (i < 0) return fail(404, 'That person is not a member of this project.')
      if (members[i].role === 'owner' && members.filter((x) => x.role === 'owner').length === 1)
        return fail(409, members[i].email === email
          ? 'You are the only Owner. Make someone else an Owner before you leave.'
          : 'A project needs at least one Owner. Make someone else an Owner before removing this one.')
      members.splice(i, 1)
      save()
      return new HttpResponse(null, { status: 204 })
    }),
  ),

  http.post(
    u('/projects/:project_id/inputs'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      // The server refuses to send anything to the AI provider without current consent.
      if (getDb().consent[email]?.version !== AI_SECTION_VERSION)
        return fail(403, 'Agree to AI processing before submitting requirements.', 'consent_required')
      const { text } = (await request.json()) as { text: string }
      if (!text?.trim()) return fail(422, 'Paste or type at least one requirement.')
      const pages = Math.ceil(text.length / 3000)
      if (text.length > 300000)
        return fail(413, `Input is ${text.length.toLocaleString()} characters (${pages} pages); the maximum allowed is 100 pages (300,000 characters).`)
      const currentDocPages = (getDb().documents?.[p.id] ?? []).reduce((s, d) => s + d.page_count, 0)
      if (currentDocPages + pages > 100)
        return fail(413, `This input counts as ${pages} pages, which exceeds the remaining project capacity (${100 - currentDocPages} pages available out of 100).`)
      const job = createJob(p.id, 'extraction', { payload: text })
      touch(p.id, { clearConfirmation: true })
      save()
      return HttpResponse.json(publicJob(job), { status: 202 })
    }),
  ),

  http.get(
    u('/projects/:project_id/documents'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const docs = getDb().documents?.[p.id] ?? []
      for (const d of docs) {
        if (d.status === 'processing' || d.status === 'uploaded') {
          const job = getDb().jobs.find((j) => j.id === d.job_id)
          if (job) advance(job, { fast: true })
        }
      }
      return HttpResponse.json(getDb().documents?.[p.id] ?? [])
    }),
  ),

  // Document text preview: the text goes to the input box; nothing is stored and no AI runs.
  http.post(
    u('/projects/:project_id/documents/extract-text'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      // jsdom/undici can stall reading multipart bodies; the x-filename header carries the name regardless.
      const timeout = <T,>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms))
      const form = await Promise.race([request.formData().catch(() => null), timeout(100, null)])
      const file = (form?.get('file') as File | null) ?? null
      const header = request.headers.get('x-filename')
      const name = header ? decodeURIComponent(header) : file?.name || ''
      if (!name && !file) return fail(422, "No file was uploaded. Send a PDF or DOCX in the 'file' form field.")
      const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
      if (ext !== '.pdf' && ext !== '.docx')
        return fail(415, 'Unsupported file type. Supported file types are PDF (.pdf) and DOCX (.docx).')
      if ((file?.size ?? 0) > 10 * 1024 * 1024) return fail(413, 'The file is larger than 10 MB.')
      if (/empty/i.test(name)) return fail(422, 'This PDF has no extractable text. Scanned/image-only PDFs are not supported.')
      const raw = file ? await Promise.race([file.text().catch(() => ''), timeout(100, '')]) : ''
      const text = /FR|shall|want/.test(raw) ? raw : /srs|test/i.test(name) ? TEST_SRS_PDF_TEXT : SAMPLE_REQUIREMENTS
      return HttpResponse.json({ filename: name, text, page_count: Math.max(1, Math.ceil(text.length / 3000)), warning: null })
    }),
  ),

  // Live meeting capture: each audio chunk becomes the next line of a scripted client meeting.
  http.post(
    u('/projects/:project_id/transcribe'),
    authed(async ({ email, params }) => {
      if (!ownedProject(email, params.project_id)) return notFound()
      if (getDb().consent[email]?.version !== AI_SECTION_VERSION)
        return fail(403, 'Agree to AI processing before using live transcription.', 'consent_required')
      const text = MOCK_MEETING_LINES[mockMeetingIndex++ % MOCK_MEETING_LINES.length]
      return HttpResponse.json({ text })
    }),
  ),

  http.post(
    u('/projects/:project_id/documents'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      if (getDb().consent[email]?.version !== AI_SECTION_VERSION)
        return fail(403, 'Agree to AI processing before submitting requirements.', 'consent_required')

      const headerName = request.headers.get('x-filename')
      const headerSize = Number(request.headers.get('x-filesize') ?? '1000')

      let name = headerName ? decodeURIComponent(headerName) : 'document'
      let size = headerSize
      let file: File | null = null
      let extractedPayload = ''

      try {
        const formData = await Promise.race([
          request.formData(),
          new Promise<null>((r) => setTimeout(() => r(null), 100)),
        ])
        if (formData) {
          file = (formData.get('file') as File) || null
          if (file) {
            // The multipart part can lose its name (jsdom/undici turns it into "blob"), so the x-filename header wins.
            if (!headerName) name = (formData.get('filename') as string) || file.name || name
            size = file.size || size
            const text = await Promise.race([
              file.text(),
              new Promise<string>((r) => setTimeout(() => r(''), 100)),
            ])
            if (text && (text.includes('FR') || text.includes('shall') || text.includes('want'))) {
              extractedPayload = text
            }
          }
        }
      } catch {}

      if (!extractedPayload) {
        if (name.toLowerCase().includes('empty')) {
          extractedPayload = ''
        } else if (name.toLowerCase().includes('srs') || name.toLowerCase().includes('test')) {
          extractedPayload = TEST_SRS_PDF_TEXT
        } else {
          extractedPayload = `${SAMPLE_REQUIREMENTS}\n\n${SAMPLE_USER_STORIES}`
        }
      }

      const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
      if (ext !== '.pdf' && ext !== '.docx')
        return fail(415, 'Unsupported file type. Supported file types are PDF (.pdf) and DOCX (.docx).')

      const MAX_BYTES = 10 * 1024 * 1024
      if (size > MAX_BYTES)
        return fail(
          413,
          `File size is ${(size / (1024 * 1024)).toFixed(2)} MB (${size.toLocaleString()} bytes); the maximum allowed size is 10 MB (10 × 1,048,576 bytes).`,
        )

      const existingDocs = getDb().documents?.[p.id] ?? []
      if (existingDocs.length >= 15)
        return fail(400, 'A project can contain at most 15 documents.')

      let pageCount = Math.max(1, Math.min(100, Math.ceil(size / 3000)))
      if (ext === '.pdf' && file) {
        try {
          const buffer = await file.arrayBuffer()
          const binStr = new TextDecoder('latin1').decode(buffer)
          const matches = binStr.match(/\/Type\s*\/Page\b/g)
          if (matches && matches.length > 0) {
            pageCount = Math.min(100, matches.length)
          } else if (name.toLowerCase().includes('srs') || name.toLowerCase().includes('test')) {
            pageCount = 2
          }
        } catch {
          if (name.toLowerCase().includes('srs') || name.toLowerCase().includes('test')) {
            pageCount = 2
          }
        }
      } else if (name.toLowerCase().includes('srs') || name.toLowerCase().includes('test')) {
        pageCount = ext === '.docx' ? 1 : 2
      }
      const totalPages = existingDocs.reduce((sum, d) => sum + d.page_count, 0)
      if (totalPages + pageCount > 100)
        return fail(
          413,
          `This document has ${pageCount} pages, which exceeds the remaining project limit of ${100 - totalPages} pages (100 pages maximum).`,
        )

      const docId = uid('doc')
      const job = createJob(p.id, 'extraction', { payload: extractedPayload })
      const doc = {
        id: docId,
        project_id: p.id,
        filename: name,
        storage_path: `${p.id}/${docId}/${name}`,
        content_type:
          file?.type ||
          (ext === '.pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
        size_bytes: size,
        page_count: pageCount,
        status: 'processing' as const,
        warning: null,
        skipped_pages: [],
        job_id: job.id,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }

      getDb().documents = getDb().documents ?? {}
      getDb().documents[p.id] = [doc, ...existingDocs]

      touch(p.id, { clearConfirmation: true })
      save()
      return HttpResponse.json({ document: doc, job: publicJob(job) }, { status: 202 })
    }),
  ),

  http.delete(
    u('/projects/:project_id/documents/:document_id'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const docId = String(params.document_id)
      const docs = getDb().documents?.[p.id] ?? []
      const doc = docs.find((d) => d.id === docId)
      if (!doc) return fail(404, 'Document not found.')
      getDb().documents[p.id] = docs.filter((d) => d.id !== docId)
      touch(p.id, { clearConfirmation: true })
      save()
      return HttpResponse.json({ deleted: true, id: docId })
    }),
  ),


  http.get(
    u('/projects/:project_id/statements'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      return p ? HttpResponse.json(getDb().statements[p.id] ?? []) : notFound()
    }),
  ),

  /* ---------- requirement editing (requirements-first workflow) ---------- */
  http.post(
    u('/projects/:project_id/statements'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const { text, label } = (await request.json()) as { text?: string; label?: string | null }
      if (!text?.trim()) return fail(422, 'Requirement text can’t be empty.')
      const db = getDb()
      const n = db.nextStatement[p.id] ?? (db.statements[p.id]?.length ?? 0) + 1
      db.nextStatement[p.id] = n + 1
      const st = { id: uid('st'), ref: `R-${String(n).padStart(3, '0')}`, text: text.trim(), label: label ?? null, source: { document: 'added by you', page: null, paragraph: null }, revision: 1 }
      db.statements[p.id] = [...(db.statements[p.id] ?? []), st]
      db.flags[p.id] = [...(db.flags[p.id] ?? []), ...detectFlags([st], db.statements[p.id], uid)]
      resetModel(p.id)
      save()
      return HttpResponse.json(st, { status: 201 })
    }),
  ),
  http.patch(
    u('/projects/:project_id/statements/:statement_id'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      const st = p && (getDb().statements[p.id] ?? []).find((s) => s.id === params.statement_id)
      if (!p || !st) return notFound()
      const { text, label, base_revision } = (await request.json()) as { text?: string; label?: string | null; base_revision?: number }
      if (text !== undefined && !text.trim()) return fail(422, 'Requirement text can’t be empty.')
      // --- Raj: edit conflict check: same 409 as the API when the stored revision is newer ---
      const stored = st.revision ?? 1
      if (base_revision !== undefined && base_revision !== stored) {
        const last = getDb().lastSaved?.[st.id]
        const who = last ? last.by.split('@')[0].replace(/^./, (c) => c.toUpperCase()) : 'Someone else'
        return HttpResponse.json(
          {
            detail: `${who} saved revision ${stored} while you were editing revision ${base_revision}. Nothing was overwritten.`,
            code: 'edit_conflict', changed_by: who, changed_at: last?.at ?? null, base_revision, current: st,
          },
          { status: 409 },
        )
      }
      ;(getDb().lastSaved ??= {})[st.id] = { by: email, at: new Date().toISOString() }
      // --- end Raj: edit conflict check ---
      if (text !== undefined) {
        st.text = text.trim()
        const db = getDb()
        db.flags[p.id] = [...(db.flags[p.id] ?? []).filter((f) => f.statement_id !== st.id || f.status === 'resolved'), ...detectFlags([st], db.statements[p.id], uid)]
      }
      if (label) st.label = label
      st.revision = (st.revision ?? 1) + 1 // every save counts up, like the API
      if (text !== undefined) markOutOfDate(p.id) // the project's diagrams no longer match
      resetModel(p.id)
      save()
      return HttpResponse.json(st)
    }),
  ),
  http.delete(
    u('/projects/:project_id/statements/:statement_id'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      const db = getDb()
      if (!p || !(db.statements[p.id] ?? []).some((s) => s.id === params.statement_id)) return notFound()
      db.statements[p.id] = db.statements[p.id].filter((s) => s.id !== params.statement_id)
      db.flags[p.id] = (db.flags[p.id] ?? []).filter((f) => f.statement_id !== params.statement_id && f.related_statement_id !== params.statement_id)
      markOutOfDate(p.id) // the project's diagrams no longer match
      resetModel(p.id)
      save()
      return new HttpResponse(null, { status: 204 })
    }),
  ),
  http.get(
    u('/projects/:project_id/items'),
    authed(({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const url = new URL(request.url)
      const category = url.searchParams.get('category')
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1))
      const pageSize = Math.min(200, Number(url.searchParams.get('page_size') ?? 200))
      const all = getDb().items[p.id] ?? []
      const counts: Record<string, number> = {}
      all.forEach((i) => (counts[i.category] = (counts[i.category] ?? 0) + 1))
      const filtered = category ? all.filter((i) => i.category === category) : all
      return HttpResponse.json({
        items: filtered.slice((page - 1) * pageSize, page * pageSize),
        total: filtered.length,
        page,
        page_size: pageSize,
        counts,
      })
    }),
  ),
  http.patch(
    u('/projects/:project_id/items/:item_id'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const item = (getDb().items[p.id] ?? []).find((i) => i.id === params.item_id)
      if (!item) return notFound()
      const body = (await request.json()) as { name?: string; description?: string | null }
      if (body.name !== undefined && !body.name.trim()) return fail(422, 'Name cannot be empty.')
      if (body.name !== undefined) item.name = body.name.trim()
      if (body.description !== undefined) item.description = body.description
      if (item.origin === 'system-extracted') item.origin = 'user-edited' // an edited item is no longer marked as extracted
      item.revision = (item.revision ?? 1) + 1
      touch(p.id) // requirements-first: an item fix only makes diagrams stale
      save()
      return HttpResponse.json(item)
    }),
  ),
  http.post(
    u('/projects/:project_id/confirmation'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      if (!(getDb().statements[p.id]?.length)) return fail(409, 'Add some requirements first.')
      p.confirmed_at = new Date().toISOString()
      save()
      return HttpResponse.json(projectView(p), { status: 201 })
    }),
  ),

  http.post(
    u('/projects/:project_id/generations'),
    authed(async ({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      // Enforced on the server, not only by the disabled button.
      if (!p.confirmed_at) return fail(409, 'Confirm the requirements before generating.', 'not_confirmed')
      const { diagram_types } = (await request.json()) as { diagram_types: string[] }
      if (diagram_types.some((t) => t !== 'use_case'))
        return fail(422, 'Only the Use Case diagram is available in this version.')
      const job = createJob(p.id, 'generation', { diagram_types: ['use_case'] })
      return HttpResponse.json(publicJob(job), { status: 202 })
    }),
  ),
  http.get(
    u('/jobs/:job_id'),
    authed(({ email, params }) => {
      const job = getDb().jobs.find((j) => j.id === params.job_id)
      if (!job || !ownedProject(email, job.project_id)) return notFound()
      return HttpResponse.json(publicJob(advance(job)))
    }),
  ),

  http.get(
    u('/projects/:project_id/diagrams'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      return HttpResponse.json(
        getDb()
          .diagrams.filter((d) => d.project_id === p.id)
          .map(diagramView)
          .reverse(),
      )
    }),
  ),
  http.get(
    u('/diagrams/:diagram_id'),
    authed(({ email, params }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      return HttpResponse.json(diagramView(d))
    }),
  ),
  http.post(
    u('/diagrams/:diagram_id/revisions'),
    authed(async ({ email, params, request }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      const { instruction } = (await request.json()) as { instruction?: string }
      const text = (instruction ?? '').trim()
      if (!text) return fail(422, 'Describe the change you want.')
      if (text.length > 500) return fail(422, 'Keep the change under 500 characters.')
      if (DRAWN_FROM[d.type]) return fail(422, 'Editing is not available for this diagram type.')
      if (!d.model) return fail(422, 'This diagram was made before editing was available. Generate it again, then edit.')
      await delay(import.meta.env.MODE === 'test' ? 0 : 900) // an LLM edit takes a moment
      const result = applyInstruction(d.model, text)
      if (!result.ok) return fail(422, result.detail)
      const row: DiagramRow = {
        ...d,
        id: uid('dg'),
        created_at: new Date().toISOString(),
        parent_id: d.id,
        revision: (d.revision ?? 1) + 1,
        instruction: text,
        model: result.model,
        svg: renderUseCase(result.model),
        style: undefined, // #38: inherits the look from the version it came from
      }
      getDb().diagrams.push(row)
      touch(d.project_id)
      save()
      return HttpResponse.json(diagramView(row), { status: 201 })
    }),
  ),
  http.get(
    u('/diagrams/:diagram_id/layout'),
    authed(({ email, params }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      if (DRAWN_FROM[d.type])
        return fail(422, `Arranging is not available for ${typeLabel[d.type].toLowerCase()} diagrams. Change it in ${DRAWN_FROM[d.type]!.stage}.`)
      return HttpResponse.json(layoutView(d))
    }),
  ),
  http.post(
    u('/diagrams/:diagram_id/layout'),
    authed(async ({ email, params, request }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      const { positions } = (await request.json()) as { positions?: Record<string, { x?: unknown; y?: unknown }> }
      if (!positions || typeof positions !== 'object') return fail(422, 'Send the moved positions.')
      const known = new Set(layoutView(d).elements.map((e) => e.id))
      const unknown = Object.keys(positions).filter((id) => !known.has(id)).sort()
      if (unknown.length) return fail(422, `Not an element of this diagram: ${unknown.join(', ')}`)
      const moved = Object.entries(positions)
      if (!moved.every(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return fail(422, 'Positions must be numbers.')
      const row: DiagramRow = {
        ...d,
        id: uid('dg'),
        created_at: new Date().toISOString(),
        parent_id: d.id,
        revision: (d.revision ?? 1) + 1,
        instruction: `Moved ${moved.length} element(s)`,
        layout: { ...d.layout, ...Object.fromEntries(moved.map(([id, p]) => [id, [p.x as number, p.y as number]])) },
      }
      getDb().diagrams.push(row)
      touch(d.project_id)
      save()
      return HttpResponse.json(diagramView(row), { status: 201 })
    }),
  ),
  http.get(
    u('/diagrams/:diagram_id/export'),
    authed(async ({ email, params, request }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      const format = new URL(request.url).searchParams.get('format')?.toLowerCase()
      const svg = styledSvg(d, styleFor(d)) // pictures get the saved look (#38)
      if (format === 'svg') return new HttpResponse(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
      if (format === 'pdf') return new HttpResponse(await svgToPdf(svg), { headers: { 'Content-Type': 'application/pdf' } })
      if (format === 'png') return png(await svgToPng(svg))
      if (format === 'source' && d.source) return new HttpResponse(d.source, { headers: { 'Content-Type': 'text/x-plantuml; charset=utf-8' } })
      if (format === 'source') {
        if (!d.model) return fail(409, 'This diagram has no stored diagram source. Regenerate the diagram before exporting SOURCE.')
        return new HttpResponse(useCaseSource(d.model), { headers: { 'Content-Type': 'text/x-plantuml; charset=utf-8' } })
      }
      return fail(422, 'Unsupported export format. Choose one of: PNG, SVG, PDF, SOURCE.')
    }),
  ),
  http.get(
    u('/projects/:project_id/diagrams/export'),
    authed(({ email, params, request }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const rows = getDb().diagrams.filter((d) => d.project_id === p.id)
      if (!rows.length) return fail(404, 'This project has no diagrams yet. Generate one first.')
      const versions = new URL(request.url).searchParams.get('versions') ?? 'all'
      if (versions !== 'all' && versions !== 'latest') return fail(422, "versions must be 'all' or 'latest'.")
      const names = versions === 'latest' ? latestOnly(zipLayout(rows)) : zipLayout(rows)
      const files: { name: string; data: string }[] = []
      const index = [`${p.name} - diagrams exported from SDDG (mock mode: SVG and source only; the real API adds PNG and PDF)`, '']
      for (const d of rows.filter((r) => r.id in names).sort((a, b) => names[a.id].localeCompare(names[b.id]))) {
        index.push(`${names[d.id]}  ${d.title}${d.instruction ? `  (edit: ${d.instruction})` : ''}`)
        files.push({ name: zipPath(names[d.id], 'svg'), data: styledSvg(d, styleFor(d)) })
        if (d.model) files.push({ name: zipPath(names[d.id], 'puml'), data: useCaseSource(d.model) })
      }
      const readme = versions === 'all' ? [{ name: 'README.txt', data: index.join('\n') + '\n' }] : []
      return new HttpResponse(makeZip([...readme, ...files]), {
        headers: { 'Content-Type': 'application/zip' },
      })
    }),
  ),
  // Same shape as the API's core/reporting.coverage: only the latest version of each diagram represents a requirement.
  http.get(
    u('/projects/:project_id/coverage'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const db = getDb()
      const names = zipLayout(db.diagrams.filter((d) => d.project_id === p.id))
      const items = db.items[p.id] ?? []
      // The mock stores no statement ids on a diagram: they are those of the items it draws.
      const latest = Object.keys(latestOnly(names)).map((id) => {
        const d = db.diagrams.find((x) => x.id === id)!
        const drawn = new Set([...(d.model?.actors ?? []), ...(d.model?.cases ?? [])].map((e) => e.id))
        const statementIds = new Set(d.statement_ids ?? items.filter((i) => drawn.has(i.id)).flatMap((i) => i.statement_ids))
        return { view: { id, type: d.type, title: d.title, version: Number(names[id].split('/v')[1]) }, statementIds }
      })
      const flags = [...(db.tests.flags as Pick<Flag, 'statement_id' | 'type' | 'status'>[]), ...(db.flags[p.id] ?? [])].filter((f) => f.status === 'open')
      const rows = (db.statements[p.id] ?? []).map((s) => ({
        id: s.id,
        ref: s.ref,
        text: s.text,
        label: s.label ?? null,
        source: s.source.document,
        diagrams: latest.filter((d) => d.statementIds.has(s.id)).map((d) => d.view),
        open_flags: [...new Set(flags.filter((f) => f.statement_id === s.id).map((f) => f.type))],
        tests: null,
      }))
      const missing = rows.filter((r) => !r.diagrams.length).map((r) => r.ref)
      return HttpResponse.json({
        total: rows.length,
        with_diagrams: rows.length - missing.length,
        not_represented: missing.length,
        not_represented_refs: missing,
        with_open_flags: rows.filter((r) => r.open_flags.length).length,
        with_tests: null,
        rows,
      })
    }),
  ),
  // A short page of the same kind as the API's core/reporting.report_html (same title and CSP), not its full content.
  http.get(
    u('/projects/:project_id/report.html'),
    authed(({ email, params }) => {
      const p = ownedProject(email, params.project_id)
      if (!p) return notFound()
      const e = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      const rows = (getDb().statements[p.id] ?? []).map((s) => `<li><b>${e(s.ref)}</b> ${e(s.text)}</li>`).join('')
      return new HttpResponse(
        `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${e(p.name)} – Software Requirements Specification</title></head><body><p>Software Requirements Specification</p><h1>${e(p.name)}</h1><h2>3 Specific requirements</h2><ul>${rows}</ul></body></html>`,
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      )
    }),
  ),

  /* ---------- visual customisation (#38) ---------- */

  http.get(
    u('/diagrams/:diagram_id/style'),
    authed(({ email, params }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      return HttpResponse.json(styleFor(d))
    }),
  ),
  http.put(
    u('/diagrams/:diagram_id/style'),
    authed(async ({ email, params, request }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      const style = await readStyle(request)
      if (typeof style === 'string') return fail(422, style)
      d.style = style // drawing only: the model, and so the diagram's structure, is untouched
      save()
      return HttpResponse.json(style)
    }),
  ),
  http.post(
    u('/diagrams/:diagram_id/preview'),
    authed(async ({ email, params, request }) => {
      const d = getDb().diagrams.find((x) => x.id === params.diagram_id)
      if (!d || !ownedProject(email, d.project_id)) return notFound()
      const style = await readStyle(request)
      if (typeof style === 'string') return fail(422, style)
      return png(await svgToPng(styledSvg(d, style)))
    }),
  ),
]

const png = (blob: Blob) => new HttpResponse(blob, { headers: { 'Content-Type': 'image/png' } })

/** The request's style with only the known fields, or the first problem with it in plain language. */
async function readStyle(request: Request): Promise<DiagramStyle | string> {
  const body = (await request.json().catch(() => null)) as Partial<DiagramStyle> | null
  if (!body) return 'Send a style.'
  const style: DiagramStyle = {
    preset: body.preset ?? null,
    background: body.background ?? '',
    fill: body.fill ?? '',
    text: body.text ?? '',
    line: body.line ?? '',
    direction: body.direction ?? 'auto',
    font_size: body.font_size ?? NaN,
  }
  return styleProblems(style)[0] ?? style
}

/** Redraws from the model with the style; diagrams from before editing have no model and keep their stored drawing. */
export const styledSvg = (d: DiagramRow, style: DiagramStyle) => (d.model ? renderUseCase(d.model, style) : d.svg)


/** Same naming as the API's zip_layout: '<title>/v<n>'. Every diagram with the same title (regenerations and edits)
 *  is a version of one diagram, numbered by creation time. */
function zipLayout(rows: DiagramRow[]) {
  const groups = new Map<string, DiagramRow[]>()
  for (const r of rows) groups.set(slugify(r.title), [...(groups.get(slugify(r.title)) ?? []), r])
  const names: Record<string, string> = {}
  for (const [folder, versions] of groups) {
    versions.sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach((r, i) => (names[r.id] = `${folder}/v${i + 1}`))
  }
  return names
}

/** Same as the API's zip_path: 'title/v2' -> 'title/v2/title-v2.svg'; 'title' (latest only) -> 'title.svg'. */
function zipPath(name: string, extension: string) {
  return name.includes('/') ? `${name}/${name.replace('/', '-')}.${extension}` : `${name}.${extension}`
}

/** Same as the API's latest_only: the newest version of each diagram, without the version folder. */
function latestOnly(names: Record<string, string>) {
  const newest = new Map<string, [string, number]>()
  for (const [id, name] of Object.entries(names)) {
    const [folder, version] = name.split('/v')
    if (!newest.has(folder) || Number(version) > newest.get(folder)![1]) newest.set(folder, [id, Number(version)])
  }
  return Object.fromEntries([...newest].map(([folder, [id]]) => [id, folder]))
}

/** Draws the SVG on a canvas at `scale` (capped so the longest side stays within 8,000 px, like the real export). */
async function rasterise(svg: string, scale: number) {
  const img = new Image()
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  await new Promise((res, rej) => {
    img.onload = res
    img.onerror = rej
    img.src = url
  })
  const s = Math.min(scale, 8000 / Math.max(img.width, img.height))
  const canvas = Object.assign(document.createElement('canvas'), {
    width: Math.round(img.width * s),
    height: Math.round(img.height * s),
  })
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff' // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  URL.revokeObjectURL(url)
  return { canvas, width: img.width, height: img.height }
}

/** Stand-in for the backend's PNG export: 2x scale, longest side capped at 8,000 px. */
async function svgToPng(svg: string): Promise<Blob> {
  const { canvas } = await rasterise(svg, 2)
  return new Promise((res) => canvas.toBlob((b) => res(b!), 'image/png'))
}

/** Stand-in for Kroki's PDF output: a one-page PDF the size of the diagram, holding a 2x JPEG of it. */
async function svgToPdf(svg: string): Promise<Blob> {
  const { canvas, width, height } = await rasterise(svg, 2)
  const jpeg = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.95))
  const bytes = new Uint8Array(await jpeg.arrayBuffer())
  // The image is drawn at the diagram's own size; its pixel size is the 2x canvas.
  return jpegToPdf(bytes, canvas.width, canvas.height, width, height)
}

/* ---------- requirement flags (issue #34): advisory, never block anything ---------- */

/** Review flags (mocks/flags.ts) and the Tests feature's untestable questions (mocks/testing.ts), as the API lists them. */
function flagViews(pid: string): Flag[] {
  const byId = new Map((getDb().statements[pid] ?? []).map((s) => [s.id, s]))
  const review = (getDb().flags[pid] ?? [])
    .filter((f) => byId.has(f.statement_id))
    .map((f) => ({
      ...f,
      suggestion: f.suggestion ?? '',
      statement_ref: byId.get(f.statement_id)!.ref,
      statement_text: byId.get(f.statement_id)!.text,
      has_suggestion: !!f.suggestion,
    }))
  const tests = testFlagViews(pid)
    .filter((f) => byId.has(f.statement_id))
    .map((f) => ({ ...f, statement_text: byId.get(f.statement_id)!.text }))
  return [...review, ...tests]
}

function flagHandlers() {
  return [
    http.get(
      u('/projects/:project_id/flags'),
      authed(({ email, params, request }) => {
        const p = ownedProject(email, params.project_id)
        if (!p) return notFound()
        const status = new URL(request.url).searchParams.get('status')
        return HttpResponse.json(flagViews(p.id).filter((f) => !status || f.status === status))
      }),
    ),
    http.get(
      u('/projects/:project_id/flags/summary'),
      authed(({ email, params }) => {
        const p = ownedProject(email, params.project_id)
        if (!p) return notFound()
        const out = new Map<string, { statement_id: string; statement_ref: string; total: number; open: number; types: string[] }>()
        for (const f of flagViews(p.id)) {
          const s = out.get(f.statement_id) ?? { statement_id: f.statement_id, statement_ref: f.statement_ref, total: 0, open: 0, types: [] }
          s.total++
          if (f.status === 'open') s.open++
          if (!s.types.includes(f.type)) s.types.push(f.type)
          out.set(f.statement_id, s)
        }
        return HttpResponse.json([...out.values()])
      }),
    ),
    http.post(
      u('/projects/:project_id/flags/:flag_id/:action'),
      authed(async ({ email, params, request }) => {
        const p = ownedProject(email, params.project_id)
        if (!p) return notFound()
        const review = (getDb().flags[p.id] ?? []).find((f) => f.id === params.flag_id)
        const test = review ? undefined : findTestFlag(p.id, String(params.flag_id))
        const flag = review ?? test
        if (!flag) return notFound()
        const resolve = (by = email) => Object.assign(flag, { status: 'resolved', resolved_by: by, resolved_at: new Date().toISOString() })
        switch (params.action) {
          case 'answer': {
            const { answer } = (await request.json()) as { answer?: string }
            const a = (answer ?? '').trim()
            if (!a) return fail(422, test ? 'Write an answer first.' : 'Answers must be 1–1000 characters.')
            if (a.length > 1000) return fail(422, 'Answers must be 1–1000 characters.')
            flag.answer = a
            if (test?.template) {
              // An untestable question's answer fills its rewrite template (the Tests feature shows it).
              test.suggested_fix = test.template.replace('{answer}', a)
              resolve()
            } else if (review) {
              // The "AI" rewrites the requirement with the answer; the flag stays open until the rewrite is applied.
              const st = (getDb().statements[p.id] ?? []).find((s) => s.id === flag.statement_id)!
              review.suggestion = `${st.text.replace(/\.$/, '')}: ${a.replace(/\.$/, '')}.`
            } else resolve()
            break
          }
          case 'resolve':
            resolve()
            break
          case 'reopen':
            Object.assign(flag, { status: 'open', resolved_by: null, resolved_at: null })
            break
          case 'apply-fix': {
            const fix = review ? review.suggestion : test?.suggested_fix
            if (!fix) return fail(409, 'No suggestion available.')
            const st = (getDb().statements[p.id] ?? []).find((s) => s.id === flag.statement_id)
            if (st) st.text = fix
            resolve()
            markOutOfDate(p.id) // the project's diagrams no longer match
            resetModel(p.id)
            // The fix also settles the other side of a conflict.
            for (const f of getDb().flags[p.id] ?? [])
              if (f.status === 'open' && f.type === 'conflict' && (f.related_statement_id === flag.statement_id || f.statement_id === flag.related_statement_id))
                Object.assign(f, { status: 'resolved', resolved_by: email, resolved_at: new Date().toISOString() })
            break
          }
          default:
            return notFound()
        }
        save()
        if (test) return HttpResponse.json(testFlagView(test))
        return HttpResponse.json(flagViews(p.id).find((f) => f.id === flag.id))
      }),
    ),
  ]
}
