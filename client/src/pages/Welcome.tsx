import { useEffect, useState } from 'react';
import { u } from '../api';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n';
import { useAuth, type OAuthProviderId } from '../auth/AuthContext';
import { currentAuthReturn, hasRoomInvite } from '../auth/AuthContext';
import { loadLandingArtwork } from '../auth/artwork';
import { go } from '../router';
import { Avatar } from '../components/Avatar';
import { Sigil, Spinner, Users } from '../components/Icons';

function DiscordMark({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 71 55" fill="none" aria-hidden="true">
      <path
        d="M60.1 4.9A58.7 58.7 0 0 0 45.7.4a.2.2 0 0 0-.3.2c-.6 1.1-1.3 2.5-1.8 3.7a54.2 54.2 0 0 0-16.2 0C26.9 3 26.2 1.6 25.6.5a.2.2 0 0 0-.2-.1C20.3 1.3 15.4 2.8 10.9 4.9a.2.2 0 0 0-.1.1C1.6 18.7-.9 32.1.3 45.4l.1.1a59 59 0 0 0 17.7 9 .2.2 0 0 0 .3-.1c1.4-1.9 2.6-3.8 3.6-5.9a.2.2 0 0 0-.1-.3 39 39 0 0 1-5.6-2.7.2.2 0 0 1 0-.3l1.1-.9a.2.2 0 0 1 .2 0 42.2 42.2 0 0 0 35.8 0 .2.2 0 0 1 .3 0l1.1.9a.2.2 0 0 1 0 .3c-1.8 1-3.7 1.9-5.6 2.7a.2.2 0 0 0-.1.3c1 2.1 2.3 4 3.6 5.9a.2.2 0 0 0 .3.1 58.8 58.8 0 0 0 17.7-9l.1-.1c1.4-15.3-2.4-28.6-10.1-40.4a.2.2 0 0 0-.2-.1ZM23.7 37.3c-3.5 0-6.4-3.2-6.4-7.2s2.9-7.2 6.4-7.2c3.6 0 6.5 3.3 6.4 7.2 0 4-2.8 7.2-6.4 7.2Zm23.6 0c-3.5 0-6.4-3.2-6.4-7.2s2.8-7.2 6.4-7.2c3.6 0 6.5 3.3 6.4 7.2 0 4-2.8 7.2-6.4 7.2Z"
        fill="currentColor"
      />
    </svg>
  );
}

function GoogleMark({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.2-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3a12 12 0 0 1-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.2-.4-3.5z" />
    </svg>
  );
}

function ProviderButton({
  provider,
  onClick,
  busy,
  disabled,
  lang,
}: {
  provider: OAuthProviderId;
  onClick: () => void;
  busy: boolean;
  disabled: boolean;
  lang: 'en' | 'ar';
}) {
  const label =
    provider === 'discord'
      ? lang === 'ar' ? 'المتابعة عبر Discord' : 'Continue with Discord'
      : lang === 'ar' ? 'المتابعة عبر Google' : 'Continue with Google';

  const styles =
    provider === 'discord'
      ? 'bg-[#5865F2] text-white shadow-[0_6px_22px_rgba(88,101,242,0.35)] hover:bg-[#4b57e0] hover:shadow-[0_10px_28px_rgba(88,101,242,0.5)]'
      : 'bg-bone text-[#1c1917] shadow-[0_6px_22px_rgba(242,235,227,0.16)] hover:bg-white hover:shadow-[0_10px_28px_rgba(255,255,255,0.25)]';

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`btn-cinema flex h-12 w-full items-center justify-center gap-3 rounded-xl px-5 text-sm font-bold hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {busy ? <Spinner className="size-5" /> : provider === 'discord' ? <DiscordMark className="size-5" /> : <GoogleMark className="size-5" />}
      <span>{label}</span>
    </button>
  );
}

export function Welcome() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const art = useAsync((s) => loadLandingArtwork(lang), [lang]);
  const backdrops = art.data?.backdrops ?? [];
  const posters = art.data?.posters ?? [];
  const [slide, setSlide] = useState(0);
  const [busy, setBusy] = useState<OAuthProviderId | null>(null);
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  const invite = hasRoomInvite();

  const markFailed = (src: string) => {
    setFailedUrls((prev) => {
      if (prev.has(src)) return prev;
      const next = new Set(prev);
      next.add(src);
      return next;
    });
  };

  const validBackdrops = backdrops.filter((src) => !failedUrls.has(src));

  useEffect(() => {
    if (validBackdrops.length < 2) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => setSlide((s) => (s + 1) % validBackdrops.length), 8000);
    return () => window.clearInterval(id);
  }, [validBackdrops.length]);

  const anyProvider = auth.providers.discord || auth.providers.google;
  const providerNames = [
    auth.providers.discord ? 'Discord' : null,
    auth.providers.google ? 'Google' : null,
  ].filter(Boolean) as string[];

  const start = (provider: OAuthProviderId) => {
    setBusy(provider);
    void auth.login(provider, invite ? currentAuthReturn() : undefined);
    window.setTimeout(() => setBusy(null), 4000);
  };

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-ink text-bone">
      {/* Real library stills behind the text. The scrim only darkens the text side. */}
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        {validBackdrops.map((src, i) => {
          const active = i === slide % Math.max(1, validBackdrops.length);
          return (
            <img
              key={src}
              src={u(src)}
              alt=""
              onError={() => markFailed(src)}
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-[1600ms] ease-out ${
                active ? 'animate-ken-burns opacity-100' : 'opacity-0'
              }`}
            />
          );
        })}
        {validBackdrops.length === 0 && (
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_70%_30%,#2a0d14_0%,#120d0f_55%,#0a0708_100%)]" />
        )}
        <div className={`absolute inset-0 ${ar ? 'bg-gradient-to-l' : 'bg-gradient-to-r'} from-ink via-ink/70 to-ink/10`} />
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-ink to-transparent" />
      </div>

      <header className="relative z-20 mx-auto flex w-full max-w-7xl items-center gap-4 px-[var(--pad)] pt-6 sm:pt-8">
        <a href="#/" className="group flex shrink-0 items-center gap-2.5" aria-label="NexusNights">
          <Sigil className="size-7 text-blood-hot transition-transform duration-700 group-hover:rotate-180" />
          <span lang="en" dir="ltr" className="font-brand text-xl font-extrabold tracking-[0.04em] sm:text-2xl">
            <span className="text-blood-hot">NEXUS</span>
            <span className="text-gilt">NIGHTS</span>
          </span>
        </a>

        <div className="ms-auto flex items-center gap-2 sm:gap-3">
          {auth.account ? (
            <button
              type="button"
              onClick={() => go.profiles()}
              className="flex h-10 shrink-0 items-center whitespace-nowrap rounded-full bg-bone px-4 text-xs font-bold text-ink transition-colors hover:bg-white"
            >
              {ar ? 'الملفات' : 'Profiles'}
            </button>
          ) : (
            // The sign-in card is already on screen at lg and up.
            <button
              type="button"
              onClick={() => document.getElementById('enter')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
              className="flex h-10 shrink-0 items-center whitespace-nowrap rounded-full bg-bone px-4 text-xs font-bold text-ink transition-colors hover:bg-white lg:hidden"
            >
              {ar ? 'تسجيل الدخول' : 'Sign in'}
            </button>
          )}
        </div>
      </header>

      <main className="relative z-10 mx-auto grid w-full max-w-7xl flex-1 items-center gap-10 px-[var(--pad)] py-12 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-16">
        <div className="max-w-[42rem] animate-hero-reveal">
          <h1
            className={`font-display font-extrabold ${
              ar
                ? 'text-[clamp(1.8rem,8.5vw,2.1rem)] leading-[1.16] sm:text-[clamp(2.6rem,4.6vw,3.8rem)]'
                : 'text-[clamp(1.8rem,8.5vw,2.1rem)] leading-[1.04] tracking-[-0.03em] sm:text-[clamp(2.6rem,4.6vw,4rem)]'
            } text-white`}
          >
            <span className="block">{ar ? 'الليل طويل،' : 'The night is long.'}</span>{' '}
            <span className="block">{ar ? 'فلا تشاهده وحدك.' : 'Do not watch it alone.'}</span>
          </h1>

          <p className="mt-5 text-balance text-[1.0625rem] leading-[1.7] text-bone/90 sm:mt-6 sm:text-[1.1875rem]">
            {ar
              ? 'افتح غرفة واضغط تشغيل، فترى كل روحٍ فيها العرض معًا، في اللحظة ذاتها.'
              : 'Open a room and press play. Every soul inside watches as one.'}
          </p>

          <p className="mt-4 text-[0.8125rem] text-bone/60 sm:text-sm">
            {ar ? 'على المتصفح وأندرويد وويندوز والتلفزيون.' : 'On the web, Android, Windows and TV.'}
          </p>
        </div>

        {/* Sign-in panel */}
        <section
          id="enter"
          className="w-full scroll-mt-24 justify-self-end animate-modal-in [animation-delay:140ms] rounded-2xl border border-white/10 bg-coal/90 p-6 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.9)] backdrop-blur-xl sm:p-7"
        >
          {auth.account ? (
            <>
              <div className="flex items-center gap-3">
                {auth.profiles[0] ? (
                  <Avatar user={{ id: auth.profiles[0].id, name: auth.profiles[0].name, avatar: auth.profiles[0].avatar }} size={46} />
                ) : (
                  <span className="flex size-11 items-center justify-center rounded-full border border-gilt/30 bg-gilt/10 text-gilt">
                    <Sigil className="size-5" />
                  </span>
                )}
                <p className="min-w-0 truncate text-base font-semibold text-bone">{auth.account.displayName}</p>
              </div>

              <h2 className="mt-6 font-display text-2xl font-bold leading-[1.15] tracking-[-0.02em] text-white sm:text-[1.8rem]">
                {ar ? 'أهلًا بعودتك' : 'You have returned'}
              </h2>
              <p className="mt-2 text-[0.9375rem] leading-relaxed text-bone/80">
                {ar
                  ? `لديك ${auth.profiles.length} من ${auth.account.maxProfiles} ملفات.`
                  : `You have ${auth.profiles.length} of ${auth.account.maxProfiles} profiles.`}
              </p>

              <button
                type="button"
                onClick={() => go.profiles()}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-xl bg-blood px-5 text-sm font-bold text-white transition-colors hover:bg-blood-hot"
              >
                {ar ? 'اختيار ملف' : 'Choose a profile'}
              </button>

              <button
                type="button"
                onClick={() => void auth.logout()}
                className="mt-3 w-full py-2 text-center text-sm text-bone/80 underline-offset-4 hover:text-bone hover:underline"
              >
                {ar ? 'تسجيل الخروج' : 'Sign out'}
              </button>
            </>
          ) : (
            <>
              <h2 className="font-display text-2xl font-bold leading-[1.15] tracking-[-0.02em] text-white sm:text-[1.8rem]">
                {ar ? 'للنار مقعدٌ لك' : 'A seat by the fire'}
              </h2>
              {invite && (
                <div className="mt-4 flex items-start gap-3 rounded-xl border border-gilt/30 bg-gilt/10 px-3.5 py-3 text-start">
                  <Users className="mt-0.5 size-4 shrink-0 text-gilt" aria-hidden="true" />
                  <p className="text-[0.8125rem] leading-relaxed text-bone/90">
                    {ar
                      ? 'وصلتك دعوة لحفلة مشاهدة. سجّل الدخول وستدخل الغرفة نفسها مباشرة.'
                      : 'You are invited to a watch party. Sign in and we will take you straight back to the room.'}
                  </p>
                </div>
              )}
              {providerNames.length > 0 && (
                <p className="mt-2 text-[0.9375rem] leading-relaxed text-bone/80">
                  {ar
                    ? `سجّل الدخول عبر ${providerNames.join(' أو ')}.`
                    : `Sign in with ${providerNames.join(' or ')}.`}
                </p>
              )}

              <div className="mt-6 space-y-3">
                {auth.providers.discord && (
                  <ProviderButton provider="discord" lang={ar ? 'ar' : 'en'} busy={busy === 'discord'} disabled={!anyProvider} onClick={() => start('discord')} />
                )}
                {auth.providers.google && (
                  <ProviderButton provider="google" lang={ar ? 'ar' : 'en'} busy={busy === 'google'} disabled={!anyProvider} onClick={() => start('google')} />
                )}
                {!anyProvider && !auth.loading && (
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm leading-relaxed text-bone/80">
                    {ar
                      ? 'البوابة موصدة. تسجيل الدخول متوقف الآن، حاول بعد قليل.'
                      : 'The gate is shut. Sign-in is down right now, try again in a bit.'}
                  </div>
                )}
                {auth.loading && (
                  <div className="flex h-12 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-bone/80">
                    <Spinner className="size-5" />
                  </div>
                )}
              </div>

              {auth.error && (
                <p role="alert" className="mt-4 rounded-lg border border-blood/30 bg-blood/10 px-3 py-2.5 text-sm leading-relaxed text-blood-hot">
                  {auth.error}
                </p>
              )}

              <p className="mt-5 border-t border-white/[0.07] pt-4 text-[0.8125rem] leading-relaxed text-bone/65">
                {ar
                  ? 'نأخذ فقط ما يلزم لإنشاء حسابك، ولن ننشر شيئًا باسمك.'
                  : 'We take only what we need to make your account. We never post in your stead.'}
              </p>
            </>
          )}
        </section>
      </main>

      {posters.length > 0 && (
        <section className="relative z-10 mx-auto w-full max-w-7xl px-[var(--pad)] pb-8">
          <h2 className="mb-3 text-sm font-semibold text-bone/80 animate-rise [animation-delay:160ms]">{ar ? 'ما يخبئه الليل' : 'What the night holds'}</h2>
          <div className="flex justify-between gap-3 overflow-hidden pt-2">
            {posters.map((poster, i) => {
              const broken = failedUrls.has(poster.url);
              return (
                <figure
                  key={`${poster.url}-${poster.title}`}
                  className="group min-w-[5.5rem] max-w-[9rem] flex-1 basis-0 animate-rise"
                  style={{ animationDelay: `${180 + i * 35}ms` }}
                >
                  <div className="card-sheen aspect-[2/3] w-full overflow-hidden rounded-md bg-crypt ring-1 ring-white/10 transition-[transform,box-shadow,border-color] duration-300 ease-[var(--ease-out-expo)] group-hover:-translate-y-1.5 group-hover:ring-blood/50 group-hover:shadow-[0_14px_28px_-8px_rgba(0,0,0,0.9),0_0_16px_rgba(220,48,68,0.22)]">
                    {!broken ? (
                      <img
                        src={u(poster.url)}
                        alt={poster.title}
                        loading="lazy"
                        decoding="async"
                        onError={() => markFailed(poster.url)}
                        className="size-full object-cover transition-transform duration-500 ease-[var(--ease-out-expo)] group-hover:scale-[1.05]"
                      />
                    ) : (
                      <div className="flex size-full flex-col justify-between bg-gradient-to-br from-blood/25 via-crypt to-ink p-2.5">
                        <span className="text-[0.55rem] font-bold uppercase tracking-[0.2em] text-gilt/80">
                          {poster.kind === 'series' ? 'SERIES' : 'FILM'}
                        </span>
                        <span className="line-clamp-3 font-display text-xs font-bold leading-snug text-bone">
                          {poster.title}
                        </span>
                      </div>
                    )}
                  </div>
                  <figcaption className="mt-1.5 truncate text-xs text-bone/70 transition-colors duration-200 group-hover:text-bone">{poster.title}</figcaption>
                </figure>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}