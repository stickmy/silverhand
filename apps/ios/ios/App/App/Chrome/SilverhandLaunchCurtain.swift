import UIKit

/// Seamless cold-launch curtain that continues `LaunchScreen.storyboard` pixel-for-pixel
/// until the first real native surface or WebView page is ready. While waiting, a soft
/// top-to-bottom luminance wave sweeps across the Brandmark on the GPU instead of showing
/// a generic spinner.
@MainActor
final class LaunchCurtainView: UIView {
  private static let brandmarkSize: CGFloat = 72
  private static let fallbackTimeout: TimeInterval = 6.0
  private static let dismissDuration: TimeInterval = 0.20

  private let brandmarkWaveView = BrandmarkWaveView()
  private var fallbackWorkItem: DispatchWorkItem?
  private var dismissed = false
  var onDismissed: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemBackground
    isUserInteractionEnabled = true
    accessibilityIdentifier = "silverhand.launchCurtain"

    brandmarkWaveView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(brandmarkWaveView)

    NSLayoutConstraint.activate([
      brandmarkWaveView.centerXAnchor.constraint(equalTo: centerXAnchor),
      brandmarkWaveView.centerYAnchor.constraint(equalTo: centerYAnchor),
      brandmarkWaveView.widthAnchor.constraint(equalToConstant: Self.brandmarkSize),
      brandmarkWaveView.heightAnchor.constraint(equalToConstant: Self.brandmarkSize),
    ])

    scheduleFallback()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && !dismissed {
      brandmarkWaveView.startWave()
    }
  }

  private func scheduleFallback() {
    let fallback = DispatchWorkItem { [weak self] in
      self?.dismiss(animated: true)
    }
    fallbackWorkItem = fallback
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.fallbackTimeout, execute: fallback)
  }

  func dismiss(animated: Bool = true) {
    guard !dismissed else { return }
    dismissed = true
    fallbackWorkItem?.cancel()
    fallbackWorkItem = nil
    isUserInteractionEnabled = false

    let finish = { [weak self] in
      guard let self else { return }
      self.brandmarkWaveView.stopWave()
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

/// Renders the vector `Brandmark` through a `CAGradientLayer` whose alpha trough glides
/// smoothly from top to bottom. Starts at solid 1.0 ink so frame 0 matches
/// `LaunchScreen.storyboard` with zero jump.
@MainActor
private final class BrandmarkWaveView: UIView {
  private static let waveAnimationKey = "silverhand.brandmarkLuminanceWave"
  private static let startLocations: [NSNumber] = [-1.0, -0.75, -0.50, -0.25, 0.0]
  private static let endLocations: [NSNumber] = [1.0, 1.25, 1.50, 1.75, 2.0]
  private static let waveStartDelay: CFTimeInterval = 0.12
  private static let sweepDuration: CFTimeInterval = 1.25
  private static let cycleDuration: CFTimeInterval = 1.55

  override class var layerClass: AnyClass {
    CAGradientLayer.self
  }

  private var gradientLayer: CAGradientLayer {
    layer as! CAGradientLayer
  }

  private let maskImageView: UIImageView = {
    let view = UIImageView(image: UIImage(named: "Brandmark"))
    view.contentMode = .scaleAspectFit
    return view
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    gradientLayer.startPoint = CGPoint(x: 0.5, y: 0.0)
    gradientLayer.endPoint = CGPoint(x: 0.5, y: 1.0)
    gradientLayer.locations = Self.startLocations
    mask = maskImageView
    updateColors()
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    maskImageView.frame = bounds
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if previous?.hasDifferentColorAppearance(comparedTo: traitCollection) == true {
      updateColors()
    }
  }

  private func updateColors() {
    let ink = UIColor.label.resolvedColor(with: traitCollection)
    gradientLayer.colors = [
      ink.cgColor,
      ink.withAlphaComponent(0.68).cgColor,
      ink.withAlphaComponent(0.24).cgColor,
      ink.withAlphaComponent(0.68).cgColor,
      ink.cgColor,
    ]
  }

  func startWave() {
    guard !UIAccessibility.isReduceMotionEnabled else { return }
    guard gradientLayer.animation(forKey: Self.waveAnimationKey) == nil else { return }

    let sweep = CABasicAnimation(keyPath: "locations")
    sweep.fromValue = Self.startLocations
    sweep.toValue = Self.endLocations
    sweep.duration = Self.sweepDuration
    sweep.timingFunction = CAMediaTimingFunction(controlPoints: 0.42, 0.0, 0.58, 1.0)

    let group = CAAnimationGroup()
    group.animations = [sweep]
    group.duration = Self.cycleDuration
    group.repeatCount = .infinity
    group.beginTime = CACurrentMediaTime() + Self.waveStartDelay
    group.isRemovedOnCompletion = false
    gradientLayer.add(group, forKey: Self.waveAnimationKey)
  }

  func stopWave() {
    gradientLayer.removeAnimation(forKey: Self.waveAnimationKey)
  }
}
