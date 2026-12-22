/**
 * The project's test CA and the certificates the bench's HTTPS services
 * present. The firmware's test build trusts this CA (esp_test_bench.h), so a
 * service is trusted exactly as a production server signed by a real CA is.
 *
 * Rules the firmware's TLS stack imposes (mbedTLS 2.28 in Arduino-ESP32 2.x):
 * - the CA is an X.509 v3 certificate with basicConstraints CA:TRUE;
 * - IP subjectAltNames are ignored, so a service reached by IP also gets
 *   that IP as a DNS name.
 *
 * Validity runs 2000-2099: firmware without a clock set must not see a
 * certificate as not yet valid, and fixed dates keep the files stable.
 */
import 'reflect-metadata';

import { webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as x509 from '@peculiar/x509';

import { withFileLock } from './lock.ts';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const NOT_BEFORE = new Date(Date.UTC(2000, 0, 1));
const NOT_AFTER = new Date(Date.UTC(2099, 11, 31, 23, 59, 59));

/** Where a project keeps what esp-test-bench generates for it. Not for version control. */
export function benchDir(project: string): string {
  return join(project, '.esp-test-bench');
}

export interface CertificateAndKey {
  /** PEM certificate. */
  cert: string;
  /** PEM PKCS#8 private key. */
  key: string;
}

export interface ProjectCa extends CertificateAndKey {
  /** Certificate for `hosts` (IPs or names), signed by this CA. Cached per host list. */
  issue(hosts: string[]): Promise<CertificateAndKey>;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

async function exportKey(key: CryptoKey): Promise<string> {
  const der = await webcrypto.subtle.exportKey('pkcs8', key as unknown as webcrypto.CryptoKey);
  return x509.PemConverter.encode(der, 'PRIVATE KEY');
}

async function importKey(pem: string): Promise<CryptoKey> {
  const der = x509.PemConverter.decode(pem)[0]!;
  return webcrypto.subtle.importKey('pkcs8', der, ALG, true, ['sign']) as unknown as Promise<CryptoKey>;
}

function serial(): string {
  // Positive, 16 bytes.
  const bytes = webcrypto.getRandomValues(new Uint8Array(16));
  bytes[0]! &= 0x7f;
  return Buffer.from(bytes).toString('hex');
}

async function createCa(commonName = 'esp-test-bench test CA'): Promise<CertificateAndKey> {
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']) as unknown as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    name: `CN=${commonName}, O=esp-test-bench`,
    notBefore: NOT_BEFORE,
    notAfter: NOT_AFTER,
    keys,
    signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { cert: cert.toString('pem'), key: await exportKey(keys.privateKey) };
}

async function issue(ca: CertificateAndKey, hosts: string[]): Promise<CertificateAndKey> {
  const caCert = new x509.X509Certificate(ca.cert);
  const caKey = await importKey(ca.key);
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']) as unknown as CryptoKeyPair;
  const names: x509.JsonGeneralName[] = [];
  for (const host of hosts) {
    names.push({ type: 'dns', value: host });
    if (IPV4.test(host)) names.push({ type: 'ip', value: host });
  }
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: `CN=${hosts[0] ?? 'esp-test-bench service'}`,
    issuer: caCert.subject,
    notBefore: NOT_BEFORE,
    notAfter: NOT_AFTER,
    publicKey: keys.publicKey,
    signingKey: caKey,
    signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension(names),
      await x509.AuthorityKeyIdentifierExtension.create(caCert),
    ],
  });
  // Present the chain: the leaf, then the CA.
  return { cert: cert.toString('pem') + '\n' + ca.cert, key: await exportKey(keys.privateKey) };
}

/** `pair` with an `issue` that caches one leaf per host list. */
function withIssue(pair: CertificateAndKey): ProjectCa {
  const leaves = new Map<string, Promise<CertificateAndKey>>();
  return {
    ...pair,
    issue(hosts: string[]) {
      const id = hosts.join(',');
      let leaf = leaves.get(id);
      if (!leaf) {
        leaf = issue(pair, hosts);
        leaves.set(id, leaf);
      }
      return leaf;
    },
  };
}

let foreign: Promise<ProjectCa> | undefined;

/**
 * A CA that no firmware trusts: made in memory once per host process, never
 * written anywhere, so it never reaches a build. For services that test that
 * the firmware refuses a server it should not trust.
 */
export function foreignCa(): Promise<ProjectCa> {
  foreign ??= createCa('esp-test-bench foreign CA').then(withIssue);
  return foreign;
}

const loaded = new Map<string, Promise<ProjectCa>>();

/** The project's CA: loaded from `.esp-test-bench/ca`, or created there the first time. */
export function projectCa(project: string): Promise<ProjectCa> {
  let ca = loaded.get(project);
  if (!ca) {
    ca = (async () => {
      const dir = join(benchDir(project), 'ca');
      const certPath = join(dir, 'ca.pem');
      const keyPath = join(dir, 'ca.key');
      // Parallel workers must all get the same CA: one creates it, the others read it.
      const pair = await withFileLock(join(benchDir(project), 'ca.lock'), async () => {
        if (existsSync(certPath) && existsSync(keyPath)) {
          return { cert: readFileSync(certPath, 'utf8'), key: readFileSync(keyPath, 'utf8') };
        }
        const created = await createCa();
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(benchDir(project), '.gitignore'), '# Generated by esp-test-bench; test-only keys.\n*\n');
        writeFileSync(keyPath, created.key, { mode: 0o600 });
        writeFileSync(certPath, created.cert);
        return created;
      });
      return withIssue(pair);
    })();
    loaded.set(project, ca);
  }
  return ca;
}

export interface FirmwareHeaderOptions {
  wifi: { ssid: string; password: string };
}

/**
 * Writes `.esp-test-bench/include/esp_test_bench.h` for the firmware's test
 * build: the bench's Wi-Fi network and the CA to trust. Rewritten only when
 * its content changes, so it does not force a rebuild.
 */
export async function writeFirmwareHeader(project: string, options: FirmwareHeaderOptions): Promise<string> {
  const ca = await projectCa(project);
  const c = (s: string) => JSON.stringify(s);
  const header = [
    '// Generated by esp-test-bench for the firmware\'s test build. Do not edit or commit.',
    '#pragma once',
    '',
    `#define ETB_WIFI_SSID ${c(options.wifi.ssid)}`,
    `#define ETB_WIFI_PASSWORD ${c(options.wifi.password)}`,
    '',
    '// The test CA that signs the bench\'s HTTPS services.',
    `static const char ETB_CA_PEM[] = R"PEM(${ca.cert.trim()}\n)PEM";`,
    '',
  ].join('\n');
  const dir = join(benchDir(project), 'include');
  const path = join(dir, 'esp_test_bench.h');
  if (!existsSync(path) || readFileSync(path, 'utf8') !== header) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, header);
  }
  return path;
}
