import { useState } from 'react';
import { useI18n } from '../i18n';
import { useAuth } from '../auth/AuthContext';
import { roomApi } from '../api/rooms';
import { useRoom } from '../room/RoomContext';
import { isDesktop } from '../native/platform';
import { Check, Plus, Spinner, Users } from './Icons';

interface Props {
  mediaId: string;
  title: string;
  kind?: 'movie' | 'series';
  posterUrl?: string | null;
  className?: string;
}

/**
 * Button to create/join a watch party room directly without modal prompt,
 * or queue the title when already inside an active watch room.
 */
export function WatchPartyButton({ mediaId, title, kind = 'movie', posterUrl = null, className = '' }: Props) {
  const { t, lang } = useI18n();
  const auth = useAuth();
  const room = useRoom();
  const [loading, setLoading] = useState(false);
  const [queued, setQueued] = useState(false);

  // Hide in Discord Activity (room is auto-created from voice channel) and Standalone Desktop Solo mode
  const isDiscordActivity = window.location.hash.includes('#/discord');
  if (isDiscordActivity || isDesktop()) return null;

  const alreadyQueued = !!room.room?.queue?.some((q) => q.mediaId === mediaId);

  const handleAddToQueue = async () => {
    if (!room.active || !room.canControl || alreadyQueued || queued) return;
    setLoading(true);
    const res = await room.addToQueue({ mediaId, title, kind, posterUrl });
    setLoading(false);
    if (res.ok) {
      setQueued(true);
      room.toast(lang === 'ar' ? `تمت إضافة «${title}» لطابور الغرفة` : `Added "${title}" to room queue`);
    }
  };

  if (room.active && room.canControl) {
    const done = queued || alreadyQueued;
    return (
      <button
        type="button"
        onClick={handleAddToQueue}
        disabled={loading || done}
        className={`inline-flex h-11 items-center gap-2 rounded-md border border-gilt/30 bg-gilt/10 px-5 font-semibold text-gilt transition-all hover:border-gilt/60 hover:bg-gilt/20 hover:text-bone active:scale-[0.97] disabled:opacity-70 ${className}`}
      >
        {loading ? <Spinner className="size-4 animate-spin" /> : done ? <Check className="size-4" /> : <Plus className="size-4" />}
        <span>{done ? (lang === 'ar' ? 'في طابور الغرفة' : 'In room queue') : (lang === 'ar' ? 'أضف لطابور الغرفة' : 'Add to room queue')}</span>
      </button>
    );
  }

  const handleClick = async () => {
    if (!auth.user) {
      auth.login('discord', `${window.location.pathname}${window.location.search}${window.location.hash}`);
      return;
    }
    if (loading) return;

    try {
      setLoading(true);
      const result = await roomApi.create({
        mediaId,
        title,
        isPublic: true,
      });

      if (result?.room?.id) {
        window.location.hash = `#/watch/${mediaId}?room=${result.room.id}`;
      }
    } catch (err) {
      console.error('[WatchPartyButton] Failed to create room:', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      onClick={handleClick}
      disabled={loading}
      className={`inline-flex h-11 items-center gap-2.5 rounded-md border border-gilt/30 bg-gilt/5 px-6 font-semibold text-gilt transition-all hover:border-gilt/60 hover:bg-gilt/15 hover:text-bone active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt focus-visible:ring-offset-2 focus-visible:ring-offset-ink disabled:opacity-60 disabled:cursor-not-allowed ${className}`}
      aria-label={lang === 'ar' ? 'إنشاء حفلة مشاهدة' : 'Create watch party'}
    >
      {loading ? (
        <Spinner className="size-5 text-gilt animate-spin" aria-hidden="true" />
      ) : (
        <Users className="size-5" aria-hidden="true" />
      )}
      <span>{loading ? (lang === 'ar' ? 'جارٍ إنشاء الغرفة…' : 'Creating room…') : t('createWatchParty')}</span>
    </button>
  );
}