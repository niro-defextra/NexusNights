import type { SniffedTrailerState } from './useSniffedTrailer';

interface Props {
  trailer: SniffedTrailerState;
  closeLabel: string;
  exitHint: string;
  backdropClassName?: string;
}

/**
 * Shared native <video> layer that transitions smoothly between hero backdrop
 * preview (muted, filling hero behind vignettes) and fullscreen theater mode.
 */
export function SniffedTrailerLayer({
  trailer,
  closeLabel,
  exitHint,
  backdropClassName = 'size-full object-cover object-center scale-[1.05]',
}: Props) {
  const {
    videoRef,
    trailerStreamUrl,
    fallbackYoutubeKey,
    videoReady,
    isImmersive,
    showBackdropVideo,
    exitTrailer,
    onVideoReady,
    onVideoError,
  } = trailer;

  const showIframeFallback = isImmersive && !trailerStreamUrl && Boolean(fallbackYoutubeKey);

  return (
    <div
      className={
        isImmersive
          ? 'fixed inset-0 z-[999] bg-black/95 flex items-center justify-center cursor-pointer select-none animate-[fade_0.4s_ease]'
          : `absolute inset-0 -z-20 overflow-hidden pointer-events-none transition-opacity duration-1000 ${
              showBackdropVideo && trailerStreamUrl && videoReady ? 'opacity-100' : 'opacity-0'
            }`
      }
      onClick={isImmersive ? exitTrailer : undefined}
    >
      {showIframeFallback ? (
        <div
          className="relative w-full max-w-5xl aspect-video mx-4 rounded-xl overflow-hidden border border-white/15 bg-black shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <iframe
            title="Trailer"
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(fallbackYoutubeKey!)}?autoplay=1&rel=0&playsinline=1`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="size-full border-0"
          />
        </div>
      ) : (
        <video
          ref={videoRef}
          playsInline
          preload="auto"
          loop
          muted={!isImmersive}
          onCanPlay={onVideoReady}
          onPlaying={onVideoReady}
          onError={onVideoError}
          className={
            !trailerStreamUrl
              ? 'hidden'
              : isImmersive
              ? 'size-full object-contain'
              : backdropClassName
          }
        />
      )}

      {isImmersive && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              exitTrailer();
            }}
            className="absolute top-6 end-6 z-50 flex size-11 items-center justify-center rounded-full bg-black/60 border border-white/20 text-white/90 hover:bg-black/90 hover:scale-110 active:scale-95 transition-all backdrop-blur-md cursor-pointer"
            aria-label={closeLabel}
          >
            <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-sm text-white/85 pointer-events-none font-medium bg-black/75 px-5 py-2.5 rounded-full border border-white/15 select-none">
            {exitHint}
          </div>
        </>
      )}
    </div>
  );
}
