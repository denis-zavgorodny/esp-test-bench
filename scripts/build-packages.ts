/**
 * Builds what gets published, into build/:
 *
 *   build/npm/*.tgz      the npm packages, compiled to JavaScript
 *   build/python/*.whl   the Python package, with the core and the default
 *                        engine inside it, so `pip install esp-test-bench`
 *                        needs only Node.js on the machine
 *
 * In the repository the TypeScript sources run directly; Node.js does not run
 * TypeScript from node_modules, so the packages carry the compiled files.
 *
 * Usage: node scripts/build-packages.ts [--npm-only]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = join(ROOT, 'build');
const COMPILED = join(BUILD, 'packages');
const NPM_OUT = join(BUILD, 'npm');
const PYTHON_OUT = join(BUILD, 'python');

/** Published in dependency order; conformance is for engine authors. */
const PACKAGES = ['engine-api', 'engine-esp-emu-wasm', 'core', 'conformance'];
/** What the Python package carries: the host and the default engine. */
const BUNDLED = ['engine-api', 'engine-esp-emu-wasm', 'core'];
const REPOSITORY_URL = 'https://github.com/denis-zavgorodny/esp-test-bench';
const DOCS_URL = 'https://denis-zavgorodny.github.io/esp-test-bench/';
const REPOSITORY = { type: 'git', url: `git+${REPOSITORY_URL}.git` };

const windows = process.platform === 'win32';
function run(command: string, args: string[], cwd = ROOT): string {
  // npm is a .cmd on Windows, which only a shell can start.
  return execFileSync(command, args, { cwd, encoding: 'utf8', shell: windows, stdio: ['ignore', 'pipe', 'inherit'] });
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function version(): string {
  const versions = new Map<string, string>();
  for (const name of PACKAGES) versions.set(`@esp-test-bench/${name}`, readJson(join(ROOT, 'packages', name, 'package.json')).version);
  const python = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(ROOT, 'python', 'pyproject.toml'), 'utf8'))?.[1];
  versions.set('esp-test-bench (Python)', python ?? '?');
  const distinct = new Set(versions.values());
  if (distinct.size !== 1) {
    throw new Error(`the packages must share one version:\n${[...versions].map(([n, v]) => `  ${n} ${v}`).join('\n')}`);
  }
  return [...distinct][0]!;
}

/** The package.json that is published: compiled entry points, no workspace-only fields. */
function publishedManifest(name: string, source: any, v: string): any {
  const { private: _private, exports: _exports, scripts: _scripts, devDependencies: _dev, ...rest } = source;
  const manifest: any = {
    ...rest,
    version: v,
    repository: { ...REPOSITORY, directory: `packages/${name}` },
    engines: { node: '>=22.18' },
    exports: { '.': { types: './src/index.d.ts', default: './src/index.js' } },
    files: ['src/**/*.js', 'src/**/*.d.ts', 'README.md', 'LICENSE', 'NOTICE'],
    homepage: DOCS_URL,
    keywords: ['esp32', 'esp-idf', 'arduino', 'platformio', 'emulator', 'testing', 'e2e'],
    publishConfig: { access: 'public' },
  };
  if (name === 'conformance') {
    manifest.bin = { 'esp-test-bench-conformance': './src/cli.js' };
    manifest.files.push('firmware/*/platformio.ini', 'firmware/*/src/**');
  }
  return manifest;
}

function packageReadme(name: string, description: string): string {
  return `# ${name}\n\n${description}\n\nPart of [esp-test-bench](${REPOSITORY_URL}): end-to-end tests for ESP32 firmware `
    + `on a virtual bench. Unofficial, not affiliated with Espressif. Apache-2.0.\n`;
}

function buildNpm(v: string): string[] {
  rmSync(COMPILED, { recursive: true, force: true });
  rmSync(NPM_OUT, { recursive: true, force: true });
  mkdirSync(NPM_OUT, { recursive: true });
  run(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json']);

  const tarballs: string[] = [];
  for (const name of PACKAGES) {
    const dir = join(COMPILED, name);
    const source = readJson(join(ROOT, 'packages', name, 'package.json'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify(publishedManifest(name, source, v), null, 2) + '\n');
    for (const file of ['LICENSE', 'NOTICE']) cpSync(join(ROOT, file), join(dir, file));
    writeFileSync(join(dir, 'README.md'), packageReadme(`@esp-test-bench/${name}`, source.description));
    if (name === 'conformance') {
      cpSync(join(ROOT, 'packages', name, 'firmware'), join(dir, 'firmware'), {
        recursive: true,
        filter: (path) => !/[\\/]\.(pio|esp-test-bench)([\\/]|$)/.test(path),
      });
    }
    const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', NPM_OUT], dir))[0];
    tarballs.push(join(NPM_OUT, packed.filename));
    console.log(`npm     ${packed.filename}  ${packed.entryCount} files, ${(packed.size / 1024).toFixed(0)} KiB`);
  }
  return tarballs;
}

function buildPython(tarballs: string[]): void {
  const stage = join(BUILD, 'python-src');
  rmSync(stage, { recursive: true, force: true });
  rmSync(PYTHON_OUT, { recursive: true, force: true });
  cpSync(join(ROOT, 'python'), stage, {
    recursive: true,
    filter: (path) => !/[\\/](\.venv|__pycache__|[^\\/]*\.egg-info|build)([\\/]|$)/.test(path),
  });
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(ROOT, file), join(stage, file));

  // The core and the default engine, with their runtime dependencies, as an
  // npm project inside the Python package.
  const node = join(stage, 'src', 'esp_test_bench', '_node');
  mkdirSync(node, { recursive: true });
  writeFileSync(join(node, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2) + '\n');
  const bundled = tarballs.filter((t) => BUNDLED.some((name) => t.includes(`esp-test-bench-${name}-`)));
  run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', ...bundled], node);
  for (const extra of ['package.json']) rmSync(join(node, extra));

  mkdirSync(PYTHON_OUT, { recursive: true });
  run(process.env.PYTHON ?? (windows ? 'python' : 'python3'),
    ['-m', 'pip', 'wheel', '--no-deps', '--wheel-dir', PYTHON_OUT, stage]);
  for (const wheel of readdirSync(PYTHON_OUT)) console.log(`python  ${wheel}`);
}

const v = version();
const tarballs = buildNpm(v);
if (!process.argv.includes('--npm-only')) buildPython(tarballs);
if (!existsSync(NPM_OUT)) process.exit(1);
