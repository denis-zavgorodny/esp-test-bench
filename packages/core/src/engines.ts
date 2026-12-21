/**
 * Finds engine plugins by name. An engine named "x" is the default export of
 * the package @esp-test-bench/engine-x; the core imports no engine directly.
 */
import type { EnginePlugin } from '@esp-test-bench/engine-api';

const NAME = /^[a-z0-9][a-z0-9-]*$/;

export async function loadEngine(name: string): Promise<EnginePlugin> {
  if (!NAME.test(name)) throw new Error(`not an engine name: ${JSON.stringify(name)}`);
  const packageName = `@esp-test-bench/engine-${name}`;
  let mod: { default?: EnginePlugin };
  try {
    mod = await import(packageName);
  } catch (error) {
    throw new Error(`engine ${name}: cannot load ${packageName} (is it installed?)`, { cause: error });
  }
  const plugin = mod.default;
  if (!plugin || typeof plugin.create !== 'function' || plugin.name !== name) {
    throw new Error(`${packageName} does not export an engine plugin named ${name}`);
  }
  return plugin;
}
