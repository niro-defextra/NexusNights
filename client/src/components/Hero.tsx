import { useState, useEffect } from 'react';
import { api, u } from '../api';
import { fmtCount, fmtRuntime } from '../format';
import { useI18n } from '../i18n';
import type { TitleSummary } from '../api-types';
import { Info, Play, Spinner, Star, Users } from './Icons';

interface Props {
  hero: TitleSummary & { logoUrl?: string | null; logoRatio?: number | null };
  /** Used when TMDB has no backdrop (e.g. no API key): a generated still from the library. */
  fallbackImage?: string | null;
  resumable?: boolean;
  /** When false the primary CTA becomes an honest "View details" action. */
  playable?: boolean;
  playStatus?: 'sniffing' | 'ready' | 'error';
  onPlay: () => void;
  onInfo: () => void;
  /** Optional secondary social CTA ("Watch together"). */
  onWatchTogether?: () => void;
}

export function Hero({
  hero,
  fallbackImage,
  resumable,
  playable = true,
  playStatus,
  onPlay,
  onInfo,
  onWatchTogether,
}: Props) {
  const { t, num, lang } = useI18n();
  const [logoUrl, setLogoUrl] = useState<string | null>(hero.logoUrl || null);
  const [logoFailed, setLogoFailed] = useState(false);

  const candidates = [hero.backdropUrl, fallbackImage, hero.posterUrl].filter(Boolean) as string[];
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  const img = candidates.find((c) => !failedUrls.has(c)) ?? null;
  const meta: string[] = [];
  if (hero.year) meta.push(num(hero.year).replace(/[,٬]/g, ''));
  if (hero.kind === 'series') {
    if (hero.seasonCount) meta.push(fmtCount(hero.seasonCount, 'seasonCount1', 'seasonsCount', t));
    else if (hero.episodeCount) meta.push(fmtCount(hero.episodeCount, 'episodeCount1', 'episodesCount', t));
  } else {
    const r = fmtRuntime(hero.runtimeSec, t);
    if (r) meta.push(r);
  }

  // Attempt to resolve transparent TMDB title logo matching current site language
  useEffect(() => {
    setLogoFailed(false);

    // Extract TMDB ID if present in id (e.g. movie-550 or tv-1399)
    let tmdbId: number | null = null;
    let kind: 'movie' | 'tv' = hero.kind === 'series' ? 'tv' : 'movie';

    if (hero.id.startsWith('movie-')) {
      tmdbId = parseInt(hero.id.replace('movie-', ''), 10);
      kind = 'movie';
    } else if (hero.id.startsWith('tv-')) {
      tmdbId = parseInt(hero.id.replace('tv-', ''), 10);
      kind = 'tv';
    }

    if (hero.logoUrl) {
      setLogoUrl(hero.logoUrl);
      return;
    }

    let active = true;
    if (tmdbId && !isNaN(tmdbId)) {
      api.tmdbLogo(kind, tmdbId, lang)
        .then((res) => {
          if (active && res?.logoUrl) {
            setLogoUrl(res.logoUrl);
          }
        })
        .catch(() => {});
    }
    return () => { active = false; };
  }, [hero.id, hero.logoUrl, hero.kind, lang]);

  return (
    <section className="relative isolate h-[clamp(29rem,68vh,42rem)] sm:h-[clamp(36rem,78vh,54rem)] w-full overflow-hidden select-none">
      {img ? (
        <img
          key={img}
          src={u(img)}
          alt=""
          {...({ fetchpriority: 'high' } as Record<string, string>)}
          decoding="async"
          onError={() =>
            setFailedUrls((prev) => {
              if (prev.has(img)) return prev;
              const next = new Set(prev);
              next.add(img);
              return next;
            })
          }
          className="absolute inset-0 -z-20 size-full origin-[center_20%] object-cover object-[center_18%] sm:object-[center_16%] motion-safe:animate-drift"
        />
      ) : (
        <div className="absolute inset-0 -z-20 bg-[radial-gradient(ellipse_at_70%_30%,#2a0d14_0%,#150c0f_55%,#0a0708_100%)]" />
      )}

      {/* Cinematic multi-stop gradient grading */}
      {/* 1. Horizontal vignette keeping text area pitch-dark and artwork focal point visible */}
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-ink via-ink/85 via-40% to-transparent sm:from-ink/95 sm:via-ink/75 rtl:bg-gradient-to-l" />
      {/* 2. Bottom dissolve merging the hero base directly into the page content */}
      <div className="absolute inset-x-0 bottom-0 -z-10 h-64 bg-gradient-to-t from-ink via-ink/85 to-transparent sm:h-56 sm:via-ink/75" />
      {/* 3. Top shadow protecting header navigation buttons */}
      <div className="absolute inset-x-0 top-0 -z-10 h-28 bg-gradient-to-b from-ink/80 via-ink/25 to-transparent" />
      {/* 4. Soft peripheral vignette */}
      <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_75%_35%,transparent_45%,rgba(10,7,8,0.65)_100%)] rtl:bg-[radial-gradient(ellipse_at_25%_35%,transparent_45%,rgba(10,7,8,0.65)_100%)]" />

      {/* Hero Content Body */}
      <div className="absolute inset-x-0 bottom-8 sm:bottom-14 px-[var(--pad)] pt-20">
        <div key={`${hero.id}-${lang}`} className="max-w-2xl">
          {/* Authentic TMDB Logo Artwork or Clean Typographic Fallback */}
          {logoUrl && !logoFailed ? (
            <h1 className="mb-3.5 sm:mb-4.5 animate-hero-reveal [animation-delay:80ms] max-w-[min(26rem,85%)]">
              <img
                src={u(logoUrl)}
                alt={hero.title}
                className="max-h-20 sm:max-h-28 md:max-h-32 w-auto object-contain select-none drop-shadow-[0_4px_24px_rgba(0,0,0,0.95)]"
                onError={() => setLogoFailed(true)}
              />
            </h1>
          ) : (
            <h1
              dir="auto"
              className="animate-hero-reveal font-display text-[clamp(1.85rem,5.5vw,3.8rem)] font-extrabold leading-[1.08] text-bone tracking-tight rtl:tracking-normal drop-shadow-[0_2px_24px_rgba(0,0,0,0.95)] mb-3 [animation-delay:80ms]"
            >
              {hero.title}
            </h1>
          )}

          {/* Metadata Row */}
          <div className="flex animate-rise flex-wrap items-center gap-x-3 gap-y-1.5 text-xs sm:text-sm text-dust [animation-delay:160ms]">
            {hero.rating ? (
              <span className="inline-flex items-center gap-1 font-bold text-gilt">
                <Star className="size-3.5 fill-gilt text-gilt" />
                {hero.rating.toFixed(1)}
              </span>
            ) : null}
            <span className="font-medium text-gilt/90 after:ms-3 after:text-ash after:content-['•']">
              {hero.kind === 'series' ? t('series') : t('movie')}
            </span>
            {meta.map((m, i) => (
              <span key={i} className="font-medium text-bone/80 after:ms-3 after:text-ash after:content-['•'] last:after:content-none">
                {m}
              </span>
            ))}
            {hero.genres.slice(0, 3).map((g) => (
              <span
                key={g}
                className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[0.68rem] font-medium uppercase tracking-wider text-bone/80"
              >
                {g}
              </span>
            ))}
          </div>

          {/* Synopsis */}
          {hero.overview && (
            <p
              dir="auto"
              className="mt-3 line-clamp-2 sm:line-clamp-3 text-[0.88rem] sm:text-[0.94rem] leading-relaxed text-bone/80 animate-rise [animation-delay:240ms]"
            >
              {hero.overview}
            </p>
          )}

          {/* Call-to-Action Buttons */}
          <div className="mt-5 sm:mt-6 flex animate-rise flex-wrap items-center gap-3 [animation-delay:320ms]">
            {playable ? (
              <>
                <button
                  onClick={onPlay}
                  className={`btn-cinema group inline-flex h-11 sm:h-12 items-center gap-2.5 rounded-xl bg-blood px-7 sm:px-9 text-sm sm:text-base font-bold tracking-wide text-white transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${
                    playStatus === 'ready'
                      ? 'ring-2 ring-gilt/75 shadow-[0_10px_32px_rgba(212,175,106,0.3)] hover:bg-blood-hot'
                      : 'shadow-[0_6px_24px_rgba(220,48,68,0.5)] hover:bg-blood-hot hover:shadow-[0_10px_32px_rgba(220,48,68,0.65)] hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98]'
                  }`}
                >
                  {playStatus === 'sniffing' ? (
                    <Spinner className="size-4 sm:size-5" aria-hidden="true" />
                  ) : (
                    <Play className="size-4 sm:size-5 transition-transform duration-200 ease-[var(--ease-out-expo)] group-hover:scale-110 rtl:-scale-x-100" aria-hidden="true" />
                  )}
                  <span>
                    {playStatus === 'sniffing'
                      ? lang === 'ar' ? 'جاري التجهيز…' : 'Preparing…'
                      : playStatus === 'ready'
                      ? lang === 'ar' ? 'جاهز — تشغيل الآن' : 'Ready — Watch Now'
                      : resumable
                      ? t('resume')
                      : t('play')}
                  </span>
                </button>
                <button
                  onClick={onInfo}
                  className="group inline-flex h-11 sm:h-12 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.08] px-5 sm:px-7 text-sm sm:text-base font-semibold text-bone backdrop-blur-md transition-[transform,background-color,border-color,color] duration-200 ease-[var(--ease-out-expo)] hover:border-gilt/40 hover:bg-white/[0.14] hover:text-gilt hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                >
                  <Info className="size-4 sm:size-5 transition-transform duration-200 group-hover:rotate-12" aria-hidden="true" />
                  <span>{t('moreInfo')}</span>
                </button>
              </>
            ) : (
              <button
                onClick={onInfo}
                className="btn-cinema group inline-flex h-11 sm:h-12 items-center gap-2.5 rounded-xl bg-blood px-7 sm:px-9 text-sm sm:text-base font-bold tracking-wide text-white shadow-[0_6px_24px_rgba(220,48,68,0.5)] hover:bg-blood-hot hover:shadow-[0_10px_32px_rgba(220,48,68,0.65)] hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                <Info className="size-4 sm:size-5 transition-transform duration-200 group-hover:rotate-12" aria-hidden="true" />
                <span>{t('viewDetails')}</span>
              </button>
            )}
            {onWatchTogether && (
              <button
                onClick={onWatchTogether}
                className="group inline-flex h-11 sm:h-12 items-center gap-2 rounded-xl border border-gilt/30 bg-gilt/[0.08] px-5 sm:px-7 text-sm sm:text-base font-semibold text-gilt backdrop-blur-md transition-[transform,background-color,border-color,color] duration-200 ease-[var(--ease-out-expo)] hover:border-gilt/60 hover:bg-gilt/15 hover:text-bone hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                <Users className="size-4 sm:size-5" aria-hidden="true" />
                <span>{t('brandTag')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
