import type { DesktopEnhancerSettings } from '../../api';

export type { DesktopEnhancerSettings };

export interface EnhancerStats {
  active: boolean;
  engine: 'mpv' | 'off';
  hwdec: string;
  gpuName: string;
  frameDrops: number;
  sourceWidth: number;
  sourceHeight: number;
  sourceFps: number;
  displayFps: number;
}
