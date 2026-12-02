import createClient, { type Middleware } from 'openapi-fetch'
import { auth } from '@/features/auth/auth'
import { env } from '@/lib/env'
import { serverStatus } from '@/lib/server-status'
import { ApiError, WAKING_STATUSES } from './errors'
import type { components, paths } from './schema'

export type Schemas = components['schemas']
export type Project = Schemas['Project']
export type Member = Schemas['Member']
export type Role = Schemas['Role']
export type Job = Schemas['Job']
export type ExtractedItem = Schemas['ExtractedItem']
export type ItemCategory = Schemas['ItemCategory']
export type RequirementStatement = Schemas['RequirementStatement']
export type StatementConflict = Schemas['StatementConflict']
// Notifications bell, invitations and traceability
export type ServerNotification = Schemas['Notification'] // not "Notification": that is a browser global
export type NotificationList = Schemas['NotificationList']
export type Invitation = Schemas['Invitation']
export type InvitationCreate = Schemas['InvitationCreate']
export type Drift = Schemas['Drift']
export type DriftWarning = Schemas['DriftWarning']
export type NamingIssue = Schemas['NamingIssue']
export type NamingReport = Schemas['NamingReport']
export type Diagram = Schemas['Diagram']
export type DiagramType = Schemas['DiagramType']
export type DiagramLayout = Schemas['DiagramLayout']
export type LayoutElement = Schemas['LayoutElement']
export type LayoutLine = Schemas['LayoutLine']
export type Point = Schemas['Point']
// Tests (Sprint 3, stream 6)
export type Flag = Schemas['Flag']
export type FlagType = Schemas['FlagType']
export type FlagSummary = Schemas['FlagSummary']
export type TestRequirementSummary = Schemas['TestRequirementSummary']
export type TestRequirementList = Schemas['TestRequirementList']
export type TestDesign = Schemas['TestDesign']
export type Criterion = Schemas['Criterion']
export type Condition = Schemas['Condition']
export type ConditionKind = Schemas['ConditionKind']
export type ConditionUpdate = Schemas['ConditionUpdate']
export type EquivalenceClass = Schemas['EquivalenceClass']
export type BoundaryValue = Schemas['BoundaryValue']
export type TestFlow = Schemas['Flow']
export type PerformanceTarget = Schemas['PerformanceTarget']
export type TestCase = Schemas['TestCase']
export type TestCaseCreate = Schemas['TestCaseCreate']
export type TestCaseUpdate = Schemas['TestCaseUpdate']
export type CaseKind = Schemas['CaseKind']
export type CasePriority = Schemas['CasePriority']
export type CaseTechnique = Schemas['CaseTechnique']
export type ResultStatus = Schemas['ResultStatus']
export type RunMode = Schemas['RunMode']
export type TestRun = Schemas['TestRun']
export type TestRunSummary = Schemas['TestRunSummary']
export type TestRunItem = Schemas['TestRunItem']
export type TestResult = Schemas['TestResult']
export type RunSelection = Schemas['RunSelection']
export type ProjectDocument = Schemas['ProjectDocument']
export type DocumentUploadResponse = Schemas['DocumentUploadResponse']

// Stories backlog (3.4)
export type Story = Schemas['Story']
export type StoryCreate = Schemas['StoryCreate']
export type StoryUpdate = Schemas['StoryUpdate']
export type StoryPriority = Schemas['StoryPriority']
export type StoryStatus = Schemas['StoryStatus']
// System Design (Feature 4)
export type DesignKind = Schemas['DesignKind']
export type DesignSection = Schemas['DesignSection']
export type DesignGoals = Schemas['DesignGoals']
export type DesignGoalsDerived = Schemas['DesignGoalsDerived']
export type DesignDecomposition = Schemas['DesignDecomposition']
export type DesignDecompositionDerived = Schemas['DesignDecompositionDerived']
export type ObjectDesign = Schemas['ObjectDesign']
export type ObjectDesignDerived = Schemas['ObjectDesignDerived']
// Use case descriptions (Analysis stage)
export type UseCase = Schemas['UseCase']
export type UseCaseList = Schemas['UseCaseList']
export type FlowKind = Schemas['UseCaseFlowKind']

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    const token = await auth.getAccessToken()
    if (token) request.headers.set('Authorization', `Bearer ${token}`)
    return request
  },
  onResponse({ response }) {
    serverStatus.setWaking(WAKING_STATUSES.has(response.status))
    // An expired or revoked token is rejected by the API; send the user back to login.
    if (response.status === 401) void auth.handleUnauthorized()
    return response
  },
  onError({ error }) {
    serverStatus.setWaking(true)
    return error instanceof Error ? error : new TypeError('Network error')
  },
}

// fetch is looked up per call (not captured at import) so MSW can intercept it in tests.
export const api = createClient<paths>({ baseUrl: env.apiUrl, fetch: (request) => globalThis.fetch(request) })
api.use(authMiddleware)

/** Turns openapi-fetch's { data, error, response } into data-or-throw, which TanStack Query expects. */
export async function unwrap<T>(
  promise: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await promise
  if (response.ok) return data as T
  const body = (error ?? {}) as { detail?: unknown; code?: string }
  const detail = typeof body.detail === 'string' ? body.detail : defaultMessage(response.status)
  throw new ApiError(response.status, detail, body.code, error)
}

function defaultMessage(status: number) {
  if (status === 404) return 'Not found, or you do not have access to it.'
  if (status === 401) return 'Your session has ended. Log in again.'
  if (WAKING_STATUSES.has(status)) return 'The server is starting.'
  return `Request failed (${status}).`
}
export type Me = Schemas['Me']
export type AdminUser = Schemas['AdminUser']
export type AdminUserPage = Schemas['AdminUserPage']
export type AdminUsage = Schemas['AdminUsage']
export type AdminSettings = Schemas['AdminSettings']
export type AdminError = Schemas['AdminError']
export type AdminErrorType = Schemas['AdminErrorType']
export type AdminErrorSeverity = Schemas['AdminErrorSeverity']
export type AdminErrorPage = Schemas['AdminErrorPage']
export type ActivityEvent = Schemas['ActivityEvent']
export type ActivityPage = Schemas['ActivityPage']
