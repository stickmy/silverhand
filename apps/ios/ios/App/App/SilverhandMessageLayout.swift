import Foundation
import SilverhandNative
import UIKit

extension NSAttributedString.Key {
  static let silverhandRefTap = NSAttributedString.Key("silverhand.refTap")
  static let silverhandPill = NSAttributedString.Key("silverhand.pill")
}

final class SilverhandRefTapTarget: NSObject {
  let refKind: String
  let id: String

  init(refKind: String, id: String) {
    self.refKind = refKind
    self.id = id
  }
}

/// Visual recipe for an inline rounded pill (inline code, @mention, #channel, #task chip),
/// painted by `RoundedPillLayoutManager` so corners are cleanly rounded instead of 0px boxes.
final class SilverhandPillStyle: NSObject {
  let fill: UIColor
  let border: UIColor?
  let cornerRadius: CGFloat
  let horizontalExpand: CGFloat
  let verticalPad: CGFloat

  init(
    fill: UIColor,
    border: UIColor? = nil,
    cornerRadius: CGFloat = 5,
    horizontalExpand: CGFloat = 0.5,
    verticalPad: CGFloat = 1.5
  ) {
    self.fill = fill
    self.border = border
    self.cornerRadius = cornerRadius
    self.horizontalExpand = horizontalExpand
    self.verticalPad = verticalPad
  }
}

/// TextKit 1 layout manager that draws crisp rounded-corner pills for `.silverhandPill`
/// ranges, fitted tightly to the actual glyphs on each line (excluding trailing line
/// margins and paragraph `lineSpacing`) across both single-line and wrapped inline code.
final class RoundedPillLayoutManager: NSLayoutManager {
  override func drawBackground(forGlyphRange glyphsToShow: NSRange, at origin: CGPoint) {
    super.drawBackground(forGlyphRange: glyphsToShow, at: origin)
    guard let storage = textStorage, let ctx = UIGraphicsGetCurrentContext() else { return }

    let nsString = storage.string as NSString
    let charRange = characterRange(forGlyphRange: glyphsToShow, actualGlyphRange: nil)
    storage.enumerateAttribute(.silverhandPill, in: charRange, options: []) { value, range, _ in
      guard let style = value as? SilverhandPillStyle else { return }
      let glyphRange = self.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      guard glyphRange.length > 0,
            let container = self.textContainer(forGlyphAt: glyphRange.location, effectiveRange: nil)
      else { return }

      var maxFont: UIFont?
      storage.enumerateAttribute(.font, in: range, options: []) { fVal, _, _ in
        if let f = fVal as? UIFont, maxFont == nil || f.pointSize > maxFont!.pointSize {
          maxFont = f
        }
      }
      let runFont = maxFont ?? UIFont.systemFont(ofSize: 14)

      self.enumerateLineFragments(forGlyphRange: glyphRange) { lineRect, _, _, lineGlyphRange, _ in
        var slice = NSIntersectionRange(glyphRange, lineGlyphRange)
        guard slice.length > 0 else { return }

        // Trim regular wrap-boundary spaces/newlines (keeping `\u{2006}` internal pill
        // padding so pills starting at x=0 keep their left rounded border unclipped).
        var visibleCount = 0
        for g in slice.location..<(slice.location + slice.length) {
          let chIdx = self.characterIndexForGlyph(at: g)
          if chIdx < nsString.length,
             let scalar = UnicodeScalar(nsString.character(at: chIdx)),
             !CharacterSet.whitespacesAndNewlines.contains(scalar) && scalar != "\u{2060}"
          {
            visibleCount += 1
          }
        }
        guard visibleCount > 0 else { return }

        while slice.length > 0 {
          let chIdx = self.characterIndexForGlyph(at: slice.location + slice.length - 1)
          if chIdx < nsString.length,
             let scalar = UnicodeScalar(nsString.character(at: chIdx)),
             scalar == " " || scalar == "\t" || scalar == "\n" || scalar == "\r"
          {
            slice.length -= 1
          } else {
            break
          }
        }
        while slice.length > 0 {
          let chIdx = self.characterIndexForGlyph(at: slice.location)
          if chIdx < nsString.length,
             let scalar = UnicodeScalar(nsString.character(at: chIdx)),
             scalar == " " || scalar == "\t" || scalar == "\n" || scalar == "\r"
          {
            slice.location += 1
            slice.length -= 1
          } else {
            break
          }
        }
        guard slice.length > 0 else { return }

        let glyphBounds = self.boundingRect(forGlyphRange: slice, in: container)
        guard glyphBounds.width > 0.5 else { return }

        let baselineOffset = self.location(forGlyphAt: slice.location).y
        let baselineY = origin.y + lineRect.minY + baselineOffset
        let pillTop = baselineY - runFont.ascender - style.verticalPad
        let pillBottom = baselineY - runFont.descender + style.verticalPad
        let rawLeft = origin.x + glyphBounds.minX - style.horizontalExpand
        let rawRight = origin.x + glyphBounds.maxX + style.horizontalExpand
        let clampedLeft = max(origin.x + 0.5, rawLeft)
        let clampedRight = min(origin.x + container.size.width - 0.5, rawRight)
        let pillRect = CGRect(
          x: clampedLeft,
          y: pillTop,
          width: max(4, clampedRight - clampedLeft),
          height: max(12, pillBottom - pillTop)
        )

        ctx.saveGState()
        let path = UIBezierPath(roundedRect: pillRect, cornerRadius: style.cornerRadius)
        style.fill.setFill()
        path.fill()
        if let border = style.border {
          border.setStroke()
          path.lineWidth = 1 / UIScreen.main.scale
          path.stroke()
        }
        ctx.restoreGState()
      }
    }
  }
}

struct ResolvedStreamPalette: Equatable {
  let raw: MessageStreamPalette
  let dark: Bool
  let background: UIColor
  let elevated: UIColor
  let border: UIColor
  let textPrimary: UIColor
  let textSecondary: UIColor
  let textMuted: UIColor
  let ownBubble: UIColor
  let ownText: UIColor
  let otherSurface: UIColor
  let accent: UIColor
  let danger: UIColor
  let highlightFlash: UIColor

  init(_ raw: MessageStreamPalette) {
    self.raw = raw
    self.dark = raw.dark
    self.background = UIColor.fromCSS(raw.background, fallback: raw.dark ? .systemBackground : .white)
    self.elevated = UIColor.fromCSS(raw.elevated, fallback: .secondarySystemBackground)
    self.border = UIColor.fromCSS(raw.border, fallback: .separator)
    self.textPrimary = UIColor.fromCSS(raw.textPrimary, fallback: .label)
    self.textSecondary = UIColor.fromCSS(raw.textSecondary, fallback: .secondaryLabel)
    self.textMuted = UIColor.fromCSS(raw.textMuted, fallback: .tertiaryLabel)
    self.ownBubble = UIColor.fromCSS(raw.ownBubble, fallback: raw.dark ? UIColor(red: 0.333, green: 0.341, blue: 0.361, alpha: 1) : UIColor(red: 0.035, green: 0.035, blue: 0.043, alpha: 1))
    self.ownText = UIColor.fromCSS(raw.ownText, fallback: .white)
    self.otherSurface = UIColor.fromCSS(raw.otherSurface, fallback: .secondarySystemBackground)
    self.accent = UIColor.fromCSS(raw.accent, fallback: .label)
    self.danger = UIColor.fromCSS(raw.danger, fallback: .systemRed)
    self.highlightFlash = UIColor.fromCSS(raw.highlightFlash, fallback: UIColor.systemYellow.withAlphaComponent(0.28))
  }
}

extension UIColor {
  static func fromCSS(_ raw: String, fallback: UIColor) -> UIColor {
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.hasPrefix("#") {
      let hex = String(s.dropFirst())
      var val: UInt64 = 0
      guard Scanner(string: hex).scanHexInt64(&val) else { return fallback }
      switch hex.count {
      case 3:
        let r = CGFloat((val >> 8) & 0xF) / 15.0
        let g = CGFloat((val >> 4) & 0xF) / 15.0
        let b = CGFloat(val & 0xF) / 15.0
        return UIColor(red: r, green: g, blue: b, alpha: 1)
      case 6:
        let r = CGFloat((val >> 16) & 0xFF) / 255.0
        let g = CGFloat((val >> 8) & 0xFF) / 255.0
        let b = CGFloat(val & 0xFF) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: 1)
      case 8:
        let r = CGFloat((val >> 24) & 0xFF) / 255.0
        let g = CGFloat((val >> 16) & 0xFF) / 255.0
        let b = CGFloat((val >> 8) & 0xFF) / 255.0
        let a = CGFloat(val & 0xFF) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: a)
      default:
        return fallback
      }
    }

    if s.lowercased().hasPrefix("rgb") {
      guard let open = s.firstIndex(of: "("), let close = s.lastIndex(of: ")") else {
        return fallback
      }
      let inner = s[s.index(after: open)..<close]
        .replacingOccurrences(of: "/", with: " ")
        .replacingOccurrences(of: ",", with: " ")
      let parts = inner.split(whereSeparator: { $0.isWhitespace }).compactMap { Double($0) }
      guard parts.count >= 3 else { return fallback }
      let r = CGFloat(parts[0]) / 255.0
      let g = CGFloat(parts[1]) / 255.0
      let b = CGFloat(parts[2]) / 255.0
      let a = parts.count >= 4 ? CGFloat(parts[3]) : 1.0
      return UIColor(red: r, green: g, blue: b, alpha: a)
    }

    return fallback
  }
}

/// Pre-parsed and styled payload for a message row, computed off the main thread.
struct PreparedMessageRender {
  let rowHash: String
  let paletteHash: Int
  let blocks: [ParsedMessageBlock]
}

/// Thread-safe background parser & attributed string builder.
final class MessageStreamRenderCache {
  static let shared = MessageStreamRenderCache()

  private let lock = NSLock()
  private var parsedByKey: [String: PreparedMessageRender] = [:]

  func hasAll(rows: [StreamRowSnapshot], palette: MessageStreamPalette) -> Bool {
    let paletteHash = palette.hashValue
    lock.lock()
    defer { lock.unlock() }
    for row in rows where row.kind == "message" && row.message != nil {
      let cacheKey = "\(row.id)|\(row.effectiveHash)|\(paletteHash)"
      if parsedByKey[cacheKey] == nil {
        return false
      }
    }
    return true
  }

  func prepared(for row: StreamRowSnapshot, palette: MessageStreamPalette) -> PreparedMessageRender? {
    guard let msg = row.message else { return nil }
    let cacheKey = "\(row.id)|\(row.effectiveHash)|\(palette.hashValue)"
    lock.lock()
    let hit = parsedByKey[cacheKey]
    lock.unlock()
    if let hit { return hit }

    let blocks = MessageMarkdownEngine.parse(
      content: msg.content,
      refs: msg.refs,
      resolveTasks: msg.taskReferences != "raw"
    )
    let entry = PreparedMessageRender(
      rowHash: row.effectiveHash,
      paletteHash: palette.hashValue,
      blocks: blocks
    )
    lock.lock()
    if parsedByKey.count > 2400 {
      parsedByKey.removeAll(keepingCapacity: true)
    }
    parsedByKey[cacheKey] = entry
    lock.unlock()
    return entry
  }

  /// Pre-parses a batch of updated rows concurrently on a background queue before
  /// the main thread applies the `UICollectionView` diffable snapshot.
  func prepareBatch(
    rows: [StreamRowSnapshot],
    palette: MessageStreamPalette,
    priority: TaskPriority = .userInitiated
  ) async {
    let messageRows = rows.filter { $0.kind == "message" && $0.message != nil }
    guard !messageRows.isEmpty else { return }
    let paletteHash = palette.hashValue
    await Task.detached(priority: priority) { [weak self] in
      guard let self else { return }
      DispatchQueue.concurrentPerform(iterations: messageRows.count) { idx in
        let row = messageRows[idx]
        guard let msg = row.message else { return }
        let cacheKey = "\(row.id)|\(row.effectiveHash)|\(paletteHash)"
        self.lock.lock()
        let exists = self.parsedByKey[cacheKey] != nil
        self.lock.unlock()
        if exists { return }
        let blocks = MessageMarkdownEngine.parse(
          content: msg.content,
          refs: msg.refs,
          resolveTasks: msg.taskReferences != "raw"
        )
        let entry = PreparedMessageRender(
          rowHash: row.effectiveHash,
          paletteHash: paletteHash,
          blocks: blocks
        )
        self.lock.lock()
        if self.parsedByKey.count > 2400 {
          self.parsedByKey.removeAll(keepingCapacity: true)
        }
        self.parsedByKey[cacheKey] = entry
        self.lock.unlock()
      }
    }.value
  }
}

/// Converts `ParsedInlineRun` sequences into rich `NSAttributedString` with
/// semantic typography, chip pills, status dots, and tappable payload attributes.
enum MessageAttributedBuilder {
  static func build(
    runs: [ParsedInlineRun],
    palette: ResolvedStreamPalette,
    isOwnBubble: Bool,
    headingLevel: Int? = nil
  ) -> NSAttributedString {
    let result = NSMutableAttributedString()
    let baseSize: CGFloat = {
      switch headingLevel {
      case 1: return 19
      case 2: return 17
      case 3: return 15.5
      default: return 15
      }
    }()
    let baseWeight: UIFont.Weight = headingLevel != nil ? .semibold : .regular
    let textColor = isOwnBubble ? palette.ownText : palette.textPrimary
    let mutedColor = isOwnBubble ? palette.ownText.withAlphaComponent(0.72) : palette.textMuted
    let taskChipBg = isOwnBubble
      ? UIColor.white.withAlphaComponent(0.18)
      : (palette.dark ? UIColor.white.withAlphaComponent(0.09) : UIColor.black.withAlphaComponent(0.055))
    let refChipBg = isOwnBubble
      ? UIColor.white.withAlphaComponent(0.18)
      : palette.accent.withAlphaComponent(palette.dark ? 0.16 : 0.10)
    let refChipColor = isOwnBubble ? palette.ownText : palette.accent
    let linkColor = isOwnBubble ? palette.ownText : palette.accent

    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 4
    paragraph.paragraphSpacing = 0

    for run in runs {
      switch run {
      case .lineBreak:
        result.append(NSAttributedString(string: "\n", attributes: [
          .font: UIFont.systemFont(ofSize: baseSize, weight: baseWeight),
          .paragraphStyle: paragraph,
        ]))

      case let .text(str, style):
        let font = fontFor(size: baseSize, weight: baseWeight, style: style)
        var attrs: [NSAttributedString.Key: Any] = [
          .font: font,
          .foregroundColor: textColor,
          .paragraphStyle: paragraph,
        ]
        if style.contains(.strikethrough) {
          attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        if style.contains(.code) {
          let codeWeight: UIFont.Weight = style.contains(.bold) ? .semibold : .regular
          attrs[.font] = UIFont.monospacedSystemFont(ofSize: max(12.5, baseSize - 1.5), weight: codeWeight)
        }
        result.append(NSAttributedString(string: str, attributes: attrs))

      case let .link(label, url, style):
        let font = fontFor(size: baseSize, weight: baseWeight, style: style)
        var attrs: [NSAttributedString.Key: Any] = [
          .font: font,
          .foregroundColor: linkColor,
          .underlineStyle: NSUnderlineStyle.single.rawValue,
          .paragraphStyle: paragraph,
          .silverhandRefTap: SilverhandRefTapTarget(refKind: "url", id: url),
        ]
        if style.contains(.strikethrough) {
          attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        result.append(NSAttributedString(string: label, attributes: attrs))

      case let .chip(kind, id, label, statusColor, clickable):
        if kind == .task {
          let chipFont = UIFont.systemFont(ofSize: max(13, baseSize - 1.5), weight: .regular)
          let numFont = UIFont.monospacedDigitSystemFont(ofSize: max(13, baseSize - 1.5), weight: .medium)
          let pill = SilverhandPillStyle(
            fill: taskChipBg,
            border: nil,
            cornerRadius: 6,
            horizontalExpand: 1.5,
            verticalPad: 2
          )
          let tapTarget = clickable ? SilverhandRefTapTarget(refKind: kind.rawValue, id: id) : nil

          let chipStr = NSMutableAttributedString()
          var baseAttrs: [NSAttributedString.Key: Any] = [
            .font: chipFont,
            .foregroundColor: textColor,
            .silverhandPill: pill,
            .paragraphStyle: paragraph,
          ]
          if let tapTarget { baseAttrs[.silverhandRefTap] = tapTarget }

          chipStr.append(NSAttributedString(string: "\u{2006}\u{2060}", attributes: baseAttrs))

          if let statusColor {
            let isTodo = statusColor.lowercased() == "#a1a1aa"
            let rawColor = (isOwnBubble && (statusColor == "#71717a" || isTodo))
              ? UIColor.white.withAlphaComponent(0.75)
              : UIColor.fromCSS(statusColor, fallback: .systemGray)
            let cubeAttr = NSMutableAttributedString(
              attributedString: Self.statusCubeAttachment(color: rawColor, hollow: isTodo, font: chipFont)
            )
            cubeAttr.addAttributes(baseAttrs, range: NSRange(location: 0, length: cubeAttr.length))
            chipStr.append(cubeAttr)
            chipStr.append(NSAttributedString(string: "\u{00A0}", attributes: baseAttrs))
          }

          // Split `#123 Title` so `#123` renders muted tabular-nums and title stays primary.
          if let spaceIdx = label.firstIndex(of: " "), label.hasPrefix("#") {
            let numPart = String(label[..<spaceIdx])
            let titlePart = String(label[spaceIdx...])
            var numAttrs = baseAttrs
            numAttrs[.font] = numFont
            numAttrs[.foregroundColor] = mutedColor
            chipStr.append(NSAttributedString(string: numPart, attributes: numAttrs))
            chipStr.append(NSAttributedString(string: "\(titlePart)\u{2060}\u{2006}", attributes: baseAttrs))
          } else {
            chipStr.append(NSAttributedString(string: "\(label)\u{2060}\u{2006}", attributes: baseAttrs))
          }
          result.append(chipStr)
        } else if kind == .mention {
          if clickable {
            let underlineColor = isOwnBubble
              ? palette.ownText.withAlphaComponent(0.45)
              : textColor.withAlphaComponent(palette.dark ? 0.32 : 0.28)
            let atColor = isOwnBubble
              ? palette.ownText.withAlphaComponent(0.65)
              : textColor.withAlphaComponent(palette.dark ? 0.50 : 0.48)
            let tapTarget = SilverhandRefTapTarget(refKind: kind.rawValue, id: id)
            let shared: [NSAttributedString.Key: Any] = [
              .underlineStyle: NSUnderlineStyle.single.rawValue,
              .underlineColor: underlineColor,
              .paragraphStyle: paragraph,
              .silverhandRefTap: tapTarget,
            ]
            if label.hasPrefix("@") && label.count > 1 {
              var atAttrs = shared
              atAttrs[.font] = UIFont.systemFont(ofSize: baseSize, weight: .medium)
              atAttrs[.foregroundColor] = atColor
              result.append(NSAttributedString(string: "@", attributes: atAttrs))

              var nameAttrs = shared
              nameAttrs[.font] = UIFont.systemFont(ofSize: baseSize, weight: .semibold)
              nameAttrs[.foregroundColor] = textColor
              result.append(NSAttributedString(string: String(label.dropFirst()), attributes: nameAttrs))
            } else {
              var nameAttrs = shared
              nameAttrs[.font] = UIFont.systemFont(ofSize: baseSize, weight: .semibold)
              nameAttrs[.foregroundColor] = textColor
              result.append(NSAttributedString(string: label, attributes: nameAttrs))
            }
          } else {
            result.append(NSAttributedString(string: label, attributes: [
              .font: UIFont.systemFont(ofSize: baseSize, weight: baseWeight),
              .foregroundColor: mutedColor,
              .paragraphStyle: paragraph,
            ]))
          }
        } else {
          let chipFont = UIFont.systemFont(ofSize: max(13.5, baseSize - 0.5), weight: .medium)
          var attrs: [NSAttributedString.Key: Any] = [
            .font: chipFont,
            .foregroundColor: refChipColor,
            .silverhandPill: SilverhandPillStyle(
              fill: refChipBg,
              border: nil,
              cornerRadius: 5,
              horizontalExpand: 1,
              verticalPad: 1.5
            ),
            .paragraphStyle: paragraph,
          ]
          if clickable {
            attrs[.silverhandRefTap] = SilverhandRefTapTarget(refKind: kind.rawValue, id: id)
          }
          result.append(NSAttributedString(string: "\u{2006}\u{2060}\(label)\u{2060}\u{2006}", attributes: attrs))
        }

      case let .inertReference(text):
        result.append(NSAttributedString(string: text, attributes: [
          .font: UIFont.systemFont(ofSize: baseSize, weight: baseWeight),
          .foregroundColor: mutedColor,
          .paragraphStyle: paragraph,
        ]))
      }
    }

    return result
  }

  /// Renders a crisp 8x8pt rounded-square status cube matching Web's `[data-task-ref-cube]`.
  private static func statusCubeAttachment(color: UIColor, hollow: Bool, font: UIFont) -> NSAttributedString {
    let side: CGFloat = 8
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: side, height: side))
    let image = renderer.image { _ in
      if hollow {
        let insetRect = CGRect(x: 0.75, y: 0.75, width: side - 1.5, height: side - 1.5)
        let path = UIBezierPath(roundedRect: insetRect, cornerRadius: 2)
        color.setStroke()
        path.lineWidth = 1.5
        path.stroke()
      } else {
        let path = UIBezierPath(roundedRect: CGRect(x: 0, y: 0, width: side, height: side), cornerRadius: 2)
        color.setFill()
        path.fill()
      }
    }
    let attachment = NSTextAttachment()
    attachment.image = image
    attachment.bounds = CGRect(x: 0, y: (font.capHeight - side) / 2, width: side, height: side)
    return NSAttributedString(attachment: attachment)
  }

  /// Lightweight keyword/string/comment highlighter for fenced code blocks.
  static func buildCode(_ code: String, dark: Bool) -> NSAttributedString {
    let font = UIFont.monospacedSystemFont(ofSize: 12.5, weight: .regular)
    let baseColor = dark ? UIColor(white: 0.92, alpha: 1) : UIColor(white: 0.12, alpha: 1)
    let kwColor = dark ? UIColor(red: 0.78, green: 0.56, blue: 0.96, alpha: 1) : UIColor(red: 0.55, green: 0.16, blue: 0.78, alpha: 1)
    let strColor = dark ? UIColor(red: 0.52, green: 0.86, blue: 0.62, alpha: 1) : UIColor(red: 0.08, green: 0.50, blue: 0.24, alpha: 1)
    let cmtColor = dark ? UIColor(white: 0.54, alpha: 1) : UIColor(white: 0.48, alpha: 1)

    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 2.5

    let out = NSMutableAttributedString(string: code, attributes: [
      .font: font,
      .foregroundColor: baseColor,
      .paragraphStyle: paragraph,
    ])
    // Skip regex highlighting on huge code blobs for instant rendering.
    if code.utf8.count > 16_384 {
      return out
    }
    let full = NSRange(location: 0, length: (code as NSString).length)
    for m in Self.keywordRegex.matches(in: code, range: full) {
      out.addAttribute(.foregroundColor, value: kwColor, range: m.range)
    }
    for m in Self.stringRegex.matches(in: code, range: full) {
      out.addAttribute(.foregroundColor, value: strColor, range: m.range)
    }
    for m in Self.commentRegex.matches(in: code, range: full) {
      out.addAttribute(.foregroundColor, value: cmtColor, range: m.range)
    }
    return out
  }

  private static let keywordRegex = try! NSRegularExpression(
    pattern: #"\b(func|let|var|const|import|export|return|if|else|for|while|switch|case|break|continue|struct|class|enum|protocol|interface|type|async|await|try|catch|throw|public|private|final|static|guard|true|false|nil|null|undefined|fn|pub|impl|match)\b"#
  )
  private static let stringRegex = try! NSRegularExpression(
    pattern: #"("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)"#
  )
  private static let commentRegex = try! NSRegularExpression(
    pattern: #"(//[^\n]*|#\s[^\n]*)"#
  )

  private static func fontFor(size: CGFloat, weight: UIFont.Weight, style: InlineStyle) -> UIFont {
    if style.contains(.code) {
      return UIFont.monospacedSystemFont(ofSize: max(12.5, size - 1.5), weight: .regular)
    }
    var traits: UIFontDescriptor.SymbolicTraits = []
    if style.contains(.bold) || weight == .semibold || weight == .bold {
      traits.insert(.traitBold)
    }
    if style.contains(.italic) {
      traits.insert(.traitItalic)
    }
    let base = UIFont.systemFont(ofSize: size, weight: weight)
    guard !traits.isEmpty, let desc = base.fontDescriptor.withSymbolicTraits(traits) else {
      return base
    }
    return UIFont(descriptor: desc, size: size)
  }
}
