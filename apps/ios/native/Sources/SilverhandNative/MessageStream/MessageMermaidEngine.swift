import BeautifulMermaid
import CoreGraphics
import Foundation

public struct MermaidRenderResult: Sendable {
  public let pngData: Data
  public let width: CGFloat
  public let height: CGFloat
}

/// Pure Swift Mermaid diagram renderer backed by `BeautifulMermaid` (ELK + CoreGraphics).
/// Callers catch errors and fall back to showing the raw Mermaid source code block.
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
    guard let png = try renderer.renderPNG(from: trimmed),
          let image = try MermaidRenderer.renderImage(source: trimmed, theme: renderer.theme, scale: scale)
    else {
      throw NSError(domain: "SilverhandMermaid", code: 2, userInfo: [NSLocalizedDescriptionKey: "Mermaid render returned empty image"])
    }
    let size = image.size
    return MermaidRenderResult(pngData: png, width: size.width, height: size.height)
  }
}
