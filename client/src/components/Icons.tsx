import type { SVGProps as P } from 'react';

const base = (p: P<SVGSVGElement>): P<SVGSVGElement> => ({ width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, ...p });

export const Play = (p: P<SVGSVGElement>) => <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}><path d="M7 4.6v14.8a1 1 0 0 0 1.5.86l12-7.4a1 1 0 0 0 0-1.72l-12-7.4A1 1 0 0 0 7 4.6z" /></svg>;
export const Pause = (p: P<SVGSVGElement>) => <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}><rect x="5.5" y="4" width="4.5" height="16" rx="1.2" /><rect x="14" y="4" width="4.5" height="16" rx="1.2" /></svg>;
export const Info = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.6v.1" /></svg>;
export const ChevronRight = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m9 5 7 7-7 7" /></svg>;
export const ChevronLeft = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m15 5-7 7 7 7" /></svg>;
export const ChevronDown = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m5 9 7 7 7-7" /></svg>;
export const Star = (p: P<SVGSVGElement>) => <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}><path d="m12 2 3 7h7l-5.5 4.5L19 21l-7-5-7 5 2.5-7.5L2 9h7z" /></svg>;
export const ArrowLeft = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M5 12h14M5 12l6-6M5 12l6 6" /></svg>;
export const Users = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></svg>;
export const Globe = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10zM2 12h20" /></svg>;
export const Volume = ({ level = 2, ...p }: P<SVGSVGElement> & { level?: 0 | 1 | 2 }) => <svg {...base(p)}><path d="M11 5 6 9H2v6h4l5 4z" />{level > 0 && <path d="M15.5 8.5a5 5 0 0 1 0 7" />}{level > 1 && <path d="M18 5.5a9 9 0 0 1 0 13" />}</svg>;
export const Fullscreen = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>;
export const ExitFullscreen = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" /></svg>;
export const Subtitles = (p: P<SVGSVGElement>) => <svg {...base(p)}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M6 11h4M14 11h4M6 15h8" /></svg>;
export const AudioTracks = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M9 18V5l12-2v13M9 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" /></svg>;
export const Sliders = (p: P<SVGSVGElement>) => <svg {...base(p)}><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" /></svg>;
export const Gauge = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z" /><path d="m9.17 14.83 5.66-5.66" /><circle cx="12" cy="12" r="9" /></svg>;
export const Next = (p: P<SVGSVGElement>) => <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}><path d="M5 4v16l11-8z" /><path d="M19 5v14" /></svg>;
export const Skip = ({ dir, ...p }: P<SVGSVGElement> & { dir: 'fwd' | 'back' }) => <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}>{dir === 'fwd' ? <><path d="m2 5 10 7-10 7z" /><path d="m13 5 10 7-10 7z" /></> : <><path d="m22 5-10 7 10 7z" /><path d="m11 5L1 12l10 7z" /></>}</svg>;
export const Spinner = (p: P<SVGSVGElement>) => <svg {...base({ ...p, strokeWidth: 2 })} className={`animate-spin ${p.className ?? ''}`}><path d="M21 12a9 9 0 1 1-6.2-8.5" /></svg>;
export const Check = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M20 6 9 17l-5-5" /></svg>;
export const X = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M18 6 6 18M6 6l12 12" /></svg>;
export const Plus = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>;
export const Minus = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M5 12h14" /></svg>;
export const Heart = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7z" /></svg>;
export const ChatBubble = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>;
export const Send = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m22 2-7 20-4-9-9-4z" /><path d="m2 2 20 20" /></svg>;
export const Smile = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg>;
export const Crown = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m2 8 4 8h12l4-8-5.5 4L12 7 7.5 12z" /></svg>;
export const Hand = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M8 18a6 6 0 0 0 9 5.2 2 2 0 0 0 1-1.7V11a2 2 0 0 0-2-2 2 2 0 0 0-2-2M4 15v3a6 6 0 0 0 6 6" /></svg>;
export const Ban = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><path d="m4.9 4.9 14.2 14.2" /></svg>;
export const Chat = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>;
export const MessageCircle = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><path d="M9 9h.01M15 9h.01" /></svg>;
export const Film = (p: P<SVGSVGElement>) => <svg {...base(p)}><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" /><path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 7h5M17 17h5" /></svg>;
export const Trash2 = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" /></svg>;
export const StopCircle = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" /></svg>;
export const Close = X;
export const Lock = (p: P<SVGSVGElement>) => <svg {...base(p)}><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;
export const Copy = (p: P<SVGSVGElement>) => <svg {...base(p)}><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
export const ExternalLink = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="m15 3 6 0 0 6" /><path d="m10 14 11-11" /></svg>;
export const Sigil = (p: P<SVGSVGElement>) => (
  <svg {...base({ ...p, strokeWidth: 2, viewBox: '0 0 32 32' })}>
    <circle cx="16" cy="16" r="14" strokeWidth="1.5" />
    <path d="M16 4 L28 16 L16 28 L4 16 Z" fill="none" strokeWidth="1.5" />
    <circle cx="16" cy="16" r="3" fill="currentColor" stroke="none" />
  </svg>
);
export const Clock = (p: P<SVGSVGElement>) => <svg {...base(p)}><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>;
export const TrendingUp = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="m23 6-9.5 9.5-5-5L1 18" /><path d="M17 6h6v6" /></svg>;
export const Activity = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>;
export const BarChart = (p: P<SVGSVGElement>) => <svg {...base(p)}><path d="M12 20V10M18 20V4M6 20v-4" /></svg>;
export const Zap = (p: P<SVGSVGElement>) => <svg {...base(p)}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" fill="currentColor" /></svg>;
export const Tv = (p: P<SVGSVGElement>) => <svg {...base(p)}><rect x="2" y="7" width="20" height="15" rx="2" ry="2" /><polyline points="17 2 12 7 7 2" /></svg>;
export const Menu = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);
export const Search = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </svg>
);
export const Discord = (p: P<SVGSVGElement>) => (
  <svg {...base({ ...p, fill: 'currentColor', stroke: 'none' })}>
    <path d="M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 0 0-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 0 0-4.8 0c-.14-.34-.35-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.01.06.02.09.01 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02zM8.52 14.91c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.84 2.12-1.89 2.12zm6.97 0c-1.03 0-1.89-.95-1.89-2.12s.84-2.12 1.89-2.12c1.06 0 1.9.96 1.89 2.12 0 1.17-.83 2.12-1.89 2.12z" />
  </svg>
);

export const Trophy = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.45 1-1 1H8v4h8v-4h-1c-.55 0-1-.45-1-1v-2.34" />
    <path d="M6 4h12a2 2 0 0 1 2 2v3a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6V6a2 2 0 0 1 2-2z" />
  </svg>
);

export const Calendar = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

export const Radio = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="2" />
    <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14" />
  </svg>
);

export const ShieldCheck = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

export const Pip = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <rect x="12" y="10" width="8" height="7" rx="1" fill="currentColor" fillOpacity={0.3} />
  </svg>
);

export const Home = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <polyline points="9 22 9 12 15 12 15 22" />
  </svg>
);

export const Download = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

export const Sparkles = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="m12 3-1.6 4.4L6 9l4.4 1.6L12 15l1.6-4.4L18 9l-4.4-1.6Z" />
    <path d="M5 17l-.8 2.2L2 20l2.2.8L5 23l.8-2.2L8 20l-2.2-.8Z" />
    <path d="M19 14l-.6 1.6-1.6.6 1.6.6.6 1.6.6-1.6 1.6-.6-1.6-.6Z" />
  </svg>
);

export const RefreshCw = (p: P<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
    <path d="M16 16h5v5" />
  </svg>
);
