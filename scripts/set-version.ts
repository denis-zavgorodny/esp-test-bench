/**
 * Sets one version on every package: the npm packages, their dependencies on
 * each other, and the Python package. Usage: node scripts/set-version.ts 0.2.0
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = ['engine-api', 'engine-esp-emu-wasm', 'core', 'conformance'];

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+([.-]?(a|b|rc|alpha|beta)\.?\d+)?$/.test(version)) {
  console.error('usage: node scripts/set-version.ts <major.minor.patch>');
  process.exit(2);
}

for (const name of PACKAGES) {
  const path = join(ROOT, 'packages', name, 'package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = version;
  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    if (dep.startsWith('@esp-test-bench/')) manifest.dependencies[dep] = version;
  }
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
}

const pyproject = join(ROOT, 'python', 'pyproject.toml');
writeFileSync(pyproject, readFileSync(pyproject, 'utf8').replace(/^version\s*=\s*"[^"]*"/m, `version = "${version}"`));
console.log(`version ${version}; run npm install to update package-lock.json`);
