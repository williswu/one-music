import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  sanitizeMediaSessionArtworkUrl,
  useMediaSessionIntegration,
} from "./useMediaSessionIntegration";
import { useMusicStore } from "@/store/music-store";

vi.mock("@/lib/storage-adapter", () => ({
  idbStorage: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

const mediaSessionMocks = vi.hoisted(() => ({
  setMetadata: vi.fn().mockResolvedValue(undefined),
  setPlaybackState: vi.fn().mockResolvedValue(undefined),
  setActionHandler: vi.fn(),
  setActionState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@jofr/capacitor-media-session", () => ({
  MediaSession: {
    setMetadata: mediaSessionMocks.setMetadata,
    setPlaybackState: mediaSessionMocks.setPlaybackState,
    setActionHandler: mediaSessionMocks.setActionHandler,
    setActionState: mediaSessionMocks.setActionState,
  },
}));

const onemusicMediaMocks = vi.hoisted(() => ({
  setNowPlaying: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/plugins/onemusic-media", () => ({
  OneMusicMedia: {
    setNowPlaying: onemusicMediaMocks.setNowPlaying,
  },
  isOneMusicMediaSupported: () => true,
}));

// 原生端会 fetch 封面做有效性校验（prefetchArtwork），jsdom 环境统一 mock 成有效
const originalFetch = globalThis.fetch;

const configMocks = vi.hoisted(() => ({ isNative: false }));

vi.mock("@/lib/api/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/config")>()),
  get IS_NATIVE() {
    return configMocks.isNative;
  },
}));

describe("useMediaSessionIntegration", () => {
  const originalOnLine = navigator.onLine;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    configMocks.isNative = false;
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: true,
    });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => "image/jpeg" },
    }) as unknown as typeof fetch;

    useMusicStore.setState({
      queue: [],
      currentIndex: 0,
      isPlaying: false,
      isShuffle: false,
      isRepeat: false,
      favorites: [],
    });
  });

  afterEach(() => {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: originalOnLine,
    });
    globalThis.fetch = originalFetch;
  });

  const renderHook = async (coverUrl: string | null | undefined) => {
    const audio = document.createElement("audio");
    const audioRef = {
      current: audio,
    } as React.RefObject<HTMLAudioElement | null>;

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    function TestHarness() {
      useMediaSessionIntegration(audioRef, coverUrl);
      return null;
    }

    await act(async () => {
      root.render(<TestHarness />);
      await Promise.resolve();
    });

    return () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };
  };

  it("sanitizes http artwork URL to https", () => {
    expect(sanitizeMediaSessionArtworkUrl("http://image.test/cover.jpg")).toBe(
      "https://image.test/cover.jpg"
    );
  });

  it("drops unsafe artwork URL", () => {
    expect(sanitizeMediaSessionArtworkUrl("javascript:alert(1)")).toBeNull();
    expect(
      sanitizeMediaSessionArtworkUrl("http://localhost:3000/cover.jpg")
    ).toBeNull();
  });

  it("passes sanitized artwork when URL is safe", async () => {
    useMusicStore.setState({
      queue: [
        {
          id: "1",
          name: "Song",
          artist: ["Artist"],
          album: "Album",
          pic_id: "pic-1",
          url_id: "url-1",
          lyric_id: "lyric-1",
          source: "joox",
        },
      ],
      currentIndex: 0,
      hasUserGesture: true,
    });

    const cleanup = await renderHook("http://image.test/cover.jpg");

    expect(mediaSessionMocks.setMetadata).toHaveBeenCalledWith({
      title: "Song",
      artist: "Artist",
      album: "Album",
      artwork: [{ src: "https://image.test/cover.jpg" }],
    });

    cleanup();
  });

  it("drops artwork when URL is unsafe", async () => {
    useMusicStore.setState({
      queue: [
        {
          id: "2",
          name: "Web Song",
          artist: ["Web Artist"],
          album: "Web Album",
          pic_id: "pic-2",
          url_id: "url-2",
          lyric_id: "lyric-2",
          source: "joox",
        },
      ],
      currentIndex: 0,
      hasUserGesture: true,
    });

    const cleanup = await renderHook("http://localhost:3000/web-cover.jpg");

    expect(mediaSessionMocks.setMetadata).toHaveBeenCalledWith({
      title: "Web Song",
      artist: "Web Artist",
      album: "Web Album",
      artwork: [],
    });

    cleanup();
  });

  it("skips metadata update when there is no current track", async () => {
    const cleanup = await renderHook("https://image.test/cover.jpg");

    expect(mediaSessionMocks.setMetadata).not.toHaveBeenCalled();

    cleanup();
  });

  describe("通知栏自定义按钮", () => {
    const track = {
      id: "song-1",
      name: "Song",
      artist: ["Artist"],
      album: "Album",
      pic_id: "pic-1",
      url_id: "url-1",
      lyric_id: "lyric-1",
      source: "joox" as const,
    };

    const registeredActions = () =>
      mediaSessionMocks.setActionHandler.mock.calls.map(
        (call) => call[0].action
      );

    const handlerFor = (action: string) => {
      const call = mediaSessionMocks.setActionHandler.mock.calls.find(
        (c) => c[0].action === action
      );
      return call?.[1] as (() => void) | undefined;
    };

    const renderNative = async () => {
      configMocks.isNative = true;
      useMusicStore.setState({
        queue: [track],
        currentIndex: 0,
        hasUserGesture: true,
        isShuffle: false,
        isRepeat: false,
        favorites: [],
      });
      return renderHook(null);
    };

    it("原生端注册 like 与 playmode 动作", async () => {
      const cleanup = await renderNative();

      expect(registeredActions()).toEqual(
        expect.arrayContaining(["like", "playmode"])
      );

      cleanup();
    });

    it("Web 端不注册自定义动作", async () => {
      configMocks.isNative = false;
      useMusicStore.setState({ queue: [track], currentIndex: 0 });
      const cleanup = await renderHook(null);

      expect(registeredActions()).not.toContain("like");
      expect(registeredActions()).not.toContain("playmode");
      expect(mediaSessionMocks.setActionState).not.toHaveBeenCalled();

      cleanup();
    });

    it("按下 like 时切换当前曲目收藏状态", async () => {
      const cleanup = await renderNative();

      act(() => handlerFor("like")?.());
      expect(useMusicStore.getState().favorites).toHaveLength(1);

      act(() => handlerFor("like")?.());
      expect(useMusicStore.getState().favorites[0].is_deleted).toBe(true);

      cleanup();
    });

    it("按下 playmode 时与应用内保持同一套循环顺序", async () => {
      const cleanup = await renderNative();

      // 列表循环 → 单曲循环
      act(() => handlerFor("playmode")?.());
      expect(useMusicStore.getState()).toMatchObject({
        isRepeat: true,
        isShuffle: false,
      });

      // 单曲循环 → 随机播放
      act(() => handlerFor("playmode")?.());
      expect(useMusicStore.getState()).toMatchObject({
        isRepeat: false,
        isShuffle: true,
      });

      // 随机播放 → 列表循环
      act(() => handlerFor("playmode")?.());
      expect(useMusicStore.getState()).toMatchObject({
        isRepeat: false,
        isShuffle: false,
      });

      cleanup();
    });

    it("把按钮状态同步给原生层", async () => {
      const cleanup = await renderNative();

      expect(mediaSessionMocks.setActionState).toHaveBeenCalledWith({
        action: "like",
        active: false,
      });
      expect(mediaSessionMocks.setActionState).toHaveBeenCalledWith({
        action: "playmode",
        mode: "list",
      });

      // 播放模式变化后同步，用于切换通知栏按钮图标
      act(() => useMusicStore.setState({ isRepeat: true }));
      expect(mediaSessionMocks.setActionState).toHaveBeenCalledWith({
        action: "playmode",
        mode: "repeat",
      });

      cleanup();
    });
  });

  describe("锁屏/灵动岛快进快退", () => {
    const seekHandlerFor = (action: string) => {
      const call = mediaSessionMocks.setActionHandler.mock.calls.find(
        (c) => c[0].action === action
      );
      return call?.[1] as
        | ((details?: { seekTime?: number | null }) => void)
        | undefined;
    };

    const setupSeekState = () => {
      useMusicStore.setState({
        queue: [
          {
            id: "s1",
            name: "S",
            artist: ["A"],
            album: "Al",
            pic_id: "p",
            url_id: "u",
            lyric_id: "l",
            source: "netease",
          },
        ],
        currentIndex: 0,
        currentAudioTime: 60,
        duration: 180,
        seekTargetTime: -1,
      });
    };

    it("注册 seekforward 与 seekbackward 动作", async () => {
      const cleanup = await renderHook(null);

      expect(
        mediaSessionMocks.setActionHandler.mock.calls.map((c) => c[0].action)
      ).toEqual(expect.arrayContaining(["seekforward", "seekbackward"]));

      cleanup();
    });

    it("快进 15 秒，不超过时长", async () => {
      const cleanup = await renderHook(null);
      setupSeekState();

      act(() => seekHandlerFor("seekforward")?.());
      expect(useMusicStore.getState().seekTargetTime).toBe(75);

      useMusicStore.setState({ currentAudioTime: 175 });
      act(() => seekHandlerFor("seekforward")?.());
      expect(useMusicStore.getState().seekTargetTime).toBe(180);

      cleanup();
    });

    it("快退 15 秒，不早于 0", async () => {
      const cleanup = await renderHook(null);
      setupSeekState();

      act(() => seekHandlerFor("seekbackward")?.());
      expect(useMusicStore.getState().seekTargetTime).toBe(45);

      useMusicStore.setState({ currentAudioTime: 5 });
      act(() => seekHandlerFor("seekbackward")?.());
      expect(useMusicStore.getState().seekTargetTime).toBe(0);

      cleanup();
    });
  });

  describe("原生壳注入切歌（window.__oneMusicSkip）", () => {
    const track = (id: string) => ({
      id,
      name: `S-${id}`,
      artist: ["A"],
      album: "Al",
      pic_id: id,
      url_id: id,
      lyric_id: id,
      source: "netease" as const,
    });

    it("注入入口切下一首/上一首，500ms 内重复触发被去重", async () => {
      const cleanup = await renderHook(null);
      useMusicStore.setState({
        queue: [track("a"), track("b"), track("c")],
        currentIndex: 1,
      });

      expect(typeof window.__oneMusicSkip).toBe("function");

      act(() => window.__oneMusicSkip?.(1));
      expect(useMusicStore.getState().currentIndex).toBe(2);

      // 原生注入与 MediaSession 动作可能同时到达，去重防止跳两首
      act(() => window.__oneMusicSkip?.(1));
      expect(useMusicStore.getState().currentIndex).toBe(2);

      cleanup();
      expect(window.__oneMusicSkip).toBeUndefined();
    });
  });

  describe("iOS 原生锁屏数据源（OneMusicMedia）", () => {
    const track = {
      id: "s1",
      name: "S",
      artist: ["A"],
      album: "Al",
      pic_id: "p",
      url_id: "u",
      lyric_id: "l",
      source: "netease" as const,
    };

    it("原生端把曲目信息与播放状态推给 OneMusicMedia", async () => {
      configMocks.isNative = true;
      useMusicStore.setState({
        queue: [track],
        currentIndex: 0,
        hasUserGesture: true,
      });

      const cleanup = await renderHook(null);

      expect(onemusicMediaMocks.setNowPlaying).toHaveBeenCalledWith({
        title: "S",
        artist: "A",
        album: "Al",
        playbackState: "paused",
        elapsedTime: 0,
        duration: undefined,
        artwork: [],
      });

      cleanup();
    });

    it("播放状态变化后再次推送", async () => {
      configMocks.isNative = true;
      useMusicStore.setState({
        queue: [track],
        currentIndex: 0,
        hasUserGesture: true,
      });

      const audio = document.createElement("audio");
      const audioRef = {
        current: audio,
      } as React.RefObject<HTMLAudioElement | null>;

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      function TestHarness() {
        useMediaSessionIntegration(audioRef, null);
        return null;
      }
      await act(async () => {
        root.render(<TestHarness />);
        await Promise.resolve();
      });

      onemusicMediaMocks.setNowPlaying.mockClear();
      // jsdom 的 detached audio.play() 不改变 paused 状态，直接置为播放态再派发事件
      Object.defineProperty(audio, "paused", { value: false });
      act(() => {
        audio.dispatchEvent(new Event("play"));
      });
      expect(onemusicMediaMocks.setNowPlaying).toHaveBeenCalledWith(
        expect.objectContaining({ playbackState: "playing" })
      );

      act(() => {
        root.unmount();
      });
      container.remove();
    });

    it("Web 端不推送 OneMusicMedia", async () => {
      configMocks.isNative = false;
      useMusicStore.setState({
        queue: [track],
        currentIndex: 0,
        hasUserGesture: true,
      });

      const cleanup = await renderHook(null);

      expect(onemusicMediaMocks.setNowPlaying).not.toHaveBeenCalled();

      cleanup();
    });
  });

  describe("原生壳注入播放/暂停（window.__oneMusicPlayPause）", () => {
    it("暂停时注入播放，播放时注入暂停，且 500ms 内重复触发被去重", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
      try {
        const audio = document.createElement("audio");
        const playSpy = vi.spyOn(audio, "play").mockResolvedValue(undefined);
        const pauseSpy = vi.spyOn(audio, "pause");
        const audioRef = {
          current: audio,
        } as React.RefObject<HTMLAudioElement | null>;

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        function TestHarness() {
          useMediaSessionIntegration(audioRef, null);
          return null;
        }
        await act(async () => {
          root.render(<TestHarness />);
          await Promise.resolve();
        });

        expect(typeof window.__oneMusicPlayPause).toBe("function");

        // 暂停态 → 播放
        act(() => window.__oneMusicPlayPause?.("play"));
        expect(playSpy).toHaveBeenCalledTimes(1);

        // 500ms 内重复 pause 被去重
        Object.defineProperty(audio, "paused", {
          configurable: true,
          value: false,
        });
        act(() => window.__oneMusicPlayPause?.("pause"));
        expect(pauseSpy).not.toHaveBeenCalled();

        // 超过 500ms 后注入暂停生效
        vi.advanceTimersByTime(600);
        act(() => window.__oneMusicPlayPause?.("pause"));
        expect(pauseSpy).toHaveBeenCalledTimes(1);

        act(() => {
          root.unmount();
        });
        container.remove();
        expect(window.__oneMusicPlayPause).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
