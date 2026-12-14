import { useEffect, useRef, useState } from 'react';
import { activeHtml, evaluateCueTime, type Cue } from './vtt';

/**
 * Subtitles are rendered by us (not the browser's native <track>) so they: work inside our
 * fullscreen container, auto-flip for Arabic/RTL (dir="auto"), and move above the controls.
 */
export function SubtitleOverlay({
  video,
  cues,
  offset = 0,
  driftRate = 1,
  raised,
  currentTime,
  paused = false,
  playbackRate = 1,
}: {
  video: HTMLVideoElement | null;
  cues: Cue[] | null;
  offset?: number;
  driftRate?: number;
  raised: boolean;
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
      const h = activeHtml(cues, lookupTime);
      if (h !== last) { last = h; setHtml(h); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [video, cues, offset, driftRate, typeof currentTime === 'number']);

  if (!html) return null;
  return (
    <div className={`pointer-events-none absolute inset-x-0 z-10 flex justify-center px-[5%] transition-[bottom] duration-300 ease-out ${raised ? 'bottom-[7.5rem]' : 'bottom-[7%]'}`}>
      <div
        dir="auto"
        className="cue max-w-[min(56rem,100%)] rounded-md bg-black/65 px-3.5 py-1.5 text-center text-[clamp(1rem,2.7cqw,2rem)] font-medium leading-snug text-white shadow-[0_4px_14px_rgba(0,0,0,0.65)]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
