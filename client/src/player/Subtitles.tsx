import { useEffect, useRef, useState } from 'react';
import {
  activeHtml,
  DEFAULT_SUBTITLE_STYLE,
  evaluateCueTime,
  stripSdhFromHtml,
  type Cue,
  type SubtitleStyle,
} from './vtt';

const FONT_SIZE_CLASS: Record<SubtitleStyle['fontSize'], string> = {
  sm: 'text-[clamp(0.875rem,2.1cqw,1.45rem)]',
  md: 'text-[clamp(1.05rem,2.7cqw,1.95rem)]',
  lg: 'text-[clamp(1.25rem,3.3cqw,2.4rem)]',
  xl: 'text-[clamp(1.45rem,4.0cqw,2.9rem)]',
};

const BACKDROP_CLASS: Record<SubtitleStyle['backdrop'], string> = {
  none: 'bg-transparent [text-shadow:0_2px_6px_rgba(0,0,0,0.95),0_0_2px_rgba(0,0,0,0.95)]',
  subtle: 'bg-black/40 shadow-[0_2px_10px_rgba(0,0,0,0.5)]',
  cinema: 'bg-black/68 shadow-[0_4px_16px_rgba(0,0,0,0.7)]',
  solid: 'bg-black/92 border border-white/10 shadow-[0_6px_22px_rgba(0,0,0,0.85)]',
};

function positionClass(height: SubtitleStyle['height'], raised: boolean): string {
  if (height === 'high') return raised ? 'bottom-[10rem]' : 'bottom-[13%]';
  if (height === 'low') return raised ? 'bottom-[6.25rem]' : 'bottom-[3.5%]';
  return raised ? 'bottom-[7.5rem]' : 'bottom-[7%]';
}

/**
 * Subtitles are rendered by us (not the browser's native <track>) so they: work inside our
 * fullscreen container, auto-flip for Arabic/RTL (dir="auto"), and support customizable styling & SDH filtering.
 */
export function SubtitleOverlay({
  video,
  cues,
  offset = 0,
  driftRate = 1,
  raised,
  subStyle = DEFAULT_SUBTITLE_STYLE,
  currentTime,
  paused = false,
  playbackRate = 1,
}: {
  video: HTMLVideoElement | null;
  cues: Cue[] | null;
  offset?: number;
  driftRate?: number;
  raised: boolean;
  subStyle?: SubtitleStyle;
  currentTime?: number;
  paused?: boolean;
  playbackRate?: number;
}) {
  const [html, setHtml] = useState('');
  const extTimeRef = useRef<number | undefined>(currentTime);
  const extSyncWallRef = useRef<number>(performance.now());
  const pausedRef = useRef(paused);
  const rateRef = useRef(playbackRate);

  useEffect(() => {
    if (extTimeRef.current !== currentTime) {
      extTimeRef.current = currentTime;
      extSyncWallRef.current = performance.now();
    }
  }, [currentTime]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    rateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    if (!cues || (!video && typeof extTimeRef.current !== 'number')) { setHtml(''); return; }
    let raf = 0;
    let last = '';
    const tick = () => {
      let baseTime = 0;
      if (typeof extTimeRef.current === 'number') {
        const elapsedSec = pausedRef.current
          ? 0
          : Math.min(0.6, ((performance.now() - extSyncWallRef.current) / 1000) * rateRef.current);
        baseTime = extTimeRef.current + elapsedSec;
      } else {
        baseTime = video?.currentTime ?? 0;
      }
      const lookupTime = evaluateCueTime(baseTime, offset, driftRate);
      let h = activeHtml(cues, lookupTime);
      if (h && subStyle.cleanSdh) {
        h = stripSdhFromHtml(h);
      }
      if (h !== last) { last = h; setHtml(h); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [video, cues, offset, driftRate, subStyle.cleanSdh, typeof currentTime === 'number']);

  if (!html) return null;
  return (
    <div
      className={`pointer-events-none absolute inset-x-0 z-10 flex justify-center px-[5%] transition-[bottom] duration-300 ease-out ${positionClass(subStyle.height, raised)}`}
    >
      <div
        dir="auto"
        style={{ unicodeBidi: 'plaintext' }}
        className={`cue max-w-[min(56rem,100%)] rounded-md px-3.5 py-1.5 text-center font-medium leading-snug text-bone ${FONT_SIZE_CLASS[subStyle.fontSize]} ${BACKDROP_CLASS[subStyle.backdrop]}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
