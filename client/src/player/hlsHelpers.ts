export interface HlsQualityLevel {
  id: number;
  height?: number;
  bitrate?: number;
  label: string;
}

export interface NormalizedAudioTrack {
  id: number;
  label: string;
  lang?: string;
  channels?: number;
  default?: boolean;
}

/** "1080p" → 1080, "720p" → 720, "4K" → 2160. Unknown labels return 0. */
export function qualityHeight(quality?: string): number {
  if (!quality) return 0;
  const m = quality.match(/(\d{3,4})\s*p/i);
  if (m) return Number(m[1]);
  if (/4k|2160/i.test(quality)) return 2160;
  return 0;
}

export function formatBitrateHint(bitrate?: number): string | undefined {
  if (!bitrate || bitrate <= 0) return undefined;
  if (bitrate >= 1_000_000) return `${(bitrate / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bitrate / 1000)} kbps`;
}

export function extractSortedLevels(
  levels: Array<{ height?: number; bitrate?: number; name?: string }>,
): HlsQualityLevel[] {
  return levels
    .map((lvl, idx) => {
      const h = lvl.height || qualityHeight(lvl.name) || undefined;
      const kbps = lvl.bitrate ? Math.round(lvl.bitrate / 1000) : 0;
      return {
        id: idx,
        height: h,
        bitrate: lvl.bitrate || 0,
        label: h ? (h >= 2160 ? `${h}p (4K)` : `${h}p`) : (kbps > 0 ? `${kbps}k` : ''),
      };
    })
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
}

/** Normalize language tags/labels (e.g. "eng", "en-US", "English", "ara", "العربية") to ISO-639-1 where known. */
export function normalizeAudioLang(lang?: string, label?: string): string {
  const raw = String(lang || '').trim().toLowerCase();
  const text = String(label || '').trim().toLowerCase();
  const combined = `${raw} ${text}`;

  if (
    raw === 'en' ||
    raw === 'eng' ||
    raw.startsWith('en-') ||
    raw.startsWith('en_') ||
    /\b(english|ingiliz|ingil|orijinal|original)\b/i.test(combined)
  ) {
    return 'en';
  }
  if (
    raw === 'ar' ||
    raw === 'ara' ||
    raw.startsWith('ar-') ||
    raw.startsWith('ar_') ||
    /arabic|عرب/i.test(combined)
  ) {
    return 'ar';
  }
  if (
    raw === 'tr' ||
    raw === 'tur' ||
    raw.startsWith('tr-') ||
    raw.startsWith('tr_') ||
    /turk|türk|dublaj/i.test(combined)
  ) {
    return 'tr';
  }
  return raw;
}

/**
 * Pick the best audio track index:
 * 1. Saved user preference (if matched and not overridden by preferEnglish)
 * 2. English audio track when available
 * 3. Arabic audio track
 * 4. Stream default or track 0
 */
export function pickPreferredAudioTrack(
  tracks: NormalizedAudioTrack[],
  savedLang: string | null,
  preferEnglish = true,
): number {
  if (!tracks.length) return 0;

  const enIdx = tracks.findIndex((t) => normalizeAudioLang(t.lang, t.label) === 'en');
  const arIdx = tracks.findIndex((t) => normalizeAudioLang(t.lang, t.label) === 'ar');

  if (preferEnglish && enIdx >= 0) {
    // Only honor a non-English saved preference if the user didn't want English-first
    // or explicitly chose Arabic.
    if (savedLang && normalizeAudioLang(savedLang) === 'ar' && arIdx >= 0) {
      return arIdx;
    }
    return enIdx;
  }

  if (savedLang) {
    const normSaved = normalizeAudioLang(savedLang);
    const savedIdx = tracks.findIndex((t) => normalizeAudioLang(t.lang, t.label) === normSaved);
    if (savedIdx >= 0) return savedIdx;
  }

  if (enIdx >= 0) return enIdx;
  if (arIdx >= 0) return arIdx;

  const defIdx = tracks.findIndex((t) => t.default);
  return defIdx >= 0 ? defIdx : 0;
}

export function hasEnglishAudioTrack(tracks: NormalizedAudioTrack[]): boolean {
  return tracks.some((t) => normalizeAudioLang(t.lang, t.label) === 'en');
}

/**
 * True when a stream explicitly declares audio track language(s) (e.g. "tr", "Turkish", "ar", "fr")
 * and NONE of them is English. Unknown/untagged tracks ("und", "audio_0") return false.
 */
export function hasExplicitNonEnglishOnlyAudio(tracks: NormalizedAudioTrack[]): boolean {
  if (!tracks.length) return false;
  if (hasEnglishAudioTrack(tracks)) return false;

  return tracks.some((t) => {
    const lang = String(t.lang || '').trim().toLowerCase();
    const label = String(t.label || '').trim().toLowerCase();
    const hasLang = lang.length > 0 && lang !== 'und' && lang !== 'unknown';
    const hasMeaningfulLabel =
      label.length > 0 &&
      !/^(track|audio|stream|sound)[\s_-]*\d*$/i.test(label) &&
      label !== 'und' &&
      label !== 'unknown';
    return hasLang || hasMeaningfulLabel;
  });
}
