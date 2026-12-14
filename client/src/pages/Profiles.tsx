import { useEffect, useRef, useState } from 'react';
import { u } from '../api';
import { hasRoomInvite, takeAuthReturn, useAuth, type Profile } from '../auth/AuthContext';
import { AVATAR_PRESETS, presetDefinition } from '../auth/avatar-presets';
import { loadLandingArtwork } from '../auth/artwork';
import { Check, Plus, Sigil, Spinner, X } from '../components/Icons';
import { useAsync } from '../hooks';
import { useI18n } from '../i18n';
import { go } from '../router';

function ProfilePortrait({
  profile,
  size = 'tile',
  ring = false,
}: {
  profile: Profile;
  size?: 'tile' | 'small';
  ring?: boolean;
}) {
  const preset = !profile.avatar || profile.avatar.startsWith('preset:') ? presetDefinition(profile.avatar) : null;
  const base =
    size === 'tile'
      ? 'aspect-square w-full rounded-2xl'
      : 'size-9 rounded-full';
  const cls = `${base} overflow-hidden ${ring ? 'ring-2 ring-gilt/80 ring-offset-2 ring-offset-ink' : ''}`;

  if (preset) {
    return (
      <span
        className={`${cls} flex items-end justify-center`}
        style={{ backgroundImage: preset.background, boxShadow: `inset 0 0 0 1px rgba(255,255,255,0.1), 0 18px 40px -20px ${preset.glow}` }}
      >
        <span
          className={`font-display font-semibold text-white/85 ${
            size === 'tile' ? 'mb-[14%] text-[2.8rem] sm:text-[3.4rem]' : 'mb-0.5 text-sm'
          }`}
        >
          {[...profile.name][0]?.toUpperCase() || '?'}
        </span>
      </span>
    );
  }

  return (
    <img
      src={u(profile.avatar)}
      alt=""
      className={`${cls} object-cover`}
      style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.1), 0 18px 40px -20px rgba(0,0,0,0.8)' }}
    />
  );
}

interface EditorState {
  mode: 'create' | 'edit';
  profile?: Profile;
  name: string;
  avatar: string;
}

function ProfileDialog({
  state,
  onClose,
  onSave,
  saving,
  error,
  ar,
}: {
  state: EditorState;
  onClose: () => void;
  onSave: (name: string, avatar: string) => void;
  saving: boolean;
  error: string | null;
  ar: boolean;
}) {
  const [name, setName] = useState(state.name);
  const [avatar, setAvatar] = useState(state.avatar || `preset:${AVATAR_PRESETS[0].id}`);
  const inputRef = useRef<HTMLInputElement>(null);
  const title = state.mode === 'create' ? (ar ? 'أضف ملفًا' : 'Add a profile') : ar ? 'تعديل الملف' : 'Edit profile';

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 p-4 backdrop-blur-md animate-fade" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md animate-modal-in rounded-2xl border border-white/10 bg-coal p-6 shadow-[0_30px_100px_-20px_rgba(0,0,0,0.95)]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[0.62rem] font-semibold uppercase tracking-[0.22em] text-gilt/70">
              {state.mode === 'create' ? (ar ? 'ملف جديد' : 'New profile') : ar ? 'تخصيص' : 'Make it yours'}
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold text-white">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex size-9 items-center justify-center rounded-full border border-white/10 text-dust transition-colors hover:border-white/25 hover:text-bone"
            aria-label={ar ? 'إغلاق' : 'Close'}
          >
            <X className="size-4" />
          </button>
        </div>

        <label className="mt-6 block text-xs font-medium text-dust" htmlFor="profile-name">
          {ar ? 'الاسم' : 'Name'}
        </label>
        <input
          id="profile-name"
          ref={inputRef}
          value={name}
          onChange={(e) => setName(e.target.value.slice(0, 24))}
          placeholder={ar ? 'مثال: نورة' : 'e.g. Nora'}
          className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3.5 text-sm text-bone outline-none transition-colors placeholder:text-dust/50 focus:border-gilt/60 focus:bg-white/[0.06]"
          maxLength={24}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && name.trim()) onSave(name.trim(), avatar);
          }}
        />

        <p className="mt-5 text-xs font-medium text-dust">{ar ? 'اختر صورة' : 'Choose a look'}</p>
        <div className="mt-2.5 flex flex-wrap gap-2.5">
          {AVATAR_PRESETS.map((preset) => {
            const id = `preset:${preset.id}`;
            const selected = avatar === id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => setAvatar(id)}
                aria-label={ar ? preset.labelAr : preset.label}
                aria-pressed={selected}
                className={`relative size-11 rounded-full transition-all duration-200 ${
                  selected ? 'scale-105 ring-2 ring-gilt ring-offset-2 ring-offset-coal' : 'opacity-75 hover:opacity-100'
                }`}
                style={{ backgroundImage: preset.background }}
              >
                {selected && (
                  <span className="absolute inset-0 flex items-center justify-center text-white">
                    <Check className="size-4" />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-lg border border-blood/30 bg-blood/10 px-3 py-2 text-xs text-blood-hot">
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-lg px-4 text-sm font-medium text-dust transition-colors hover:bg-white/[0.06] hover:text-bone"
          >
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => onSave(name.trim(), avatar)}
            className="flex h-10 items-center gap-2 rounded-lg bg-blood px-5 text-sm font-bold text-white transition-all hover:bg-blood-hot active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving && <Spinner className="size-4" />}
            {state.mode === 'create' ? (ar ? 'إنشاء' : 'Create') : ar ? 'حفظ' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Profiles() {
  const { lang } = useI18n();
  const auth = useAuth();
  const ar = lang === 'ar';
  const art = useAsync((s) => loadLandingArtwork(lang), [lang]);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const backdrop = art.data?.backdrops?.[1] || art.data?.backdrops?.[0] || null;
  const maxProfiles = auth.account?.maxProfiles ?? 2;
  const canAdd = auth.profiles.length < maxProfiles;
  const local = auth.mode === 'local';

  const openCreate = () => {
    setError(null);
    setEditor({ mode: 'create', name: '', avatar: `preset:${AVATAR_PRESETS[auth.profiles.length % AVATAR_PRESETS.length].id}` });
  };

  const openEdit = (profile: Profile) => {
    setError(null);
    setEditor({ mode: 'edit', profile, name: profile.name, avatar: profile.avatar || `preset:${AVATAR_PRESETS[0].id}` });
  };

  const finish = () => {
    const ret = takeAuthReturn();
    if (ret) {
      window.location.href = `${window.location.origin}${ret}`;
      return;
    }
    // A signed-in visitor who opened an invite link should land back in that
    // room after picking a profile, not on the home page.
    if (hasRoomInvite()) return;
    go.home();
  };

  const choose = (profile: Profile) => {
    auth.selectProfile(profile.id);
    finish();
  };

  const save = async (name: string, avatar: string) => {
    if (!editor) return;
    setSaving(true);
    setError(null);
    try {
      if (editor.mode === 'create') {
        const created = await auth.createProfile(name);
        if (avatar) await auth.updateProfile(created.id, { avatar });
        auth.selectProfile(created.id);
        setEditor(null);
        finish();
      } else if (editor.profile) {
        await auth.updateProfile(editor.profile.id, { name, avatar });
        setEditor(null);
      }
    } catch (err) {
      const code = (err as Error).message;
      const map: Record<string, string> = {
        profile_limit: ar ? 'وصلت للحد الأقصى: ملفان لكل حساب.' : 'You have reached the limit: two profiles per account.',
        invalid_name: ar ? 'اكتب اسمًا صالحًا.' : 'Enter a valid name.',
      };
      setError(map[code] || (ar ? 'تعذّر حفظ الملف. حاول مرة أخرى.' : "Couldn't save that profile. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-ink text-bone">
      {backdrop && (
        <div className="absolute inset-0" aria-hidden="true">
          <img src={u(backdrop)} alt="" className="h-full w-full scale-110 object-cover opacity-[0.16] blur-2xl" />
          <div className="absolute inset-0 bg-[radial-gradient(90%_80%_at_50%_20%,rgba(26,19,22,0.55),rgba(10,7,8,0.96))]" />
        </div>
      )}

      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center gap-4 px-[var(--pad)] pt-6 sm:pt-8">
        <div className="flex items-center gap-2.5">
          <Sigil className="size-7 text-blood-hot" />
          <span lang="en" dir="ltr" className="font-brand text-lg font-extrabold tracking-[0.04em] sm:text-xl">
            <span className="text-blood-hot">NEXUS</span>
            <span className="text-gilt">NIGHTS</span>
          </span>
        </div>

        <div className="ms-auto flex items-center gap-2">
          {auth.account?.email && (
            <span className="hidden max-w-[220px] truncate text-xs text-dust/70 sm:inline">{auth.account.email}</span>
          )}
          <span className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[0.62rem] font-medium uppercase tracking-[0.14em] text-dust/70 md:inline">
            {local ? (ar ? 'على هذا الجهاز' : 'On this device') : ar ? 'حساب' : 'Account'}
          </span>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-center px-[var(--pad)] py-14">
        <p className="text-[0.65rem] font-semibold uppercase tracking-[0.3em] text-gilt/70">
          {ar ? 'اختر ملفك' : 'Choose your profile'}
        </p>
        <h1 className="mt-3 animate-hero-reveal text-center font-display text-[clamp(2.1rem,5vw,3.6rem)] font-semibold tracking-[-0.015em] text-white">
          {ar ? 'من يشاهد الآن؟' : 'Who’s watching?'}
        </h1>
        <p className="mt-3 max-w-md animate-rise [animation-delay:80ms] text-center text-sm leading-relaxed text-dust">
          {local
            ? ar
              ? 'الملفات المحلية تحفظ سجل المشاهدة والقائمة على هذا الجهاز فقط. لا حاجة إلى حساب.'
              : 'Local profiles keep watch history and lists on this device only. No account needed.'
            : ar
              ? 'لكل ملف سجل مشاهدة وقائمة ومزودو بث مستقلون. لا يرى أحد ملف الآخر.'
              : 'Each profile keeps its own history, list and streaming preferences. Nothing mixes.'}
        </p>

        <div className="mt-10 flex w-full max-w-3xl flex-wrap items-start justify-center gap-5 sm:gap-7">
          {auth.profiles.map((profile, idx) => {
            const current = auth.activeProfile?.id === profile.id;
            return (
              <div
                key={profile.id}
                className="group relative w-[calc(50%-0.625rem)] max-w-[176px] sm:w-[150px] animate-rise"
                style={{ animationDelay: `${120 + idx * 60}ms` }}
              >
                <button
                  type="button"
                  onClick={() => choose(profile)}
                  className="block w-full rounded-2xl text-center outline-none focus-visible:ring-2 focus-visible:ring-gilt focus-visible:ring-offset-4 focus-visible:ring-offset-ink"
                  aria-label={ar ? `مشاهدة باسم ${profile.name}` : `Watch as ${profile.name}`}
                >
                  <div className="transition-transform duration-300 ease-[var(--ease-out-expo)] group-hover:-translate-y-1.5 group-active:scale-[0.97]">
                    <ProfilePortrait profile={profile} ring={current} />
                  </div>
                  <span className={`mt-3 block truncate text-sm font-semibold ${current ? 'text-gilt' : 'text-dust group-hover:text-bone'}`}>
                    {profile.name}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => openEdit(profile)}
                  className="absolute end-2 top-2 flex size-8 items-center justify-center rounded-full border border-white/15 bg-ink/70 text-dust opacity-60 backdrop-blur transition-all hover:border-gilt/50 hover:text-gilt group-hover:opacity-100"
                  aria-label={ar ? `تعديل ${profile.name}` : `Edit ${profile.name}`}
                  title={ar ? 'تعديل الملف' : 'Edit profile'}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-3.5" aria-hidden="true">
                    <path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
            );
          })}

          {canAdd && (
            <button
              type="button"
              onClick={openCreate}
              className="group flex aspect-square w-[calc(50%-0.625rem)] max-w-[176px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/20 bg-white/[0.015] text-dust transition-all duration-300 hover:-translate-y-1 hover:border-gilt/50 hover:bg-gilt/[0.04] hover:text-gilt sm:w-[150px]"
            >
              <span className="flex size-10 items-center justify-center rounded-full border border-dust/30">
                <Plus className="size-5" />
              </span>
              <span className="text-xs font-semibold">{ar ? 'أضف ملفًا' : 'Add profile'}</span>
            </button>
          )}
        </div>

        {!canAdd && (
          <p className="mt-6 text-xs text-dust/60">
            {ar ? 'الحد الأقصى ملفان لكل حساب.' : 'Two profiles per account — the limit keeps each taste clear.'}
          </p>
        )}

        <div className="mt-10 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-xs">
          {auth.activeProfile && (
            <button type="button" onClick={() => go.account()} className="text-dust underline-offset-4 hover:text-bone hover:underline">
              {ar ? 'إدارة الملف الحالي' : 'Manage the active profile'}
            </button>
          )}
          {!local && (
            <button type="button" onClick={() => void auth.logout()} className="text-dust underline-offset-4 hover:text-blood-hot hover:underline">
              {ar ? 'تسجيل الخروج' : 'Sign out'}
            </button>
          )}
          {local && (
            <span className="text-dust/60">
              {ar ? 'بيانات الملفات محفوظة محليًا على هذا الجهاز.' : 'Profile data is stored locally on this device.'}
            </span>
          )}
        </div>
      </main>

      {editor && (
        <ProfileDialog
          state={editor}
          onClose={() => { setEditor(null); setError(null); }}
          onSave={(name, avatar) => void save(name, avatar)}
          saving={saving}
          error={error}
          ar={ar}
        />
      )}
    </div>
  );
}
