@objc(AddOneSceneDelegate)
final class AddOneSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var delegate: AppDelegate? { UIApplication.shared.delegate as? AppDelegate }

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
             options connectionOptions: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene, let delegate,
          let factory = delegate.reactNativeFactory else { return }

    let mainWindow = UIWindow(windowScene: scene)
    window = mainWindow
    // React Native and Expo modules still look up the app delegate's window.
    delegate.window = mainWindow
    var options = delegate.pendingLaunchOptions ?? [:]
    delegate.pendingLaunchOptions = nil
    if let context = connectionOptions.urlContexts.first {
      options[.url] = context.url
    } else if let activity = connectionOptions.userActivities.first(where: { $0.webpageURL != nil }) {
      options[.url] = activity.webpageURL
    }
    factory.startReactNative(withModuleName: "main", in: mainWindow, launchOptions: options)
    mainWindow.makeKeyAndVisible()
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      _ = delegate?.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = delegate?.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    delegate?.applicationDidBecomeActive(UIApplication.shared)
  }
  func sceneWillResignActive(_ scene: UIScene) {
    delegate?.applicationWillResignActive(UIApplication.shared)
  }
  func sceneWillEnterForeground(_ scene: UIScene) {
    delegate?.applicationWillEnterForeground(UIApplication.shared)
  }
  func sceneDidEnterBackground(_ scene: UIScene) {
    delegate?.applicationDidEnterBackground(UIApplication.shared)
  }
  func sceneDidDisconnect(_ scene: UIScene) {
    if delegate?.window === window { delegate?.window = nil }
    window = nil
  }
}
