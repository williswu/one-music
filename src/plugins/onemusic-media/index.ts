import { registerPlugin } from "@capacitor/core";

/**
 * iOS 原生锁屏/CarPlay 播控数据源（仅 iOS 原生实现）。
 *
 * WKWebView 的 MediaSession 远程命令注册不稳定（切歌键时有时无、置灰），
 * 原生 OneMusicMediaPlugin 自行维护 MPNowPlayingInfoCenter 并在
 * MPRemoteCommandCenter 上挂命令，回调经 window.__oneMusicSkip /
 * __oneMusicPlayPause 回投 WebView。JS 只需把曲目信息、播放状态与进度
 * 推给 setNowPlaying；Web / Android 无实现，调用前必须过 isOneMusicMediaSupported()。
 */
export interface CarPlayTrackItem {
  id: string;
  source: string;
  title: string;
  artist: string;
  album?: string;
}

export interface OneMusicMediaPlugin {
  /** 推送锁屏播控信息；重复调用幂等覆盖 */
  setNowPlaying(options: {
    title: string;
    artist?: string;
    album?: string;
    playbackState: "playing" | "paused";
    /** 当前播放位置（秒），用于锁屏进度与快进快退 */
    elapsedTime?: number;
    /** 音频总时长（秒） */
    duration?: number;
    /** 封面图，与 MediaSession artwork 同构 */
    artwork?: { src: string }[];
  }): Promise<void>;

  /** 推送 CarPlay 车机列表数据（队列 / 我喜欢 / 最近播放） */
  setCarPlayData?(options: {
    queue: CarPlayTrackItem[];
    favorites: CarPlayTrackItem[];
    history: CarPlayTrackItem[];
    currentIndex: number;
  }): Promise<void>;
}

const OneMusicMedia = registerPlugin<OneMusicMediaPlugin>("OneMusicMedia");

/** 原生方法是否存在：Web 端与未同步原生时插件代理方法为 undefined，直接调用会同步抛 TypeError */
export function isOneMusicMediaSupported(): boolean {
  const probe = OneMusicMedia as Partial<OneMusicMediaPlugin>;
  return typeof probe.setNowPlaying === "function";
}

export { OneMusicMedia };
