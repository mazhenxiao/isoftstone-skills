import contextlib, io, json, os, sys, tempfile, unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import validate_artifacts as va


def ep(method="GET", path="/x", op="x", shared=False):
    return {"operationId": op, "method": method, "path": path, "shared": shared}


class TestRules(unittest.TestCase):
    def test_duplicate_endpoint_b16(self):
        c = {"modules": {"a": {"endpoints": [ep()]}, "b": {"endpoints": [ep()]}}}
        self.assertEqual([f["rule"] for f in va.check_endpoint_ownership(c)], ["B16"])

    def test_shared_endpoint_allowed(self):
        c = {"modules": {"a": {"endpoints": [ep(shared=True)]}}}
        self.assertEqual(va.check_endpoint_ownership(c), [])

    def test_duplicate_new_table_b17(self):
        dm = {"tables": [{"tableName": "t", "ownerModule": "a", "reuse": "new"}, {"tableName": "t", "ownerModule": "b", "reuse": "new"}]}
        self.assertEqual([f["rule"] for f in va.check_table_ownership(dm)], ["B17"])

    def test_duplicate_dict_b18(self):
        dm = {"dictionaries": [{"dictCode": "d", "ownerModule": "a"}, {"dictCode": "d", "ownerModule": "b"}]}
        self.assertEqual([f["rule"] for f in va.check_dictionary_uniqueness(dm)], ["B18"])

    def test_permission_conflict_b19(self):
        dm = {"permissions": [{"perm": "system:device:list", "ownerModule": "device", "type": "F"}, {"perm": "system:device:list", "ownerModule": "dict", "type": "F"}]}
        self.assertEqual([f["rule"] for f in va.check_permission_conflicts(dm)], ["B19"])

    def test_dependency_cycle_b20(self):
        ps = {"modules": [{"moduleId": "a", "dependsOn": ["b"]}, {"moduleId": "b", "dependsOn": ["a"]}]}
        self.assertEqual([f["rule"] for f in va.check_dependency_cycles(ps)], ["B20"])

    def test_dollar_whitelist_b09(self):
        self.assertEqual(va.check_dollar_placeholders("WHERE 1=1 ${q.params.dataScope} AND ${params.dataScope}"), [])
        self.assertEqual([f["rule"] for f in va.check_dollar_placeholders("${ew.customSqlSegment}")], ["B09"])
        self.assertEqual([f["rule"] for f in va.check_dollar_placeholders("${q.params.other}")], ["B09"])


class TestRegressions(unittest.TestCase):
    def test_null_menu_id_is_not_b19(self):
        dm = {"permissions": [
            {"perm": "system:device:list", "ownerModule": "device", "menuId": None},
            {"perm": "system:dict:list", "ownerModule": "dict", "menuId": None},
        ]}
        self.assertEqual(va.check_permission_conflicts(dm), [])

    def test_b20_cycle_canonicalization_and_dedup(self):
        orders = [
            {"modules": [{"moduleId": "a", "dependsOn": ["b"]}, {"moduleId": "b", "dependsOn": ["a"]}]},
            {"modules": [{"moduleId": "b", "dependsOn": ["a"]}, {"moduleId": "a", "dependsOn": ["b"]}]},
        ]
        reports = [va.check_dependency_cycles(ps) for ps in orders]
        self.assertEqual([len(report) for report in reports], [1, 1])
        self.assertEqual(reports[0][0]["evidence"], reports[1][0]["evidence"])
        self.assertEqual(reports[0][0]["message"], reports[1][0]["message"])

    def test_b20_two_cycles_from_same_start_node(self):
        ps = {"modules": [
            {"moduleId": "a", "dependsOn": ["b", "c"]},
            {"moduleId": "b", "dependsOn": ["a"]},
            {"moduleId": "c", "dependsOn": ["a"]},
        ]}
        self.assertEqual(len(va.check_dependency_cycles(ps)), 2)

    def test_collect_findings_sorted_deduped_and_counted(self):
        ps = {"modules": [{"moduleId": "a", "dependsOn": ["b"]}, {"moduleId": "b", "dependsOn": ["a"]}]}
        contract = {"modules": {"z": {"endpoints": [ep()]}, "a": {"endpoints": [ep()]}}}
        dm = {
            "tables": [{"tableName": "t", "ownerModule": "b"}, {"tableName": "t", "ownerModule": "a"}],
            "dictionaries": [{"dictCode": "d", "ownerModule": "b"}, {"dictCode": "d", "ownerModule": "a"}],
            "permissions": [
                {"perm": "system:x:list", "ownerModule": "b"},
                {"perm": "system:x:list", "ownerModule": "a"},
            ],
        }
        findings = va.collect_findings(ps, contract, dm, "${ew.customSqlSegment}")
        keys = [(f["rule"], f["evidence"], f["message"]) for f in findings]
        self.assertEqual(keys, sorted(keys))
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual([f["rule"] for f in findings], ["B09", "B16", "B17", "B18", "B19", "B20"])
        counts = {"P0": 0, "P1": 0, "P2": 0}
        for finding in findings:
            counts[finding["level"]] += 1
        self.assertEqual(counts, {"P0": 6, "P1": 0, "P2": 0})

    def test_cli_exits_zero_with_findings(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            contract_path = tmp_path / "contract.json"
            contract_path.write_text(
                json.dumps({"modules": {"a": {"endpoints": [ep()]}, "b": {"endpoints": [ep()]}}}),
                encoding="utf-8",
            )
            out_path = tmp_path / "findings.json"
            exit_code = va.main(["--contract", str(contract_path), "--out", str(out_path)])
            self.assertEqual(exit_code, 0)
            payload = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(sorted(payload), ["counts", "findings"])
            self.assertEqual([f["rule"] for f in payload["findings"]], ["B16"])
            self.assertEqual(payload["counts"], {"P0": 1, "P1": 0, "P2": 0})

    def test_shared_exemption_is_not_vacuous(self):
        both_shared = {"modules": {"a": {"endpoints": [ep(shared=True)]}, "b": {"endpoints": [ep(shared=True)]}}}
        self.assertEqual(va.check_endpoint_ownership(both_shared), [])
        mixed = {"modules": {"a": {"endpoints": [ep(shared=True)]}, "b": {"endpoints": [ep()]}}}
        findings = va.check_endpoint_ownership(mixed)
        self.assertEqual([f["rule"] for f in findings], ["B16"])
        self.assertIn("operationId x", findings[0]["message"])
        self.assertIn("contract.modules.a.endpoints[0]", findings[0]["message"])
        self.assertIn("contract.modules.b.endpoints[0]", findings[0]["message"])


class TestSortedOrder(unittest.TestCase):
    def test_sorted_is_rule_first_then_evidence(self):
        findings = [
            {"rule": "B19", "level": "P0", "message": "m2", "evidence": "a"},
            {"rule": "B09", "level": "P0", "message": "m1", "evidence": "z"},
            {"rule": "B09", "level": "P0", "message": "m0", "evidence": "a"},
        ]
        ordered = va._sorted(findings)
        self.assertEqual(
            [(f["rule"], f["evidence"]) for f in ordered],
            [("B09", "a"), ("B09", "z"), ("B19", "a")],
        )


def run_main(*args):
    """跑一次 CLI，返回 (exit_code, payload 或 None)。"""
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "findings.json"
        code = va.main([*args, "--out", str(out)])
        payload = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else None
        return code, payload


class TestMarkdownFences(unittest.TestCase):
    def test_sql_fence_flagged_with_line_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "3-backend-device.md"
            path.write_text(
                "# 指南\n\n```sql\nSELECT * FROM t\nWHERE id = ${evil}\n```\n",
                encoding="utf-8",
            )
            code, payload = run_main("--markdown", str(path))
            self.assertEqual(code, 0)
            findings = payload["findings"]
            self.assertEqual([f["rule"] for f in findings], ["B09"])
            self.assertEqual(findings[0]["evidence"], "{}#L4-L5".format(path))
            self.assertIn("${evil}", findings[0]["message"])

    def test_xml_fence_is_checked_case_insensitively(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "mapper.md"
            path.write_text(
                "```XML\n<select>${ew.customSqlSegment}</select>\n```\n",
                encoding="utf-8",
            )
            code, payload = run_main("--markdown", str(path))
            self.assertEqual(code, 0)
            self.assertEqual([f["rule"] for f in payload["findings"]], ["B09"])
            self.assertEqual(payload["findings"][0]["evidence"], "{}#L2-L2".format(path))

    def test_whitelisted_data_scope_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "ok.md"
            path.write_text(
                "```sql\nSELECT * FROM t WHERE ${params.dataScope} "
                "AND ${q.params.dataScope}\n```\n",
                encoding="utf-8",
            )
            code, payload = run_main("--markdown", str(path))
            self.assertEqual(code, 0)
            self.assertEqual(payload["findings"], [])

    def test_non_sql_xml_fences_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "other.md"
            path.write_text(
                '```java\nString q = "${evil}";\n```\n\n```\n${evil}\n```\n',
                encoding="utf-8",
            )
            code, payload = run_main("--markdown", str(path))
            self.assertEqual(code, 0)
            self.assertEqual(payload["findings"], [])

    def test_directory_is_walked_recursively(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "docs"
            nested = root / "nested"
            nested.mkdir(parents=True)
            (root / "a.md").write_text("```sql\n${evil}\n```\n", encoding="utf-8")
            (nested / "b.markdown").write_text(
                "```sql\n${params.dataScope}\n```\n", encoding="utf-8"
            )
            (nested / "ignored.txt").write_text("```sql\n${evil}\n```\n", encoding="utf-8")
            code, payload = run_main("--markdown", str(root))
            self.assertEqual(code, 0)
            self.assertEqual(len(payload["findings"]), 1)
            self.assertIn("a.md#L2-L2", payload["findings"][0]["evidence"])

    def test_temp_directory_is_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "out"
            temp = root / "temp"
            temp.mkdir(parents=True)
            (root / "3-backend-device.md").write_text(
                "```sql\n${evil}\n```\n", encoding="utf-8"
            )
            (temp / "prd.normalized.md").write_text(
                "```sql\n${prd_example}\n```\n", encoding="utf-8"
            )
            code, payload = run_main("--markdown", str(root))
            self.assertEqual(code, 0)
            self.assertEqual(len(payload["findings"]), 1)
            self.assertIn("3-backend-device.md#L2-L2", payload["findings"][0]["evidence"])

    def test_unreadable_markdown_path_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, payload = run_main("--markdown", str(Path(tmp) / "missing.md"))
            self.assertEqual(code, 2)
            self.assertIsNone(payload)

    def test_markdown_and_sql_combine_into_b09(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "guide.md"
            path.write_text("```sql\n${from_md}\n```\n", encoding="utf-8")
            sql = Path(tmp) / "Mapper.xml"
            sql.write_text("<select>${from_sql}</select>", encoding="utf-8")
            code, payload = run_main(
                "--markdown", str(path), "--sql", str(sql)
            )
            self.assertEqual(code, 0)
            messages = [f["message"] for f in payload["findings"]]
            self.assertEqual([f["rule"] for f in payload["findings"]], ["B09", "B09"])
            self.assertTrue(any("${from_md}" in m for m in messages), messages)
            self.assertTrue(any("${from_sql}" in m for m in messages), messages)


class TestMarkdownPathErrors(unittest.TestCase):
    """``--markdown`` 的不可读目标（stat 拒绝 / 目录列举拒绝）必须是 exit 2。"""

    def _run(self, args):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "findings.json"
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = va.main([*args, "--out", str(out)])
            payload = (
                json.loads(out.read_text(encoding="utf-8")) if out.is_file() else None
            )
            return code, payload, stderr.getvalue()

    def test_stat_denied_path_exits_2_even_in_mixed_input(self):
        real_is_dir = Path.is_dir
        with tempfile.TemporaryDirectory() as tmp:
            good = Path(tmp) / "ok.md"
            good.write_text("```sql\n${evil}\n```\n", encoding="utf-8")
            denied = Path(tmp) / "denied.md"

            def fake_is_dir(self):
                if self == denied:
                    raise PermissionError(13, "Permission denied", str(self))
                return real_is_dir(self)

            with mock.patch.object(Path, "is_dir", fake_is_dir):
                code, payload, stderr = self._run(
                    ("--markdown", str(good), str(denied))
                )

        self.assertEqual(code, 2)
        self.assertIsNone(payload)
        self.assertIn("--markdown", stderr)
        self.assertIn("不可读", stderr)
        self.assertIn(str(denied), stderr)

    def test_unreadable_directory_exits_2_even_in_mixed_input(self):
        real_walk = os.walk
        with tempfile.TemporaryDirectory() as tmp:
            good = Path(tmp) / "ok.md"
            good.write_text("```sql\n${evil}\n```\n", encoding="utf-8")
            denied_dir = Path(tmp) / "locked"
            denied_dir.mkdir()

            def fake_walk(top, topdown=True, onerror=None, followlinks=False):
                if Path(top) == denied_dir:
                    if onerror is not None:
                        onerror(PermissionError(13, "Permission denied", str(top)))
                    return iter(())
                return real_walk(
                    top, topdown=topdown, onerror=onerror, followlinks=followlinks
                )

            with mock.patch.object(va.os, "walk", fake_walk):
                code, payload, stderr = self._run(
                    ("--markdown", str(good), str(denied_dir))
                )

        self.assertEqual(code, 2)
        self.assertIsNone(payload)
        self.assertIn("目录不可读", stderr)
        self.assertIn(str(denied_dir), stderr)

