import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { Login } from './auth/Login';
import { I18nProvider } from './i18n';
import { TopBar } from './components/TopBar';
import { AutoGpuCalibrator } from './components/AutoGpuCalibrator';
import { DesktopTitlebar } from './components/DesktopTitlebar';
import { BottomNav } from './components/BottomNav';
import { GlobalHome } from './pages/GlobalHome';
import { UnifiedTitlePage } from './pages/UnifiedTitlePage';
import { GlobalTitle } from './pages/GlobalTitle';
import { Watch } from './pages/Watch';
import { Welcome } from './pages/Welcome';
import { Profiles } from './pages/Profiles';
import { RoomProvider, useRoom } from './room/RoomContext';
import { RoomBanner } from './room/RoomBanner';
import { Toasts } from './room/Toasts';
import { go, useRoute } from './router';
import { desktopBridge } from './native/desktopBridge';
import { isDesktop } from './native/platform';

// Lazy-loaded routes for ultra-fast initial bundle (<150KB)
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
  // While auth+admin check is in-flight, render nothing (parent shows spinner)
  if (loading) return null;
  if (!isAdmin) {
    // Not an admin — send them to the Admin login page to enter a token
    go.adminDashboard();
    return null;
  }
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

  if (needsAccount) return <Welcome />;
  if (needsProfile) return <Profiles />;

  if (route.name === 'welcome') return <Welcome />;
  if (route.name === 'profiles') return <Profiles />;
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

  if (route.name === 'watch') return <Watch key={route.id} id={route.id} />;
  if (route.name === 'embed-poc') {
    return (
      <Suspense fallback={<PageFallback />}>
        <UniversalEmbedPlayer
          title="Universal Player.js Compatibility POC"
          subtitle="Testing @videojs/playerjs-video & Video.js 10 Custom Skin"
          onBack={() => go.home()}
        />
      </Suspense>
    );
  }
  
  return (
    <>
      <DesktopTitlebar />
      <TopBar />
      <AutoGpuCalibrator engineReady={engineReady} route={route} />
      <RoomBanner />
      <Toasts />
      <main key={route.name === 'title' ? route.id : route.name === 'global-title' ? `${route.kind}-${route.tmdbId}` : route.name} className="animate-fade pb-20 sm:pb-0">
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

  useEffect(() => {
    let active = true;
    void (async () => {
      await desktopBridge.init();
      await desktopBridge.waitForEngineReady(12000);
      await desktopBridge.syncPreferencesFromEngine();
      if (active) setEngineReady(true);
    })();
    const unbindBack = initBackButton((msg) => {
      console.log(msg);
    });
    const unbindLinks = initDeepLinks((payload) => {
      handleExternalAuth(payload);
    });
    return () => {
      active = false;
      unbindBack();
      unbindLinks();
    };
  }, []);

  useEffect(() => {
    if (!loading && engineReady) {
      SplashScreen.hide().catch(() => {});
    }
  }, [loading, engineReady]);

  if (loading || !engineReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink">
        <div className="text-center">
          <div className="mb-4 inline-block h-12 w-12 animate-spin rounded-full border-4 border-solid border-blood-hot border-t-transparent" aria-hidden="true"></div>
          <p className="text-dust" role="status" aria-live="polite">Loading…</p>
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
