import { AD_PATH_RE, isBlockedHostname } from './playlist-probe';

export interface ResolvedSubtitle {
  url: string;
  language: string;
  label: string;
}

const SUB_URL_CANDIDATE_RE = /https?:\\?\/\\?\/[^\s"'<>`]+\.(?:vtt|srt)(?:\?[^\s"'<>`\\]*)?/gi;
const STANDALONE_SUB_URL_RE = /\.(?:vtt|srt)(?:\?|$)/i;
const SUB_NOISE_RE = /(?:thumb|thumbs|thumbnail|thumbnails|storyboard|sprite|sprites|preview|trickplay|bif|chapter|chapters|seek|(?:seg|segment|chunk|part|frag)[_-]?\d+|_\d{3,}\.vtt)/i;

const SUB_LANG_TOKENS: Array<{ code: string; name: string; re: RegExp }> = [
  { code: 'ar', name: 'العربية', re: /(?:^|[\/_.\-?&=#])(?:ar|ara|arabic|عرب)(?:$|[\/_.\-&])/i },
  { code: 'en', name: 'English', re: /(?:^|[\/_.\-?&=#])(?:en|eng|english)(?:$|[\/_.\-&])/i },
  { code: 'tr', name: 'Türkçe', re: /(?:^|[\/_.\-?&=#])(?:tr|tur|turkish)(?:$|[\/_.\-&])/i },
  { code: 'fr', name: 'Français', re: /(?:^|[\/_.\-?&=#])(?:fr|fre|fra|french)(?:$|[\/_.\-&])/i },
  { code: 'es', name: 'Español', re: /(?:^|[\/_.\-?&=#])(?:es|spa|spanish)(?:$|[\/_.\-&])/i },
  { code: 'de', name: 'Deutsch', re: /(?:^|[\/_.\-?&=#])(?:de|ger|deu|german)(?:$|[\/_.\-&])/i },
  { code: 'it', name: 'Italiano', re: /(?:^|[\/_.\-?&=#])(?:it|ita|italian)(?:$|[\/_.\-&])/i },
  { code: 'pt', name: 'Português', re: /(?:^|[\/_.\-?&=#])(?:pt|por|portuguese)(?:$|[\/_.\-&])/i },
  { code: 'ru', name: 'Русский', re: /(?:^|[\/_.\-?&=#])(?:ru|rus|russian)(?:$|[\/_.\-&])/i },
  { code: 'ja', name: '日本語', re: /(?:^|[\/_.\-?&=#])(?:ja|jpn|japanese)(?:$|[\/_.\-&])/i },
];

export function inferSubtitleMeta(urlStr: string, explicitLabel?: string, explicitLang?: string): { language: string; label: string } {
  const hint = `${explicitLang || ''} ${explicitLabel || ''} ${urlStr}`.trim();
  for (const entry of SUB_LANG_TOKENS) {
    if (entry.re.test(hint)) {
      return { language: entry.code, label: explicitLabel?.trim() || entry.name };
    }
  }
  const cleanLang = (explicitLang || '').trim().toLowerCase().slice(0, 8);
  return {
    language: cleanLang || 'en',
    label: explicitLabel?.trim() || (cleanLang ? cleanLang.toUpperCase() : 'Subtitles'),
  };
}

export function isCapturableSubtitleUrl(urlStr: string): boolean {
  if (!/^https?:\/\//i.test(urlStr)) return false;
  if (!STANDALONE_SUB_URL_RE.test(urlStr)) return false;
  if (SUB_NOISE_RE.test(urlStr) || AD_PATH_RE.test(urlStr) || isBlockedHostname(urlStr)) return false;
  return true;
}

export function unescapeCandidateUrl(raw: string): string {
  return raw
    .replace(/\\\//g, '/')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&')
    .replace(/\\+$/, '')
    .trim();
}

export function sortCapturedSubtitles(list: ResolvedSubtitle[]): ResolvedSubtitle[] {
  return [...list].sort((a, b) => {
    if (a.language === 'ar' && b.language !== 'ar') return -1;
    if (b.language === 'ar' && a.language !== 'ar') return 1;
    if (a.language === 'en' && b.language !== 'en') return -1;
    if (b.language === 'en' && a.language !== 'en') return 1;
    return a.label.localeCompare(b.label);
  }).slice(0, 12);
}

export function extractSubtitlesFromHtml(html: string): ResolvedSubtitle[] {
  const found = new Map<string, ResolvedSubtitle>();
  const trackObjRe = /\{[^{}]*?"(?:file|url|src)"\s*:\s*"([^"]+\.(?:vtt|srt)[^"]*)"[^{}]*\}/gi;
  let tm: RegExpExecArray | null;
  while ((tm = trackObjRe.exec(html)) !== null) {
    const u = unescapeCandidateUrl(tm[1]);
    if (!isCapturableSubtitleUrl(u)) continue;
    if (/\b(?:kind|type)\s*"\s*:\s*"(?:thumbnails?|chapters?|metadata)"/i.test(tm[0])) continue;
    const labelMatch = /"(?:label|name|title)"\s*:\s*"([^"]+)"/i.exec(tm[0]);
    const langMatch = /"(?:srclang|lang|language)"\s*:\s*"([^"]+)"/i.exec(tm[0]);
    const meta = inferSubtitleMeta(u, labelMatch?.[1], langMatch?.[1]);
    if (!found.has(u)) found.set(u, { url: u, ...meta });
  }

  for (const m of html.match(SUB_URL_CANDIDATE_RE) || []) {
    const u = unescapeCandidateUrl(m);
    if (!isCapturableSubtitleUrl(u) || found.has(u)) continue;
    found.set(u, { url: u, ...inferSubtitleMeta(u) });
  }
  return sortCapturedSubtitles(Array.from(found.values()));
}
