import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

export type Route =
  | { name: 'home' }
  | { name: 'welcome' }
  | { name: 'profiles' }
  | { name: 'account' }
  | { name: 'watch-later' }
  | { name: 'downloads' }
  | { name: 'settings' }
  | { name: 'sports' }
  | { name: 'sports-watch'; channelId: string }
  | { name: 'title'; id: string }
  | { name: 'watch'; id: string }
  | { name: 'global-title'; kind: 'movie' | 'series'; tmdbId: number }
  | { name: 'embed-poc' }
  | { name: 'providers' }
  | { name: 'discover-rooms' }
  | { name: 'admin-dashboard' }
  | { name: 'discord' };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);

  // Account entry: landing / sign-in and profile selection
  if (parts[0] === 'welcome' || parts[0] === 'login' || parts[0] === 'signin') {
    return { name: 'welcome' };
  }
  if (parts[0] === 'profiles' || parts[0] === 'who') {
    return { name: 'profiles' };
  }
  if (parts[0] === 'account' || parts[0] === 'profile-settings') {
    return { name: 'account' };
  }
  if (parts[0] === 'watch-later' || parts[0] === 'watchlist' || parts[0] === 'saved') {
    return { name: 'watch-later' };
  }

  // Desktop settings page
  if (parts[0] === 'settings') {
    return { name: 'settings' };
  }

  // Downloads page
  if (parts[0] === 'downloads' || parts[0] === 'download') {
    return { name: 'downloads' };
  }

  // Sports & beIN live arena
  if (parts[0] === 'sports' || parts[0] === 'bein') {
    if (parts[1]) {
      return { name: 'sports-watch', channelId: parts[1] };
    }
    return { name: 'sports' };
  }

  // Discord Activity Mode (explicit hash or auto-detected embedded Discord environment)
  const isDiscordEnv = typeof window !== 'undefined' && (
    window.location.hostname.endsWith('.discordsays.com') ||
    new URLSearchParams(window.location.search).has('frame_id')
  );
  if (parts[0] === 'discord' || parts[0] === 'activity' || (parts.length === 0 && isDiscordEnv)) {
    return { name: 'discord' };
  }

  // Admin Dashboard
  if (parts[0] === 'admin' || parts[0] === 'dashboard' || parts[0] === 'admin-dashboard') {
    return { name: 'admin-dashboard' };
  }
  
  // Discover Rooms page
  if (parts[0] === 'rooms' || parts[0] === 'discover') {
    return { name: 'discover-rooms' };
  }
  
  // Streaming Providers management page
  if (parts[0] === 'providers' || parts[0] === 'streaming-providers') {
    return { name: 'providers' };
  }

  // Player.js Compatibility POC route
  if (parts[0] === 'poc' || parts[0] === 'embed-poc') {
    return { name: 'embed-poc' };
  }
  
  // Watch route: supports both local IDs (12 hex chars) and synthetic streaming IDs
  if (parts[0] === 'watch' && parts[1]) {
    return { name: 'watch', id: parts[1] };
  }
  
  // Global title routes: #/title/tmdb:ID -> convert to #/movie/ID or #/tv/ID
  // This handles legacy search results that might still use tmdb: format
  if (parts[0] === 'title' && parts[1] && parts[1].startsWith('tmdb:')) {
    // We can't determine movie vs tv from just the ID, so redirect to home
    // The search bar should now use the correct format
    return { name: 'home' };
  }
  
  // Local title IDs (12 hex chars)
  if (parts[0] === 'title' && parts[1] && /^[a-f0-9]{12}$/.test(parts[1])) {
    return { name: 'title', id: parts[1] };
  }
  
  // Global title routes: #/movie/603 or #/tv/1396
  if ((parts[0] === 'movie' || parts[0] === 'tv') && parts[1] && /^\d+$/.test(parts[1])) {
    return { name: 'global-title', kind: parts[0] === 'movie' ? 'movie' : 'series', tmdbId: parseInt(parts[1], 10) };
  }
  
  return { name: 'home' };
}

/** Hash routing: works inside the Discord iframe without any server-side route handling. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(location.hash));
  useEffect(() => {
    const on = () => {
      const next = parse(location.hash);
      const doc = document as Document & {
        startViewTransition?: (update: () => void) => { finished?: Promise<void> };
      };
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const skipVt =
        reduce ||
        !doc.startViewTransition ||
        next.name === 'watch' ||
        document.documentElement.classList.contains('is-mpv-active') ||
        document.documentElement.classList.contains('is-calibrating');

      if (skipVt) {
        setRoute(next);
        return;
      }

      try {
        doc.startViewTransition!(() => {
          flushSync(() => setRoute(next));
        });
      } catch {
        setRoute(next);
      }
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = {
  home: () => { location.hash = '#/'; },
  welcome: () => { location.hash = '#/welcome'; },
  profiles: () => { location.hash = '#/profiles'; },
  account: () => { location.hash = '#/account'; },
  watchLater: () => { location.hash = '#/watch-later'; },
  downloads: () => { location.hash = '#/downloads'; },
  settings: () => { location.hash = '#/settings'; },
  sports: () => { location.hash = '#/sports'; },
  sportsWatch: (channelId: string) => { location.hash = `#/sports/${encodeURIComponent(channelId)}`; },
  title: (id: string) => { location.hash = `#/title/${id}`; },
  watch: (id: string) => { location.hash = `#/watch/${id}`; },
  embedPoc: () => { location.hash = '#/poc'; },
  providers: () => { location.hash = '#/providers'; },
  discoverRooms: () => { location.hash = '#/rooms'; },
  adminDashboard: () => { location.hash = '#/admin'; },
  discord: (room?: string) => { location.hash = room ? `#/discord?room=${encodeURIComponent(room)}` : '#/discord'; },
  globalTitle: (kind: 'movie' | 'series', tmdbId: number) => { 
    location.hash = `#/${kind === 'movie' ? 'movie' : 'tv'}/${tmdbId}`; 
  },
};

export const hrefs = {
  home: '#/',
  welcome: '#/welcome',
  profiles: '#/profiles',
  account: '#/account',
  watchLater: '#/watch-later',
  downloads: '#/downloads',
  settings: '#/settings',
  sports: '#/sports',
  sportsWatch: (channelId: string) => `#/sports/${encodeURIComponent(channelId)}`,
  title: (id: string) => `#/title/${id}`,
  watch: (id: string) => `#/watch/${id}`,
  providers: '#/providers',
  discoverRooms: '#/rooms',
  adminDashboard: '#/admin',
  discord: '#/discord',
  globalTitle: (kind: 'movie' | 'series', tmdbId: number) => 
    `#/${kind === 'movie' ? 'movie' : 'tv'}/${tmdbId}`,
};
