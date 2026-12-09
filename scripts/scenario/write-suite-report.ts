import fs from 'node:fs';
import path from 'node:path';
import { computeLiveDigests } from './lib/fingerprints.ts';
import type { FingerprintConfig } from './lib/fingerprints.ts';

interface ProjectManifest {
  fingerprints: FingerprintConfig;
  testProjects: Array<{ id: string; reportFile: string }>;
}

interface IncomingPayload {
  cases: Array<{
    scenarioId: string;
    caseKey: string;
    kind: string;
    status: 'passed' | 'failed';
    passedChecks: string[];
  }>;
  flows?: Array<{ flowId: string; status: 'passed' | 'failed' }>;
}

function main(): void {
  const projectId = process.argv[2];
  const runId = process.env.VERIFY_RUN_ID?.trim();
  if (!projectId || !runId) {
    process.exit(0);
  }

  const repoRoot = process.cwd();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'project.manifest.json'), 'utf8'),
  ) as ProjectManifest;
  const spec = manifest.testProjects.find((p) => p.id === projectId);
  if (!spec) {
    throw new Error(`未在 project.manifest.json 中找到工程：${projectId}`);
  }

  const stdinText = fs.readFileSync(0, 'utf8');
  const incoming = JSON.parse(stdinText) as IncomingPayload;
  const reportsDir = path.join(repoRoot, 'artifacts', runId, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, spec.reportFile);

  let mergedCases = incoming.cases;
  let mergedFlows = incoming.flows ?? [];

  if (fs.existsSync(reportPath)) {
    const existing = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
      cases?: IncomingPayload['cases'];
      flows?: IncomingPayload['flows'];
    };
    const caseMap = new Map<string, IncomingPayload['cases'][number]>();
    for (const c of existing.cases ?? []) {
      caseMap.set(`${c.scenarioId}:${c.caseKey}`, c);
    }
    for (const c of incoming.cases) {
      caseMap.set(`${c.scenarioId}:${c.caseKey}`, c);
    }
    mergedCases = Array.from(caseMap.values());

    const flowMap = new Map<string, { flowId: string; status: 'passed' | 'failed' }>();
    for (const f of existing.flows ?? []) {
      flowMap.set(f.flowId, f);
    }
    for (const f of incoming.flows ?? []) {
      flowMap.set(f.flowId, f);
    }
    mergedFlows = Array.from(flowMap.values());
  }

  const digests = computeLiveDigests(repoRoot, manifest.fingerprints);
  const report = {
    runId,
    projectId,
    partial: false,
    generatedAt: new Date().toISOString(),
    digests,
    cases: mergedCases,
    flows: mergedFlows,
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

main();
