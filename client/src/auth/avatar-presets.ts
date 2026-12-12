export interface AvatarPresetDefinition {
  id: string;
  label: string;
  labelAr: string;
  background: string;
  glow: string;
}

/**
 * Six cinematic profile looks. They are painted with layered gradients rather
 * than emoji or stock artwork so they feel like title cards, not placeholders.
 */
export const AVATAR_PRESETS: AvatarPresetDefinition[] = [
  {
    id: 'ember',
    label: 'Ember',
    labelAr: 'جمر',
    background:
      'radial-gradient(120% 95% at 28% 12%, #e84356 0%, #a51d2d 30%, #57101c 58%, #170a0d 100%)',
    glow: 'rgba(220, 48, 68, 0.34)',
  },
  {
    id: 'noir',
    label: 'Noir',
    labelAr: 'ليل',
    background:
      'radial-gradient(135% 105% at 72% 10%, #6e5b61 0%, #3a2d32 32%, #1b1417 64%, #080607 100%)',
    glow: 'rgba(179, 167, 160, 0.22)',
  },
  {
    id: 'gilt',
    label: 'Gilt',
    labelAr: 'ذهب',
    background:
      'radial-gradient(120% 95% at 30% 12%, #f0cf8a 0%, #b38641 28%, #6a4a1f 58%, #1a1209 100%)',
    glow: 'rgba(212, 175, 106, 0.30)',
  },
  {
    id: 'moss',
    label: 'Moss',
    labelAr: 'طحلب',
    background:
      'radial-gradient(125% 100% at 68% 12%, #8aa878 0%, #4d6641 30%, #263520 62%, #0a0f08 100%)',
    glow: 'rgba(138, 168, 120, 0.24)',
  },
  {
    id: 'tide',
    label: 'Tide',
    labelAr: 'مد',
    background:
      'radial-gradient(125% 100% at 30% 12%, #6cc0d0 0%, #2c7484 30%, #153c46 62%, #050d10 100%)',
    glow: 'rgba(108, 192, 208, 0.24)',
  },
  {
    id: 'dusk',
    label: 'Dusk',
    labelAr: 'غسق',
    background:
      'radial-gradient(125% 100% at 68% 12%, #b38ad6 0%, #6d4b92 30%, #3a2750 62%, #0d0813 100%)',
    glow: 'rgba(179, 138, 214, 0.24)',
  },
];

export const AVATAR_PRESET_IDS = AVATAR_PRESETS.map((p) => p.id);

export function presetDefinition(id: string | null | undefined): AvatarPresetDefinition {
  const key = String(id ?? '').replace(/^preset:/, '');
  return AVATAR_PRESETS.find((p) => p.id === key) ?? AVATAR_PRESETS[0];
}

export function isPresetAvatar(avatar: string | null | undefined): boolean {
  return !avatar || avatar.startsWith('preset:');
}
