import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const testsDir = path.join(rootDir, 'tests');
const firebaseStub = path.join(testsDir, 'helpers', 'firebase-stub.js');
const cloudflareWorkersStub = path.join(testsDir, 'helpers', 'cloudflare-workers-stub.js');

function collectTestFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'helpers') continue;
      out.push(...collectTestFiles(full));
    } else if (/\.(test)\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

const testFiles = collectTestFiles(testsDir);

if (testFiles.length === 0) {
  console.error('No test files found in tests/.');
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcane-vault-tests-'));

try {
  const builtFiles = [];
  for (let i = 0; i < testFiles.length; i++) {
    const file = testFiles[i];
    const relSlug = path
      .relative(testsDir, file)
      .replace(/[\\/]+/g, '_')
      .replace(/\.[^.]+$/, '');
    const outFile = path.join(tmpDir, `${i}_${relSlug}.mjs`);
    await esbuild.build({
      entryPoints: [file],
      outfile: outFile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      alias: {
        'firebase/app': firebaseStub,
        'firebase/app-check': firebaseStub,
        'firebase/auth': firebaseStub,
        'firebase/firestore': firebaseStub,
        'cloudflare:workers': cloudflareWorkersStub,
      },
      define: {
        'import.meta.env': '{}',
      },
    });
    builtFiles.push(outFile);
  }

  const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
    stdio: 'inherit',
    cwd: rootDir,
  });

  if (result.error) {
    console.error('Failed to spawn node --test:', result.error);
  }
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
