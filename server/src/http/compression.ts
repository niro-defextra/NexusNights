import type { NextFunction, Request, Response } from 'express';
import zlib from 'node:zlib';

const SKIP_PREFIXES = [
  '/api/stream-proxy',
  '/api/provider-stream-proxy',
  '/api/images',
  '/api/stream/',
  '/api/avatar/',
  '/api/thumbs/',
  '/api/sprites/',
  '/hls/',
  '/downloads/',
  '/directed/',
];

const COMPRESSIBLE_RE = /(?:^text\/|application\/json|application\/javascript|text\/javascript|application\/xml|image\/svg\+xml|application\/vnd\.apple\.mpegurl)/i;

/**
 * Zero-dependency HTTP gzip/brotli compression middleware for JSON, VTT, HTML,
 * JS, and CSS responses >= 1 KB, bypassing already-compressed media streams.
 */
export function httpCompression(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (SKIP_PREFIXES.some((p) => req.path.startsWith(p))) return next();

  const ae = String(req.headers['accept-encoding'] || '');
  const algo: 'br' | 'gzip' | null = /\bbr\b/i.test(ae)
    ? 'br'
    : /\bgzip\b/i.test(ae)
      ? 'gzip'
      : null;
  if (!algo) return next();

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let passthrough = false;
  let decided = false;

  const shouldBypass = (): boolean => {
    if (res.headersSent) return true;
    if (res.getHeader('Content-Encoding')) return true;
    const ct = String(res.getHeader('Content-Type') || '');
    if (ct && !COMPRESSIBLE_RE.test(ct)) return true;
    const len = Number(res.getHeader('Content-Length') || 0);
    if (len > 0 && len < 1024) return true;
    return false;
  };

  res.write = ((chunk: any, encoding?: any, cb?: any): boolean => {
    if (passthrough) return origWrite(chunk, encoding, cb);
    if (!decided) {
      decided = true;
      if (shouldBypass()) {
        passthrough = true;
        return origWrite(chunk, encoding, cb);
      }
    }
    if (chunk !== undefined && chunk !== null) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      chunks.push(buf);
      totalBytes += buf.length;
      // Avoid buffering very large streaming bodies (>4 MB)
      if (totalBytes > 4 * 1024 * 1024) {
        passthrough = true;
        const combined = Buffer.concat(chunks);
        chunks.length = 0;
        return origWrite(combined, cb);
      }
    }
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  }) as Response['write'];

  res.end = ((chunk?: any, encoding?: any, cb?: any): Response => {
    if (typeof chunk === 'function') {
      cb = chunk;
      chunk = undefined;
    } else if (typeof encoding === 'function') {
      cb = encoding;
      encoding = undefined;
    }

    if (passthrough) {
      return origEnd(chunk, encoding, cb);
    }

    if (chunk !== undefined && chunk !== null) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      chunks.push(buf);
      totalBytes += buf.length;
    }

    const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks.length = 0;

    if (body.length < 1024 || shouldBypass()) {
      return origEnd(body, cb);
    }

    const compress = algo === 'br'
      ? (b: Buffer, done: (err: Error | null, out: Buffer) => void) =>
          zlib.brotliCompress(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }, done)
      : (b: Buffer, done: (err: Error | null, out: Buffer) => void) => zlib.gzip(b, { level: 6 }, done);

    compress(body, (err, compressed) => {
      if (err || res.headersSent) {
        return origEnd(body, cb);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', algo);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      return origEnd(compressed, cb);
    });
    return res;
  }) as Response['end'];

  next();
}
