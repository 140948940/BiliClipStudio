/** 单条 OpenSpec 绑定测试用例的执行上下文。 */
export interface ScenarioCaseContext {
  /** 执行并记录一条可证伪检查点断言，仅在回调正常完成时登记通过。 */
  checkpoint: (name: string, assertion: () => void | Promise<void>) => Promise<void>;
  /** 标记该用例同时证明的端到端 FLOW ID。 */
  recordFlow: (flowId: string) => void;
}

/** 绑定到 OpenSpec 的测试用例声明参数。 */
export interface DefineCaseOptions {
  scenarioId: string;
  caseKey: string;
  kind: 'module' | 'behavior' | 'engineering';
  flowIds?: string[];
  run: (ctx: ScenarioCaseContext) => void | Promise<void>;
}

/** 供 ScenarioReporter 收集的全局运行态记录。 */
export interface RecordedCaseEntry {
  scenarioId: string;
  caseKey: string;
  kind: 'module' | 'behavior' | 'engineering';
  status: 'passed' | 'failed';
  passedChecks: string[];
  flowIds: string[];
}

const GLOBAL_REGISTRY_KEY = '__BILICLIP_SCENARIO_RECORDS__';

function getGlobalRegistry(): RecordedCaseEntry[] {
  const g = globalThis as Record<string, unknown>;
  if (!Array.isArray(g[GLOBAL_REGISTRY_KEY])) {
    g[GLOBAL_REGISTRY_KEY] = [];
  }
  return g[GLOBAL_REGISTRY_KEY] as RecordedCaseEntry[];
}

/** 获取当前进程内已记录的所有场景用例结果（供 Reporter 汇总）。 */
export function drainRecordedCases(): RecordedCaseEntry[] {
  const list = getGlobalRegistry();
  const copy = [...list];
  list.length = 0;
  return copy;
}

/**
 * 声明并执行一条与 OpenSpec Scenario 强绑定的测试用例。
 * 搭配 Vitest `it(...)` 使用：`it('...', defineCase({ ... }))`。
 */
export function defineCase(options: DefineCaseOptions): () => Promise<void> {
  return async () => {
    const passedChecks: string[] = [];
    const flowSet = new Set<string>(options.flowIds ?? []);
    const ctx: ScenarioCaseContext = {
      checkpoint: async (name: string, assertion: () => void | Promise<void>) => {
        await assertion();
        if (!passedChecks.includes(name)) {
          passedChecks.push(name);
        }
      },
      recordFlow: (flowId: string) => {
        flowSet.add(flowId);
      },
    };

    try {
      await options.run(ctx);
      getGlobalRegistry().push({
        scenarioId: options.scenarioId,
        caseKey: options.caseKey,
        kind: options.kind,
        status: 'passed',
        passedChecks,
        flowIds: Array.from(flowSet),
      });
    } catch (error) {
      getGlobalRegistry().push({
        scenarioId: options.scenarioId,
        caseKey: options.caseKey,
        kind: options.kind,
        status: 'failed',
        passedChecks,
        flowIds: Array.from(flowSet),
      });
      throw error;
    }
  };
}
