import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { isDesktop } from './platform';

export interface UpdateCheckResult {
  update: Update;
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
}

/** Current bundle version, or null outside the desktop shell. */
export async function currentAppVersion(): Promise<string | null> {
  if (!isDesktop()) return null;
  try {
    return await getVersion();
  } catch {
    return null;
  }
}

/**
 * Ask the configured updater endpoint for a newer signed build.
 * Throws on network/endpoint errors so callers can distinguish a failed check
 * from "already current".
 */
export async function checkForUpdate(): Promise<UpdateCheckResult | null> {
  if (!isDesktop()) return null;
  const update = await check();
  if (!update) return null;
  return {
    update,
    version: update.version,
    currentVersion: update.currentVersion,
    notes: update.body ?? null,
    date: update.date ?? null,
  };
}

export async function installUpdate(
  update: Update,
  onProgress?: (percent: number | null) => void,
): Promise<void> {
  let total = 0;
  let downloaded = 0;
  await update.downloadAndInstall((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength ?? 0;
      onProgress?.(total > 0 ? 0 : null);
      return;
    }
    if (event.event === 'Progress') {
      downloaded += event.data.chunkLength;
      onProgress?.(total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : null);
      return;
    }
    onProgress?.(100);
  });
  await relaunch();
}
