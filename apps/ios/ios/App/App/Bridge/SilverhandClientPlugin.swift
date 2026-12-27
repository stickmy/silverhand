import Capacitor
import SilverhandNative
import UIKit
import WebKit

@MainActor
final class SilverhandDeepLinkQueue {
  static let shared = SilverhandDeepLinkQueue()

  private var pendingURL: String?
  private var subscribed = false
  var onURL: ((String) -> Void)?

  func enqueue(_ url: String) {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    if subscribed, let onURL {
      onURL(trimmed)
    } else {
      pendingURL = trimmed
    }
  }

  func consume() -> String? {
    subscribed = true
    let next = pendingURL
    pendingURL = nil
    return next
  }

  func setPending(_ url: String?) {
    if let url = url?.trimmingCharacters(in: .whitespacesAndNewlines), !url.isEmpty {
      subscribed = false
      pendingURL = url
    } else {
      pendingURL = nil
    }
  }
}

@objc(SilverhandClientPlugin)
public final class SilverhandClientPlugin: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "SilverhandClientPlugin"
  public let jsName = "SilverhandClient"
  public let pluginMethods: [CAPPluginMethod] = [
    "getProfile", "saveProfile", "clearProfile", "authState", "serverInfo", "authenticate",
    "passwordRecovery", "previewInvite", "consumePendingDeepLink", "setPendingDeepLink",
    "logout", "request",
    "upload",
    "openSocket", "sendSocket", "closeSocket", "openExternal", "appVersion",
    "navigationCommand", "navigationDidCommitPage", "navigationReset",
    "navigationBadges", "navigationAvatar", "overlayCutouts", "setLocale", "titlebar",
    "titlebarEndSearch", "pageBar", "composerSync", "composerRemove", "composerSetText",
    "composerReleaseFiles",
    "messageStreamLayout", "messageStreamSync", "messageStreamRemove", "messageStreamSelectText",
    "chatListSync", "chatListRemove", "mePageSync", "mePageRemove", "navRailSync", "navRailRemove",
    "channelHeaderSync", "channelHeaderRemove", "selectionBarSync",
    "selectionBarRemove", "bannerShow", "toastShow", "toastDismiss", "releaseNoticeShow",
    "releaseNoticeDismiss", "sharePng", "previewPng",
    "previewHtml", "previewArtifactUrl", "previewMedia", "saveAttachment", "avatarMakerEdit", "authScreenShow", "authScreenHide",
    "filterSheetShow", "filterSheetHide", "confirmDialogShow", "createSheetShow",
    "createSheetHide", "projectSettingsSheetShow", "projectSettingsSheetHide", "modalSheetShow",
    "modalSheetHide", "contextMenuAvailable", "contextMenuShow",
  ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

  @MainActor private var session: ClientSession?
  /// The current value of each state event (bar metrics, the fold). A page
  /// loaded again (logout, a new server) listens anew while native still
  /// holds the same value, so every new listener gets it first.
  @MainActor private var states: [String: [String: Any]] = [:]
  private var observers: [NSObjectProtocol] = []

  @MainActor lazy var authScreen: AuthScreenPresenter = {
    let presenter = AuthScreenPresenter()
    presenter.onEvent = { [weak self] event in self?.notifyListeners("authScreen", data: event) }
    return presenter
  }()

  @MainActor lazy var filterSheet: FilterSheetPresenter = {
    let presenter = FilterSheetPresenter()
    presenter.onEvent = { [weak self] event in self?.notifyListeners("filterSheet", data: event) }
    return presenter
  }()

  @MainActor lazy var createSheet: CreateSheetPresenter = {
    let presenter = CreateSheetPresenter()
    presenter.onEvent = { [weak self] event in self?.notifyListeners("createSheet", data: event) }
    return presenter
  }()

  @MainActor lazy var projectSettingsSheet: ProjectSettingsSheetPresenter = {
    let presenter = ProjectSettingsSheetPresenter()
    presenter.onEvent = { [weak self] event in
      self?.notifyListeners("projectSettingsSheet", data: event)
    }
    return presenter
  }()

  @MainActor lazy var modalSheet: ModalSheetPresenter = {
    let presenter = ModalSheetPresenter()
    presenter.onEvent = { [weak self] event in self?.notifyListeners("modalSheet", data: event) }
    return presenter
  }()

  @MainActor func publishState(_ event: String, _ data: [String: Any]) {
    states[event] = data
    notifyListeners(event, data: data)
  }

  public override func addEventListener(_ eventName: String, listener: CAPPluginCall) {
    super.addEventListener(eventName, listener: listener)
    Task { @MainActor in
      if let data = states[eventName] { notifyListeners(eventName, data: data) }
    }
  }

  public override func load() {
    StagedUploadStore.shared.cleanupAll()
    Task { @MainActor [weak self] in
      SilverhandDeepLinkQueue.shared.onURL = { [weak self] url in
        self?.notifyListeners("deepLink", data: ["url": url])
      }
    }
    observers.append(
      NotificationCenter.default.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        Task { @MainActor in self?.session?.setActive(false) }
      })
    observers.append(
      NotificationCenter.default.addObserver(
        forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        Task { @MainActor in
          self?.session?.setActive(true)
          self?.notifyListeners("foreground", data: [:])
        }
      })
    observers.append(
      NotificationCenter.default.addObserver(
        forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main
      ) { [weak self] notification in
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        else { return }
        Task { @MainActor in
          guard let self, let window = self.bridge?.viewController?.view.window else { return }
          let keyboard = window.convert(frame, from: window.screen.coordinateSpace)
          let overlap = window.bounds.intersection(keyboard)
          let docked = !overlap.isNull && overlap.height > 0
            && keyboard.maxY >= window.bounds.maxY
          self.notifyListeners("keyboardChanged", data: ["docked": docked])
        }
      })
    Task { @MainActor [weak self] in
      try? self?.client().prewarmAuthState()
    }
  }

  deinit {
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  // MARK: - Shared Helpers

  /// Dispatches in FIFO order on the main queue (`DispatchQueue.main.async`
  /// preserves bridge call ordering where separate `Task` hops need not).
  func onMain(_ work: @escaping @MainActor () -> Void) {
    DispatchQueue.main.async {
      MainActor.assumeIsolated(work)
    }
  }

  func decodeJSON<T: Decodable>(_ type: T.Type, from call: CAPPluginCall, field: String = "json") -> T? {
    guard let json = call.getString(field) else {
      return nil
    }
    return try? JSONDecoder().decode(type, from: Data(json.utf8))
  }

  @MainActor func ensureMediaDownload() {
    if SilverhandMediaCache.shared.download == nil {
      SilverhandMediaCache.shared.download = { [weak self] path in
        guard let self else { throw URLError(.cancelled) }
        return try await self.client().download(path: path)
      }
    }
    if SilverhandMediaCache.shared.authorizedMediaRequest == nil {
      SilverhandMediaCache.shared.authorizedMediaRequest = { [weak self] path in
        guard let self else { throw URLError(.cancelled) }
        return try self.client().authorizedMediaRequest(path: path)
      }
    }
  }

  @MainActor func client() throws -> ClientSession {
    if let session { return session }
    let client = try ClientSession(defaultServerURL: getConfig().getString("defaultServerURL"))
    client.onSocket = { [weak self] event in self?.notifyListeners("socket", data: event) }
    client.onInvalidated = { [weak self] in
      SilverhandMediaCache.shared.clearMemory()
      self?.navigationHost?.invalidate()
      self?.notifyListeners("sessionInvalidated", data: [:])
    }
    SilverhandMediaCache.shared.download = { [weak self] path in
      guard let self else { throw URLError(.cancelled) }
      return try await self.client().download(path: path)
    }
    SilverhandMediaCache.shared.authorizedMediaRequest = { [weak self] path in
      guard let self else { throw URLError(.cancelled) }
      return try self.client().authorizedMediaRequest(path: path)
    }
    session = client
    return client
  }

  private func run(
    _ call: CAPPluginCall,
    operation: @escaping @MainActor (ClientSession) async throws -> [String: Any]
  ) {
    Task { @MainActor in
      do { call.resolve(try await operation(client())) } catch {
        call.reject(error.localizedDescription)
      }
    }
  }

  // MARK: - Client Session & Network RPC

  @objc public func getProfile(_ call: CAPPluginCall) { run(call) { try $0.profile() } }

  @objc public func saveProfile(_ call: CAPPluginCall) {
    run(call) {
      let result = try await $0.saveProfile(call.getString("serverUrl") ?? "")
      self.navigationHost?.invalidate()
      return result
    }
  }

  @objc public func clearProfile(_ call: CAPPluginCall) {
    run(call) {
      let cleared = try $0.clearProfile()
      self.navigationHost?.invalidate()
      return ["cleared": cleared]
    }
  }

  @objc public func authState(_ call: CAPPluginCall) { run(call) { try await $0.authState() } }
  @objc public func serverInfo(_ call: CAPPluginCall) { run(call) { try await $0.serverInfo() } }

  @objc public func authenticate(_ call: CAPPluginCall) {
    run(call) {
      try await $0.authenticate(
        action: call.getString("action") ?? "", body: call.getString("body") ?? "{}")
    }
  }

  @objc public func passwordRecovery(_ call: CAPPluginCall) {
    run(call) {
      try await $0.passwordRecovery(
        action: call.getString("action") ?? "", body: call.getString("body") ?? "{}")
    }
  }

  @objc public func logout(_ call: CAPPluginCall) {
    run(call) {
      try await $0.logout()
      self.navigationHost?.invalidate()
      return [:]
    }
  }

  @objc public func request(_ call: CAPPluginCall) {
    run(call) {
      try await $0.proxy(
        path: call.getString("path") ?? "", method: call.getString("method") ?? "GET",
        body: call.getString("bodyText"),
        headers: call.getObject("headers") as? [String: String] ?? [:],
        binary: call.getString("responseType") == "arrayBuffer")
    }
  }

  @objc public func upload(_ call: CAPPluginCall) {
    let fields = (call.getArray("fields") as? [[String: Any]] ?? []).compactMap {
      field -> (name: String, value: String)? in
      guard let name = field["name"] as? String, let value = field["value"] as? String else {
        return nil
      }
      return (name, value)
    }
    var files: [ClientSession.UploadFile] = []
    for file in call.getArray("files") as? [[String: Any]] ?? [] {
      guard let fieldName = file["fieldName"] as? String,
        let filename = file["filename"] as? String
      else { continue }
      let contentType = file["contentType"] as? String ?? "application/octet-stream"
      if let nativeRef = file["nativeRef"] as? String {
        guard let url = StagedUploadStore.shared.resolve(nativeRef) else {
          call.reject("Staged upload file is no longer available")
          return
        }
        files.append(
          ClientSession.UploadFile(
            fieldName: fieldName, filename: filename, contentType: contentType, fileURL: url))
      } else if let base64 = file["base64"] as? String, let data = Data(base64Encoded: base64) {
        files.append(
          ClientSession.UploadFile(
            fieldName: fieldName, filename: filename, contentType: contentType, data: data))
      }
    }
    run(call) {
      try await $0.upload(path: call.getString("path") ?? "", fields: fields, files: files)
    }
  }

  @objc public func openSocket(_ call: CAPPluginCall) {
    run(call) {
      try $0.openSocket(id: call.getString("id") ?? "", url: call.getString("url") ?? "")
      return [:]
    }
  }

  @objc public func sendSocket(_ call: CAPPluginCall) {
    run(call) {
      try await $0.sendSocket(id: call.getString("id") ?? "", data: call.getString("data") ?? "")
      return [:]
    }
  }

  @objc public func closeSocket(_ call: CAPPluginCall) {
    run(call) {
      $0.closeSocket(id: call.getString("id") ?? "")
      return [:]
    }
  }

  @objc public func appVersion(_ call: CAPPluginCall) {
    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    call.resolve(["version": version ?? ""])
  }

  @objc public func openExternal(_ call: CAPPluginCall) {
    Task { @MainActor in
      guard let raw = call.getString("url"), let url = URL(string: raw),
        ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "")
      else {
        call.reject("Unsupported external URL")
        return
      }
      let opened = await UIApplication.shared.open(url, options: [:])
      if opened { call.resolve() } else { call.reject("Unable to open this URL") }
    }
  }

  @objc public func previewInvite(_ call: CAPPluginCall) {
    run(call) {
      try await $0.previewInvite(
        code: call.getString("code") ?? "",
        serverURL: call.getString("serverUrl"))
    }
  }

  @objc public func consumePendingDeepLink(_ call: CAPPluginCall) {
    onMain {
      let url = SilverhandDeepLinkQueue.shared.consume()
      call.resolve(["url": url ?? NSNull()])
    }
  }

  @objc public func setPendingDeepLink(_ call: CAPPluginCall) {
    let url = call.getString("url")
    onMain {
      SilverhandDeepLinkQueue.shared.setPending(url)
      call.resolve()
    }
  }
}

/// The page lays out against the window's top and bottom insets alone. The
/// tab's bars draw over it and the page clears them itself, so showing or
/// hiding a bar never reflows the pages kept beneath the one on screen.
final class PageWebView: WKWebView {
  override var safeAreaInsets: UIEdgeInsets {
    var insets = super.safeAreaInsets
    if let window {
      insets.top = window.safeAreaInsets.top
      insets.bottom = window.safeAreaInsets.bottom
    }
    return insets
  }
}

class SilverhandViewController: CAPBridgeViewController {
  weak var ownerNavigationController: SilverhandNavigationController?

  private struct Fold: Equatable {
    let axis: String
    let start, end: CGFloat
  }

  private struct BarMetrics: Equatable {
    let bottom, tabs: CGFloat
    let vertical: Bool
  }

  private let plugin = SilverhandClientPlugin()
  private var barMetrics: BarMetrics?
  // Last published value; the event fires only on change.
  private var fold: Fold?

  override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
    let view = PageWebView(frame: frame, configuration: configuration)
    view.tintColor = .label
    return view
  }

  override func capacitorDidLoad() {
    bridge?.registerPluginInstance(plugin)
    // Folding moves the division region without a layout pass, so a dialog
    // already open would keep its unfolded frame. Re-read on hinge changes.
    if #available(iOS 27.1, *) {
      view.addInteraction(
        UIHingeInteraction { [weak self] _, _ in
          DispatchQueue.main.async { self?.publishFold() }
        })
    }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    publishFold()
  }

  /// The active fold (iPhone Duo half open) as a band across the view,
  /// including the system margins around the crease. The band runs top to
  /// bottom when it is taller than wide.
  private func publishFold() {
    var next: Fold?
    if #available(iOS 27.1, *),
      let region = view.reservedRegions(kind: .division).first(where: { $0.isActive })
    {
      let band = region.frame
      let vertical = band.height > band.width
      next = Fold(
        axis: vertical ? "vertical" : "horizontal",
        start: vertical ? band.minX : band.minY,
        end: vertical ? band.maxX : band.maxY)
    }
    guard next != fold else { return }
    fold = next
    let data: [String: Any] = next.map { ["axis": $0.axis, "start": $0.start, "end": $0.end] } ?? [:]
    plugin.publishState("fold", data)
  }

  /// Where the page's bars end, for the page to clear them: `bottom` of the
  /// navigation bar (on iPhone Duo, of the title under it), the height of the
  /// view tabs under the bar, and whether the bars stand on a side edge
  /// (iPhone Duo).
  func publishBarMetrics(bottom: CGFloat, tabs: CGFloat, vertical: Bool) {
    let next = BarMetrics(bottom: bottom, tabs: tabs, vertical: vertical)
    guard next != barMetrics else { return }
    barMetrics = next
    plugin.publishState(
      "barMetrics", ["bottom": bottom, "tabs": tabs, "vertical": vertical])
  }
}

extension UITraitCollection {
  /// The side edge where iOS stands bars (iPhone Duo), or nil when they are
  /// horizontal.
  var tabBarEdge: NSDirectionalRectEdge? {
    guard #available(iOS 27.1, *) else { return nil }
    switch verticalBarEdge {
    case .leading: return .leading
    case .trailing: return .trailing
    default: return nil
    }
  }
}
