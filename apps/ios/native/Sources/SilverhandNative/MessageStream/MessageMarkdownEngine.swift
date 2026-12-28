import Foundation
import Markdown

public struct InlineStyle: OptionSet, Hashable, Sendable {
  public let rawValue: Int
  public init(rawValue: Int) { self.rawValue = rawValue }

  public static let bold = InlineStyle(rawValue: 1 << 0)
  public static let italic = InlineStyle(rawValue: 1 << 1)
  public static let strikethrough = InlineStyle(rawValue: 1 << 2)
  public static let code = InlineStyle(rawValue: 1 << 3)
}

public enum ParsedInlineChipKind: String, Equatable, Sendable {
  case mention
  case channel
  case conv
  case task
  case artifact
  case locator
}

public enum ParsedInlineRun: Equatable, Sendable {
  case text(String, InlineStyle)
  case lineBreak
  case link(label: String, url: String, style: InlineStyle)
  case chip(
    kind: ParsedInlineChipKind,
    id: String,
    label: String,
    statusColor: String?,
    clickable: Bool,
    dimmed: Bool = false
  )
  case inertReference(String)
}

public struct ParsedListItem: Equatable, Sendable {
  public let checkbox: Bool? // nil = plain item, true = checked, false = unchecked
  public let blocks: [ParsedMessageBlock]
}

public enum ParsedMessageBlock: Equatable, Sendable {
  case paragraph([ParsedInlineRun])
  case heading(level: Int, runs: [ParsedInlineRun])
  case codeBlock(language: String?, code: String)
  case mermaid(source: String)
  case blockquote([ParsedMessageBlock])
  case list(ordered: Bool, startIndex: Int, items: [ParsedListItem])
  case table(headers: [[ParsedInlineRun]], rows: [[[ParsedInlineRun]]])
  case thematicBreak
  case oversizedPlainText(String)
}

/// Parses raw Silverhand Markdown on a background queue using Apple `swift-markdown`
/// (`cmark-gfm`) + `SilverhandRefScanner`. Thread-safe and stateless.
public enum MessageMarkdownEngine {
  /// Matches `MESSAGE_RENDER_BUDGET_BYTES` in `packages/app-ui`.
  public static let renderBudgetBytes = 128 * 1024

  public static func parse(
    content: String,
    refs: StreamMessageRefs = StreamMessageRefs(),
    resolveTasks: Bool = true
  ) -> [ParsedMessageBlock] {
    if content.isEmpty {
      return []
    }
    if content.utf8.count > renderBudgetBytes {
      let truncated = String(content.prefix(16_384))
      return [.oversizedPlainText(truncated)]
    }

    let document = Document(parsing: content)
    let lineIndex = SourceLineIndex(source: content)
    var blocks: [ParsedMessageBlock] = []
    blocks.reserveCapacity(8)
    for child in document.children {
      appendBlock(child, source: content, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &blocks)
    }
    return blocks
  }

  private static func appendBlock(
    _ markup: Markup,
    source: String,
    lineIndex: SourceLineIndex,
    refs: StreamMessageRefs,
    resolveTasks: Bool,
    into out: inout [ParsedMessageBlock]
  ) {
    switch markup {
    case let p as Paragraph:
      let runs = collectRuns(p.children, style: [], source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks)
      if !runs.isEmpty {
        out.append(.paragraph(runs))
      }

    case let h as Heading:
      let runs = collectRuns(h.children, style: [], source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks)
      out.append(.heading(level: h.level, runs: runs))

    case let cb as CodeBlock:
      let lang = cb.language?.trimmingCharacters(in: .whitespacesAndNewlines)
      let code = cb.code.hasSuffix("\n") ? String(cb.code.dropLast()) : cb.code
      if let lang, lang.lowercased() == "mermaid" {
        out.append(.mermaid(source: code))
      } else {
        out.append(.codeBlock(language: (lang?.isEmpty == false) ? lang : nil, code: code))
      }

    case let bq as BlockQuote:
      var nested: [ParsedMessageBlock] = []
      for child in bq.children {
        appendBlock(child, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &nested)
      }
      if !nested.isEmpty {
        out.append(.blockquote(nested))
      }

    case let ul as UnorderedList:
      let items: [ParsedListItem] = Array(ul.listItems.map { item -> ParsedListItem in
        var blocks: [ParsedMessageBlock] = []
        for child in item.children {
          appendBlock(child, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &blocks)
        }
        let checked: Bool? = item.checkbox.map { $0 == .checked }
        return ParsedListItem(checkbox: checked, blocks: blocks)
      })
      if !items.isEmpty {
        out.append(.list(ordered: false, startIndex: 1, items: items))
      }

    case let ol as OrderedList:
      let items: [ParsedListItem] = Array(ol.listItems.map { item -> ParsedListItem in
        var blocks: [ParsedMessageBlock] = []
        for child in item.children {
          appendBlock(child, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &blocks)
        }
        let checked: Bool? = item.checkbox.map { $0 == .checked }
        return ParsedListItem(checkbox: checked, blocks: blocks)
      })
      if !items.isEmpty {
        out.append(.list(ordered: true, startIndex: Int(ol.startIndex), items: items))
      }

    case let table as Table:
      var headers: [[ParsedInlineRun]] = []
      for cell in table.head.cells {
        headers.append(collectRuns(cell.children, style: [.bold], source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks))
      }
      var rows: [[[ParsedInlineRun]]] = []
      for row in table.body.rows {
        var cols: [[ParsedInlineRun]] = []
        for cell in row.cells {
          cols.append(collectRuns(cell.children, style: [], source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks))
        }
        rows.append(cols)
      }
      out.append(.table(headers: headers, rows: rows))

    case is ThematicBreak:
      out.append(.thematicBreak)

    case let html as HTMLBlock:
      // Raw HTML is never executed; render literally as plain text matching rehype-raw disabled.
      let raw = html.rawHTML.trimmingCharacters(in: .newlines)
      if !raw.isEmpty {
        out.append(.paragraph([.text(raw, [])]))
      }

    default:
      for child in markup.children {
        appendBlock(child, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
      }
    }
  }

  private static func collectRuns(
    _ children: MarkupChildren,
    style: InlineStyle,
    source: String,
    lineIndex: SourceLineIndex,
    refs: StreamMessageRefs,
    resolveTasks: Bool
  ) -> [ParsedInlineRun] {
    var out: [ParsedInlineRun] = []
    for child in children {
      appendInline(child, style: style, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
    }
    return out
  }

  private static func appendInline(
    _ node: Markup,
    style: InlineStyle,
    source: String,
    lineIndex: SourceLineIndex,
    refs: StreamMessageRefs,
    resolveTasks: Bool,
    into out: inout [ParsedInlineRun]
  ) {
    switch node {
    case let t as Markdown.Text:
      let tokens = SilverhandRefScanner.scanText(t.string, resolveTasks: resolveTasks)
      for tok in tokens {
        switch tok.kind {
        case .text:
          if let v = tok.value, !v.isEmpty {
            out.append(.text(v, style))
          }
        case .mention:
          let handle = tok.id ?? ""
          if let resolved = refs.mentions?[handle] {
            out.append(.chip(kind: .mention, id: handle, label: "@\(resolved.label)", statusColor: nil, clickable: true))
          } else {
            out.append(.chip(kind: .mention, id: handle, label: tok.text ?? "@\(handle)", statusColor: nil, clickable: false))
          }
        case .channel:
          let name = tok.id ?? ""
          if let resolved = refs.channels?[name] {
            out.append(.chip(kind: .channel, id: resolved.id, label: "#\(resolved.title)", statusColor: nil, clickable: true))
          } else {
            out.append(.text(tok.text ?? "#\(name)", style))
          }
        case .conv:
          let convId = tok.id ?? ""
          if let resolved = refs.conversations?[convId] {
            out.append(.chip(kind: .conv, id: resolved.id, label: "#\(resolved.title)", statusColor: nil, clickable: true))
          } else {
            out.append(.chip(kind: .conv, id: convId, label: tok.text ?? "#conv:\(convId)", statusColor: nil, clickable: true))
          }
        case .task:
          let num = tok.id ?? ""
          if let resolved = refs.tasks?[num] {
            let label = resolved.title.isEmpty ? "#\(resolved.number)" : "#\(resolved.number) \(resolved.title)"
            out.append(.chip(kind: .task, id: resolved.id, label: label, statusColor: resolved.statusColor, clickable: true))
          } else {
            out.append(.chip(kind: .task, id: num, label: tok.text ?? "#task:\(num)", statusColor: nil, clickable: false))
          }
        case .artifact:
          let num = tok.id ?? ""
          if let resolved = refs.artifacts?[num] {
            let label = resolved.title.isEmpty ? "#artifact:\(resolved.number)" : resolved.title
            out.append(.chip(kind: .artifact, id: resolved.id, label: label, statusColor: nil, clickable: true))
          } else {
            out.append(.text(tok.text ?? "#artifact:\(num)", style))
          }
        case .bareTask:
          let num = tok.id ?? ""
          if let resolved = refs.tasks?[num] {
            let label = resolved.title.isEmpty ? "#\(resolved.number)" : "#\(resolved.number) \(resolved.title)"
            out.append(.chip(kind: .task, id: resolved.id, label: label, statusColor: resolved.statusColor, clickable: true))
          } else {
            // Bare `#<n>` demotes to literal text when unresolved.
            out.append(.text(tok.text ?? "#\(num)", style))
          }
        }
      }

    case let c as InlineCode:
      out.append(.text(c.code, style.union(.code)))

    case is SoftBreak, is LineBreak:
      // Matches remark-breaks: soft newlines inside paragraphs render as line breaks.
      out.append(.lineBreak)

    case let strong as Strong:
      for child in strong.children {
        appendInline(child, style: style.union(.bold), source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
      }

    case let em as Emphasis:
      for child in em.children {
        appendInline(child, style: style.union(.italic), source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
      }

    case let del as Strikethrough:
      for child in del.children {
        appendInline(child, style: style.union(.strikethrough), source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
      }

    case let link as Markdown.Link:
      let rawDest = link.destination ?? ""
      let visible = extractPlainText(link)
      if SilverhandRefScanner.isReferenceScheme(rawDest) {
        if let authored = bareAutolinkDestination(for: link, lineIndex: lineIndex) {
          if let canonical = SilverhandRefScanner.parseCanonicalReference(authored) {
            let label = refs.mentions?[canonical.handle].map { "@\($0.label)" } ?? "@\(canonical.handle)"
            let clickable = refs.mentions?[canonical.handle] != nil
            out.append(.chip(kind: .mention, id: canonical.handle, label: label, statusColor: nil, clickable: clickable))
          } else if let locator = refs.locators?[authored] {
            out.append(
              .chip(
                kind: .locator,
                id: authored,
                label: locator.label,
                statusColor: nil,
                clickable: locator.clickable,
                dimmed: locator.dimmed == true
              )
            )
          } else {
            out.append(.inertReference(visible.isEmpty ? authored : visible))
          }
        } else {
          // Labelled link with `silverhand://` scheme is refused (anti-spoof contract).
          out.append(.inertReference(visible.isEmpty ? rawDest : visible))
        }
      } else {
        out.append(.link(label: visible.isEmpty ? rawDest : visible, url: rawDest, style: style))
      }

    case let img as Markdown.Image:
      let alt = extractPlainText(img)
      let url = img.source ?? ""
      out.append(.link(label: alt.isEmpty ? url : alt, url: url, style: style))

    case let html as InlineHTML:
      out.append(.text(html.rawHTML, style))

    default:
      for child in node.children {
        appendInline(child, style: style, source: source, lineIndex: lineIndex, refs: refs, resolveTasks: resolveTasks, into: &out)
      }
    }
  }

  private static func extractPlainText(_ markup: Markup) -> String {
    var result = ""
    func visit(_ node: Markup) {
      if let t = node as? Markdown.Text {
        result += t.string
      } else if let c = node as? InlineCode {
        result += c.code
      } else {
        for child in node.children {
          visit(child)
        }
      }
    }
    visit(markup)
    return result
  }

  /// Verifies bare CommonMark autolink `<dest>` directly against the original source bytes.
  /// Returns the authored destination bytes inside `<...>` when proven, or nil otherwise.
  public static func bareAutolinkDestination(for link: Markdown.Link, lineIndex: SourceLineIndex) -> String? {
    if let slice = lineIndex.slice(range: link.range),
       slice.hasPrefix("<"),
       slice.hasSuffix(">"),
       slice.count > 2
    {
      let inner = String(slice.dropFirst().dropLast())
      if !inner.contains("<"), !inner.contains(">") {
        return inner
      }
    }

    // Fallback when cmark-gfm adds container `block_offset`, tab expansion, or BOM
    // column drift on continuation lines: require a single-line bare-autolink AST
    // (`childCount == 1`, single `Text` child spanning `(lower + 1)..<(upper - 1)`)
    // and verify the nearest matching delimiter on that source line is `<...>`.
    guard link.childCount == 1,
          let textChild = link.child(at: 0) as? Markdown.Text,
          let linkRange = link.range,
          let childRange = textChild.range,
          linkRange.lowerBound.line == linkRange.upperBound.line,
          childRange.lowerBound.line == linkRange.lowerBound.line,
          childRange.upperBound.line == linkRange.upperBound.line,
          childRange.lowerBound.column == linkRange.lowerBound.column + 1,
          childRange.upperBound.column == linkRange.upperBound.column - 1
    else {
      return nil
    }

    let candidate = textChild.string
    guard !candidate.isEmpty,
          !candidate.contains("<"),
          !candidate.contains(">"),
          let sourceLine = lineIndex.line(at: linkRange.lowerBound.line)
    else {
      return nil
    }

    let targetUtf8Offset = max(0, linkRange.lowerBound.column - 1)
    let angleMatch = closestUtf8Offset(
      of: "<\(candidate)>",
      in: sourceLine,
      near: targetUtf8Offset
    )
    guard let angleOffset = angleMatch else {
      return nil
    }

    if let bracketOffset = closestUtf8Offset(
      of: "[\(candidate)]",
      in: sourceLine,
      near: targetUtf8Offset
    ) {
      let angleDistance = abs(angleOffset - targetUtf8Offset)
      let bracketDistance = abs(bracketOffset - targetUtf8Offset)
      if bracketDistance <= angleDistance {
        return nil
      }
    }

    return candidate
  }

  private static func closestUtf8Offset(
    of needle: String,
    in haystack: Substring,
    near targetOffset: Int
  ) -> Int? {
    var searchStart = haystack.startIndex
    var bestOffset: Int?
    var bestDistance = Int.max
    while let range = haystack.range(of: needle, range: searchStart..<haystack.endIndex) {
      let utf8Offset = haystack[..<range.lowerBound].utf8.count
      let distance = abs(utf8Offset - targetOffset)
      if distance < bestDistance {
        bestDistance = distance
        bestOffset = utf8Offset
      }
      searchStart = haystack.index(after: range.lowerBound)
    }
    return bestOffset
  }
}

/// Maps swift-markdown 1-based `(line, utf8Column)` positions back into the source string.
public struct SourceLineIndex {
  private let source: String
  private let lineStarts: [String.UTF8View.Index]

  public init(source: String) {
    self.source = source
    var starts: [String.UTF8View.Index] = [source.utf8.startIndex]
    var idx = source.utf8.startIndex
    while idx < source.utf8.endIndex {
      let byte = source.utf8[idx]
      let next = source.utf8.index(after: idx)
      if byte == 0x0A { // '\n'
        starts.append(next)
      }
      idx = next
    }
    self.lineStarts = starts
  }

  public func line(at lineNumber: Int) -> Substring? {
    let lineIdx = lineNumber - 1
    guard lineIdx >= 0, lineIdx < lineStarts.count else {
      return nil
    }
    let start = lineStarts[lineIdx]
    let rawEnd: String.UTF8View.Index
    if lineIdx + 1 < lineStarts.count {
      rawEnd = source.utf8.index(before: lineStarts[lineIdx + 1])
    } else {
      rawEnd = source.utf8.endIndex
    }
    var end = rawEnd
    if end > start {
      let prev = source.utf8.index(before: end)
      if source.utf8[prev] == 0x0D { // '\r'
        end = prev
      }
    }
    guard let sIdx = start.samePosition(in: source),
          let eIdx = end.samePosition(in: source)
    else {
      return nil
    }
    return source[sIdx..<eIdx]
  }

  public func slice(range: SourceRange?) -> Substring? {
    guard let range else { return nil }
    guard let start = utf8Index(line: range.lowerBound.line, column: range.lowerBound.column),
          let end = utf8Index(line: range.upperBound.line, column: range.upperBound.column),
          start <= end
    else { return nil }
    guard let sIdx = start.samePosition(in: source),
          let eIdx = end.samePosition(in: source)
    else { return nil }
    return source[sIdx..<eIdx]
  }

  private func utf8Index(line: Int, column: Int) -> String.UTF8View.Index? {
    let lineIdx = line - 1
    guard lineIdx >= 0, lineIdx < lineStarts.count, column >= 1 else { return nil }
    let start = lineStarts[lineIdx]
    return source.utf8.index(start, offsetBy: column - 1, limitedBy: source.utf8.endIndex)
  }
}
