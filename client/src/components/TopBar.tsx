import { useI18n } from '../i18n';
import { useAuth } from '../auth/AuthContext';
import { useScrolled } from '../hooks';
import { hrefs, useRoute } from '../router';
import { useState, useEffect } from 'react';
import { PeoplePanel } from '../room/PeoplePanel';
import { useRoom } from '../room/RoomContext';
import { AvatarStack, Avatar } from './Avatar';
import { Clock, Close, Discord, Menu, Pip, Search, Sigil, Spinner, Users } from './Icons';
import { SearchBar } from './SearchBar';
import { registerBackHandler } from '../native/back-button';
import { desktopBridge } from '../native/desktopBridge';
import { isDesktop } from '../native/platform';

export function TopBar() {
  const { t, lang } = useI18n();
  const auth = useAuth();
  const scrolled = useScrolled();
  const room = useRoom();
  const route = useRoute();
  const desktopSolo = isDesktop();

  const [people, setPeople] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [miniPlayer, setMiniPlayer] = useState(() => desktopBridge.getMiniPlayerState());

  useEffect(() => {
    if (!desktopSolo) return;
    const unsub = desktopBridge.subscribeMiniPlayer(setMiniPlayer);
    let active = true;
    const syncMax = () => {
      void desktopBridge.windowIsMaximized().then((m) => {
        if (active) setMaximized(m);
      });
    };
    syncMax();
    window.addEventListener('resize', syncMax);
    return () => {
      active = false;
      unsub();
      window.removeEventListener('resize', syncMax);
    };
  }, [desktopSolo]);

  const isAdmin = auth.isAdmin;
  const isDiscordActivity = window.location.hash.includes('#/discord');

  // Close mobile panels on route changes
  useEffect(() => {
    setMobileMenuOpen(false);
    setMobileSearchOpen(false);
  }, [route]);

  // Close mobile panels on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setMobileSearchOpen(false);
        setPeople(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen && !mobileSearchOpen && !people) return;
    return registerBackHandler(() => {
      if (mobileSearchOpen) {
        setMobileSearchOpen(false);
        return true;
      }
      if (mobileMenuOpen) {
        setMobileMenuOpen(false);
        return true;
      }
      if (people) {
        setPeople(false);
        return true;
      }
      return false;
    });
  }, [mobileMenuOpen, mobileSearchOpen, people]);

  const isHome = route.name === 'home';
  const isSports = route.name === 'sports' || route.name === 'sports-watch';
  const isDownloads = route.name === 'downloads';
  const isRooms = route.name === 'discover-rooms';
  const isSettings = route.name === 'settings';
  const isWatchLater = route.name === 'watch-later';
  const isAccountPage = route.name === 'account' || (!desktopSolo && route.name === 'settings');
  const isAdminActive = route.name === 'admin-dashboard';
  const isProvidersActive = route.name === 'providers';

  const handleToggleMax = async () => {
    const state = await desktopBridge.windowToggleMaximize();
    setMaximized(state);
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!desktopSolo || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, [role="listbox"]')) return;
    if (e.detail === 2) {
      void handleToggleMax();
      return;
    }
    void desktopBridge.windowStartDragging();
  };

  return (
    <>
      <header
        data-tauri-drag-region={desktopSolo ? true : undefined}
        onMouseDown={handleHeaderMouseDown}
        className={`fixed inset-x-0 top-0 z-40 flex items-center gap-3 sm:gap-4 pt-[env(safe-area-inset-top,0px)] transition-[background-color,border-color,box-shadow,backdrop-filter] duration-300 ease-[var(--ease-out-expo)] ${
          desktopSolo ? 'h-14 ps-[var(--pad)] pe-0 select-none' : 'h-14 sm:h-16 px-[var(--pad)]'
        } ${
          isSports || scrolled || isSettings
            ? 'bg-ink/92 backdrop-blur-2xl border-b border-white/[0.08] shadow-[0_8px_32px_rgba(0,0,0,0.7)]'
            : 'bg-gradient-to-b from-ink/90 via-ink/50 to-transparent border-b border-white/[0.04]'
        }`}
      >
        {/* Desktop History Navigation (Back / Forward) */}
        {desktopSolo && (
          <div className="hidden md:flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => window.history.back()}
              aria-label={lang === 'ar' ? 'رجوع' : 'Back'}
              className="flex size-7 items-center justify-center rounded-full text-dust/80 transition-colors hover:bg-white/[0.07] hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
            >
              <svg className="size-3.5 rtl:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => window.history.forward()}
              aria-label={lang === 'ar' ? 'تقدم' : 'Forward'}
              className="flex size-7 items-center justify-center rounded-full text-dust/80 transition-colors hover:bg-white/[0.07] hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
            >
              <svg className="size-3.5 rtl:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>
        )}

        {/* Logo */}
        <a
          href={hrefs.home}
          className="group flex items-center gap-2 shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          aria-label="NexusNights Home"
        >
          <Sigil className="size-6 sm:size-7 text-blood-hot transition-transform duration-700 ease-[var(--ease-out-expo)] group-hover:rotate-180 group-hover:scale-110" />
          <span lang="en" dir="ltr" className="font-brand text-[1.25rem] sm:text-[1.45rem] font-extrabold tracking-[0.03em] text-bone select-none">
            <span className="text-blood-hot">NEXUS</span>
            <span className="text-gilt">NIGHTS</span>
          </span>
        </a>

        {/* Desktop Navigation (TV-Signature Capsule Ramp) */}
        <nav
          aria-label={lang === 'ar' ? 'التنقل الرئيسي' : 'Main Navigation'}
          className="ms-2.5 hidden items-center gap-1.5 text-xs font-semibold lg:flex shrink-0 p-1 rounded-full bg-crypt/70 border border-white/[0.06] backdrop-blur-md"
        >
          <a
            href={hrefs.home}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all duration-200 ${
              isHome
                ? 'bg-blood text-white font-bold shadow-sm'
                : 'text-dust hover:text-bone hover:bg-white/5 active:scale-95'
            }`}
          >
            {t('home')}
          </a>

          <a
            href={hrefs.sports}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all duration-200 ${
              isSports
                ? 'bg-blood text-white font-bold shadow-sm'
                : 'text-dust hover:text-bone hover:bg-white/5 active:scale-95'
            }`}
          >
            <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>{t('sports')}</span>
          </a>

          {!desktopSolo && (
            <a
              href="#/discover-rooms"
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all duration-200 ${
                route.name === 'discover-rooms'
                  ? 'bg-blood text-white font-bold shadow-sm'
                  : 'text-dust hover:text-bone hover:bg-white/5 active:scale-95'
              }`}
            >
              {lang === 'ar' ? 'الغرف' : 'Rooms'}
            </a>
          )}

          {!desktopSolo && (
            <a
              href={hrefs.downloads}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all duration-200 ${
                isDownloads
                  ? 'bg-blood text-white font-bold shadow-sm'
                  : 'text-dust hover:text-bone hover:bg-white/5 active:scale-95'
              }`}
            >
              {lang === 'ar' ? 'التنزيلات' : 'Downloads'}
            </a>
          )}

          {desktopSolo && (
            <a
              href={hrefs.settings}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full transition-all duration-200 ${
                isSettings
                  ? 'bg-blood text-white font-bold shadow-sm'
                  : 'text-dust hover:text-bone hover:bg-white/5 active:scale-95'
              }`}
            >
              {lang === 'ar' ? 'الإعدادات' : 'Settings'}
            </a>
          )}

          {!isDiscordActivity && !desktopSolo && (
            <a
              href="https://discord.com/oauth2/authorize?client_id=1365445429700853853&scope=applications.commands+applications.entitlements"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-full border border-discord/30 bg-discord/10 px-2.5 py-1 text-xs font-medium text-discord-soft transition-all duration-200 hover:border-discord/60 hover:bg-discord/20 hover:text-white"
              title={lang === 'ar' ? 'جرّب على Discord' : 'Try on Discord'}
            >
              <Discord className="size-3.5" aria-hidden="true" />
              <span>Discord</span>
            </a>
          )}

          {isAdmin && (
            <a
              href={hrefs.adminDashboard}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all duration-200 ${
                isAdminActive
                  ? 'border-blood bg-blood/25 text-white'
                  : 'border-blood/30 bg-blood/10 text-blood-hot hover:border-blood/60 hover:bg-blood/20'
              }`}
              title={lang === 'ar' ? 'لوحة التحكم الإدارية' : 'Admin Dashboard'}
            >
              <span className="size-1.5 rounded-full bg-blood-hot" aria-hidden="true" />
              <span>{lang === 'ar' ? 'لوحة التحكم' : 'Admin'}</span>
            </a>
          )}

          {isAdmin && (
            <a
              href={hrefs.providers}
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all duration-200 ${
                isProvidersActive
                  ? 'border-gilt bg-gilt/25 text-bone'
                  : 'border-gilt/25 bg-gilt/10 text-gilt hover:border-gilt/60 hover:bg-gilt/20 hover:text-bone'
              }`}
            >
              <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
              <span>{t('providersNav')}</span>
            </a>
          )}
        </nav>

        {/* Desktop Global Search */}
        <div className="hidden lg:block mx-3 flex-1 max-w-md">
          <SearchBar />
        </div>

        {/* Action Controls Right Side */}
        <div className="ms-auto flex items-center gap-2 sm:gap-3">
          {/* Mobile Search Toggle Button (hidden in Mini-Player to preserve window controls) */}
          {!(desktopSolo && miniPlayer) && (
            <button
              onClick={() => setMobileSearchOpen((v) => !v)}
              className={`flex size-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full border transition-all duration-200 lg:hidden ${
                mobileSearchOpen
                  ? 'border-gilt/60 bg-gilt/15 text-gilt'
                  : 'border-white/10 bg-white/[0.04] text-dust hover:text-bone hover:border-white/20 active:scale-95'
              }`}
              aria-label={t('search')}
              aria-expanded={mobileSearchOpen}
            >
              {mobileSearchOpen ? <Close className="size-4" /> : <Search className="size-4" />}
            </button>
          )}

          {/* Room status & people */}
          {room.active && room.connection === 'connecting' && (
            <span title={t('connecting')} className="flex items-center gap-1.5 text-xs text-dust" role="status" aria-live="polite">
              <Spinner className="size-4 text-gilt" aria-hidden="true" />
              <span className="sr-only">{t('connecting')}</span>
            </span>
          )}

          {room.active && room.connection === 'connected' && room.room && (
            <div className="relative">
              <button
                onClick={() => setPeople((v) => !v)}
                aria-label={t('people')}
                aria-expanded={people}
                className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] py-1 pe-3 ps-1.5 transition-all duration-200 hover:border-gilt/60 hover:-translate-y-0.5 focus-visible:border-gilt"
              >
                <AvatarStack users={room.room.members} size={26} />
                <Users className="size-4 text-dust" aria-hidden="true" />
                {room.isHost && room.room.pending.length > 0 && (
                  <span className="size-2 rounded-full bg-blood-hot shadow-[0_0_6px_rgba(220,48,68,0.8)]" aria-label={`${room.room.pending.length} pending`} />
                )}
              </button>
              {people && (
                <PeoplePanel onClose={() => setPeople(false)} className="absolute end-0 top-[calc(100%+0.6rem)] z-50 w-[min(22rem,90vw)] animate-fade" />
              )}
            </div>
          )}

          {/* User auth state (desktop) */}
          {!room.active && auth.user && (
            <div className="hidden sm:flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] py-0.5 ps-1.5 pe-1 transition-colors hover:border-white/20">
              <a
                href={hrefs.account}
                className="flex items-center gap-1.5 rounded-full py-1 pe-1.5"
                title={lang === 'ar' ? 'الملف والإعدادات' : 'Profile & settings'}
              >
                <Avatar user={auth.user} size={24} />
                <span className="hidden lg:inline max-w-[90px] truncate text-xs font-medium text-bone">{auth.user.name}</span>
              </a>
              <a
                href={hrefs.watchLater}
                className="relative flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full border border-white/10 bg-white/5 text-dust transition-colors hover:bg-gilt/15 hover:text-gilt hover:border-gilt/30"
                aria-label={lang === 'ar' ? 'قائمة المشاهدة' : 'Watch later'}
                title={lang === 'ar' ? 'قائمة المشاهدة' : 'Watch later'}
              >
                <Clock className="size-3.5" aria-hidden="true" />
                {auth.watchLater.length > 0 && (
                  <span className="absolute -end-1 -top-1 flex min-w-[14px] items-center justify-center rounded-full bg-blood px-1 text-[0.55rem] font-bold leading-4 text-white">
                    {auth.watchLater.length > 9 ? '9+' : auth.watchLater.length}
                  </span>
                )}
              </a>
            </div>
          )}

          {!desktopSolo && !room.active && !auth.user && (
            <button
              type="button"
              onClick={() => auth.login()}
              className="hidden sm:flex items-center gap-1.5 rounded-full border border-discord/40 bg-discord/15 px-3 py-1.5 text-xs font-semibold text-discord-soft transition-all duration-200 hover:bg-discord/25 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
            >
              <Discord className="size-3.5" aria-hidden="true" />
              <span>{t('login')}</span>
            </button>
          )}

          {auth.error && (
            <span className="hidden sm:inline rounded bg-blood/20 px-2 py-1 text-xs text-blood-hot" role="alert">
              {lang === 'ar' ? 'خطأ في المصادقة' : 'Auth Error'}
            </span>
          )}

          {/* Mobile Hamburger Menu Toggle (hidden on Desktop Mini-Player where nav collapses cleanly) */}
          {!(desktopSolo && miniPlayer) && (
            <button
              onClick={() => setMobileMenuOpen((v) => !v)}
              className={`flex size-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full border transition-all duration-200 xl:hidden ${
                mobileMenuOpen
                  ? 'border-gilt/60 bg-gilt/15 text-gilt'
                  : 'border-white/10 bg-white/[0.04] text-dust hover:text-bone hover:border-white/20 active:scale-95'
              }`}
              aria-label={mobileMenuOpen ? 'Close Menu' : 'Open Menu'}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <Close className="size-4" /> : <Menu className="size-4" />}
            </button>
          )}

          {/* Native Windows Controls — always visible on Desktop including 460px Mini-Player */}
          {desktopSolo && (
            <div className="flex items-center h-14 shrink-0 border-s border-white/[0.07] ps-1">
              <button
                type="button"
                onClick={() => void desktopBridge.toggleMiniPlayer()}
                aria-pressed={miniPlayer}
                title={lang === 'ar' ? 'مشغل مصغر عائم (Ctrl+Shift+M)' : 'Always-on-top Mini Player (Ctrl+Shift+M)'}
                className={`flex h-14 w-10 items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt ${
                  miniPlayer ? 'text-blood-hot' : 'text-dust hover:bg-white/[0.06] hover:text-bone'
                }`}
              >
                <Pip className="size-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => void desktopBridge.windowMinimize()}
                aria-label={lang === 'ar' ? 'تصغير' : 'Minimize'}
                className="flex h-14 w-11 items-center justify-center text-dust transition-colors hover:bg-white/[0.08] hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
                  <line x1="0" y1="5" x2="10" y2="5" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => void handleToggleMax()}
                aria-label={lang === 'ar' ? (maximized ? 'استعادة' : 'تكبير') : (maximized ? 'Restore' : 'Maximize')}
                className="flex h-14 w-11 items-center justify-center text-dust transition-colors hover:bg-white/[0.08] hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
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
                aria-label={lang === 'ar' ? 'إغلاق' : 'Close'}
                className="flex h-14 w-11 items-center justify-center text-dust transition-colors hover:bg-[#c42b1c] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
              >
                <svg className="size-2.5" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true">
                  <line x1="1" y1="1" x2="9" y2="9" />
                  <line x1="9" y1="1" x2="1" y2="9" />
                </svg>
              </button>
            </div>
          )}
        </div>

        {/* Mobile Search Overlay Bar */}
        {mobileSearchOpen && (
          <div className="absolute inset-x-0 top-full bg-ink/98 backdrop-blur-2xl border-b border-gilt/20 px-4 py-3 shadow-[0_16px_32px_rgba(0,0,0,0.85)] animate-fade xl:hidden">
            <SearchBar autoFocus onClose={() => setMobileSearchOpen(false)} />
          </div>
        )}
      </header>

      {/* Mobile Drawer Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 top-[calc(3.5rem+env(safe-area-inset-top,0px))] sm:top-[calc(4rem+env(safe-area-inset-top,0px))] bg-black/80 backdrop-blur-md z-30 xl:hidden animate-fade"
          aria-hidden="true"
        />
      )}

      {/* Mobile Drawer Menu */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-x-0 top-[calc(3.5rem+env(safe-area-inset-top,0px))] sm:top-[calc(4rem+env(safe-area-inset-top,0px))] bg-coal/98 backdrop-blur-2xl border-b border-gilt/20 p-5 shadow-[0_24px_50px_rgba(0,0,0,0.95)] z-40 xl:hidden flex flex-col gap-4 animate-fade"
          dir={lang === 'ar' ? 'rtl' : 'ltr'}
        >
          {/* Navigation Links */}
          <nav className="flex flex-col gap-1.5 text-sm">
            <a
              href={hrefs.home}
              className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                isHome
                  ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                  : 'text-bone hover:bg-white/[0.05]'
              }`}
            >
              <span>{t('home')}</span>
              {isHome && <span className="size-2 rounded-full bg-blood shadow-[0_0_8px_rgba(179,32,47,0.8)]" />}
            </a>

            <a
              href={hrefs.sports}
              className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                isSports
                  ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                  : 'text-bone hover:bg-white/[0.05]'
              }`}
            >
              <span className="flex items-center gap-2">
                <span className="size-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>{t('sports')} (beIN Live)</span>
              </span>
              {isSports && <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.8)]" />}
            </a>

            {!desktopSolo && (
              <a
                href={hrefs.discoverRooms}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isRooms
                    ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                    : 'text-bone hover:bg-white/[0.05]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Users className="size-4" aria-hidden="true" />
                  <span>{lang === 'ar' ? 'الغرف' : 'Rooms'}</span>
                </span>
                {isRooms && <span className="size-2 rounded-full bg-blood shadow-[0_0_8px_rgba(179,32,47,0.8)]" />}
              </a>
            )}

            <a
              href={hrefs.downloads}
              className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                isDownloads
                  ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                  : 'text-bone hover:bg-white/[0.05]'
              }`}
            >
              <span>{lang === 'ar' ? 'التنزيلات' : 'Downloads'}</span>
              {isDownloads && <span className="size-2 rounded-full bg-blood shadow-[0_0_8px_rgba(179,32,47,0.8)]" />}
            </a>

            {auth.user && (
              <a
                href={hrefs.watchLater}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isWatchLater
                    ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                    : 'text-bone hover:bg-white/[0.05]'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Clock className="size-4" aria-hidden="true" />
                  <span>{lang === 'ar' ? 'قائمة المشاهدة' : 'Watch later'}</span>
                </span>
                {auth.watchLater.length > 0 && (
                  <span className="rounded-full bg-blood/20 px-2 py-0.5 text-[0.65rem] font-semibold text-blood-hot">{auth.watchLater.length}</span>
                )}
              </a>
            )}

            {auth.user && !desktopSolo && (
              <a
                href={hrefs.account}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isAccountPage
                    ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                    : 'text-bone hover:bg-white/[0.05]'
                }`}
              >
                <span>{lang === 'ar' ? 'الملف والإعدادات' : 'Profile & settings'}</span>
              </a>
            )}

            {desktopSolo && (
              <a
                href={hrefs.settings}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isSettings
                    ? 'bg-blood/20 text-white border border-blood/40 font-bold shadow-[0_0_16px_rgba(179,32,47,0.3)]'
                    : 'text-bone hover:bg-white/[0.05]'
                }`}
              >
                <span>{lang === 'ar' ? 'الإعدادات' : 'Settings'}</span>
                {isSettings && <span className="size-2 rounded-full bg-blood shadow-[0_0_8px_rgba(179,32,47,0.8)]" />}
              </a>
            )}

            {!isDiscordActivity && (
              <a
                href="https://discord.com/oauth2/authorize?client_id=1365445429700853853&scope=applications.commands+applications.entitlements"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-[#858ff8] hover:bg-[#5865F2]/10 transition-all duration-200 active:scale-[0.98]"
              >
                <Discord className="size-4" />
                <span>Discord</span>
              </a>
            )}

            {isAdmin && (
              <a
                href={hrefs.adminDashboard}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isAdminActive ? 'bg-blood/20 text-blood-hot font-medium' : 'text-blood-hot hover:bg-blood/10'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-blood-hot" />
                  <span>{lang === 'ar' ? 'لوحة التحكم الإدارية' : 'Admin Dashboard'}</span>
                </span>
                {isAdminActive && <span className="size-2 rounded-full bg-blood-hot shadow-[0_0_8px_rgba(220,48,68,0.8)]" />}
              </a>
            )}

            {isAdmin && (
              <a
                href={hrefs.providers}
                className={`flex items-center justify-between rounded-xl px-3.5 py-3 transition-all duration-200 active:scale-[0.98] ${
                  isProvidersActive ? 'bg-gilt/20 text-gilt font-medium' : 'text-gilt hover:bg-gilt/10'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-emerald-400" />
                  <span>{t('providersNav')}</span>
                </span>
                {isProvidersActive && <span className="size-2 rounded-full bg-gilt shadow-[0_0_8px_rgba(212,175,106,0.8)]" />}
              </a>
            )}
          </nav>

          <div className="h-px bg-white/[0.08]" />

          {/* User profile in the mobile menu */}
          <div className="pt-1">
            {!room.active && auth.user ? (
              <a href={desktopSolo ? hrefs.settings : hrefs.account} className="flex items-center gap-2">
                <Avatar user={auth.user} size={32} />
                <span className="text-xs font-medium text-bone max-w-[130px] truncate">{auth.user.name}</span>
                <span className="text-[0.65rem] text-dust/70 underline underline-offset-2">
                  {lang === 'ar' ? 'الإعدادات' : 'Settings'}
                </span>
              </a>
            ) : !room.active && !auth.user ? (
              <button
                onClick={() => auth.login()}
                className="flex items-center gap-1.5 rounded-full border border-[#5865F2]/40 bg-[#5865F2]/15 px-3.5 py-2 text-xs font-semibold text-[#858ff8] active:scale-95 transition-all"
              >
                <Discord className="size-3.5" />
                <span>{t('login')}</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
