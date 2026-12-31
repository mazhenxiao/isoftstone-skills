// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
import { defineCheck } from 'orca/testing'

const emptyRepo = new URL('../test/fixtures/empty-repo', import.meta.url).pathname
const sampleRepo = new URL('../test/fixtures/sample-repo', import.meta.url).pathname

function workspaceResults(id: string, path: string, name: string) {
  return {
    'workspace.readContext': {
      workspaceId: id,
      branch: 'main',
      displayName: name,
      terminals: []
    },
    'workspace.list': {
      workspaces: [
        {
          id,
          kind: 'folder',
          name,
          path,
          branch: 'main',
          hostId: 'local'
        }
      ],
      truncated: false
    }
  }
}

export default defineCheck({
  noWorkspace: {
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces: [], truncated: false }
    }
  },
  missing: {
    results: workspaceResults('ws-empty', emptyRepo, 'empty-repo')
  },
  ready: {
    results: workspaceResults('ws-ready', sampleRepo, 'sample-repo')
  },
  generating: {
    results: workspaceResults('ws-generating', sampleRepo, 'sample-repo'),
    storage: {
      'snapshot:ws-generating': {
        head: null,
        pageHashes: {},
        edited: [],
        lastGeneratedAt: null,
        generating: { terminalId: 'term-check', startedAt: Date.now(), kind: 'full' }
      }
    }
  }
})
