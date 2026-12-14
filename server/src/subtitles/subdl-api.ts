/**
 * SubDL API Client
 * Premier source for professional Arabic & global community subtitles.
 * Provides free TMDB search and in-memory ZIP subtitle extraction.
 */

import zlib from 'node:zlib';
import path from 'node:path';

export interface SubDLSubtitleItem {
  id: string;
  name: string;
  lang: string;
  release: string;
  author: string;
  downloadUrl: string;
}

const SUBTITLE_EXTS = new Set(['srt', 'vtt', 'ass', 'ssa']);
const ZIP_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const ZIP_MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

function decompressEntry(buf: Buffer, dataOffset: number, compressedSize: number, compression: number): Buffer | null {
  if (dataOffset < 0 || compressedSize <= 0 || dataOffset + compressedSize > buf.length) return null;
  const compressedData = buf.subarray(dataOffset, dataOffset + compressedSize);
  if (compression === 0) {
    return compressedData.length <= ZIP_MAX_OUTPUT_BYTES ? compressedData : null;
  }
  if (compression === 8) {
    try {
      return zlib.inflateRawSync(compressedData, { maxOutputLength: ZIP_MAX_OUTPUT_BYTES });
    } catch {
      return null;
    }
  }
  return null;
}

export function extractSubtitleFromZip(buf: Buffer): { data: Buffer; name: string } | null {
  // 1. Prefer Central Directory entries (handles bit-3 data-descriptor ZIPs where local compressedSize === 0)
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      const cdSize = buf.readUInt32LE(i + 12);
      const cdOffset = buf.readUInt32LE(i + 16);
      let pos = cdOffset;
      const cdEnd = Math.min(buf.length, cdOffset + cdSize);
      while (pos + 46 <= cdEnd) {
        if (buf[pos] !== 0x50 || buf[pos + 1] !== 0x4b || buf[pos + 2] !== 0x01 || buf[pos + 3] !== 0x02) break;
        const compression = buf.readUInt16LE(pos + 10);
        const compressedSize = buf.readUInt32LE(pos + 20);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localOffset = buf.readUInt32LE(pos + 42);
        const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        const fileName = path.basename(rawName);
        const ext = fileName.toLowerCase().split('.').pop();
        if (ext && SUBTITLE_EXTS.has(ext) && localOffset + 30 <= buf.length) {
          const lNameLen = buf.readUInt16LE(localOffset + 26);
          const lExtraLen = buf.readUInt16LE(localOffset + 28);
          const dataOffset = localOffset + 30 + lNameLen + lExtraLen;
          const data = decompressEntry(buf, dataOffset, compressedSize, compression);
          if (data) return { data, name: fileName };
        }
        pos += 46 + nameLen + extraLen + commentLen;
      }
      break;
    }
  }

  // 2. Fallback: scan local file headers
  let offset = 0;
  while (offset < buf.length - 30) {
    if (
      buf[offset] === 0x50 &&
      buf[offset + 1] === 0x4b &&
      buf[offset + 2] === 0x03 &&
      buf[offset + 3] === 0x04
    ) {
      const compression = buf.readUInt16LE(offset + 8);
      const compressedSize = buf.readUInt32LE(offset + 18);
      const fileNameLen = buf.readUInt16LE(offset + 26);
      const extraLen = buf.readUInt16LE(offset + 28);
      const rawFileName = buf
        .subarray(offset + 30, offset + 30 + fileNameLen)
        .toString('utf8');
      const dataOffset = offset + 30 + fileNameLen + extraLen;
      const fileName = path.basename(rawFileName);
      const ext = fileName.toLowerCase().split('.').pop();

      if (ext && SUBTITLE_EXTS.has(ext) && compressedSize > 0) {
        const data = decompressEntry(buf, dataOffset, compressedSize, compression);
        if (data) return { data, name: fileName };
      }
      offset = compressedSize > 0 ? dataOffset + compressedSize : dataOffset + 1;
    } else {
      offset++;
    }
  }
  return null;
}

export class SubDLAPI {
  private apiKey: string | null = process.env.SUBDL_API_KEY || null;

  setApiKey(key: string) {
    this.apiKey = key;
  }

  hasApiKey(): boolean {
    return Boolean(this.apiKey);
  }

  async search(params: {
    tmdbId: number;
    kind: 'movie' | 'series';
    season?: number;
    episode?: number;
    languages?: string; // e.g. "ar,en"
  }): Promise<SubDLSubtitleItem[]> {
    if (!this.apiKey) {
      return [];
    }

    try {
      const query = new URLSearchParams({
        api_key: this.apiKey,
        tmdb_id: String(params.tmdbId),
        type: params.kind === 'series' ? 'tv' : 'movie',
        subs_per_page: '25',
      });

      if (params.kind === 'series') {
        if (params.season != null) query.set('season_number', String(params.season));
        if (params.episode != null) query.set('episode_number', String(params.episode));
      }

      if (params.languages) {
        query.set('languages', params.languages.toUpperCase());
      }

      const url = `https://api.subdl.com/api/v1/subtitles?${query.toString()}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'NexusNight/1.0' },
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        return [];
      }

      const json = await res.json() as {
        status?: boolean;
        subtitles?: Array<{
          sd_id: number;
          name: string;
          lang: string;
          release_name: string;
          author: string;
          url: string;
        }>;
      };

      if (!json.status || !Array.isArray(json.subtitles)) {
        return [];
      }

      return json.subtitles.map((s) => ({
        id: `subdl_${s.sd_id}`,
        name: s.name || s.release_name || 'Arabic Subtitle',
        lang: (s.lang || 'ar').toLowerCase(),
        release: s.release_name || s.name || 'SubDL Release',
        author: s.author || 'SubDL',
        downloadUrl: `https://dl.subdl.com${s.url}`,
      }));
    } catch {
      return [];
    }
  }

  async downloadAndExtract(downloadUrl: string): Promise<Buffer | null> {
    try {
      const res = await fetch(downloadUrl, {
        headers: { 'User-Agent': 'NexusNight/1.0' },
        signal: AbortSignal.timeout(15000),
      });

      if (!res.ok) return null;
      const lenHeader = Number(res.headers.get('content-length') || 0);
      if (lenHeader > ZIP_MAX_DOWNLOAD_BYTES) return null;
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > ZIP_MAX_DOWNLOAD_BYTES) return null;
      const zipBuf = Buffer.from(arrayBuf);
      const extracted = extractSubtitleFromZip(zipBuf);
      return extracted ? extracted.data : null;
    } catch {
      return null;
    }
  }
}

export const subdlAPI = new SubDLAPI();
