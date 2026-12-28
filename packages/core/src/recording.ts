/**
 * The recording: everything that happened on the bench, on the emulated-time
 * axis. Its format belongs to esp-test-bench, not to any engine; matchers,
 * reports and BDD steps read only this.
 */
import type { Microseconds, Pin } from '@esp-test-bench/engine-api';

export type BenchRecord =
  | { at: Microseconds; kind: 'uart'; port: number; line: string }
  | { at: Microseconds; kind: 'pin'; pin: Pin; level: boolean; by: 'firmware' | 'bench' }
  | { at: Microseconds; kind: 'uart_in'; port: number; text: string }
  | { at: Microseconds; kind: 'restart'; reason: string }
  | { at: Microseconds; kind: 'fault'; report: string }
  | { at: Microseconds; kind: 'engine_log'; level: string; text: string }
  | { at: Microseconds; kind: 'tcp_open'; flow: number; ip: string; port: number; accepted: boolean }
  | { at: Microseconds; kind: 'tcp_close'; flow: number; by: 'firmware' | 'bench'; reset: boolean }
  | { at: Microseconds; kind: 'udp'; ip: string; port: number; bytes: number }
  /** A DNS query the bench answered: `answer` is null for a name it does not know or a type it has no record of. */
  | { at: Microseconds; kind: 'dns'; name: string; type: string; answer: string | null; known: boolean }
  | { at: Microseconds; kind: 'http_request'; service: string; method: string; path: string;
      headers: Record<string, string>; body: string }
  | { at: Microseconds; kind: 'phase'; phase: string }
  | { at: Microseconds; kind: 'note'; text: string }
  /** An NTP request: `time` is the Unix ms the server answered with, null if it did not answer. */
  | { at: Microseconds; kind: 'ntp'; service: string; time: number | null }
  | { at: Microseconds; kind: 'tls_handshake_failed'; service: string; reason: string }
  /** MQTT (see mqtt.ts): `payload` is null, and `payload_hex` holds the bytes, when it is not UTF-8. */
  | { at: Microseconds; kind: 'mqtt_connect'; service: string; client_id: string; protocol: string; clean: boolean;
      keepalive_s: number; username: string | null; will: MqttRecordedWill | null; return_code: number }
  | { at: Microseconds; kind: 'mqtt_disconnect'; service: string; client_id: string; reason: string }
  /** A message the broker took in: from the firmware, the bench (`client_id` null), or a will it sent on a client's behalf. */
  | { at: Microseconds; kind: 'mqtt_publish'; service: string; by: 'firmware' | 'bench' | 'will';
      client_id: string | null; topic: string; payload: string | null; payload_hex?: string; qos: number;
      retain: boolean; dup?: boolean }
  /** A message the broker sent to a client: `retain` is set for a retained one sent on subscribing. */
  | { at: Microseconds; kind: 'mqtt_delivered'; service: string; client_id: string; topic: string;
      payload: string | null; payload_hex?: string; qos: number; retain: boolean }
  /** One filter of a SUBSCRIBE: `granted` is the QoS the broker gave, 128 if it refused the filter. */
  | { at: Microseconds; kind: 'mqtt_subscribe'; service: string; client_id: string; filter: string; qos: number;
      granted: number }
  | { at: Microseconds; kind: 'mqtt_unsubscribe'; service: string; client_id: string; filters: string[] }
  | { at: Microseconds; kind: 'mqtt_ping'; service: string; client_id: string }
  | { at: Microseconds; kind: 'mqtt_protocol_error'; service: string; client_id: string | null; reason: string }
  /** A virtual part plugged in: `module` is the name of one the engine ships, or a file of the test's own. */
  | { at: Microseconds; kind: 'part_add'; name: string; module: string; pins: Record<string, number>; addr?: number }
  /** What the bench did to a part: an interaction ("press") or a value ("set:temperature=21.5"). */
  | { at: Microseconds; kind: 'part_input'; name: string; input: string }
  | { at: Microseconds; kind: 'power'; on: boolean }
  | { at: Microseconds; kind: 'reset' };

export interface MqttRecordedWill {
  topic: string;
  payload: string | null;
  payload_hex?: string;
  qos: number;
  retain: boolean;
}

export type RecordKind = BenchRecord['kind'];
export type RecordOf<K extends RecordKind> = Extract<BenchRecord, { kind: K }>;

export class Recording {
  readonly records: BenchRecord[] = [];

  add(record: BenchRecord): void {
    this.records.push(record);
  }

  of<K extends RecordKind>(kind: K): RecordOf<K>[] {
    return this.records.filter((r): r is RecordOf<K> => r.kind === kind);
  }

  /** Records from `from` on, by emulated time. */
  since(from: Microseconds): BenchRecord[] {
    return this.records.filter((r) => r.at >= from);
  }

  /** Records that describe the firmware's behaviour: engine diagnostics left out. */
  behaviour(): BenchRecord[] {
    return this.records.filter((r) => r.kind !== 'engine_log');
  }

  /**
   * Whether two runs behaved the same: the same records in the same order,
   * each at most `toleranceUs` apart in time.
   *
   * Runs are not identical to the microsecond: a TLS handshake takes a few
   * milliseconds more or less each time, because the server's ECDHE key is
   * random and the firmware's computation depends on it.
   */
  compare(other: Recording, toleranceUs: Microseconds,
    normalize: (r: BenchRecord) => BenchRecord = maskLogTimestamps): RecordingComparison {
    const a = this.behaviour().map(normalize);
    const b = other.behaviour().map(normalize);
    let maxDriftUs = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i];
      const y = b[i];
      if (!x || !y) {
        return { same: false, maxDriftUs, index: i, reason: `one run has ${a.length} records, the other ${b.length}`,
          left: x, right: y };
      }
      const { at: atX, ...restX } = x;
      const { at: atY, ...restY } = y;
      if (JSON.stringify(restX) !== JSON.stringify(restY)) {
        return { same: false, maxDriftUs, index: i, reason: 'different records', left: x, right: y };
      }
      const drift = Math.abs(atX - atY);
      maxDriftUs = Math.max(maxDriftUs, drift);
      if (drift > toleranceUs) {
        return { same: false, maxDriftUs, index: i,
          reason: `${(drift / 1000).toFixed(3)} ms apart, tolerance ${(toleranceUs / 1000).toFixed(3)} ms`,
          left: x, right: y };
      }
    }
    return { same: true, maxDriftUs };
  }
}

/**
 * The firmware's own log timestamps move with the run's timing, so they are
 * masked before two runs are compared: ESP-IDF's "I (1555) tag:" and the
 * "[      1555]" style. Pass `(r) => r` to compare them as printed.
 */
export function maskLogTimestamps(record: BenchRecord): BenchRecord {
  if (record.kind !== 'uart') return record;
  const line = record.line
    .replace(/^([EWIDV]) \(\d+\)/, '$1 (#)')
    .replace(/^\[\s*\d+\]/, '[#]');
  return line === record.line ? record : { ...record, line };
}

export type RecordingComparison =
  | { same: true; maxDriftUs: Microseconds }
  | { same: false; maxDriftUs: Microseconds; index: number; reason: string; left?: BenchRecord; right?: BenchRecord };
