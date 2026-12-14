import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { desktopBridge } from '../native/desktopBridge';
import { isDesktop } from '../native/platform';
import { useRoute } from '../router';
import { Pip } from './Icons';

/**
 * Minimal frameless window overlay shown ONLY on full-bleed player views where
 * TopBar is hidden (Watch / Embed). On all browse/settings views, TopBar owns
 * the single unified window chrome so there is never a double header.
 */
export function DesktopTitlebar() {
  const { lang } = useI18n();
  const route = useRoute();
  const [maximized, setMaximized] = useState(false);
  const [miniPlayer, setMiniPlayer] = useState(() => desktopBridge.getMiniPlayerState());

  useEffect(() => {
    if (!isDesktop()) return;
    document.documentElement.classList.add('is-desktop');
    const unsub = desktopBridge.subscribeMiniPlayer(setMiniPlayer);
    let active = true;
    const syncMax = () => {
      void desktopBridge.windowIsMaximized().then((m) => {
        if (active) setMaximized(m);
      });
    };
    syncMax();
    window.addEventListener('resize', syncMax);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        void desktopBridge.toggleMiniPlayer();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      active = false;
      unsub();
      window.removeEventListener('resize', syncMax);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  if (!isDesktop()) return null;

  // On browse/settings routes, TopBar serves as the single unified window bar.
  const isFullBleedRoute = route.name === 'watch' || route.name === 'embed-poc';
  if (!isFullBleedRoute) return null;

  const isAr = lang === 'ar';

  const handleToggleMax = async () => {
    const state = await desktopBridge.windowToggleMaximize();
    setMaximized(state);
  };

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input')) return;
    if (e.detail === 2) {
      void handleToggleMax();
      return;
    }
    void desktopBridge.windowStartDragging();
  };

  return (
    <div
      dir="ltr"
      data-tauri-drag-region
      onMouseDown={handleDragMouseDown}
      className="fixed end-0 top-0 z-50 flex h-9 select-none items-center rounded-bl-xl bg-ink/45 px-1 opacity-0 transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100"
    >
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => void desktopBridge.toggleMiniPlayer()}
          aria-pressed={miniPlayer}
          title={isAr ? 'مشغل مصغر عائم (Ctrl+Shift+M)' : 'Always-on-top Mini Player (Ctrl+Shift+M)'}
          className={`flex h-9 w-10 items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${
            miniPlayer ? 'text-blood-hot' : 'text-bone/75 hover:bg-white/10 hover:text-bone'
          }`}
        >
          <Pip className="size-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => void desktopBridge.windowMinimize()}
          aria-label={isAr ? 'تصغير' : 'Minimize'}
          className="flex h-9 w-11 items-center justify-center text-bone/75 transition-colors hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
        >
          <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
            <line x1="0" y1="5" x2="10" y2="5" />
          </svg>
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMax()}
          aria-label={isAr ? (maximized ? 'استعادة' : 'تكبير') : (maximized ? 'Restore' : 'Maximize')}
          className="flex h-9 w-11 items-center justify-center text-bone/75 transition-colors hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
        >
          {maximized ? (
            <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
              <rect x="2.5" y="0.5" width="7" height="7" />
              <path d="M0.5 2.5V9.5H7.5" />
            </svg>
          ) : (
            <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
              <rect x="0.5" y="0.5" width="9" height="9" />
            </svg>
          )}
        </button>

        <button
          type="button"
          onClick={() => void desktopBridge.windowClose()}
          aria-label={isAr ? 'إغلاق' : 'Close'}
          className="flex h-9 w-11 items-center justify-center text-bone/75 transition-colors hover:bg-[#c42b1c] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
        >
          <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true">
            <line x1="1" y1="1" x2="9" y2="9" />
            <line x1="9" y1="1" x2="1" y2="9" />
          </svg>
        </button>
      </div>
    </div>
  );
}
