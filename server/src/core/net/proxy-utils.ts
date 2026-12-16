import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';

export interface SplitFetchOptions {
  connectMs?: number;
  inactivityMs?: number;
  maxTotalMs?: number;
  clientSignal?: AbortSignal;
}

export interface SplitFetchResult {
  response: globalThis.Response;
  resetInactivity: () => void;
  clearTimers: () => void;
  abortController: AbortController;
}

export async function cancelBodySafely(res: { body?: ReadableStream<Uint8Array> | null } | null | undefined): Promise<void> {
  if (!res?.body) return;
  try {
    await res.body.cancel();
  } catch {
    /* ignore */
  }
}

/**
 * Fetch an upstream URL with separate connect-header and body-inactivity timeouts.
 * Prevents Node's single-shot AbortSignal.timeout from killing active slow large segment transfers
 * while still failing fast on dead TCP connects or stalled upstream sockets.
 */
export async function fetchWithSplitTimeout(
  url: string,
  init: { method?: string; headers: Record<string, string>; redirect?: 'follow' | 'error' | 'manual' },
  opts: SplitFetchOptions = {},
): Promise<SplitFetchResult> {
  const connectMs = opts.connectMs ?? 9000;
  const inactivityMs = opts.inactivityMs ?? 16000;
  const maxTotalMs = opts.maxTotalMs ?? 75000;
  const abortController = new AbortController();

  const onClientAbort = () => abortController.abort(new Error('Client disconnected'));
  if (opts.clientSignal) {
    if (opts.clientSignal.aborted) {
      abortController.abort(opts.clientSignal.reason);
    } else {
      opts.clientSignal.addEventListener('abort', onClientAbort, { once: true });
    }
  }

  let phaseTimer: ReturnType<typeof setTimeout> | null = null;
  const maxTimer = setTimeout(() => {
    abortController.abort(new Error(`Max transfer duration (${maxTotalMs}ms) exceeded`));
  }, maxTotalMs);
  maxTimer.unref?.();

  const clearTimers = () => {
    if (phaseTimer) {
      clearTimeout(phaseTimer);
      phaseTimer = null;
    }
    clearTimeout(maxTimer);
    if (opts.clientSignal) {
      opts.clientSignal.removeEventListener('abort', onClientAbort);
    }
  };

  const resetInactivity = () => {
    if (phaseTimer) {
      clearTimeout(phaseTimer);
      phaseTimer = null;
    }
    if (!abortController.signal.aborted && inactivityMs > 0) {
      phaseTimer = setTimeout(() => {
        abortController.abort(new Error(`Upstream body stalled (${inactivityMs}ms)`));
      }, inactivityMs);
      phaseTimer.unref?.();
    }
  };

  phaseTimer = setTimeout(() => {
    abortController.abort(new Error(`Upstream connect timeout (${connectMs}ms)`));
  }, connectMs);
  phaseTimer.unref?.();

  try {
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: init.headers,
      redirect: init.redirect ?? 'follow',
      signal: abortController.signal,
    });
    resetInactivity();
    return { response, resetInactivity, clearTimers, abortController };
  } catch (err) {
    clearTimers();
    throw err;
  }
}

/**
 * Zero-copy Web ReadableStream -> Express Response pipeline with automatic backpressure
 * and client disconnect teardown.
 */
export async function pipeWebBodyToResponse(
  body: ReadableStream<Uint8Array>,
  _req: Request,
  res: Response,
  onCleanup?: () => void,
): Promise<void> {
  const nodeStream = Readable.fromWeb(body as any);
  const onClose = () => {
    if (!res.writableFinished) {
      onCleanup?.();
      if (!nodeStream.destroyed) nodeStream.destroy();
    }
  };
  res.once('close', onClose);
  try {
    await pipeline(nodeStream, res);
  } catch (err: any) {
    if (err?.code === 'ERR_STREAM_PREMATURE_CLOSE' || res.writableFinished || res.destroyed) {
      return;
    }
    throw err;
  } finally {
    onCleanup?.();
    res.off('close', onClose);
  }
}
