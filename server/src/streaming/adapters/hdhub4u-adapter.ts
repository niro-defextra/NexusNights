/**
 * HDHub4u Direct-HTTP Streaming Provider Adapter
 *
 * Uses Pingora Typesense JSON search (exact IMDb ID + title fallback) paired with
 * HubDrive -> HubCloud and GreenMotors -> HubCloud extractors for 1080p/4K WEB-DL
 * movies and multi-season series. Strictly rejects CAM/HDTC/HDTS releases when
 * clean digital masters are available.
 */

import type { ProviderAdapter, ProviderMediaRequest, ProviderResult, ProviderSource } from '../types';
import {
  CHROME_UA,
  decodeHtmlEntities,
  getDynamicDomains,
  isCamRelease,
  isCloudflareChallengeHtml,
  isSimilarTitle,
  parseAudioTracks,
  parseSizeGb,
  providerFetchText,
  resolveHubCloud,
  resolveHubDriveToCloudUrl,
  resolveMediaMetadata,
  stripTags,
  unwrapRedirectUrl,
} from '../extractors/cloud-hosters';

interface PingoraHit {
  document?: {
    post_title?: string;
    permalink?: string;
    imdb_id?: string;
    category?: string[];
  };
}

interface HdhubCandidate {
  quality: string;
  label: string;
  href: string;
  score: number;
  isMkv: boolean;
  audioTracks: Array<{ language: string; label: string }>;
}

async function searchPingora(
  hdhub4uOrigin: string,
  titles: string[],
  imdbId: string | undefined,
  kind: 'movie' | 'series',
  targetYear: number | null,
  season: number,
): Promise<{ url: string | null; postTitle: string; reason?: string }> {
  const attempts: Array<{ q: string; queryBy: string }> = [];
  if (imdbId) attempts.push({ q: imdbId, queryBy: 'imdb_id' });
  for (const t of titles) {
    const clean = t.replace(/[:\-–—]/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean) attempts.push({ q: clean, queryBy: 'post_title,category' });
  }

  let lastReason = `No HDHub4u match for "${titles[0]}"`;

  for (const attempt of attempts) {
    const url =
      `https://search.pingora.fyi/collections/post/documents/search?` +
      `q=${encodeURIComponent(attempt.q)}&query_by=${encodeURIComponent(attempt.queryBy)}&per_page=10`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': CHROME_UA,
          Origin: hdhub4uOrigin,
          Referer: `${hdhub4uOrigin}/`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) {
        lastReason = `Pingora HTTP ${res.status}`;
        continue;
      }
      const data = (await res.json()) as { hits?: PingoraHit[] };
      const hits = data?.hits || [];
      if (hits.length === 0) continue;

      let best: { url: string; title: string; score: number } | null = null;
      for (const h of hits) {
        const rawTitle = decodeHtmlEntities(h.document?.post_title || '');
        const permalink = h.document?.permalink || '';
        if (!rawTitle || !permalink) continue;

        const isSeriesPost = /\b(season|web-?series|ep[-\s]*\d+|full\s+series)\b/i.test(rawTitle);
        if (kind === 'movie' && isSeriesPost) continue;
        if (kind === 'series' && !isSeriesPost) continue;

        const cleanCand = rawTitle
          .replace(/[\(\[].*$/, ' ')
          .replace(/\b(?:Season\s*\d+|19\d{2}|20\d{2}|WEB-?DL|WEBRip|BluRay|HDTC|HDCAM|HDRip|480p|720p|1080p|2160p|4K).*$/i, ' ')
          .trim();

        const exactImdb = Boolean(imdbId && h.document?.imdb_id && h.document.imdb_id.toLowerCase() === imdbId.toLowerCase());
        const titleScore = exactImdb ? 110 : isSimilarTitle(cleanCand, titles);
        if (titleScore < 70) continue;

        const yearM = rawTitle.match(/\b(19\d{2}|20\d{2})\b/);
        const hitYear = yearM ? parseInt(yearM[1], 10) : null;
        if (!exactImdb && kind === 'movie' && targetYear && hitYear && Math.abs(hitYear - targetYear) > 1) {
          continue;
        }

        let total = titleScore;
        if (targetYear && hitYear === targetYear) total += 25;

        if (kind === 'series') {
          const sMatch = rawTitle.match(/\bSeason\s*0?(\d{1,2})\b/i);
          if (sMatch) {
            const sNum = parseInt(sMatch[1], 10);
            if (sNum !== season) continue;
            total += 35;
          }
        }

        if (isCamRelease(rawTitle)) total -= 500;
        else if (/\b(?:WEB-?DL|WEBRip|BluRay)\b/i.test(rawTitle)) total += 40;

        // Always normalize origin to live domain from domains.json
        let finalUrl: string;
        try {
          const parsed = new URL(permalink, hdhub4uOrigin);
          finalUrl = `${hdhub4uOrigin}${parsed.pathname}${parsed.search}`;
        } catch {
          continue;
        }

        if (!best || total > best.score) {
          best = { url: finalUrl, title: rawTitle, score: total };
        }
      }

      if (best && best.score >= 0) {
        return { url: best.url, postTitle: best.title };
      }
      if (best) {
        lastReason = `Only CAM release matched on HDHub4u (${best.title})`;
      }
    } catch (err: any) {
      lastReason = `Pingora search error: ${err?.message || err}`;
    }
  }

  return { url: null, postTitle: '', reason: lastReason };
}

function extractMovieButtons(html: string, postTitle: string): HdhubCandidate[] {
  const out: HdhubCandidate[] = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  const postAudio = parseAudioTracks(postTitle);

  while ((m = aRe.exec(html))) {
    const href = m[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const label = stripTags(m[2]);
    if (!href || !/^https?:\/\//i.test(href)) continue;
    if (!/hubdrive\.|hubcloud\.|greenmotors\.|gadgetsweb\./i.test(href)) continue;
    if (isCamRelease(label)) continue;

    const combined = `${label} ${postTitle}`;
    const qMatch = combined.match(/\b(2160p|1080p|720p|480p)\b/i);
    const quality = qMatch ? qMatch[1].toLowerCase() : '1080p';
    const sizeGb = parseSizeGb(label);
    const isMkv = !/\bx264\b/i.test(label) || /\b(?:HEVC|x265|10Bit|2160p|4K)\b/i.test(label);
    const audioTracks = parseAudioTracks(combined);
    const finalAudio = audioTracks.length > 0 ? audioTracks : postAudio;

    let score = 0;
    if (finalAudio.some((a) => a.language === 'eng')) score += 400;
    if (quality === '1080p') score += 220;
    else if (quality === '2160p') score += 190;
    else if (quality === '720p') score += 130;
    else score += 60;

    if (/hubdrive\.|hubcloud\./i.test(href)) score += 35; // No redirect hop
    if (/\bx264\b/i.test(label)) score += 25;
    if (sizeGb > 20) score -= 180;

    out.push({ quality, label, href, score, isMkv, audioTracks: finalAudio });
  }

  out.sort((a, b) => b.score - a.score);
  const picked: HdhubCandidate[] = [];
  const seenQ = new Set<string>();
  for (const c of out) {
    if (!seenQ.has(c.quality)) {
      seenQ.add(c.quality);
      picked.push(c);
      if (picked.length >= 2) break;
    }
  }
  return picked;
}

function extractSeriesButtons(html: string, postTitle: string, episode: number): HdhubCandidate[] {
  const out: HdhubCandidate[] = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  const postAudio = parseAudioTracks(postTitle);

  while ((m = aRe.exec(html))) {
    const href = m[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const label = stripTags(m[2]);
    if (!href || !/^https?:\/\//i.test(href)) continue;
    if (!/hubdrive\.|hubcloud\.|greenmotors\.|gadgetsweb\./i.test(href)) continue;

    // Look for "EPiSODE 1", "EP 01", "S02E01" in link label or nearby preceding context
    const epMatch = label.match(/\b(?:EPi?SODE|EP)[-\s]*0?(\d{1,3})\b/i)
      || html.slice(Math.max(0, m.index - 220), m.index).match(/\b(?:EPi?SODE|EP|S\d{1,2}E)[-\s]*0?(\d{1,3})\b/i);
    if (!epMatch) continue;
    if (parseInt(epMatch[1], 10) !== episode) continue;

    const context = stripTags(html.slice(Math.max(0, m.index - 220), m.index + 80));
    if (isCamRelease(context)) continue;

    const qMatch = `${label} ${context} ${postTitle}`.match(/\b(2160p|1080p|720p|480p)\b/i);
    const quality = qMatch ? qMatch[1].toLowerCase() : '1080p';
    const isMkv = /\b(?:HEVC|x265|10Bit|2160p|4K)\b/i.test(`${label} ${context}`);
    let score = quality === '1080p' ? 220 : quality === '2160p' ? 190 : 140;
    if (/hubdrive\.|hubcloud\./i.test(href)) score += 35;

    out.push({ quality, label, href, score, isMkv, audioTracks: postAudio });
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 2);
}

export class HDHub4uAdapter implements ProviderAdapter {
  readonly id = 'hdhub4u';
  readonly name = 'HDHub4u';
  readonly isSupported = true;
  readonly supportedTypes = ['movie', 'series'] as const;
  readonly basePriority = 70;

  async resolve(req: ProviderMediaRequest): Promise<ProviderResult> {
    const diagnostics: string[] = [];
    if (!req.tmdbId || req.tmdbId <= 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: ['Invalid TMDB ID'],
      };
    }

    const season = req.season ?? 1;
    const episode = req.episode ?? 1;
    const [meta, domains] = await Promise.all([resolveMediaMetadata(req), getDynamicDomains()]);
    const searchTitles = [meta.title, meta.originalTitle].filter(Boolean);

    if (searchTitles.length === 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: ['Missing title metadata for HDHub4u lookup'],
      };
    }

    const hit = await searchPingora(domains.hdhub4u, searchTitles, meta.imdbId, req.kind, meta.year, season);
    if (!hit.url) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [hit.reason || `Title "${searchTitles[0]}" not found on HDHub4u`],
      };
    }

    diagnostics.push(`Matched page: ${hit.url}`);
    const detail = await providerFetchText(hit.url, `${domains.hdhub4u}/`, 5500);
    if (detail.status !== 200 || !detail.text || isCloudflareChallengeHtml(detail.text)) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, `Detail page HTTP ${detail.status}`],
      };
    }

    const candidates =
      req.kind === 'movie'
        ? extractMovieButtons(detail.text, hit.postTitle)
        : extractSeriesButtons(detail.text, hit.postTitle, episode);

    if (candidates.length === 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, 'No matching non-CAM release buttons found'],
      };
    }

    const failureReasons: string[] = [];
    const detailUrl = detail.url || hit.url;
    const resolvedList = await Promise.allSettled(
      candidates.map(async (cand) => {
        const target = await unwrapRedirectUrl(cand.href, detailUrl);
        if (/hubdrive\./i.test(target)) {
          const cloudUrl = await resolveHubDriveToCloudUrl(target, detailUrl, failureReasons);
          return cloudUrl ? await resolveHubCloud(cloudUrl, target, cand.isMkv, failureReasons) : null;
        }
        return await resolveHubCloud(target, detailUrl, cand.isMkv, failureReasons);
      }),
    );

    const sources: ProviderSource[] = [];
    const epTag = req.kind === 'series' ? `-s${season}e${episode}` : '';

    for (let i = 0; i < candidates.length; i++) {
      const out = resolvedList[i];
      if (out.status !== 'fulfilled' || !out.value) continue;

      const cand = candidates[i];
      const stream = out.value;
      sources.push({
        id: `${this.id}-${req.kind}-${req.tmdbId}${epTag}-${sources.length}`,
        url: stream.url,
        type: 'mp4',
        quality: cand.quality.toUpperCase(),
        providerId: this.id,
        providerName: this.name,
        isEmbed: false,
        priority: this.basePriority - i * 8,
        audioTracks: cand.audioTracks.length > 0 ? cand.audioTracks : undefined,
        headers: {
          Referer: stream.referer,
          'User-Agent': CHROME_UA,
          'X-Stream-Format': stream.isMkv ? 'mkv' : 'mp4',
        },
      });
    }

    if (sources.length > 0) {
      diagnostics.push(`✓ Extracted ${sources.length} direct stream(s) (${sources.map((s) => s.quality).join(', ')})`);
    } else {
      diagnostics.push(
        failureReasons.length > 0
          ? `Mirror trace: ${Array.from(new Set(failureReasons)).slice(0, 5).join('; ')}`
          : 'All HubCloud/HubDrive mirrors failed probe',
      );
    }

    return {
      providerId: this.id,
      providerName: this.name,
      isSupported: this.isSupported,
      sources,
      diagnostics,
    };
  }

  async healthCheck(): Promise<boolean> {
    try {
      const res = await fetch('https://search.pingora.fyi/collections/post/documents/search?q=Inception&query_by=post_title&per_page=1', {
        headers: { 'User-Agent': CHROME_UA },
        signal: AbortSignal.timeout(4500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
