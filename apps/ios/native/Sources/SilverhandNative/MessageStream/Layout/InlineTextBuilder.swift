import CoreGraphics
import CoreText
import Foundation

/// Builds CoreText attributed strings for message text with the same visual
/// recipe the UIKit renderer used (font sizes, chip pills, mention underline,
/// task status cubes), so `TextLayout` can typeset them off the main thread.
public enum InlineTextBuilder {
  public static let bodyLineSpacing: CGFloat = 4
  public static let codeLineSpacing: CGFloat = 2.5

  public static func plain(
    _ text: String,
    font: CTFont,
    color: StreamColor,
    kern: CGFloat? = nil,
    ref: StreamRefTarget? = nil
  ) -> NSAttributedString {
    var attrs: [NSAttributedString.Key: Any] = [
      StreamTextKey.font: font,
      StreamTextKey.color: color.cgColor,
    ]
    if let kern {
      attrs[StreamTextKey.kern] = kern
    }
    if let ref {
      attrs[StreamTextKey.ref] = ref
    }
    return NSAttributedString(string: text, attributes: attrs)
  }

  public static func message(
    runs: [ParsedInlineRun],
    env: StreamLayoutEnvironment,
    isOwnBubble: Bool,
    headingLevel: Int? = nil
  ) -> NSAttributedString {
    let theme = env.theme
    let fonts = env.fonts
    let result = NSMutableAttributedString()
    let baseSize: CGFloat = {
      switch headingLevel {
      case 1:
        return 19
      case 2:
        return 17
      case 3:
        return 15.5
      default:
        return 15
      }
    }()
    let baseWeight: StreamFontWeight = headingLevel != nil ? .semibold : .regular
    let textColor = isOwnBubble ? theme.ownText : theme.textPrimary
    let mutedColor = isOwnBubble ? theme.ownText.withAlpha(0.72) : theme.textMuted
    let taskChipBg =
      isOwnBubble
      ? StreamColor.white.withAlpha(0.18)
      : (theme.dark ? StreamColor.white.withAlpha(0.09) : StreamColor.black.withAlpha(0.055))
    let refChipBg =
      isOwnBubble
      ? StreamColor.white.withAlpha(0.18)
      : theme.accent.withAlpha(theme.dark ? 0.16 : 0.10)
    let refChipColor = isOwnBubble ? theme.ownText : theme.accent
    let linkColor = isOwnBubble ? theme.ownText : theme.accent

    func textFont(_ style: InlineStyle) -> CTFont {
      if style.contains(.code) {
        return fonts.font(
          max(12.5, baseSize - 1.5), style.contains(.bold) ? .semibold : .regular,
          design: .monospaced)
      }
      let weight: StreamFontWeight = style.contains(.bold) ? .bold : baseWeight
      return fonts.font(baseSize, weight, italic: style.contains(.italic))
    }

    for run in runs {
      switch run {
      case .lineBreak:
        result.append(plain("\n", font: fonts.font(baseSize, baseWeight), color: textColor))

      case .text(let str, let style):
        var attrs: [NSAttributedString.Key: Any] = [
          StreamTextKey.font: textFont(style),
          StreamTextKey.color: textColor.cgColor,
        ]
        if style.contains(.strikethrough) {
          attrs[StreamTextKey.strike] = StreamDecoration(color: textColor)
        }
        result.append(NSAttributedString(string: str, attributes: attrs))

      case .link(let label, let url, let style):
        var attrs: [NSAttributedString.Key: Any] = [
          StreamTextKey.font: textFont(style),
          StreamTextKey.color: linkColor.cgColor,
          StreamTextKey.underline: StreamDecoration(color: linkColor),
          StreamTextKey.ref: StreamRefTarget(refKind: "url", id: url),
        ]
        if style.contains(.strikethrough) {
          attrs[StreamTextKey.strike] = StreamDecoration(color: linkColor)
        }
        result.append(NSAttributedString(string: label, attributes: attrs))

      case .chip(let kind, let id, let label, let statusColor, let clickable, let dimmed):
        switch kind {
        case .task:
          let chipSize = max(13, baseSize - 1.5)
          let chipFont = fonts.font(chipSize)
          let numFont = fonts.font(chipSize, .medium, design: .monospacedDigits)
          let pill = StreamPill(
            fill: taskChipBg, cornerRadius: 6, horizontalExpand: 1.5, verticalPad: 2)
          var baseAttrs: [NSAttributedString.Key: Any] = [
            StreamTextKey.font: chipFont,
            StreamTextKey.color: textColor.cgColor,
            StreamTextKey.pill: pill,
          ]
          if clickable {
            baseAttrs[StreamTextKey.ref] = StreamRefTarget(refKind: kind.rawValue, id: id)
          }
          result.append(NSAttributedString(string: "\u{2006}\u{2060}", attributes: baseAttrs))
          if let statusColor {
            let isTodo = statusColor.lowercased() == "#a1a1aa"
            let color =
              (isOwnBubble && (statusColor == "#71717a" || isTodo))
              ? StreamColor.white.withAlpha(0.75)
              : StreamColor.css(statusColor, fallback: StreamColor(white: 0.55))
            let box = StreamInlineBox(
              side: 8, capHeight: CTFontGetCapHeight(chipFont), color: color, hollow: isTodo)
            result.append(box.attributed(extra: baseAttrs))
            result.append(NSAttributedString(string: "\u{00A0}", attributes: baseAttrs))
          }
          if let spaceIdx = label.firstIndex(of: " "), label.hasPrefix("#") {
            var numAttrs = baseAttrs
            numAttrs[StreamTextKey.font] = numFont
            numAttrs[StreamTextKey.color] = mutedColor.cgColor
            result.append(
              NSAttributedString(string: String(label[..<spaceIdx]), attributes: numAttrs))
            result.append(
              NSAttributedString(
                string: "\(label[spaceIdx...])\u{2060}\u{2006}", attributes: baseAttrs))
          } else {
            result.append(
              NSAttributedString(string: "\(label)\u{2060}\u{2006}", attributes: baseAttrs))
          }

        case .mention:
          if clickable {
            let underlineColor =
              isOwnBubble
              ? theme.ownText.withAlpha(0.45)
              : textColor.withAlpha(theme.dark ? 0.32 : 0.28)
            let atColor =
              isOwnBubble
              ? theme.ownText.withAlpha(0.65)
              : textColor.withAlpha(theme.dark ? 0.50 : 0.48)
            let shared: [NSAttributedString.Key: Any] = [
              StreamTextKey.underline: StreamDecoration(color: underlineColor),
              StreamTextKey.ref: StreamRefTarget(refKind: kind.rawValue, id: id),
            ]
            var name = label
            if label.hasPrefix("@") && label.count > 1 {
              var atAttrs = shared
              atAttrs[StreamTextKey.font] = fonts.font(baseSize, .medium)
              atAttrs[StreamTextKey.color] = atColor.cgColor
              result.append(NSAttributedString(string: "@", attributes: atAttrs))
              name = String(label.dropFirst())
            }
            var nameAttrs = shared
            nameAttrs[StreamTextKey.font] = fonts.font(baseSize, .semibold)
            nameAttrs[StreamTextKey.color] = textColor.cgColor
            result.append(NSAttributedString(string: name, attributes: nameAttrs))
          } else {
            result.append(plain(label, font: fonts.font(baseSize, baseWeight), color: mutedColor))
          }

        case .artifact:
          let chipSize = max(13, baseSize - 1.5)
          let chipFont = fonts.font(chipSize, .medium)
          let pill = StreamPill(
            fill: refChipBg, cornerRadius: 6, horizontalExpand: 1.5, verticalPad: 2)
          var baseAttrs: [NSAttributedString.Key: Any] = [
            StreamTextKey.font: chipFont,
            StreamTextKey.color: textColor.cgColor,
            StreamTextKey.pill: pill,
          ]
          if clickable {
            baseAttrs[StreamTextKey.ref] = StreamRefTarget(refKind: kind.rawValue, id: id)
          }
          result.append(NSAttributedString(string: "\u{2006}\u{2060}", attributes: baseAttrs))
          let icon = StreamInlineBox(
            side: 11, capHeight: CTFontGetCapHeight(chipFont), color: refChipColor, hollow: false,
            shape: .layers)
          result.append(icon.attributed(extra: baseAttrs))
          result.append(
            NSAttributedString(string: "\u{00A0}\(label)\u{2060}\u{2006}", attributes: baseAttrs))

        case .channel, .conv, .locator:
          let chipFont = fonts.font(max(13.5, baseSize - 0.5), .medium)
          let pillFill = dimmed ? refChipBg.scaledAlpha(0.6) : refChipBg
          let pillTextColor = dimmed ? refChipColor.scaledAlpha(0.6) : refChipColor
          var attrs: [NSAttributedString.Key: Any] = [
            StreamTextKey.font: chipFont,
            StreamTextKey.color: pillTextColor.cgColor,
            StreamTextKey.pill: StreamPill(
              fill: pillFill, cornerRadius: 5, horizontalExpand: 1, verticalPad: 1.5),
          ]
          if clickable {
            attrs[StreamTextKey.ref] = StreamRefTarget(refKind: kind.rawValue, id: id)
          }
          result.append(
            NSAttributedString(
              string: "\u{2006}\u{2060}\(label)\u{2060}\u{2006}", attributes: attrs))
        }

      case .inertReference(let text):
        result.append(plain(text, font: fonts.font(baseSize, baseWeight), color: mutedColor))
      }
    }
    return result
  }

  /// System row segments (`StreamSystemRowData.segments`) as one wrapped paragraph.
  public static func systemSegments(_ row: StreamSystemRowData, env: StreamLayoutEnvironment)
    -> NSAttributedString
  {
    let out = NSMutableAttributedString()
    let theme = env.theme
    for (idx, seg) in row.segments.enumerated() {
      let font = env.fonts.font(12.5, seg.tone == "badge" ? .semibold : .regular)
      if idx > 0 {
        out.append(plain(" ", font: font, color: theme.textMuted))
      }
      var color = seg.tone == "primary" ? theme.textPrimary : theme.textMuted
      if seg.tone == "badge" {
        color =
          seg.badgeColor.map { StreamColor.css($0, fallback: theme.textSecondary) }
          ?? theme.textSecondary
      }
      let ref = seg.action.map { StreamRefTarget(refKind: $0.kind, id: $0.id) }
      out.append(plain(seg.text, font: font, color: color, ref: ref))
    }
    return out
  }

  // MARK: Code

  /// Lightweight keyword/string/comment highlighter for fenced code blocks.
  public static func code(
    _ code: String, env: StreamLayoutEnvironment, onDarkSurface: Bool? = nil
  ) -> NSAttributedString {
    let dark = onDarkSurface ?? env.theme.dark
    let font = env.fonts.font(12.5, design: .monospaced)
    let baseColor = dark ? StreamColor(white: 0.92) : StreamColor(white: 0.12)
    let kwColor =
      dark ? StreamColor(r: 0.78, g: 0.56, b: 0.96) : StreamColor(r: 0.55, g: 0.16, b: 0.78)
    let strColor =
      dark ? StreamColor(r: 0.52, g: 0.86, b: 0.62) : StreamColor(r: 0.08, g: 0.50, b: 0.24)
    let cmtColor = dark ? StreamColor(white: 0.54) : StreamColor(white: 0.48)

    let out = NSMutableAttributedString(
      string: code,
      attributes: [
        StreamTextKey.font: font,
        StreamTextKey.color: baseColor.cgColor,
      ])
    if code.utf8.count > 16_384 {
      return out
    }
    let full = NSRange(location: 0, length: (code as NSString).length)
    for m in keywordRegex.matches(in: code, range: full) {
      out.addAttribute(StreamTextKey.color, value: kwColor.cgColor, range: m.range)
    }
    for m in stringRegex.matches(in: code, range: full) {
      out.addAttribute(StreamTextKey.color, value: strColor.cgColor, range: m.range)
    }
    for m in commentRegex.matches(in: code, range: full) {
      out.addAttribute(StreamTextKey.color, value: cmtColor.cgColor, range: m.range)
    }
    return out
  }

  private static let keywordRegex = try! NSRegularExpression(
    pattern:
      #"\b(func|let|var|const|import|export|return|if|else|for|while|switch|case|break|continue|struct|class|enum|protocol|interface|type|async|await|try|catch|throw|public|private|final|static|guard|true|false|nil|null|undefined|fn|pub|impl|match)\b"#
  )
  private static let stringRegex = try! NSRegularExpression(
    pattern: #"("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)"#
  )
  private static let commentRegex = try! NSRegularExpression(
    pattern: #"(//[^\n]*|#\s[^\n]*)"#
  )
}
