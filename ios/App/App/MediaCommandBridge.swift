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
        // WebKit 可能把命令置灰（锁屏按钮随之消失），这里显式保持可用
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true
    }

    private func skip(_ delta: Int) {
        // 事件到达即重新启用，防止 WebKit 在会话切换时再次置灰
        let center = MPRemoteCommandCenter.shared()
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true

        webView?.evaluateJavaScript("window.__oneMusicSkip && window.__oneMusicSkip(\(delta))", completionHandler: nil)
    }
}
