// 扫描层的视图模型：scan.ts 负责产出，索引层（index-store.ts）负责落盘，两边共用这一份形状。

import type { DomainStatus, RunView } from './status'

export type GitRunner = (args: readonly string[], cwd: string) => Promise<string | null>

export interface DomainSummary {
  status: DomainStatus
  baselineCommit: string | null
  pageCount: number
  changedFiles: string[]
  run: RunView | null
  /** 产物存在但字段面不是 Qoder 官方形状（旧插件或手写目录） */
  nonStandard: boolean
}

export interface RepoSummary {
  path: string
  name: string
  branch: string | null
  gitAvailable: boolean
  languages: string[]
  wiki: DomainSummary
  cards: DomainSummary
  cardModuleCount: number
  cardCount: number
  updatedAt: number | null
  scanAt: number
  scanError: string | null
  pinned: boolean
}
