import { useEffect, useState } from "react";
import { useMusicStore } from "@/store/music-store";
import { useHistoryStore } from "@/store/history-store";
import {
  MediaSession,
  type ActionHandlerOptions,
  type ActionStateOptions,
} from "@jofr/capacitor-media-session";
import { forceHttps } from "@otter-music/shared";
import { IS_NATIVE } from "@/lib/api/config";
import {
  isOneMusicMediaSupported,
  OneMusicMedia,
} from "@/plugins/onemusic-media";
import { logger } from "@/lib/logger";

const artworkCache = new Map<string, boolean>();

/** 锁屏/灵动岛快进快退的默认步长（秒），与 iOS 系统默认一致 */
const SEEK_STEP_SECONDS = 15;

/** 原生注入与 MediaSession 动作双通道的切歌去重窗口 */
const SKIP_DEDUPE_MS = 500;

/**
 * 通知栏上的自定义按钮，不属于 MediaSession 标准动作，需要插件原生支持。
 * - like：喜欢 / 取消喜欢，图标随收藏状态切换
 * - playmode：播放模式，图标随「列表循环 / 单曲循环 / 随机播放」切换
 */
type CustomAction = "like" | "playmode";

/** 播放模式，与应用内切换顺序一致 */
type PlayMode = "list" | "repeat" | "shuffle";

/** 原生插件在 Web 端没有 setActionState，仅 Android 需要同步按钮状态 */
function syncActionState(options: ActionStateOptions) {
  if (!IS_NATIVE) return;
  const errorMessage = `MediaSession ${options.action} state error:`;
  try {
    void MediaSession.setActionState(options).catch((e) =>
      logger.error("MediaSession", errorMessage, e)
    );
  } catch (e) {
    logger.error("MediaSession", errorMessage, e);
  }
}

async function prefetchArtwork(url: string): Promise<boolean> {
  const cached = artworkCache.get(url);
  if (cached !== undefined) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      artworkCache.set(url, false);
      return false;
    }
    const contentType = res.headers.get("content-type") || "";
    const valid = contentType.includes("image");
    artworkCache.set(url, valid);
    return valid;
  } catch {
    clearTimeout(timer);
    artworkCache.set(url, false);
    return false;
  }
}

export function sanitizeMediaSessionArtworkUrl(
  rawUrl: string | null | undefined
): string | null {
  if (!rawUrl) return null;

  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const normalized = forceHttps(trimmed);

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname || parsed.hostname === "localhost") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * 锁屏/CarPlay 的切歌入口有两个：WebKit MediaSession 动作与原生
 * MPRemoteCommandCenter 注入（iOS 壳在系统命令上直接 evaluateJavaScript）。
 * 两者可能同时触发，用时间戳去重，避免一次按键跳两首。
 */
let lastSkipAt = 0;
function skipWithDedupe(delta: number) {
  const now = Date.now();
  if (now - lastSkipAt < SKIP_DEDUPE_MS) return;
  lastSkipAt = now;

  const { queue, currentIndex, setCurrentIndexAndPlay } =
    useMusicStore.getState();
  if (!queue.length) return;
  const next = currentIndex + delta;
  setCurrentIndexAndPlay(next < 0 ? queue.length - 1 : next % queue.length);
}

type PlayPauseAction = "play" | "pause" | "toggle";
let lastPlayPauseAt = 0;
function playPauseWithDedupe(
  audio: HTMLAudioElement | null,
  action: PlayPauseAction = "toggle"
) {
  if (!audio) return;
  const now = Date.now();
  if (now - lastPlayPauseAt < SKIP_DEDUPE_MS) return;
  lastPlayPauseAt = now;

  const shouldPlay =
    action === "play" ? true : action === "pause" ? false : audio.paused;
  if (shouldPlay) {
    useMusicStore.getState().setUserGesture();
    audio
      .play()
      .catch((e) =>
        logger.error("MediaSession", "MediaSession play error:", e)
      );
  } else {
    // 先同步 store 再暂停，避免被"外部抢占恢复"逻辑误判
    useMusicStore.getState().setIsPlaying(false);
    audio.pause();
  }
}

declare global {
  interface Window {
    /** iOS 原生壳注入切歌：1=下一首，-1=上一首 */
    __oneMusicSkip?: (delta: number) => void;
    /** iOS 原生壳注入播放/暂停（锁屏中键、线控、蓝牙） */
    __oneMusicPlayPause?: (action?: PlayPauseAction) => void;
    /** CarPlay 车机点击列表项播放 */
    __oneMusicCarPlaySelect?: (
      list: "queue" | "favorites" | "history",
      index: number
    ) => void;
  }
}

export function useMediaSessionIntegration(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  coverUrl: string | null | undefined
) {
  const currentTrack = useMusicStore((s) => s.queue[s.currentIndex]);
  const isPlaying = useMusicStore((s) => s.isPlaying);
  const hasUserGesture = useMusicStore((s) => s.hasUserGesture);
  const isRepeat = useMusicStore((s) => s.isRepeat);
  const isShuffle = useMusicStore((s) => s.isShuffle);
  const favorites = useMusicStore((s) => s.favorites);
  const [sanitizedArtwork, setSanitizedArtwork] = useState<
    {
      src: string;
    }[]
  >([]);

  const currentTrackId = currentTrack?.id;
  const isCurrentTrackFavorite = currentTrackId
    ? favorites.some((t) => t.id === currentTrackId && !t.is_deleted)
    : false;

  const playMode: PlayMode = isShuffle
    ? "shuffle"
    : isRepeat
      ? "repeat"
      : "list";

  // 同步通知栏两个自定义按钮的图标状态
  useEffect(() => {
    syncActionState({ action: "like", active: isCurrentTrackFavorite });
  }, [isCurrentTrackFavorite]);

  useEffect(() => {
    syncActionState({ action: "playmode", mode: playMode });
  }, [playMode]);

  useEffect(() => {
    const updateMetadata = async () => {
      if (!currentTrack) return;
      if (!hasUserGesture) return;

      try {
        const safeArtworkUrl = sanitizeMediaSessionArtworkUrl(coverUrl);

        let safeArtwork: { src: string }[] = [];
        if (navigator.onLine && safeArtworkUrl) {
          if (IS_NATIVE) {
            const valid = await prefetchArtwork(safeArtworkUrl);
            if (valid) safeArtwork = [{ src: safeArtworkUrl }];
          } else {
            safeArtwork = [{ src: safeArtworkUrl }];
          }
        }

        setSanitizedArtwork(safeArtwork);

        await MediaSession.setMetadata({
          title: currentTrack.name || "Unknown Track",
          artist: currentTrack.artist?.join("/") || "Unknown Artist",
          album: currentTrack.album || "",
          artwork: safeArtwork,
        });
      } catch (e) {
        logger.error("MediaSession", "MediaSession metadata error:", e);
      }
    };
    updateMetadata();
  }, [currentTrack, coverUrl, hasUserGesture]);

  useEffect(() => {
    const audio = audioRef.current;

    const updatePlaybackState = async () => {
      try {
        const playbackState = audio
          ? audio.paused
            ? "paused"
            : "playing"
          : isPlaying
            ? "playing"
            : "paused";

        await MediaSession.setPlaybackState({
          playbackState,
        });
      } catch (e) {
        logger.error("MediaSession", "MediaSession state error:", e);
      }
    };

    const syncPlaybackState = () => {
      void updatePlaybackState();
    };

    syncPlaybackState();

    if (!audio) return;

    const playbackEvents: Array<keyof HTMLMediaElementEventMap> = [
      "play",
      "pause",
      "ended",
      "waiting",
      "stalled",
      "error",
    ];

    playbackEvents.forEach((event) => {
      audio.addEventListener(event, syncPlaybackState);
    });

    return () => {
      playbackEvents.forEach((event) => {
        audio.removeEventListener(event, syncPlaybackState);
      });
    };
  }, [audioRef, isPlaying, currentTrack?.id]);

  useEffect(() => {
    const actionHandlers: [
      string,
      (details?: { seekTime?: number | null }) => void,
    ][] = [
      [
        "play",
        () => {
          playPauseWithDedupe(audioRef.current, "play");
        },
      ],
      [
        "pause",
        () => {
          playPauseWithDedupe(audioRef.current, "pause");
        },
      ],
      [
        "previoustrack",
        () => {
          skipWithDedupe(-1);
        },
      ],
      [
        "nexttrack",
        () => {
          skipWithDedupe(1);
        },
      ],
      [
        "seekto",
        (details) => {
          if (details?.seekTime !== undefined && details?.seekTime !== null) {
            useMusicStore.getState().seek(details.seekTime);
          }
        },
      ],
      // 锁屏/灵动岛的快进快退按钮：iOS 默认步长 15s，Android 通知栏同样映射到这两个动作
      [
        "seekforward",
        () => {
          const { currentAudioTime, duration, seek } = useMusicStore.getState();
          const target = Math.min(
            currentAudioTime + SEEK_STEP_SECONDS,
            duration > 0 ? duration : currentAudioTime + SEEK_STEP_SECONDS
          );
          seek(target);
        },
      ],
      [
        "seekbackward",
        () => {
          const { currentAudioTime, seek } = useMusicStore.getState();
          seek(Math.max(currentAudioTime - SEEK_STEP_SECONDS, 0));
        },
      ],
    ];

    // 自定义按钮仅原生端支持，Web 端 setActionHandler 遇到未知 action 会抛错
    if (IS_NATIVE) {
      const customActionHandlers: [CustomAction, () => void][] = [
        [
          "like",
          () => {
            const state = useMusicStore.getState();
            const track = state.queue[state.currentIndex];
            if (!track) return;
            if (state.isFavorite(track.id)) {
              state.removeFromFavorites(track.id);
            } else {
              state.addToFavorites(track);
            }
          },
        ],
        [
          "playmode",
          () => {
            const state = useMusicStore.getState();
            // 与应用内 handleModeToggle 保持一致：列表循环 → 单曲循环 → 随机 → 列表循环
            if (!state.isShuffle && !state.isRepeat) state.toggleRepeat();
            else if (state.isRepeat) {
              state.toggleRepeat();
              state.toggleShuffle();
            } else state.toggleShuffle();
          },
        ],
      ];
      actionHandlers.push(...customActionHandlers);
    }

    for (const [action, handler] of actionHandlers) {
      try {
        MediaSession.setActionHandler(
          { action } as ActionHandlerOptions,
          handler
        );
      } catch (e) {
        logger.error(
          "MediaSession",
          `Failed to set action handler for ${action}`,
          e
        );
      }
    }
  }, [audioRef]);

  // iOS 原生壳在 MPRemoteCommandCenter 上收到切歌时注入调用，绕开 WebKit 路由失效
  useEffect(() => {
    window.__oneMusicSkip = (delta: number) => skipWithDedupe(delta);
    return () => {
      delete window.__oneMusicSkip;
    };
  }, []);

  // iOS 原生壳的播放/暂停命令（锁屏中键、线控、蓝牙）注入调用
  useEffect(() => {
    window.__oneMusicPlayPause = (action: PlayPauseAction = "toggle") => {
      playPauseWithDedupe(audioRef.current, action);
    };
    return () => {
      delete window.__oneMusicPlayPause;
    };
  }, [audioRef]);

  // iOS 锁屏/CarPlay 数据源：原生 MPNowPlayingInfoCenter 不依赖 WKWebView
  // MediaSession，曲目信息、播放状态与进度全部经 OneMusicMedia 插件推送。
  useEffect(() => {
    if (!IS_NATIVE || !isOneMusicMediaSupported()) return;
    if (!currentTrack) return;

    const pushNowPlaying = () => {
      const audio = audioRef.current;
      void OneMusicMedia.setNowPlaying({
        title: currentTrack.name || "Unknown Track",
        artist: currentTrack.artist?.join("/") || "Unknown Artist",
        album: currentTrack.album || "",
        playbackState: audio && !audio.paused ? "playing" : "paused",
        elapsedTime: audio?.currentTime ?? undefined,
        duration:
          audio && Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : undefined,
        artwork: sanitizedArtwork,
      }).catch((e) =>
        logger.error("MediaSession", "OneMusicMedia setNowPlaying error:", e)
      );
    };

    const playbackEvents: Array<keyof HTMLMediaElementEventMap> = [
      "play",
      "pause",
      "ended",
      "waiting",
      "stalled",
      "error",
    ];
    playbackEvents.forEach((event) => {
      audioRef.current?.addEventListener(event, pushNowPlaying);
    });
    pushNowPlaying();

    // 播放进度：约 1s 节流推一次，锁屏进度条与快进快退依赖它
    const positionTimer = window.setInterval(pushNowPlaying, 1000);

    return () => {
      window.clearInterval(positionTimer);
      playbackEvents.forEach((event) => {
        audioRef.current?.removeEventListener(event, pushNowPlaying);
      });
    };
  }, [currentTrack, sanitizedArtwork, audioRef]);

  // CarPlay 车机列表数据同步与点播回投
  const queue = useMusicStore((s) => s.queue);
  const currentIndex = useMusicStore((s) => s.currentIndex);
  const history = useHistoryStore((s) => s.history);

  useEffect(() => {
    window.__oneMusicCarPlaySelect = (list, index) => {
      const musicState = useMusicStore.getState();
      musicState.setUserGesture();
      if (list === "queue") {
        if (index >= 0 && index < musicState.queue.length) {
          musicState.setCurrentIndexAndPlay(index);
        }
        return;
      }
      if (list === "favorites") {
        const activeFavs = musicState.favorites.filter((t) => !t.is_deleted);
        const track = activeFavs[index];
        if (track) musicState.playTrackAsNext(track);
        return;
      }
      if (list === "history") {
        const track = useHistoryStore.getState().history[index];
        if (track) musicState.playTrackAsNext(track);
      }
    };
    return () => {
      delete window.__oneMusicCarPlaySelect;
    };
  }, []);

  useEffect(() => {
    if (!IS_NATIVE || typeof OneMusicMedia.setCarPlayData !== "function") {
      return;
    }
    const toItems = (tracks: typeof queue) =>
      tracks.slice(0, 50).map((t) => ({
        id: t.id,
        source: t.source,
        title: t.name || "Unknown Track",
        artist: t.artist?.join("/") || "Unknown Artist",
        album: t.album || "",
      }));

    const activeFavorites = favorites.filter((t) => !t.is_deleted);
    void OneMusicMedia.setCarPlayData({
      queue: toItems(queue),
      favorites: toItems(activeFavorites),
      history: toItems(history),
      currentIndex,
    }).catch((e) =>
      logger.error("MediaSession", "OneMusicMedia setCarPlayData error:", e)
    );
  }, [queue, currentIndex, favorites, history]);
}
