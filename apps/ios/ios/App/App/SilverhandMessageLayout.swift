import SilverhandNative
import UIKit

// MARK: - Bridging

extension StreamColor {
  var uiColor: UIColor { UIColor(red: r, green: g, blue: b, alpha: a) }
}

extension StreamFonts {
  /// UIFont-backed fonts (toll-free bridged to CTFont) so CoreText layout
  /// uses the exact system font, SF Mono, and tabular digits UIKit would.
  static let uiKit = StreamFonts { size, weight, italic, design in
    let w: UIFont.Weight
    switch weight {
    case .regular: w = .regular
    case .medium: w = .medium
    case .semibold: w = .semibold
    case .bold: w = .bold
    }
    var font: UIFont
    switch design {
    case .standard: font = .systemFont(ofSize: size, weight: w)
    case .monospaced: font = .monospacedSystemFont(ofSize: size, weight: w)
    case .monospacedDigits: font = .monospacedDigitSystemFont(ofSize: size, weight: w)
    }
    if italic {
      let traits = font.fontDescriptor.symbolicTraits.union(.traitItalic)
      if let desc = font.fontDescriptor.withSymbolicTraits(traits) {
        font = UIFont(descriptor: desc, size: size)
      }
    }
    return font as CTFont
  }
}

// MARK: - Canvas

/// One view that draws many precomputed text runs and shapes in a single
/// backing store (no per-paragraph views, no Auto Layout), and routes taps to
/// inline refs or rectangular tap regions.
final class StreamCanvasView: UIView, UIGestureRecognizerDelegate {
  enum Item {
    case text(TextLayout, CGPoint)
    case fill(CGRect, StreamColor, CGFloat)
    case stroke(CGRect, StreamColor, CGFloat, CGFloat, [CGFloat]?)
  }

  struct TapRegion {
    let rect: CGRect
    let action: () -> Void
  }

  var items: [Item] = [] {
    didSet { setNeedsDisplay() }
  }

  var taps: [TapRegion] = []
  var onTapRef: ((String, String) -> Void)?

  private lazy var tap: UITapGestureRecognizer = {
    let g = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
    g.cancelsTouchesInView = false
    g.delegate = self
    return g
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    contentMode = .redraw
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  override func draw(_ rect: CGRect) {
    guard let ctx = UIGraphicsGetCurrentContext() else { return }
    for item in items {
      switch item {
      case .text(let layout, let origin):
        guard CGRect(origin: origin, size: layout.size).insetBy(dx: -8, dy: -8).intersects(rect)
        else { continue }
        layout.draw(in: ctx, at: origin)
      case .fill(let r, let color, let radius):
        ctx.setFillColor(color.cgColor)
        if radius > 0 {
          ctx.addPath(
            CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil))
          ctx.fillPath()
        } else {
          ctx.fill(r)
        }
      case .stroke(let r, let color, let width, let radius, let dash):
        ctx.saveGState()
        ctx.setStrokeColor(color.cgColor)
        ctx.setLineWidth(width)
        if let dash { ctx.setLineDash(phase: 0, lengths: dash) }
        ctx.addPath(
          CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil))
        ctx.strokePath()
        ctx.restoreGState()
      }
    }
  }

  private func refTarget(at point: CGPoint) -> StreamRefTarget? {
    guard onTapRef != nil else { return nil }
    for item in items {
      guard case .text(let layout, let origin) = item else { continue }
      let frame = CGRect(origin: origin, size: layout.size).insetBy(dx: -6, dy: -6)
      guard frame.contains(point) else { continue }
      if let target = layout.refTarget(at: CGPoint(x: point.x - origin.x, y: point.y - origin.y)) {
        return target
      }
    }
    return nil
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch)
    -> Bool
  {
    let point = touch.location(in: self)
    if refTarget(at: point) != nil { return true }
    return taps.contains { $0.rect.contains(point) }
  }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    let point = gesture.location(in: self)
    if let target = refTarget(at: point) {
      onTapRef?(target.refKind, target.id)
      return
    }
    taps.first { $0.rect.contains(point) }?.action()
  }
}

// MARK: - List layout

/// Collection layout with exact row heights from `StreamListGeometry`.
/// No estimation, so content size, prepend compensation, and scroll-to-bottom
/// are single exact computations.
final class StreamListLayout: UICollectionViewLayout {
  private(set) var geometry = StreamListGeometry()

  func setGeometry(_ next: StreamListGeometry) {
    geometry = next
    invalidateLayout()
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: collectionView?.bounds.width ?? 0, height: geometry.totalHeight)
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]?
  {
    guard let collectionView, collectionView.numberOfSections > 0 else { return [] }
    let width = collectionView.bounds.width
    let available = collectionView.numberOfItems(inSection: 0)
    return geometry.indices(in: rect.minY, rect.maxY).compactMap { idx in
      guard idx < available else { return nil }
      let attrs = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: idx, section: 0))
      attrs.frame = geometry.frame(at: idx, width: width)
      return attrs
    }
  }

  override func layoutAttributesForItem(at indexPath: IndexPath)
    -> UICollectionViewLayoutAttributes?
  {
    let attrs = UICollectionViewLayoutAttributes(forCellWith: indexPath)
    let width = collectionView?.bounds.width ?? 0
    if indexPath.item < geometry.count {
      attrs.frame = geometry.frame(at: indexPath.item, width: width)
    } else {
      attrs.frame = CGRect(x: 0, y: geometry.totalHeight, width: width, height: 0)
    }
    return attrs
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    newBounds.width != collectionView?.bounds.width
  }
}

// MARK: - Glyphs

enum StreamGlyphs {
  /// Exact `ThreadIcon` glyph (`packages/app-ui/src/icons/glyphs.ts`): round 1:1
  /// speech bubble with two text lines on a 24x24 grid, 2px round stroke.
  static let thread: UIImage = {
    let side: CGFloat = 12.5
    let s = side / 24.0
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * s, y: y * s) }
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: side, height: side))
    return renderer.image { _ in
      let bubble = UIBezierPath()
      bubble.move(to: p(12, 22))
      bubble.addCurve(to: p(22, 12), controlPoint1: p(17.5228, 22), controlPoint2: p(22, 17.5228))
      bubble.addCurve(to: p(12, 2), controlPoint1: p(22, 6.47715), controlPoint2: p(17.5228, 2))
      bubble.addCurve(to: p(2, 12), controlPoint1: p(6.47715, 2), controlPoint2: p(2, 6.47715))
      bubble.addCurve(
        to: p(3.04346, 16.4525), controlPoint1: p(2, 13.5997), controlPoint2: p(2.37562, 15.1116))
      bubble.addCurve(
        to: p(3.17712, 17.6006), controlPoint1: p(3.22094, 16.8088),
        controlPoint2: p(3.28001, 17.2161))
      bubble.addLine(to: p(2.58151, 19.8267))
      bubble.addCurve(
        to: p(4.17335, 21.4185), controlPoint1: p(2.32295, 20.793),
        controlPoint2: p(3.20701, 21.677))
      bubble.addLine(to: p(6.39939, 20.8229))
      bubble.addCurve(
        to: p(7.54753, 20.9565), controlPoint1: p(6.78393, 20.72),
        controlPoint2: p(7.19121, 20.7791))
      bubble.addCurve(
        to: p(12, 22), controlPoint1: p(8.88837, 21.6244), controlPoint2: p(10.4003, 22))
      bubble.close()

      let lines = UIBezierPath()
      lines.move(to: p(8, 10.5))
      lines.addLine(to: p(16, 10.5))
      lines.move(to: p(8, 14))
      lines.addLine(to: p(13.5, 14))

      UIColor.black.setStroke()
      for path in [bubble, lines] {
        path.lineWidth = 2.0 * s
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.stroke()
      }
    }.withRenderingMode(.alwaysTemplate)
  }()

  static func statusCube(for status: String) -> UIImage {
    let color = StreamColor.css(statusHex(status), fallback: StreamColor(white: 0.55)).uiColor
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: 14, height: 14))
    return renderer.image { _ in
      if status == "todo" {
        let path = UIBezierPath(
          roundedRect: CGRect(x: 2.75, y: 2.75, width: 8.5, height: 8.5), cornerRadius: 2.0)
        path.lineWidth = 1.5
        color.setStroke()
        path.stroke()
      } else {
        color.setFill()
        UIBezierPath(roundedRect: CGRect(x: 2, y: 2, width: 10, height: 10), cornerRadius: 2.5)
          .fill()
      }
    }.withRenderingMode(.alwaysOriginal)
  }

  static func statusHex(_ status: String) -> String {
    switch status {
    case "todo": return "#a1a1aa"
    case "in_progress": return "#2563eb"
    case "in_review": return "#d97706"
    case "done": return "#16a34a"
    default: return "#71717a"
    }
  }
}
