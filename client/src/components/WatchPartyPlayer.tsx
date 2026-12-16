import { forwardRef, useEffect, useState } from 'react';
import type { PlayerHandle } from '../player/Player';
import { Player } from '../player/Player';
import { Copy, Play } from '../components/Icons';
import { Avatar } from '../components/Avatar';
import { useRoom } from '../room/RoomContext';
import { RoomButtons, RoomOverlay, type Panel } from '../room/RoomControls';
import { useI18n } from '../i18n';
import type { AniSkipTimingsPublic, EpisodeDetail, PlaybackConfigPublic } from '../api-types';

interface Props {
  media: EpisodeDetail;
  title: string;
  subtitle?: string;
  streamingConfig?: PlaybackConfigPublic | null;
  streamingLoading?: boolean;
  streamingError?: string | null;
  skipTimings?: AniSkipTimingsPublic | null;
  startAt: number;
  hold: string | null;
  needsGesture: boolean;
  onGesture: () => void;
  onBack: () => void;
  onEnded: () => void;
  onReady: () => void;
  onProgress: (t: number, d: number) => void;
}

/**
 * Watch Together, in the player. The film is full-bleed; party controls live in
 * the player's own control bar so fullscreen keeps chat, people and reactions.
 */
export const WatchPartyPlayer = forwardRef<PlayerHandle, Props>(
  ({ media, title, subtitle, streamingConfig, streamingLoading, streamingError, skipTimings, startAt, hold, needsGesture, onGesture, onBack, onEnded, onReady, onProgress }, ref) => {
    const { t, lang } = useI18n();
    const ar = lang === 'ar';
    const room = useRoom();
    const [panel, setPanel] = useState<Panel>(null);
    const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);

    const isHost = room.isHost;
    const canControl = room.canControl;
    const members = room.room?.members ?? [];
    const shouldAutoPlay = room.state?.playing ?? false;
    const queueFirst = room.room?.queue?.[0] ?? null;
    const fallbackNextEpisode = media.kind === 'series' && media.nextId
      ? {
          mediaId: media.nextId,
          title: `${media.titleName} · ${ar ? 'الحلقة التالية' : 'Next Episode'}`,
          posterUrl: media.stillUrl ?? media.thumbUrl ?? null,
        }
      : null;
    const upNextTarget = queueFirst
      ? { mediaId: queueFirst.mediaId, title: queueFirst.title, fromQueue: true }
      : fallbackNextEpisode
      ? { mediaId: fallbackNextEpisode.mediaId, title: fallbackNextEpisode.title, fromQueue: false }
      : null;

    useEffect(() => {
      setAutoNextCountdown(null);
    }, [media.id]);

    useEffect(() => {
      if (autoNextCountdown === null) return;
      if (autoNextCountdown <= 0) {
        setAutoNextCountdown(null);
        if (canControl && upNextTarget) {
          if (upNextTarget.fromQueue) void room.playNextFromQueue();
          else void room.send({ type: 'select', mediaId: upNextTarget.mediaId, position: 0 });
        }
        return;
      }
      const timer = window.setTimeout(() => {
        setAutoNextCountdown((c) => (c === null ? null : c - 1));
      }, 1000);
      return () => window.clearTimeout(timer);
    }, [autoNextCountdown, canControl, upNextTarget, room]);

    const handleEnded = () => {
      onEnded();
      if (canControl && (room.room?.autoPlayNext ?? true) && upNextTarget) {
        setAutoNextCountdown(10);
      }
    };

    const guard = (fn: () => void) => () => (canControl ? fn() : room.toast(t('onlyHost')));

    const copyInvite = () => {
      const mediaId = room.state?.mediaId || media.id;
      const link = `${window.location.origin}/#/watch/${mediaId}?room=${room.roomId}`;
      void navigator.clipboard.writeText(link)
        .then(() => room.toast(t('copiedRoomLink')))
        .catch(() => room.toast(t('copiedRoomLink')));
    };

    return (
      <div className="fixed inset-0 overflow-hidden bg-black">
        <Player
          key={media.id}
          ref={ref}
          media={media}
          title={title}
          subtitle={subtitle}
          streamingConfig={streamingConfig}
          streamingLoading={streamingLoading}
          streamingError={streamingError}
          skipTimings={skipTimings}
          startAt={startAt}
          autoPlay={shouldAutoPlay}
          controlled={true}
          canControl={canControl}
          onDisabledControlClick={() => room.toast(t('onlyHost'))}
          intentPlaying={!!room.state?.playing}
          hideSpeed={true}
          holdLabel={hold}
          hasNext={canControl && !!upNextTarget}
          onBack={() => {
            // Leaving the player means leaving the party, not lurking as a
            // connected member who gets pulled into the next selection.
            room.leaveRoom();
            onBack();
          }}
          onNext={() => {
            if (!canControl || !upNextTarget) return;
            setAutoNextCountdown(null);
            if (upNextTarget.fromQueue) void room.playNextFromQueue();
            else void room.send({ type: 'select', mediaId: upNextTarget.mediaId, position: 0 });
          }}
          onEnded={handleEnded}
          onReady={() => {
            onReady?.();
            room.setBuffering('load', false);
          }}
          onProgress={onProgress}
          onBuffering={(k: 'load' | 'stall', v: boolean) => room.setBuffering(k, v)}
          onUserPlay={(tt: number) => guard(() => void room.send({ type: 'play', position: tt }))()}
          onUserPause={(tt: number) => guard(() => void room.send({ type: 'pause', position: tt }))()}
          onUserSeek={(tt: number) => guard(() => void room.send({ type: 'seek', position: tt }))()}
          onSubtitleChange={(subId: string | null) => guard(() => void room.send({ type: 'subtitle', subtitleId: subId }))()}
          onAudioChange={(trackIdx: number) => guard(() => void room.send({ type: 'audio', audioTrack: trackIdx }))()}
          onSpeedChange={(rate: number) => guard(() => void room.send({ type: 'speed', playbackRate: rate }))()}
          theatreMode={true}
          extraControls={<RoomButtons panel={panel} setPanel={setPanel} />}
          overlay={
            <>
              {/* Party status / invite, inside the player so it survives fullscreen. */}
              <div className="pointer-events-none absolute start-[max(0.75rem,2.5cqw)] top-[max(5rem,12cqh)] z-20 flex max-w-[calc(100cqw-1.5rem)]">
                <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-white/10 bg-coal/85 py-1.5 pe-1.5 ps-3 shadow-[0_10px_30px_-8px_rgba(0,0,0,0.8)] backdrop-blur-md">
                  <span className="relative flex size-2 shrink-0">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                    <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
                  </span>
                  <span className="hidden text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-bone/80 sm:inline">
                    {t('roomLive')}
                  </span>

                  <button
                    type="button"
                    onClick={() => setPanel(panel === 'people' ? null : 'people')}
                    className="flex items-center gap-1.5 rounded-full px-1 py-0.5 transition hover:bg-white/10"
                    title={t('people')}
                  >
                    <span className="flex -space-x-2">
                      {members.slice(0, 3).map((m) => (
                        <span key={m.id} className="inline-flex rounded-full ring-2 ring-coal">
                          <Avatar user={m} size={20} />
                        </span>
                      ))}
                    </span>
                    <span className="text-[0.68rem] font-medium tabular-nums text-dust">
                      {members.length} {t('watching')}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={copyInvite}
                    className="flex size-7 items-center justify-center rounded-full border border-white/10 bg-white/5 text-gilt transition hover:border-gilt/40 hover:bg-gilt/15"
                    aria-label={t('roomLink')}
                    title={t('roomLink')}
                  >
                    <Copy className="size-3.5" />
                  </button>

                  {isHost && (
                    <span className="hidden items-center gap-1 pe-1 text-[0.62rem] font-semibold text-gilt/90 md:flex">
                      <Play className="size-2.5 fill-current" />
                      {t('host')}
                    </span>
                  )}
                </div>
              </div>

              {autoNextCountdown !== null && upNextTarget && (
                <div className="absolute bottom-24 end-4 z-40 w-[min(22rem,88cqw)] rounded-2xl border border-white/15 bg-coal/95 p-4 shadow-2xl backdrop-blur-xl animate-rise">
                  <p className="text-[0.65rem] font-semibold uppercase tracking-[0.18em] text-gilt">
                    {ar ? `التالي خلال ${autoNextCountdown} ث` : `Up next in ${autoNextCountdown}s`}
                  </p>
                  <p dir="auto" className="mt-1 truncate text-sm font-semibold text-white">
                    {upNextTarget.title}
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAutoNextCountdown(null);
                        if (upNextTarget.fromQueue) void room.playNextFromQueue();
                        else void room.send({ type: 'select', mediaId: upNextTarget.mediaId, position: 0 });
                      }}
                      className="flex-1 rounded-lg bg-blood py-2 text-xs font-bold text-white transition hover:bg-blood-hot"
                    >
                      {ar ? 'تشغيل الآن' : 'Play Now'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAutoNextCountdown(null)}
                      className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-dust transition hover:bg-white/10 hover:text-bone"
                    >
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>
                </div>
              )}

              <RoomOverlay
                panel={panel}
                setPanel={setPanel}
                gesture={needsGesture}
                onGesture={onGesture}
                nextEpisode={fallbackNextEpisode}
              />
            </>
          }
        />
      </div>
    );
  }
);

WatchPartyPlayer.displayName = 'WatchPartyPlayer';
