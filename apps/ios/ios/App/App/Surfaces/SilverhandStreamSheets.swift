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
  private let entryURL: URL
  private let allowedOrigin: String
  private let allowedPathPrefix: String
  private let closeLabel: String
  private let onDismiss: () -> Void
  private var webView: WKWebView!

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

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let target = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    if Self.originKey(for: target) == allowedOrigin && target.path.hasPrefix(allowedPathPrefix) {
      decisionHandler(.allow)
    } else {
      decisionHandler(.cancel)
    }
  }

  private static func originKey(for url: URL) -> String {
    let scheme = (url.scheme ?? "").lowercased()
    let host = (url.host ?? "").lowercased()
    let port = url.port.map { ":\($0)" } ?? ""
    return "\(scheme)://\(host)\(port)"
  }

  private static func ticketPrefix(for url: URL) -> String {
    let parts = url.path.split(separator: "/", omittingEmptySubsequences: true)
    if parts.count >= 3 && parts[0] == "artifacts" && parts[1] == "t" {
      return "/artifacts/t/\(parts[2])/"
    }
    return url.deletingLastPathComponent().path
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
