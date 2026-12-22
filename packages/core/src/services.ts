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
