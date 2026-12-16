import { useState } from 'react';
import { useAuth, type WatchLaterItem } from '../auth/AuthContext';
import { Star, Clock, Plus, Trash2, X } from '../components/Icons';
import { u } from '../api';
import { useI18n } from '../i18n';
import { go } from '../router';

export function WatchLater() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';

  const [activeTab, setActiveTab] = useState<string>('watch-later');
  const [creating, setCreating] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const customLists = auth.customLists ?? [];
  const activeCustomList = activeTab === 'watch-later' ? null : customLists.find((l) => l.id === activeTab) ?? null;
  const items = activeCustomList ? activeCustomList.items : auth.watchLater;

  const open = (item: WatchLaterItem) => {
    if (item.localId) go.title(item.localId);
    else if (item.tmdbId) go.globalTitle(item.kind, item.tmdbId);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await auth.createCustomList(newListName);
    if (created) {
      setActiveTab(created.id);
      setNewListName('');
      setCreating(false);
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingId || !renameText.trim()) return;
    await auth.renameCustomList(renamingId, renameText);
    setRenamingId(null);
    setRenameText('');
  };

  const handleDeleteList = async (listId: string) => {
    await auth.deleteCustomList(listId);
    if (activeTab === listId) setActiveTab('watch-later');
  };

  const removeItem = (itemId: string) => {
    if (activeCustomList) void auth.removeFromCustomList(activeCustomList.id, itemId);
    else void auth.removeWatchLater(itemId);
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
            {activeCustomList ? activeCustomList.name : ar ? 'قائمة المشاهدة' : 'Watch later'}
          </h1>
          <p className="mt-2 text-sm text-dust">
            {items.length === 0
              ? ar ? 'كل ما تضيفه هنا يبقى خاصًا بهذا الملف.' : 'Anything you add here stays with this profile.'
              : ar ? `${items.length} عنوانًا محفوظًا.` : `${items.length} ${items.length === 1 ? 'title' : 'titles'} saved.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {activeCustomList && (
            <>
              <button
                type="button"
                onClick={() => {
                  setRenamingId(activeCustomList.id);
                  setRenameText(activeCustomList.name);
                }}
                className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-bone transition hover:bg-white/10"
              >
                {ar ? 'إعادة تسمية' : 'Rename'}
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteList(activeCustomList.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blood/40 bg-blood/10 px-3 py-1.5 text-xs font-medium text-blood-hot transition hover:bg-blood/20"
              >
                <Trash2 className="size-3.5" />
                <span>{ar ? 'حذف القائمة' : 'Delete list'}</span>
              </button>
            </>
          )}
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
      </div>

      {/* Lists switcher */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('watch-later')}
          className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
            activeTab === 'watch-later'
              ? 'bg-blood text-white'
              : 'border border-white/10 bg-white/5 text-dust hover:text-bone'
          }`}
        >
          {ar ? `قائمتي (${auth.watchLater.length})` : `Watch later (${auth.watchLater.length})`}
        </button>

        {customLists.map((list) => (
          <button
            key={list.id}
            type="button"
            onClick={() => setActiveTab(list.id)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
              activeTab === list.id
                ? 'bg-blood text-white'
                : 'border border-white/10 bg-white/5 text-dust hover:text-bone'
            }`}
          >
            {list.name} ({list.items.length})
          </button>
        ))}

        {customLists.length < 12 && !creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-1 rounded-full border border-gilt/30 bg-gilt/10 px-3.5 py-1.5 text-xs font-semibold text-gilt transition hover:border-gilt/60 hover:bg-gilt/20"
          >
            <Plus className="size-3.5" />
            <span>{ar ? 'قائمة جديدة' : 'New list'}</span>
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={(e) => void handleCreate(e)} className="mt-4 flex max-w-sm items-center gap-2">
          <input
            type="text"
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            maxLength={40}
            autoFocus
            placeholder={ar ? 'اسم القائمة (مثلاً: سهرة الجمعة)' : 'List name (e.g. Weekend Picks)'}
            className="flex-1 rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm text-bone outline-none focus:border-gilt"
          />
          <button type="submit" className="rounded-lg bg-blood px-4 py-2 text-xs font-bold text-white hover:bg-blood-hot">
            {ar ? 'إنشاء' : 'Create'}
          </button>
          <button type="button" onClick={() => setCreating(false)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-dust hover:text-bone">
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </form>
      )}

      {renamingId && (
        <form onSubmit={(e) => void handleRename(e)} className="mt-4 flex max-w-sm items-center gap-2">
          <input
            type="text"
            value={renameText}
            onChange={(e) => setRenameText(e.target.value)}
            maxLength={40}
            autoFocus
            className="flex-1 rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm text-bone outline-none focus:border-gilt"
          />
          <button type="submit" className="rounded-lg bg-gilt px-4 py-2 text-xs font-bold text-ink">
            {ar ? 'حفظ' : 'Save'}
          </button>
          <button type="button" onClick={() => setRenamingId(null)} className="rounded-lg border border-white/15 px-3 py-2 text-xs text-dust hover:text-bone">
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </form>
      )}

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
              ? 'اضغط «قائمتي» على أي فيلم أو مسلسل لتحفظه هنا أو في قوائمك المخصصة.'
              : 'Tap “Watch later” on any film or series to keep it here or add it to a custom list.'}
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
                onClick={() => removeItem(item.id)}
                aria-label={ar ? `إزالة ${item.title}` : `Remove ${item.title}`}
                className="absolute end-2 top-2 flex size-8 items-center justify-center rounded-full bg-ink/80 text-bone/80 opacity-0 backdrop-blur transition-opacity hover:bg-blood hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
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
