import CoreGraphics
import CoreText
import Foundation

/// sRGB color value that is cheap to hash/compare and safe to share across threads.
public struct StreamColor: Hashable, Sendable {
  public let r: CGFloat
  public let g: CGFloat
  public let b: CGFloat
  public let a: CGFloat

  public init(r: CGFloat, g: CGFloat, b: CGFloat, a: CGFloat = 1) {
    self.r = r
    self.g = g
    self.b = b
    self.a = a
  }

  public init(white: CGFloat, alpha: CGFloat = 1) {
    self.init(r: white, g: white, b: white, a: alpha)
  }

  public static let clear = StreamColor(r: 0, g: 0, b: 0, a: 0)
  public static let white = StreamColor(white: 1)
  public static let black = StreamColor(white: 0)

  public var cgColor: CGColor {
    CGColor(srgbRed: r, green: g, blue: b, alpha: a)
  }

  public func withAlpha(_ alpha: CGFloat) -> StreamColor {
    StreamColor(r: r, g: g, b: b, a: alpha)
  }

  public func scaledAlpha(_ factor: CGFloat) -> StreamColor {
    StreamColor(r: r, g: g, b: b, a: max(0, min(1, a * factor)))
  }

  /// Parses `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()/rgba()` (comma or space separated).
  public static func css(_ raw: String, fallback: StreamColor) -> StreamColor {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") {
      let hex = String(s.dropFirst())
      guard let val = UInt64(hex, radix: 16) else { return fallback }
      switch hex.count {
      case 3:
        return StreamColor(
          r: CGFloat((val >> 8) & 0xF) / 15,
          g: CGFloat((val >> 4) & 0xF) / 15,
          b: CGFloat(val & 0xF) / 15
        )
      case 6:
        return StreamColor(
          r: CGFloat((val >> 16) & 0xFF) / 255,
          g: CGFloat((val >> 8) & 0xFF) / 255,
          b: CGFloat(val & 0xFF) / 255
        )
      case 8:
        return StreamColor(
          r: CGFloat((val >> 24) & 0xFF) / 255,
          g: CGFloat((val >> 16) & 0xFF) / 255,
          b: CGFloat((val >> 8) & 0xFF) / 255,
          a: CGFloat(val & 0xFF) / 255
        )
      default:
        return fallback
      }
    }
    if s.lowercased().hasPrefix("rgb"),
      let open = s.firstIndex(of: "("),
      let close = s.lastIndex(of: ")")
    {
      let inner = s[s.index(after: open)..<close]
        .replacingOccurrences(of: "/", with: " ")
        .replacingOccurrences(of: ",", with: " ")
      let parts = inner.split(whereSeparator: { $0.isWhitespace }).compactMap { Double($0) }
      guard parts.count >= 3 else { return fallback }
      return StreamColor(
        r: CGFloat(parts[0]) / 255,
        g: CGFloat(parts[1]) / 255,
        b: CGFloat(parts[2]) / 255,
        a: parts.count >= 4 ? CGFloat(parts[3]) : 1
      )
    }
    return fallback
  }
}

/// Resolved semantic colors for one palette. Hashable so it can key layout caches.
public struct StreamTheme: Hashable, Sendable {
  public let dark: Bool
  public let background: StreamColor
  public let elevated: StreamColor
  public let border: StreamColor
  public let textPrimary: StreamColor
  public let textSecondary: StreamColor
  public let textMuted: StreamColor
  public let ownBubble: StreamColor
  public let ownText: StreamColor
  public let otherSurface: StreamColor
  public let accent: StreamColor
  public let danger: StreamColor
  public let highlightFlash: StreamColor

  public init(palette p: MessageStreamPalette) {
    let dark = p.dark
    self.dark = dark
    background = .css(p.background, fallback: dark ? StreamColor(white: 0.09) : .white)
    elevated = .css(
      p.elevated, fallback: dark ? StreamColor(white: 0.16) : StreamColor(white: 0.955))
    border = .css(p.border, fallback: dark ? StreamColor(white: 0.25) : StreamColor(white: 0.89))
    textPrimary = .css(
      p.textPrimary, fallback: dark ? StreamColor(white: 0.98) : StreamColor(white: 0.035))
    textSecondary = .css(
      p.textSecondary, fallback: dark ? StreamColor(white: 0.83) : StreamColor(white: 0.32))
    textMuted = .css(
      p.textMuted, fallback: dark ? StreamColor(white: 0.63) : StreamColor(white: 0.44))
    ownBubble = .css(
      p.ownBubble,
      fallback: dark
        ? StreamColor(r: 0.333, g: 0.341, b: 0.361) : StreamColor(r: 0.035, g: 0.035, b: 0.043)
    )
    ownText = .css(p.ownText, fallback: .white)
    otherSurface = .css(
      p.otherSurface, fallback: dark ? StreamColor(white: 0.16) : StreamColor(white: 0.955))
    accent = .css(p.accent, fallback: dark ? StreamColor(white: 0.98) : StreamColor(white: 0.035))
    danger = .css(p.danger, fallback: StreamColor(r: 0.83, g: 0.18, b: 0.18))
    highlightFlash = .css(
      p.highlightFlash, fallback: StreamColor(r: 0.98, g: 0.8, b: 0.08, a: 0.28))
  }

  /// Fixed code-surface colors (not part of the Web palette).
  public var codeSurface: StreamColor { dark ? StreamColor(white: 0.11) : StreamColor(white: 0.96) }
  /// Recessed opaque dark code-block tokens inside the dark monochrome own-message bubble
  /// (matches Web `color-mix(in srgb, var(--bg-message-bubble) 68%, #000)`).
  public var ownCodeSurface: StreamColor {
    StreamColor(r: ownBubble.r * 0.68, g: ownBubble.g * 0.68, b: ownBubble.b * 0.68, a: 1)
  }
  public var ownCodeBorder: StreamColor { StreamColor(white: 1, alpha: 0.16) }
  public var mermaidSurface: StreamColor {
    dark ? StreamColor(white: 0.11) : StreamColor(white: 0.97)
  }
}

public enum StreamFontWeight: Hashable, Sendable {
  case regular
  case medium
  case semibold
  case bold

  /// CoreText weight trait (matches `UIFont.Weight` raw values).
  public var trait: CGFloat {
    switch self {
    case .regular:
      return 0
    case .medium:
      return 0.23
    case .semibold:
      return 0.3
    case .bold:
      return 0.4
    }
  }
}

public enum StreamFontDesign: Hashable, Sendable {
  case standard
  case monospaced
  /// Proportional text with tabular digits.
  case monospacedDigits
}

/// Thread-safe font factory. The app injects a provider backed by `UIFont`
/// (toll-free bridged to `CTFont`) so the system font, SF Mono, and tabular
/// digits match UIKit exactly; tests use the pure CoreText default.
public final class StreamFonts: @unchecked Sendable {
  public typealias Provider =
    @Sendable (
      _ size: CGFloat,
      _ weight: StreamFontWeight,
      _ italic: Bool,
      _ design: StreamFontDesign
    ) -> CTFont

  private struct Key: Hashable {
    let size: CGFloat
    let weight: StreamFontWeight
    let italic: Bool
    let design: StreamFontDesign
  }

  private let provider: Provider
  private let lock = NSLock()
  private var cache: [Key: CTFont] = [:]

  public init(provider: @escaping Provider) {
    self.provider = provider
  }

  public func font(
    _ size: CGFloat,
    _ weight: StreamFontWeight = .regular,
    italic: Bool = false,
    design: StreamFontDesign = .standard
  ) -> CTFont {
    let key = Key(size: size, weight: weight, italic: italic, design: design)
    lock.lock()
    if let hit = cache[key] {
      lock.unlock()
      return hit
    }
    lock.unlock()
    let font = provider(size, weight, italic, design)
    lock.lock()
    cache[key] = font
    lock.unlock()
    return font
  }

  /// Pure CoreText fallback (used by tests and as a safe default).
  public static let coreText = StreamFonts { size, weight, italic, design in
    let uiType: CTFontUIFontType = design == .monospaced ? .userFixedPitch : .system
    let base =
      CTFontCreateUIFontForLanguage(uiType, size, nil)
      ?? CTFontCreateWithName("Helvetica" as CFString, size, nil)
    var traits: [CFString: Any] = [kCTFontWeightTrait: weight.trait]
    if italic {
      traits[kCTFontSymbolicTrait] = CTFontSymbolicTraits.traitItalic.rawValue
    }
    let attrs: [CFString: Any] = [kCTFontTraitsAttribute: traits]
    let desc = CTFontDescriptorCreateCopyWithAttributes(
      CTFontCopyFontDescriptor(base), attrs as CFDictionary)
    return CTFontCreateWithFontDescriptor(desc, size, nil)
  }
}

/// Everything a layout depends on besides the row itself.
public struct StreamLayoutEnvironment: @unchecked Sendable {
  public let theme: StreamTheme
  public let fonts: StreamFonts
  public let scale: CGFloat

  public init(theme: StreamTheme, fonts: StreamFonts, scale: CGFloat) {
    self.theme = theme
    self.fonts = fonts
    self.scale = scale
  }

  public var hairline: CGFloat { 1 / max(1, scale) }
}
