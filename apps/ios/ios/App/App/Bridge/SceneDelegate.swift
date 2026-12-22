import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = SilverhandNavigationController()
        window?.makeKeyAndVisible()

        // Capture cold-start silverhand:// URLs directly because SilverhandNavigationController
        // hosts CAPBridgeViewController's view without calling addChild, so Capacitor's
        // viewDidAppear-based URL replay does not run.
        for context in connectionOptions.urlContexts {
            if context.url.scheme?.lowercased() == "silverhand" {
                SilverhandDeepLinkQueue.shared.enqueue(context.url.absoluteString)
            }
        }

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            if context.url.scheme?.lowercased() == "silverhand" {
                SilverhandDeepLinkQueue.shared.enqueue(context.url.absoluteString)
            }
        }
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
