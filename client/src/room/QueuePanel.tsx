import { Close, Play, Trash2 } from '../components/Icons';
import { u } from '../api';
import { useI18n } from '../i18n';
import { useRoom } from './RoomContext';

interface Props {
  className?: string;
  onClose?: () => void;
  nextEpisode?: { mediaId: string; title: string; posterUrl?: string | null } | null;
}

export function QueuePanel({ className = '', onClose, nextEpisode }: Props) {
  const { lang } = useI18n();
  const ar = lang === 'ar';
  const r = useRoom();
  if (!r.room) return null;

  const queue = r.room.queue ?? [];
  const autoPlay = r.room.autoPlayNext ?? true;
  const canControl = r.canControl;
  const nextAlreadyQueued = !!nextEpisode && queue.some((q) => q.mediaId === nextEpisode.mediaId);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-coal/95 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.95)] backdrop-blur-xl animate-fade ${className}`}
    >
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
        <div>
          <h3 className="font-display text-sm font-semibold tracking-[0.14em]">
            {ar ? `طابور الغرفة · ${queue.length}` : `Up Next · ${queue.length}`}
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {canControl && queue.length > 0 && (
            <button
              type="button"
              onClick={() => void r.clearQueue()}
              className="rounded-md px-2 py-1 text-[0.68rem] text-dust transition hover:bg-white/10 hover:text-bone"
            >
              {ar ? 'مسح' : 'Clear'}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex size-9 -me-1.5 items-center justify-center rounded-full text-dust transition hover:bg-white/10 hover:text-bone"
            >
              <Close className="size-4" />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2 text-xs">
        <span className="text-dust">{ar ? 'تشغيل التالي تلقائياً' : 'Auto-play next'}</span>
        <button
          type="button"
          disabled={!canControl}
          onClick={() => void r.setAutoPlayNext(!autoPlay)}
          className={`rounded-full px-2.5 py-1 text-[0.68rem] font-semibold transition ${
            autoPlay ? 'bg-blood text-white' : 'bg-white/10 text-dust'
          } disabled:opacity-50`}
        >
          {autoPlay ? (ar ? 'مفعّل' : 'On') : (ar ? 'متوقف' : 'Off')}
        </button>
      </div>

      {canControl && nextEpisode && !nextAlreadyQueued && (
        <div className="border-b border-white/[0.06] px-3 py-2">
          <button
            type="button"
            onClick={() =>
              void r.addToQueue({
                mediaId: nextEpisode.mediaId,
                title: nextEpisode.title,
                kind: 'series',
                posterUrl: nextEpisode.posterUrl ?? null,
              })
            }
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-gilt/30 bg-gilt/10 px-3 py-1.5 text-xs font-medium text-gilt transition hover:border-gilt/60 hover:bg-gilt/20"
          >
            <span>+</span>
            <span className="truncate">{ar ? `إضافة: ${nextEpisode.title}` : `Queue: ${nextEpisode.title}`}</span>
          </button>
        </div>
      )}

      <ul className="max-h-[min(19rem,45cqh)] flex-1 overflow-y-auto px-2 py-2">
        {queue.length === 0 ? (
          <li className="px-3 py-8 text-center text-xs leading-relaxed text-dust">
            {ar
              ? 'الطابور فارغ حالياً. يمكنك إضافة أفلام أو حلقات من أي صفحة عنوان أو إضافة الحلقة التالية.'
              : 'Queue is empty. Add films or episodes from any title page, or queue the next episode.'}
          </li>
        ) : (
          queue.map((item, idx) => (
            <li
              key={item.id}
              className="group flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-white/[0.05]"
            >
              <span className="w-4 text-center text-[0.68rem] font-semibold tabular-nums text-dust/70">
                {idx + 1}
              </span>
              {item.posterUrl ? (
                <img
                  src={u(item.posterUrl)}
                  alt=""
                  className="h-10 w-7 shrink-0 rounded object-cover ring-1 ring-white/10"
                />
              ) : (
                <div className="h-10 w-7 shrink-0 rounded bg-white/10" />
              )}
              <div className="min-w-0 flex-1">
                <p dir="auto" className="truncate text-xs font-medium text-bone">
                  {item.title}
                </p>
                <p className="truncate text-[0.65rem] text-dust/70">
                  {item.addedByName}
                </p>
              </div>
              {canControl && (
                <div className="flex items-center gap-1">
                  {idx === 0 && (
                    <button
                      type="button"
                      onClick={() => void r.playNextFromQueue()}
                      title={ar ? 'تشغيل الآن' : 'Play now'}
                      className="rounded-md bg-blood/90 p-1.5 text-white transition hover:bg-blood-hot"
                    >
                      <Play className="size-3" />
                    </button>
                  )}
                  {idx > 0 && (
                    <button
                      type="button"
                      onClick={() => void r.moveQueueItem(item.id, idx - 1)}
                      title={ar ? 'تحريك لأعلى' : 'Move up'}
                      className="rounded-md border border-white/10 px-1.5 py-0.5 text-[0.65rem] text-dust hover:bg-white/10 hover:text-bone"
                    >
                      ↑
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void r.removeFromQueue(item.id)}
                    title={ar ? 'إزالة' : 'Remove'}
                    className="rounded-md p-1.5 text-dust transition hover:bg-white/10 hover:text-blood-hot"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              )}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
