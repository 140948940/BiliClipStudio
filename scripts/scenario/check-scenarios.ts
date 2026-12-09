import fs from 'node:fs';
import path from 'node:path';
import { computeLiveDigests } from './lib/fingerprints.ts';
import type { FingerprintConfig, LiveDigests } from './lib/fingerprints.ts';

interface GateConfig {
  specRoots: string[];
  excludePathSegments: string[];
  patterns: {
    scenarioId: string;
    flowId: string;
    caseKey: string;
    checkpointKey: string;
  };
  reportsDirTemplate: string;
}

interface TestProjectSpec {
  id: string;
  class: 'unit' | 'integration' | 'platform';
  runner: 'vitest' | 'cargo' | 'pytest';
  reportFile: string;
}

interface ProjectManifest {
  testProjects: TestProjectSpec[];
  fingerprints: FingerprintConfig;
}

interface VerificationCaseSpec {
  key: string;
  kind: 'module' | 'behavior' | 'engineering';
  requiredIn: string[];
  checks: string[];
}

interface VerificationBlock {
  formatVersion: number;
  checkpoints: Record<string, string>;
  cases: VerificationCaseSpec[];
  blockedBy: string[];
}

interface ScenarioEntry {
  scenarioId: string;
  title: string;
  file: string;
  verification: VerificationBlock;
}

interface FlowEntry {
  flowId: string;
  name: string;
  scenarios: string[];
  stages: string[];
  requiredIn: string[];
  file: string;
}

interface ReportCaseResult {
  scenarioId: string;
  caseKey: string;
  kind?: string;
  status: 'passed' | 'failed';
  passedChecks: string[];
  flowIds?: string[];
}

interface SuiteReport {
  runId: string;
  projectId: string;
  partial?: boolean;
  digests: LiveDigests;
  cases: ReportCaseResult[];
  flows?: Array<{ flowId: string; status: 'passed' | 'failed' }>;
}

interface GateIssue {
  rule: string;
  target: string;
  message: string;
}

const REPO_ROOT = process.cwd();

function collectSpecFiles(roots: string[], excludeSegments: string[]): string[] {
  const excluded = new Set(excludeSegments);
  const files: string[] = [];

  const walk = (absDir: string): void => {
    if (!fs.existsSync(absDir)) {
      return;
    }
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (excluded.has(entry.name)) {
        continue;
      }
      const next = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(next);
      } else if (entry.isFile() && entry.name === 'spec.md') {
        files.push(path.relative(REPO_ROOT, next).split(path.sep).join('/'));
      }
    }
  };

  for (const root of roots) {
    walk(path.resolve(REPO_ROOT, root));
  }
  return files.sort((a, b) => a.localeCompare(b));
}

function parseMarkdownSpec(
  relFile: string,
  content: string,
  config: GateConfig,
  projectMap: Map<string, TestProjectSpec>,
  issues: GateIssue[],
): { scenarios: ScenarioEntry[]; flows: FlowEntry[] } {
  const scenarios: ScenarioEntry[] = [];
  const flows: FlowEntry[] = [];

  const scenarioIdRegex = new RegExp(config.patterns.scenarioId);
  const flowIdRegex = new RegExp(config.patterns.flowId);
  const caseKeyRegex = new RegExp(config.patterns.caseKey);
  const checkpointKeyRegex = new RegExp(config.patterns.checkpointKey);

  const lines = content.split(/\r?\n/);
  let inRequirement = false;
  let currentScenario: { id: string; title: string; startLine: number; bodyLines: string[] } | null =
    null;

  const flushScenario = (): void => {
    if (!currentScenario) {
      return;
    }
    const body = currentScenario.bodyLines.join('\n');
    const blocks = Array.from(body.matchAll(/```json\s+verification\s*\r?\n([\s\S]*?)```/g));
    if (blocks.length !== 1) {
      issues.push({
        rule: 'single-verification-block',
        target: `${relFile}:${currentScenario.id}`,
        message: `场景 ${currentScenario.id} 必须且仅包含 1 个 json verification 块，当前数量为 ${blocks.length}。`,
      });
      currentScenario = null;
      return;
    }

    try {
      const parsed = JSON.parse(blocks[0][1] ?? '') as VerificationBlock;
      if (parsed.formatVersion !== 2) {
        issues.push({
          rule: 'verification-format-version',
          target: currentScenario.id,
          message: `formatVersion 必须为 2。`,
        });
      }
      const checkpointKeys = Object.keys(parsed.checkpoints ?? {});
      if (checkpointKeys.length === 0) {
        issues.push({
          rule: 'verification-checkpoints',
          target: currentScenario.id,
          message: 'checkpoints 不能为空。',
        });
      }
      for (const ck of checkpointKeys) {
        if (!checkpointKeyRegex.test(ck)) {
          issues.push({
            rule: 'checkpoint-key-pattern',
            target: `${currentScenario.id}:${ck}`,
            message: `检查点键名 ${ck} 不符合正则 ${config.patterns.checkpointKey}。`,
          });
        }
      }

      const seenCaseKeys = new Set<string>();
      for (const c of parsed.cases ?? []) {
        if (!caseKeyRegex.test(c.key)) {
          issues.push({
            rule: 'case-key-pattern',
            target: `${currentScenario.id}:${c.key}`,
            message: `用例 key ${c.key} 不符合正则 ${config.patterns.caseKey}。`,
          });
        }
        if (seenCaseKeys.has(c.key)) {
          issues.push({
            rule: 'duplicate-case-key',
            target: `${currentScenario.id}:${c.key}`,
            message: `同一场景下存在重复用例 key：${c.key}。`,
          });
        }
        seenCaseKeys.add(c.key);

        for (const ck of c.checks ?? []) {
          if (!Object.prototype.hasOwnProperty.call(parsed.checkpoints ?? {}, ck)) {
            issues.push({
              rule: 'unknown-checkpoint-ref',
              target: `${currentScenario.id}:${c.key}`,
              message: `引用了未在 checkpoints 中定义的检查点：${ck}。`,
            });
          }
        }

        for (const projId of c.requiredIn ?? []) {
          const proj = projectMap.get(projId);
          if (!proj) {
            issues.push({
              rule: 'unknown-test-project',
              target: `${currentScenario.id}:${c.key}`,
              message: `requiredIn 引用了未在 project.manifest.json 中声明的测试工程：${projId}。`,
            });
            continue;
          }
          if (c.kind === 'module' && proj.class !== 'unit') {
            issues.push({
              rule: 'kind-project-mismatch',
              target: `${currentScenario.id}:${c.key}`,
              message: `module 用例仅允许声明在 unit 工程中，不能放入 ${projId} (${proj.class})。`,
            });
          }
          if ((c.kind === 'behavior' || c.kind === 'engineering') && proj.class === 'unit') {
            issues.push({
              rule: 'kind-project-mismatch',
              target: `${currentScenario.id}:${c.key}`,
              message: `${c.kind} 用例不得由 unit 工程 (${projId}) 替代。`,
            });
          }
        }
      }

      scenarios.push({
        scenarioId: currentScenario.id,
        title: currentScenario.title,
        file: relFile,
        verification: parsed,
      });
    } catch (err) {
      issues.push({
        rule: 'verification-json-parse',
        target: currentScenario.id,
        message: `verification JSON 解析失败：${String(err)}`,
      });
    }
    currentScenario = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (/^###\s+Requirement:/.test(line)) {
      flushScenario();
      inRequirement = true;
      continue;
    }
    if (/^##\s+/.test(line)) {
      flushScenario();
      inRequirement = false;
      continue;
    }
    const scnMatch = line.match(/^####\s+Scenario:\s+(\S+)\s*(.*)$/);
    if (scnMatch) {
      flushScenario();
      const id = scnMatch[1] ?? '';
      const title = (scnMatch[2] ?? '').trim();
      if (!scenarioIdRegex.test(id)) {
        issues.push({
          rule: 'scenario-id-pattern',
          target: `${relFile}:L${i + 1}`,
          message: `Scenario ID "${id}" 不符合正则 ${config.patterns.scenarioId}。`,
        });
      }
      currentScenario = { id, title, startLine: i + 1, bodyLines: [] };
      continue;
    }

    // 解析 FLOW ID 表（必须位于 ### Requirement: 正文内）
    if (/^\|\s*FLOW ID\s*\|/.test(line)) {
      flushScenario();
      if (!inRequirement) {
        issues.push({
          rule: 'flow-table-location',
          target: `${relFile}:L${i + 1}`,
          message: 'FLOW ID 表必须放置在 ### Requirement: 正文内部。',
        });
      }
      let rowIdx = i + 2; // 跳过表头分隔线
      while (rowIdx < lines.length && (lines[rowIdx] ?? '').trim().startsWith('|')) {
        const cols = (lines[rowIdx] ?? '')
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((s) => s.trim());
        const flowId = cols[0] ?? '';
        const name = cols[1] ?? '';
        const scnList = (cols[2] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const stages = (cols[3] ?? '')
          .split('->')
          .map((s) => s.trim())
          .filter(Boolean);
        const requiredIn = (cols[4] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

        if (!flowIdRegex.test(flowId)) {
          issues.push({
            rule: 'flow-id-pattern',
            target: `${relFile}:L${rowIdx + 1}`,
            message: `FLOW ID "${flowId}" 不符合正则 ${config.patterns.flowId}。`,
          });
        }
        for (const projId of requiredIn) {
          const proj = projectMap.get(projId);
          if (!proj || proj.class === 'unit') {
            issues.push({
              rule: 'flow-project-class',
              target: flowId,
              message: `FLOW ${flowId} 的必过测试工程 ${projId} 必须为已声明的 integration 或 platform 工程。`,
            });
          }
        }
        flows.push({ flowId, name, scenarios: scnList, stages, requiredIn, file: relFile });
        rowIdx += 1;
      }
      i = rowIdx - 1;
      continue;
    }

    if (currentScenario) {
      currentScenario.bodyLines.push(line);
    }
  }
  flushScenario();

  return { scenarios, flows };
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const inventoryOnly = args.has('--inventory');

  const manifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'project.manifest.json'), 'utf8'),
  ) as ProjectManifest;
  const config = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'scenario-gate.config.json'), 'utf8'),
  ) as GateConfig;

  const projectMap = new Map<string, TestProjectSpec>();
  for (const p of manifest.testProjects) {
    projectMap.set(p.id, p);
  }

  const issues: GateIssue[] = [];
  const specFiles = collectSpecFiles(config.specRoots, config.excludePathSegments);
  const allScenarios: ScenarioEntry[] = [];
  const allFlows: FlowEntry[] = [];
  const seenScenarioIds = new Set<string>();
  const seenFlowIds = new Set<string>();

  for (const relFile of specFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, relFile), 'utf8');
    const { scenarios, flows } = parseMarkdownSpec(relFile, content, config, projectMap, issues);

    for (const s of scenarios) {
      if (seenScenarioIds.has(s.scenarioId)) {
        issues.push({
          rule: 'unique-scenario-id',
          target: s.scenarioId,
          message: `存在重复 Scenario ID：${s.scenarioId} (${relFile})。`,
        });
      }
      seenScenarioIds.add(s.scenarioId);
      allScenarios.push(s);
    }

    for (const f of flows) {
      if (seenFlowIds.has(f.flowId)) {
        issues.push({
          rule: 'unique-flow-id',
          target: f.flowId,
          message: `存在重复 FLOW ID：${f.flowId} (${relFile})。`,
        });
      }
      seenFlowIds.add(f.flowId);
      allFlows.push(f);
    }
  }

  for (const f of allFlows) {
    for (const scnId of f.scenarios) {
      if (!seenScenarioIds.has(scnId)) {
        issues.push({
          rule: 'flow-scenario-ref',
          target: f.flowId,
          message: `FLOW ${f.flowId} 引用了未注册的 Scenario ID：${scnId}。`,
        });
      }
    }
  }

  const liveDigests = computeLiveDigests(REPO_ROOT, manifest.fingerprints);

  if (inventoryOnly) {
    const ok = issues.length === 0;
    console.log(
      JSON.stringify(
        {
          mode: 'inventory',
          ok,
          specFiles: specFiles.length,
          scenarios: allScenarios.length,
          flows: allFlows.length,
          digests: liveDigests,
          issues,
        },
        null,
        2,
      ),
    );
    process.exit(ok ? 0 : 1);
  }

  // 全量报告对账模式（要求 VERIFY_RUN_ID）
  const runId = process.env.VERIFY_RUN_ID?.trim();
  if (!runId) {
    issues.push({
      rule: 'verify-run-id-required',
      target: 'env',
      message: '非 --inventory 模式下必须设置 VERIFY_RUN_ID 环境变量。',
    });
    console.log(JSON.stringify({ mode: 'reconcile', ok: false, issues }, null, 2));
    process.exit(1);
  }

  const reportsDir = path.resolve(
    REPO_ROOT,
    config.reportsDirTemplate.replace('<VERIFY_RUN_ID>', runId),
  );

  // 计算本次活跃规范所需覆盖的测试工程集合
  const requiredProjects = new Set<string>();
  for (const s of allScenarios) {
    for (const c of s.verification.cases) {
      for (const projId of c.requiredIn) {
        requiredProjects.add(projId);
      }
    }
  }
  for (const f of allFlows) {
    for (const projId of f.requiredIn) {
      requiredProjects.add(projId);
    }
  }

  const loadedReports = new Map<string, SuiteReport>();
  for (const projId of requiredProjects) {
    const proj = projectMap.get(projId);
    if (!proj) {
      continue;
    }
    const reportPath = path.join(reportsDir, proj.reportFile);
    if (!fs.existsSync(reportPath)) {
      issues.push({
        rule: 'missing-suite-report',
        target: projId,
        message: `缺少测试工程 ${projId} 的批次报告：${path.relative(REPO_ROOT, reportPath)}。`,
      });
      continue;
    }
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as SuiteReport;
    if (report.partial) {
      issues.push({
        rule: 'partial-report-rejected',
        target: projId,
        message: `拒绝不完整（partial: true）的测试报告：${projId}。`,
      });
    }
    if (report.runId !== runId) {
      issues.push({
        rule: 'run-id-mismatch',
        target: projId,
        message: `报告 runId (${report.runId}) 与当前 VERIFY_RUN_ID (${runId}) 不一致。`,
      });
    }
    const digestKeys: Array<keyof LiveDigests> = [
      'sourceDigest',
      'specDigest',
      'contractDigest',
      'fixtureDigest',
    ];
    for (const dk of digestKeys) {
      if (report.digests?.[dk] !== liveDigests[dk]) {
        issues.push({
          rule: 'stale-digest',
          target: `${projId}:${dk}`,
          message: `报告 ${projId} 的 ${dk} 已过期（源码/规范/契约/夹具已变更，请重新运行统一批次验证）。`,
        });
      }
    }
    loadedReports.set(projId, report);
  }

  // 对账每个 Scenario 与其检查点
  let scenariosPassed = 0;
  for (const s of allScenarios) {
    let scenarioOk = true;
    if ((s.verification.blockedBy ?? []).length > 0) {
      scenarioOk = false;
      issues.push({
        rule: 'scenario-blocked',
        target: s.scenarioId,
        message: `场景存在未解除阻塞项：${s.verification.blockedBy.join(', ')}。`,
      });
    }

    for (const c of s.verification.cases) {
      for (const projId of c.requiredIn) {
        const report = loadedReports.get(projId);
        if (!report) {
          scenarioOk = false;
          continue;
        }
        const matched = report.cases.find(
          (rc) => rc.scenarioId === s.scenarioId && rc.caseKey === c.key,
        );
        if (!matched || matched.status !== 'passed') {
          scenarioOk = false;
          issues.push({
            rule: 'missing-or-failed-case',
            target: `${s.scenarioId}:${c.key}@${projId}`,
            message: `用例未在 ${projId} 报告中通过。`,
          });
          continue;
        }
        const passedSet = new Set(matched.passedChecks ?? []);
        for (const reqCheck of c.checks) {
          if (!passedSet.has(reqCheck)) {
            scenarioOk = false;
            issues.push({
              rule: 'missing-checkpoint',
              target: `${s.scenarioId}:${c.key}:${reqCheck}@${projId}`,
              message: `缺少必需检查点证明：${reqCheck}。`,
            });
          }
        }
        for (const actualCheck of passedSet) {
          if (!Object.prototype.hasOwnProperty.call(s.verification.checkpoints, actualCheck)) {
            scenarioOk = false;
            issues.push({
              rule: 'ghost-checkpoint',
              target: `${s.scenarioId}:${c.key}:${actualCheck}@${projId}`,
              message: `发现未在 OpenSpec 中注册的幽灵检查点：${actualCheck}。`,
            });
          }
        }
      }
    }
    if (scenarioOk) {
      scenariosPassed += 1;
    }
  }

  // 对账每个 FLOW
  let flowsPassed = 0;
  for (const f of allFlows) {
    let flowOk = true;
    for (const projId of f.requiredIn) {
      const report = loadedReports.get(projId);
      if (!report) {
        flowOk = false;
        continue;
      }
      const matched = (report.flows ?? []).find((rf) => rf.flowId === f.flowId);
      if (!matched || matched.status !== 'passed') {
        flowOk = false;
        issues.push({
          rule: 'missing-or-failed-flow',
          target: `${f.flowId}@${projId}`,
          message: `端到端流程 ${f.flowId} 未在 ${projId} 报告中通过。`,
        });
      }
    }
    if (flowOk) {
      flowsPassed += 1;
    }
  }

  const ok =
    issues.length === 0 &&
    scenariosPassed === allScenarios.length &&
    flowsPassed === allFlows.length;

  console.log(
    JSON.stringify(
      {
        mode: 'reconcile',
        runId,
        ok,
        scenarios: { passed: scenariosPassed, required: allScenarios.length },
        flows: { passed: flowsPassed, required: allFlows.length },
        digests: liveDigests,
        issues,
      },
      null,
      2,
    ),
  );
  process.exit(ok ? 0 : 1);
}

main();
