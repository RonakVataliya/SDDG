/**
 * The Privacy Policy text shown on /privacy and, for the AI section, in the consent dialog.
 * Bump POLICY_VERSION on any change. Bump AI_SECTION_VERSION only when the AI-processing section changes:
 * that is what re-asks every user for consent.
 */
// Must equal the API's AI_POLICY_VERSION (default 2026-11-16): the API refuses any other version when consent is recorded.
export const POLICY_VERSION = '2026-11-16'
export const POLICY_DATE = '2026-11-23'
export const AI_SECTION_VERSION = '2026-11-16'

export type PolicySection = { id: string; heading: string; body: string[] }

export const aiSection: PolicySection = {
  id: 'ai-processing',
  heading: 'How your requirements are processed',
  body: [
    'To extract actors, entities and other modelling information, the text you submit is sent to an external AI service: Groq, or Google Gemini when Groq is busy or unavailable. Nothing is sent until you agree on the consent screen.',
    'To draw a diagram, a text description of the diagram (not your original document) is sent to Kroki, an external rendering service.',
    'We record the date and time you agreed and the version of this section you agreed to. If this section changes, we ask you again before sending anything further.',
  ],
}

export const sections: PolicySection[] = [
  {
    id: 'data',
    heading: 'What we store',
    body: [
      'Your email address, the projects you create, the requirement text you submit, the items extracted from it, and the diagrams generated from them.',
    ],
  },
  aiSection,
  {
    id: 'retention',
    heading: 'Retention and deletion',
    body: [
      'Your projects are kept until you delete them. Requirement text, extracted items, diagrams and test designs are stored encrypted.',
      'Deleting a project removes its requirements, extracted items, diagrams, tests, comments and document records. To remove an uploaded file itself, delete the document on the Requirements page before deleting the project.',
      'To have your account removed, contact the SDDG team.',
    ],
  },
  {
    id: 'contact',
    heading: 'Contact',
    body: ['Questions about this policy go to the SDDG team (IT314 Group 27).'],
  },
]
