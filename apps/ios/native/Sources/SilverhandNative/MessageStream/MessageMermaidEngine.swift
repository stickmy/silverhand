import BeautifulMermaid
import CoreGraphics
import Foundation

public struct MermaidRenderResult: Sendable {
  public let pngData: Data
}

/// Pure Swift Mermaid diagram renderer backed by `BeautifulMermaid` (ELK + CoreGraphics).
/// Renders once; callers decode the PNG for its size. Throws on parse failure so
/// callers can fall back to showing the source.
public enum MessageMermaidEngine {
  public static func renderPNG(
    source: String,
    dark: Bool,
    scale: CGFloat = 2.0
  ) throws -> MermaidRenderResult {
    let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw NSError(domain: "SilverhandMermaid", code: 1, userInfo: [NSLocalizedDescriptionKey: "Empty mermaid source"])
    }
    let renderer = MermaidImageRenderer()
    renderer.theme = dark ? .zincDark : .zincLight
    renderer.scale = scale
    guard let png = try renderer.renderPNG(from: trimmed), !png.isEmpty else {
      throw NSError(domain: "SilverhandMermaid", code: 2, userInfo: [NSLocalizedDescriptionKey: "Mermaid render returned empty image"])
    }
    return MermaidRenderResult(pngData: png)
  }
}
