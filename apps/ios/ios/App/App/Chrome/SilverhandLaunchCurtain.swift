import UIKit

/// Seamless cold-launch curtain that continues `LaunchScreen.storyboard` pixel-for-pixel
/// until the first real native surface or WebView page is ready. While waiting, a calm,
/// curved luminance wave glides top-to-bottom across the Brandmark on the GPU.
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

/// Renders the vector `Brandmark` at solid 1.0 ink (matching `LaunchScreen.storyboard`
/// on frame 0) and sweeps a softly curved sinusoidal luminance ribbon top-to-bottom
/// with subtle lateral phase drift so the wave gently undulates across the mark.
@MainActor
private final class BrandmarkWaveView: UIView {
  private static let waveAnimationKey = "silverhand.brandmarkCurvedLuminanceWave"
  private static let markSize: CGFloat = 72
  private static let waveWidth: CGFloat = 144
  private static let waveHeight: CGFloat = 96
  private static let startPosition = CGPoint(x: 72, y: -48)
  private static let endPosition = CGPoint(x: 24, y: 120)
  private static let waveStartDelay: CFTimeInterval = 0.12
  private static let sweepDuration: CFTimeInterval = 2.15
  private static let cycleDuration: CFTimeInterval = 2.55

  /// Cached smooth sinusoidal wave ribbon rendered once as a template alpha image
  /// so UIKit automatically tints it to `.systemBackground` across Light/Dark mode.
  private static let waveTemplateImage: UIImage? = {
    let width = Int(waveWidth)
    let height = Int(waveHeight)
    let bytesPerPixel = 4
    let bytesPerRow = width * bytesPerPixel
    var pixels = [UInt8](repeating: 0, count: width * height * bytesPerPixel)

    let centerY = Double(height) * 0.5
    let wavelength = 96.0
    let amplitude = 9.5
    let halfBand = 28.0
    let peakAttenuation = 0.74

    for x in 0..<width {
      let waveY = centerY + amplitude * sin((Double(x) / wavelength) * 2.0 * .pi)
      for y in 0..<height {
        let dy = abs(Double(y) - waveY)
        guard dy < halfBand else { continue }
        let t = dy / halfBand
        let bell = 0.5 * (1.0 + cos(.pi * t))
        let alpha = UInt8(min(255.0, max(0.0, (bell * peakAttenuation * 255.0).rounded())))
        let offset = y * bytesPerRow + x * bytesPerPixel
        pixels[offset] = alpha
        pixels[offset + 1] = alpha
        pixels[offset + 2] = alpha
        pixels[offset + 3] = alpha
      }
    }

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    let cgImage: CGImage? = pixels.withUnsafeMutableBytes { buffer in
      guard let baseAddress = buffer.baseAddress,
        let context = CGContext(
          data: baseAddress,
          width: width,
          height: height,
          bitsPerComponent: 8,
          bytesPerRow: bytesPerRow,
          space: colorSpace,
          bitmapInfo: bitmapInfo.rawValue
        )
      else {
        return nil
      }
      return context.makeImage()
    }
    return cgImage.map { UIImage(cgImage: $0).withRenderingMode(.alwaysTemplate) }
  }()

  private let baseImageView: UIImageView = {
    let view = UIImageView(image: UIImage(named: "Brandmark"))
    view.contentMode = .scaleAspectFit
    view.tintColor = .label
    return view
  }()

  private let waveOverlayView: UIView = {
    let view = UIView()
    view.clipsToBounds = true
    return view
  }()

  private let maskImageView: UIImageView = {
    let view = UIImageView(image: UIImage(named: "Brandmark"))
    view.contentMode = .scaleAspectFit
    return view
  }()

  private let waveImageView: UIImageView = {
    let view = UIImageView(image: BrandmarkWaveView.waveTemplateImage)
    view.contentMode = .scaleToFill
    view.tintColor = .systemBackground
    return view
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false

    addSubview(baseImageView)
    addSubview(waveOverlayView)
    waveOverlayView.addSubview(waveImageView)
    waveOverlayView.mask = maskImageView

    waveImageView.bounds = CGRect(x: 0, y: 0, width: Self.waveWidth, height: Self.waveHeight)
    waveImageView.layer.position = Self.startPosition
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    baseImageView.frame = bounds
    waveOverlayView.frame = bounds
    maskImageView.frame = bounds
  }

  func startWave() {
    guard !UIAccessibility.isReduceMotionEnabled else { return }
    guard waveImageView.layer.animation(forKey: Self.waveAnimationKey) == nil else { return }

    let sweep = CABasicAnimation(keyPath: "position")
    sweep.fromValue = NSValue(cgPoint: Self.startPosition)
    sweep.toValue = NSValue(cgPoint: Self.endPosition)
    sweep.duration = Self.sweepDuration
    sweep.timingFunction = CAMediaTimingFunction(controlPoints: 0.37, 0.0, 0.63, 1.0)

    let group = CAAnimationGroup()
    group.animations = [sweep]
    group.duration = Self.cycleDuration
    group.repeatCount = .infinity
    group.beginTime = CACurrentMediaTime() + Self.waveStartDelay
    group.isRemovedOnCompletion = false
    waveImageView.layer.add(group, forKey: Self.waveAnimationKey)
  }

  func stopWave() {
    waveImageView.layer.removeAnimation(forKey: Self.waveAnimationKey)
  }
}
