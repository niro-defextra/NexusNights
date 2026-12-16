import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { PlaybackConfigPublic, AniSkipTimingsPublic } from '../api-types';
import { ErrorState } from '../components/States';
import { Skel } from '../components/Skeleton';
import { Spinner } from '../components/Icons';
import { WatchPartyPlayer } from '../components/WatchPartyPlayer';
import { ServerStreamPlayer } from '../components/ServerStreamPlayer';
import { HostControlPanel } from '../components/HostControlPanel';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n';
import { Player, type PlayerHandle } from '../player/Player';
import { getProgress, isFinished, saveProgress } from '../progress';
import type { Panel } from '../room/RoomControls';
import { useRoom } from '../room/RoomContext';
import { WaitingRoom } from '../room/WaitingRoom';
import { useRoomSync } from '../room/useRoomSync';
import { go } from '../router';
import { prewarmNextEpisode, cancelPrewarm, shouldStartPrewarm, getPrewarmedMetadata } from '../util/prewarm';
import { registerBackHandler } from '../native/back-button';
import { desktopBridge } from '../native/desktopBridge';
import { isDesktop } from '../native/platform';
import { useStreamPrefetch } from '../streaming/StreamPrefetchContext';

export function Watch({ id }: { id: string }) {
  const { lang, t } = useI18n();
  const room = useRoom();
  const { getPrefetched, dismissJob } = useStreamPrefetch();
  const m = useAsync(async (s) => {
    const prewarmed = getPrewarmedMetadata(id);
    if (prewarmed) return prewarmed;
    return api.media(id, lang, s);
  }, [id, lang]);
  const handle = useRef<PlayerHandle>(null);
  const [ready, setReady] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [streamingConfig, setStreamingConfig] = useState<PlaybackConfigPublic | null>(
    () => getPrefetched(id)?.playback ?? null,
  );
  const [skipTimings, setSkipTimings] = useState<AniSkipTimingsPublic | null>(
    () => getPrefetched(id)?.skipTimings ?? null,
  );
  const [introDbTimings, setIntroDbTimings] = useState<AniSkipTimingsPublic | null>(null);
  const [streamingLoading, setStreamingLoading] = useState(false);
  const [streamingError, setStreamingError] = useState<string | null>(null);
  const [serverStreamHlsUrl, setServerStreamHlsUrl] = useState<string | null>(null);

  useEffect(() => {
    document.body.classList.add('is-watching');
    if (isDesktop()) {
      void desktopBridge.setWakeLock(true);
    }
    return () => {
      document.body.classList.remove('is-watching');
      if (isDesktop()) {
        void desktopBridge.setWakeLock(false);
        void desktopBridge.clearDiscordPresence();
      }
    };
  }, []);

  useEffect(() => {
    return registerBackHandler(() => {
      if (panel) {
        setPanel(null);
        return true;
      }
      go.home();
      return true;
    });
  }, [panel]);

  const media = m.data;

  // ── Fetch streaming config if no local playback available ────────────────────
  useEffect(() => {
    if (!media) return;
    if (!media.tmdbId || media.playback) {
      setStreamingConfig(null);
      setSkipTimings(null);
      setStreamingError(null);
      return;
    }

    const prefetched = getPrefetched(media.id) ?? getPrefetched(id);
    if (prefetched) {
      setStreamingConfig(prefetched.playback);
      if (prefetched.skipTimings) {
        setSkipTimings(prefetched.skipTimings);
      }
      setStreamingError(null);
      setStreamingLoading(false);
      dismissJob(media.id);
      if (id !== media.id) dismissJob(id);
      return;
    }

    if (streamingConfig) return;

    const ac = new AbortController();
    setStreamingLoading(true);
    setStreamingError(null);

    const fetchStreaming = async () => {
      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, 60000);

      try {
        let response;
        if (media.tmdbType === 'movie' || media.kind === 'movie') {
          response = await api.playbackMovie(media.tmdbId!, lang, ac.signal);
        } else if (media.season !== null && media.episode !== null) {
          response = await api.playbackTV(media.tmdbId!, media.season, media.episode, lang, ac.signal);
        } else {
          throw new Error('Invalid media type for streaming');
        }

        if (!ac.signal.aborted) {
          setStreamingConfig(response.playback);
          if (response.skipTimings) {
            setSkipTimings(response.skipTimings);
          }
          setStreamingError(null);
          setStreamingLoading(false);
        }
      } catch (err) {
        if (timedOut) {
          setStreamingError(
            lang === 'ar'
              ? 'استغرق تجهيز المصادر وقتاً أطول من المتوقع. حاول مرة أخرى.'
              : 'Source lookup took too long. Please retry.',
          );
          setStreamingLoading(false);
          return;
        }
        console.error('[Watch] Streaming fetch error:', err);
        if (!ac.signal.aborted) {
          setStreamingError(err instanceof Error ? err.message : 'Failed to load streaming sources');
          setStreamingLoading(false);
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    };

    void fetchStreaming();
    return () => ac.abort();
  }, [media?.id, media?.tmdbId, media?.playback, media?.kind, media?.season, media?.episode, media?.tmdbType, lang]);

  // Local playback and streaming responses without anime markers still get
  // community timestamps from the dedicated endpoint.
  useEffect(() => {
    setIntroDbTimings(null);
    if (!media?.tmdbId) return;

    const kind = media.tmdbType === 'movie' || media.kind === 'movie' ? 'movie' : 'tv';
    const season = kind === 'tv' ? media.season ?? undefined : undefined;
    const episode = kind === 'tv' ? media.episode ?? undefined : undefined;
    if (kind === 'tv' && (season == null || episode == null)) return;

    const ac = new AbortController();
    api.skipSegments(kind, media.tmdbId, season, episode, ac.signal)
      .then((result) => {
        if (!ac.signal.aborted) setIntroDbTimings(result.found ? result : null);
      })
      .catch(() => { /* markers are optional */ });

    return () => ac.abort();
  }, [media?.id, media?.tmdbId, media?.kind, media?.tmdbType, media?.season, media?.episode]);

  const activeSkipTimings = skipTimings?.found ? skipTimings : introDbTimings;
  // A room link is authoritative from the first render: never flash a solo
  // player while the socket is still connecting.
  const roomRequested = !!room.roomId;
  const roomMode = roomRequested && room.connection !== 'error';
  const connected = room.connection === 'connected' && !!room.me && !!room.state;
  const selected = room.state?.mediaId === id;

  // In a room, opening an episode means "ask the room to play it" (only controllers may).
  const selectSent = useRef(false);
  useEffect(() => {
    selectSent.current = false;
  }, [id]);

  useEffect(() => {
    if (!roomMode || !connected || selected || !media) return;
    if (room.canControl) {
      if (selectSent.current) return;
      selectSent.current = true;
      const p = getProgress(id);
      void room.send({ type: 'select', mediaId: id, position: p && !isFinished(p) && p.t > 10 ? p.t : 0 });
    } else {
      // If room has selected another media, follow the host
      if (room.state?.mediaId && room.state.mediaId !== id) {
        go.watch(room.state.mediaId);
      }
    }
  }, [roomMode, connected, selected, media, room.canControl, id, room.state?.mediaId]); // eslint-disable-line react-hooks/exhaustive-deps

  useRoomSync({ room, mediaId: id, handle, ready, onNeedsGesture: setNeedsGesture });

  // Next episode pre-warming
  const prewarmInitiated = useRef(false);
  useEffect(() => {
    prewarmInitiated.current = false;
  }, [media?.nextId]);

  useEffect(() => {
    return () => {
      cancelPrewarm();
    };
  }, []);

  // Monitor playback progress for pre-warming
  useEffect(() => {
    if (!ready || !media || !media.nextId || prewarmInitiated.current) return;

    const checkPrewarm = () => {
      const currentHandle = handle.current;
      if (!currentHandle) return;

      const currentTime = currentHandle.getTime();
      const duration = currentHandle.getDuration?.() || media.runtimeSec || 0;

      if (shouldStartPrewarm(currentTime, duration)) {
        prewarmInitiated.current = true;
        prewarmNextEpisode(media.nextId!, lang);
      }
    };

    // Check every 5 seconds
    const interval = setInterval(checkPrewarm, 5000);
    // Also check immediately
    checkPrewarm();

    return () => clearInterval(interval);
  }, [ready, media, lang, handle]);

  const startAt = useMemo(() => {
    const p = getProgress(id);
    return p && !isFinished(p) && p.t > 10 ? p.t : 0;
  }, [id]);

  // Update Discord Rich Presence when media loads in Standalone Desktop mode
  useEffect(() => {
    if (!isDesktop() || !media) return;
    const series = media.kind === 'series';
    const displayTitle = series ? media.titleName : media.title;
    const episodeSub = series
      ? [media.season !== null ? `S${media.season}` : null, media.episode !== null ? `E${media.episode}` : null, /^(?:Episode|الحلقة) \d+$/.test(media.title) ? null : media.title]
          .filter(Boolean)
          .join(' · ')
      : undefined;
    void desktopBridge.updateDiscordPresence({
      details: displayTitle,
      state: episodeSub || (series ? 'Watching Series' : 'Watching Movie'),
      largeImageText: displayTitle,
      startTimestamp: Math.floor(Date.now() / 1000),
    });
  }, [media?.id, media?.title, media?.titleName, media?.kind, media?.season, media?.episode]);

  if (m.error && !media) {
    const nf = m.error instanceof ApiError && m.error.status === 404;
    return <ErrorState title={nf ? t('notFound') : t('loadError')} hint={nf ? t('notFoundHint') : t('loadErrorHint')} onRetry={nf ? () => go.home() : m.reload} />;
  }
  if (!media) return <div className="fixed inset-0 bg-black"><Skel className="size-full rounded-none opacity-40" /></div>;

  if (roomRequested && room.connection === 'error') {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center bg-ink px-6">
        <ErrorState title={t('roomError')} hint={t('roomErrorHint')} onRetry={() => window.location.reload()} />
        <button
          type="button"
          onClick={() => { room.leaveRoom(); go.home(); }}
          className="rounded-xl border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-semibold text-bone transition hover:bg-white/10"
        >
          {t('leaveRoom')}
        </button>
      </div>
    );
  }

  if (roomRequested && (!connected || !selected || !room.room?.started)) {
    return (
      <WaitingRoom
        media={media}
        streamingConfig={streamingConfig}
        onStart={(customConfig) => {
          if (customConfig) {
            setStreamingConfig(customConfig);
          }
          if (room.canControl) {
            void room.startRoom();
          }
        }}
        onStartServerStream={(hlsUrl) => {
          // Server streaming mode activated
          setServerStreamHlsUrl(hlsUrl);
        }}
        onLeave={room.leaveRoom}
      />
    );
  }

  const isSeries = media.kind === 'series';
  const sub = isSeries
    ? [media.season !== null ? t('season', { n: media.season }) : null, media.episode !== null ? t('episodeLong', { n: media.episode }) : null, /^(?:Episode|الحلقة) \d+$/.test(media.title) ? null : media.title].filter(Boolean).join(' · ')
    : undefined;

  const guard = (fn: () => void) => () => (room.canControl ? fn() : room.toast(t('onlyHost')));
  const myName = room.me?.name;
  const othersWaiting = roomMode && room.state?.hold ? room.waitingFor.filter((n) => n !== myName) : [];
  const hold = othersWaiting.length > 0 ? t('waitingFor', { names: othersWaiting.join(', ') }) : null;

  const next = () => {
    if (!media.nextId) return;
    if (!roomMode) return go.watch(media.nextId);
    if (room.canControl) void room.send({ type: 'select', mediaId: media.nextId, position: 0 });
  };

  const handleBack = () => {
    if (media.tmdbId && (media.titleId.startsWith('movie-') || media.titleId.startsWith('tv-'))) {
      go.globalTitle(media.kind === 'series' ? 'series' : 'movie', media.tmdbId);
    } else {
      go.title(media.titleId);
    }
  };

  const activeStreamUrl = room.room?.streamUrl || serverStreamHlsUrl;

  const joinRoomPlayback = () => {
    const player = handle.current;
    if (!player) return;
    void player.play().then(() => setNeedsGesture(false)).catch(() => { /* still blocked */ });
  };

  return roomMode ? (
    activeStreamUrl ? (
      // Server-side streaming mode
      room.isHost ? (
        // Host sees control panel only (video is in popup)
        <HostControlPanel
          title={isSeries ? media.titleName : media.title}
          subtitle={sub}
          mode="screenShare"
          onBack={handleBack}
          onStopStream={async () => {
            setServerStreamHlsUrl(null);
            await room.send({ type: 'stream:stop' });
          }}
          onSelectMovie={() => {
            // Stop stream and navigate to home so host can create a new party
            void room.send({ type: 'stream:stop' });
            setServerStreamHlsUrl(null);
            room.leaveRoom();
            window.location.hash = '#/';
          }}
        />
      ) : (
        // Viewers see HLS stream
        <ServerStreamPlayer
          hlsUrl={activeStreamUrl}
          title={isSeries ? media.titleName : media.title}
          subtitle={sub}
          onBack={handleBack}
        />
      )
    ) : (
      // Regular watch party with sync
      <WatchPartyPlayer
        ref={handle}
        media={media}
        title={isSeries ? media.titleName : media.title}
        subtitle={sub}
        streamingConfig={streamingConfig}
        streamingLoading={streamingLoading}
        streamingError={streamingError}
        skipTimings={activeSkipTimings}
        startAt={0}
        hold={hold}
        needsGesture={needsGesture}
        onGesture={joinRoomPlayback}
        onBack={handleBack}
        onEnded={() => { if (room.canControl) void room.send({ type: 'pause', position: media.runtimeSec ?? 0 }); }}
        onReady={() => setReady(true)}
        onProgress={(tt, d) =>
          saveProgress(media.id, tt, d, {
            provider: streamingConfig?.source?.provider || (media.playback ? 'local' : undefined),
            tmdbId: media.tmdbId,
            kind: media.kind === 'series' ? 'tv' : 'movie',
            season: media.season ?? undefined,
            episode: media.episode ?? undefined,
          })
        }
      />
    )
  ) : (
    <Player
      key={media.id}
      ref={handle}
      media={media}
      streamingConfig={streamingConfig}
      streamingLoading={streamingLoading}
      streamingError={streamingError}
      skipTimings={activeSkipTimings}
      title={isSeries ? media.titleName : media.title}
      subtitle={sub}
      startAt={startAt}
      autoPlay={true}
      hasNext={isSeries && !!media.nextId}
      onBack={handleBack}
      onNext={next}
      onProgress={(tt, d) =>
        saveProgress(media.id, tt, d, {
          provider: streamingConfig?.source?.provider || (media.playback ? 'local' : undefined),
          tmdbId: media.tmdbId,
          kind: media.kind === 'series' ? 'tv' : 'movie',
          season: media.season ?? undefined,
          episode: media.episode ?? undefined,
        })
      }
      onReady={() => setReady(true)}
    />
  );
}
