import type { BridgeErrorCode, BridgeErrorShape } from '@inspector/protocol';

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }

  toShape(): BridgeErrorShape {
    return { code: this.code, message: this.message };
  }
}

function readStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const anyErr = err as Record<string, unknown>;
  if (typeof anyErr.status === 'number') return anyErr.status;
  const response = anyErr.response as Record<string, unknown> | undefined;
  if (response && typeof response.status === 'number') return response.status;
  return undefined;
}

function readMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'Unknown error';
  }
}

/** Translate arbitrary errors thrown by @opencode/client into bridge error shapes. */
export function toBridgeError(err: unknown): BridgeError {
  if (err instanceof BridgeError) return err;

  const message = readMessage(err);
  const status = readStatus(err);
  const haystack = message.toLowerCase();

  if (status === 401 || status === 403 || /unauthori[sz]ed|authentication required/.test(haystack)) {
    return new BridgeError('opencode_auth_required', 'OpenCode menolak autentikasi bridge.');
  }
  if (/session.*not\s*found|sessionnotfound/.test(haystack) || (status === 404 && /session/.test(haystack))) {
    return new BridgeError('session_not_found', 'Session OpenCode tidak ditemukan.');
  }
  if (/unsupported\s*model|model.*not\s*found|modelnotfound/.test(haystack)) {
    return new BridgeError('model_unavailable', 'Model tidak tersedia di OpenCode.');
  }
  if (/agent.*not\s*found|agentnotfound/.test(haystack)) {
    return new BridgeError('bad_request', 'Agent tidak tersedia di OpenCode.');
  }
  if (/provider.*not\s*found|providernotfound|auth(?:entication)?\s*(?:required|failed)|no credentials|api key/i.test(haystack)) {
    return new BridgeError('opencode_auth_required', 'Provider memerlukan autentikasi di OpenCode.');
  }
  if (/session.*busy|sessionbusy/.test(haystack)) {
    return new BridgeError('internal', 'Session sedang sibuk. Coba lagi sebentar.');
  }
  if (/abort|timeout|timed out/.test(haystack)) {
    return new BridgeError('timeout', 'Permintaan ke OpenCode melewati batas waktu.');
  }
  if (/fetch failed|econnrefused|connection refused|unable to connect|service unavailable/.test(haystack)) {
    return new BridgeError('opencode_unavailable', 'OpenCode tidak dapat dihubungi.');
  }
  if (/unsupported|not implemented/.test(haystack)) {
    return new BridgeError('not_supported', message.slice(0, 300));
  }
  return new BridgeError('internal', message.slice(0, 500) || 'Terjadi kesalahan internal bridge.');
}
