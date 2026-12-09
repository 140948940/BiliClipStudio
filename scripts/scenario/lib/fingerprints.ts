import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 项目清单中定义的指纹输入集合。 */
export interface FingerprintConfig {
  sourceInputs: string[];
  specInputs: string[];
  contractInputs: string[];
  fixtureInputs: string[];
}

/** 单次验证批次对应的四类实时 SHA-256 摘要。 */
export interface LiveDigests {
  sourceDigest: string;
  specDigest: string;
  contractDigest: string;
  fixtureDigest: string;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'target',
  '.git',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  'artifacts',
  'archive',
  'asr_whisper_base',
  'qwen3_asr_0.6b',
  'qwen3_asr_1.7b',
  'qwen3_forced_aligner_0.6b',
]);

const IGNORED_BINARY_EXTS = new Set(['.onnx', '.bin', '.npz', '.pt', '.pth', '.ckpt', '.safetensors']);

/** 递归收集给定路径下的所有文件，返回按 POSIX 相对路径字典序排列的结果。 */
export function collectSortedFiles(repoRoot: string, inputPaths: string[]): string[] {
  const results = new Set<string>();

  const walk = (absPath: string): void => {
    if (!fs.existsSync(absPath)) {
      return;
    }
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      if (IGNORED_BINARY_EXTS.has(ext)) {
        return;
      }
      const rel = path.relative(repoRoot, absPath).split(path.sep).join('/');
      results.add(rel);
      return;
    }
    if (!stat.isDirectory()) {
      return;
    }
    const entries = fs.readdirSync(absPath, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      walk(path.join(absPath, entry.name));
    }
  };

  for (const relInput of inputPaths) {
    walk(path.resolve(repoRoot, relInput));
  }

  return Array.from(results).sort((a, b) => a.localeCompare(b));
}

/** 计算一组相对路径文件内容的确定性 SHA-256 摘要。 */
export function computeFilesDigest(repoRoot: string, inputPaths: string[]): string {
  const files = collectSortedFiles(repoRoot, inputPaths);
  const hash = createHash('sha256');
  if (files.length === 0) {
    hash.update('__EMPTY_INPUT_SET__');
    return hash.digest('hex');
  }
  for (const relPath of files) {
    const absPath = path.resolve(repoRoot, relPath);
    const content = fs.readFileSync(absPath);
    hash.update(relPath);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** 从 project.manifest.json 配置计算当前仓库的四类实时摘要。 */
export function computeLiveDigests(repoRoot: string, config: FingerprintConfig): LiveDigests {
  return {
    sourceDigest: computeFilesDigest(repoRoot, config.sourceInputs),
    specDigest: computeFilesDigest(repoRoot, config.specInputs),
    contractDigest: computeFilesDigest(repoRoot, config.contractInputs),
    fixtureDigest: computeFilesDigest(repoRoot, config.fixtureInputs),
  };
}
