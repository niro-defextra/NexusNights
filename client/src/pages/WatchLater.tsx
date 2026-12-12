import { useAuth, type WatchLaterItem } from '../auth/AuthContext';
import { Star, Clock, X } from '../components/Icons';
import { u } from '../api';
import { useI18n } from '../i18n';
import { go } from '../router';

export function WatchLater() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const items = auth.watchLater;

  const open = (item: WatchLaterItem) => {
    if (item.localId) go.title(item.localId);
    else if (item.tmdbId) go.globalTitle(item.kind, item.tmdbId);
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-[var(--pad)] pb-20 pt-24 sm:pt-28">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.07] pb-6">
        <div>
          <p className="flex items-center gap-2 text-[0.62rem] font-semibold uppercase tracking-[0.26em] text-gilt/70">
            <Clock className="size-3.5" />
            {ar ? 'محفوظ لهذا الملف' : 'Saved to this profile'}
          </p>
          <h1 className="mt-2 font-display text-3xl font-semibold tracking-[-0.01em] text-white sm:text-4xl">
            {ar ? 'قائمة المشاهدة' : 'Watch later'}
          </h1>
          <p className="mt-2 text-sm text-dust">
            {items.length === 0
              ? ar ? 'كل ما تضيفه هنا يبقى خاصًا بهذا الملف.' : 'Anything you add here stays with this profile.'
              : ar ? `${items.length} عنوانًا محفوظًا.` : `${items.length} ${items.length === 1 ? 'title' : 'titles'} saved.`}
          </p>
        </div>
        {auth.activeProfile && (
          <button
            type="button"
            onClick={() => go.account()}
            className="text-xs font-medium text-dust underline-offset-4 hover:text-bone hover:underline"
          >
            {ar ? 'إعدادات الملف' : 'Profile settings'}
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <div className="mt-16 flex flex-col items-center text-center">
          <span className="flex size-16 items-center justify-center rounded-full border border-gilt/20 bg-gilt/[0.05] text-gilt/80">
            <Clock className="size-7" />
          </span>
          <h2 className="mt-5 font-display text-2xl font-semibold text-bone">
            {ar ? 'القائمة فارغة' : 'Nothing saved yet'}
          </h2>
          <p className="mt-2 max-w-sm text-sm leading-relaxed text-dust">
            {ar
              ? 'اضغط «قائمتي» على أي فيلم أو مسلسل لتحفظه هنا وترجع إليه لاحقًا.'
              : 'Tap “Watch later” on any film or series to keep it here for another night.'}
          </p>
          <button
            type="button"
            onClick={() => go.home()}
            className="mt-6 h-11 rounded-xl bg-blood px-6 text-sm font-bold text-white transition-colors hover:bg-blood-hot"
          >
            {ar ? 'تصفّح المكتبة' : 'Browse the library'}
          </button>
        </div>
      ) : (
        <ul className="mt-8 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((item) => (
            <li key={item.id} className="group relative">
              <button
                type="button"
                onClick={() => open(item)}
                className="block w-full text-start outline-none focus-visible:ring-2 focus-visible:ring-gilt focus-visible:ring-offset-4 focus-visible:ring-offset-ink"
              >
                <div className="relative overflow-hidden rounded-xl bg-crypt ring-1 ring-white/[0.07] transition-all duration-300 group-hover:-translate-y-1 group-hover:ring-gilt/35">
                  {item.posterUrl ? (
                    <img src={u(item.posterUrl)} alt={item.title} loading="lazy" className="aspect-[2/3] w-full object-cover" />
                  ) : (
                    <div className="flex aspect-[2/3] w-full items-center justify-center bg-[radial-gradient(120%_100%_at_30%_10%,rgba(179,32,47,0.3),transparent_60%)]">
                      <span className="px-3 text-center font-display text-xs text-dust/70">{item.title}</span>
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-ink/90 to-transparent" />
                  {typeof item.rating === 'number' && item.rating > 0 && (
                    <span className="absolute bottom-2 start-2 inline-flex items-center gap-1 rounded-md bg-ink/80 px-1.5 py-0.5 text-[0.65rem] font-semibold text-gilt backdrop-blur">
                      <Star className="size-2.5" />
                      {item.rating.toFixed(1)}
                    </span>
                  )}
                </div>
                <h2 className="mt-2.5 truncate text-sm font-medium text-bone transition-colors group-hover:text-gilt">{item.title}</h2>
                <p className="mt-0.5 text-[0.68rem] text-dust/60">
                  {item.year ? `${item.year} · ` : ''}
                  {item.kind === 'series' ? (ar ? 'مسلسل' : 'Series') : ar ? 'فيلم' : 'Film'}
                </p>
              </button>

              <button
                type="button"
                onClick={() => void auth.removeWatchLater(item.id)}
                className="absolute end-2 top-2 flex size-8 items-center justify-center rounded-full border border-white/15 bg-ink/70 text-dust opacity-0 backdrop-blur transition-all hover:border-blood/50 hover:text-blood-hot group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={ar ? `إزالة ${item.title}` : `Remove ${item.title}`}
                title={ar ? 'إزالة من القائمة' : 'Remove from watch later'}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
