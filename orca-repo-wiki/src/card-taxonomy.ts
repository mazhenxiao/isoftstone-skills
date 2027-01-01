// 卡片类别与关系类型：面板与 worker 共用的纯数据表，必须留在无依赖模块里。
// repowiki-cards.ts 引 node:fs，插件 frame 里加载不了，面板侧只能引到这个模块。

export type RelationKind = 'depends_on' | 'related_to' | 'version_of' | 'similar_to'

export const RELATION_KINDS: RelationKind[] = ['depends_on', 'related_to', 'version_of', 'similar_to']

/** 卡片类别 → 中文显示文件名（Qoder UTe 表） */
export const CARD_CATEGORY_NAMES: Record<string, string> = {
  overview: '概述',
  architecture_design: '架构设计',
  tech_stack: '技术栈',
  coding_conventions: '编码规范',
  unique_setup_and_commands: '特殊配置与命令'
}
