import fs from 'node:fs';
import path from 'node:path';
import { collectSortedFiles } from './lib/fingerprints.ts';

interface ProjectManifest {
  limits: {
    maxComponentLines: number;
    ipcFacadeFile: string;
    rustCoreDir: string;
    forbiddenComponentImports: string[];
    forbiddenRustCoreSymbols: string[];
  };
}

interface ArchIssue {
  rule: string;
  file: string;
  message: string;
}

const REPO_ROOT = process.cwd();

/** 剥离单行与块级注释，避免 JSDoc 或 Rust 文档注释产生误报。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

/** 递归校验 JSON Schema 的每个 properties 属性是否均携带中文 description。 */
function checkSchemaDescriptions(
  schemaNode: unknown,
  fileRel: string,
  nodePath: string,
  issues: ArchIssue[],
): void {
  if (!schemaNode || typeof schemaNode !== 'object') {
    return;
  }
  const obj = schemaNode as Record<string, unknown>;
  if (obj.properties && typeof obj.properties === 'object') {
    const props = obj.properties as Record<string, unknown>;
    for (const [key, child] of Object.entries(props)) {
      const childPath = `${nodePath}.properties.${key}`;
      if (!child || typeof child !== 'object') {
        continue;
      }
      const desc = (child as Record<string, unknown>).description;
      if (typeof desc !== 'string' || desc.trim().length < 2 || !/[\u4e00-\u9fa5]/.test(desc)) {
        issues.push({
          rule: 'schema-chinese-description',
          file: fileRel,
          message: `属性 ${childPath} 缺少清晰中文 description。`,
        });
      }
      checkSchemaDescriptions(child, fileRel, childPath, issues);
    }
  }
  if (obj.items && typeof obj.items === 'object') {
    checkSchemaDescriptions(obj.items, fileRel, `${nodePath}.items`, issues);
  }
  if (obj.additionalProperties && typeof obj.additionalProperties === 'object') {
    checkSchemaDescriptions(
      obj.additionalProperties,
      fileRel,
      `${nodePath}.additionalProperties`,
      issues,
    );
  }
}

/** 剥离 Rust 文件中 `#[cfg(test)]` 之后的测试模块代码。 */
function stripRustTestSection(source: string): string {
  const idx = source.indexOf('#[cfg(test)]');
  return idx === -1 ? source : source.slice(0, idx);
}

function main(): void {
  const issues: ArchIssue[] = [];

  // 1. 校验核心治理与清单文件
  const claudePath = path.join(REPO_ROOT, 'CLAUDE.md');
  if (!fs.existsSync(claudePath)) {
    issues.push({ rule: 'baseline-files', file: 'CLAUDE.md', message: '缺少 CLAUDE.md 文件。' });
  } else {
    const firstLine = fs.readFileSync(claudePath, 'utf8').split(/\r?\n/)[0]?.trim();
    if (firstLine !== '@AGENTS.md') {
      issues.push({
        rule: 'claude-md-pointer',
        file: 'CLAUDE.md',
        message: 'CLAUDE.md 首行必须为 @AGENTS.md。',
      });
    }
  }

  const requiredFiles = [
    'AGENTS.md',
    'project.manifest.json',
    'project.manifest.schema.json',
    'scenario-gate.config.json',
    'scenario-gate.config.schema.json',
    'scripts/scenario/schemas/verification.schema.json',
    'scripts/scenario/schemas/flow.schema.json',
    'scripts/scenario/schemas/fixture.schema.json',
    '.prettierrc.json',
    'docs/baseline-mapping.md',
    'docs/scenario-template.md',
  ];

  for (const rel of requiredFiles) {
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      issues.push({ rule: 'baseline-files', file: rel, message: `缺少基线必需文件：${rel}` });
    }
  }

  // 2. 校验所有 JSON Schema 格式及中文 description
  const schemaFiles = requiredFiles.filter((f) => f.endsWith('.schema.json'));
  for (const rel of schemaFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as unknown;
      checkSchemaDescriptions(parsed, rel, '$', issues);
    } catch (err) {
      issues.push({
        rule: 'schema-json-parse',
        file: rel,
        message: `JSON Schema 解析失败：${String(err)}`,
      });
    }
  }

  const manifestAbs = path.join(REPO_ROOT, 'project.manifest.json');
  if (!fs.existsSync(manifestAbs)) {
    console.log(JSON.stringify({ ok: false, issues }, null, 2));
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8')) as ProjectManifest;

  // 3. 检查前端 src/ 代码规范与架构边界
  const srcFiles = collectSortedFiles(REPO_ROOT, ['src']).filter((f) => /\.(ts|tsx)$/.test(f));
  const facadeRel = manifest.limits.ipcFacadeFile.split('\\').join('/');

  for (const rel of srcFiles) {
    const abs = path.join(REPO_ROOT, rel);
    const raw = fs.readFileSync(abs, 'utf8');
    const lines = raw.split(/\r?\n/);

    // 组件行数 <= 300 红线
    if (rel.startsWith('src/components/') && rel.endsWith('.tsx')) {
      if (lines.length > manifest.limits.maxComponentLines) {
        issues.push({
          rule: 'max-component-lines',
          file: rel,
          message: `组件行数 ${lines.length} 超过上限 ${manifest.limits.maxComponentLines} 行。`,
        });
      }
    }

    // 禁止覆盖率忽略与 @ts-ignore
    if (/@ts-ignore\b/.test(raw)) {
      issues.push({ rule: 'no-ts-ignore', file: rel, message: '禁止使用 @ts-ignore。' });
    }
    if (/\b(?:v8|istanbul|c8)\s+ignore\b/.test(raw)) {
      issues.push({
        rule: 'no-coverage-ignore',
        file: rel,
        message: '禁止使用覆盖率跳过注释（v8/istanbul/c8 ignore）。',
      });
    }

    const stripped = stripComments(raw);

    // 禁止显式 any
    if (/(?::\s*any\b|\bas\s+any\b|<any>)/.test(stripped)) {
      issues.push({ rule: 'no-explicit-any', file: rel, message: '禁止使用显式 any 类型。' });
    }

    // 禁止空 catch
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(stripped)) {
      issues.push({ rule: 'no-empty-catch', file: rel, message: '禁止使用空 catch 代码块。' });
    }

    // 禁止 src/ 直接引入测试/演示夹具或硬编码演示 ID
    if (/(?:tests\/fixtures|demoSeed|clip-demo-001|团播双人叠麦高能瞬间|向晚清唱副歌)/.test(stripped)) {
      issues.push({
        rule: 'no-test-data-in-src',
        file: rel,
        message: '生产源码 src/ 严禁直接引用测试/演示数据，请通过 @biliclip/seed 注入。',
      });
    }

    // 唯一 IPC 门面检查
    if (rel !== facadeRel) {
      const importMatches = stripped.matchAll(
        /^\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
      );
      for (const m of importMatches) {
        const spec = m[1] ?? '';
        for (const prefix of manifest.limits.forbiddenComponentImports) {
          if (spec.startsWith(prefix)) {
            issues.push({
              rule: 'single-ipc-facade',
              file: rel,
              message: `禁止在 ${facadeRel} 之外直接导入 ${spec}。`,
            });
          }
        }
      }
    }
  }

  // 4. 检查 Rust src-tauri/src/core/ 无头化与非测试零 unwrap
  const rustCoreFiles = collectSortedFiles(REPO_ROOT, [manifest.limits.rustCoreDir]).filter((f) =>
    f.endsWith('.rs'),
  );
  for (const rel of rustCoreFiles) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const prodCode = stripComments(stripRustTestSection(raw));

    for (const sym of manifest.limits.forbiddenRustCoreSymbols) {
      const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`).test(prodCode)) {
        issues.push({
          rule: 'rust-core-headless',
          file: rel,
          message: `Rust core 目录禁止依赖桌面壳符号：${sym}。`,
        });
      }
    }

    if (/\.unwrap\s*\(\s*\)/.test(prodCode)) {
      issues.push({
        rule: 'rust-no-prod-unwrap',
        file: rel,
        message: 'Rust core 非测试代码禁止调用 .unwrap()，请使用 Result/? 与结构化错误。',
      });
    }
  }

  // 5. 检查 Python ai-worker/biliclip_ai 禁止裸 except:
  const pyFiles = collectSortedFiles(REPO_ROOT, ['ai-worker/biliclip_ai']).filter((f) =>
    f.endsWith('.py'),
  );
  for (const rel of pyFiles) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    if (/^\s*except\s*:/m.test(raw)) {
      issues.push({
        rule: 'python-no-bare-except',
        file: rel,
        message: 'Python 业务代码禁止使用裸 except:，请捕获明确异常类型。',
      });
    }
  }

  // 6. 检查已构建的 dist/assets 生产包严格零测试/演示数据残留
  const distAssetsDir = path.join(REPO_ROOT, 'dist', 'assets');
  if (fs.existsSync(distAssetsDir)) {
    const distJsFiles = collectSortedFiles(REPO_ROOT, ['dist/assets']).filter((f) => f.endsWith('.js'));
    for (const rel of distJsFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      if (/(?:clip-demo-001|clip-demo-002|团播双人叠麦高能瞬间|向晚清唱副歌|测试直播间 #7777)/.test(content)) {
        issues.push({
          rule: 'no-test-data-in-prod-bundle',
          file: rel,
          message: '生产打包产物 dist/ 中检测到测试/演示数据残留！',
        });
      }
    }
  }

  const ok = issues.length === 0;
  console.log(
    JSON.stringify(
      {
        ok,
        checked: {
          schemaFiles: schemaFiles.length,
          frontendFiles: srcFiles.length,
          rustCoreFiles: rustCoreFiles.length,
          pythonFiles: pyFiles.length,
        },
        issues,
      },
      null,
      2,
    ),
  );
  process.exit(ok ? 0 : 1);
}

main();
