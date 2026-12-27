#!/usr/bin/env node
/**
 * Code Self-Test Orchestrator
 * 双引擎测试执行器：LightPanda + Chrome Bridge
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// ==================== Minimal YAML Parser ====================
function parseYaml(text) {
  return JSON.parse(text.replace(/^[\s\S]*?\{/, '{').replace(/\}[\s\S]*$/, '}'));
}

function loadYaml(text) {
  // 使用 JSON 作为 YAML 的简化替代：要求测试用例文件本质上是 JSON 兼容格式
  // 但为了支持真正的 YAML，我们用 eval 方式解析简单结构
  try {
    return JSON.parse(text);
  } catch {
    // 简单 YAML -> JS 对象转换器（支持基础缩进格式）
    const lines = text.split('\n');
    const root = {};
    let currentTest = null;
    let currentArray = null;
    let currentObj = null;
    let indentStack = [{ obj: root, key: null, type: 'object' }];

    function getIndent(line) {
      let i = 0;
      while (line[i] === ' ' || line[i] === '\t') i++;
      return i;
    }

    function parseValue(v) {
      v = v.trim();
      if (v === 'true') return true;
      if (v === 'false') return false;
      if (v === 'null') return null;
      if (/^\d+$/.test(v)) return parseInt(v, 10);
      if (/^\d+\.\d+$/.test(v)) return parseFloat(v);
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        return v.slice(1, -1);
      }
      return v;
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const indent = getIndent(line);
      const content = line.trim();

      // 弹出 deeper 层级
      while (indentStack.length > 1 && indent <= getIndent(lines[indentStack[indentStack.length - 1].lineIndex] || '')) {
        indentStack.pop();
      }

      const parent = indentStack[indentStack.length - 1];

      if (content.startsWith('- ')) {
        const val = content.slice(2).trim();
        if (val.includes(':')) {
          // 数组中的对象
          const arr = parent.obj[parent.key];
          const newObj = {};
          arr.push(newObj);
          const colonIdx = val.indexOf(':');
          const k = val.slice(0, colonIdx).trim();
          const v = val.slice(colonIdx + 1).trim();
          newObj[k] = parseValue(v);
          indentStack.push({ obj: newObj, key: null, type: 'object', lineIndex: i });
        } else {
          parent.obj[parent.key].push(parseValue(val));
        }
      } else if (content.includes(':')) {
        const colonIdx = content.indexOf(':');
        const key = content.slice(0, colonIdx).trim();
        const val = content.slice(colonIdx + 1).trim();
        if (!val) {
          // 子对象或数组
          const nextLine = lines[i + 1];
          if (nextLine && nextLine.trim().startsWith('- ')) {
            parent.obj[key] = [];
            indentStack.push({ obj: parent.obj, key, type: 'array', lineIndex: i });
          } else {
            parent.obj[key] = {};
            indentStack.push({ obj: parent.obj[key], key: null, type: 'object', lineIndex: i });
          }
        } else {
          parent.obj[key] = parseValue(val);
        }
      }
    }
    return root;
  }
}

// ==================== CLI Args ====================
function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    file: null,
    dir: null,
    engine: 'auto',
    token: null,
    headers: null,
    concurrency: 1,
    output: './test-reports/',
    retry: 0,
  };
  for (let i = 0; i < args.length; i++) {
    const k = args[i];
    const v = args[i + 1];
    if (k === '--file') result.file = v;
    if (k === '--dir') result.dir = v;
    if (k === '--engine') result.engine = v;
    if (k === '--token') result.token = v;
    if (k === '--headers') result.headers = JSON.parse(v);
    if (k === '--concurrency') result.concurrency = parseInt(v, 10);
    if (k === '--output') result.output = v;
    if (k === '--retry') result.retry = parseInt(v, 10);
  }
  return result;
}

// ==================== Utils ====================
function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function nowStr() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function pad(n) {
  return n.toString().padStart(2, '0');
}

function resolveEnvVars(obj) {
  if (typeof obj === 'string') {
    return obj.replace(/\$\{ENV:([^}]+)\}/g, (_, name) => process.env[name] || '');
  }
  if (Array.isArray(obj)) return obj.map(resolveEnvVars);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = resolveEnvVars(v);
    return out;
  }
  return obj;
}

function execPromise(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => stdout += d.toString());
    child.stderr.on('data', d => stderr += d.toString());
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        const err = new Error(stderr || `exit ${code}`);
        err.stdout = stdout;
        err.stderr = stderr;
        err.code = code;
        reject(err);
      } else {
        resolve({ stdout, stderr, code });
      }
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

// ==================== Validation ====================
async function validateEnvironment() {
  const lpPath = process.env.LIGHTPANDA_PATH || path.join(os.homedir(), 'mazhenxiao/tools/lightpanda-x86_64-macos');
  if (!fs.existsSync(lpPath)) {
    throw new Error(`LightPanda 未找到: ${lpPath}`);
  }
  try {
    await execPromise(lpPath, ['version']);
  } catch (e) {
    throw new Error(`LightPanda 无法执行: ${e.message}`);
  }

  try {
    const res = await fetch('http://127.0.0.1:12306/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0.1.0' } } }),
    });
    if (!res.ok && res.status !== 500) {
      throw new Error(`mcp-chrome-bridge 响应异常: ${res.status}`);
    }
  } catch (e) {
    throw new Error('mcp-chrome-bridge 服务未启动（端口 12306）。请先启动服务后重试。');
  }
}

// ==================== Auth ====================
async function getAuth(config, cliArgs) {
  const cachePath = '/tmp/code-self-test-auth.json';
  if (cliArgs.token) {
    return { Authorization: `Bearer ${cliArgs.token}` };
  }
  if (cliArgs.headers) {
    return cliArgs.headers;
  }
  if (fs.existsSync(cachePath)) {
    try {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    } catch {}
  }
  if (config && config.mode === 'auto' && config.loginUrl) {
    // 自动登录逻辑：由调用方（Claude）通过外部请求实现
    // 脚本层面返回空，Claude 在调用脚本前处理
    return {};
  }
  return {};
}

function saveAuth(headers) {
  fs.writeFileSync('/tmp/code-self-test-auth.json', JSON.stringify(headers));
}

// ==================== Parser ====================
function loadTestCases(args) {
  const files = [];
  if (args.file) files.push(args.file);
  if (args.dir) {
    fs.readdirSync(args.dir)
      .filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))
      .forEach(f => files.push(path.join(args.dir, f)));
  }
  const suites = [];
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    const doc = resolveEnvVars(loadYaml(raw));
    suites.push({ file: f, ...doc });
  }
  return suites;
}

// ==================== LightPanda Engine ====================
async function runLightPanda(test, baseUrl, authHeaders, outputDir) {
  const url = new URL(test.url, baseUrl).toString();
  const method = (test.method || 'GET').toUpperCase();
  const isPost = method === 'POST';
  const lpPath = process.env.LIGHTPANDA_PATH || path.join(os.homedir(), 'mazhenxiao/tools/lightpanda-x86_64-macos');

  // 构造 fetch 参数
  const args = ['fetch', '--dump', 'html', '--wait-until', 'networkidle', '--wait-ms', '5000'];

  // 通过自定义 headers 传递 auth 和 content-type
  const headerPairs = [];
  if (authHeaders) {
    for (const [k, v] of Object.entries(authHeaders)) {
      headerPairs.push(`${k}: ${v}`);
    }
  }
  if (test.headers) {
    for (const [k, v] of Object.entries(test.headers)) {
      headerPairs.push(`${k}: ${v}`);
    }
  }

  // LightPanda fetch 不支持直接传 headers，这里用 --user-agent-suffix 等有限方式
  // 实际 API 测试更推荐直接走 curl/fetch；对于页面测试用 --wait-selector
  // 为简化实现，API 请求我们用 Node fetch，静态页面用 lightpanda fetch
  const isApi = test.url.includes('/api/') || isPost || test.body;

  if (isApi) {
    // 使用 Node fetch 做 API 测试
    const start = Date.now();
    try {
      const res = await fetch(url, {
        method,
        headers: {
          ...(authHeaders || {}),
          ...(test.headers || {}),
          ...(test.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: test.body ? JSON.stringify(test.body) : undefined,
      });
      const text = await res.text();
      const duration = Date.now() - start;
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      return { success: true, status: res.status, data, text, duration };
    } catch (e) {
      return { success: false, error: e.message, duration: Date.now() - start };
    }
  }

  // 页面静态抓取：lightpanda fetch
  if (test.actions?.some(a => a.type === 'wait')) {
    const waitAction = test.actions.find(a => a.type === 'wait');
    args.push('--wait-selector', waitAction.selector);
  }
  args.push(url);

  const start = Date.now();
  try {
    const { stdout } = await execPromise(lpPath, args);
    const duration = Date.now() - start;
    return { success: true, html: stdout, duration };
  } catch (e) {
    const duration = Date.now() - start;
    // 保存失败快照
    ensureDir(path.join(outputDir, 'snapshots'));
    const snapPath = path.join(outputDir, 'snapshots', `fail-${nowStr()}.html`);
    fs.writeFileSync(snapPath, e.stdout || '');
    return { success: false, error: e.message, snapshot: snapPath, duration };
  }
}

// ==================== Chrome Bridge Engine ====================
async function callMcpTool(name, argsObj) {
  const res = await fetch('http://127.0.0.1:12306/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: argsObj } }),
  });
  return res.json();
}

async function runChrome(test, baseUrl, _authHeaders, outputDir) {
  const url = new URL(test.url, baseUrl).toString();
  const start = Date.now();
  const screenshots = [];
  const stepResults = [];

  try {
    // navigate
    const navRes = await callMcpTool('chrome_navigate', { url });
    stepResults.push({ step: 'navigate', result: navRes });

    // actions
    if (test.actions) {
      for (const action of test.actions) {
        if (action.type === 'wait') {
          // 轮询等待元素
          const deadline = Date.now() + (action.timeout || 5000);
          let found = false;
          while (Date.now() < deadline) {
            const readRes = await callMcpTool('chrome_read_page', {});
            const tree = JSON.stringify(readRes);
            if (tree.includes(action.selector) || (readRes.result && JSON.stringify(readRes.result).includes(action.selector))) {
              found = true;
              break;
            }
            await new Promise(r => setTimeout(r, 300));
          }
          stepResults.push({ step: 'wait', selector: action.selector, found });
          if (!found) throw new Error(`等待元素超时: ${action.selector}`);
        } else if (action.type === 'fill') {
          const res = await callMcpTool('chrome_fill_or_select', {
            selector: action.selector,
            value: action.value,
          });
          stepResults.push({ step: 'fill', selector: action.selector, result: res });
        } else if (action.type === 'select') {
          const res = await callMcpTool('chrome_fill_or_select', {
            selector: action.selector,
            value: action.value,
          });
          stepResults.push({ step: 'select', selector: action.selector, result: res });
        } else if (action.type === 'click') {
          const res = await callMcpTool('chrome_click_element', {
            selector: action.selector,
          });
          stepResults.push({ step: 'click', selector: action.selector, result: res });
        } else if (action.type === 'screenshot') {
          const res = await callMcpTool('chrome_screenshot', {});
          ensureDir(path.join(outputDir, 'screenshots'));
          const imgPath = path.join(outputDir, 'screenshots', `${action.name || 'screenshot'}-${nowStr()}.png`);
          if (res.result && res.result.image) {
            fs.writeFileSync(imgPath, Buffer.from(res.result.image, 'base64'));
            screenshots.push(imgPath);
          } else if (res.content && res.content[0] && res.content[0].image) {
            fs.writeFileSync(imgPath, Buffer.from(res.content[0].image.data, 'base64'));
            screenshots.push(imgPath);
          }
          stepResults.push({ step: 'screenshot', name: action.name, path: imgPath });
        }
      }
    }

    // 最终 read_page 用于断言
    const finalPage = await callMcpTool('chrome_read_page', {});
    const duration = Date.now() - start;
    return { success: true, stepResults, screenshots, page: finalPage, duration };
  } catch (e) {
    const duration = Date.now() - start;
    // 失败截图
    try {
      const snap = await callMcpTool('chrome_screenshot', {});
      ensureDir(path.join(outputDir, 'screenshots'));
      const imgPath = path.join(outputDir, 'screenshots', `fail-${nowStr()}.png`);
      if (snap.result && snap.result.image) {
        fs.writeFileSync(imgPath, Buffer.from(snap.result.image, 'base64'));
        screenshots.push(imgPath);
      } else if (snap.content && snap.content[0] && snap.content[0].image) {
        fs.writeFileSync(imgPath, Buffer.from(snap.content[0].image.data, 'base64'));
        screenshots.push(imgPath);
      }
    } catch {}
    return { success: false, error: e.message, stepResults, screenshots, duration };
  }
}

// ==================== Assertions ====================
function evaluateAssertions(test, result) {
  const assertions = test.assertions || [];
  const failures = [];
  for (const a of assertions) {
    if (test.engine === 'lightpanda') {
      if (a.type === 'status') {
        if (result.status !== a.equals) failures.push(`status ${result.status} !== ${a.equals}`);
      } else if (a.type === 'json') {
        let val = result.data;
        if (a.path) {
          for (const key of a.path.split('.')) {
            val = val?.[key];
          }
        }
        if (val !== a.equals && String(val) !== String(a.equals)) {
          failures.push(`json path ${a.path} = ${val}, expected ${a.equals}`);
        }
      } else if (a.type === 'html_contains') {
        if (!result.html || !result.html.includes(a.text)) {
          failures.push(`html 不包含: ${a.text}`);
        }
      }
    } else if (test.engine === 'chrome') {
      if (a.type === 'visible') {
        const treeStr = JSON.stringify(result.page || {});
        if (!treeStr.includes(a.selector)) {
          failures.push(`元素不可见: ${a.selector}`);
        }
      } else if (a.type === 'text') {
        const treeStr = JSON.stringify(result.page || {});
        if (!treeStr.includes(a.contains)) {
          failures.push(`页面文本不包含: ${a.contains}`);
        }
      } else if (a.type === 'screenshot') {
        // 仅验证截图动作已发生
        const hasScreenshot = result.screenshots && result.screenshots.length > 0;
        if (!hasScreenshot) failures.push('截图未生成');
      }
    }
  }
  return failures;
}

// ==================== Reporter ====================
function generateReport(suites, results, outputDir) {
  ensureDir(outputDir);
  const reportPath = path.join(outputDir, `report-${nowStr()}.md`);
  let total = 0, passed = 0, failed = 0;
  let lpCount = 0, lpTime = 0, chromeCount = 0, chromeTime = 0;

  const details = [];
  for (let sIdx = 0; sIdx < suites.length; sIdx++) {
    const suite = suites[sIdx];
    const suiteRes = results[sIdx];
    for (let tIdx = 0; tIdx < suite.tests.length; tIdx++) {
      const test = suite.tests[tIdx];
      const res = suiteRes[tIdx];
      total++;
      const ok = res.success && res.assertionFailures.length === 0;
      if (ok) passed++; else failed++;
      if (test.engine === 'lightpanda') { lpCount++; lpTime += res.duration || 0; }
      else { chromeCount++; chromeTime += res.duration || 0; }

      details.push({ suite: suite.name, test, res, ok });
    }
  }

  const lines = [
    `# 自测报告`,
    ``,
    `## 概览`,
    `| 指标 | 值 |`,
    `|------|-----|`,
    `| 总用例数 | ${total} |`,
    `| 通过 | ${passed} |`,
    `| 失败 | ${failed} |`,
    `| 总耗时 | ${((lpTime + chromeTime) / 1000).toFixed(1)}s |`,
    `| LightPanda 用例 | ${lpCount} (${(lpTime / 1000).toFixed(1)}s) |`,
    `| Chrome 用例 | ${chromeCount} (${(chromeTime / 1000).toFixed(1)}s) |`,
    ``,
  ];

  const fails = details.filter(d => !d.ok);
  if (fails.length) {
    lines.push(`## 失败用例`, ``);
    for (const f of fails) {
      lines.push(`### ❌ ${f.suite} - ${f.test.name}`);
      lines.push(`- **引擎**: ${f.test.engine}`);
      lines.push(`- **URL**: ${f.test.url}`);
      if (!f.res.success) {
        lines.push(`- **执行错误**: ${f.res.error}`);
      } else if (f.res.assertionFailures.length) {
        lines.push(`- **断言失败**: ${f.res.assertionFailures.join('; ')}`);
      }
      if (f.res.screenshots && f.res.screenshots.length) {
        lines.push(`- **截图**: ${f.res.screenshots.join(', ')}`);
      }
      if (f.res.snapshot) {
        lines.push(`- **快照**: ${f.res.snapshot}`);
      }
      lines.push('');
    }
  }

  const passes = details.filter(d => d.ok);
  if (passes.length) {
    lines.push(`## 通过用例`, ``);
    lines.push(`| 用例 | 引擎 | 耗时 |`);
    lines.push(`|------|------|------|`);
    for (const p of passes) {
      lines.push(`| ${p.suite} - ${p.test.name} | ${p.test.engine} | ${((p.res.duration || 0) / 1000).toFixed(1)}s |`);
    }
    lines.push('');
  }

  fs.writeFileSync(reportPath, lines.join('\n'));
  return { reportPath, total, passed, failed };
}

// ==================== Main ====================
async function main() {
  const args = parseArgs();
  if (!args.file && !args.dir) {
    console.error('Usage: node run.js --file <path> | --dir <path> [options]');
    process.exit(1);
  }

  console.log('🔍 校验环境...');
  await validateEnvironment();

  const suites = loadTestCases(args);
  if (!suites.length) {
    console.error('未找到测试用例');
    process.exit(1);
  }

  ensureDir(args.output);

  // 认证
  const authHeaders = await getAuth(suites[0].auth, args);

  const allResults = [];
  for (const suite of suites) {
    console.log(`\n📁 套件: ${suite.name}`);
    const suiteResults = [];
    for (const test of suite.tests) {
      // engine 过滤
      if (args.engine !== 'auto' && test.engine !== args.engine) {
        suiteResults.push({ skipped: true, success: false, error: 'engine filtered', assertionFailures: [], duration: 0 });
        console.log(`  ⏭ 跳过: ${test.name} (engine=${test.engine})`);
        continue;
      }

      let attempt = 0;
      let result;
      while (attempt <= args.retry) {
        attempt++;
        console.log(`  ▶ 执行: ${test.name} (engine=${test.engine}, attempt=${attempt})`);
        const start = Date.now();
        if (test.engine === 'lightpanda') {
          result = await runLightPanda(test, suite.baseUrl, authHeaders, args.output);
        } else {
          result = await runChrome(test, suite.baseUrl, authHeaders, args.output);
        }
        result.duration = Date.now() - start;
        result.assertionFailures = evaluateAssertions(test, result);
        if (result.success && result.assertionFailures.length === 0) break;
      }
      suiteResults.push(result);
      const ok = result.success && result.assertionFailures.length === 0;
      console.log(`    ${ok ? '✅' : '❌'} ${test.name} (${result.duration}ms)`);
      if (!ok && result.error) console.log(`    错误: ${result.error}`);
      if (!ok && result.assertionFailures.length) console.log(`    断言: ${result.assertionFailures.join('; ')}`);
    }
    allResults.push(suiteResults);
  }

  const report = generateReport(suites, allResults, args.output);
  console.log(`\n📊 报告已生成: ${report.reportPath}`);
  console.log(`   通过: ${report.passed} / ${report.total}, 失败: ${report.failed}`);

  process.exit(report.failed > 0 ? 1 : 0);
}

main().catch(e => {
  console.error(`\n💥 ${e.message}`);
  process.exit(1);
});
