import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { foreignCa, projectCa } from '../src/ca.ts';

const leafOf = (chain: string) => new X509Certificate(chain.split(/(?=-----BEGIN CERTIFICATE-----)/)[0]!);

test('a foreign CA signs certificates that the project CA does not', async () => {
  const project = mkdtempSync(join(tmpdir(), 'etb-ca-'));
  try {
    const trusted = new X509Certificate((await projectCa(project)).cert);
    const foreign = await foreignCa();
    const leaf = leafOf((await foreign.issue(['10.0.2.1'])).cert);

    assert.ok(leaf.verify(new X509Certificate(foreign.cert).publicKey), 'signed by the foreign CA');
    assert.ok(!leaf.verify(trusted.publicKey), 'not by the project CA');
    assert.ok(leaf.checkIP('10.0.2.1'));
    assert.match(new X509Certificate(foreign.cert).subject, /foreign CA/);
    assert.equal(await foreignCa(), foreign, 'one per host process');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
