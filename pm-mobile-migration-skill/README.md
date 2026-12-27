# pm-mobile-migration

pm-mobile-migration 插件，包含 skill：`pm-mobile-migration`（调用名 `pm-mobile-migration:pm-mobile-migration`）。

PM3.0 PC 端页面迁移到移动端 H5 的强制工作流：先盘点组件、梳理审批流配置表与字段映射清单，再按真实组件签名生成代码。

## 安装

```bash
/plugin marketplace add mazhenxiao/isoftstone-skills
/plugin install pm-mobile-migration@isoftstone-skills
```

依赖：无额外依赖；代码模板与组件真实签名见 `skills/pm-mobile-migration/REFERENCE.md`（Vue 3 + TypeScript + Vant 4 + Less）。

## 调用

必须提供两个参数：

| 参数 | 必填 | 说明 |
|------|:---:|------|
| `<pc-vue-path>` | 是 | PC 端待迁移页面 `.vue` 路径（审批弹窗通常在 apply-modal 目录） |
| `<mobile-ref-path>` | 否 | 移动端参考页面 `.vue` 路径，作为盘点与风格对齐基准 |

缺失参数时会先向用户询问，不凭模块名猜测 PC 文件位置。

## 铁律

1. 每个 Phase 有硬性产出物，缺产出不得进入下一 Phase
2. PC 端代码必须读真实文件（默认仓库 `~/work/pm/pm3.0_frontend`），不靠记忆推断
3. 移动端只显示不编辑；审批操作走标准审批外壳（优先公共容器 `ApprovalContainer`）
4. 不凭想象写 API：字典、上传、审批提交一律用 REFERENCE.md 中的真实签名
5. 所有用户可见文案走 i18n

## 目录结构

```
skills/pm-mobile-migration/
  SKILL.md      # 强制工作流（Phase 0-3）
  REFERENCE.md  # 代码模板、组件真实签名、常见错误
```
