import Foundation
import SilverhandNative
import UIKit

/// Two-level (memory + Caches disk) authenticated media & Mermaid diagram cache.
/// Fetches avatars and image attachments directly via `ClientSession.download(path:)`
/// so binary media never crosses the JS Capacitor bridge as base64.
@MainActor
final class SilverhandMediaCache {
  static let shared = SilverhandMediaCache()

  var download: (@Sendable (String) async throws -> Data)?

  private let memory = NSCache<NSString, UIImage>()
  private let mermaidMemory = NSCache<NSString, UIImage>()
  private var inFlight: [String: Task<UIImage?, Never>] = [:]
  private let diskDir: URL

  private init() {
    memory.countLimit = 300
    memory.totalCostLimit = 64 * 1024 * 1024
    mermaidMemory.countLimit = 64
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory())
    diskDir = caches.appendingPathComponent("silverhand-media", isDirectory: true)
    try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
  }

  func cachedImage(for path: String) -> UIImage? {
    memory.object(forKey: path as NSString)
  }

  func loadImage(path: String) async -> UIImage? {
    if let hit = memory.object(forKey: path as NSString) {
      return hit
    }
    if let existing = inFlight[path] {
      return await existing.value
    }

    let fetcher = download
    let fileURL = diskFileURL(for: path)
    let task = Task<UIImage?, Never> {
      // 1. Check disk cache on background thread
      if let diskImage = await Task.detached(priority: .userInitiated, operation: { () -> UIImage? in
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return UIImage(data: data)
      }).value {
        return diskImage
      }

      // 2. Fetch via authenticated ClientSession
      guard let fetcher else { return nil }
      do {
        let data = try await fetcher(path)
        let image = await Task.detached(priority: .userInitiated) { () -> UIImage? in
          try? data.write(to: fileURL, options: .atomic)
          return UIImage(data: data)
        }.value
        return image
      } catch {
        return nil
      }
    }

    inFlight[path] = task
    let image = await task.value
    inFlight.removeValue(forKey: path)
    if let image {
      let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
      memory.setObject(image, forKey: path as NSString, cost: max(1, cost))
    }
    return image
  }

  func cachedMermaid(source: String, dark: Bool) -> UIImage? {
    mermaidMemory.object(forKey: mermaidKey(source: source, dark: dark) as NSString)
  }

  func renderMermaid(source: String, dark: Bool) async -> UIImage? {
    let key = mermaidKey(source: source, dark: dark)
    if let hit = mermaidMemory.object(forKey: key as NSString) {
      return hit
    }
    let scale = UIScreen.main.scale
    let rendered = await Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let result = try? MessageMermaidEngine.renderPNG(source: source, dark: dark, scale: scale) else {
        return nil
      }
      return UIImage(data: result.pngData, scale: scale)
    }.value
    if let rendered {
      mermaidMemory.setObject(rendered, forKey: key as NSString)
    }
    return rendered
  }

  func clearMemory() {
    memory.removeAllObjects()
    mermaidMemory.removeAllObjects()
  }

  private func mermaidKey(source: String, dark: Bool) -> String {
    "\(dark ? "d" : "l"):\(source.hashValue):\(source.count)"
  }

  private func diskFileURL(for path: String) -> URL {
    // Deterministic filename safe for filesystem
    var hash: UInt64 = 14695981039346656037
    for byte in path.utf8 {
      hash ^= UInt64(byte)
      hash &*= 1099511628211
    }
    return diskDir.appendingPathComponent(String(format: "%016llx.bin", hash))
  }
}
