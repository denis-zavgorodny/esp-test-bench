/** The reference firmware, built by the core's PlatformIO support. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FirmwareImage } from '@esp-test-bench/engine-api';
import { buildPlatformio } from '@esp-test-bench/core';

const FIRMWARE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'firmware');

export async function buildFirmware(name: string, env = 'esp32'): Promise<FirmwareImage> {
  return (await buildPlatformio({ kind: 'platformio', project: join(FIRMWARE_DIR, name), env })).image;
}
