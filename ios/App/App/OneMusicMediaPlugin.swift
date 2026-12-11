import Foundation
import Capacitor
import MediaPlayer
import UIKit

/// 锁屏 / CarPlay 播控的原生数据源。
///
/// WKWebView 的 MediaSession 在 WKWebView 里注册远程命令不稳定：切歌命令时有时无、
/// 启用状态受 WebKit 内部状态牵制（真机曾出现按钮存在但置灰）。这里把锁屏需要的
/// 数据（MPNowPlayingInfoCenter）与命令（MPRemoteCommandCenter）全部收归原生：
/// JS 经本插件把曲目信息、播放状态、进度推过来，命令回调经 window.__oneMusicSkip /
/// __oneMusicPlayPause 回投 WebView（JS 侧 500ms 去重，双通道不重复触发）。
/// CarPlay 的 CPNowPlayingTemplate 镜像的正是 MPNowPlayingInfoCenter，同样受益。
struct CarPlayTrack: Equatable {
    let id: String
    let source: String
    let title: String
    let artist: String
    let album: String
}

@objc(OneMusicMediaPlugin)
class OneMusicMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OneMusicMediaPlugin"
    public let jsName = "OneMusicMedia"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setNowPlaying", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCarPlayData", returnType: CAPPluginReturnPromise)
    ]

    private var commandsEnabled = false
    private var cachedArtworkUrl: String?
    private var cachedArtwork: MPMediaItemArtwork?
    private var inFlightArtworkUrl: String?

    /// SceneDelegate 在 attach 时注入的 webview；插件实例与命令生命周期分离，
    /// 命令回调需要它来回投 JS。
    static weak var sharedWebView: WKWebView?

    /// CarPlay 共享列表数据（主线程读写）
    static var carPlayQueue: [CarPlayTrack] = []
    static var carPlayFavorites: [CarPlayTrack] = []
    static var carPlayHistory: [CarPlayTrack] = []
    static var carPlayCurrentIndex: Int = 0
    static var onCarPlayDataUpdated: (() -> Void)?

    override func load() {
        enableCommands()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
    }

    @objc func setNowPlaying(_ call: CAPPluginCall) {
        var info: [String: Any] = [:]

        if let title = call.getString("title"), !title.isEmpty {
            info[MPMediaItemPropertyTitle] = title
        }
        if let artist = call.getString("artist"), !artist.isEmpty {
            info[MPMediaItemPropertyArtist] = artist
        }
        if let album = call.getString("album"), !album.isEmpty {
            info[MPMediaItemPropertyAlbumTitle] = album
        }

        if let elapsed = call.getDouble("elapsedTime") {
            info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
        }
        if let duration = call.getDouble("duration"), duration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = duration
        }
        let playing = call.getString("playbackState") == "playing"
        info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? 1.0 : 0.0

        let urlString = call.getArray("artwork", JSObject.self)?.first?["src"] as? String

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }

            if let urlString, !urlString.isEmpty {
                if urlString == self.cachedArtworkUrl, let cached = self.cachedArtwork {
                    info[MPMediaItemPropertyArtwork] = cached
                } else if self.inFlightArtworkUrl != urlString, let url = URL(string: urlString) {
                    self.inFlightArtworkUrl = urlString
                    self.fetchArtwork(url) { [weak self] image in
                        guard let self else { return }
                        if self.inFlightArtworkUrl == urlString {
                            self.inFlightArtworkUrl = nil
                        }
                        guard let image else { return }
                        let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                        self.cachedArtworkUrl = urlString
                        self.cachedArtwork = artwork
                        var latest = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? info
                        latest[MPMediaItemPropertyArtwork] = artwork
                        MPNowPlayingInfoCenter.default().nowPlayingInfo = latest
                    }
                }
            } else {
                self.cachedArtworkUrl = nil
                self.cachedArtwork = nil
            }

            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            // 有正在播放信息即保持切歌/播放键可用，不依赖 WebKit 的启用状态
            self.refreshCommandState(hasNowPlaying: true)
            call.resolve()
        }
    }

    private func fetchArtwork(_ url: URL, completion: @escaping (UIImage?) -> Void) {
        URLSession.shared.dataTask(with: url) { data, _, _ in
            let image = data.flatMap(UIImage.init(data:))
            DispatchQueue.main.async { completion(image) }
        }.resume()
    }

    // MARK: - 命令

    private func enableCommands() {
        guard !commandsEnabled else { return }
        commandsEnabled = true

        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.skip(1)
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.skip(-1)
            return .success
        }
        // play/pause/toggle：锁屏与线控的中键事件；toggle 同时覆盖蓝牙 AVRCP
        center.playCommand.addTarget { [weak self] _ in
            self?.playPause("play")
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.playPause("pause")
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.playPause("toggle")
            return .success
        }
    }

    @objc private func appDidBecomeActive() {
        DispatchQueue.main.async { [weak self] in
            self?.refreshCommandState(
                hasNowPlaying: MPNowPlayingInfoCenter.default().nowPlayingInfo != nil
            )
        }
    }

    /// WebKit 会在它认为会话空闲时把命令置灰；这里按"是否有正在播放信息"重设。
    private func refreshCommandState(hasNowPlaying: Bool) {
        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = hasNowPlaying
        center.previousTrackCommand.isEnabled = hasNowPlaying
        center.playCommand.isEnabled = hasNowPlaying
        center.pauseCommand.isEnabled = hasNowPlaying
        center.togglePlayPauseCommand.isEnabled = hasNowPlaying
    }

    private func skip(_ delta: Int) {
        inject("window.__oneMusicSkip && window.__oneMusicSkip(\(delta))")
    }

    private func playPause(_ action: String) {
        inject("window.__oneMusicPlayPause && window.__oneMusicPlayPause('\(action)')")
    }

    @objc func setCarPlayData(_ call: CAPPluginCall) {
        let parseList: (String) -> [CarPlayTrack] = { key in
            guard let items = call.getArray(key, JSObject.self) else { return [] }
            return items.compactMap { item in
                guard let id = item["id"] as? String else { return nil }
                return CarPlayTrack(
                    id: id,
                    source: item["source"] as? String ?? "",
                    title: item["title"] as? String ?? "Unknown Track",
                    artist: item["artist"] as? String ?? "Unknown Artist",
                    album: item["album"] as? String ?? ""
                )
            }
        }

        let queue = parseList("queue")
        let favorites = parseList("favorites")
        let history = parseList("history")
        let currentIndex = call.getInt("currentIndex") ?? 0

        DispatchQueue.main.async {
            OneMusicMediaPlugin.carPlayQueue = queue
            OneMusicMediaPlugin.carPlayFavorites = favorites
            OneMusicMediaPlugin.carPlayHistory = history
            OneMusicMediaPlugin.carPlayCurrentIndex = currentIndex
            OneMusicMediaPlugin.onCarPlayDataUpdated?()
            call.resolve()
        }
    }

    static func selectCarPlayItem(list: String, index: Int) {
        DispatchQueue.main.async {
            let script = "window.__oneMusicCarPlaySelect && window.__oneMusicCarPlaySelect('\(list)', \(index))"
            OneMusicMediaPlugin.sharedWebView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func inject(_ script: String) {
        DispatchQueue.main.async { [weak self] in
            let webView = self?.webView ?? self?.bridge?.webView ?? OneMusicMediaPlugin.sharedWebView
            webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }
}