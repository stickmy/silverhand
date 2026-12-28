import UIKit
import WebKit

/// Isolated native HTML attachment viewer. Uses a fresh `nonPersistent()` data store
/// and `loadHTMLString(..., baseURL: nil)` (opaque origin) with the Web-injected CSP
/// so author HTML never accesses app cookies, credentials, or main WebView state.
@MainActor
final class HtmlAttachmentPreviewController: UIViewController, WKNavigationDelegate {
  private let html: String
  private let filename: String
  private let closeLabel: String
  private let shareLabel: String
  private let onDismiss: () -> Void
  private var webView: WKWebView!

  init(
    html: String,
    title: String,
    closeLabel: String,
    shareLabel: String,
    onDismiss: @escaping () -> Void
  ) {
    self.html = html
    self.filename = title
    self.closeLabel = closeLabel
    self.shareLabel = shareLabel
    self.onDismiss = onDismiss
    super.init(nibName: nil, bundle: nil)
    self.title = title
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.backgroundColor = .white
    webView.scrollView.maximumZoomScale = 5.0
    webView.scrollView.minimumZoomScale = 0.5
    webView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(webView)

    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])

    navigationItem.leftBarButtonItem = UIBarButtonItem(
      title: closeLabel,
      style: .plain,
      target: self,
      action: #selector(closeTapped)
    )
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: shareLabel,
      style: .plain,
      target: self,
      action: #selector(shareTapped)
    )

    webView.loadHTMLString(html, baseURL: nil)
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || navigationController?.isBeingDismissed == true {
      onDismiss()
    }
  }

  @objc private func closeTapped() {
    dismiss(animated: true)
  }

  @objc private func shareTapped() {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(
      filename.isEmpty ? "preview.html" : filename
    )
    try? html.data(using: .utf8)?.write(to: tmp, options: .atomic)
    let sheet = UIActivityViewController(activityItems: [tmp], applicationActivities: nil)
    sheet.popoverPresentationController?.barButtonItem = navigationItem.rightBarButtonItem
    present(sheet, animated: true)
  }

  // Block top-level navigation away from the opaque sandboxed document.
  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.navigationType == .other {
      decisionHandler(.allow)
    } else {
      decisionHandler(.cancel)
    }
  }

  static func present(
    html: String,
    title: String,
    closeLabel: String,
    shareLabel: String,
    from presenter: UIViewController,
    onDismiss: @escaping () -> Void
  ) {
    let vc = HtmlAttachmentPreviewController(
      html: html,
      title: title,
      closeLabel: closeLabel,
      shareLabel: shareLabel,
      onDismiss: onDismiss
    )
    let nav = UINavigationController(rootViewController: vc)
    nav.modalPresentationStyle = .pageSheet
    presenter.present(nav, animated: true)
  }
}

/// Isolated native viewer for ticket-scoped multi-file Artifact URLs (`/artifacts/t/<ticket>/*`).
/// Uses a fresh `.nonPersistent()` data store (zero shared app cookies/storage) and enforces
/// same-ticket prefix navigation locking alongside the server's `CSP: sandbox` response header.
@MainActor
final class ArtifactUrlPreviewController: UIViewController, WKNavigationDelegate {
  enum NavigationDecision: Equatable {
    case allow
    case openExternally
    case cancel
  }

  private let entryURL: URL
  private let allowedOrigin: String
  private let allowedPathPrefix: String
  private let closeLabel: String
  private let onDismiss: () -> Void
  private var webView: WKWebView!
  private var errorOverlay: UIView!
  private var errorLabel: UILabel!

  init(
    url: URL,
    title: String,
    closeLabel: String,
    onDismiss: @escaping () -> Void
  ) {
    self.entryURL = url
    self.allowedOrigin = Self.originKey(for: url)
    self.allowedPathPrefix = Self.ticketPrefix(for: url)
    self.closeLabel = closeLabel
    self.onDismiss = onDismiss
    super.init(nibName: nil, bundle: nil)
    self.title = title
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = true

    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.backgroundColor = .white
    webView.scrollView.maximumZoomScale = 5.0
    webView.scrollView.minimumZoomScale = 0.5
    webView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(webView)

    let overlay = UIView()
    overlay.backgroundColor = .systemBackground
    overlay.isHidden = true
    overlay.translatesAutoresizingMaskIntoConstraints = false

    let label = UILabel()
    label.text = NativeCopy.previewLoadFailed
    label.textColor = .secondaryLabel
    label.font = UIFont.preferredFont(forTextStyle: .subheadline)
    label.adjustsFontForContentSizeCategory = true
    label.textAlignment = .center
    label.numberOfLines = 0

    let retryButton = UIButton(type: .system)
    retryButton.setTitle(NativeCopy.retry, for: .normal)
    retryButton.titleLabel?.font = UIFont.preferredFont(forTextStyle: .headline)
    retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)

    let stack = UIStackView(arrangedSubviews: [label, retryButton])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    overlay.addSubview(stack)
    view.addSubview(overlay)

    self.errorOverlay = overlay
    self.errorLabel = label

    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

      overlay.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      overlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      overlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      overlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),

      stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
      stack.leadingAnchor.constraint(equalTo: overlay.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: overlay.trailingAnchor, constant: -24),
    ])

    navigationItem.leftBarButtonItem = UIBarButtonItem(
      title: closeLabel,
      style: .plain,
      target: self,
      action: #selector(closeTapped)
    )

    webView.load(URLRequest(url: entryURL))
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || navigationController?.isBeingDismissed == true {
      onDismiss()
    }
  }

  @objc private func closeTapped() {
    dismiss(animated: true)
  }

  @objc private func retryTapped() {
    errorOverlay.isHidden = true
    webView.load(URLRequest(url: entryURL))
  }

  private func showLoadError(_ message: String? = nil) {
    errorLabel.text = message ?? NativeCopy.previewLoadFailed
    errorOverlay.isHidden = false
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let target = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
    switch Self.navigationDecision(
      target: target,
      isMainFrame: isMainFrame,
      navigationType: navigationAction.navigationType,
      allowedOrigin: allowedOrigin,
      allowedPathPrefix: allowedPathPrefix
    ) {
    case .allow:
      decisionHandler(.allow)
    case .openExternally:
      decisionHandler(.cancel)
      UIApplication.shared.open(target, options: [:], completionHandler: nil)
    case .cancel:
      decisionHandler(.cancel)
    }
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if navigationResponse.isForMainFrame,
      let http = navigationResponse.response as? HTTPURLResponse,
      http.statusCode >= 400
    {
      showLoadError()
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    errorOverlay.isHidden = true
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
      return
    }
    // WebKit reports frame load interrupted when our navigationResponse policy cancels an HTTP error.
    if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
      return
    }
    showLoadError()
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
      return
    }
    showLoadError()
  }

  static func navigationDecision(
    target: URL,
    isMainFrame: Bool,
    navigationType: WKNavigationType,
    allowedOrigin: String,
    allowedPathPrefix: String
  ) -> NavigationDecision {
    let scheme = (target.scheme ?? "").lowercased()
    if !isMainFrame {
      let lower = target.absoluteString.lowercased()
      if lower == "about:blank" || lower == "about:srcdoc" || scheme == "blob" {
        return .allow
      }
    }
    if originKey(for: target) == allowedOrigin
      && pathMatchesPrefix(target.standardized.path, prefix: allowedPathPrefix)
    {
      return .allow
    }
    if navigationType == .linkActivated && ["http", "https", "mailto"].contains(scheme) {
      return .openExternally
    }
    return .cancel
  }

  static func pathMatchesPrefix(_ path: String, prefix: String) -> Bool {
    if path.hasPrefix(prefix) { return true }
    if prefix.count > 1 && prefix.hasSuffix("/") {
      return path == String(prefix.dropLast())
    }
    return false
  }

  static func originKey(for url: URL) -> String {
    let scheme = (url.scheme ?? "").lowercased()
    let host = (url.host ?? "").lowercased()
    let port = url.port.map { ":\($0)" } ?? ""
    return "\(scheme)://\(host)\(port)"
  }

  static func ticketPrefix(for url: URL) -> String {
    let parts = url.path.split(separator: "/", omittingEmptySubsequences: true)
    if parts.count >= 3 && parts[0] == "artifacts" && parts[1] == "t" {
      return "/artifacts/t/\(parts[2])/"
    }
    let dir = url.deletingLastPathComponent().path
    return dir.hasSuffix("/") ? dir : "\(dir)/"
  }

  static func present(
    url: URL,
    title: String,
    closeLabel: String,
    from presenter: UIViewController,
    onDismiss: @escaping () -> Void
  ) {
    let vc = ArtifactUrlPreviewController(
      url: url,
      title: title,
      closeLabel: closeLabel,
      onDismiss: onDismiss
    )
    let nav = UINavigationController(rootViewController: vc)
    nav.modalPresentationStyle = .pageSheet
    presenter.present(nav, animated: true)
  }
}

/// Read-only selectable text sheet invoked from the native message context menu's
/// "Select text" action, giving full native iOS selection handles without colliding
/// with `UICollectionView` scrolling or long-press menus.
@MainActor
final class TextSelectionSheetController: UIViewController {
  private let text: String
  private let closeLabel: String
  private let onDismiss: () -> Void

  init(text: String, title: String, closeLabel: String, onDismiss: @escaping () -> Void) {
    self.text = text
    self.closeLabel = closeLabel
    self.onDismiss = onDismiss
    super.init(nibName: nil, bundle: nil)
    self.title = title
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground

    let textView = UITextView()
    textView.isEditable = false
    textView.isSelectable = true
    textView.backgroundColor = .clear
    textView.textColor = .label
    textView.font = UIFont.preferredFont(forTextStyle: .body)
    textView.adjustsFontForContentSizeCategory = true
    textView.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 24, right: 16)
    textView.text = text
    textView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(textView)

    NSLayoutConstraint.activate([
      textView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      textView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      textView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      textView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])

    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: closeLabel,
      style: .done,
      target: self,
      action: #selector(closeTapped)
    )
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || navigationController?.isBeingDismissed == true {
      onDismiss()
    }
  }

  @objc private func closeTapped() {
    dismiss(animated: true)
  }

  static func present(
    text: String,
    title: String,
    closeLabel: String,
    from presenter: UIViewController,
    onDismiss: @escaping () -> Void
  ) {
    let vc = TextSelectionSheetController(
      text: text,
      title: title,
      closeLabel: closeLabel,
      onDismiss: onDismiss
    )
    let nav = UINavigationController(rootViewController: vc)
    nav.modalPresentationStyle = .pageSheet
    if let sheet = nav.sheetPresentationController {
      sheet.detents = [.medium(), .large()]
      sheet.prefersGrabberVisible = true
    }
    presenter.present(nav, animated: true)
  }
}
