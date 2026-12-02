import CoreGraphics
import Foundation
import ImageIO

/// Background Mermaid renderer with a process-wide cache. Each diagram is
/// rendered exactly once per (source, theme); failures are cached too so a
/// broken diagram does not re-run ELK on every layout pass.
public final class MermaidRenderCache: @unchecked Sendable {
  public static let shared = MermaidRenderCache()

  public struct Rendered: @unchecked Sendable {
    public let image: CGImage
    /// Size in points (pixel size / scale).
    public let size: CGSize
  }

  private enum Entry {
    case rendered(Rendered)
    case failed
  }

  private let lock = NSLock()
  private var entries: [String: Entry] = [:]
  private var insertionOrder: [String] = []
  private let limit = 64

  public init() {}

  /// Renders synchronously on the calling (background) thread; returns nil on parse failure.
  public func render(source: String, dark: Bool, scale: CGFloat) -> Rendered? {
    let key = "\(dark ? "d" : "l")|\(scale)|\(source)"
    lock.lock()
    defer { lock.unlock() }
    if let entry = entries[key] {
      if case .rendered(let r) = entry {
        return r
      }
      return nil
    }

    var entry: Entry = .failed
    if let result = try? MessageMermaidEngine.renderPNG(source: source, dark: dark, scale: scale),
      let src = CGImageSourceCreateWithData(result.pngData as CFData, nil),
      let image = CGImageSourceCreateImageAtIndex(src, 0, nil)
    {
      let size = CGSize(width: CGFloat(image.width) / scale, height: CGFloat(image.height) / scale)
      entry = .rendered(Rendered(image: image, size: size))
    }

    insertionOrder.append(key)
    if insertionOrder.count > limit {
      let evicted = insertionOrder.removeFirst()
      entries.removeValue(forKey: evicted)
    }
    entries[key] = entry
    if case .rendered(let r) = entry {
      return r
    }
    return nil
  }
}
