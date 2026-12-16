/**
 * Streaming MPEG-TS PMT compactor & PNG-wrapped TS unwrapper.
 */

const MPEG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = (c & 0x80000000) ? ((c << 1) ^ 0x04c11db7) : (c << 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function mpegCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc << 8) ^ MPEG_CRC_TABLE[((crc >>> 24) ^ buf[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

function isAudioStreamType(stype: number): boolean {
  return stype === 0x0f || stype === 0x03 || stype === 0x04 || stype === 0x81 || stype === 0xcf || stype === 0xc1;
}

function isEnglishEsEntry(entry: Buffer): boolean {
  if (!isAudioStreamType(entry[0])) return false;
  let pos = 5;
  while (pos + 2 <= entry.length) {
    const tag = entry[pos];
    const dlen = entry[pos + 1];
    if (pos + 2 + dlen > entry.length) break;
    if (tag === 0x0a && dlen >= 3) {
      const iso = entry.subarray(pos + 2, pos + 5).toString('ascii').toLowerCase();
      if (iso === 'eng' || iso === 'en\0' || iso.startsWith('en')) return true;
    }
    pos += 2 + dlen;
  }
  return false;
}

/**
 * Creates a streaming 188-byte MPEG-TS PMT compactor & audio language normalizer.
 * 1) Reorders audio elementary streams so English ("eng") appears first in the PMT.
 * 2) Compacts oversized multi-packet PMTs (>183B) into 1 TS packet with a fresh CRC32
 *    and turns PUSI=0 continuation packets into Null PID 0x1FFF.
 */
export function createTsPmtSanitizer(): { push(chunk: Buffer): Buffer; flush(): Buffer } {
  let remainder: Buffer = Buffer.alloc(0);
  let pmtPid = -1;
  let compactedThisPmt = false;

  const processAligned = (buf: Buffer): Buffer => {
    let cloned: Buffer | null = null;
    const ensureWritable = (): Buffer => {
      if (!cloned) cloned = Buffer.from(buf);
      return cloned;
    };

    for (let off = 0; off + 188 <= buf.length; off += 188) {
      if (buf[off] !== 0x47) continue;
      const pusi = (buf[off + 1] & 0x40) !== 0;
      const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
      const afc = (buf[off + 3] >> 4) & 0x03;
      let payloadStart = off + 4;
      if (afc === 2) continue;
      if (afc === 3) payloadStart += 1 + buf[off + 4];
      if (payloadStart >= off + 188) continue;

      if (pid === 0 && pusi) {
        const secOff = payloadStart + 1 + buf[payloadStart];
        if (secOff + 12 <= off + 188) {
          const secLen = ((buf[secOff + 1] & 0x0f) << 8) | buf[secOff + 2];
          const patEnd = Math.min(off + 188, secOff + 3 + secLen - 4);
          for (let p = secOff + 8; p + 4 <= patEnd; p += 4) {
            if (((buf[p] << 8) | buf[p + 1]) !== 0) {
              pmtPid = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
              break;
            }
          }
        }
        continue;
      }

      if (pmtPid > 0 && pid === pmtPid) {
        if (!pusi) {
          if (compactedThisPmt) {
            const out = ensureWritable();
            out[off] = 0x47;
            out[off + 1] = 0x1f;
            out[off + 2] = 0xff;
            out[off + 3] = 0x10;
            out.fill(0xff, off + 4, off + 188);
          }
          continue;
        }

        compactedThisPmt = false;
        const secOff = payloadStart + 1 + buf[payloadStart];
        if (secOff + 12 > off + 188) continue;
        const secLen = ((buf[secOff + 1] & 0x0f) << 8) | buf[secOff + 2];
        const pktAvail = off + 188 - secOff;
        const isOversized = 3 + secLen > pktAvail;

        const progInfoLen = ((buf[secOff + 10] & 0x0f) << 8) | buf[secOff + 11];
        const esStart = secOff + 12 + progInfoLen;
        const parseLimit = isOversized ? (off + 188) : Math.min(off + 188, secOff + 3 + secLen - 4);

        const nonAudio: Buffer[] = [];
        const engAudio: Buffer[] = [];
        const otherAudio: Buffer[] = [];
        let firstAudioWasEng = true;
        let seenAudio = false;

        let esPos = esStart;
        while (esPos + 5 <= parseLimit) {
          const esInfoLen = ((buf[esPos + 3] & 0x0f) << 8) | buf[esPos + 4];
          const entryEnd = esPos + 5 + esInfoLen;
          if (entryEnd > parseLimit) break;
          const entry = buf.subarray(esPos, entryEnd);
          if (isAudioStreamType(entry[0])) {
            const isEng = isEnglishEsEntry(entry);
            if (!seenAudio) {
              seenAudio = true;
              firstAudioWasEng = isEng;
            }
            if (isEng) engAudio.push(entry);
            else otherAudio.push(entry);
          } else {
            nonAudio.push(entry);
          }
          esPos = entryEnd;
        }

        const needAudioReorder = engAudio.length > 0 && !firstAudioWasEng;
        if (!isOversized && !needAudioReorder) continue;

        const ordered = [...nonAudio, ...engAudio, ...otherAudio];
        const maxWriteEnd = off + 188 - 4;
        const out = ensureWritable();
        let writePos = esStart;
        for (const entry of ordered) {
          if (writePos + entry.length > maxWriteEnd) break;
          entry.copy(out, writePos);
          writePos += entry.length;
        }

        if (writePos > esStart) {
          const newSecLen = (writePos + 4) - (secOff + 3);
          out[secOff + 1] = (out[secOff + 1] & 0xf0) | ((newSecLen >> 8) & 0x0f);
          out[secOff + 2] = newSecLen & 0xff;
          const crc = mpegCrc32(out.subarray(secOff, writePos));
          out.writeUInt32BE(crc, writePos);
          out.fill(0xff, writePos + 4, off + 188);
          compactedThisPmt = isOversized;
        }
      }
    }
    return cloned || buf;
  };

  return {
    push(chunk: Buffer): Buffer {
      const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      const alignedLen = Math.floor(combined.length / 188) * 188;
      remainder = alignedLen < combined.length ? Buffer.from(combined.subarray(alignedLen)) : Buffer.alloc(0);
      if (alignedLen === 0) return Buffer.alloc(0);
      return processAligned(combined.subarray(0, alignedLen));
    },
    flush(): Buffer {
      const tail = remainder;
      remainder = Buffer.alloc(0);
      return tail;
    },
  };
}

/**
 * Unwraps PNG-disguised MPEG-TS segments carrying a custom "tsDa" chunk (e.g. planetaryodyssey CDN).
 * Strips the leading fake PNG header and trailing PNG CRC + IEND bytes when 0x47 TS sync aligns.
 */
export function unwrapPngWrappedTs(buf: Buffer): Buffer | null {
  if (buf.length < 72 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return null;
  }
  const tagIdx = buf.subarray(0, Math.min(buf.length, 512)).indexOf('tsDa');
  if (tagIdx < 4) return null;

  const tsLen = buf.readUInt32BE(tagIdx - 4);
  const dataStart = tagIdx + 4;
  if (tsLen <= 0 || dataStart + tsLen > buf.length) return null;
  if (buf[dataStart] !== 0x47) return null;

  return buf.subarray(dataStart, dataStart + tsLen);
}
