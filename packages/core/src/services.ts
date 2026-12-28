/**
 * Services the firmware talks to over the network, run inside the bench's
 * process. A firmware connection reaches a service as a Node.js Duplex
 * stream, so Node's own TLS and HTTP code serve it: no sockets, no ports on
 * the host, and the answer lands within the same bench step.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import { TLSSocket, createSecureContext } from 'node:tls';

import type { Microseconds } from '@esp-test-bench/engine-api';

import type { BenchRecord } from './recording.ts';

export interface ServiceContext {
  now(): Microseconds;
  record(record: BenchRecord): void;
}

export interface TcpService {
  readonly name: string;
  /** Whether this service answers a connection to `ip:port`. */
  matches(ip: string, port: number): boolean;
  /** Serve one connection; `socket` carries the firmware's bytes. */
  connect(socket: Duplex, context: ServiceContext): void;
  /** Whether it takes new connections now; a service that does not is refused, as a closed port is. Default: yes. */
  accepting?(): boolean;
  /** Called after every bench step, for timeouts in emulated time. */
  tick?(context: ServiceContext): void;
}

export interface UdpService {
  readonly name: string;
  matches(ip: string, port: number): boolean;
  /** Answer one datagram; every `reply` goes back to the sender. */
  receive(data: Uint8Array, reply: (data: Uint8Array) => void, context: ServiceContext): void;
}

export type Service = TcpService | UdpService;

export function isUdpService(service: Service): service is UdpService {
  return 'receive' in service;
}

export interface Endpoint {
  /** Only connections to this IP; any IP if left out. */
  ip?: string;
  port: number;
}

function matcher(at: Endpoint) {
  return (ip: string, port: number) => port === at.port && (at.ip === undefined || at.ip === ip);
}

export interface TlsOptions {
  /** PEM certificate chain the service presents. */
  cert: string | Buffer;
  key: string | Buffer;
  /** OpenSSL cipher list, to pin what the firmware must negotiate. */
  ciphers?: string;
  maxVersion?: 'TLSv1.2' | 'TLSv1.3';
}

export interface HttpServiceOptions extends Endpoint {
  name: string;
  tls?: TlsOptions;
  handler: (request: IncomingMessage & { body: string }, response: ServerResponse) => void;
}

/**
 * An HTTP or HTTPS service. Each request is recorded with its body before
 * the handler sees it.
 */
export function httpService(options: HttpServiceOptions): TcpService {
  const secureContext = options.tls ? createSecureContext(options.tls) : undefined;
  let context: ServiceContext | undefined;
  const server = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (c: Buffer) => chunks.push(c));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(request.headers)) {
        if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
      }
      context?.record({ at: context.now(), kind: 'http_request', service: options.name,
        method: request.method ?? '', path: request.url ?? '', headers, body });
      options.handler(Object.assign(request, { body }), response);
    });
  });
  // Emulated firmware is slow in host terms; never time a connection out on the host clock.
  server.keepAliveTimeout = 0;
  server.headersTimeout = 0;
  server.requestTimeout = 0;

  return {
    name: options.name,
    matches: matcher(options),
    connect(socket, ctx) {
      context = ctx;
      const stream = secureContext ? new TLSSocket(socket, { isServer: true, secureContext }) : socket;
      if (stream instanceof TLSSocket) {
        let secure = false;
        stream.once('secure', () => { secure = true; });
        stream.on('error', (error: NodeJS.ErrnoException) => {
          // A handshake the firmware broke off, such as for an untrusted certificate.
          if (!secure) {
            ctx.record({ at: ctx.now(), kind: 'tls_handshake_failed', service: options.name,
              reason: error.code ?? error.message });
          }
          socket.destroy();
        });
      }
      server.emit('connection', stream);
    },
  };
}

/** A TCP service that answers each line with `reply(line)`. */
export function lineService(options: Endpoint & { name: string; reply: (line: string) => string }): TcpService {
  return {
    name: options.name,
    matches: matcher(options),
    connect(socket) {
      let buffered = '';
      socket.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        let nl;
        while ((nl = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, nl);
          buffered = buffered.slice(nl + 1);
          socket.write(options.reply(line) + '\n');
        }
      });
      socket.on('end', () => socket.end());
    },
  };
}

export function udpService(options: Endpoint & { name: string; reply: (data: Uint8Array) => Uint8Array }): UdpService {
  return {
    name: options.name,
    matches: matcher(options),
    receive(data, reply) {
      reply(options.reply(data));
    },
  };
}

export interface DnsServiceOptions {
  name?: string;
  /** IPv4 address of each name the bench knows, such as `{ "api.example.com": "198.51.100.1" }`. */
  hosts: Record<string, string>;
}

const DNS_TYPES: Record<number, string> = { 1: 'A', 5: 'CNAME', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV',
  65: 'HTTPS', 255: 'ANY' };

/** Name and type of the first question in a DNS query, or undefined if it is not one. */
export function parseDnsQuestion(query: Uint8Array): { name: string; type: number; end: number } | undefined {
  if (query.length < 12 || (query[2]! & 0x80) !== 0 || ((query[4]! << 8) | query[5]!) < 1) return undefined;
  const labels: string[] = [];
  let i = 12;
  for (;;) {
    const length = query[i];
    if (length === undefined || (length & 0xc0) !== 0) return undefined; // no compression in a question
    i++;
    if (length === 0) break;
    if (i + length > query.length) return undefined;
    labels.push(new TextDecoder().decode(query.subarray(i, i + length)));
    i += length;
  }
  if (i + 4 > query.length) return undefined;
  return { name: labels.join('.').toLowerCase(), type: (query[i]! << 8) | query[i + 1]!, end: i + 4 };
}

/**
 * The bench's DNS server: on port 53 of any address, because firmware asks
 * whichever server DHCP or its own code names. A name in `hosts` gets its
 * address; any other name gets "no such name" at once, so the firmware does
 * not wait seconds for an answer that will never come. Every query is
 * recorded as a `dns` record.
 */
export function dnsService(options: DnsServiceOptions): UdpService {
  const hosts = new Map(Object.entries(options.hosts).map(([name, ip]) => [name.toLowerCase(), ip]));
  const name = options.name ?? 'dns';
  return {
    name,
    matches: (_ip, port) => port === 53,
    receive(query, reply, context) {
      const question = parseDnsQuestion(query);
      if (!question) return;
      const ip = hosts.get(question.name);
      const answer = ip !== undefined && (question.type === 1 || question.type === 255) ? ip : undefined;
      context.record({ at: context.now(), kind: 'dns', name: question.name,
        type: DNS_TYPES[question.type] ?? String(question.type), answer: answer ?? null, known: ip !== undefined });
      const head = Buffer.from(query.subarray(0, question.end));
      const recursionDesired = head[2]! & 0x01;
      head[2] = 0x84 | recursionDesired; // a response, authoritative
      head[3] = 0x80 | (ip === undefined ? 3 : 0); // recursion available; NXDOMAIN for a name the bench lacks
      head.writeUInt16BE(1, 4);
      head.writeUInt16BE(answer ? 1 : 0, 6);
      head.writeUInt16BE(0, 8);
      head.writeUInt16BE(0, 10);
      if (!answer) return reply(head);
      const record = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...answer.split('.').map(Number)]);
      reply(Buffer.concat([head, record]));
    },
  };
}

/** Seconds from the NTP era (1900) to the Unix epoch (1970). */
const NTP_UNIX_OFFSET_S = 2_208_988_800;

export interface SntpServiceOptions extends Endpoint {
  name: string;
  /** What the server's clock reads, in Unix ms, at emulated time `now`. */
  clock(now: Microseconds): number;
  /** Whether it answers; a server that does not still records the query. */
  answering?(): boolean;
}

/**
 * An (S)NTP server: answers a client request with the time of `clock`.
 * Every request is recorded as an `ntp` record with the time it was given.
 */
export function sntpService(options: SntpServiceOptions): UdpService {
  return {
    name: options.name,
    matches: matcher(options),
    receive(query, reply, context) {
      const mode = query[0]! & 0x07;
      if (query.length < 48 || mode !== 3) return; // client requests only
      const answering = options.answering?.() ?? true;
      const ms = options.clock(context.now());
      context.record({ at: context.now(), kind: 'ntp', service: options.name, time: answering ? ms : null });
      if (!answering) return;
      const r = Buffer.alloc(48);
      const version = (query[0]! >> 3) & 0x07;
      r[0] = (version << 3) | 4; // no leap warning, the client's version, server mode
      r[1] = 1; // stratum 1: a primary reference
      r[2] = query[2]!; // poll interval as asked
      r[3] = 0xec; // precision 2^-20 s
      r.write('ETB', 12, 'latin1'); // reference id
      const stamp = (offset: number) => {
        r.writeUInt32BE((Math.floor(ms / 1000) + NTP_UNIX_OFFSET_S) >>> 0, offset);
        r.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 2 ** 32) >>> 0, offset + 4);
      };
      stamp(16); // reference
      Buffer.from(query.subarray(40, 48)).copy(r, 24); // originate: the client's transmit time
      stamp(32); // receive
      stamp(40); // transmit
      reply(r);
    },
  };
}
