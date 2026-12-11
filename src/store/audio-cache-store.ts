import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { storeKey } from "./store-keys";
import { idbStorage } from "@/lib/storage-adapter";
import { logger } from "@/lib/logger";

export interface AudioCacheEntry {
  key: string;
  uri: string;
  path: string;
  size: number;
  lastAccessedAt: number;
}

/** 自动边听边存容量上限（512 MB） */
export const AUDIO_CACHE_MAX_BYTES = 512 * 1024 * 1024;

interface AudioCacheState {
  records: Record<string, AudioCacheEntry>;

  getValidUri: (key: string) => string | undefined;
  putRecord: (entry: AudioCacheEntry) => Promise<void>;
  removeRecord: (key: string) => Promise<void>;
  clear: () => Promise<void>;
}

async function deleteCachedFile(path: string) {
  try {
    await Filesystem.deleteFile({ directory: Directory.Cache, path });
  } catch {
    // 文件可能已被系统清理，忽略
  }
}

export const useAudioCacheStore = create<AudioCacheState>()(
  persist(
    (set, get) => ({
      records: {},

      getValidUri: (key) => {
        const entry = get().records[key];
        if (!entry) return undefined;
        // 刷新 LRU 访问时间（异步持久化即可，不阻塞读取）
        set((s) => {
          const cur = s.records[key];
          if (!cur) return s;
          return {
            records: {
              ...s.records,
              [key]: { ...cur, lastAccessedAt: Date.now() },
            },
          };
        });
        return entry.uri;
      },

      putRecord: async (entry) => {
        const next: Record<string, AudioCacheEntry> = {
          ...get().records,
          [entry.key]: entry,
        };

        let totalSize = Object.values(next).reduce(
          (sum, item) => sum + item.size,
          0
        );

        const evictedPaths: string[] = [];
        if (totalSize > AUDIO_CACHE_MAX_BYTES) {
          const sorted = Object.values(next)
            .filter((item) => item.key !== entry.key)
            .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

          for (const victim of sorted) {
            if (totalSize <= AUDIO_CACHE_MAX_BYTES) break;
            delete next[victim.key];
            totalSize -= victim.size;
            evictedPaths.push(victim.path);
          }
        }

        set({ records: next });

        for (const p of evictedPaths) {
          await deleteCachedFile(p);
        }
        if (evictedPaths.length > 0) {
          logger.info("audio-cache-store", "LRU evicted cached audio", {
            count: evictedPaths.length,
          });
        }
      },

      removeRecord: async (key) => {
        const existing = get().records[key];
        if (!existing) return;
        set((s) => {
          const copy = { ...s.records };
          delete copy[key];
          return { records: copy };
        });
        await deleteCachedFile(existing.path);
      },

      clear: async () => {
        const entries = Object.values(get().records);
        set({ records: {} });
        for (const entry of entries) {
          await deleteCachedFile(entry.path);
        }
      },
    }),
    {
      name: `${storeKey.OfflineStore}:audio-cache`,
      storage: createJSONStorage(() => idbStorage),
      partialize: (state) => ({ records: state.records }),
    }
  )
);
