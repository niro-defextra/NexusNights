import type { DesktopEnhancerCalibratedProfile, DesktopEnhancerSettings } from '../../api';

export type EnhancerPresetId = 'off' | 'balanced' | 'cinema' | 'rtx' | 'anime';
export type EverydayEnhancerMode = 'auto' | 'anime' | 'off';

export interface EnhancerPreset {
  id: EnhancerPresetId;
  label: string;
  labelAr: string;
  hint: string;
  hintAr: string;
  config: DesktopEnhancerSettings;
}

/**
 * Calibration candidates mapped to hardware capabilities.
 * Everyday users pick Smart Auto, Anime, or Off without touching individual passes.
 */
export const ENHANCER_PRESETS: EnhancerPreset[] = [
  {
    id: 'off',
    label: 'Off',
    labelAr: 'إيقاف',
    hint: 'Original video · no GPU passes',
    hintAr: 'تشغيل أصلي · بدون معالجة',
    config: {
      enabled: false,
      upscaler: 'off',
      sharpness: 0,
      deband: false,
      motionMode: 'off',
    },
  },
  {
    id: 'balanced',
    label: 'Balanced HD',
    labelAr: 'جودة متوازنة',
    hint: 'ArtCNN + clean dark scenes',
    hintAr: 'وضوح متوازن + تنعيم المشاهد المظلمة',
    config: {
      enabled: true,
      upscaler: 'artcnn',
      sharpness: 20,
      deband: true,
      motionMode: 'off',
    },
  },
  {
    id: 'cinema',
    label: 'Cinema Ultra',
    labelAr: 'سينما فائقة',
    hint: 'FSRCNNX + Krig · sharp film detail',
    hintAr: 'تفاصيل سينمائية فائقة',
    config: {
      enabled: true,
      upscaler: 'fsrcnnx',
      sharpness: 30,
      deband: true,
      motionMode: 'off',
    },
  },
  {
    id: 'rtx',
    label: 'RTX Super Resolution',
    labelAr: 'دقة RTX الفائقة',
    hint: 'NVIDIA RTX hardware upscaling',
    hintAr: 'رفع دقة NVIDIA RTX المباشر',
    config: {
      enabled: true,
      upscaler: 'rtx-vsr',
      sharpness: 10,
      deband: true,
      motionMode: 'off',
    },
  },
  {
    id: 'anime',
    label: 'Anime',
    labelAr: 'أنمي',
    hint: 'Crisp lines for animation & cartoons',
    hintAr: 'حدّة مثالية للأنمي والرسوم المتحركة',
    config: {
      enabled: true,
      upscaler: 'anime4k',
      sharpness: 0,
      deband: false,
      motionMode: 'off',
    },
  },
];

export function enhancerPresetLabel(id: EnhancerPresetId, ar = false): string {
  const preset = ENHANCER_PRESETS.find((p) => p.id === id);
  if (!preset) return id;
  return ar ? preset.labelAr : preset.label;
}

export function matchEnhancerPreset(
  config: DesktopEnhancerSettings,
): EnhancerPresetId | 'custom' {
  if (!config.enabled || config.upscaler === 'off') return 'off';
  switch (config.upscaler) {
    case 'rtx-vsr':
      return 'rtx';
    case 'anime4k':
      return 'anime';
    case 'fsrcnnx':
      return 'cinema';
    case 'artcnn':
      return 'balanced';
    default:
      return 'custom';
  }
}

export function matchEverydayMode(config: DesktopEnhancerSettings): EverydayEnhancerMode {
  if (!config.enabled || config.upscaler === 'off') return 'off';
  if (config.upscaler === 'anime4k') return 'anime';
  return 'auto';
}

export function applyEverydayMode(
  current: DesktopEnhancerSettings,
  mode: EverydayEnhancerMode,
): DesktopEnhancerSettings {
  const savedMeta = {
    ...(typeof current.autoCalibrated === 'boolean' ? { autoCalibrated: current.autoCalibrated } : {}),
    ...(current.calibratedProfile ? { calibratedProfile: current.calibratedProfile } : {}),
  };

  if (mode === 'off') {
    return {
      enabled: false,
      upscaler: 'off',
      sharpness: 0,
      deband: false,
      motionMode: 'off',
      ...savedMeta,
    };
  }

  if (mode === 'anime') {
    const safeMotion =
      current.calibratedProfile?.motionMode === 'smooth' ||
      current.calibratedProfile?.motionMode === 'cadence'
        ? current.calibratedProfile.motionMode
        : 'off';
    return {
      enabled: true,
      upscaler: 'anime4k',
      sharpness: 0,
      deband: false,
      motionMode: safeMotion,
      ...savedMeta,
    };
  }

  const prof = current.calibratedProfile;
  if (prof) {
    return {
      enabled: prof.upscaler !== 'off' || prof.motionMode !== 'off',
      upscaler: prof.upscaler,
      sharpness: prof.sharpness,
      deband: prof.deband,
      motionMode: prof.motionMode,
      ...savedMeta,
    };
  }

  return {
    ...ENHANCER_PRESETS[1].config,
    enabled: true,
    ...savedMeta,
  };
}

export function describeCalibratedProfile(
  profile: Pick<DesktopEnhancerCalibratedProfile, 'upscaler' | 'motionMode'> | undefined,
  ar = false,
): string {
  if (!profile) {
    return ar ? 'يُضبط تلقائياً حسب كارت الشاشة' : 'Automatically tuned for your GPU';
  }
  const q =
    profile.upscaler === 'rtx-vsr'
      ? ar ? 'RTX VSR فائق الدقة' : 'RTX VSR'
      : profile.upscaler === 'fsrcnnx'
        ? ar ? 'سينما فائقة' : 'Cinema Ultra'
        : profile.upscaler === 'artcnn'
          ? ar ? 'جودة عالية متوازنة' : 'Balanced HD'
          : ar ? 'تشغيل أصلي' : 'Native';
  const m =
    profile.motionMode === 'rife'
      ? ar ? ' + ذكاء RIFE' : ' + AI RIFE'
      : profile.motionMode === 'smooth'
        ? ar ? ' + حركة سلسة' : ' + Smooth FPS'
        : profile.motionMode === 'cadence'
          ? ar ? ' + تزامن 24p' : ' + Cinema Sync'
          : '';
  return `${q}${m}`;
}
