/**
 * MoviesDrive Direct-HTTP Streaming Provider Adapter
 *
 * Uses MoviesDrive's fast Typesense JSON search API (/search.php) + mdrive.lol
 * archives to extract direct 1080p/4K WEB-DL streams via BOTH GDFlix (Instant DL
 * -> Googleusercontent/CDN) and HubCloud (FSL/R2/Workers/Googleusercontent).
 * Strictly filters out CAM/HDTC/HDTS releases whenever WEB-DL/BluRay exists.
 */

import type { ProviderAdapter, ProviderMediaRequest, ProviderResult, ProviderSource } from '../types';
import {
  CHROME_UA,
  decodeHtmlEntities,
  getDynamicDomains,
  isCamRelease,
  isCloudflareChallengeHtml,
  isSimilarTitle,
  normalizeTitle,
  parseAudioTracks,
  parseSizeGb,
  providerFetchText,
  resolveGdflix,
  resolveHubCloud,
  resolveHubDriveToCloudUrl,
  resolveMediaMetadata,
  stripTags,
  unwrapRedirectUrl,
} from '../extractors/cloud-hosters';

interface MdSearchHit {
  document?: {
    post_title?: string;
    permalink?: string;
    category?: string[];
  };
}

interface ArchiveButton {
  quality: string;
  label: string;
  href: string;
  score: number;
  isMkv: boolean;
  audioTracks: Array<{ language: string; label: string }>;
}

interface HostLink {
  kind: 'hubcloud' | 'gdflix' | 'hubdrive';
  href: string;
}

async function searchMoviesDrive(
  baseUrl: string,
  titles: string[],
  kind: 'movie' | 'series',
  targetYear: number | null,
  season: number,
): Promise<{ url: string | null; postTitle: string; reason?: string }> {
  const queries = Array.from(
    new Set(
      titles
        .flatMap((t) => [t, t.replace(/[:\-–—]/g, ' ').replace(/\s+/g, ' ').trim()])
        .map((q) => q.trim())
        .filter(Boolean),
    ),
  );

  let lastReason = `No MoviesDrive match for "${titles[0]}"`;
  let hadNonEmptyHits = false;

  for (const query of queries) {
    const searchUrl = `${baseUrl}/search.php?q=${encodeURIComponent(query)}&page=1`;
    try {
      const res = await fetch(searchUrl, {
        headers: {
          'User-Agent': CHROME_UA,
          Referer: `${baseUrl}/search.html`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        if (!hadNonEmptyHits) lastReason = `Search HTTP ${res.status} on ${baseUrl}`;
        continue;
      }
      const data = (await res.json()) as { hits?: MdSearchHit[] };
      const hits = data?.hits || [];
      if (hits.length === 0) {
        if (!hadNonEmptyHits) lastReason = `0 hits for "${query}" on ${baseUrl}`;
        continue;
      }
      hadNonEmptyHits = true;

      let bestHit: { url: string; title: string; score: number } | null = null;
      for (const h of hits) {
        const rawTitle = decodeHtmlEntities(h.document?.post_title || '');
        const permalink = h.document?.permalink || '';
        if (!rawTitle || !permalink) continue;

        const isSeriesPost = /\b(season|episode|ep\s*\d+|s\d{1,2})\b/i.test(rawTitle);
        if (kind === 'movie' && isSeriesPost) continue;
        if (kind === 'series' && !isSeriesPost && !/\bseries\b/i.test(rawTitle)) continue;

        // Strip leading "Download "/"Watch ", bracketed/parenthesized tags, and quality suffixes
        const cleanCandidate = rawTitle
          .replace(/^(?:Download|Watch)\s+/i, '')
          .replace(/[\(\[].*$/, ' ')
          .replace(/\b(?:Season\s*\d+|19\d{2}|20\d{2}|WEB-?DL|WEBRip|BluRay|HDTC|HDCAM|HDRip|AMZN|NF|DSNP|480p|720p|1080p|2160p|4K).*$/i, ' ')
          .replace(/[-–—:|]+$/, '')
          .trim();

        const titleScore = isSimilarTitle(cleanCandidate, titles);
        if (titleScore < 70) continue;

        const yearM = rawTitle.match(/\b(19\d{2}|20\d{2})\b/);
        const hitYear = yearM ? parseInt(yearM[1], 10) : null;
        if (kind === 'movie' && targetYear && hitYear && Math.abs(hitYear - targetYear) > 1) {
          continue;
        }

        let total = titleScore;
        if (targetYear && hitYear === targetYear) total += 25;

        if (kind === 'series') {
          const rangeMatch = rawTitle.match(/\b(?:Season|S)\s*0?(\d{1,2})\s*(?:[-–—]|to)\s*(?:Season|S)?\s*0?(\d{1,2})\b/i);
          if (rangeMatch) {
            const sStart = parseInt(rangeMatch[1], 10);
            const sEnd = parseInt(rangeMatch[2], 10);
            if (season < sStart || season > sEnd) continue;
            total += 30;
          } else {
            const sMatch = rawTitle.match(/\bSeason\s*0?(\d{1,2})\b/i);
            if (sMatch) {
              const sNum = parseInt(sMatch[1], 10);
              if (sNum !== season) continue;
              total += 30;
            }
          }
        }

        if (isCamRelease(rawTitle)) {
          total -= 500;
        } else if (/\b(?:WEB-?DL|WEBRip|BluRay|HDRip)\b/i.test(rawTitle)) {
          total += 40;
        }

        if (!bestHit || total > bestHit.score) {
          bestHit = {
            url: new URL(permalink, baseUrl).href,
            title: rawTitle,
            score: total,
          };
        }
      }

      if (bestHit && bestHit.score >= 0) {
        return { url: bestHit.url, postTitle: bestHit.title };
      }
      if (bestHit) {
        lastReason = `Only CAM/low-grade release matched on MoviesDrive (${bestHit.title})`;
      } else {
        lastReason = `No matching ${kind} title for "${query}" among ${hits.length} MoviesDrive results`;
      }
    } catch (err: any) {
      lastReason = `MoviesDrive search error: ${err?.message || err}`;
    }
  }

  return { url: null, postTitle: '', reason: lastReason };
}

function extractArchiveButtons(html: string, postTitle: string, kind: 'movie' | 'series', season = 1): ArchiveButton[] {
  const headings: Array<{ idx: number; endIdx: number; text: string }> = [];
  const hRe = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hRe.exec(html))) {
    // Ignore headings that just wrap a download button link itself
    if (/<a\b/i.test(hm[1])) continue;
    const text = stripTags(hm[1]);
    if (text) headings.push({ idx: hm.index, endIdx: hm.index + hm[0].length, text });
  }

  const buttons: ArchiveButton[] = [];
  const fallbackButtons: ArchiveButton[] = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  const postAudio = parseAudioTracks(postTitle);
  let hasSeasonMatch = false;

  while ((m = aRe.exec(html))) {
    const attrs = m[1];
    const label = stripTags(m[2]);
    const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href || !/^https?:\/\//i.test(href)) continue;
    if (!/mdrive\.|hubcloud\.|gdflix\.|only-apis\./i.test(href)) continue;
    if (/\b(?:zip|pack|batch)\b/i.test(label) && kind === 'series') continue;

    // Nearest preceding section heading carries per-section season, audio, and size metadata
    let headingText = '';
    for (let i = headings.length - 1; i >= 0; i--) {
      if (headings[i].endIdx < m.index) {
        headingText = headings[i].text;
        break;
      }
    }

    const combined = `${headingText} ${label} ${postTitle}`;
    if (isCamRelease(label) || isCamRelease(headingText)) continue;

    let wrongSeason = false;
    if (kind === 'series' && headingText) {
      const rangeM = headingText.match(/\b(?:Season|S)\s*0?(\d{1,2})\s*(?:[-–—]|to)\s*(?:Season|S)?\s*0?(\d{1,2})\b/i);
      const singleM = headingText.match(/\bSeason\s*0?(\d{1,2})\b/i);
      if (rangeM) {
        const s1 = parseInt(rangeM[1], 10);
        const s2 = parseInt(rangeM[2], 10);
        if (season >= s1 && season <= s2) hasSeasonMatch = true;
        else wrongSeason = true;
      } else if (singleM) {
        const sNum = parseInt(singleM[1], 10);
        if (sNum === season) hasSeasonMatch = true;
        else wrongSeason = true;
      }
    }

    const qMatch = combined.match(/\b(2160p|1080p|720p|480p)\b/i);
    const quality = qMatch ? qMatch[1].toLowerCase() : '1080p';
    const sizeGb = parseSizeGb(`${headingText} ${label}`);
    const isMkv = !/\bx264\b/i.test(`${headingText} ${label}`) || /\b(?:HEVC|x265|10bit|2160p|4k)\b/i.test(`${headingText} ${label}`);
    const audioTracks = parseAudioTracks(combined);
    const finalAudio = audioTracks.length > 0 ? audioTracks : postAudio;

    let score = 0;
    if (finalAudio.some((a) => a.language === 'eng')) score += 400;
    if (quality === '1080p') score += 220;
    else if (quality === '2160p') score += 190;
    else if (quality === '720p') score += 140;
    else score += 60;

    if (/\bx264\b/i.test(`${headingText} ${label}`)) score += 35;
    if (kind === 'series' && /Single\s*Episode/i.test(label)) score += 45;
    if (sizeGb > 20) score -= 180;

    const btn: ArchiveButton = {
      quality,
      label,
      href,
      score,
      isMkv,
      audioTracks: finalAudio,
    };

    if (wrongSeason) {
      fallbackButtons.push(btn);
    } else {
      buttons.push(btn);
    }
  }

  const pool = buttons.length > 0 || hasSeasonMatch ? buttons : fallbackButtons;
  pool.sort((a, b) => b.score - a.score);
  // Pick top unique qualities (prefer 1080p + 2160p/720p)
  const picked: ArchiveButton[] = [];
  const seenQ = new Set<string>();
  for (const b of pool) {
    if (!seenQ.has(b.quality)) {
      seenQ.add(b.quality);
      picked.push(b);
      if (picked.length >= 2) break;
    }
  }
  return picked;
}

function collectHostLinks(htmlFragment: string, baseUrl: string): HostLink[] {
  const out: HostLink[] = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = aRe.exec(htmlFragment))) {
    const href = m[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    const text = stripTags(m[2]);
    if (!href || !/^https?:\/\//i.test(href)) continue;
    const abs = new URL(decodeHtmlEntities(href), baseUrl).href;
    if (/gdflix\.|only-apis\./i.test(abs) || /gdflix/i.test(text)) {
      out.push({ kind: 'gdflix', href: abs });
    } else if (/hubcloud\./i.test(abs) || /hubcloud/i.test(text)) {
      out.push({ kind: 'hubcloud', href: abs });
    } else if (/hubdrive\./i.test(abs) || /hubdrive/i.test(text)) {
      out.push({ kind: 'hubdrive', href: abs });
    }
  }
  return out;
}

function extractMdriveHostLinks(html: string, pageUrl: string, kind: 'movie' | 'series', episode: number): HostLink[] {
  if (kind === 'movie') {
    return collectHostLinks(html, pageUrl);
  }

  // Split series archive by single-heading episode markers (never cross </h[1-6]> tags)
  const headingRe = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi;
  const markers: Array<{ ep: number; idx: number }> = [];
  let mm: RegExpExecArray | null;
  while ((mm = headingRe.exec(html))) {
    if (/<a\b/i.test(mm[1])) continue;
    const text = stripTags(mm[1]);
    const epM = text.match(/\b(?:EP|Episode)[-\s]*0?(\d{1,3})\b/i);
    if (epM) {
      markers.push({ ep: parseInt(epM[1], 10), idx: mm.index });
    }
  }

  for (let i = 0; i < markers.length; i++) {
    if (markers[i].ep !== episode) continue;
    const start = markers[i].idx;
    const end = i + 1 < markers.length ? markers[i + 1].idx : Math.min(html.length, start + 2500);
    const links = collectHostLinks(html.slice(start, end), pageUrl);
    if (links.length > 0) return links;
  }

  return [];
}

async function resolveButtonStreams(
  btn: ArchiveButton,
  detailUrl: string,
  kind: 'movie' | 'series',
  episode: number,
  reasons: string[],
): Promise<{ url: string; referer: string; isMkv: boolean } | null> {
  let hostLinks: HostLink[] = [];
  let pageRef = detailUrl;

  if (/mdrive\./i.test(btn.href)) {
    const archivePage = await providerFetchText(btn.href, detailUrl, 5500);
    if (archivePage.status !== 200 || isCloudflareChallengeHtml(archivePage.text)) {
      reasons.push(`mdrive HTTP ${archivePage.status}`);
      return null;
    }
    pageRef = archivePage.url || btn.href;
    hostLinks = extractMdriveHostLinks(archivePage.text, pageRef, kind, episode);
  } else {
    hostLinks = collectHostLinks(`<a href="${btn.href}">${btn.label}</a>`, detailUrl);
  }

  if (hostLinks.length === 0) {
    reasons.push(`No HubCloud/GDFlix links for ${btn.quality}`);
    return null;
  }

  // Resolve GDFlix and HubCloud concurrently — whichever succeeds first wins!
  const tasks = hostLinks.slice(0, 3).map(async (link) => {
    const target = await unwrapRedirectUrl(link.href, pageRef);
    if (link.kind === 'gdflix' || /gdflix\.|only-apis\./i.test(target)) {
      return await resolveGdflix(target, pageRef, btn.isMkv, reasons);
    }
    if (link.kind === 'hubdrive' || /hubdrive\./i.test(target)) {
      const cloudUrl = await resolveHubDriveToCloudUrl(target, pageRef, reasons);
      return cloudUrl ? await resolveHubCloud(cloudUrl, target, btn.isMkv, reasons) : null;
    }
    return await resolveHubCloud(target, pageRef, btn.isMkv, reasons);
  });

  const settled = await Promise.allSettled(tasks);
  for (const s of settled) {
    if (s.status === 'fulfilled' && s.value) return s.value;
  }
  return null;
}

export class MoviesDriveAdapter implements ProviderAdapter {
  readonly id = 'moviesdrive';
  readonly name = 'MoviesDrive';
  readonly isSupported = true;
  readonly supportedTypes = ['movie', 'series'] as const;
  readonly basePriority = 75;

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
        diagnostics: ['Missing title metadata for MoviesDrive lookup'],
      };
    }

    const hit = await searchMoviesDrive(domains.moviesdrive, searchTitles, req.kind, meta.year, season);
    if (!hit.url) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [hit.reason || `Title "${searchTitles[0]}" not found on MoviesDrive`],
      };
    }

    diagnostics.push(`Matched page: ${hit.url}`);
    const detail = await providerFetchText(hit.url, `${domains.moviesdrive}/`, 5500);
    if (detail.status !== 200 || !detail.text || isCloudflareChallengeHtml(detail.text)) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, `Detail page HTTP ${detail.status}`],
      };
    }

    const candidates = extractArchiveButtons(detail.text, hit.postTitle, req.kind, season);
    if (candidates.length === 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, 'No matching non-CAM quality archives found'],
      };
    }

    const failureReasons: string[] = [];
    const resolvedList = await Promise.allSettled(
      candidates.map((c) => resolveButtonStreams(c, detail.url || hit.url!, req.kind, episode, failureReasons)),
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
          : 'All GDFlix/HubCloud mirrors failed probe',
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
      const domains = await getDynamicDomains();
      const res = await fetch(`${domains.moviesdrive}/search.php?q=Inception&page=1`, {
        headers: { 'User-Agent': CHROME_UA },
        signal: AbortSignal.timeout(4500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
