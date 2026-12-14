/**
 * 4KHDHub Direct-HTTP Streaming Provider Adapter
 *
 * Extracts direct high-bitrate MP4/MKV streams (HubCloud -> FSL/R2/Workers/PixelServer)
 * from 4khdhub.dad with pure Node fetch and zero headless browser overhead.
 */

import { createDecipheriv } from 'node:crypto';
import type { ProviderAdapter, ProviderMediaRequest, ProviderResult, ProviderSource } from '../types';
import { getTmdbInfo } from './dizibal/tmdb';

const DEFAULT_BASE_URL = 'https://4khdhub.dad';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 6500;
const PROBE_TIMEOUT_MS = 4500;

interface CardCandidate {
  href: string;
  title: string;
  year: number | null;
  isSeries: boolean;
  isMovie: boolean;
}

interface DownloadButton {
  kind: 'hubcloud' | 'hubdrive';
  href: string;
}

interface ReleaseCandidate {
  fileTitle: string;
  quality: string;
  isMkv: boolean;
  sizeGb: number;
  audioTracks: Array<{ language: string; label: string }>;
  score: number;
  buttons: DownloadButton[];
}

interface ResolvedDirectStream {
  url: string;
  referer: string;
  origin?: string;
  isMkv: boolean;
  supportsRange: boolean;
}

let cachedBaseUrl: { url: string; exp: number } | null = null;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function normalizeTitle(title: string): string {
  return decodeHtmlEntities(title)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/•.*$/, ' ')
    .replace(/\b(19|20)\d{2}\b\s*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function rot13(input: string): string {
  return input.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Upgrade-Insecure-Requests': '1',
};

function safeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl.slice(0, 60);
  }
}

function isCloudflareChallengeHtml(html: string): boolean {
  return /just a moment\.\.\.|cf-browser-verification|attention required! \| cloudflare|enable javascript and cookies to continue/i.test(
    html,
  );
}

function formatHttpFailure(prefix: string, targetUrl: string, status: number, body = ''): string {
  const cfTag = isCloudflareChallengeHtml(body) ? ' Cloudflare challenge' : '';
  return `${prefix}(${safeHost(targetUrl)}) HTTP ${status}${cfTag}`;
}

async function fetchText(
  url: string,
  referer?: string,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<{ status: number; url: string; text: string }> {
  const headers: Record<string, string> = { ...BROWSER_HEADERS };
  if (referer) headers['Referer'] = referer;
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: res.status, url: res.url, text: await res.text() };
}

async function getBaseUrl(): Promise<string> {
  if (cachedBaseUrl && Date.now() < cachedBaseUrl.exp) {
    return cachedBaseUrl.url;
  }
  const tryHead = async (): Promise<string | null> => {
    try {
      const res = await fetch(DEFAULT_BASE_URL, {
        method: 'HEAD',
        headers: BROWSER_HEADERS,
        redirect: 'follow',
        signal: AbortSignal.timeout(4000),
      });
      if (res.status === 403 || res.status === 503) return null;
      return new URL(res.url).origin || null;
    } catch {
      return null;
    }
  };
  const tryDomainsJson = async (): Promise<string | null> => {
    try {
      const res = await fetch('https://raw.githubusercontent.com/phisher98/TVVVV/main/domains.json', {
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as Record<string, string>;
      return typeof json['4khdhub'] === 'string' && json['4khdhub'].startsWith('http')
        ? json['4khdhub'].replace(/\/+$/, '')
        : null;
    } catch {
      return null;
    }
  };

  const resolved = (await tryHead()) || (await tryDomainsJson()) || DEFAULT_BASE_URL;
  cachedBaseUrl = { url: resolved, exp: Date.now() + 2 * 60 * 60 * 1000 };
  return resolved;
}

interface EpisodeEntry {
  seasonNum: number | null;
  episodeNum: number | null;
  fileTitle: string;
  metaContext: string;
  buttons: DownloadButton[];
}

const episodeTitleCache = new Map<string, { title: string; exp: number }>();

async function resolveTmdbEpisodeTitle(
  tmdbId: number,
  season: number,
  episode: number,
): Promise<string> {
  const key = `${tmdbId}-s${season}e${episode}`;
  const cached = episodeTitleCache.get(key);
  if (cached && Date.now() < cached.exp) return cached.title;

  const apiKey = process.env.TMDB_API_KEY || '';
  if (!apiKey) return '';

  const isBearer = apiKey.startsWith('eyJ');
  const qs = isBearer ? 'language=en-US' : `api_key=${apiKey}&language=en-US`;
  try {
    const res = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${season}/episode/${episode}?${qs}`, {
      headers: isBearer ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return '';
    const json = (await res.json()) as { name?: string };
    const title = (json.name || '').trim();
    episodeTitleCache.set(key, { title, exp: Date.now() + 2 * 60 * 60 * 1000 });
    return title;
  } catch {
    return '';
  }
}

async function resolveMediaMetadata(
  req: ProviderMediaRequest,
): Promise<{ title: string; originalTitle: string; year: number | null }> {
  const tmdb = await getTmdbInfo(req.tmdbId, req.kind === 'movie' ? 'movie' : 'tv');
  if (tmdb.title) {
    const y = tmdb.year ? parseInt(tmdb.year, 10) : NaN;
    return {
      title: tmdb.title,
      originalTitle: tmdb.originalTitle || '',
      year: Number.isFinite(y) ? y : null,
    };
  }

  // Optional fallback via Cinemeta when TMDB_API_KEY is unset and IMDb ID is provided
  if (req.imdbId) {
    try {
      const kindSlug = req.kind === 'movie' ? 'movie' : 'series';
      const res = await fetch(`https://v3-cinemeta.strem.io/meta/${kindSlug}/${req.imdbId}.json`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as { meta?: { name?: string; year?: string | number } };
        const name = json.meta?.name || '';
        const y = json.meta?.year ? parseInt(String(json.meta.year), 10) : NaN;
        if (name) {
          return { title: name, originalTitle: '', year: Number.isFinite(y) ? y : null };
        }
      }
    } catch {
      // Ignore metadata fallback error
    }
  }

  return { title: '', originalTitle: '', year: null };
}

function parseSearchCards(html: string): CardCandidate[] {
  const cards: CardCandidate[] = [];
  const cardRe = /<a\b([^>]*class=["'][^"']*movie-card[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = cardRe.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;

    const rawTitle =
      body.match(/class=["'][^"']*movie-card-title[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    const rawMeta =
      body.match(/class=["'][^"']*movie-card-meta[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    const rawFmt =
      body.match(/class=["'][^"']*movie-card-format[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';

    const metaText = stripTags(rawMeta);
    const fmtText = stripTags(rawFmt);
    const yearMatch = metaText.match(/\b(19\d{2}|20\d{2})\b/);

    cards.push({
      href,
      title: stripTags(rawTitle),
      year: yearMatch ? parseInt(yearMatch[1], 10) : null,
      isSeries: /\bSeries\b/i.test(fmtText),
      isMovie: /\bMovies?\b/i.test(fmtText),
    });
  }
  return cards;
}

function scoreCardMatch(
  card: CardCandidate,
  targets: string[],
  kind: 'movie' | 'series',
  targetYear: number | null,
): number {
  if (kind === 'series' && card.isMovie && !card.isSeries) return -1;
  if (kind === 'movie' && card.isSeries && !card.isMovie) return -1;

  if (targetYear && card.year && kind === 'movie' && Math.abs(card.year - targetYear) > 1) {
    return -1;
  }

  const cardNorm = normalizeTitle(card.title);
  if (!cardNorm) return -1;

  let bestTitleScore = -1;
  for (const t of targets) {
    const targetNorm = normalizeTitle(t);
    if (!targetNorm) continue;

    if (cardNorm === targetNorm) {
      bestTitleScore = Math.max(bestTitleScore, 100);
      continue;
    }

    const dist = levenshtein(cardNorm, targetNorm);
    const maxAllowed = Math.min(2, Math.floor(Math.min(cardNorm.length, targetNorm.length) / 5));
    if (dist <= maxAllowed) {
      bestTitleScore = Math.max(bestTitleScore, 85 - dist * 10);
    }
  }

  if (bestTitleScore < 0) return -1;
  if (targetYear && card.year && card.year === targetYear) bestTitleScore += 15;
  return bestTitleScore;
}

async function findDetailUrl(
  baseUrl: string,
  titles: string[],
  kind: 'movie' | 'series',
  year: number | null,
): Promise<{ url: string | null; reason?: string }> {
  const uniqueQueries = Array.from(
    new Set(
      titles
        .flatMap((t) => [t, t.replace(/[:\-–—]/g, ' ').replace(/\s+/g, ' ').trim()])
        .map((q) => q.trim())
        .filter(Boolean),
    ),
  );

  let lastReason = `Title "${titles[0]}" not found on ${baseUrl}`;

  for (const query of uniqueQueries) {
    const searchUrl = `${baseUrl}/?s=${encodeURIComponent(query)}`;
    try {
      const { status, text } = await fetchText(searchUrl, `${baseUrl}/`);
      const isCfChallenge = isCloudflareChallengeHtml(text);
      if (isCfChallenge || status === 403 || status === 503) {
        lastReason = `Search blocked (HTTP ${status}${isCfChallenge ? ' Cloudflare challenge' : ''}) on ${baseUrl}`;
        continue;
      }
      if (status !== 200 || !text) {
        lastReason = `Search returned HTTP ${status} on ${baseUrl}`;
        continue;
      }

      const cards = parseSearchCards(text);
      let bestCard: CardCandidate | null = null;
      let bestScore = -1;
      for (const card of cards) {
        const sc = scoreCardMatch(card, titles, kind, year);
        if (sc > bestScore) {
          bestScore = sc;
          bestCard = card;
        }
      }
      if (bestCard && bestScore >= 70) {
        return { url: new URL(bestCard.href, baseUrl).href };
      }
      lastReason = `Title "${titles[0]}" not found on ${baseUrl} (${cards.length} cards for "${query}")`;
    } catch (err: any) {
      lastReason = `Search error on ${baseUrl}: ${err?.name || ''} ${err?.message || err}`.trim();
    }
  }
  return { url: null, reason: lastReason };
}

function extractButtonsFromHtml(html: string): DownloadButton[] {
  const buttons: DownloadButton[] = [];
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = aRe.exec(html))) {
    const attrs = am[1];
    const label = stripTags(am[2]);
    const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    if (/HubCloud/i.test(label)) {
      buttons.push({ kind: 'hubcloud', href });
    } else if (/HubDrive/i.test(label)) {
      buttons.push({ kind: 'hubdrive', href });
    }
  }
  // Prefer direct HubCloud before HubDrive (saves one HTTP hop)
  buttons.sort((a, b) => (a.kind === 'hubcloud' ? 0 : 1) - (b.kind === 'hubcloud' ? 0 : 1));
  return buttons;
}

function parseSizeGb(text: string): number {
  const m = text.match(/(\d+(?:\.\d+)?)\s*(GB|MB)\b/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  return m[2].toUpperCase() === 'GB' ? val : val / 1024;
}

function parseAudioTracks(text: string): Array<{ language: string; label: string }> {
  const tracks: Array<{ language: string; label: string }> = [];
  const lower = text.toLowerCase();
  const defs: Array<[RegExp, string, string]> = [
    [/\b(english|eng)\b/i, 'eng', 'English'],
    [/\b(hindi|hin)\b/i, 'hin', 'Hindi'],
    [/\b(tamil|tam)\b/i, 'tam', 'Tamil'],
    [/\b(telugu|tel)\b/i, 'tel', 'Telugu'],
    [/\b(japanese|jpn)\b/i, 'jpn', 'Japanese'],
    [/\b(korean|kor)\b/i, 'kor', 'Korean'],
    [/\b(spanish|spa|esp)\b/i, 'spa', 'Spanish'],
    [/\b(french|fre|fra)\b/i, 'fra', 'French'],
  ];
  for (const [re, language, label] of defs) {
    if (re.test(lower)) tracks.push({ language, label });
  }
  if (tracks.length === 0 && /\b(multi|dual)\b/i.test(lower)) {
    tracks.push({ language: 'eng', label: 'Multi-Audio (English)' });
  }
  return tracks;
}

function buildReleaseCandidate(
  fileTitle: string,
  metaContext: string,
  buttons: DownloadButton[],
): ReleaseCandidate | null {
  if (buttons.length === 0) return null;
  if (/\.(?:zip|rar|7z|tar)(?:$|\s)/i.test(fileTitle)) return null;

  const combined = `${fileTitle} ${metaContext}`;
  const qMatch = combined.match(/\b(2160p|1080p|720p|480p)\b/i);
  const quality = qMatch ? qMatch[1].toLowerCase() : '1080p';
  const isMkv = /\.mkv\b/i.test(fileTitle);
  const sizeGb = parseSizeGb(combined);
  const audioTracks = parseAudioTracks(combined);
  const hasEnglish = audioTracks.some((a) => a.language === 'eng');

  let score = 0;
  if (hasEnglish) score += 500;
  if (quality === '1080p') score += 220;
  else if (quality === '2160p') score += 180;
  else if (quality === '720p') score += 140;
  else score += 80;

  // Favor browser/player friendly encodings and avoid massive REMUX stalls as top pick
  if (!isMkv) score += 40;
  if (/\b(?:H\.?264|AVC|x264)\b/i.test(combined)) score += 25;
  if (/\bREMUX\b/i.test(combined) || sizeGb > 20) score -= 180;
  if (/\bDV\b/i.test(combined)) score -= 30;
  if (buttons[0]?.kind === 'hubcloud') score += 10;

  return { fileTitle, quality, isMkv, sizeGb, audioTracks, score, buttons };
}

function extractMovieReleases(html: string): ReleaseCandidate[] {
  const body = html.includes('<body') ? html.slice(html.indexOf('<body')) : html;
  const blocks = body.split(/<div[^>]+class=["'][^"']*\bdownload-item\b/i).slice(1);
  const out: ReleaseCandidate[] = [];

  for (const block of blocks) {
    const fileTitle = stripTags(
      block.match(/class=["'][^"']*\bfile-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '',
    );
    const headerMeta = stripTags(
      block.match(/class=["'][^"']*\bdownload-header\b[^"']*["'][^>]*>([\s\S]*?)<svg/i)?.[1] || '',
    );
    const buttons = extractButtonsFromHtml(block);
    const cand = buildReleaseCandidate(fileTitle || headerMeta, headerMeta, buttons);
    if (cand) out.push(cand);
  }
  return out;
}

function matchesEpisodeTitle(fileTitle: string, episodeTitle: string): boolean {
  const epNorm = normalizeTitle(episodeTitle);
  const fileNorm = normalizeTitle(fileTitle);
  if (epNorm.length < 5 || !fileNorm) return false;
  if (fileNorm.includes(epNorm)) return true;

  // Match distinctive tail after colon (e.g. "Chapter Twenty-One: The Hellbound Heart" -> "the hellbound heart")
  const parts = episodeTitle.split(':').map((p) => normalizeTitle(p)).filter((p) => p.length >= 6);
  return parts.some((part) => fileNorm.includes(part));
}

function parseEpisodeCode(text: string): { seasonNum: number | null; episodeNum: number | null } {
  const se = text.match(/\bS0?(\d{1,2})E0?(\d{1,3})\b/i);
  if (se) return { seasonNum: parseInt(se[1], 10), episodeNum: parseInt(se[2], 10) };
  const ep = text.match(/\bEpisode[-\s]?0?(\d{1,3})\b/i);
  return { seasonNum: null, episodeNum: ep ? parseInt(ep[1], 10) : null };
}

function extractSeriesReleases(
  html: string,
  season: number,
  episode: number,
  episodeTitle = '',
): ReleaseCandidate[] {
  const body = html.includes('<body') ? html.slice(html.indexOf('<body')) : html;
  const epBlocks = body.split(/class=["'][^"']*\bepisode-item\b/i).slice(1);
  const entries: EpisodeEntry[] = [];

  for (const sBlock of epBlocks) {
    const numText = stripTags(
      sBlock.match(/class=["'][^"']*\bepisode-number\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '',
    );
    const hTitle = stripTags(
      sBlock.match(/class=["'][^"']*\bepisode-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '',
    );
    const sMeta = stripTags(
      sBlock.match(/class=["'][^"']*\bepisode-meta\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '',
    );
    const blockSeasonM = `${numText} ${hTitle}`.match(/\bS0?(\d{1,2})(?:\.\d+)?\b/i);
    const blockSeason = blockSeasonM ? parseInt(blockSeasonM[1], 10) : null;

    const dlBlocks = sBlock.split(/class=["'][^"']*\bepisode-download-item\b/i).slice(1);
    for (const dBlock of dlBlocks) {
      const fileTitle = stripTags(
        dBlock.match(/class=["'][^"']*\bepisode-file-title\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '',
      );
      const fileInfo = stripTags(
        dBlock.match(/class=["'][^"']*\bepisode-file-info\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '',
      );
      const buttons = extractButtonsFromHtml(dBlock);
      if (buttons.length === 0) continue;

      const parsed = parseEpisodeCode(`${fileTitle} ${fileInfo}`);
      entries.push({
        seasonNum: parsed.seasonNum ?? blockSeason,
        episodeNum: parsed.episodeNum,
        fileTitle,
        metaContext: `${hTitle} ${sMeta} ${fileInfo}`,
        buttons,
      });
    }
  }

  // Fallback for series layouts that render flat download-item blocks
  if (entries.length === 0) {
    for (const cand of extractMovieReleases(html)) {
      const parsed = parseEpisodeCode(cand.fileTitle);
      entries.push({
        seasonNum: parsed.seasonNum,
        episodeNum: parsed.episodeNum,
        fileTitle: cand.fileTitle,
        metaContext: '',
        buttons: cand.buttons,
      });
    }
  }

  // Prefer episode-title match to handle split-part series (e.g. Netflix TMDB S2E1 = 4KHDHub S3E1)
  let targetSeason = season;
  let targetEpisode = episode;
  if (episodeTitle) {
    const titleHit = entries.find((e) => matchesEpisodeTitle(e.fileTitle, episodeTitle));
    if (titleHit?.seasonNum && titleHit?.episodeNum) {
      targetSeason = titleHit.seasonNum;
      targetEpisode = titleHit.episodeNum;
    }
  }

  const out: ReleaseCandidate[] = [];
  for (const e of entries) {
    if (e.seasonNum !== targetSeason || e.episodeNum !== targetEpisode) continue;
    const cand = buildReleaseCandidate(e.fileTitle, e.metaContext, e.buttons);
    if (cand) out.push(cand);
  }
  return out;
}

function selectTopCandidates(candidates: ReleaseCandidate[], limit = 2): ReleaseCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const picked: ReleaseCandidate[] = [];
  const seenQualities = new Set<string>();

  for (const c of sorted) {
    if (!seenQualities.has(c.quality)) {
      seenQualities.add(c.quality);
      picked.push(c);
      if (picked.length >= limit) return picked;
    }
  }
  return picked;
}

async function unwrapRedirectUrl(rawUrl: string, referer: string): Promise<string> {
  if (/hubcloud\.|hubdrive\./i.test(rawUrl)) return rawUrl;
  const res = await fetchText(rawUrl, referer, 5000);
  if (/hubcloud\.|hubdrive\./i.test(res.url)) return res.url;
  if (res.status !== 200 || isCloudflareChallengeHtml(res.text)) {
    throw new Error(formatHttpFailure('unwrap', res.url || rawUrl, res.status, res.text));
  }

  const m = res.text.match(/'o','([^']+)'/);
  if (!m) {
    throw new Error(`unwrap(${safeHost(res.url || rawUrl)}) missing redirect token`);
  }

  const s1 = Buffer.from(m[1], 'base64').toString('utf8');
  const s2 = Buffer.from(s1, 'base64').toString('utf8');
  const s3 = rot13(s2);
  const s4 = Buffer.from(s3, 'base64').toString('utf8');
  const parsed = JSON.parse(s4) as { o?: string };
  if (!parsed?.o) {
    throw new Error(`unwrap(${safeHost(res.url || rawUrl)}) malformed payload`);
  }
  return Buffer.from(parsed.o, 'base64').toString('utf8');
}

async function resolveDirectOrUnwrapVideoUrl(
  url: string,
  referer: string,
  reasons: string[],
  allowUnwrap = true,
  useRange = true,
): Promise<{ url: string; supportsRange: boolean } | null> {
  try {
    const headers: Record<string, string> = {
      ...BROWSER_HEADERS,
      Referer: referer,
    };
    if (useRange) headers['Range'] = 'bytes=0-1023';

    const res = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if ((res.status === 405 || res.status === 416) && useRange) {
      await res.body?.cancel().catch(() => {});
      return await resolveDirectOrUnwrapVideoUrl(url, referer, reasons, allowUnwrap, false);
    }
    if (res.status !== 200 && res.status !== 206) {
      const snippet = await res.text().catch(() => '');
      reasons.push(formatHttpFailure('probe', res.url || url, res.status, snippet));
      return null;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // Unwrap HubCloud 10Gbps link-generator wrappers (e.g. dl.php?link=https://video-downloads.googleusercontent.com/...)
    if (ct.includes('text/html')) {
      await res.body?.cancel().catch(() => {});
      if (!allowUnwrap) {
        reasons.push(`probe(${safeHost(res.url || url)}) returned text/html`);
        return null;
      }
      try {
        const linkParam = new URL(res.url || url).searchParams.get('link');
        if (linkParam && linkParam.startsWith('http')) {
          return await resolveDirectOrUnwrapVideoUrl(linkParam, res.url || url, reasons, false, useRange);
        }
      } catch {}
      reasons.push(`probe(${safeHost(res.url || url)}) HTML without ?link=`);
      return null;
    }

    if (ct.includes('application/json')) {
      await res.body?.cancel().catch(() => {});
      reasons.push(`probe(${safeHost(res.url || url)}) returned application/json`);
      return null;
    }

    // Read only the first chunk so 200-OK multi-GB streams without Range support never buffer into RAM
    if (res.body) {
      const reader = res.body.getReader();
      try {
        const { value } = await reader.read();
        if (value && value.length >= 4) {
          const head = Buffer.from(value.subarray(0, 8)).toString('utf8').trimStart().toLowerCase();
          if (head.startsWith('<!do') || head.startsWith('<htm') || head.startsWith('{')) {
            reasons.push(`probe(${safeHost(res.url || url)}) returned HTML/JSON body`);
            return null;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    return { url: res.url || url, supportsRange: res.status === 206 };
  } catch (err: any) {
    reasons.push(`probe(${safeHost(url)}) ${err?.name || 'Error'}: ${err?.message || err}`);
    return null;
  }
}

async function transferItApi(
  path: string,
  payload: Array<Record<string, unknown>>,
  reasons: string[],
): Promise<any | null> {
  try {
    const res = await fetch(`https://bt7.api.mega.co.nz${path}`, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        Origin: 'https://transfer.it',
        Referer: 'https://transfer.it/',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    if (res.status !== 200) {
      reasons.push(formatHttpFailure('transferit-api', path, res.status, text));
      return null;
    }
    return JSON.parse(text);
  } catch (err: any) {
    reasons.push(`transferit-api ${err?.name || 'Error'}: ${err?.message || err}`);
    return null;
  }
}

function decodeTransferItName(node: any): string | null {
  if (!node?.a || !node?.k) return null;
  try {
    const key = Buffer.from(String(node.k).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const aesKey = Buffer.alloc(16);
    if (key.length >= 32) {
      for (let i = 0; i < 16; i += 1) aesKey[i] = key[i] ^ key[i + 16];
    } else {
      key.copy(aesKey, 0, 0, Math.min(16, key.length));
    }
    const decipher = createDecipheriv('aes-128-cbc', aesKey, Buffer.alloc(16));
    decipher.setAutoPadding(false);
    const attr = Buffer.from(String(node.a).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const plain = Buffer.concat([decipher.update(attr), decipher.final()])
      .toString('utf8')
      .replace(/\0+$/, '');
    if (!plain.startsWith('MEGA')) return null;
    const parsed = JSON.parse(plain.slice(4)) as { n?: string };
    return parsed.n || null;
  } catch {
    return null;
  }
}

/**
 * transfer.it ("MGT Server") is MEGA-backed and serves plaintext bytes with
 * proper HTTP Range support, unlike the Google Drive mirrors that ignore Range.
 * Its download URL is stable, so it is the most reliable seekable mirror.
 */
async function resolveTransferIt(
  transferUrl: string,
  fileTitle: string,
  isMkv: boolean,
  reasons: string[],
): Promise<ResolvedDirectStream | null> {
  try {
    const parsed = new URL(transferUrl);
    const xh = decodeURIComponent(parsed.pathname.match(/\/t\/([^/?#]+)/)?.[1] || '');
    if (!xh) {
      reasons.push('transferit missing transfer handle');
      return null;
    }

    const info = await transferItApi(`/cs?id=${Date.now()}`, [{ a: 'xi', xh }], reasons);
    if (!info?.[0]) {
      reasons.push('transferit missing transfer metadata');
      return null;
    }
    if (info[0].pw) {
      reasons.push('transferit transfer is password-protected');
      return null;
    }

    const nodes = await transferItApi(
      `/cs?id=${Date.now()}&x=${encodeURIComponent(xh)}`,
      [{ a: 'f', c: 1, r: 1 }],
      reasons,
    );
    const files = (Array.isArray(nodes?.[0]?.f) ? nodes[0].f : []).filter(
      (node: any) => node && node.t === 0 && node.h && Number(node.s) > 0,
    );
    if (files.length === 0) {
      reasons.push('transferit transfer has no files');
      return null;
    }

    const lowerTitle = fileTitle.toLowerCase();
    const quality = lowerTitle.match(/\b(2160p|1080p|720p|480p)\b/)?.[1];
    const episode = lowerTitle.match(/\bs(\d{1,2})e(\d{1,3})\b/);
    const ranked = files
      .map((node: any) => {
        const name = decodeTransferItName(node) || '';
        const lowerName = name.toLowerCase();
        let score = 0;
        if (quality && lowerName.includes(quality)) score += 50;
        if (episode) {
          const compact = `s${Number(episode[1])}e${Number(episode[2])}`;
          if (lowerName.includes(compact)) score += 100;
        }
        return { node, name, score };
      })
      .sort((a: any, b: any) => b.score - a.score || Number(b.node.s) - Number(a.node.s));

    const best = ranked[0];
    const fileName = best.name || fileTitle || (isMkv ? 'video.mkv' : 'video.mp4');
    const referer = `https://transfer.it/t/${encodeURIComponent(xh)}`;
    const directUrl =
      `https://bt7.api.mega.co.nz/cs/g?x=${encodeURIComponent(xh)}` +
      `&n=${encodeURIComponent(best.node.h)}` +
      `&fn=${encodeURIComponent(fileName)}`;

    const probe = await fetch(directUrl, {
      headers: {
        ...BROWSER_HEADERS,
        Accept: '*/*',
        Origin: 'https://transfer.it',
        Referer: referer,
        Range: 'bytes=0-1023',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (probe.status !== 206) {
      const snippet = await probe.text().catch(() => '');
      reasons.push(formatHttpFailure('transferit', probe.url || directUrl, probe.status, snippet));
      return null;
    }
    if (probe.body) {
      const reader = probe.body.getReader();
      try {
        const { value } = await reader.read();
        if (value && value.length >= 4) {
          const head = Buffer.from(value.subarray(0, 8)).toString('utf8').trimStart().toLowerCase();
          if (head.startsWith('<!do') || head.startsWith('<htm') || head.startsWith('{')) {
            reasons.push('transferit returned HTML/JSON body');
            return null;
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }

    return {
      url: directUrl,
      referer,
      origin: 'https://transfer.it',
      isMkv,
      supportsRange: true,
    };
  } catch (err: any) {
    reasons.push(`transferit ${err?.name || 'Error'}: ${err?.message || err}`);
    return null;
  }
}

async function resolveHubCloud(
  hubCloudUrl: string,
  referer: string,
  isMkv: boolean,
  reasons: string[],
  fileTitle = '',
): Promise<ResolvedDirectStream | null> {
  const page = await fetchText(hubCloudUrl, referer);
  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    reasons.push(formatHttpFailure('hubcloud', page.url || hubCloudUrl, page.status, page.text));
    return null;
  }
  const varMatch = page.text.match(/var\s+url\s*=\s*'([^']+)'/);
  if (!varMatch?.[1]) {
    reasons.push(`hubcloud(${safeHost(page.url || hubCloudUrl)}) missing var url`);
    return null;
  }

  const linksPage = await fetchText(varMatch[1], page.url);
  if (linksPage.status !== 200 || isCloudflareChallengeHtml(linksPage.text)) {
    reasons.push(formatHttpFailure('linksPage', linksPage.url || varMatch[1], linksPage.status, linksPage.text));
    return null;
  }
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const hostCandidates: Array<{ rank: number; url: string }> = [];
  let am: RegExpExecArray | null;

  while ((am = aRe.exec(linksPage.text))) {
    const attrs = am[1];
    const text = stripTags(am[2]);
    let href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href || !href.startsWith('http')) continue;
    if (/\/admin\b|t\.me\/|login/i.test(href) || /login|telegram/i.test(text)) continue;

    if (/pixeldrain/i.test(href)) {
      href = href.replace('/u/', '/api/file/');
    }

    // MEGA-backed MGT mirror is range-capable and has a stable download URL.
    if (/transfer\.it\/t\//i.test(href)) {
      hostCandidates.push({ rank: 120, url: href });
      continue;
    }

    let rank = 0;
    if (/FSLv2|FSL Server/i.test(text) || /r2\.cloudflarestorage\.com/i.test(href)) rank = 100;
    else if (/Download File/i.test(text) || /workers\.dev/i.test(href)) rank = 90;
    else if (/PixelServer|pixeldrain/i.test(`${text} ${href}`)) rank = 80;
    else if (/Server\s*:\s*10Gbps|pixel\.hubcloud/i.test(`${text} ${href}`)) rank = 75;
    else if (/Download/i.test(text)) rank = 50;
    else continue;

    hostCandidates.push({ rank, url: href });
  }

  if (hostCandidates.length === 0) {
    reasons.push(`linksPage(${safeHost(linksPage.url || varMatch[1])}) 0 mirror links`);
    return null;
  }

  hostCandidates.sort((a, b) => b.rank - a.rank);

  // Prefer HTTP 206 Range-capable mirrors so browser/FFmpeg seeking works anywhere
  let fallback200: ResolvedDirectStream | null = null;
  for (const cand of hostCandidates) {
    if (/transfer\.it\/t\//i.test(cand.url)) {
      const transfer = await resolveTransferIt(cand.url, fileTitle, isMkv, reasons);
      if (transfer) return transfer;
      continue;
    }
    const probed = await resolveDirectOrUnwrapVideoUrl(cand.url, linksPage.url, reasons);
    if (!probed) continue;
    const resolved: ResolvedDirectStream = {
      url: probed.url,
      referer: linksPage.url,
      isMkv,
      supportsRange: probed.supportsRange,
    };
    if (probed.supportsRange) return resolved;
    if (!fallback200) fallback200 = resolved;
  }
  return fallback200;
}

async function resolveHubDriveToCloudUrl(
  hubDriveUrl: string,
  referer: string,
  reasons: string[],
): Promise<string | null> {
  const page = await fetchText(hubDriveUrl, referer);
  if (page.status !== 200 || isCloudflareChallengeHtml(page.text)) {
    reasons.push(formatHttpFailure('hubdrive', page.url || hubDriveUrl, page.status, page.text));
    return null;
  }
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = aRe.exec(page.text))) {
    const label = stripTags(am[2]);
    const href = am[1].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (href && /HubCloud/i.test(label)) {
      return href;
    }
  }
  reasons.push(`hubdrive(${safeHost(page.url || hubDriveUrl)}) missing HubCloud link`);
  return null;
}

async function resolveCandidateStream(
  candidate: ReleaseCandidate,
  detailUrl: string,
  reasons: string[],
): Promise<ResolvedDirectStream | null> {
  const triedHubCloudUrls = new Set<string>();
  let fallback: ResolvedDirectStream | null = null;

  for (const btn of candidate.buttons) {
    try {
      const targetUrl = await unwrapRedirectUrl(new URL(btn.href, detailUrl).href, detailUrl);
      if (btn.kind === 'hubcloud' || /hubcloud/i.test(targetUrl)) {
        if (triedHubCloudUrls.has(targetUrl)) continue;
        triedHubCloudUrls.add(targetUrl);
        const res = await resolveHubCloud(targetUrl, detailUrl, candidate.isMkv, reasons, candidate.fileTitle);
        if (res?.supportsRange) return res;
        if (res && !fallback) fallback = res;
      } else if (btn.kind === 'hubdrive' || /hubdrive/i.test(targetUrl)) {
        const cloudUrl = await resolveHubDriveToCloudUrl(targetUrl, detailUrl, reasons);
        if (cloudUrl && !triedHubCloudUrls.has(cloudUrl)) {
          triedHubCloudUrls.add(cloudUrl);
          const res = await resolveHubCloud(cloudUrl, targetUrl, candidate.isMkv, reasons, candidate.fileTitle);
          if (res?.supportsRange) return res;
          if (res && !fallback) fallback = res;
        }
      }
    } catch (err: any) {
      reasons.push(err?.message || String(err));
    }
  }
  return fallback;
}

export class FourKHDHubAdapter implements ProviderAdapter {
  readonly id = '4khdhub';
  readonly name = '4KHDHub';
  readonly isSupported = true;
  readonly supportedTypes = ['movie', 'series'] as const;
  readonly basePriority = 45;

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
    const [meta, baseUrl, episodeTitle] = await Promise.all([
      resolveMediaMetadata(req),
      getBaseUrl(),
      req.kind === 'series' ? resolveTmdbEpisodeTitle(req.tmdbId, season, episode) : Promise.resolve(''),
    ]);
    const searchTitles = [meta.title, meta.originalTitle].filter(Boolean);
    if (searchTitles.length === 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: ['Missing title metadata for 4KHDHub lookup'],
      };
    }

    const detailLookup = await findDetailUrl(baseUrl, searchTitles, req.kind, meta.year);
    const detailUrl = detailLookup.url;
    if (!detailUrl) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [detailLookup.reason || `Title "${searchTitles[0]}" not found on 4KHDHub`],
      };
    }

    diagnostics.push(`Matched page: ${detailUrl}`);
    const detail = await fetchText(detailUrl, `${baseUrl}/`);
    if (detail.status !== 200 || !detail.text) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, `Detail page HTTP ${detail.status}`],
      };
    }

    const rawCandidates =
      req.kind === 'movie'
        ? extractMovieReleases(detail.text)
        : extractSeriesReleases(detail.text, season, episode, episodeTitle);

    if (rawCandidates.length === 0) {
      return {
        providerId: this.id,
        providerName: this.name,
        isSupported: this.isSupported,
        sources: [],
        diagnostics: [...diagnostics, 'No matching non-archive release buttons found'],
      };
    }

    const topCandidates = selectTopCandidates(rawCandidates, 3);
    const failureReasons: string[] = [];
    const resolvedList = await Promise.allSettled(
      topCandidates.map((cand) => resolveCandidateStream(cand, detailUrl, failureReasons)),
    );

    const sources: ProviderSource[] = [];
    const epTag = req.kind === 'series' ? `-s${season}e${episode}` : '';

    for (let i = 0; i < topCandidates.length; i++) {
      const outcome = resolvedList[i];
      if (outcome.status !== 'fulfilled' || !outcome.value) continue;

      const cand = topCandidates[i];
      const stream = outcome.value;
      // Keep browser-friendly MP4/1080p above heavy MKV/2160p alternatives
      const tierPriority = cand.isMkv ? Math.max(30, this.basePriority - i * 5) : this.basePriority + 15 - i * 5;

      sources.push({
        id: `${this.id}-${req.kind}-${req.tmdbId}${epTag}-${sources.length}`,
        url: stream.url,
        type: 'mp4',
        quality: cand.quality.toUpperCase(),
        providerId: this.id,
        providerName: this.name,
        isEmbed: false,
        priority: tierPriority,
        audioTracks: cand.audioTracks.length > 0 ? cand.audioTracks : undefined,
        headers: {
          Referer: stream.referer,
          ...(stream.origin ? { Origin: stream.origin } : {}),
          'User-Agent': USER_AGENT,
          'X-Stream-Format': stream.isMkv ? 'mkv' : 'mp4',
        },
      });
    }

    if (sources.length > 0) {
      diagnostics.push(`✓ Extracted ${sources.length} direct stream(s) (${sources.map((s) => s.quality).join(', ')})`);
    } else {
      const uniqueReasons = Array.from(new Set(failureReasons.filter(Boolean))).slice(0, 6);
      diagnostics.push(
        uniqueReasons.length > 0
          ? `Mirror trace: ${uniqueReasons.join('; ')}`
          : 'All HubCloud/HubDrive mirrors failed reachability probe',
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
      const baseUrl = await getBaseUrl();
      const res = await fetch(`${baseUrl}/`, {
        method: 'HEAD',
        headers: BROWSER_HEADERS,
        redirect: 'follow',
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
