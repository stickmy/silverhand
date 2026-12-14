import CoreGraphics
import CoreText
import Foundation

/// Fenced code block: headerless horizontally scrollable code with a floating
/// top-right Copy button (`headerHeight` and `label` remain for Mermaid's header).
public struct CodeBlockLayout: @unchecked Sendable {
  public static let headerHeight: CGFloat = 30
  public static let codePadding: CGFloat = 10
  public static let minHeight: CGFloat = 38

  public let label: TextLayout
  public let code: TextLayout
  public let source: String
  public let isOwnBubble: Bool

  /// Scrollable content width of the code area (code + padding).
  public var contentWidth: CGFloat { code.size.width + Self.codePadding * 2 }
  public var codeAreaHeight: CGFloat { code.size.height + Self.codePadding * 2 }

  public func height(hairline _: CGFloat) -> CGFloat {
    max(Self.minHeight, codeAreaHeight)
  }

  static func make(
    language: String?, code: String, env: StreamLayoutEnvironment, isOwnBubble: Bool = false
  ) -> CodeBlockLayout {
    let labelText = (language?.isEmpty == false) ? language! : "code"
    let labelColor = isOwnBubble ? env.theme.ownText.withAlpha(0.75) : env.theme.textMuted
    let label = TextLayout.singleLine(
      InlineTextBuilder.plain(
        labelText, font: env.fonts.font(11, .medium, design: .monospaced),
        color: labelColor),
      width: 240
    )
    // Code never wraps: lay out at an effectively unbounded width and scroll horizontally.
    let codeLayout = TextLayout(
      InlineTextBuilder.code(code, env: env, onDarkSurface: isOwnBubble || env.theme.dark),
      width: 100_000,
      lineSpacing: InlineTextBuilder.codeLineSpacing
    )
    return CodeBlockLayout(
      label: label, code: codeLayout, source: code, isOwnBubble: isOwnBubble)
  }
}

public struct MermaidBlockLayout: @unchecked Sendable {
  /// Position of this diagram among the message's Mermaid blocks (view-state key).
  public let index: Int
  public let source: String
  public let image: CGImage?
  public let imageHeight: CGFloat
  /// True when showing source, either by user choice or because rendering failed.
  public let showingSource: Bool
  public let failed: Bool
  public let sourceCode: CodeBlockLayout

  public func height(hairline: CGFloat) -> CGFloat {
    CodeBlockLayout.headerHeight + hairline
      + (showingSource ? sourceCode.codeAreaHeight : imageHeight)
  }
}

public struct TableLayout: @unchecked Sendable {
  public struct Cell: @unchecked Sendable {
    public let text: TextLayout
    /// Text origin + size in table-content coordinates.
    public let frame: CGRect
  }

  public static let cellInsetX: CGFloat = 8
  public static let cellInsetY: CGFloat = 6

  public let cells: [Cell]
  public let headerHeight: CGFloat
  public let separators: [CGRect]
  public let contentSize: CGSize
}

public enum BodyElement: @unchecked Sendable {
  /// Text drawn with its top-left at `frame.origin`.
  case text(TextLayout, CGRect)
  case rule(CGRect, StreamColor)
  case rail(CGRect, StreamColor)
  case code(CodeBlockLayout, CGRect)
  case table(TableLayout, CGRect)
  case mermaid(MermaidBlockLayout, CGRect)

  public var frame: CGRect {
    switch self {
    case .text(_, let f), .rule(let f, _), .rail(let f, _), .code(_, let f), .table(_, let f),
      .mermaid(_, let f):
      return f
    }
  }
}

/// Flat, absolutely positioned rendering of a Markdown block tree. Nesting
/// (quotes, lists) only exists while laying out; the renderer just places
/// elements.
public struct BodyLayout: @unchecked Sendable {
  public static let empty = BodyLayout(elements: [], size: .zero)

  public let elements: [BodyElement]
  /// `width` is the widest content actually used (for shrink-wrapped bubbles).
  public let size: CGSize

  public struct Options: Sendable {
    public var isOwnBubble: Bool
    public var blockSpacing: CGFloat
    public var mermaidShowingSource: Set<Int>

    public init(
      isOwnBubble: Bool = false, blockSpacing: CGFloat = 8, mermaidShowingSource: Set<Int> = []
    ) {
      self.isOwnBubble = isOwnBubble
      self.blockSpacing = blockSpacing
      self.mermaidShowingSource = mermaidShowingSource
    }
  }

  public static func make(
    blocks: [ParsedMessageBlock],
    width: CGFloat,
    env: StreamLayoutEnvironment,
    options: Options
  ) -> BodyLayout {
    guard !blocks.isEmpty, width > 0 else { return .empty }
    var builder = Builder(env: env, options: options)
    let (height, used) = builder.layout(
      blocks, x: 0, y: 0, width: width, spacing: options.blockSpacing)
    return BodyLayout(
      elements: builder.elements, size: CGSize(width: ceil(used), height: ceil(height)))
  }

  private struct Builder {
    let env: StreamLayoutEnvironment
    let options: Options
    var elements: [BodyElement] = []
    var mermaidIndex = 0

    init(env: StreamLayoutEnvironment, options: Options) {
      self.env = env
      self.options = options
    }

    var isOwn: Bool { options.isOwnBubble }

    /// Lays out `blocks` stacked vertically; returns (height, used width).
    mutating func layout(
      _ blocks: [ParsedMessageBlock], x: CGFloat, y: CGFloat, width: CGFloat, spacing: CGFloat
    ) -> (CGFloat, CGFloat) {
      var cursor = y
      var used: CGFloat = 0
      for (idx, block) in blocks.enumerated() {
        if idx > 0 {
          cursor += spacing
        }
        let (h, w) = layout(block, x: x, y: cursor, width: width)
        cursor += h
        used = max(used, w)
      }
      return (cursor - y, used)
    }

    mutating func layout(_ block: ParsedMessageBlock, x: CGFloat, y: CGFloat, width: CGFloat) -> (
      CGFloat, CGFloat
    ) {
      let hairline = env.hairline
      switch block {
      case .paragraph(let runs):
        return text(
          InlineTextBuilder.message(runs: runs, env: env, isOwnBubble: isOwn), x: x, y: y,
          width: width)

      case .heading(let level, let runs):
        return text(
          InlineTextBuilder.message(runs: runs, env: env, isOwnBubble: isOwn, headingLevel: level),
          x: x, y: y, width: width)

      case .codeBlock(let language, let code):
        let layout = CodeBlockLayout.make(
          language: language, code: code, env: env, isOwnBubble: isOwn)
        let h = layout.height(hairline: hairline)
        elements.append(.code(layout, CGRect(x: x, y: y, width: width, height: h)))
        return (h, width)

      case .mermaid(let source):
        let index = mermaidIndex
        mermaidIndex += 1
        let wantsSource = options.mermaidShowingSource.contains(index)
        let rendered =
          wantsSource
          ? nil
          : MermaidRenderCache.shared.render(source: source, dark: env.theme.dark, scale: env.scale)
        let failed = !wantsSource && rendered == nil
        var imageHeight: CGFloat = 0
        if let rendered {
          let aspect = rendered.size.height / max(1, rendered.size.width)
          imageHeight = min(320, max(100, 280 * aspect))
        }
        let layout = MermaidBlockLayout(
          index: index,
          source: source,
          image: rendered?.image,
          imageHeight: imageHeight,
          showingSource: wantsSource || failed,
          failed: failed,
          sourceCode: CodeBlockLayout.make(language: "mermaid", code: source, env: env)
        )
        let h = layout.height(hairline: hairline)
        elements.append(.mermaid(layout, CGRect(x: x, y: y, width: width, height: h)))
        return (h, width)

      case .blockquote(let nested):
        let railInset: CGFloat = 13
        let railIndex = elements.count
        let (innerH, innerW) = layout(
          nested, x: x + railInset, y: y, width: max(1, width - railInset), spacing: 6)
        let railColor = isOwn ? env.theme.ownText.withAlpha(0.45) : env.theme.border
        let rail = BodyElement.rail(
          CGRect(x: x, y: y + 2, width: 3, height: max(0, innerH - 4)), railColor)
        elements.insert(rail, at: railIndex)
        return (innerH, railInset + innerW)

      case .list(let ordered, let startIndex, let items):
        var cursor = y
        var used: CGFloat = 0
        let markerFont = env.fonts.font(14, .medium)
        let markerColor = isOwn ? env.theme.ownText.withAlpha(0.8) : env.theme.textMuted
        for (idx, item) in items.enumerated() {
          if idx > 0 {
            cursor += 4
          }
          let markerText: String
          if let checked = item.checkbox {
            markerText = checked ? "\u{2611}" : "\u{2610}"
          } else {
            markerText = ordered ? "\(startIndex + idx)." : "\u{2022}"
          }
          let marker = TextLayout.singleLine(
            InlineTextBuilder.plain(markerText, font: markerFont, color: markerColor), width: 80)
          let bodyX = x + marker.size.width + 6
          let bodyWidth = max(1, width - marker.size.width - 6)
          let firstBodyElement = elements.count
          let (bodyH, bodyW) = layout(
            item.blocks, x: bodyX, y: cursor, width: bodyWidth, spacing: 4)
          // Baseline-align the marker with the item's first text line when there is one.
          var markerY = cursor
          if firstBodyElement < elements.count,
            case .text(let firstText, let firstFrame) = elements[firstBodyElement],
            let firstLine = firstText.lines.first,
            let markerLine = marker.lines.first
          {
            markerY = firstFrame.minY + firstLine.origin.y - markerLine.origin.y
          }
          elements.append(
            .text(marker, CGRect(origin: CGPoint(x: x, y: markerY), size: marker.size)))
          let rowH = max(bodyH, markerY - cursor + marker.size.height)
          cursor += rowH
          used = max(used, marker.size.width + 6 + bodyW)
        }
        return (cursor - y, used)

      case .table(let headers, let rows):
        // Columns always fill at least `width`; wider tables scroll horizontally inside the frame.
        let layout = table(headers: headers, rows: rows, width: width)
        let frame = CGRect(x: x, y: y, width: width, height: layout.contentSize.height)
        elements.append(.table(layout, frame))
        return (frame.height, width)

      case .thematicBreak:
        let color = isOwn ? env.theme.ownText.withAlpha(0.28) : env.theme.border
        elements.append(.rule(CGRect(x: x, y: y, width: width, height: hairline), color))
        return (1, width)

      case .oversizedPlainText(let raw):
        let color = isOwn ? env.theme.ownText : env.theme.textSecondary
        let attr = InlineTextBuilder.plain(
          raw, font: env.fonts.font(12.5, design: .monospaced), color: color)
        let layout = TextLayout(attr, width: width)
        elements.append(.text(layout, CGRect(origin: CGPoint(x: x, y: y), size: layout.size)))
        return (layout.size.height, layout.size.width)
      }
    }

    /// Paragraph-style text with the renderer's historical 2pt top/bottom inset.
    mutating func text(_ attr: NSAttributedString, x: CGFloat, y: CGFloat, width: CGFloat) -> (
      CGFloat, CGFloat
    ) {
      let layout = TextLayout(attr, width: width, lineSpacing: InlineTextBuilder.bodyLineSpacing)
      elements.append(.text(layout, CGRect(origin: CGPoint(x: x, y: y + 2), size: layout.size)))
      return (layout.size.height + 4, layout.size.width)
    }

    func table(headers: [[ParsedInlineRun]], rows: [[[ParsedInlineRun]]], width: CGFloat)
      -> TableLayout
    {
      let columnCount = max(headers.count, rows.map(\.count).max() ?? 0)
      guard columnCount > 0 else {
        return TableLayout(cells: [], headerHeight: 0, separators: [], contentSize: .zero)
      }
      let insetX = TableLayout.cellInsetX
      let insetY = TableLayout.cellInsetY
      var allRows: [[NSAttributedString]] = []
      if !headers.isEmpty {
        allRows.append(
          headers.map { InlineTextBuilder.message(runs: $0, env: env, isOwnBubble: isOwn) })
      }
      for row in rows {
        allRows.append(
          row.map { InlineTextBuilder.message(runs: $0, env: env, isOwnBubble: isOwn) })
      }

      // Column widths: natural single-line width clamped to [96, 260]; leftover
      // space is shared equally so narrow tables still fill the bubble.
      var widths = Array(repeating: CGFloat(96), count: columnCount)
      for row in allRows {
        for (col, attr) in row.enumerated() where col < columnCount {
          let natural = TextLayout(attr, width: 100_000).size.width + insetX * 2
          widths[col] = min(260, max(widths[col], natural))
        }
      }
      let total = widths.reduce(0, +)
      if total < width {
        let extra = (width - total) / CGFloat(columnCount)
        widths = widths.map { $0 + extra }
      }

      var cells: [TableLayout.Cell] = []
      var separators: [CGRect] = []
      var cursor: CGFloat = 0
      var headerHeight: CGFloat = 0
      let contentWidth = widths.reduce(0, +)
      for (rowIdx, row) in allRows.enumerated() {
        let isHeader = !headers.isEmpty && rowIdx == 0
        if rowIdx > 0 {
          separators.append(CGRect(x: 0, y: cursor, width: contentWidth, height: env.hairline))
          cursor += env.hairline
        }
        var rowCells: [(TextLayout, CGFloat)] = []
        var rowHeight: CGFloat = 0
        var colX: CGFloat = 0
        for col in 0..<columnCount {
          let attr = col < row.count ? row[col] : NSAttributedString()
          let layout = TextLayout(
            attr, width: max(1, widths[col] - insetX * 2),
            lineSpacing: InlineTextBuilder.bodyLineSpacing)
          rowCells.append((layout, colX))
          rowHeight = max(rowHeight, layout.size.height)
          colX += widths[col]
        }
        rowHeight += insetY * 2 + 4
        for (layout, cx) in rowCells {
          cells.append(
            TableLayout.Cell(
              text: layout,
              frame: CGRect(
                x: cx + insetX, y: cursor + insetY + 2, width: layout.size.width,
                height: layout.size.height)
            ))
        }
        if isHeader {
          headerHeight = rowHeight
        }
        cursor += rowHeight
      }
      return TableLayout(
        cells: cells,
        headerHeight: headerHeight,
        separators: separators,
        contentSize: CGSize(width: ceil(contentWidth), height: ceil(cursor))
      )
    }
  }
}
