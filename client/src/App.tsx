import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { Login } from './auth/Login';
import { I18nProvider } from './i18n';
import { TopBar } from './components/TopBar';
import { AutoGpuCalibrator } from './components/AutoGpuCalibrator';
import { DesktopTitlebar } from './components/DesktopTitlebar';
import { BottomNav } from './components/BottomNav';
import { UpdateBanner } from './components/UpdateBanner';
import { RoomProvider, useRoom } from './room/RoomContext';
import { RoomBanner } from './room/RoomBanner';
import { Toasts } from './room/Toasts';
import { go, useRoute } from './router';
import { desktopBridge } from './native/desktopBridge';
import { isDesktop } from './native/platform';

// Lazy-loaded routes for ultra-fast initial bundle (<150KB)
const GlobalHome = lazy(() => import('./pages/GlobalHome').then(m => ({ default: m.GlobalHome })));
const UnifiedTitlePage = lazy(() => import('./pages/UnifiedTitlePage').then(m => ({ default: m.UnifiedTitlePage })));
const GlobalTitle = lazy(() => import('./pages/GlobalTitle').then(m => ({ default: m.GlobalTitle })));
const Watch = lazy(() => import('./pages/Watch').then(m => ({ default: m.Watch })));
const Welcome = lazy(() => import('./pages/Welcome').then(m => ({ default: m.Welcome })));
const Profiles = lazy(() => import('./pages/Profiles').then(m => ({ default: m.Profiles })));
const ProvidersDashboard = lazy(() => import('./pages/ProvidersDashboard').then(m => ({ default: m.ProvidersDashboard })));
const DiscoverRooms = lazy(() => import('./pages/DiscoverRooms').then(m => ({ default: m.DiscoverRooms })));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard').then(m => ({ default: m.AdminDashboard })));
const DiscordActivity = lazy(() => import('./pages/DiscordActivity').then(m => ({ default: m.DiscordActivity })));
const SportsPage = lazy(() => import('./pages/SportsPage').then(m => ({ default: m.SportsPage })));
const Downloads = lazy(() => import('./pages/Downloads').then(m => ({ default: m.Downloads })));
const DesktopSettings = lazy(() => import('./pages/DesktopSettings').then(m => ({ default: m.DesktopSettings })));
const AccountSettings = lazy(() => import('./pages/AccountSettings').then(m => ({ default: m.AccountSettings })));
const WatchLater = lazy(() => import('./pages/WatchLater').then(m => ({ default: m.WatchLater })));
const UniversalEmbedPlayer = lazy(() => import('./player/embed/UniversalEmbedPlayer').then(m => ({ default: m.UniversalEmbedPlayer })));

function PageFallback() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center">
      <div className="size-8 animate-spin rounded-full border-2 border-blood-hot border-t-transparent" aria-hidden="true" />
    </div>
  );
}

/** Shown when a non-admin tries to access an admin-only page */
function AdminGate({ children }: { children: ReactNode }) {
  const { isAdmin, loading } = useAuth();
  const shouldRedirect = !loading && !isAdmin;
  useEffect(() => {
    if (shouldRedirect) {
      go.adminDashboard();
    }
  }, [shouldRedirect]);
  if (loading || shouldRedirect) return null;
  return <>{children}</>;
}

function Routes({ engineReady }: { engineReady: boolean }) {
  const route = useRoute();
  const room = useRoom();
  const auth = useAuth();

  // Everybody follows the room: when the room starts / switches media, open it.
  const last = useRef<string | null>(null);
  const mediaId = room.state?.mediaId ?? null;
  useEffect(() => {
    if (!room.active || room.connection !== 'connected') { last.current = null; return; }
    if (mediaId && mediaId !== last.current) {
      last.current = mediaId;
      if (!(route.name === 'watch' && route.id === mediaId) && route.name !== 'discord') {
        window.location.hash = room.roomId ? `#/watch/${mediaId}?room=${room.roomId}` : `#/watch/${mediaId}`;
      }
    }
  }, [mediaId, room.active, room.connection, room.roomId, route]);

  if (route.name === 'discord') {
    return (
      <Suspense fallback={<PageFallback />}>
        <DiscordActivity />
      </Suspense>
    );
  }

  // The website and Android app are account-only. Desktop keeps local,
  // account-free profiles; Discord Activity is a separate guest surface.
  const accountMode = auth.mode === 'account';
  const localMode = auth.mode === 'local';
  const needsAccount = accountMode && !auth.account;
  const needsProfile = (accountMode && !!auth.account && !auth.activeProfile) || (localMode && !auth.activeProfile);

  if (needsAccount) return <Suspense fallback={<PageFallback />}><Welcome /></Suspense>;
  if (needsProfile) return <Suspense fallback={<PageFallback />}><Profiles /></Suspense>;

  if (route.name === 'welcome') return <Suspense fallback={<PageFallback />}><Welcome /></Suspense>;
  if (route.name === 'profiles') return <Suspense fallback={<PageFallback />}><Profiles /></Suspense>;
  if (route.name === 'account') {
    return (
      <Suspense fallback={<PageFallback />}>
        <AccountSettings />
      </Suspense>
    );
  }
  if (route.name === 'settings' && !isDesktop()) {
    return (
      <Suspense fallback={<PageFallback />}>
        <AccountSettings />
      </Suspense>
    );
  }

  if (route.name === 'watch') {
    return (
      <>
        <DesktopTitlebar />
        <Suspense fallback={<PageFallback />}>
          <Watch key={route.id} id={route.id} />
        </Suspense>
      </>
    );
  }
  if (route.name === 'embed-poc') {
    return (
      <>
        <DesktopTitlebar />
        <Suspense fallback={<PageFallback />}>
          <UniversalEmbedPlayer
            title="Universal Player.js Compatibility POC"
            subtitle="Testing @videojs/playerjs-video & Video.js 10 Custom Skin"
            onBack={() => go.home()}
          />
        </Suspense>
      </>
    );
  }
  
  return (
    <>
      <TopBar />
      <AutoGpuCalibrator engineReady={engineReady} route={route} />
      <RoomBanner />
      <Toasts />
      <main key={route.name === 'title' ? route.id : route.name === 'global-title' ? `${route.kind}-${route.tmdbId}` : route.name} className="pb-20 lg:pb-0">
        <Suspense fallback={<PageFallback />}>
          {route.name === 'title' ? (
            <UnifiedTitlePage id={route.id} />
          ) : route.name === 'global-title' ? (
            <GlobalTitle kind={route.kind} tmdbId={route.tmdbId} />
          ) : route.name === 'sports' || route.name === 'sports-watch' ? (
            <SportsPage />
          ) : route.name === 'watch-later' ? (
            <WatchLater />
          ) : route.name === 'settings' && isDesktop() ? (
            <DesktopSettings />
          ) : route.name === 'downloads' && !isDesktop() ? (
            <Downloads />
          ) : route.name === 'providers' ? (
            <AdminGate><ProvidersDashboard /></AdminGate>
          ) : route.name === 'discover-rooms' && !isDesktop() ? (
            <DiscoverRooms />
          ) : route.name === 'admin-dashboard' ? (
            <AdminDashboard />
          ) : (
            <GlobalHome />
          )}
        </Suspense>
      </main>
      <BottomNav />
    </>
  );
}

import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from '@capacitor/splash-screen';
import { initBackButton } from './native/back-button';
import { initDeepLinks } from './native/deep-links';
import { handleExternalAuth } from './auth/AuthContext';

function AppContent() {
  const { loading } = useAuth();
  const [engineReady, setEngineReady] = useState(() => !isDesktop());
  const [engineTimedOut, setEngineTimedOut] = useState(false);
  const [booting, setBooting] = useState(() => isDesktop());
  const [bootAttempt, setBootAttempt] = useState(0);

  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    setBooting(true);
    setEngineTimedOut(false);
    setEngineReady(false);

    void (async () => {
      try {
        await desktopBridge.init();
        const ok = await desktopBridge.waitForEngineReady(15000);
        if (!active) return;
        if (!ok) {
          setEngineTimedOut(true);
          return;
        }
        await desktopBridge.syncPreferencesFromEngine();
        if (!active) return;
        setEngineReady(true);
      } catch (err) {
        console.error('[App] Desktop engine startup failed:', err);
        if (active) setEngineTimedOut(true);
      } finally {
        if (active) setBooting(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [bootAttempt]);

  const retryEngine = () => {
    void (async () => {
      // The sidecar is only spawned at launch, so re-polling alone cannot recover
      // from a crashed or never-started engine process.
      await desktopBridge.restartEngine().catch(() => 0);
      setBootAttempt((n) => n + 1);
    })();
  };

  useEffect(() => {
    const unbindBack = initBackButton((msg) => {
      console.log(msg);
    });
    const unbindLinks = initDeepLinks((payload) => {
      handleExternalAuth(payload);
    });
    return () => {
      unbindBack();
      unbindLinks();
    };
  }, []);

  useEffect(() => {
    if (!loading && !booting) {
      SplashScreen.hide().catch(() => {});
    }
  }, [loading, booting]);

  if (loading || booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink">
        <div className="text-center">
          <div className="mb-4 inline-block h-12 w-12 animate-spin rounded-full border-4 border-solid border-blood-hot border-t-transparent" aria-hidden="true"></div>
          <p className="text-dust" role="status" aria-live="polite">Loading…</p>
        </div>
      </div>
    );
  }

  if (!engineReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink px-6">
        <div className="w-full max-w-md rounded-2xl border border-blood/40 bg-coal/90 p-6 text-center shadow-[0_24px_70px_rgba(0,0,0,0.6)]">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full border border-blood/40 bg-blood/15">
            <span className="text-xl text-blood-hot" aria-hidden="true">!</span>
          </div>
          <h1 className="font-display text-xl font-bold text-bone">Local engine did not start</h1>
          <p className="mt-2 text-sm leading-relaxed text-dust">
            Playback needs the bundled NexusNights engine. Retry the startup, or check the engine log for
            details.
          </p>
          <p dir="ltr" className="mt-3 break-all rounded-lg border border-white/10 bg-ink/70 px-3 py-2 font-mono text-[11px] text-dust/90">
            %LOCALAPPDATA%\NexusNights\logs\engine.log
          </p>
          <button
            type="button"
            onClick={retryEngine}
            className="mt-5 min-h-10 rounded-lg bg-blood px-5 text-sm font-semibold text-bone transition-colors hover:bg-blood-hot focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
          >
            Retry engine startup
          </button>
          {engineTimedOut && (
            <p className="mt-4 text-[11px] text-dust/70">
              You can also open Settings once the engine starts to inspect live logs and provider health.
            </p>
          )}
        </div>
      </div>
    );
  }

  // Browse mode (no login required) - can view content
  // Login required only for: watch parties, room discovery
  return (
    <ErrorBoundary>
      <RoomProvider>
        <Routes engineReady={engineReady} />
        {isDesktop() && <UpdateBanner />}
      </RoomProvider>
    </ErrorBoundary>
  );
}

export function App() {
  return (
    <I18nProvider>
      <AuthProvider>
        <AppContent />
      </AuthProvider>
    </I18nProvider>
  );
}
