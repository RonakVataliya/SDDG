import type { DiagramType } from '@/api/client'

/** Lecture 24's analysis model: functional, dynamic and object; "extra" are kept but outside the course workflow;
 *  "design" diagrams are drawn from the System design and Object design stages, never generated here. */
export type DiagramGroup = 'functional' | 'dynamic' | 'object' | 'extra' | 'design'
export const GROUPS: { id: DiagramGroup; label: string; shows: string }[] = [
  { id: 'functional', label: 'Functional model', shows: 'What the system does for its actors' },
  { id: 'dynamic', label: 'Dynamic model', shows: 'How the use cases run over time' },
  { id: 'object', label: 'Object model', shows: 'The domain classes and how they relate' },
]

export const DIAGRAM_TYPES: { value: DiagramType; label: string; shows: string; available: boolean; group: DiagramGroup }[] = [
  { value: 'use_case', label: 'Use Case', shows: 'Actors and what they can do in the system', available: true, group: 'functional' },
  { value: 'sequence', label: 'Sequence', shows: 'Who talks to whom, in order', available: true, group: 'dynamic' },
  { value: 'state', label: 'State', shows: 'States of the main object and the events that change them', available: true, group: 'dynamic' },
  { value: 'activity', label: 'Activity', shows: 'Process flow with decisions', available: true, group: 'dynamic' },
  { value: 'class', label: 'Class', shows: 'Entities, their attributes and relationships', available: true, group: 'object' },
  { value: 'dfd', label: 'Data Flow (DFD)', shows: 'Processes, flows, stores and external entities', available: true, group: 'extra' },
  { value: 'component', label: 'Component (from requirements)', shows: 'System parts and their interfaces, read from the requirements', available: true, group: 'extra' },
  { value: 'package', label: 'Package', shows: 'Subsystems by layer, from System design', available: true, group: 'design' },
  { value: 'subsystem_component', label: 'Component', shows: 'Subsystems with the interfaces they provide and require, from Object design', available: true, group: 'design' },
  { value: 'deployment', label: 'Deployment', shows: 'Nodes and the subsystems that run on them, from Object design', available: true, group: 'design' },
]

/** Diagrams drawn from the design: where they are changed, instead of being edited in the viewer. */
export const DRAWN_FROM: Partial<Record<DiagramType, { from: string; to: string; stage: string }>> = {
  package: { from: 'the confirmed subsystem decomposition', to: '../design?tab=decomposition', stage: 'System design' },
  subsystem_component: { from: 'the confirmed subsystems and their services', to: '../object-design', stage: 'Object design' },
  deployment: { from: 'the confirmed deployment nodes', to: '../object-design', stage: 'Object design' },
}

export const typeLabel = Object.fromEntries(DIAGRAM_TYPES.map((t) => [t.value, t.label])) as Record<DiagramType, string>

/** Extraction nodes each diagram needs (mirrors services/ai-extraction/app/graph/node_sets.py DIAGRAM_NODES + hard prerequisites). */
export const NODE_LABEL: Record<string, string> = { actors: 'actors', entities: 'entities', processes: 'processes', dataflows: 'data flows', interactions: 'interactions', relationships: 'relationships' }
export const NEEDS: Record<DiagramType, string[]> = {
  use_case: ['actors', 'processes', 'interactions'],
  dfd: ['actors', 'processes', 'dataflows'],
  class: ['entities', 'relationships'],
  sequence: ['actors', 'entities', 'processes', 'interactions'],
  activity: ['processes'],
  component: ['processes', 'entities', 'relationships'],
  state: ['processes'],
  package: [],
  subsystem_component: [],
  deployment: [],
}
export const ALL_NODES = Object.keys(NODE_LABEL)
