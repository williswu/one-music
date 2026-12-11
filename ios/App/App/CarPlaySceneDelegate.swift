import UIKit
import CarPlay

/// CarPlay 车机端场景：提供「播放队列 / 我喜欢 / 最近播放」三栏浏览与点播，
/// 点击任意歌曲即回投 WebView 播放并切入系统 CPNowPlayingTemplate。
/// 生效前提：com.apple.developer.carplay-audio entitlement（付费开发者账号申请）。
class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {

    private var interfaceController: CPInterfaceController?
    private lazy var queueTemplate: CPListTemplate = {
        let tpl = CPListTemplate(title: "播放队列", sections: [])
        tpl.tabTitle = "播放队列"
        tpl.tabImage = UIImage(systemName: "music.note.list")
        tpl.emptyViewTitleVariants = ["暂无播放队列"]
        tpl.emptyViewSubtitleVariants = ["在手机端播放歌曲后将同步显示"]
        return tpl
    }()

    private lazy var favoritesTemplate: CPListTemplate = {
        let tpl = CPListTemplate(title: "我喜欢", sections: [])
        tpl.tabTitle = "我喜欢"
        tpl.tabImage = UIImage(systemName: "heart.fill")
        tpl.emptyViewTitleVariants = ["暂无收藏歌曲"]
        tpl.emptyViewSubtitleVariants = ["在手机端点击喜欢后将显示在这里"]
        return tpl
    }()

    private lazy var historyTemplate: CPListTemplate = {
        let tpl = CPListTemplate(title: "最近播放", sections: [])
        tpl.tabTitle = "最近播放"
        tpl.tabImage = UIImage(systemName: "clock")
        tpl.emptyViewTitleVariants = ["暂无播放记录"]
        tpl.emptyViewSubtitleVariants = ["听过的歌曲将显示在这里"]
        return tpl
    }()

    private lazy var tabBarTemplate: CPTabBarTemplate = {
        CPTabBarTemplate(templates: [queueTemplate, favoritesTemplate, historyTemplate])
    }()

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didConnect interfaceController: CPInterfaceController
    ) {
        self.interfaceController = interfaceController
        refreshAllLists()

        OneMusicMediaPlugin.onCarPlayDataUpdated = { [weak self] in
            self?.refreshAllLists()
        }

        interfaceController.setRootTemplate(
            tabBarTemplate,
            animated: false,
            completion: nil
        )
    }

    func templateApplicationScene(
        _ templateApplicationScene: CPTemplateApplicationScene,
        didDisconnect interfaceController: CPInterfaceController,
        from window: CPWindow
    ) {
        OneMusicMediaPlugin.onCarPlayDataUpdated = nil
        self.interfaceController = nil
    }

    private func refreshAllLists() {
        queueTemplate.updateSections(
            buildSections(
                tracks: OneMusicMediaPlugin.carPlayQueue,
                listKey: "queue",
                activeIndex: OneMusicMediaPlugin.carPlayCurrentIndex
            )
        )
        favoritesTemplate.updateSections(
            buildSections(
                tracks: OneMusicMediaPlugin.carPlayFavorites,
                listKey: "favorites",
                activeIndex: nil
            )
        )
        historyTemplate.updateSections(
            buildSections(
                tracks: OneMusicMediaPlugin.carPlayHistory,
                listKey: "history",
                activeIndex: nil
            )
        )
    }

    private func buildSections(
        tracks: [CarPlayTrack],
        listKey: String,
        activeIndex: Int?
    ) -> [CPListSection] {
        guard !tracks.isEmpty else { return [] }
        let items: [CPListItem] = tracks.enumerated().map { idx, track in
            let item = CPListItem(text: track.title, detailText: track.artist)
            if let activeIndex, idx == activeIndex {
                item.isPlaying = true
            }
            item.handler = { [weak self] _, completion in
                OneMusicMediaPlugin.selectCarPlayItem(list: listKey, index: idx)
                self?.pushNowPlayingIfNeeded()
                completion()
            }
            return item
        }
        return [CPListSection(items: items)]
    }

    private func pushNowPlayingIfNeeded() {
        guard let ic = interfaceController else { return }
        if ic.topTemplate === CPNowPlayingTemplate.shared { return }
        ic.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
    }
}
