from pathlib import Path
import unittest

SKILL = Path(__file__).resolve().parents[2] / "SKILL.md"


class TestSkillContract(unittest.TestCase):
    def text(self):
        return SKILL.read_text(encoding="utf-8")

    def test_modes_and_default(self):
        text = self.text()
        self.assertIn("mode=fullstack|frontend|backend", text)
        self.assertIn("默认 `fullstack`", text)

    def test_default_mode_requires_ck0_confirmation(self):
        text = self.text()
        self.assertIn("未显式提供 `mode`", text)
        self.assertIn("CK0", text)
        self.assertIn("确认或切换", text)

    def test_frontend_mode_never_reads_contract(self):
        text = self.text()
        self.assertIn("`frontend` 模式不读取、不产出 `contract.json`", text)

    def test_contract_resolver_uses_feature_spec_actions(self):
        text = self.text()
        self.assertIn("页面动作来源是 `feature-spec`", text)
        self.assertIn("`project-spec` 只有页面名", text)

    def test_backend_mode_delegates_to_backend_skill(self):
        text = self.text()
        self.assertIn("mode=backend", text)
        self.assertIn("backend/SKILL.md", text)

    def test_fullstack_stages_and_ck_points(self):
        text = self.text()
        for token in ("Feature Facts", "Contract Binder", "Unified Reporter", "Fullstack Assembler", "CK0", "CK1", "CK2", "CK3"):
            self.assertIn(token, text)
        self.assertIn("→ Feature Facts（temp/feature-spec.json）\n→ Project Planner", text)
        self.assertIn("→ Unified Reporter ⏸CK3 → Backend Assembler", text)
        self.assertIn("Feature Fact Exporter 必须在 Project Planner 之前", text)
        self.assertIn("前端 Generator 必须在 Contract Binder 之后", text)

    def test_backend_assembler_stage_is_in_pipeline(self):
        text = self.text()
        row = [ln for ln in text.splitlines() if ln.startswith("| 5.5 Backend Assembler |")]
        self.assertEqual(len(row), 1, "阶段表必须恰好一行 5.5 Backend Assembler")
        self.assertIn("backend/agents/assembler.md", row[0])
        self.assertIn("`layout=fullstack`", row[0])
        # 位置：双轨校验（含 CK3）之后、统一组装之前
        self.assertLess(text.index("| 5 双轨校验 |"), text.index("| 5.5 Backend Assembler |"))
        self.assertLess(text.index("| 5.5 Backend Assembler |"), text.index("| 6 统一组装 |"))
        self.assertIn("阶段 5.5 Backend Assembler 必须在 CK3 之后、阶段 6 之前运行", text)
        self.assertIn("backend/index.md", row[0])
        # fullstack 跳过单轨后端报告：阶段表与资产清单都要写明
        self.assertIn("**不写** `backend/0-backend-validation-report.md`", row[0])

    def test_frontend_assembler_stage_is_registered(self):
        # R2：fullstack 流水线必须排到前端 Assembler，否则没人写 frontend/index.md
        text = self.text()
        node = "→ Frontend Assembler（frontend/ 树，阶段 4.5）"
        self.assertIn(node, text)
        self.assertLess(text.index("→ Data Model Designer ⏸CK2 → Frontend Generator"), text.index(node))
        self.assertLess(text.index(node), text.index("→ Unified Reporter ⏸CK3"))
        rows = [ln for ln in text.splitlines() if ln.startswith("| 4.5 Frontend Assembler |")]
        self.assertEqual(len(rows), 1, "阶段表必须恰好一行 4.5 Frontend Assembler")
        row = rows[0]
        for token in ("agents/assembler.md", "`mode=fullstack`", "`frontendDir=frontend/`",
                      "`frontend/index.md`", "**不写**顶层 `index.md`"):
            self.assertIn(token, row, token)
        # 位置：两套 Generator 之后、双轨校验之前
        self.assertLess(text.index("| 4 Backend Generator |"), text.index("| 4.5 Frontend Assembler |"))
        self.assertLess(text.index("| 4.5 Frontend Assembler |"), text.index("| 5 双轨校验 |"))
        # 阶段 5 的 reconcile 时机保持诚实：前端 Reconciler 只在阶段 5 出现，且要求索引先落盘
        self.assertNotIn("agents/reconciler.md", [ln for ln in text.splitlines() if ln.startswith("| 4 Frontend Generator |")][0])
        self.assertIn("agents/reconciler.md", [ln for ln in text.splitlines() if ln.startswith("| 5 双轨校验 |")][0])
        self.assertIn("以 `frontend/index.md` 为判定目标", text)
        # 阶段 4 不再认领索引：与 1-api-contract.md / 4-test-plan.md 同款的归属标注
        self.assertIn("`frontend/index.md`、`frontend/1-dict-nav.md`、`frontend/2-approval-flow.md`、"
                      "`frontend/9-gap-analysis.md` 是阶段 4.5 的产物，不在本阶段写",
                      [ln for ln in text.splitlines() if ln.startswith("| 4 Frontend Generator |")][0])
        # 资产清单可达
        self.assertIn("| 前端组装（阶段 4.5） | [frontend-assembler](agents/assembler.md) |", text)

    def test_backend_reconciler_runs_once_in_fullstack(self):
        # R1：fullstack 下后端 Reconciler 只有一次调用，组装后的终检归 check_output.py
        path = SKILL.parent / "backend" / "agents" / "reconciler.md"
        body = path.read_text(encoding="utf-8")
        self.assertIn("**`layout=fullstack` 只调用一次**", body)
        self.assertIn("**不再安排组装后复核**", body)
        self.assertIn("没有处置方", body)
        self.assertIn("，不是本 agent 的第二次调用", body)
        self.assertNotIn("阶段 5.5 之后、阶段 6 之前", body)
        # 单轨 mode=backend 的两次调用逐字保留
        self.assertIn("**调用两次**", body)
        self.assertIn("`layout=single`（`mode=backend` 单轨）保留组装后那次", body)
        self.assertIn("assembled=true", body)
        # 根 SKILL.md 同步登记单次调用
        self.assertIn("**只在阶段 5 调用一次**", self.text())

    def test_readiness_single_statement_without_rerun_loop(self):
        # R3：只保留一条 readiness 口径，统一值只会等于或严于后端判定，无不一致重跑循环
        text = self.text()
        self.assertIn("统一值只会**等于或严于**后端判定", text)
        self.assertNotIn("要求重跑后端 Assembler", text)
        self.assertIn("记差异并**停止交付**", text)
        backend = (SKILL.parent / "backend" / "agents" / "assembler.md").read_text(encoding="utf-8")
        self.assertIn("**只会等于或严于**后端判定", backend)
        self.assertNotIn("反向不变", backend)
        self.assertNotIn("恒等", backend)
        self.assertIn("不在这里重复", backend)
        fullstack = (SKILL.parent / "agents" / "shared" / "fullstack-assembler.md").read_text(encoding="utf-8")
        self.assertIn("记录差异并**停止交付**", fullstack)
        self.assertIn("不改写后端索引、不重跑后端 Assembler", fullstack)
        self.assertNotIn("由后端 Assembler 重跑修正", fullstack)

    def test_coverage_matrix_module_id_states_real_consumer(self):
        # R4：不得把 X04 说成读 coverage-matrix 的规则
        body = (SKILL.parent / "references" / "shared" / "coverage-matrix-schema.md").read_text(encoding="utf-8")
        self.assertNotIn("跨轨脚本对它报 X04", body)
        self.assertIn("不接收 `coverage-matrix.json`", body)
        self.assertIn("X04（P1）的证据是 `feature-spec.pages[].modules[].moduleId`", body)
        self.assertIn("`scripts/fullstack/bind_contract.py`", body)

    def test_backend_assembler_row_marks_data_model_owner(self):
        # R5：backend/2-data-model.md 的归属只能有一处认领
        row = [ln for ln in self.text().splitlines() if ln.startswith("| 5.5 Backend Assembler |")][0]
        self.assertIn("`backend/2-data-model.md` 由阶段 3 Data Model Designer 写出，本阶段只核对与补结构占位", row)

    def test_backend_assembler_doc_declares_layout_delta(self):
        path = SKILL.parent / "backend" / "agents" / "assembler.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("### 布局（layout）", text)
        self.assertIn("| `single`（默认） | `outputDir` 根 |", text)
        self.assertIn("| `layout` | ❌ | 输出布局", text)
        self.assertIn("`layout=fullstack` 时**一个字节都不写** `0-backend-validation-report.md`", text)
        self.assertIn("`featureSpecDir` 参数在 `layout=fullstack` 下被忽略", text)
        self.assertIn("`backend/index.md`", text)

    def test_backend_mode_keeps_flat_layout(self):
        text = self.text()
        self.assertIn("两个 `backend/` 不是一回事", text)
        self.assertIn("`mode=backend` 没有这层产物子树", text)
        self.assertIn("`layout=single`", text)

    def test_unified_reporter_reads_bound_index_unbound(self):
        path = SKILL.parent / "agents" / "shared" / "unified-reporter.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("| `temp/frontend-bound-index.json` | ✅ |", text)
        self.assertIn("**只读 `unbound` 数组的条数**", text)
        self.assertIn("| 9 | `temp/frontend-bound-index.json` 的 `unbound` 非空", text)
        # blocked 优先级不被放宽
        self.assertIn("`unbound` **永远不会把已有的 `blocked` 放宽成 `draft`**", text)
        # 旧的「输入只有五个报告」禁令已改写，不再与第 6 个输入冲突
        self.assertIn("外加绑定索引的", text)

    def test_reconciler_supports_nested_frontend_layout(self):
        path = SKILL.parent / "agents" / "reconciler.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("### 审查目标的根", text)
        self.assertIn("| `fullstack` | `frontendDir` 下 `frontend/page-*.md` / `frontend/modal-*.md`", text)
        self.assertIn("`frontend/modal-{modalId}.md`", text)
        self.assertIn("**根 `index.md` 不是审查目标**", text)
        self.assertIn("`mode=frontend` 时不引入任何 `frontend/` 前缀", text)

    def test_backend_track_agents_follow_nested_layout(self):
        # C1 的可交付前提：后端轨在阶段 5 / 5.5 都要按 backend/ 子树定位交付文件
        text = self.text()
        self.assertIn("也传 `layout=fullstack`", text)
        for rel, tokens in (
            (Path("backend") / "agents" / "reconciler.md",
             ("### 布局（layout）", "`backend/index.md`（阶段 5.5 产物", "只换扫描位置")),
            (Path("backend") / "agents" / "validator.md",
             ("| `layout` | ❌ |", "`backend/2-data-model.md`")),
        ):
            body = (SKILL.parent / rel).read_text(encoding="utf-8")
            for token in tokens:
                self.assertIn(token, body, f"{rel}: {token}")

    def test_fullstack_assembler_module_name_is_module_id(self):
        path = SKILL.parent / "agents" / "shared" / "fullstack-assembler.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("[--module-name <moduleId>]", text)
        self.assertIn("**`--module-name` 传的是 `moduleId`**", text)
        self.assertIn("必须先映射成 `moduleId`", text)

    def test_placeholder_reason_codes(self):
        text = self.text()
        self.assertIn("[待确认: contract-missing-endpoint]", text)
        self.assertIn("[待确认: contract-draft]", text)

    def test_frontend_generator_reads_bound_index(self):
        path = SKILL.parent / "agents" / "generator-module.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("frontendBoundIndex", text)
        self.assertIn("temp/frontend-bound-index.json", text)

    def test_frontend_assembler_does_not_write_top_level_readiness(self):
        path = SKILL.parent / "agents" / "assembler.md"
        text = path.read_text(encoding="utf-8")
        self.assertIn("frontend/index.md", text)
        self.assertIn("不写 `readiness:`", text)
        # 真正的禁令写法：不依赖「视为错误」这类同义措辞
        self.assertIn("不得出现以 `readiness:` 开头的行", text)
        # frontendDir 是 outputDir 子目录，索引按 ../shared/ 相对链接回共享事实
        self.assertIn("../shared/", text)
