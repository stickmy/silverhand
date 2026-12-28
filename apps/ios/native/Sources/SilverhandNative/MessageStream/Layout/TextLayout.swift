import CoreGraphics
import CoreText
import Foundation

/// Attribute keys understood by `TextLayout`. Standard keys are CoreText's own
/// (`CTFont` / `CGColor` values), so an attributed string built here is
/// typeset directly by CoreText with no UIKit involvement.
public enum StreamTextKey {
  public static let font = NSAttributedString.Key(kCTFontAttributeName as String)
  public static let color = NSAttributedString.Key(kCTForegroundColorAttributeName as String)
  public static let kern = NSAttributedString.Key(kCTKernAttributeName as String)
  public static let runDelegate = NSAttributedString.Key(kCTRunDelegateAttributeName as String)
  /// `StreamPill`: rounded background drawn behind the glyphs of a range.
  public static let pill = NSAttributedString.Key("sh.pill")
  /// `StreamRefTarget`: tappable payload.
  public static let ref = NSAttributedString.Key("sh.ref")
  /// `StreamDecoration`: underline drawn by `TextLayout`.
  public static let underline = NSAttributedString.Key("sh.underline")
  /// `StreamDecoration`: strikethrough drawn by `TextLayout`.
  public static let strike = NSAttributedString.Key("sh.strike")
  /// `StreamInlineBox`: small square (task status cube) occupying a run-delegate slot.
  public static let box = NSAttributedString.Key("sh.box")
}

public final class StreamPill: NSObject, @unchecked Sendable {
  public let fill: StreamColor
  public let cornerRadius: CGFloat
  public let horizontalExpand: CGFloat
  public let verticalPad: CGFloat

  public init(
    fill: StreamColor, cornerRadius: CGFloat = 5, horizontalExpand: CGFloat = 0.5,
    verticalPad: CGFloat = 1.5
  ) {
    self.fill = fill
    self.cornerRadius = cornerRadius
    self.horizontalExpand = horizontalExpand
    self.verticalPad = verticalPad
  }
}

public final class StreamRefTarget: NSObject, @unchecked Sendable {
  public let refKind: String
  public let id: String

  public init(refKind: String, id: String) {
    self.refKind = refKind
    self.id = id
  }
}

public final class StreamDecoration: NSObject, @unchecked Sendable {
  public let color: StreamColor

  public init(color: StreamColor) {
    self.color = color
  }
}

public final class StreamInlineBox: NSObject, @unchecked Sendable {
  public enum Shape: Sendable {
    case cube
    case layers
  }

  public let side: CGFloat
  public let ascent: CGFloat
  public let descent: CGFloat
  public let color: StreamColor
  public let hollow: Bool
  public let shape: Shape

  public init(
    side: CGFloat, capHeight: CGFloat, color: StreamColor, hollow: Bool, shape: Shape = .cube
  ) {
    self.side = side
    // Vertically centered on the cap height, matching an NSTextAttachment
    // whose bounds.y = (capHeight - side) / 2.
    self.ascent = (capHeight + side) / 2
    self.descent = max(0, (side - capHeight) / 2)
    self.color = color
    self.hollow = hollow
    self.shape = shape
  }

  /// Attributed placeholder (U+FFFC) whose run delegate reserves the box's width.
  public func attributed(extra: [NSAttributedString.Key: Any]) -> NSAttributedString {
    var callbacks = CTRunDelegateCallbacks(
      version: kCTRunDelegateVersion1,
      dealloc: { ref in
        Unmanaged<StreamInlineBox>.fromOpaque(ref).release()
      },
      getAscent: { ref in
        Unmanaged<StreamInlineBox>.fromOpaque(ref).takeUnretainedValue().ascent
      },
      getDescent: { ref in
        Unmanaged<StreamInlineBox>.fromOpaque(ref).takeUnretainedValue().descent
      },
      getWidth: { ref in
        Unmanaged<StreamInlineBox>.fromOpaque(ref).takeUnretainedValue().side
      }
    )
    let delegate = CTRunDelegateCreate(&callbacks, Unmanaged.passRetained(self).toOpaque())
    var attrs = extra
    attrs[StreamTextKey.runDelegate] = delegate
    attrs[StreamTextKey.box] = self
    attrs[StreamTextKey.color] = StreamColor.clear.cgColor
    return NSAttributedString(string: "\u{FFFC}", attributes: attrs)
  }
}

/// Immutable CoreText layout of an attributed string at a fixed width.
///
/// The same object is used to measure (`size`) and to draw (`draw(in:at:)`),
/// so a row's measured height and its rendered text can never disagree.
/// Built on any thread; drawn on the main thread.
public final class TextLayout: @unchecked Sendable {
  public enum Truncation: Sendable {
    case end
    case middle
  }

  public struct Line: @unchecked Sendable {
    public let line: CTLine
    /// Baseline origin in a y-down coordinate space whose origin is the layout's top-left.
    public let origin: CGPoint
    public let ascent: CGFloat
    public let descent: CGFloat
    public let width: CGFloat
  }

  public struct Fill: @unchecked Sendable {
    public let rect: CGRect
    public let color: StreamColor
    public let cornerRadius: CGFloat
  }

  public struct Box: @unchecked Sendable {
    public let rect: CGRect
    public let box: StreamInlineBox
  }

  public static let empty = TextLayout(NSAttributedString(), width: 0)

  public let attributed: NSAttributedString
  public let lines: [Line]
  /// `width` is the widest line (trailing whitespace excluded); both rounded up to whole points.
  public let size: CGSize
  public let backgrounds: [Fill]
  public let decorations: [Fill]
  public let boxes: [Box]

  public init(
    _ attributed: NSAttributedString,
    width: CGFloat,
    lineSpacing: CGFloat = 0,
    maxLines: Int = 0,
    truncation: Truncation = .end
  ) {
    self.attributed = attributed
    let length = attributed.length
    guard length > 0, width > 0 else {
      lines = []
      size = .zero
      backgrounds = []
      decorations = []
      boxes = []
      return
    }

    let typesetter = CTTypesetterCreateWithAttributedString(attributed as CFAttributedString)
    var built: [Line] = []
    var y: CGFloat = 0
    var start = 0
    var usedWidth: CGFloat = 0

    func append(_ ctLine: CTLine) {
      var ascent: CGFloat = 0
      var descent: CGFloat = 0
      var leading: CGFloat = 0
      let total = CGFloat(CTLineGetTypographicBounds(ctLine, &ascent, &descent, &leading))
      let trailing = CGFloat(CTLineGetTrailingWhitespaceWidth(ctLine))
      let visible = max(0, total - trailing)
      if !built.isEmpty {
        y += lineSpacing
      }
      built.append(
        Line(
          line: ctLine, origin: CGPoint(x: 0, y: y + ascent), ascent: ascent, descent: descent,
          width: visible))
      y += ascent + descent + leading
      usedWidth = max(usedWidth, visible)
    }

    while start < length {
      if maxLines > 0 && built.count == maxLines - 1 {
        let rest = CFRange(location: start, length: length - start)
        let line = CTTypesetterCreateLine(typesetter, rest)
        append(
          Self.truncate(line, attributed: attributed, at: start, width: width, mode: truncation))
        break
      }
      var count = CTTypesetterSuggestLineBreak(typesetter, start, Double(width))
      if count <= 0 {
        count = 1
      }
      let line = CTTypesetterCreateLine(typesetter, CFRange(location: start, length: count))
      append(line)
      start += count
    }

    lines = built
    size = CGSize(width: ceil(usedWidth), height: ceil(y))

    var backgrounds: [Fill] = []
    var decorations: [Fill] = []
    var boxes: [Box] = []
    Self.collectDecorations(
      lines: built,
      string: attributed.string as NSString,
      maxWidth: width,
      backgrounds: &backgrounds,
      decorations: &decorations,
      boxes: &boxes
    )
    self.backgrounds = backgrounds
    self.decorations = decorations
    self.boxes = boxes
  }

  /// Single-line convenience (truncated at `width`).
  public static func singleLine(
    _ attributed: NSAttributedString, width: CGFloat, truncation: Truncation = .end
  ) -> TextLayout {
    TextLayout(attributed, width: width, maxLines: 1, truncation: truncation)
  }

  // MARK: Drawing

  /// Glyph overhang (italics, accents, pills) tolerated outside a line's box.
  private static let clipSlack: CGFloat = 6

  /// Draws into a UIKit-style (y-down) context at `origin`. Lines and
  /// decorations outside `clip` (context coordinates) are skipped, so drawing
  /// one tile of a very long paragraph or code block costs only what falls in
  /// that tile.
  public func draw(in ctx: CGContext, at origin: CGPoint, clip: CGRect = .infinite) {
    guard !lines.isEmpty else { return }
    let localClip = clip.offsetBy(dx: -origin.x, dy: -origin.y)
    for fill in backgrounds {
      guard fill.rect.intersects(localClip) else {
        continue
      }
      let rect = fill.rect.offsetBy(dx: origin.x, dy: origin.y)
      ctx.addPath(
        CGPath(
          roundedRect: rect, cornerWidth: fill.cornerRadius, cornerHeight: fill.cornerRadius,
          transform: nil))
      ctx.setFillColor(fill.color.cgColor)
      ctx.fillPath()
    }

    ctx.saveGState()
    ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    let firstLine = firstLineIndex(atOrBelow: localClip.minY)
    for index in firstLine..<lines.count {
      let line = lines[index]
      if line.origin.y - line.ascent - Self.clipSlack > localClip.maxY {
        break
      }
      ctx.textPosition = CGPoint(x: origin.x + line.origin.x, y: origin.y + line.origin.y)
      CTLineDraw(line.line, ctx)
    }
    ctx.restoreGState()

    for fill in decorations {
      guard fill.rect.intersects(localClip) else {
        continue
      }
      ctx.setFillColor(fill.color.cgColor)
      ctx.fill(fill.rect.offsetBy(dx: origin.x, dy: origin.y))
    }
    for item in boxes {
      guard item.rect.insetBy(dx: -2, dy: -2).intersects(localClip) else {
        continue
      }
      let rect = item.rect.offsetBy(dx: origin.x, dy: origin.y)
      switch item.box.shape {
      case .cube:
        if item.box.hollow {
          let inset = rect.insetBy(dx: 0.75, dy: 0.75)
          ctx.addPath(CGPath(roundedRect: inset, cornerWidth: 2, cornerHeight: 2, transform: nil))
          ctx.setStrokeColor(item.box.color.cgColor)
          ctx.setLineWidth(1.5)
          ctx.strokePath()
        } else {
          ctx.addPath(CGPath(roundedRect: rect, cornerWidth: 2, cornerHeight: 2, transform: nil))
          ctx.setFillColor(item.box.color.cgColor)
          ctx.fillPath()
        }
      case .layers:
        let x0 = rect.minX + 0.5
        let x1 = rect.maxX - 0.5
        let xm = rect.midX
        let y0 = rect.minY + 0.5
        let h = rect.height - 1.0
        ctx.saveGState()
        ctx.setStrokeColor(item.box.color.cgColor)
        ctx.setLineWidth(1.2)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        ctx.move(to: CGPoint(x: xm, y: y0))
        ctx.addLine(to: CGPoint(x: x1, y: y0 + h * 0.28))
        ctx.addLine(to: CGPoint(x: xm, y: y0 + h * 0.56))
        ctx.addLine(to: CGPoint(x: x0, y: y0 + h * 0.28))
        ctx.closePath()
        ctx.move(to: CGPoint(x: x0, y: y0 + h * 0.54))
        ctx.addLine(to: CGPoint(x: xm, y: y0 + h * 0.80))
        ctx.addLine(to: CGPoint(x: x1, y: y0 + h * 0.54))
        ctx.move(to: CGPoint(x: x0, y: y0 + h * 0.76))
        ctx.addLine(to: CGPoint(x: xm, y: y0 + h * 1.00))
        ctx.addLine(to: CGPoint(x: x1, y: y0 + h * 0.76))
        ctx.strokePath()
        ctx.restoreGState()
      }
    }
  }

  /// First line whose bottom (with overhang slack) reaches `minY`.
  private func firstLineIndex(atOrBelow minY: CGFloat) -> Int {
    guard minY.isFinite else { return 0 }
    var lo = 0
    var hi = lines.count
    while lo < hi {
      let mid = (lo + hi) / 2
      if lines[mid].origin.y + lines[mid].descent + Self.clipSlack < minY {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
    return lo
  }

  // MARK: Hit testing

  /// Returns the tappable payload under `point` (layout-local, y-down).
  public func refTarget(at point: CGPoint, slop: CGFloat = 4) -> StreamRefTarget? {
    if let exact = refTarget(at: point, tolerance: 0) {
      return exact
    }
    return refTarget(at: point, tolerance: slop)
  }

  private func refTarget(at point: CGPoint, tolerance: CGFloat) -> StreamRefTarget? {
    for line in lines {
      let top = line.origin.y - line.ascent - tolerance
      let bottom = line.origin.y + line.descent + tolerance
      guard point.y >= top, point.y <= bottom else { continue }
      for run in CTLineGetGlyphRuns(line.line) as? [CTRun] ?? [] {
        let attrs = CTRunGetAttributes(run) as NSDictionary
        guard let target = attrs[StreamTextKey.ref.rawValue] as? StreamRefTarget else { continue }
        let range = CTRunGetStringRange(run)
        let x0 = CGFloat(CTLineGetOffsetForStringIndex(line.line, range.location, nil))
        let x1 = CGFloat(
          CTLineGetOffsetForStringIndex(line.line, range.location + range.length, nil))
        let minX = line.origin.x + min(x0, x1) - tolerance
        let maxX = line.origin.x + max(x0, x1) + tolerance
        if point.x >= minX, point.x <= maxX {
          return target
        }
      }
    }
    return nil
  }

  // MARK: Internals

  private static func truncate(
    _ line: CTLine,
    attributed: NSAttributedString,
    at start: Int,
    width: CGFloat,
    mode: Truncation
  ) -> CTLine {
    let lineWidth = CGFloat(
      CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line))
    guard lineWidth > width else { return line }
    let attrIndex = min(max(0, start), max(0, attributed.length - 1))
    var attrs = attributed.attributes(at: attrIndex, effectiveRange: nil)
    attrs.removeValue(forKey: StreamTextKey.pill)
    attrs.removeValue(forKey: StreamTextKey.box)
    attrs.removeValue(forKey: StreamTextKey.runDelegate)
    if attrs[StreamTextKey.color] == nil || attrs[StreamTextKey.box] != nil {
      attrs[StreamTextKey.color] = StreamColor.black.cgColor
    }
    let token = CTLineCreateWithAttributedString(
      NSAttributedString(string: "\u{2026}", attributes: attrs) as CFAttributedString)
    let type: CTLineTruncationType = mode == .middle ? .middle : .end
    return CTLineCreateTruncatedLine(line, Double(width), type, token) ?? line
  }

  private static func isTrimmable(_ ch: unichar) -> Bool {
    ch == 0x20 || ch == 0x0A || ch == 0x0D || ch == 0x09
  }

  private static func collectDecorations(
    lines: [Line],
    string: NSString,
    maxWidth: CGFloat,
    backgrounds: inout [Fill],
    decorations: inout [Fill],
    boxes: inout [Box]
  ) {
    for line in lines {
      let runs = CTLineGetGlyphRuns(line.line) as? [CTRun] ?? []
      var pillGroup: (pill: StreamPill, start: Int, end: Int, font: CTFont)?

      func flushPill() {
        guard let group = pillGroup else { return }
        pillGroup = nil
        var start = group.start
        var end = group.end
        while end > start, isTrimmable(string.character(at: end - 1)) {
          end -= 1
        }
        while start < end, isTrimmable(string.character(at: start)) {
          start += 1
        }
        guard end > start else { return }
        let x0 = CGFloat(CTLineGetOffsetForStringIndex(line.line, start, nil))
        let x1 = CGFloat(CTLineGetOffsetForStringIndex(line.line, end, nil))
        guard x1 - x0 > 0.5 else { return }
        let ascent = CTFontGetAscent(group.font)
        let descent = CTFontGetDescent(group.font)
        let pill = group.pill
        let left = max(0.5, line.origin.x + x0 - pill.horizontalExpand)
        let right = min(maxWidth - 0.5, line.origin.x + x1 + pill.horizontalExpand)
        let top = line.origin.y - ascent - pill.verticalPad
        let bottom = line.origin.y + descent + pill.verticalPad
        let rect = CGRect(
          x: left, y: top, width: max(4, right - left), height: max(12, bottom - top))
        backgrounds.append(Fill(rect: rect, color: pill.fill, cornerRadius: pill.cornerRadius))
      }

      for run in runs {
        let attrs = CTRunGetAttributes(run) as NSDictionary
        let range = CTRunGetStringRange(run)
        let runStart = range.location
        let runEnd = range.location + range.length
        let font =
          (attrs[StreamTextKey.font.rawValue] as! CTFont?) ?? CTFontCreateUIFontForLanguage(
            .system, 15, nil)!

        if let pill = attrs[StreamTextKey.pill.rawValue] as? StreamPill {
          if let group = pillGroup, group.pill === pill, group.end == runStart {
            let bigger = CTFontGetSize(font) > CTFontGetSize(group.font) ? font : group.font
            pillGroup = (pill, group.start, runEnd, bigger)
          } else {
            flushPill()
            pillGroup = (pill, runStart, runEnd, font)
          }
        } else {
          flushPill()
        }

        let x0 = CGFloat(CTLineGetOffsetForStringIndex(line.line, runStart, nil))
        let x1 = CGFloat(CTLineGetOffsetForStringIndex(line.line, runEnd, nil))
        let runLeft = line.origin.x + min(x0, x1)
        let runWidth = abs(x1 - x0)

        if let underline = attrs[StreamTextKey.underline.rawValue] as? StreamDecoration {
          var trimmedEnd = runEnd
          while trimmedEnd > runStart, isTrimmable(string.character(at: trimmedEnd - 1)) {
            trimmedEnd -= 1
          }
          let tx1 = CGFloat(CTLineGetOffsetForStringIndex(line.line, trimmedEnd, nil))
          let thickness = max(1, CTFontGetUnderlineThickness(font))
          let y = line.origin.y - CTFontGetUnderlinePosition(font) - thickness / 2
          let rect = CGRect(
            x: runLeft, y: y, width: max(0, line.origin.x + tx1 - runLeft), height: thickness)
          if rect.width > 0 {
            decorations.append(Fill(rect: rect, color: underline.color, cornerRadius: 0))
          }
        }
        if let strike = attrs[StreamTextKey.strike.rawValue] as? StreamDecoration {
          let thickness = max(1, CTFontGetUnderlineThickness(font))
          let y = line.origin.y - CTFontGetXHeight(font) / 2 - thickness / 2
          decorations.append(
            Fill(
              rect: CGRect(x: runLeft, y: y, width: runWidth, height: thickness),
              color: strike.color, cornerRadius: 0))
        }
        if let box = attrs[StreamTextKey.box.rawValue] as? StreamInlineBox {
          let rect = CGRect(
            x: runLeft, y: line.origin.y - box.ascent, width: box.side, height: box.side)
          boxes.append(Box(rect: rect, box: box))
        }
      }
      flushPill()
    }
  }
}
