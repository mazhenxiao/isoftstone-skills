// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
// 场景只用文件层夹具 + 可复现的落盘状态：stale 依赖宿主 git 工作区是否干净，不适合在这里断言，
// 由 src/panel.test.tsx 的组件用例覆盖。
import { defineCheck } from 'orca/testing'

const emptyRepo = new URL('../test/fixtures/empty-repo', import.meta.url).pathname
const sampleRepo = new URL('../test/fixtures/sample-repo', import.meta.url).pathname
const unreadableRepo = new URL('../test/fixtures/unreadable-repo', import.meta.url).pathname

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

// 运行态注册表的键是 `path#branch#lang#domain`；这里手搓一片，模拟"上次生成失败留下的记录"
function runBlob(path: string) {
  const key = `${path.replace(/\/+$/, '')}#main#zh`
  const startedAt = Date.now() - 60_000
  return JSON.stringify({
    [`${key}#wiki`]: {
      state: 'failed',
      operation: 'generate',
      domain: 'wiki',
      stage: null,
      done: 2,
      total: 5,
      percent: 40,
      errorCode: 'creditsInsufficient',
      retriable: true,
      startedAt,
      message: null,
      pid: null
    },
    [`${key}#cards`]: {
      state: 'interrupted',
      operation: 'generate',
      domain: 'cards',
      stage: null,
      done: 1,
      total: 4,
      percent: 25,
      errorCode: null,
      retriable: true,
      startedAt,
      message: null,
      pid: null
    }
  })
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
  },
  failedRun: {
    results: workspaceResults('ws-failed', sampleRepo, 'sample-repo'),
    storage: { runs: { parts: 1, text: runBlob(sampleRepo) } }
  },
  unreadable: {
    results: workspaceResults('ws-unreadable', unreadableRepo, 'unreadable-repo')
  }
})
