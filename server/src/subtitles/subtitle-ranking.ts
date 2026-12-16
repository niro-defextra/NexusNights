import type { SubtitleResult } from './types';

export interface ReleaseAnalysis {
  score: number;
  releaseType?: string;
  fps?: number;
  isCamOrTs: boolean;
  isForcedOnly: boolean;
  isSyncedDigital: boolean;
}

const CAM_OR_TS_RE = /\b(?:cam|hdcam|camrip|hdts|telesync|pdvd|tc|telecine|scr|screener|dvdscr|r5|r6|workprint|wp|hqts|cam-?sync)\b/i;
const TS_ONLY_RE = /(?:^|[.\s_(-])ts(?:[.\s_)-]|$)/i;
const FORCED_RE = /\b(?:forced|foreign(?:[.\s_-]?parts)?)\b/i;
const WEBDL_OR_BLURAY_RE = /\b(?:web-?dl|webrip|web|bluray|blu-ray|bdrip|brrip|remux|nf|amzn|dsnp|atvp|hmax|max|hulu|pmtp|itunes|movies\.?anywhere)\b/i;
const HDTV_RE = /\b(?:hdtv|pdtv|tvrip)\b/i;
const HI_RES_RE = /\b(?:2160p|4k|1080p|720p)\b/i;
const TRUSTED_GROUPS_RE = /\b(?:ntb|flux|cmrg|evo|yify|yts|rarbg|psa|qxr|tigole|amzn|nf|sync|proper|repack)\b/i;
const FPS_25_RE = /\b(?:25\s*fps|25\.000|pal)\b/i;
const FPS_23976_RE = /\b(?:23\.976|23\.98|24\s*fps|24\.000|ntsc)\b/i;
const AI_OR_MT_RE = /\b(?:ai[-.\s_]?translat|machine[-.\s_]?translat|google[-.\s_]?translat|auto[-.\s_]?translat)\b/i;

/**
 * Inspect release filename/title tokens to distinguish frame-accurate digital masters
 * (WEB-DL, BluRay, 23.976fps) from off-sync CAM/TS/HDTV/PAL/AI subtitle files.
 */
export function analyzeSubtitleRelease(fileName: string, extraRelease?: string): ReleaseAnalysis {
  const combined = `${fileName || ''} ${extraRelease || ''}`.trim();
  const isWebOrBd = WEBDL_OR_BLURAY_RE.test(combined);
  const isCamOrTs = CAM_OR_TS_RE.test(combined) || (!isWebOrBd && TS_ONLY_RE.test(combined));
  const isForcedOnly = FORCED_RE.test(combined);
  const isHdtv = HDTV_RE.test(combined);
  const hasHiRes = HI_RES_RE.test(combined);
  const hasTrustedGroup = TRUSTED_GROUPS_RE.test(combined);
  const is25Fps = FPS_25_RE.test(combined);
  const is23976 = FPS_23976_RE.test(combined);
  const isAiOrMt = AI_OR_MT_RE.test(combined);

  let releaseType: string | undefined;
  if (isCamOrTs) releaseType = 'CAM/TS';
  else if (/\b(?:bluray|blu-ray|bdrip|brrip|remux)\b/i.test(combined)) releaseType = 'BluRay';
  else if (/\bweb-?dl\b/i.test(combined)) releaseType = 'WEB-DL';
  else if (/\bwebrip\b/i.test(combined)) releaseType = 'WEBRip';
  else if (isWebOrBd) releaseType = 'WEB';
  else if (isHdtv) releaseType = 'HDTV';

  const fps = is23976 ? 23.976 : is25Fps ? 25 : undefined;

  let score = 50;
  if (isCamOrTs) score -= 75;
  if (isForcedOnly) score -= 35;
  if (isWebOrBd) score += 25;
  else if (isHdtv) score += 4;
  if (hasHiRes) score += 6;
  if (hasTrustedGroup) score += 8;
  if (is23976) score += 10;
  if (is25Fps) score -= 22;
  if (isAiOrMt) score -= 18;

  return {
    score,
    releaseType,
    fps,
    isCamOrTs,
    isForcedOnly,
    isSyncedDigital: isWebOrBd && !isCamOrTs && !is25Fps,
  };
}

/**
 * Compute an overall 0-100 timing & quality confidence score for a SubtitleResult.
 * Streaming providers almost always serve 23.976fps WEB-DL / BluRay encodes,
 * so clean WEB-DL / BluRay / 23.976fps / hash-matched subtitles rank highest.
 */
export function scoreSubtitleResult(
  item: SubtitleResult,
  releaseHint?: string,
): {
  syncScore: number;
  releaseType?: string;
  fps?: number;
} {
  const analysis = analyzeSubtitleRelease(item.fileName);
  let score = analysis.score;

  if (item.movieHashMatch) score += 25;
  if (item.trusted) score += 10;
  if (item.aiTranslated || item.machineTranslated) score -= 18;

  const fps = item.fps && item.fps > 0 ? item.fps : analysis.fps;
  if (fps) {
    if (Math.abs(fps - 23.976) < 0.06 || Math.abs(fps - 24) < 0.06) {
      score += 8;
    } else if (Math.abs(fps - 25) < 0.1) {
      score -= 22;
    }
  }

  if (releaseHint) {
    const streamInfo = analyzeSubtitleRelease(releaseHint);
    if (streamInfo.releaseType && analysis.releaseType === streamInfo.releaseType) {
      score += 12;
    }
    const hintTokens = releaseHint
      .toLowerCase()
      .split(/[\s._\-()[\]]+/)
      .filter((t) => t.length >= 3);
    const subLower = (item.fileName || '').toLowerCase();
    for (const tok of hintTokens) {
      if (subLower.includes(tok)) {
        score += 4;
      }
    }
  }

  if (item.hearingImpaired) score -= 3;

  // Popularity / community rating tie-breakers
  if (item.downloadCount > 0) {
    score += Math.min(10, Math.round(Math.log10(item.downloadCount + 1) * 2.2));
  }
  if (item.rating > 0) {
    score += Math.min(8, Math.round((item.rating / 10) * 8));
  }

  return {
    syncScore: Math.max(0, Math.min(100, Math.round(score))),
    releaseType: item.releaseType || analysis.releaseType,
    fps,
  };
}
