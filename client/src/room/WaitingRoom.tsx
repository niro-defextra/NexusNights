import { useEffect, useRef, useState } from 'react';
import { api, u } from '../api';
import type { EpisodeDetail, PlaybackConfigPublic } from '../api-types';
import { getToken } from '../auth/token';
import { useAuth } from '../auth/AuthContext';
import { Avatar } from '../components/Avatar';
import {
  Check,
  Copy,
  Crown,
  Play,
  Send,
  Sigil,
  Spinner,
  Tv,
  Users,
  X,
  Zap,
} from '../components/Icons';
import { fmtRuntime } from '../format';
import { useI18n } from '../i18n';
import { EMOJIS, useRoom } from './RoomContext';
import { shareContent } from '../native/share';
import { isNative } from '../native/platform';

interface Props {
  media: EpisodeDetail | null;
  streamingConfig?: PlaybackConfigPublic | null;
  onStart?: (customConfig?: PlaybackConfigPublic) => void;
  onStartServerStream?: (hlsUrl: string) => void;
  onLeave?: () => void;
}

/**
 * The room before the film starts. One job: make it obvious what is playing,
 * who is here, and how to begin (host) or wait (viewer).
 */
export function WaitingRoom({ media, streamingConfig, onStart, onStartServerStream, onLeave }: Props) {
  const { t, lang } = useI18n();
  const auth = useAuth();
  const room = useRoom();

  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedDiscord, setCopiedDiscord] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [starting, setStarting] = useState(false);
  const [activeMethod, setActiveMethod] = useState<'native' | 'screenshare' | null>(null);
  const [serverStreamError, setServerStreamError] = useState<string | null>(null);
  const [captureStatus, setCaptureStatus] = useState<string | null>(null);
  const chatListRef = useRef<HTMLDivElement>(null);

  const members = room.room?.members || [];
  const host = members.find((m) => m.isHost);
  const isHost = room.isHost;
  const isConnected = room.connection === 'connected';
  const connecting = room.connection === 'connecting' || room.connection === 'off';

  const handleLeave = () => {
    if (onLeave) onLeave();
    else room.leaveRoom();
    window.location.hash = '#/';
  };

  const baseWeb = isNative() ? 'https://nexusunights.tech' : window.location.origin;
  const shareUrl = room.roomId
    ? `${baseWeb}/#/watch/${media?.id || ''}?room=${room.roomId}`
    : window.location.href;

  const copyLink = () => {
    if (isNative()) {
      void shareContent({
        title: media?.kind === 'series' ? media?.titleName || 'NexusNight' : media?.title || 'NexusNight',
        url: shareUrl,
      });
    } else {
      void navigator.clipboard.writeText(shareUrl).catch(() => {});
    }
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 2500);
  };

  const copyDiscordShare = () => {
    const movieTitle = media?.kind === 'series' ? media?.titleName : media?.title || 'NexusNight';
    const message = lang === 'ar'
      ? `🎬 تعال نتفرج سوا على "${movieTitle}" في NexusNight!\nرابط الغرفة: ${shareUrl}`
      : `🎬 Join me to watch "${movieTitle}" on NexusNight!\nRoom link: ${shareUrl}`;
    if (isNative()) {
      void shareContent({ title: movieTitle, text: message, url: shareUrl });
    } else {
      void navigator.clipboard.writeText(message).catch(() => {});
    }
    setCopiedDiscord(true);
    window.setTimeout(() => setCopiedDiscord(false), 2500);
  };

  const handleSendChat = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    void room.sendChat(text);
    setChatInput('');
  };

  const handleStartNative = async () => {
    if (starting || !room.roomId) return;
    setStarting(true);
    setActiveMethod('native');
    setServerStreamError(null);
    setCaptureStatus(t('resolvingStream'));

    try {
      if (media?.tmdbId && !media?.playback) {
        const res = await api.resolveNativeStream({
          tmdbId: media.tmdbId,
          kind: media.kind === 'series' ? 'series' : 'movie',
          season: media.season ?? undefined,
          episode: media.episode ?? undefined,
        });

        const nativeConfig: PlaybackConfigPublic = {
          source: {
            url: res.streamUrl,
            type: 'hls',
            quality: '1080p',
            provider: `${res.provider} (Direct HLS)`,
          },
          alternatives: streamingConfig?.alternatives || [],
          subtitles: streamingConfig?.subtitles || [],
          canAutoSwitch: false,
          hasLocal: false,
          localMediaId: null,
          diagnosticsCount: 0,
        };

        setCaptureStatus(t('streamReadyStarting'));
        await new Promise((r) => window.setTimeout(r, 500));

        if (onStart) onStart(nativeConfig);
        else await room.startRoom();
      } else {
        if (onStart) onStart();
        else await room.startRoom();
      }
    } catch (err) {
      console.error('[WaitingRoom] Failed to resolve native stream:', err);
      const errorMsg = err instanceof Error ? err.message : (lang === 'ar' ? 'فشل استخراج البث الأصلي' : 'Failed to resolve native stream');
      setServerStreamError(
        lang === 'ar'
          ? `${errorMsg}. جرّب مشاركة شاشة المضيف كبديل.`
          : `${errorMsg}. Try host screen share as a fallback.`,
      );
      setStarting(false);
      setActiveMethod(null);
      setCaptureStatus(null);
    }
  };

  const handleStartScreenShare = async () => {
    if (starting || !room.roomId) return;
    setStarting(true);
    setActiveMethod('screenshare');
    setServerStreamError(null);

    try {
      const embedUrl = streamingConfig?.source?.embedUrl ||
        (streamingConfig?.source?.type === 'embed' ? streamingConfig?.source?.url : undefined) ||
        streamingConfig?.alternatives?.[0]?.embedUrl ||
        (streamingConfig?.alternatives?.[0]?.type === 'embed' ? streamingConfig?.alternatives?.[0]?.url : undefined);

      if (!embedUrl) {
        throw new Error(lang === 'ar' ? 'لا يوجد مشغل خارجي متاح لبث الشاشة' : 'No external player available for screen share');
      }

      setCaptureStatus(lang === 'ar' ? 'جاري فتح المشغل...' : 'Opening player…');
      const proxyUrl = `/api/proxy/embed?url=${encodeURIComponent(embedUrl)}`;

      const { openEmbedPopup, capturePopupVideo } = await import('../streaming/embed-popup');
      const popup = openEmbedPopup(proxyUrl);
      if (!popup) {
        throw new Error(lang === 'ar' ? 'فشل فتح نافذة المشغل. يرجى السماح بالنوافذ المنبثقة.' : 'Failed to open player window. Please allow popups.');
      }

      setCaptureStatus(lang === 'ar' ? 'اختر نافذة المشغل لبدء البث...' : 'Select the player window to start streaming…');
      const stream = await capturePopupVideo(popup, 30000);

      setCaptureStatus(lang === 'ar' ? '✓ تم التقاط الشاشة! جاري البث للخادم...' : '✓ Screen captured! Streaming to server…');
      const { WebSocketStreamer } = await import('../streaming/websocket-streamer');
      const streamer = new WebSocketStreamer({ roomId: room.roomId, stream });

      const token = getToken() || sessionStorage.getItem('umbra:gid') || 'profile-session';
      await streamer.start(token, auth.activeProfile?.id);

      const hlsUrl = `/hls/${room.roomId}/index.m3u8`;
      setCaptureStatus(lang === 'ar' ? 'جاري تجهيز البث للمشاهدين...' : 'Preparing stream for viewers…');

      for (let i = 0; i < 25; i++) {
        await new Promise((r) => window.setTimeout(r, 500));
        try {
          const res = await fetch(hlsUrl, { cache: 'no-store' });
          if (res.ok) {
            const text = await res.text();
            if (text.includes('#EXTM3U')) break;
          }
        } catch { /* keep waiting */ }
      }

      setCaptureStatus(t('streamReadyStarting'));
      if (onStartServerStream) onStartServerStream(hlsUrl);
      await room.send({ type: 'stream:start', hlsUrl });
      setCaptureStatus(null);
    } catch (err) {
      console.error('[WaitingRoom] Failed to start screen share:', err);
      setServerStreamError(err instanceof Error ? err.message : t('streamShareFailed'));
      setStarting(false);
      setActiveMethod(null);
      setCaptureStatus(null);
    }
  };

  useEffect(() => {
    const list = chatListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [room.chat.length]);

  const bgImage = media?.stillUrl ? u(media.stillUrl) : media?.thumbUrl ? u(media.thumbUrl) : null;
  const isSeries = media?.kind === 'series';
  const displayTitle = isSeries ? media.titleName : media?.title || t('watchParty');
  const episodeTag = isSeries
    ? [
        media.season !== null ? t('season', { n: media.season }) : null,
        media.episode !== null ? t('episodeLong', { n: media.episode }) : null,
      ].filter(Boolean).join(' · ')
    : null;
  const runtimeStr = media?.runtimeSec ? fmtRuntime(media.runtimeSec, t) : null;
  const yearStr = media?.airDate ? new Date(media.airDate).getFullYear() : null;
  const canScreenShare = !!(streamingConfig?.source || (streamingConfig?.alternatives?.length ?? 0) > 0);
  const nativeSource = !!media?.tmdbId && !media?.playback;

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex select-none flex-col overflow-hidden bg-ink text-bone"
    >
      {/* ── cinematic backdrop ─────────────────────────────────────────── */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        {bgImage && (
          <img src={bgImage} alt="" className="size-full scale-105 object-cover opacity-20 blur-[2px]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-ink/80 via-ink/90 to-ink" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(212,175,106,0.10),transparent_55%)]" />
        <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-ink to-transparent" />
      </div>

      {/* ── header ─────────────────────────────────────────────────────── */}
      <header className="relative z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-ink/70 px-4 backdrop-blur-xl sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <a href="#/" className="group flex items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt" aria-label="Home">
            <Sigil className="size-6 text-blood-hot transition-transform duration-500 group-hover:rotate-180" />
            <span lang="en" dir="ltr" className="hidden font-brand text-[1.3rem] font-extrabold tracking-[0.02em] sm:inline">
              <span className="text-blood-hot">NEXUS</span>
              <span className="text-gilt">NIGHTS</span>
            </span>
          </a>
          <span className="hidden h-5 w-px bg-white/10 sm:block" />
          <span className="flex items-center gap-2 text-xs font-medium text-dust">
            <span className="relative flex size-2">
              <span className={`absolute inline-flex size-full rounded-full ${isConnected ? 'animate-ping bg-emerald-400 opacity-70' : 'bg-amber-400 opacity-60'}`} />
              <span className={`relative inline-flex size-2 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            </span>
            <span className="truncate">{isConnected ? t('roomLive') : t('connecting')}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={handleLeave}
          className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs font-medium text-dust transition hover:border-blood/40 hover:bg-blood/15 hover:text-blood-hot active:scale-95"
        >
          <X className="size-4" aria-hidden="true" />
          <span>{t('leaveRoom')}</span>
        </button>
      </header>

      {/* ── content ────────────────────────────────────────────────────── */}
      <main className="relative z-10 min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col justify-center px-4 py-5 sm:px-6 sm:py-8">
          <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.08fr)_minmax(21rem,0.92fr)]">

            {/* media + invite */}
            <section className="flex min-w-0 flex-col gap-4 sm:gap-5">
              <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-crypt/85 shadow-2xl backdrop-blur-md">
                {bgImage && (
                  <img src={bgImage} alt="" className="absolute inset-0 size-full object-cover opacity-25" aria-hidden="true" />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-crypt via-crypt/85 to-crypt/30" aria-hidden="true" />
                <div className="relative flex gap-4 p-4 sm:gap-5 sm:p-5">
                  {media?.thumbUrl && (
                    <div className="block w-20 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-ash shadow-xl sm:w-28">
                      <img src={u(media.thumbUrl)} alt={displayTitle} className="aspect-[2/3] w-full object-cover" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                      <span className="rounded-md border border-gilt/30 bg-gilt/15 px-2 py-0.5 text-[0.65rem] font-bold uppercase tracking-[0.12em] text-gilt">
                        {isSeries ? t('series') : t('movie')}
                      </span>
                      {yearStr && <span className="text-xs text-dust">{yearStr}</span>}
                      {runtimeStr && <><span className="text-[0.6rem] text-dust/40">·</span><span className="text-xs text-dust">{runtimeStr}</span></>}
                      <span className="ms-auto hidden items-center gap-1.5 rounded-full border border-white/10 bg-black/25 px-2.5 py-1 text-[0.65rem] font-medium text-dust sm:flex">
                        <Crown className="size-3 text-gilt" />
                        {host?.name || '…'}
                      </span>
                    </div>

                    <h1 className="mt-2.5 font-display text-[1.65rem] font-extrabold leading-[1.08] tracking-[-0.02em] text-white sm:text-4xl">
                      {displayTitle}
                    </h1>
                    {episodeTag && <p className="mt-1 text-sm font-medium text-gilt/90">{episodeTag}</p>}
                    {media?.overview && (
                      <p className="mt-3 line-clamp-3 text-[0.8125rem] leading-relaxed text-bone/65 sm:text-sm">
                        {media.overview}
                      </p>
                    )}

                    <div className="mt-4 flex items-center gap-2 text-[0.7rem] text-dust sm:hidden">
                      <Crown className="size-3 text-gilt" />
                      <span>{t('host')}: <strong className="font-semibold text-bone">{host?.name || '…'}</strong></span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-crypt/75 p-4 shadow-xl backdrop-blur-md sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
                    <Users className="size-4 text-gilt" />
                    {t('inviteFriends')}
                  </h2>
                  <span className="hidden text-[0.7rem] text-dust/70 sm:inline">{t('inviteHint')}</span>
                </div>

                <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/10 bg-ink/80 px-3 py-2">
                  <span dir="ltr" className="min-w-0 flex-1 truncate font-mono text-[0.7rem] text-bone/80">{shareUrl}</span>
                  <button
                    type="button"
                    onClick={copyLink}
                    className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg bg-gilt px-2.5 text-[0.7rem] font-bold text-ink transition hover:bg-gilt/90 active:scale-95"
                  >
                    {copiedLink ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    <span>{copiedLink ? t('copied') : t('copy')}</span>
                  </button>
                </div>

                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={copyLink}
                    className="flex min-h-10 items-center justify-center gap-2 rounded-xl border border-gilt/25 bg-gilt/10 px-4 text-xs font-semibold text-gilt transition hover:border-gilt/50 hover:bg-gilt/15 active:scale-[0.98]"
                  >
                    {copiedLink ? <Check className="size-4" /> : <Copy className="size-4" />}
                    <span>{t('roomLink')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={copyDiscordShare}
                    className="flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[#5865F2]/45 bg-[#5865F2] px-4 text-xs font-semibold text-white transition hover:bg-[#4752c4] active:scale-[0.98]"
                  >
                    {copiedDiscord ? <Check className="size-4" /> : <Send className="size-4" />}
                    <span>{t('shareDiscord')}</span>
                  </button>
                </div>
                <p className="mt-3 text-[0.7rem] leading-relaxed text-dust/60 sm:hidden">{t('inviteHint')}</p>
              </div>
            </section>

            {/* people + chat */}
            <section className="flex min-h-[22rem] min-w-0 flex-col overflow-hidden rounded-3xl border border-white/10 bg-crypt/85 shadow-2xl backdrop-blur-md lg:min-h-0">
              <div className="shrink-0 border-b border-white/10 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
                    <Users className="size-4 text-gilt" />
                    {t('watchersInLobby', { n: members.length })}
                  </h2>
                  <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[0.65rem] font-medium text-dust">
                    {room.room?.mode === 'everyone' ? t('everyoneCanControl') : t('hostControlOnly')}
                  </span>
                </div>

                <div className="mt-3 flex max-h-32 flex-wrap gap-2 overflow-y-auto">
                  {members.length === 0 ? (
                    <span className="flex items-center gap-2 py-1 text-xs text-dust">
                      <Spinner className="size-3.5 text-gilt" />
                      {t('connecting')}
                    </span>
                  ) : members.map((m) => {
                    const isMe = m.id === room.me?.id;
                    return (
                      <div
                        key={m.id}
                        className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 ${
                          m.isHost ? 'border-gilt/35 bg-gilt/10' : 'border-white/10 bg-white/[0.04]'
                        }`}
                      >
                        <Avatar user={m} size={24} />
                        <div className="min-w-0">
                          <p className="flex max-w-[9rem] items-center gap-1 truncate text-[0.7rem] font-semibold text-bone">
                            {m.name}
                            {m.isHost && <Crown className="size-3 shrink-0 text-gilt" />}
                            {isMe && <span className="rounded bg-white/10 px-1 text-[0.55rem] font-medium text-dust">{t('you')}</span>}
                          </p>
                          <p className="text-[0.6rem] text-dust/75">
                            {m.isHost ? t('host') : m.canControl ? t('controllerBadge') : t('viewer')}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-dust">{t('lobbyChat')}</h2>
                  <div className="flex items-center gap-0.5">
                    {EMOJIS.slice(0, 5).map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => room.react(emoji)}
                        aria-label={`React ${emoji}`}
                        className="flex size-8 items-center justify-center rounded-lg text-sm transition hover:bg-white/10 active:scale-110"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>

                <div ref={chatListRef} className="min-h-[8rem] flex-1 space-y-2.5 overflow-y-auto pe-1" role="log" aria-live="polite">
                  {room.chat.length === 0 ? (
                    <div className="flex h-full min-h-[8rem] items-center justify-center px-4 text-center text-xs italic leading-relaxed text-dust/65">
                      {t('popcornReady')}
                    </div>
                  ) : room.chat.map((msg) => {
                    const isMe = msg.userId === room.me?.id;
                    return (
                      <div key={msg.id} className={`flex gap-2 ${isMe ? 'flex-row-reverse text-end' : ''}`}>
                        <Avatar user={{ id: msg.userId, name: msg.name, avatar: msg.avatar }} size={22} />
                        <div className={`max-w-[82%] rounded-xl px-2.5 py-1.5 text-xs leading-relaxed ${
                          isMe ? 'bg-gilt font-medium text-ink' : 'bg-white/10 text-bone'
                        }`}>
                          {!isMe && <p className="mb-0.5 text-[0.6rem] font-semibold text-gilt">{msg.name}</p>}
                          <p dir="auto" className="break-words">{msg.text}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <form onSubmit={handleSendChat} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={chatInput}
                    maxLength={300}
                    dir="auto"
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder={t('saySomethingInLobby')}
                    aria-label={t('saySomethingInLobby')}
                    className="min-w-0 flex-1 rounded-xl border border-white/10 bg-ink/80 px-3 py-2 text-xs text-bone outline-none transition placeholder:text-dust/60 focus:border-gilt/50"
                  />
                  <button
                    type="submit"
                    disabled={!chatInput.trim()}
                    className="flex min-w-10 items-center justify-center rounded-xl bg-gilt px-3 text-ink transition hover:bg-gilt/90 disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={t('send')}
                  >
                    <Send className="size-3.5" aria-hidden="true" />
                  </button>
                </form>
              </div>
            </section>
          </div>
        </div>
      </main>

      {/* ── action dock ────────────────────────────────────────────────── */}
      <footer className="relative z-20 shrink-0 border-t border-white/10 bg-ink/80 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-6">
        <div className="mx-auto w-full max-w-6xl">
          {serverStreamError && (
            <div role="alert" className="mb-2.5 rounded-xl border border-blood/30 bg-blood/10 px-3.5 py-2 text-xs leading-relaxed text-blood-hot">
              {serverStreamError}
            </div>
          )}

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              {isHost ? (
                <>
                  <p className="flex items-center gap-2 text-sm font-semibold text-bone">
                    <Crown className="size-4 text-gilt" />
                    {t('readyToWatch')}
                  </p>
                  <p className="mt-0.5 truncate text-[0.7rem] text-dust/70">
                    {members.length} {t('watching')} · {room.room?.mode === 'everyone' ? t('everyoneCanControl') : t('hostControlOnly')}
                  </p>
                </>
              ) : (
                <p className="flex items-center gap-2.5 text-sm text-bone/90">
                  <span className="relative flex size-2.5 shrink-0">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-gilt opacity-70" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-gilt" />
                  </span>
                  <span className="truncate">
                    {host ? t('waitingForHostName', { name: host.name }) : t('waitingForHost')}
                  </span>
                </p>
              )}
            </div>

            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
              {isHost ? (
                <>
                  {nativeSource && canScreenShare && (
                    <button
                      type="button"
                      onClick={handleStartScreenShare}
                      disabled={starting || !isConnected}
                      className="order-2 mx-auto flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-[0.7rem] font-medium text-dust/85 underline-offset-4 transition hover:text-bone hover:underline disabled:cursor-not-allowed disabled:opacity-40 sm:order-1 sm:mx-0"
                    >
                      {starting && activeMethod === 'screenshare' ? <Spinner className="size-3.5" /> : <Tv className="size-3.5" />}
                      <span>{t('screenShareFallback')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleStartNative}
                    disabled={starting || !isConnected}
                    className="group order-1 flex min-h-12 items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-blood to-blood-hot px-6 font-display text-sm font-bold tracking-wide text-white shadow-[0_10px_32px_-10px_rgba(220,48,68,0.8)] transition duration-200 hover:shadow-[0_14px_40px_-8px_rgba(220,48,68,0.9)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:order-2"
                  >
                    {starting ? (
                      <Spinner className="size-5 text-white" />
                    ) : nativeSource ? (
                      <Zap className="size-5 fill-gilt text-gilt transition group-hover:scale-110" />
                    ) : (
                      <Play className="size-5 fill-white text-white transition group-hover:scale-110" />
                    )}
                    <span>
                      {starting
                        ? (activeMethod === 'screenshare' ? t('joiningStream') : (captureStatus || t('resolvingStream')))
                        : nativeSource ? t('startTheParty') : t('startWatchingForEveryone')}
                    </span>
                  </button>
                </>
              ) : (
                <div className="flex min-h-11 items-center justify-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.04] px-5 text-xs text-bone/80">
                  {connecting ? <Spinner className="size-4 text-gilt" /> : <Play className="size-4 text-gilt" />}
                  <span>{connecting ? t('connecting') : t('popcornReady')}</span>
                </div>
              )}
            </div>
          </div>

          {isHost && captureStatus && (
            <p className="mt-2 flex items-center gap-2 text-[0.7rem] text-gilt/90" aria-live="polite">
              <Spinner className="size-3.5" />
              {captureStatus}
            </p>
          )}
        </div>
      </footer>
    </div>
  );
}
