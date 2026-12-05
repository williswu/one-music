import UIKit
import WebKit
import MediaPlayer

/// 锁屏/灵动岛切歌的原生兜底通道。
///
/// 背景：WKWebView 的 MediaSession 对 skipToNext/skipToPrevious 的命令注册不稳定
/// （iOS 版本间行为变化会导致锁屏只剩 ±10s 快进快退按钮，或按键事件不送达 JS）。
/// 这里直接在 MPRemoteCommandCenter 上挂原生 target 并强制启用命令，收到事件后
/// evaluateJavaScript 调用 window.__oneMusicSkip。JS 侧与 MediaSession 动作共用
/// 500ms 去重，两条通道同时到达也只切一首。
///
/// 主通道现为 OneMusicMediaPlugin（原生维护 MPNowPlayingInfoCenter 并统一回调）；
/// 本 bridge 保留为插件不可用时的兜底——两条通道都挂 target 时 JS 侧去重兜住重复。
final class MediaCommandBridge {

    static let shared = MediaCommandBridge()

    private weak var webView: WKWebView?
    private var registered = false

    private init() {}

    func attach(webView: WKWebView?) {
        self.webView = webView
        guard !registered else { return }
        registered = true

        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.skip(1)
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.skip(-1)
            return .success
        }
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true
    }

    private func skip(_ delta: Int) {
        // 事件到达即重新启用，防止 WebKit 在会话切换时再次置灰
        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true

        webView?.evaluateJavaScript(
            "window.__oneMusicSkip && window.__oneMusicSkip(\(delta))",
            completionHandler: nil
        )
    }
}