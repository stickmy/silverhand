import UIKit

/// Seamless cold-launch curtain that continues `LaunchScreen.storyboard` pixel-for-pixel
/// until the first real native surface or WebView page is ready, eliminating the bare
/// white WebView flash while JS boots and authenticates.
@MainActor
final class LaunchCurtainView: UIView {
  private static let brandmarkSize: CGFloat = 72
  private static let indicatorDelay: TimeInterval = 0.35
  private static let fallbackTimeout: TimeInterval = 6.0
  private static let dismissDuration: TimeInterval = 0.20

  private let brandmarkView: UIImageView = {
    let view = UIImageView(image: UIImage(named: "Brandmark"))
    view.contentMode = .scaleAspectFit
    view.tintColor = .label
    view.translatesAutoresizingMaskIntoConstraints = false
    return view
  }()

  private let spinner: UIActivityIndicatorView = {
    let view = UIActivityIndicatorView(style: .medium)
    view.color = .tertiaryLabel
    view.alpha = 0
    view.hidesWhenStopped = false
    view.translatesAutoresizingMaskIntoConstraints = false
    return view
  }()

  private var indicatorWorkItem: DispatchWorkItem?
  private var fallbackWorkItem: DispatchWorkItem?
  private var dismissed = false
  var onDismissed: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemBackground
    isUserInteractionEnabled = true
    accessibilityIdentifier = "silverhand.launchCurtain"

    addSubview(brandmarkView)
    addSubview(spinner)

    NSLayoutConstraint.activate([
      brandmarkView.centerXAnchor.constraint(equalTo: centerXAnchor),
      brandmarkView.centerYAnchor.constraint(equalTo: centerYAnchor),
      brandmarkView.widthAnchor.constraint(equalToConstant: Self.brandmarkSize),
      brandmarkView.heightAnchor.constraint(equalToConstant: Self.brandmarkSize),

      spinner.centerXAnchor.constraint(equalTo: centerXAnchor),
      spinner.topAnchor.constraint(equalTo: brandmarkView.bottomAnchor, constant: 24),
    ])

    scheduleTimers()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  private func scheduleTimers() {
    let showIndicator = DispatchWorkItem { [weak self] in
      guard let self, !self.dismissed else { return }
      self.spinner.startAnimating()
      UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut]) {
        self.spinner.alpha = 1
      }
    }
    indicatorWorkItem = showIndicator
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.indicatorDelay, execute: showIndicator)

    let fallback = DispatchWorkItem { [weak self] in
      self?.dismiss(animated: true)
    }
    fallbackWorkItem = fallback
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.fallbackTimeout, execute: fallback)
  }

  func dismiss(animated: Bool = true) {
    guard !dismissed else { return }
    dismissed = true
    indicatorWorkItem?.cancel()
    indicatorWorkItem = nil
    fallbackWorkItem?.cancel()
    fallbackWorkItem = nil
    isUserInteractionEnabled = false

    let finish = { [weak self] in
      guard let self else { return }
      self.spinner.stopAnimating()
      self.removeFromSuperview()
      self.onDismissed?()
    }

    if !animated || UIAccessibility.isReduceMotionEnabled {
      finish()
      return
    }

    UIView.animate(
      withDuration: Self.dismissDuration,
      delay: 0,
      options: [.curveEaseOut, .allowUserInteraction]
    ) {
      self.alpha = 0
    } completion: { _ in
      finish()
    }
  }
}
