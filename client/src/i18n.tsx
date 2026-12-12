import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getApiBaseUrl, nativeStorage } from './native/platform';

/**
 * Interface languages, in the order shown in settings.
 * To add one: add an entry here, add its dictionary to `dicts` below, and map
 * its countries in server/src/i18n/languages.ts.
 */
export const LANGUAGES = [
  { code: 'en', nativeLabel: 'English', englishLabel: 'English', dir: 'ltr', numberLocale: 'en-US' },
  { code: 'ar', nativeLabel: 'العربية', englishLabel: 'Arabic', dir: 'rtl', numberLocale: 'ar-EG' },
] as const;

export type Lang = (typeof LANGUAGES)[number]['code'];
export const DEFAULT_LANG: Lang = 'en';


const en = {
  brandTag: 'Watch together',
  home: 'Home',
  sports: 'Sports',
  liveArena: 'Live Arena',
  play: 'Play',
  resume: 'Resume',
  playEpisode: 'Play episode',
  moreInfo: 'More info',
  continueWatching: 'Continue watching',
  episodes: 'Episodes',
  recentlyAdded: 'Recently added',
  season: 'Season {n}',
  specials: 'Specials',
  episodeShort: 'E{n}',
  episodeLong: 'Episode {n}',
  seasonsCount: '{n} seasons',
  seasonCount1: '1 season',
  episodesCount: '{n} episodes',
  episodeCount1: '1 episode',
  minutes: '{n} min',
  hoursMinutes: '{h}h {m}m',
  movie: 'Movie',
  series: 'Series',
  back: 'Back',
  nextEpisode: 'Next episode',
  nextIn: 'Next episode in {n}s',
  playNow: 'Play now',
  cancel: 'Cancel',
  subtitles: 'Subtitles',
  audio: 'Audio',
  speed: 'Speed',
  quality: 'Quality',
  auto: 'Auto',
  source: 'Source',
  switchSource: 'Switch Source',
  off: 'Off',
  normal: 'Normal',
  fullscreen: 'Fullscreen',
  exitFullscreen: 'Exit fullscreen',
  pip: 'Picture in Picture',
  mute: 'Mute',
  unmute: 'Unmute',
  pause: 'Pause',
  skipBack: 'Back 10 seconds',
  skipForward: 'Forward 10 seconds',
  preparing: 'Preparing your stream…',
  preparingHint: 'This file needs converting for the browser. The first start can take a moment.',
  buffering: 'Buffering…',
  playbackError: 'Playback failed',
  playbackErrorHint: 'The video could not be played. You can try again.',
  mediaNotReady: 'This episode has not been checked yet. Rescan the library, then try again.',
  mediaToolsMissing: 'FFprobe is unavailable, so this episode could not be checked. Install FFmpeg and rescan the library.',
  
  // External Playback
  loadingVideo: 'Loading video...',
  tryAlternative: 'Try Alternative',
  switching: 'Switching to',
  fallbackPreparing: 'Preparing alternative source...',
  fallbackRecovered: 'Playback resumed',
  fallbackFailed: 'Unable to play this content',
  goBack: 'Go Back',
  externalPlayer: 'External Player',
  selectingSource: 'Selecting best source...',
  sourceFailed: 'Source unavailable, trying next...',
  noSourcesAvailable: 'No playable sources available',
  provider: 'Provider',
  
  // Global Homepage
  trendingMoviesToday: 'Trending Movies Today',
  trendingTvToday: 'Trending TV Shows Today',
  trendingThisWeek: 'Trending This Week',
  popularMovies: 'Popular Movies',
  popularTvShows: 'Popular TV Shows',
  latestReleases: 'Latest Releases',
  topRated: 'Top Rated',
  nowPlaying: 'Now Playing',
  upcomingReleases: 'Upcoming Releases',
  onTheAir: 'On The Air',
  airingToday: 'Airing Today',
  viewDetails: 'View Details',
  exploreGlobal: 'Explore Global Catalog',
  watchNow: 'Watch Now',
  loading: 'Loading...',
  
  // TMDB Exploration
  exploreOnly: 'Explore Only',
  viewOnTmdb: 'View on TMDB',
  aboutThisTitle: 'About This Title',
  tmdbExplainPlayback: 'This title is available in our global catalog for browsing and discovery.',
  tmdbExplainSources: 'Playback will be enabled once authorized streaming sources are added.',
  seasons: 'Seasons',
  search: 'Search',
  searchPlaceholder: 'Search movies & TV shows...',
  searchResults: 'results',
  results: 'results',
  watchTrailer: 'Watch Trailer',
  moveToExit: 'Move mouse to exit',
  releaseDate: 'Release Date',
  duration: 'Duration',
  genres: 'Genres',
  rating: 'Rating',
  recommended: 'You May Also Like',
  cast: 'Cast',
  director: 'Director',
  production: 'Production',
  originalLanguage: 'Original Language',
  budget: 'Budget',
  revenue: 'Revenue',
  viewAll: 'View All',
  filterAll: 'All',
  filterMovies: 'Movies',
  filterSeries: 'TV Shows',
  filterTrending: 'Trending',
  noCategoryContent: 'No titles found in this category',
  
  mediaProbeFailed: 'This episode could not be checked. Review the library scan warnings and verify the media file.',
  ffmpegMissing: 'FFmpeg is unavailable. Install it or set FFMPEG_PATH, then restart the server.',
  ffmpegFailed: 'FFmpeg could not prepare this stream. Check the media encoding and server scan warnings.',
  retry: 'Try again',
  loadError: 'Could not load this page',
  loadErrorHint: 'Check that the server is running, then retry.',
  notFound: 'Not found',
  notFoundHint: 'This title is no longer in the library.',
  emptyTitle: 'The library is empty',
  emptyHint: 'Put videos in your media folder, then scan the library.',
  scanning: 'Scanning the library…',
  unplayable: 'Not ready',
  language: 'العربية',
  synopsis: 'Storyline',
  noSynopsis: 'No storyline description available.',
  titleStatus: 'Status',
  titleRuntime: 'Runtime',
  minutesUnit: 'minutes',
  hostOnly: 'Only the host can control playback',
  guest: 'Guest',
  watchingNow: '{n} watching',
  people: 'People',
  chat: 'Chat',
  typeMessage: 'Say something…',
  send: 'Send',
  noMessages: 'No messages yet. Say hi!',
  reactions: 'Reactions',
  requestControl: 'Request control',
  requested: 'Requested…',
  approve: 'Approve',
  deny: 'Deny',
  makeHost: 'Make host',
  grant: 'Give control',
  revoke: 'Take control',
  hostBadge: 'Host',
  controllerBadge: 'Controls',
  youBadge: 'You',
  controlMode: 'Who can control playback',
  modeHost: 'Host only',
  modeSelected: 'Host + chosen',
  modeEveryone: 'Everyone',
  waitingFor: 'Waiting for {names}…',
  joinPlayback: 'Tap to join playback',
  nowWatching: 'Now watching: {title}',
  rejoin: 'Rejoin',
  onlyHost: 'Only the host (or someone they choose) can control playback',
  requestsControl: '{name} wants to control playback',
  connecting: 'Connecting to the room…',
  connectionLost: 'Connection lost — reconnecting…',
  roomError: 'Could not join the room',
  inRoom: 'In a room',
  controlGranted: 'You can now control playback',
  controlRevoked: 'You can no longer control playback',
  waitingRoom: 'Waiting for the room…',
  
  // Streaming Providers Dashboard
  providersTitle: 'Streaming Providers',
  providersSubtitle: 'Manage, toggle, test, and monitor multi-provider streaming sources',
  providersNav: 'Providers',
  providerActive: 'Active',
  providerDisabled: 'Disabled',
  providerCooldown: 'In Cooldown',
  providerUnsupported: 'Unsupported',
  toggleOn: 'Enable',
  toggleOff: 'Disable',
  priority: 'Priority',
  healthScore: 'Health Score',
  successRate: 'Success Rate',
  totalRequests: 'Total Requests',
  testProvider: 'Test Resolution',
  testing: 'Testing…',
  testSuccess: 'Source resolved in {ms}ms',
  testFailed: 'Resolution failed: {error}',
  previewEmbed: 'Preview Player',
  closePreview: 'Close Preview',
  resetCooldowns: 'Reset All Cooldowns',
  resetSuccess: 'All cooldowns and failures reset',
  totalProviders: 'Total Providers',
  activeProviders: 'Active Providers',
  noProvidersFound: 'No providers found',
  autoFailoverNotice: 'Playback automatically cascades from the highest priority active provider to the next.',
  
  // Watch Party / Rooms
  createWatchParty: 'Create Watch Party',
  roomCreated: 'Room Created!',
  publicRoom: 'Public Room',
  publicRoomDesc: 'Friends can discover this room',
  inviteCode: 'Invite Code',
  shareLink: 'Share this link with friends',
  copy: 'Copy',
  done: 'Done',
  createRoom: 'Create Room',
  joinRoom: 'Join Room',
  leaveRoom: 'Leave Room',
  closeRoom: 'Close Room',
  inviteExpired: 'This invite has expired',
  inviteNotFound: 'Invite not found',
  watchParty: 'Watch Party',
  host: 'Host',
  transferHost: 'Transfer Host',
  kickUser: 'Kick',
  discoverRooms: 'Discover Rooms',
  activeRooms: 'Active Rooms',
  noActiveRooms: 'No active rooms right now',
  createWatchPartyHint: 'Start a watch party to invite friends',
  loginRequired: 'Please log in',
  login: 'Login',
  pleaseLoginToDiscoverRooms: 'Please login with Discord to discover rooms',
  pleaseLoginToCreateRoom: 'Please login with Discord to create a watch party',
  showChat: 'Show Chat',
  youAreHost: 'You are the host',
  hostControlsPlayback: 'Host controls playback',
  hostOnlyControls: 'Only host can control playback',
  watching: 'watching',
  copied: 'Copied!',
  shareDiscord: 'Copy Discord Invite',
  copiedDiscord: 'Discord invite copied to clipboard!',
  startWatching: 'Start Watching Now',
  inviteFriends: 'Invite Friends',
  enterInviteCode: 'Enter Invite Code',
  join: 'Join',
  roomLink: 'Room Link',
  copiedRoomLink: 'Room link copied to clipboard!',
  waitingRoomTitle: 'Watch Party Waiting Room',
  waitingForHost: 'Waiting for host to start the show…',
  startWatchingForEveryone: 'Start Movie for Everyone',
  hostControlOnly: 'Host Only',
  everyoneCanControl: 'Everyone Controls',
  watchersInLobby: 'In the Lobby ({n})',
  saySomethingInLobby: 'Say something in the lobby…',
  hostPlaybackLocked: 'Playback is controlled by the host',
  roomLive: 'Live Party',
  popcornReady: 'Grab your popcorn, show starts soon!',
  partyLobbySub: 'Settle in. The film starts when the host presses play.',
  startTheParty: 'Start the party',
  waitingForHostName: 'Waiting for {name} to start the party…',
  inviteHint: 'Send this link. Friends land in this exact room.',
  screenShareFallback: 'Use screen share instead',
  roomErrorHint: 'The room could not be reached. Check your connection, then try again.',
  roomClosed: 'The host ended this room.',
  readyToWatch: 'Ready when you are',
  you: 'You',
  designatedHost: 'Designated Host',
  copyInviteCode: 'Copy Code',
  lobbyChat: 'Lobby Chat',
  joiningStream: 'Joining stream…',
  hostCommandCenter: 'Host Playback Controls',
  hostControlsOnlyNotice: 'Only the host can control playback.',
  skipBack10: '-10s',
  skipRecap: 'Skip Recap',
  skipIntro: 'Skip Intro',
  skipOutro: 'Skip Outro',
  skipCredits: 'Skip Credits',
  skipFwd10: '+10s',
  seek: 'Seek',
  liveChat: 'Live Chat',
  theatreScreen: 'Cinema Screen',
  
  // Native Stream Loading
  nativeStreamLoading: 'Extracting direct stream, skipping ads…',
  nativeStreamLoadingHint: 'The server is fetching the highest quality, ad-free stream…',
  nativeStreamActive: 'Direct Stream',
  nativeStreamFallback: 'Switching to fallback player…',
  startAutoStreamNative: 'Start Auto Stream (Native Player)',
  startScreenShareManual: 'Host Screen Share (Manual)',
  screenShareDesc: 'Manual host screen share via pop-up',
  resolvingStream: 'Extracting and preparing direct stream…',
  streamReadyStarting: '✓ Stream ready! Launching native player…',
  streamShareFailed: 'Failed to start screen share',
  viewer: 'Viewer',
  
  // Discord Activity
  discordActivity: 'Discord Activity',
  discordActivityHint: 'Synchronized watch party directly in Discord Voice',
  streamInVoice: 'Stream in Voice',
  voiceConnected: 'Voice Room Connected',
  voicePartyReady: 'Discord Watch Party Ready',
  inviteVoiceFriends: 'Copy Invite Link',
  discordNowPlaying: 'Now Streaming in Voice',
  discordBrowseMedia: 'Browse Library',
  discordRoomMembers: 'Voice Members',
  with: 'with',
  friend: 'friend',
  friends: 'friends',
  watchingAlone: 'Watching alone',
  noVoiceRoomSelected: 'No Media Playing',
  searchShowsOrMovies: 'Search shows or movies…',

  // Host Control Panel
  currentTime: 'Current Time',  status: 'Status',
  playing: 'Playing',
  paused: 'Paused',
  hostControlMode: 'Host Control Mode',
  hostControlDescription: 'You are controlling playback from here. The video is playing in the popup window and streaming to all viewers.',
  viewers: 'Viewers',
  streamingActive: 'Streaming Active',
  videoInPopupWindow: 'Video is in popup window',
};
export type Dict = typeof en;

const ar: Dict = {
  brandTag: 'شاهد معًا',
  home: 'الرئيسية',
  sports: 'الرياضة',
  liveArena: 'مباشر الرياضة',
  play: 'تشغيل',
  resume: 'متابعة',
  playEpisode: 'تشغيل الحلقة',
  moreInfo: 'مزيد من المعلومات',
  continueWatching: 'تابع المشاهدة',
  episodes: 'الحلقات',
  recentlyAdded: 'أضيف مؤخرًا',
  season: 'الموسم {n}',
  specials: 'حلقات خاصة',
  episodeShort: 'ح{n}',
  episodeLong: 'الحلقة {n}',
  seasonsCount: '{n} مواسم',
  seasonCount1: 'موسم واحد',
  episodesCount: '{n} حلقة',
  episodeCount1: 'حلقة واحدة',
  minutes: '{n} د',
  hoursMinutes: '{h} س {m} د',
  movie: 'فيلم',
  series: 'مسلسل',
  back: 'رجوع',
  nextEpisode: 'الحلقة التالية',
  nextIn: 'الحلقة التالية خلال {n} ث',
  playNow: 'شغّل الآن',
  cancel: 'إلغاء',
  subtitles: 'الترجمة',
  audio: 'الصوت',
  speed: 'السرعة',
  quality: 'الجودة',
  auto: 'تلقائي',
  source: 'المصدر',
  switchSource: 'تبديل المصدر',
  off: 'إيقاف',
  normal: 'عادي',
  fullscreen: 'ملء الشاشة',
  exitFullscreen: 'إنهاء ملء الشاشة',
  pip: 'صورة داخل صورة',
  mute: 'كتم',
  unmute: 'إلغاء الكتم',
  pause: 'إيقاف مؤقت',
  skipBack: 'رجوع ١٠ ثوانٍ',
  skipForward: 'تقديم ١٠ ثوانٍ',
  preparing: 'جارٍ تجهيز البث…',
  preparingHint: 'هذا الملف يحتاج إلى تحويل ليعمل في المتصفح. قد يستغرق البدء الأول بعض الوقت.',
  buffering: 'جارٍ التحميل…',
  playbackError: 'فشل التشغيل',
  playbackErrorHint: 'تعذّر تشغيل الفيديو. يمكنك المحاولة مرة أخرى.',
  mediaNotReady: 'لم يكتمل فحص الحلقة بعد. أعد فحص المكتبة ثم حاول مجددًا.',
  mediaToolsMissing: 'تعذّر فحص الحلقة لأن ffprobe غير متاح. ثبّت FFmpeg ثم أعد فحص المكتبة.',
  mediaProbeFailed: 'تعذّر فحص الحلقة. راجع تحذيرات فحص المكتبة وتأكد من سلامة ملف الفيديو.',
  ffmpegMissing: 'برنامج ffmpeg غير متاح. ثبّته أو اضبط FFMPEG_PATH ثم أعد تشغيل الخادم.',
  ffmpegFailed: 'تعذّر تجهيز البث عبر ffmpeg. تحقق من ترميز الفيديو وتحذيرات الخادم.',
  
  // External Playback
  loadingVideo: 'جارٍ تحميل الفيديو...',
  tryAlternative: 'جرب بديل',
  switching: 'التبديل إلى',
  fallbackPreparing: 'جاري تجهيز مصدر بديل...',
  fallbackRecovered: 'تم استئناف التشغيل',
  fallbackFailed: 'تعذر تشغيل هذا المحتوى حاليًا',
  goBack: 'رجوع',
  externalPlayer: 'مشغل خارجي',
  selectingSource: 'جارٍ اختيار أفضل مصدر...',
  sourceFailed: 'المصدر غير متاح، جارٍ المحاولة التالية...',
  noSourcesAvailable: 'لا توجد مصادر قابلة للتشغيل',
  provider: 'المزود',
  
  // Global Homepage
  trendingMoviesToday: 'الأفلام الرائجة اليوم',
  trendingTvToday: 'المسلسلات الرائجة اليوم',
  trendingThisWeek: 'الأكثر رواجًا هذا الأسبوع',
  popularMovies: 'الأفلام الشائعة',
  popularTvShows: 'المسلسلات الشائعة',
  latestReleases: 'أحدث الإصدارات',
  topRated: 'الأعلى تقييمًا',
  nowPlaying: 'يُعرض الآن',
  upcomingReleases: 'قريبًا',
  onTheAir: 'على الهواء',
  airingToday: 'يُبث اليوم',
  viewDetails: 'عرض التفاصيل',
  exploreGlobal: 'استكشف الكتالوج العالمي',
  watchNow: 'شاهد الآن',
  
  // TMDB Exploration
  exploreOnly: 'للاستكشاف فقط',
  viewOnTmdb: 'اعرض على TMDB',
  aboutThisTitle: 'عن هذا العنوان',
  tmdbExplainPlayback: 'هذا العنوان متاح في الكتالوج العالمي للاستكشاف والاطلاع.',
  tmdbExplainSources: 'سيتم تفعيل التشغيل بمجرد إضافة مصادر بث معتمدة.',
  seasons: 'المواسم',
  loading: 'جارٍ التحميل...',
  search: 'بحث',
  searchPlaceholder: 'ابحث عن أفلام ومسلسلات...',
  searchResults: 'نتائج',
  results: 'نتائج',
  watchTrailer: 'مشاهدة الإعلان',
  moveToExit: 'حرّك الماوس للخروج',
  releaseDate: 'تاريخ الإصدار',
  duration: 'المدة',
  genres: 'التصنيفات',
  rating: 'التقييم',
  recommended: 'قد يعجبك أيضًا',
  cast: 'طاقم العمل',
  director: 'المخرج',
  production: 'الإنتاج',
  originalLanguage: 'اللغة الأصلية',
  budget: 'الميزانية',
  revenue: 'الإيرادات',
  viewAll: 'عرض الكل',
  filterAll: 'الكل',
  filterMovies: 'أفلام',
  filterSeries: 'مسلسلات',
  filterTrending: 'الرائج',
  noCategoryContent: 'لا توجد أعمال في هذا التصنيف حالياً',
  
  retry: 'حاول مجددًا',
  loadError: 'تعذّر تحميل الصفحة',
  loadErrorHint: 'تأكد من أن الخادم يعمل ثم أعد المحاولة.',
  notFound: 'غير موجود',
  notFoundHint: 'هذا العنوان لم يعد في المكتبة.',
  emptyTitle: 'المكتبة فارغة',
  emptyHint: 'ضع ملفات الفيديو في مجلد الوسائط ثم افحص المكتبة.',
  scanning: 'جارٍ فحص المكتبة…',
  unplayable: 'غير جاهز',
  language: 'English',
  synopsis: 'قصة العمل',
  noSynopsis: 'لا يتوفر ملخص لقصة هذا العمل حاليًا.',
  titleStatus: 'الحالة',
  titleRuntime: 'المدة',
  minutesUnit: 'دقيقة',
  hostOnly: 'المضيف فقط يتحكم بالتشغيل',
  guest: 'ضيف',
  watchingNow: '{n} يشاهدون',
  people: 'الأشخاص',
  chat: 'الدردشة',
  typeMessage: 'اكتب شيئًا…',
  send: 'إرسال',
  noMessages: 'لا توجد رسائل بعد. قل مرحبًا!',
  reactions: 'التفاعلات',
  requestControl: 'طلب التحكم',
  requested: 'تم الطلب…',
  approve: 'موافقة',
  deny: 'رفض',
  makeHost: 'اجعله المضيف',
  grant: 'منح التحكم',
  revoke: 'سحب التحكم',
  hostBadge: 'المضيف',
  controllerBadge: 'يتحكم',
  youBadge: 'أنت',
  controlMode: 'من يتحكم بالتشغيل',
  modeHost: 'المضيف فقط',
  modeSelected: 'المضيف + المختارون',
  modeEveryone: 'الجميع',
  waitingFor: 'بانتظار {names}…',
  joinPlayback: 'اضغط للانضمام إلى التشغيل',
  nowWatching: 'يُعرض الآن: {title}',
  rejoin: 'انضم',
  onlyHost: 'المضيف فقط (أو من يختاره) يتحكم بالتشغيل',
  requestsControl: '{name} يطلب التحكم بالتشغيل',
  connecting: 'جارٍ الاتصال بالغرفة…',
  connectionLost: 'انقطع الاتصال — جارٍ إعادة الاتصال…',
  roomError: 'تعذّر الانضمام إلى الغرفة',
  inRoom: 'في غرفة',
  controlGranted: 'يمكنك الآن التحكم بالتشغيل',
  controlRevoked: 'لم يعد بإمكانك التحكم بالتشغيل',
  waitingRoom: 'بانتظار الغرفة…',
  
  // Streaming Providers Dashboard
  providersTitle: 'مزودات البث الخارجي',
  providersSubtitle: 'إدارة وتشغيل وإيقاف واختبار مصادر البث ومراقبة كفاءتها تلقائيًا',
  providersNav: 'مزودات البث',
  providerActive: 'مُفعّل',
  providerDisabled: 'مُعطّل',
  providerCooldown: 'في فترة تهدئة',
  providerUnsupported: 'غير مدعوم',
  toggleOn: 'تشغيل',
  toggleOff: 'إيقاف',
  priority: 'الأولوية',
  healthScore: 'معدل الكفاءة',
  successRate: 'نسبة النجاح',
  totalRequests: 'إجمالي الطلبات',
  testProvider: 'اختبار الجلب',
  testing: 'جارٍ الاختبار…',
  testSuccess: 'تم جلب المصدر بنجاح خلال {ms} ملي ثانية',
  testFailed: 'تعذر جلب المصدر: {error}',
  previewEmbed: 'معاينة البث',
  closePreview: 'إغلاق المعاينة',
  resetCooldowns: 'إعادة ضبط فترات التهدئة',
  resetSuccess: 'تمت إعادة ضبط فترات التهدئة وسجلات الأخطاء بنجاح',
  totalProviders: 'إجمالي المزودات',
  activeProviders: 'المزودات النشطة',
  noProvidersFound: 'لا توجد مزودات مسجلة',
  autoFailoverNotice: 'ينتقل النظام تلقائيًا وبسلاسة إلى المزود التالي ذي الأولوية في حال تعثر المزود الأول.',
  
  // Watch Party / Rooms
  createWatchParty: 'إنشاء حفلة مشاهدة',
  roomCreated: 'تم إنشاء الغرفة!',
  publicRoom: 'غرفة عامة',
  publicRoomDesc: 'الأصدقاء يمكنهم اكتشاف هذه الغرفة',
  inviteCode: 'كود الدعوة',
  shareLink: 'شارك هذا الرابط مع الأصدقاء',
  copy: 'نسخ',
  done: 'تم',
  createRoom: 'إنشاء غرفة',
  joinRoom: 'انضم للغرفة',
  leaveRoom: 'غادر الغرفة',
  closeRoom: 'إغلاق الغرفة',
  inviteExpired: 'انتهت صلاحية هذه الدعوة',
  inviteNotFound: 'الدعوة غير موجودة',
  watchParty: 'حفلة مشاهدة',
  host: 'المضيف',
  transferHost: 'نقل الاستضافة',
  kickUser: 'طرد',
  discoverRooms: 'اكتشف الغرف',
  activeRooms: 'الغرف النشطة',
  noActiveRooms: 'لا توجد غرف نشطة الآن',
  createWatchPartyHint: 'ابدأ حفلة مشاهدة لدعوة الأصدقاء',
  loginRequired: 'يرجى تسجيل الدخول',
  login: 'تسجيل الدخول',
  pleaseLoginToDiscoverRooms: 'يرجى تسجيل الدخول عبر Discord لاكتشاف الغرف',
  pleaseLoginToCreateRoom: 'يرجى تسجيل الدخول عبر Discord لإنشاء حفلة مشاهدة',
  showChat: 'إظهار الدردشة',
  youAreHost: 'أنت المضيف',
  hostControlsPlayback: 'المضيف يتحكم في التشغيل',
  hostOnlyControls: 'المضيف فقط يتحكم في التشغيل',
  watching: 'يشاهدون',
  copied: 'تم النسخ!',
  shareDiscord: 'نسخ دعوة ديسكورد',
  copiedDiscord: 'تم نسخ رسالة الدعوة لديسكورد!',
  startWatching: 'بدء المشاهدة الآن',
  inviteFriends: 'دعوة الأصدقاء',
  enterInviteCode: 'أدخل كود الدعوة',
  join: 'انضمام',
  roomLink: 'رابط الغرفة',
  copiedRoomLink: 'تم نسخ رابط الغرفة للحافظة!',
  waitingRoomTitle: 'صالة انتظار المشاهدة الجماعية',
  waitingForHost: 'بانتظار المضيف لبدء العرض…',
  startWatchingForEveryone: 'ابدأ العرض للجميع',
  hostControlOnly: 'المضيف فقط',
  everyoneCanControl: 'الجميع يتحكم',
  watchersInLobby: 'المتواجدون في الصالة ({n})',
  saySomethingInLobby: 'اكتب رسالة في صالة الانتظار…',
  hostPlaybackLocked: 'التحكم في التشغيل محجوز للمضيف',
  roomLive: 'حفلة مباشرة',
  popcornReady: 'جهّز الفشار، سيبدأ العرض قريباً!',
  partyLobbySub: 'اتفضلوا. العرض يبدأ لما المضيف يدوس تشغيل.',
  startTheParty: 'ابدأ الحفلة',
  waitingForHostName: 'بانتظار {name} لبدء الحفلة…',
  inviteHint: 'ابعت الرابط ده. أصدقاؤك هيدخلوا نفس الغرفة.',
  screenShareFallback: 'استخدم مشاركة الشاشة بدلاً من ذلك',
  roomErrorHint: 'تعذّر الوصول إلى الغرفة. راجع اتصالك ثم حاول مرة أخرى.',
  roomClosed: 'أنهى المضيف هذه الغرفة.',
  readyToWatch: 'جاهز لما تبدؤوا',
  you: 'أنت',
  designatedHost: 'المضيف المحدد',
  copyInviteCode: 'نسخ الكود',
  lobbyChat: 'شات الصالة',
  joiningStream: 'جارٍ الانضمام للعرض…',
  hostCommandCenter: 'لوحة تحكم المضيف',
  hostControlsOnlyNotice: 'فقط المضيف يمكنه التحكم في تشغيل وتخطي الفيلم.',
  skipBack10: '10- ث',
  skipFwd10: '10+ ث',
  skipRecap: 'تخطي الملخص',
  skipCredits: 'تخطي النهاية',
  seek: 'شريط التقدم',
  liveChat: 'الشات المباشر',
  theatreScreen: 'شاشة السينما',
  
  // Host Control Panel
  currentTime: 'الوقت الحالي',
  status: 'الحالة',
  playing: 'يتم التشغيل',
  paused: 'متوقف مؤقتاً',
  hostControlMode: 'وضع تحكم المضيف',
  hostControlDescription: 'أنت تتحكم في التشغيل من هنا. الفيديو يعمل في نافذة منبثقة ويُبث لجميع المشاهدين.',
  viewers: 'المشاهدون',
  streamingActive: 'البث نشط',

  // Native Stream Loading
  nativeStreamLoading: 'جاري استخراج البث المباشر وتخطي الإعلانات...',
  nativeStreamLoadingHint: 'جاري استخراج أعلى جودة بدون إعلانات من السيرفر...',
  skipIntro: 'تخطي شارة البداية',
  skipOutro: 'تخطي شارة النهاية',
  nativeStreamActive: 'بث محلي متزامن',
  nativeStreamFallback: 'جاري التحويل للمشغل الاحتياطي...',
  startAutoStreamNative: 'بدء البث التلقائي (المشغل الأصلي)',
  startScreenShareManual: 'بث شاشة المضيف (يدوي)',
  screenShareDesc: 'بث شاشة المضيف يدوياً عبر النافذة المنبثقة',
  resolvingStream: 'جاري استخراج وتجهيز البث الأصلي…',
  streamReadyStarting: '✓ البث جاهز! بدء المشاهدة بالمشغل الأصلي…',
  streamShareFailed: 'فشل بدء بث الشاشة',
  viewer: 'مشاهد',
  
  // Discord Activity
  discordActivity: 'نشاط ديسكورد',
  discordActivityHint: 'مشاهدة جماعية متزامنة مباشرة في قنوات ديسكورد الصوتية',
  streamInVoice: 'تشغيل في القناة الصوتية',
  voiceConnected: 'متصل بغرفة الصوت',
  voicePartyReady: 'مشاهدة ديسكورد جاهزة',
  inviteVoiceFriends: 'نسخ رابط الدعوة',
  discordNowPlaying: 'يعرض الآن في القناة الصوتية',
  discordBrowseMedia: 'تصفح العروض',
  discordRoomMembers: 'أعضاء الصوت',
  with: 'مع',
  friend: 'صديق',
  friends: 'أصدقاء',
  watchingAlone: 'تشاهد بمفردك',
  noVoiceRoomSelected: 'لا يوجد محتوى قيد التشغيل',
  searchShowsOrMovies: 'ابحث عن مسلسلات أو أفلام...',

  videoInPopupWindow: 'الفيديو في نافذة منبثقة',
};

const dicts: Record<Lang, Dict> = { en, ar };
const KEY = 'umbra:lang';
const AUTO_KEY = 'umbra:lang:auto';

function storage(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? localStorage : sessionStorage;
  } catch {
    return null;
  }
}

function readLang(kind: 'local' | 'session', key: string): Lang | null {
  try {
    const value = storage(kind)?.getItem(key);
    return isLang(value) ? value : null;
  } catch {
    return null;
  }
}

function writeStorage(kind: 'local' | 'session', key: string, value: string | null) {
  try {
    const target = storage(kind);
    if (value === null) target?.removeItem(key);
    else target?.setItem(key, value);
  } catch {
    /* storage blocked */
  }
}

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && LANGUAGES.some((language) => language.code === value);
}

function browserLang(): Lang {
  if (typeof navigator === 'undefined') return DEFAULT_LANG;
  const candidates = [navigator.language, ...(navigator.languages ?? [])];
  for (const candidate of candidates) {
    const tag = String(candidate ?? '').toLowerCase();
    for (const language of LANGUAGES) {
      if (tag === language.code || tag.startsWith(`${language.code}-`)) return language.code;
    }
  }
  return DEFAULT_LANG;
}

function initialLang(): Lang {
  return readLang('local', KEY) ?? readLang('session', AUTO_KEY) ?? browserLang();
}

/**
 * First visit only: ask the server for the visitor's country and use the
 * language mapped to it. A saved choice always wins and this result is only
 * kept for the current browser session, so explicit settings are never
 * overwritten.
 */
let localeRequest: Promise<Lang | null> | null = null;

function detectLanguage(): Promise<Lang | null> {
  if (!localeRequest) localeRequest = detectLanguageOnce();
  return localeRequest;
}

async function detectLanguageOnce(): Promise<Lang | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(`${getApiBaseUrl()}/api/locale`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      credentials: 'omit',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { country?: string | null; language?: string };
    if (!data.country) return null;
    return isLang(data.language) ? data.language : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface I18n {
  lang: Lang;
  dir: 'ltr' | 'rtl';
  t: (key: keyof Dict, vars?: Record<string, string | number>) => string;
  num: (n: number) => string;
  setLang: (l: Lang) => void;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const activeLanguage = LANGUAGES.find((language) => language.code === lang) ?? LANGUAGES[0];
  const dir = activeLanguage.dir;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  useEffect(() => {
    if (readLang('local', KEY) || readLang('session', AUTO_KEY)) return;
    let alive = true;
    void detectLanguage().then((detected) => {
      if (!alive || !detected || readLang('local', KEY)) return;
      writeStorage('session', AUTO_KEY, detected);
      setLangState(detected);
    });
    return () => { alive = false; };
  }, []);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    writeStorage('local', KEY, l);
    writeStorage('session', AUTO_KEY, null);
    void nativeStorage.set(KEY, l);
  }, []);

  const value = useMemo<I18n>(() => {
    const nf = new Intl.NumberFormat(activeLanguage.numberLocale);
    return {
      lang,
      dir,
      num: (n) => nf.format(n),
      t: (key, vars) => {
        let s = dicts[lang][key];
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, typeof v === 'number' ? nf.format(v) : v);
        return s;
      },
      setLang,
    };
  }, [lang, dir, activeLanguage, setLang]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('I18nProvider missing');
  return v;
}
