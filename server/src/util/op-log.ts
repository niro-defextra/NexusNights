export type OpLogLevel = 'info' | 'warn' | 'error';

export interface OpLogEntry {
  id: number;
  at: number;
  level: OpLogLevel;
  scope: string;
  message: string;
  meta?: Record<string, string | number | boolean | null>;
}

const MAX_OP_LOGS = 200;
const SENSITIVE_KEY_RE = /(token|secret|cookie|password|authorization|jwt|session)/i;

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, string | number | boolean | null> | undefined {
  if (!meta) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

class OperationalLogBuffer {
  private seq = 0;
  private entries: OpLogEntry[] = [];

  record(level: OpLogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
    const entry: OpLogEntry = {
      id: ++this.seq,
      at: Date.now(),
      level,
      scope: scope.slice(0, 48),
      message: message.slice(0, 400),
      meta: sanitizeMeta(meta),
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_OP_LOGS) {
      this.entries.shift();
    }
  }

  recent(limit = 100): OpLogEntry[] {
    const n = Math.max(1, Math.min(MAX_OP_LOGS, limit));
    return this.entries.slice(-n).reverse();
  }

  clear(): void {
    this.entries = [];
  }
}

export const opLog = new OperationalLogBuffer();
