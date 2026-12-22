/**
 * Finds engine plugins by name. An engine named "x" is the default export of
 * the package @esp-test-bench/engine-x; the core imports no engine directly.
 *
 * The package is looked up next to the core first, then in the project the
 * bench runs from (the current directory): the Python package carries the
 * core with the default engine, and other engines are installed with npm in
 * the project.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { EnginePlugin } from '@esp-test-bench/engine-api';

async function importEngine(packageName: string): Promise<{ default?: EnginePlugin }> {
  try {
    return await import(packageName);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    let path: string;
    try {
      path = createRequire(join(process.cwd(), 'package.json')).resolve(packageName);
    } catch {
      throw error;
    }
    return await import(pathToFileURL(path).href);
  }
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

export async function loadEngine(name: string): Promise<EnginePlugin> {
  if (!NAME.test(name)) throw new Error(`not an engine name: ${JSON.stringify(name)}`);
  const packageName = `@esp-test-bench/engine-${name}`;
  let mod: { default?: EnginePlugin };
  try {
    mod = await importEngine(packageName);
  } catch (error) {
    throw new Error(`engine ${name}: cannot load ${packageName} (is it installed?)`, { cause: error });
  }
  const plugin = mod.default;
  if (!plugin || typeof plugin.create !== 'function' || plugin.name !== name) {
    throw new Error(`${packageName} does not export an engine plugin named ${name}`);
  }
  return plugin;
}
