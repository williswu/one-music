import UIKit
import Capacitor
import AVFoundation

/// 注册应用内原生插件；不放在 capacitor.config.json，避免 cap sync 覆盖。
private final class OneMusicBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(OneMusicMediaPlugin())
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        // WKWebView 的 MediaSession 只为 .playback 类别的音频发布锁屏/灵动岛
        // 播控命令；不设类别时会话停留在 .soloAmbient，锁屏只剩 ±10s 快进快退。
        try? AVAudioSession.sharedInstance().setCategory(.playback, options: [.duckOthers])
        try? AVAudioSession.sharedInstance().setActive(true)

        window = UIWindow(windowScene: windowScene)
        let rootVC = OneMusicBridgeViewController()
        window?.rootViewController = rootVC
        window?.makeKeyAndVisible()

        OneMusicMediaPlugin.sharedWebView = rootVC.webView
        MediaCommandBridge.shared.attach(webView: rootVC.webView)

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
