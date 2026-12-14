/**
 * Global Search Bar
 *
 * Searches the unified discovery endpoint (local library + TMDB relevance),
 * with debouncing, keyboard navigation, empty/error states and ARIA combobox
 * semantics.
 */

import { useState, useEffect, useRef } from 'react';
import { api, u } from '../api';
import type { GlobalTitleCard } from '../api-types';
import { useI18n } from '../i18n';
import { go } from '../router';
import { Search, Spinner, Star, X } from './Icons';

type SearchStatus = 'idle' | 'loading' | 'ready' | 'error';

interface SearchBarProps {
  autoFocus?: boolean;
  onClose?: () => void;
  className?: string;
}

const MAX_RESULTS = 10;

export function SearchBar({ autoFocus = false, onClose, className = '' }: SearchBarProps) {
  const { t, lang } = useI18n();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GlobalTitleCard[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [showResults, setShowResults] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [activeQuery, setActiveQuery] = useState('');
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const isOpen = showResults && status !== 'idle';

  // Auto focus if requested
  useEffect(() => {
    if (autoFocus) {
      inputRef.current?.focus();
    }
  }, [autoFocus]);

  // Global '/' shortcut to focus search
  useEffect(() => {
    const handleGlobalKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) {
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleGlobalKey);
    return () => document.removeEventListener('keydown', handleGlobalKey);
  }, []);

  // Click outside to close results
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowResults(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Scroll active item into view during keyboard navigation
  useEffect(() => {
    if (selectedIndex >= 0 && itemRefs.current[selectedIndex]) {
      itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedIndex]);

  // Debounced search with cancellation so stale responses cannot win
  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    abortRef.current?.abort();

    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setShowResults(false);
      setSelectedIndex(-1);
      setStatus('idle');
      setActiveQuery('');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setStatus('loading');
    setShowResults(true);
    setSelectedIndex(-1);
    setActiveQuery(q);

    debounceTimer.current = setTimeout(() => {
      void runSearch(q, controller);
    }, 260);

    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, lang]);

  async function runSearch(searchQuery: string, controller: AbortController) {
    try {
      const data = await api.search(searchQuery, lang, 1, controller.signal);
      if (controller.signal.aborted) return;

      // Local matches first (instantly playable), then TMDB relevance order.
      const seen = new Set<string>();
      const merged = [...data.local, ...data.global].filter((card) => {
        const key = card.localId ? `local:${card.localId}` : `${card.kind}:${card.tmdbId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      setResults(merged.slice(0, MAX_RESULTS));
      setStatus('ready');
      setShowResults(true);
      setSelectedIndex(-1);

      if (searchQuery.length >= 2) {
        fetch(u('/api/telemetry/search'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: searchQuery, resultsCount: data.totalResults }),
        }).catch(() => {});
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Search failed:', err);
      setResults([]);
      setStatus('error');
      setShowResults(true);
    }
  }

  function retry() {
    if (activeQuery.length < 2) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus('loading');
    void runSearch(activeQuery, controller);
  }

  function handleResultClick(card: GlobalTitleCard) {
    if (card.localId) {
      go.title(card.localId);
    } else {
      go.globalTitle(card.kind, card.tmdbId);
    }
    setShowResults(false);
    setQuery('');
    onClose?.();
  }

  function clearSearch() {
    abortRef.current?.abort();
    setQuery('');
    setResults([]);
    setShowResults(false);
    setSelectedIndex(-1);
    setStatus('idle');
    setActiveQuery('');
    inputRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen) {
      if (e.key === 'Escape') {
        inputRef.current?.blur();
        onClose?.();
      }
      return;
    }

    if (status === 'ready' && results.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev < results.length - 1 ? prev + 1 : 0));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : results.length - 1));
        return;
      }
      if (e.key === 'Enter' && selectedIndex >= 0 && results[selectedIndex]) {
        e.preventDefault();
        handleResultClick(results[selectedIndex]);
        return;
      }
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setShowResults(false);
      inputRef.current?.blur();
      onClose?.();
    }
  }

  const hasListbox = status === 'ready' && results.length > 0;

  return (
    <div ref={searchRef} className={`relative w-full ${className}`} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <div className="relative group">
        <div className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 flex items-center text-dust/60 transition-colors group-focus-within:text-gilt">
          <Search className="size-4" aria-hidden="true" />
        </div>

        <input
          ref={inputRef}
          type="text"
          inputMode="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (query.trim().length >= 2 && status !== 'idle') setShowResults(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('searchPlaceholder')}
          aria-label={t('search')}
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={hasListbox ? 'global-search-listbox' : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            hasListbox && selectedIndex >= 0 ? `global-search-option-${selectedIndex}` : undefined
          }
          className="w-full h-11 sm:h-10 ps-10 pe-16 bg-ink/65 backdrop-blur-md border border-white/15 rounded-full text-xs sm:text-sm text-bone placeholder:text-dust/85 transition-all duration-200 focus:outline-none focus:border-gilt focus:bg-ink/85 hover:border-white/25"
          autoComplete="off"
          spellCheck={false}
        />

        <div className="absolute end-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
          {status === 'loading' && <Spinner className="size-4 text-gilt" aria-hidden="true" />}
          {query && status !== 'loading' && (
            <button
              type="button"
              onClick={clearSearch}
              className="flex min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px] items-center justify-center rounded-full text-dust hover:text-bone hover:bg-white/10 transition-colors"
              aria-label={lang === 'ar' ? 'مسح البحث' : 'Clear search'}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
          {!query && (
            <kbd className="pointer-events-none hidden md:inline-flex items-center px-1.5 py-0.5 me-1 text-[10px] font-mono font-medium text-dust bg-white/[0.06] border border-white/15 rounded">
              /
            </kbd>
          )}
        </div>
      </div>

      {/* Results Dropdown */}
      {isOpen && (
        <div className="animate-popover-in origin-top absolute top-full mt-2 w-full bg-coal/98 backdrop-blur-2xl border border-gilt/20 rounded-2xl shadow-[0_16px_40px_rgba(0,0,0,0.9),0_0_24px_rgba(212,175,106,0.12)] overflow-hidden z-50">
          {status === 'loading' && (
            <div className="flex items-center gap-3 px-4 py-6 text-sm text-dust" role="status" aria-live="polite">
              <Spinner className="size-4 text-gilt" aria-hidden="true" />
              <span>{lang === 'ar' ? 'جارٍ البحث…' : 'Searching…'}</span>
            </div>
          )}

          {status === 'error' && (
            <div className="px-4 py-5" role="alert">
              <p className="text-sm font-semibold text-bone">
                {lang === 'ar' ? 'البحث غير متاح حاليًا.' : 'Search is unavailable right now.'}
              </p>
              <p className="mt-1 text-xs text-dust/80">
                {lang === 'ar'
                  ? 'تحقق من اتصالك ثم حاول مرة أخرى.'
                  : 'Check your connection, then try again.'}
              </p>
              <button
                type="button"
                onClick={retry}
                className="mt-3 rounded-lg border border-gilt/35 bg-gilt/10 px-4 py-2 text-xs font-semibold text-gilt transition-colors hover:bg-gilt/20"
              >
                {lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          )}

          {status === 'ready' && results.length === 0 && (
            <div className="px-4 py-5" role="status" aria-live="polite">
              <p className="text-sm font-semibold text-bone">
                {lang === 'ar' ? `لا توجد نتائج لـ «${activeQuery}»` : `No results for “${activeQuery}”`}
              </p>
              <p className="mt-1 text-xs text-dust/80">
                {lang === 'ar'
                  ? 'جرّب عنوانًا آخر أو تحقق من الإملاء.'
                  : 'Try a different title or check the spelling.'}
              </p>
            </div>
          )}

          {hasListbox && (
            <div id="global-search-listbox" role="listbox" aria-label={t('searchResults')}>
              <div className="max-h-[min(60vh,420px)] overflow-y-auto scrollbar-thin divide-y divide-white/[0.03]">
                {results.map((card, idx) => (
                  <SearchResultItem
                    key={card.localId ?? `${card.kind}-${card.tmdbId}`}
                    card={card}
                    index={idx}
                    selected={idx === selectedIndex}
                    itemRef={(el) => (itemRefs.current[idx] = el)}
                    onClick={() => handleResultClick(card)}
                  />
                ))}
              </div>

              <div className="px-4 py-2 bg-gilt/[0.03] text-xs text-dust/70 flex items-center justify-between font-mono" role="status">
                <span>{results.length} {t('searchResults')}</span>
                <span className="hidden sm:inline text-[11px] text-dust/50">
                  {lang === 'ar' ? 'استخدم الأسهم للتنقل و Enter للاختيار' : 'Use ↑↓ to navigate, Enter to select'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function SearchResultItem({
  card,
  index,
  selected,
  itemRef,
  onClick,
}: {
  card: GlobalTitleCard;
  index: number;
  selected: boolean;
  itemRef?: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
}) {
  const { lang } = useI18n();
  const [posterFailed, setPosterFailed] = useState(false);
  const title = card.title;
  const year = card.year;
  const posterUrl = card.posterUrl ? u(card.posterUrl) : null;
  const showPoster = !!posterUrl && !posterFailed;
  const isTv = card.kind === 'series';
  const mediaType = isTv ? (lang === 'ar' ? 'مسلسل' : 'TV') : (lang === 'ar' ? 'فيلم' : 'Movie');

  return (
    <button
      ref={itemRef}
      id={`global-search-option-${index}`}
      onClick={onClick}
      role="option"
      aria-selected={selected}
      className={`w-full flex items-start gap-3 p-2.5 sm:p-3 text-start transition-[background-color,transform] duration-150 ease-[var(--ease-out-expo)] group select-none animate-fade ${
        selected ? 'bg-gilt/15 text-bone' : 'hover:bg-white/[0.05] active:bg-gilt/10'
      }`}
      style={{ animationDelay: `${Math.min(index, 6) * 25}ms` }}
    >
      {/* Poster */}
      <div className="shrink-0 w-11 aspect-[2/3] bg-crypt rounded-lg overflow-hidden ring-1 ring-white/10 group-hover:ring-gilt/40 transition-[transform,box-shadow] duration-200">
        {showPoster ? (
          <img
            src={posterUrl}
            alt=""
            className="size-full object-cover transition-transform duration-300 ease-[var(--ease-out-expo)] group-hover:scale-105"
            loading="lazy"
            onError={() => setPosterFailed(true)}
          />
        ) : (
          <div className="size-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-blood/15 via-crypt to-ink px-1 text-center">
            <span className="text-[7px] font-bold uppercase tracking-wider text-gilt/70" aria-hidden="true">{mediaType}</span>
            <span className="line-clamp-2 text-[8px] font-semibold leading-tight text-dust/85">
              {title}
            </span>
          </div>
        )}
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <h4 className="font-semibold text-xs sm:text-sm text-bone group-hover:text-gilt transition-colors truncate leading-tight">
          {title}
        </h4>
        <div className="flex items-center gap-2 mt-1 text-[11px] text-dust flex-wrap">
          <span
            className={`px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider uppercase ${
              isTv
                ? 'bg-sky-500/15 border border-sky-500/25 text-sky-300'
                : 'bg-blood/15 border border-blood/25 text-blood-hot'
            }`}
          >
            {mediaType}
          </span>
          {card.availability === 'local' && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider uppercase bg-emerald-500/15 border border-emerald-500/25 text-emerald-300">
              {lang === 'ar' ? 'محلي' : 'Local'}
            </span>
          )}
          {year && <span className="font-mono text-dust/70">{year}</span>}
          {card.rating != null && card.rating > 0 && (
            <span className="flex items-center gap-1 text-gilt font-bold font-mono">
              <Star className="size-2.5 fill-gilt" aria-hidden="true" />
              <span>{card.rating.toFixed(1)}</span>
            </span>
          )}
        </div>
        {card.overview && (
          <p className="text-[11px] text-dust/60 line-clamp-1 mt-0.5 leading-relaxed">
            {card.overview}
          </p>
        )}
      </div>
    </button>
  );
}
