import { useRef } from 'react';
import { Check } from './Icons';
import { LANGUAGES, useI18n } from '../i18n';

/**
 * Renders every entry in the language registry, so adding a language to
 * i18n.tsx automatically adds it here without touching this component.
 */
export function LanguagePicker() {
  const { lang, setLang } = useI18n();
  const ar = lang === 'ar';
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  const move = (index: number, delta: number) => {
    const next = (index + delta + LANGUAGES.length) % LANGUAGES.length;
    setLang(LANGUAGES[next].code);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ar ? 'لغة الواجهة' : 'Interface language'}
      className="grid gap-2 sm:grid-cols-2"
    >
      {LANGUAGES.map((language, index) => {
        const selected = language.code === lang;
        const detail =
          language.englishLabel === language.nativeLabel
            ? language.dir.toUpperCase()
            : `${language.englishLabel} · ${language.dir.toUpperCase()}`;

        return (
          <button
            key={language.code}
            ref={(node) => { buttons.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => setLang(language.code)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                event.preventDefault();
                move(index, 1);
              } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                event.preventDefault();
                move(index, -1);
              }
            }}
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start transition-colors ${
              selected
                ? 'border-gilt/45 bg-gilt/[0.08]'
                : 'border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]'
            }`}
          >
            <span className="flex min-w-0 items-center gap-3">
              <span
                className={`flex size-9 shrink-0 items-center justify-center rounded-full border text-[0.62rem] font-bold uppercase tracking-wide ${
                  selected ? 'border-gilt/45 bg-gilt/10 text-gilt' : 'border-white/10 text-dust/70'
                }`}
                aria-hidden="true"
              >
                {language.code}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-bone" dir={language.dir}>
                  {language.nativeLabel}
                </span>
                <span className="block text-[0.65rem] text-dust/60">{detail}</span>
              </span>
            </span>
            {selected && <Check className="size-4 shrink-0 text-gilt" />}
          </button>
        );
      })}
    </div>
  );
}
