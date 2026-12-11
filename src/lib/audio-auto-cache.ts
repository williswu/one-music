import { Filesystem, Directory } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import { IS_NATIVE } from "@/lib/api/config";
import { buildDownloadKey } from "@/lib/utils/download";
import { useDownloadStore } from "@/store/download-store";
import { useAudioCacheStore } from "@/store/audio-cache-store";
import { logger } from "@/lib/logger";
import type { MusicTrack } from "@/types/music";

const CACHE_DIR = "audio-cache";
const MIN_VALID_AUDIO_BYTES = 4096;
const inFlightCacheKeys = new Set<string>();

function inferAudioExt(url: string): string {
  const match = url.match(/\.(mp3|m4a|flac|aac|ogg|wav)(?:\?|$)/i);
  return match ? match[1].toLowerCase() : "mp3";
}

function buildSafeCachePath(key: string, url: string): string {
  const safeName = key.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${CACHE_DIR}/${safeName}.${inferAudioExt(url)}`;
}

async function ensureCacheDir() {
  try {
    await Filesystem.mkdir({
      directory: Directory.Cache,
      path: CACHE_DIR,
      recursive: true,
    });
  } catch {
    // 目录已存在时忽略
  }
}

/**
 * 原生端自动边听边存：将远程音频流后台落盘到 Directory.Cache，
 * 供弱网/隧道/离线场景直接走本地文件播放，受 LRU 容量上限约束。
 */
export async function cacheTrackAudio(
  track: MusicTrack,
  url: string
): Promise<void> {
  if (!IS_NATIVE) return;
  if (!track?.id || !track?.source || track.source === "local") return;
  if (!url || !/^https?:\/\//i.test(url)) return;

  const key = buildDownloadKey(track.source, track.id);
  if (inFlightCacheKeys.has(key)) return;
  if (useDownloadStore.getState().hasRecord(key)) return;
  if (useAudioCacheStore.getState().records[key]) return;

  inFlightCacheKeys.add(key);
  const path = buildSafeCachePath(key, url);

  try {
    await ensureCacheDir();
    const { uri } = await Filesystem.getUri({
      directory: Directory.Cache,
      path,
    });

    await FileTransfer.downloadFile({ url, path: uri });

    const stat = await Filesystem.stat({
      directory: Directory.Cache,
      path,
    });

    if (!stat.size || stat.size < MIN_VALID_AUDIO_BYTES) {
      await Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(
        () => {}
      );
      return;
    }

    await useAudioCacheStore.getState().putRecord({
      key,
      uri,
      path,
      size: stat.size,
      lastAccessedAt: Date.now(),
    });

    logger.info("audio-auto-cache", "Cached audio track", {
      key,
      size: stat.size,
    });
  } catch (err) {
    await Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(
      () => {}
    );
    logger.warn("audio-auto-cache", "Auto-cache skipped/failed", {
      key,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    inFlightCacheKeys.delete(key);
  }
}
