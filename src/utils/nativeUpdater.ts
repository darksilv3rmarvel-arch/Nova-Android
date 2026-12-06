import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNativeAndroid } from './platform';

export interface InstalledAppVersionInfo {
  versionName: string;
  versionCode: number;
  packageName: string;
  canRequestPackageInstalls: boolean;
  isNativeAndroid: boolean;
}

export interface DownloadProgressEvent {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface DownloadVerifyResult {
  filePath: string;
  sha256: string;
  sizeBytes: number;
}

export interface InstallApkResult {
  status: 'launched' | 'completed' | 'cancelled' | 'permission_required' | 'error';
  message?: string;
}

interface NovaUpdaterNativePlugin {
  getAppVersion(): Promise<{
    versionName: string;
    versionCode: number;
    packageName: string;
    canRequestPackageInstalls: boolean;
  }>;
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  downloadAndVerifyApk(options: {
    url: string;
    expectedSha256: string;
    fileName: string;
  }): Promise<DownloadVerifyResult>;
  installApk(options: { filePath: string }): Promise<InstallApkResult>;
  addListener(
    eventName: 'updateDownloadProgress',
    listenerFunc: (event: DownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NovaUpdater = registerPlugin<NovaUpdaterNativePlugin>('NovaUpdater');

const WEB_FALLBACK_VERSION_CODE = 1;
const WEB_FALLBACK_VERSION_NAME = '1.0.0';

export async function getInstalledAppVersion(): Promise<InstalledAppVersionInfo> {
  if (isNativeAndroid() && Capacitor.isPluginAvailable('NovaUpdater')) {
    try {
      const info = await NovaUpdater.getAppVersion();
      return {
        versionName: info.versionName || WEB_FALLBACK_VERSION_NAME,
        versionCode: Number(info.versionCode) || WEB_FALLBACK_VERSION_CODE,
        packageName: info.packageName || 'ai.nova.personal',
        canRequestPackageInstalls: Boolean(info.canRequestPackageInstalls),
        isNativeAndroid: true,
      };
    } catch {
      // Fall through to safe fallback
    }
  }

  return {
    versionName: WEB_FALLBACK_VERSION_NAME,
    versionCode: WEB_FALLBACK_VERSION_CODE,
    packageName: 'ai.nova.personal',
    canRequestPackageInstalls: true,
    isNativeAndroid: isNativeAndroid(),
  };
}

export async function openInstallPermissionSettings(): Promise<boolean> {
  if (!isNativeAndroid() || !Capacitor.isPluginAvailable('NovaUpdater')) {
    return false;
  }
  try {
    const res = await NovaUpdater.openInstallPermissionSettings();
    return Boolean(res.opened);
  } catch {
    return false;
  }
}

export async function downloadAndVerifyApkNative(
  options: { url: string; expectedSha256: string; fileName: string },
  onProgress?: (evt: DownloadProgressEvent) => void
): Promise<DownloadVerifyResult> {
  if (!isNativeAndroid() || !Capacitor.isPluginAvailable('NovaUpdater')) {
    throw new Error(
      'L’installazione automatica in-app è attiva nell’APK Android nativo. Su browser usa il pulsante di download diretto.'
    );
  }

  let listenerHandle: PluginListenerHandle | null = null;
  if (onProgress) {
    listenerHandle = await NovaUpdater.addListener('updateDownloadProgress', onProgress);
  }

  try {
    return await NovaUpdater.downloadAndVerifyApk(options);
  } finally {
    if (listenerHandle) {
      await listenerHandle.remove().catch(() => {});
    }
  }
}

export async function launchNativeApkInstaller(filePath: string): Promise<InstallApkResult> {
  if (!isNativeAndroid() || !Capacitor.isPluginAvailable('NovaUpdater')) {
    return {
      status: 'error',
      message: 'Package Installer disponibile solo su dispositivo Android nativo.',
    };
  }
  return NovaUpdater.installApk({ filePath });
}
