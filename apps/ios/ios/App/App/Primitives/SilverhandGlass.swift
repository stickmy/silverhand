import UIKit

/// Shared iOS 26 Liquid Glass helpers, base64 `@3x` image decoding, and
/// reusable floating glass capsule / template glyph primitives.
@MainActor
enum SilverhandGlass {
  static func makeEffect() -> UIVisualEffect {
    if #available(iOS 26.0, *) {
      return UIGlassEffect(style: .regular)
    }
    return UIBlurEffect(style: .systemChromeMaterial)
  }

  nonisolated static func imageFromBase64At3x(_ base64: String) -> UIImage? {
    guard let data = Data(base64Encoded: base64) else {
      return nil
    }
    return UIImage(data: data, scale: 3)
  }
}

/// Untinted iOS 26 Liquid Glass capsule (`UIGlassEffect(style: .regular)`) with
/// automatic flat-glass recovery when re-entering view after being hidden/off-window.
@MainActor
final class LiquidGlassCapsuleView: UIView {
  enum Axis {
    case horizontal
    case vertical
  }

  private let axis: Axis
  private let effectView: UIVisualEffectView
  private var glassStale = false

  var contentView: UIView {
    effectView.contentView
  }

  override var isHidden: Bool {
    didSet {
      if isHidden {
        glassStale = true
      } else if window != nil && glassStale {
        rebuildGlass()
      }
    }
  }

  init(axis: Axis = .horizontal) {
    self.axis = axis
    effectView = UIVisualEffectView(effect: SilverhandGlass.makeEffect())
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    clipsToBounds = false
    backgroundColor = .clear

    effectView.translatesAutoresizingMaskIntoConstraints = false
    effectView.clipsToBounds = true
    effectView.layer.cornerCurve = .continuous
    if #unavailable(iOS 26.0) {
      effectView.layer.borderWidth = 1.0 / UIScreen.main.scale
      effectView.layer.borderColor = UIColor.separator.cgColor
    }
    addSubview(effectView)
    NSLayoutConstraint.activate([
      effectView.topAnchor.constraint(equalTo: topAnchor),
      effectView.bottomAnchor.constraint(equalTo: bottomAnchor),
      effectView.leadingAnchor.constraint(equalTo: leadingAnchor),
      effectView.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let side = axis == .horizontal ? bounds.height : bounds.width
    effectView.layer.cornerRadius = max(0, side / 2)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      glassStale = true
    } else if !isHidden && glassStale {
      rebuildGlass()
    }
  }

  func rebuildGlass() {
    if #available(iOS 26.0, *) {
      effectView.effect = nil
      effectView.effect = UIGlassEffect(style: .regular)
    }
    glassStale = false
  }
}

/// Native vector template glyphs compiled from `packages/app-ui/src/icons` into `Assets.xcassets/Glyphs`.
@MainActor
enum BarGlyphs {
  private static var images: [String: UIImage] = [:]

  /// Resolves `identifier` synchronously at `size` points as a template image.
  static func image(_ identifier: String, size: CGFloat = 20) -> UIImage? {
    guard !identifier.isEmpty else {
      return nil
    }
    let key = "\(size):\(identifier)"
    if let cached = images[key] {
      return cached
    }

    guard var assetImage = UIImage(named: "Glyphs/\(identifier)") else {
      return nil
    }
    if assetImage.size != CGSize(width: size, height: size) {
      let bounds = CGRect(x: 0, y: 0, width: size, height: size)
      let format = UIGraphicsImageRendererFormat.preferred()
      format.opaque = false
      assetImage = UIGraphicsImageRenderer(size: bounds.size, format: format).image { _ in
        assetImage.draw(in: bounds)
      }
    }
    let templated = assetImage.withRenderingMode(.alwaysTemplate)
    cache(templated, forKey: key)
    return templated
  }

  private static func cache(_ image: UIImage, forKey key: String) {
    if images.count > 128 {
      images.removeAll()
    }
    images[key] = image
  }

  static func item(for action: BarAction, onTap: @escaping (String) -> Void) -> UIBarButtonItem {
    let item = UIBarButtonItem(
      image: image(action.icon), primaryAction: UIAction { _ in onTap(action.id) })
    // The bar draws the image; the title is what the system's overflow menu
    // lists when a crowded bar folds items into it.
    item.title = action.label
    item.accessibilityLabel = action.accessibilityLabel ?? action.label
    item.isSelected = action.selected
    // The system selection, in ink: the accent colour is the brand's, not a
    // toggle state.
    item.tintColor = .label
    if action.dot, #available(iOS 26.0, *) { item.badge = .indicator() }
    return item
  }

  /// One fixed group per web capsule: the system draws each as one glass capsule.
  @available(iOS 16.0, *)
  static func groups(_ items: [[UIBarButtonItem]]) -> [UIBarButtonItemGroup] {
    items.map { UIBarButtonItemGroup.fixedGroup(representativeItem: nil, items: $0) }
  }
}
