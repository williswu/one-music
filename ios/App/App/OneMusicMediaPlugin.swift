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
@objc class OneMusicMediaPlugin: CAPPlugin {

    private var commandsEnabled = false

    /// SceneDelegate 在 attach 时注入的 webview；插件实例与命令生命周期分离，
    /// 命令回调需要它来回投 JS。
    static weak var sharedWebView: WKWebView?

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

        if let artwork = call.getObject("artwork") as? [[String: Any]],
           let urlString = artwork.first?["src"] as? String,
           let url = URL(string: urlString) {
            fetchArtwork(url) { image in
                guard let image else { return }
                var latest = info
                latest[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(
                    boundsSize: image.size
                ) { _ in image }
                MPNowPlayingInfoCenter.default().nowPlayingInfo = latest
            }
        }

        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        // 有正在播放信息即保持切歌/播放键可用，不依赖 WebKit 的启用状态
        refreshCommandState(hasNowPlaying: true)
        call.resolve()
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
            self?.togglePlayPause()
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.togglePlayPause()
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.togglePlayPause()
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

    private func togglePlayPause() {
        inject("window.__oneMusicPlayPause && window.__oneMusicPlayPause()")
    }

    private func inject(_ script: String) {
        let webView = OneMusicMediaPlugin.sharedWebView ?? self.webView
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }
}