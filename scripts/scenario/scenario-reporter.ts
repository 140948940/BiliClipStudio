import fs from 'node:fs';
import path from 'node:path';
import { computeLiveDigests } from './lib/fingerprints.ts';
import type { FingerprintConfig } from './lib/fingerprints.ts';
import { drainRecordedCases } from './define-case.ts';
import type { RecordedCaseEntry } from './define-case.ts';

interface ProjectManifest {
  fingerprints: FingerprintConfig;
  testProjects: Array<{ id: string; reportFile: string }>;
}

/**
 * 将一批场景用例结果与实时 SHA-256 指纹写入统一批次验收报告。
 * 可由 Vitest 自定义 Reporter 或测试收尾脚本调用。
 */
export function writeScenarioSuiteReport(
  projectId: string,
  entries?: RecordedCaseEntry[],
): string | null {
  const runId = process.env.VERIFY_RUN_ID?.trim();
  if (!runId) {
    return null;
  }

  const repoRoot = process.cwd();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'project.manifest.json'), 'utf8'),
  ) as ProjectManifest;
  const projectSpec = manifest.testProjects.find((p) => p.id === projectId);
  if (!projectSpec) {
    throw new Error(`未在 project.manifest.json 中找到测试工程：${projectId}`);
  }

  const cases = entries ?? drainRecordedCases();
  const flowStatusMap = new Map<string, 'passed' | 'failed'>();
  for (const item of cases) {
    for (const fid of item.flowIds) {
      const prev = flowStatusMap.get(fid);
      if (prev === 'failed' || item.status === 'failed') {
        flowStatusMap.set(fid, 'failed');
      } else {
        flowStatusMap.set(fid, 'passed');
      }
    }
  }

  const digests = computeLiveDigests(repoRoot, manifest.fingerprints);
  const reportsDir = path.join(repoRoot, 'artifacts', runId, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, projectSpec.reportFile);

  const payload = {
    runId,
    projectId,
    partial: false,
    generatedAt: new Date().toISOString(),
    digests,
    cases,
    flows: Array.from(flowStatusMap.entries()).map(([flowId, status]) => ({ flowId, status })),
  };

  fs.writeFileSync(reportPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return reportPath;
}

/** Vitest 自定义 Reporter 默认导出类，测试结束时自动将记录汇总落盘。 */
export default class ScenarioReporter {
  private readonly projectId: string;

  constructor(options?: { projectId?: string }) {
    this.projectId = options?.projectId ?? process.env.SCENARIO_PROJECT_ID ?? 'frontend-unit';
  }

  onFinished(): void {
    const records = drainRecordedCases();
    if (records.length > 0 && process.env.VERIFY_RUN_ID) {
      writeScenarioSuiteReport(this.projectId, records);
    }
  }
}
