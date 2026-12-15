#!/usr/bin/env bash
# skill_lint.py 的自测：证明它真的会拦住注册面失同步，而不是永远绿。
# 用法: bash scripts/test/skill-lint.test.sh
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/skill-lint-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0

sub_inplace() { # sub_inplace <file> <from> <to> —— 跨 BSD/GNU sed 的可移植就地替换
  python3 - "$1" "$2" "$3" <<'PYEOF'
import pathlib, sys
p, old, new = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
t = p.read_text(encoding="utf-8")
if old not in t:
    raise SystemExit(f"sub_inplace: {p} 里找不到 {old}")
p.write_text(t.replace(old, new, 1), encoding="utf-8")
PYEOF
}

# 造一个最小合规仓库：一个 demo-skill 插件 + marketplace + README + workflow
seed() {
  local d="$1"
  mkdir -p "$d/scripts" "$d/.claude-plugin" "$d/.github/workflows" \
           "$d/demo-skill/.claude-plugin" "$d/demo-skill/skills/demo" "$d/demo-skill/test" "$d/demo-skill/docs"
  cp "$REPO/scripts/skill_lint.py" "$d/scripts/skill_lint.py"
  cat >"$d/.claude-plugin/plugin.json" <<'J'
{"name":"demo","description":"x","author":{"name":"t"}}
J
  cat >"$d/demo-skill/.claude-plugin/plugin.json" <<'J'
{"name":"demo","description":"占位描述","author":{"name":"t"}}
J
  cat >"$d/demo-skill/package.json" <<'J'
{"name":"demo","version":"1.0.0"}
J
  cat >"$d/.claude-plugin/marketplace.json" <<'J'
{"name":"t","plugins":[{"name":"demo","source":{"source":"git-subdir","url":"u","path":"demo-skill"},"description":"d","version":"1.0.0"}]}
J
  cat >"$d/README.md" <<'MD'
# repo
/plugin install demo@isoftstone-skills
bash demo-skill/install.sh install
### demo
正文
完整说明：见 [demo-skill/README.md](demo-skill/README.md)。
## 依赖
- demo：无
MD
  : >"$d/demo-skill/README.md"
  : >"$d/demo-skill/install.sh"
  : >"$d/demo-skill/test/run.sh"
  cat >"$d/.github/workflows/demo.yml" <<'YML'
on:
  push:
    paths:
      - "demo-skill/**"
jobs:
  t:
    steps:
      - run: bash demo-skill/test/run.sh
YML
  (cd "$d" && git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init)
}

expect() { # expect <期望码> <说明> <fixture目录>
  local want="$1" desc="$2" dir="$3" got=0
  (cd "$dir" && python3 scripts/skill_lint.py >/dev/null 2>&1) || got=$?
  if [[ "$got" == "$want" ]]; then
    PASS=$((PASS + 1)); echo "  ok   $desc (exit $got)"
  else
    FAIL=$((FAIL + 1)); echo "  BAD  ${desc}：期望 exit ${want}，实得 $got" >&2
    (cd "$dir" && python3 scripts/skill_lint.py 2>&1 | grep -E 'FAIL|WARN' | head -5) >&2 || true
  fi
}

echo "==> 基线"
GOOD="$WORK/good"; seed "$GOOD"
expect 0 "合规仓库通过" "$GOOD"

echo "==> 新增未注册"
A="$WORK/a"; seed "$A"
mkdir -p "$A/undocumented-skill/skills/x" && touch "$A/undocumented-skill/.keep"
(cd "$A" && git add -A) >/dev/null
expect 1 "有目录无 marketplace 条目 → FAIL" "$A"

echo "==> 删除未摘注册"
B="$WORK/b"; seed "$B"
(cd "$B" && git rm -rq demo-skill && git -c user.email=t@t -c user.name=t commit -qm rm) >/dev/null
expect 1 "marketplace 指向已删目录 → FAIL" "$B"

echo "==> 版本分叉"
C="$WORK/c"; seed "$C"
sub_inplace "$C/demo-skill/package.json" '"version":"1.0.0"' '"version":"1.4.0"'
sub_inplace "$C/.claude-plugin/marketplace.json" '"version":"1.0.0"' '"version":"1.2.0"' 
expect 1 "package.json 与 marketplace 版本不一致 → FAIL" "$C"

echo "==> README 漏一节"
D="$WORK/d"; seed "$D"
grep -v '^### demo$' "$D/README.md" >"$D/README.tmp" && mv "$D/README.tmp" "$D/README.md"
(cd "$D" && git add -A) >/dev/null
expect 1 "README 缺 ### 小节 → FAIL" "$D"

echo "==> 缓存入库"
E="$WORK/e"; seed "$E"
mkdir -p "$E/demo-skill/skills/demo/__pycache__" && : >"$E/demo-skill/skills/demo/__pycache__/x.pyc"
(cd "$E" && git add -A -f) >/dev/null
expect 1 "已入库 __pycache__ → FAIL" "$E"

echo "==> 本机绝对路径"
F="$WORK/f"; seed "$F"
printf 'see %s/secret\n' "$HOME" >"$F/demo-skill/docs/note.md"
expect 1 "新文件带本机 home 路径 → FAIL" "$F"

echo "==> 删插件忘删 workflow"
G="$WORK/g"; seed "$G"
python3 - "$G" <<'PYEOF'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
mp = root / ".claude-plugin/marketplace.json"
data = json.loads(mp.read_text(encoding="utf-8"))
data["plugins"] = []
mp.write_text(json.dumps(data), encoding="utf-8")
wfc = root / ".github/workflows/demo.yml"
wfc.write_text(wfc.read_text(encoding="utf-8").replace("demo-skill", "gone-skill"), encoding="utf-8")
PYEOF
rm -rf "$G/demo-skill"
(cd "$G" && git add -A) >/dev/null
expect 1 "workflow paths 指向不存在目录 → FAIL" "$G"
# 补删 workflow 后应当转绿
rm "$G/.github/workflows/demo.yml"
(cd "$G" && git add -A) >/dev/null
expect 0 "workflow 一并删掉后转绿" "$G"

echo "==> 豁免清单只拦新增"
H="$WORK/h"; seed "$H"
python3 - "$H" <<'PY'
import pathlib, sys
root = pathlib.Path(sys.argv[1])
lint = root / "scripts/skill_lint.py"
t = lint.read_text(encoding="utf-8")
t = t.replace('LEGACY_HOME_PATHS = {', 'LEGACY_HOME_PATHS = {\n    "demo-skill/README.md": "测试用豁免",')
lint.write_text(t, encoding="utf-8")
(root / "demo-skill" / "README.md").write_text(f"legacy {root.home()}\n", encoding="utf-8")
PY
expect 0 "被豁免的历史路径不阻塞" "$H"
printf 'fresh %s/x\n' "$HOME" >"$H/demo-skill/docs/new.md"
expect 1 "豁免之外的新增路径仍 FAIL" "$H"

echo "==> shell 定界隐患"
I="$WORK/i"; seed "$I"
# 用 %s 拼出坏模式，避免本测试文件自己命中这条规则
printf 'x=1\necho "值 %s：结束"\n' '$x' >"$I/demo-skill/install.sh"
expect 1 'shell 里 $VAR 紧跟全角标点 → FAIL' "$I"
printf 'x=1\necho "值 ${%s}：结束"\n' 'x' >"$I/demo-skill/install.sh"
expect 0 "改成花括号定界后转绿" "$I"

echo
echo "skill-lint.test: $PASS ok, $FAIL bad"
[[ "$FAIL" -eq 0 ]]
