export interface LiveWatcher {
  sessionId: string;
  userId?: string;
  userName?: string;
  userIP: string;
  country: string;
  countryCode: string;
  flag: string;
  device: 'Mobile' | 'Desktop' | 'TV' | 'Tablet';
  tmdbId: number;
  kind: 'movie' | 'series';
  title: string;
  season?: number;
  episode?: number;
  posterUrl?: string;
  provider?: string;
  currentTime: number;
  duration: number;
  progressPercent: number;
  lastPing: number;
}

export interface ContentItem {
  id: string;
  tmdbId: number;
  title: string;
  kind?: 'movie' | 'series';
  season?: number;
  episode?: number;
  watchCount: number;
  totalWatchTime: number;
  uniqueUsers: number;
  posterUrl?: string;
  lastWatched?: number;
}

export interface SearchItem {
  query: string;
  count: number;
  resultsCount: number;
  lastSearched: number;
}

export interface TrafficSource {
  country: string;
  countryCode: string;
  flag: string;
  count: number;
  percentage: number;
}

export interface DeviceStat {
  device: string;
  count: number;
  percentage: number;
}

export interface ActivityEvent {
  id: string;
  timestamp: number;
  userName: string;
  userId: string;
  action: string;
  country: string;
  countryCode: string;
  flag: string;
  device: string;
}

export interface ProviderStat {
  id: string;
  name: string;
  enabled: boolean;
  healthScore: number;
  successRate: number;
  inCooldown: boolean;
  totalAttempts: number;
}

export interface RoomMeta {
  id: string;
  hostId: string;
  hostName: string;
  title: string;
  mediaId: string;
  createdAt: number;
  isPublic: boolean;
  inviteCode: string;
  started?: boolean;
}

export interface RuntimePerfStats {
  eventLoop: {
    minMs: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    utilization: number;
  };
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  uptimeSec: number;
  httpPool: {
    initialized: boolean;
    dnsCacheEntries: number;
    dnsHits: number;
    dnsMisses: number;
    connectedOrigins: number;
  };
}

export interface OpLogEntry {
  id: number;
  at: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface DashboardStats {
  totalUsers: number;
  activeSessions: number;
  totalWatchTime: number;
  totalViews: number;
  liveWatchers: LiveWatcher[];
  mostWatchedContent: ContentItem[];
  mostWatchedMovies: ContentItem[];
  mostWatchedSeries: ContentItem[];
  topSearches: SearchItem[];
  trafficSources: TrafficSource[];
  deviceBreakdown: DeviceStat[];
  recentActivity: ActivityEvent[];
  providers: ProviderStat[];
  rooms: RoomMeta[];
  activeRooms: number;
  totalRooms: number;
  library?: { movies: number; episodes: number; total: number };
  streaming?: {
    activeBrowserSessions: number;
    maxBrowserSessions: number;
    cachedStreams: number;
    pendingResolutions: number;
    segmentCache?: { entries: number; bytes: number; maxBytes: number };
  };
  system?: {
    uptime: number;
    nodeVersion: string;
    platform: string;
    memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number };
  };
  runtime?: RuntimePerfStats;
}
