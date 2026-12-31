// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

export type WikiStatus = 'missing' | 'ready' | 'stale' | 'generating'

export interface WikiPageMeta {
  /** Path relative to the language directory, e.g. "content/architecture.md". */
  path: string
  title: string
  edited: boolean
  bytes: number
  modifiedAt: number
}

export interface WikiGenerating {
  terminalId: string
  startedAt: number
  kind: 'full' | 'stale'
  /** When the submit key was sent to the agent terminal. */
  submittedAt?: number | null
  /** When the agent was first observed running the prompt. */
  workingAt?: number | null
}

export interface WikiState {
  workspace: { id: string; name: string; branch: string | null; path: string } | null
  status: WikiStatus
  language: string
  languages: string[]
  template: string | null
  pages: WikiPageMeta[]
  changedFiles: string[]
  head: string | null
  generating: WikiGenerating | null
  lastGeneratedAt: number | null
}

export interface WikiPageContent {
  path: string
  title: string
  content: string
  edited: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'wiki.state': { output: WikiState }
    'wiki.refresh': { output: WikiState }
    'wiki.page': { input: { path: string }; output: WikiPageContent }
    'wiki.generate': {
      input: { kind?: 'full' | 'stale' } | undefined
      output: { terminalId: string | null; state: WikiState }
    }
    'wiki.openPage': { input: { path: string }; output: { opened: boolean } }
  }
  interface PluginPanelEvents {
    'wiki.state': WikiState
  }
}
