import tempfile, unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import check_skill_assets as c


def write(root: Path, rel: str, text: str) -> None:
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")


class TestAssets(unittest.TestCase):
    def test_valid_skill_passes(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(root, "agents/a.md", "## 职责\n## 输入\n## 输出\n")
            write(root, "references/r.md", "[a](../agents/a.md)\n```json\n{\"k\": 1}\n```\n")
            self.assertEqual(c.check_front_matter(root), [])
            self.assertEqual(c.check_agent_sections(root), [])
            self.assertEqual(c.check_links(root), [])
            self.assertEqual(c.check_json_blocks(root), [])
            self.assertEqual(c.check_no_absolute_home(root), [])

    def test_missing_name_and_broken_link_and_bad_json(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\ndescription: y\n---\n")
            write(root, "agents/a.md", "## 输入\n")
            write(root, "references/r.md", "[x](missing.md)\n```json\n{bad}\n```\n")
            self.assertTrue(c.check_front_matter(root))
            self.assertTrue(c.check_agent_sections(root))
            self.assertTrue(c.check_links(root))
            self.assertTrue(c.check_json_blocks(root))

    def test_absolute_home_path_is_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(root, "agents/a.md", "## 职责\n## 输入\n## 输出\n/Users/someone/secret\n")
            self.assertTrue(c.check_no_absolute_home(root))

    def test_indented_text_fence_ignores_example_links(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(
                root,
                "references/r.md",
                "- 示例：\n  ```text\n  [x](missing.md)\n  ```\n",
            )
            self.assertEqual(c.check_links(root), [])
            self.assertEqual(c.check_json_blocks(root), [])

    def test_indented_json_fence_is_validated(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(
                root,
                "references/r.md",
                "- 坏示例：\n  ```json\n  {bad}\n  ```\n",
            )
            errors = c.check_json_blocks(root)
            self.assertTrue(errors)
            self.assertTrue(errors[0].startswith("references/r.md:2"), errors)
            write(
                root,
                "references/r.md",
                "- 好示例：\n  ```json\n  {\"k\": 1}\n  ```\n",
            )
            self.assertEqual(c.check_json_blocks(root), [])

    def test_fixture_docs_participate_in_link_json_and_home_checks(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(
                root,
                "fixtures/bad.md",
                "[x](missing.md)\n/Users/someone/secret\n```json\n{bad}\n```\n",
            )
            link_errors = c.check_links(root)
            self.assertTrue(
                any(e.startswith("fixtures/bad.md:") for e in link_errors), link_errors
            )
            home_errors = c.check_no_absolute_home(root)
            self.assertTrue(
                any(e.startswith("fixtures/bad.md:") for e in home_errors), home_errors
            )
            json_errors = c.check_json_blocks(root)
            self.assertTrue(
                any(e.startswith("fixtures/bad.md:") for e in json_errors), json_errors
            )

    def test_fixtures_are_not_treated_as_agents_or_front_matter(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            write(root, "SKILL.md", "---\nname: x\ndescription: y\narguments: a\nargument-hint: h\n---\n")
            write(root, "fixtures/not-an-agent.md", "## 任意标题\n")
            self.assertEqual(c.check_front_matter(root), [])
            self.assertEqual(c.check_agent_sections(root), [])
            self.assertEqual(c.check_links(root), [])
            self.assertEqual(c.check_no_absolute_home(root), [])
