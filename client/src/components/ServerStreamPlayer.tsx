import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { ArrowLeft, ExitFullscreen, Fullscreen, MessageCircle, Radio, Spinner, Users, Volume, X, Zap } from './Icons';
import { useI18n } from '../i18n';
import { ChatPanel } from '../room/ChatPanel';
import { useRoom } from '../room/RoomContext';
import { u } from '../api';

interface Props {
  hlsUrl: string;
  title: string;
  subtitle?: string;
  onBack: () => void;
}

/**
 * Server Stream Player - Displays HLS stream from server-side Puppeteer capture
 * Used when embed sources don't support Player.js for full sync
 */
export function ServerStreamPlayer({ hlsUrl, title, subtitle, onBack }: Props) {
  const { t } = useI18n();
  const room = useRoom();
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showChat, setShowChat] = useState(true);
  const [fs, setFs] = useState(false);
  const [muted, setMuted] = useState(false);
  const hlsRef = useRef<Hls | null>(null);

  const isHost = room.isHost;

  const toggleFs = () => {
    if (!document.fullscreenElement) {
      containerRef.current?.requestFullscreen?.().catch(() => {});
      setFs(true);
    } else {
      document.exitFullscreen?.().catch(() => {});
      setFs(false);
    }
  };

  useEffect(() => {
    const onFsChange = () => setFs(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const targetUrl = u(hlsUrl) || hlsUrl;
    console.log('[ServerStreamPlayer] Loading HLS stream:', targetUrl);

    let retries = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        xhrSetup: (xhr) => { xhr.withCredentials = false; },
        lowLatencyMode: true,
        backBufferLength: 3,
        maxBufferLength: 2,
        maxMaxBufferLength: 4,
        maxBufferSize: 20 * 1000 * 1000,
        liveSyncDurationCount: 1, // Start immediately at latest chunk for minimum delay
        liveMaxLatencyDurationCount: 2, // Auto speed-up to stay in sync with live host
        liveDurationInfinity: true,
        highBufferWatchdogPeriod: 1,
        nudgeOffset: 0.1,
        nudgeMaxRetry: 5,
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 10,
        manifestLoadingRetryDelay: 500,
      });

      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        console.log('[ServerStreamPlayer] Manifest loaded, starting playback');
        setLoading(false);
        setError(null);
        video.play().catch((err) => {
          console.error('[ServerStreamPlayer] Autoplay failed:', err);
          setError('Click to play');
        });
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        console.warn('[ServerStreamPlayer] HLS error:', data);
        if (
          data.fatal &&
          (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
            data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
            data.type === Hls.ErrorTypes.NETWORK_ERROR)
        ) {
          if (retries < 30) {
            retries++;
            setLoading(true);
            setError(null);
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              if (hlsRef.current) {
                hlsRef.current.loadSource(targetUrl);
              }
            }, 1200);
            return;
          }
        }
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              setError('Network error - retrying...');
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              setError('Media error - recovering...');
              hls.recoverMediaError();
              break;
            default:
              setError('Fatal error - stream unavailable');
              hls.destroy();
              break;
          }
        }
      });

      hls.loadSource(targetUrl);
      hls.attachMedia(video);

      return () => {
        if (retryTimer) clearTimeout(retryTimer);
        console.log('[ServerStreamPlayer] Cleanup');
        hls.destroy();
        hlsRef.current = null;
      };
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Native HLS support (Safari)
      video.src = targetUrl;
      const onLoaded = () => {
        setLoading(false);
        setError(null);
        video.play().catch(() => setError('Click to play'));
      };
      const onErr = () => setError('Failed to load stream');
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('error', onErr);
      return () => {
        video.removeEventListener('loadedmetadata', onLoaded);
        video.removeEventListener('error', onErr);
      };
    } else {
      setError('HLS not supported in this browser');
    }
  }, [hlsUrl]);

  const handleVideoClick = () => {
    if (error === 'Click to play') {
      videoRef.current?.play();
      setError(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-ink flex">
      {/* Chat Panel - Left Side */}
      {showChat && (
        <div className="w-80 border-e border-white/10 flex flex-col bg-crypt">
          {/* Chat Header */}
          <div className="h-14 border-b border-white/10 flex items-center justify-between px-4">
            <div className="flex items-center gap-2">
              <MessageCircle className="size-5 text-gilt" />
              <span className="font-semibold text-bone">{t('chat')}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowChat(false)}
              className="inline-flex size-9 items-center justify-center rounded-full text-dust hover:bg-white/10 hover:text-bone transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              aria-label={t('cancel')}
            >
              <X className="size-5" />
            </button>
          </div>

          {/* Chat Content */}
          <div className="flex-1 overflow-hidden">
            <ChatPanel onClose={() => setShowChat(false)} />
          </div>

          {/* Room Info */}
          <div className="border-t border-white/10 p-3 bg-ash/50">
            <div className="flex items-center gap-2 text-sm text-dust">
              <Users className="size-4" />
              <span>{room.room?.members.length || 0} {t('watching')}</span>
            </div>
            {isHost && (
              <div className="mt-2 flex items-center gap-1.5 text-xs text-gilt">
                <Zap className="size-3.5 shrink-0" />
                <span>{t('youAreHost')}</span>
              </div>
            )}
            <div className="mt-2 flex items-center gap-1.5 text-xs text-dust">
              <Radio className="size-3.5 shrink-0" />
              <span>HLS Live Sync</span>
            </div>
          </div>
        </div>
      )}

      {/* Player Area - Right Side */}
      <div className="flex-1 flex flex-col relative">
        {/* Top Bar */}
        <div className="h-14 border-b border-white/10 flex items-center justify-between px-4 bg-crypt/95 backdrop-blur">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-white/12 bg-white/5 text-dust hover:bg-white/10 hover:text-bone transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              aria-label={t('back')}
            >
              <ArrowLeft className="size-5 rtl:-scale-x-100" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-bone font-semibold">{title}</h1>
              {subtitle && <p className="truncate text-xs text-dust">{subtitle}</p>}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (videoRef.current) {
                  videoRef.current.muted = !videoRef.current.muted;
                  setMuted(videoRef.current.muted);
                }
              }}
              aria-label={muted ? t('unmute') : t('mute')}
              className="inline-flex size-9 items-center justify-center rounded-full border border-white/12 bg-white/5 text-dust transition hover:border-gilt/40 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              title={muted ? t('unmute') : t('mute')}
            >
              <Volume level={muted ? 0 : 2} className="size-4" />
            </button>

            <button
              type="button"
              onClick={toggleFs}
              aria-label={fs ? t('exitFullscreen') : t('fullscreen')}
              className="inline-flex size-9 items-center justify-center rounded-full border border-white/12 bg-white/5 text-dust transition hover:border-gilt/40 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              title={fs ? t('exitFullscreen') : t('fullscreen')}
            >
              {fs ? <ExitFullscreen className="size-4" /> : <Fullscreen className="size-4" />}
            </button>

            {!showChat && (
              <button
                type="button"
                onClick={() => setShowChat(true)}
                className="flex min-h-9 items-center gap-2 rounded-full border border-gilt/30 bg-gilt/10 px-3.5 py-1.5 text-xs font-semibold text-gilt transition hover:border-gilt hover:bg-gilt/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                <MessageCircle className="size-4" />
                <span>{t('showChat')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Video Container */}
        <div
          ref={containerRef}
          onDoubleClick={toggleFs}
          className="flex-1 flex items-center justify-center bg-black relative select-none"
        >
          <video
            ref={videoRef}
            className="w-full h-full object-contain"
            onClick={handleVideoClick}
            playsInline
            muted={muted}
          />

          {/* Loading Overlay */}
          {loading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80">
              <Spinner className="size-12 text-gilt" />
              <p className="mt-4 text-sm text-dust">جاري استقبال بث المضيف...</p>
              <p className="mt-1 text-xs text-dust/60">تجهيز مشغل البث المباشر</p>
            </div>
          )}

          {/* Error Overlay */}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 gap-3 p-6 text-center">
              <p className="text-sm font-medium text-bone">{error}</p>
              {error === 'Click to play' && (
                <button
                  type="button"
                  onClick={handleVideoClick}
                  className="mt-1 rounded-full bg-blood px-6 py-2 text-sm font-semibold text-white transition hover:bg-blood-hot focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
                >
                  {t('play')}
                </button>
              )}
            </div>
          )}

          {/* Host Badge */}
          {isHost && !loading && !error && (
            <div className="absolute top-4 end-4 inline-flex items-center gap-1.5 rounded-full border border-gilt/30 bg-coal/80 px-3 py-1 text-xs text-gilt backdrop-blur">
              <Zap className="size-3.5 shrink-0" />
              <span>{t('streamingActive')}</span>
            </div>
          )}

          {/* Viewer Notice */}
          {!isHost && !loading && !error && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg border border-dust/30 bg-crypt/90 px-4 py-2 text-sm text-dust backdrop-blur">
              Host controls playback via server
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
