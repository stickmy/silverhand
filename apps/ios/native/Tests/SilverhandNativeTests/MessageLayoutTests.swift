import CoreGraphics
import Foundation
import XCTest

@testable import SilverhandNative

final class MessageLayoutTests: XCTestCase {
  private let env = StreamLayoutEnvironment(
    theme: StreamTheme(palette: MessageStreamTests.palette),
    fonts: .coreText,
    scale: 2
  )

  private func message(
    _ content: String,
    isOwn: Bool = false,
    grouped: Bool = false,
    reactions: [StreamReactionItem]? = nil,
    refs: StreamMessageRefs = StreamMessageRefs()
  ) -> StreamMessageData {
    StreamMessageData(
      messageId: "m1", clientId: nil, state: "committed", failedLabel: nil, retryLabel: nil,
      isOwn: isOwn, grouped: grouped,
      author: StreamAuthor(
        kind: "human", id: "u1", handle: "shiki", displayName: "shiki", avatarPath: nil,
        fallbackGlyph: nil),
      timeLabel: "12/02 21:00", editedLabel: nil, content: content, taskReferences: "resolve",
      refs: refs,
      attachments: nil, reactions: reactions, linkedTask: nil, options: nil, threadSummary: nil,
      replyPreview: nil
    )
  }

  private func row(_ msg: StreamMessageData, v: String = "1") -> StreamRowSnapshot {
    StreamRowSnapshot(kind: .message, id: msg.messageId, v: v, message: msg)
  }

  private func context(width: CGFloat, selection: Bool = false) -> RowLayoutEngine.Context {
    RowLayoutEngine.Context(width: width, selectionActive: selection, env: env, copy: .init())
  }

  // MARK: TextLayout

  func testTextLayoutWrapsWithinWidthAndGrowsWhenNarrower() {
    let attr = InlineTextBuilder.plain(
      String(repeating: "native layout engine ", count: 12),
      font: env.fonts.font(15),
      color: env.theme.textPrimary
    )
    let wide = TextLayout(attr, width: 600, lineSpacing: 4)
    let narrow = TextLayout(attr, width: 200, lineSpacing: 4)
    XCTAssertLessThanOrEqual(wide.size.width, 600)
    XCTAssertLessThanOrEqual(narrow.size.width, 200)
    XCTAssertGreaterThan(narrow.lines.count, wide.lines.count)
    XCTAssertGreaterThan(narrow.size.height, wide.size.height)
    // Line spacing is applied between lines only.
    let one = TextLayout(
      InlineTextBuilder.plain("x", font: env.fonts.font(15), color: env.theme.textPrimary),
      width: 200, lineSpacing: 4)
    XCTAssertEqual(one.lines.count, 1)
    XCTAssertEqual(TextLayout(NSAttributedString(), width: 200).size, .zero)
  }

  func testSingleLineTruncatesToWidth() {
    let attr = InlineTextBuilder.plain(
      String(repeating: "filename-", count: 30) + ".pdf", font: env.fonts.font(13.5),
      color: env.theme.textPrimary)
    let layout = TextLayout.singleLine(attr, width: 120, truncation: .middle)
    XCTAssertEqual(layout.lines.count, 1)
    XCTAssertLessThanOrEqual(layout.size.width, 121)
  }

  func testChipRunsProducePillsAndHitTargets() {
    let refs = StreamMessageRefs(
      mentions: ["Norman": StreamMentionRef(kind: "agent", id: "a1", label: "Norman")],
      tasks: [
        "42": StreamTaskRef(
          id: "t42", number: 42, title: "Fix scroll", status: "todo", statusColor: "#a1a1aa")
      ]
    )
    let blocks = MessageMarkdownEngine.parse(content: "Ping @Norman about #task:42 now", refs: refs)
    guard case .paragraph(let runs) = blocks.first else { return XCTFail("expected paragraph") }
    let attr = InlineTextBuilder.message(runs: runs, env: env, isOwnBubble: false)
    let layout = TextLayout(attr, width: 400, lineSpacing: 4)
    XCTAssertEqual(layout.backgrounds.count, 1, "task chip draws one pill")
    XCTAssertEqual(layout.boxes.count, 1, "task chip draws its status cube")
    XCTAssertFalse(layout.decorations.isEmpty, "mention is underlined")

    let pill = layout.backgrounds[0].rect
    let hit = layout.refTarget(at: CGPoint(x: pill.midX, y: pill.midY))
    XCTAssertEqual(hit?.refKind, "task")
    XCTAssertEqual(hit?.id, "t42")
    XCTAssertNil(layout.refTarget(at: CGPoint(x: 1, y: pill.midY), slop: 0))
  }

  func testArtifactChipRunsProduceLayersPillAndHitTarget() {
    let refs = StreamMessageRefs(
      artifacts: [
        "1": StreamArtifactRef(
          id: "art_1", number: 1, title: "Memory Report", status: "working")
      ]
    )
    let blocks = MessageMarkdownEngine.parse(
      content: "Published #artifact:1 and unknown #artifact:99", refs: refs)
    guard case .paragraph(let runs) = blocks.first else { return XCTFail("expected paragraph") }
    XCTAssertTrue(runs.contains(.text("#artifact:99", [])))
    let attr = InlineTextBuilder.message(runs: runs, env: env, isOwnBubble: false)
    let layout = TextLayout(attr, width: 400, lineSpacing: 4)
    XCTAssertEqual(layout.backgrounds.count, 1, "resolved artifact chip draws one pill")
    XCTAssertEqual(layout.boxes.count, 1, "resolved artifact chip draws layers icon")
    XCTAssertEqual(layout.boxes[0].box.shape, .layers)

    let pill = layout.backgrounds[0].rect
    let hit = layout.refTarget(at: CGPoint(x: pill.midX, y: pill.midY))
    XCTAssertEqual(hit?.refKind, "artifact")
    XCTAssertEqual(hit?.id, "art_1")
  }

  // MARK: Rows

  func testOwnBubbleShrinkWrapsShortText() {
    let engine = RowLayoutEngine()
    let short = engine.layout(
      .init(row: row(message("ok", isOwn: true)), viewState: .init()), context: context(width: 390))
    guard case .message(let layout) = short.kind, let bubble = layout.bubbleFrame else {
      return XCTFail("expected own bubble")
    }
    XCTAssertLessThan(bubble.width, 120)
    XCTAssertEqual(bubble.maxX, 390 - 14, accuracy: 0.5, "own bubble hugs the trailing edge")
    XCTAssertNil(layout.avatar)
  }

  func testReplyPreviewLayoutPositionsAboveBodyForOwnAndOtherMessages() {
    let engine = RowLayoutEngine()
    let preview = StreamReplyPreview(
      authorName: "Shannon",
      authorAvatarPath: "/api/agents/a1/avatar",
      authorInitial: "S",
      excerpt: "Let's keep quote orthogonal to thread.",
      targetMessageId: "m-orig"
    )
    let ownMsg = StreamMessageData(
      messageId: "m-own", clientId: nil, state: "committed", failedLabel: nil, retryLabel: nil,
      isOwn: true, grouped: false,
      author: StreamAuthor(
        kind: "human", id: "u1", handle: "shiki", displayName: "shiki", avatarPath: nil,
        fallbackGlyph: nil),
      timeLabel: "22:10", editedLabel: nil, content: "ok", taskReferences: "resolve",
      refs: StreamMessageRefs(),
      attachments: nil, reactions: nil, linkedTask: nil, options: nil, threadSummary: nil,
      replyPreview: preview
    )
    let ownRow = engine.layout(
      .init(row: row(ownMsg), viewState: .init()), context: context(width: 390))
    guard case .message(let ownLayout) = ownRow.kind,
      let ownReply = ownLayout.replyPreview,
      let ownBubble = ownLayout.bubbleFrame
    else {
      return XCTFail("expected own message with reply preview and bubble")
    }
    XCTAssertEqual(ownReply.targetMessageId, "m-orig")
    XCTAssertFalse(ownReply.unavailable)
    XCTAssertNotNil(ownReply.avatarFrame)
    XCTAssertEqual(ownReply.frame.maxX, 390 - 14, accuracy: 0.5)
    XCTAssertLessThan(ownReply.frame.maxY, ownBubble.minY)
  }

  func testRowHeightIsDeterministicAndAccountsForExtras() {
    let engine = RowLayoutEngine()
    let plain = engine.layout(
      .init(row: row(message("Hello **world**")), viewState: .init()), context: context(width: 390))
    let again = engine.layout(
      .init(row: row(message("Hello **world**")), viewState: .init()), context: context(width: 390))
    XCTAssertEqual(plain.height, again.height)

    let reacted = engine.layout(
      .init(
        row: row(
          message(
            "Hello **world**", reactions: [StreamReactionItem(emoji: "👍", count: 2, reacted: true)])
        ), viewState: .init()),
      context: context(width: 390)
    )
    XCTAssertEqual(
      reacted.height, plain.height + 4 + 24, accuracy: 1, "column spacing 4 + chip row 24")

    let grouped = engine.layout(
      .init(row: row(message("Hello **world**", grouped: true)), viewState: .init()),
      context: context(width: 390))
    XCTAssertLessThan(
      grouped.height, plain.height, "grouped rows drop the header and use a 2pt top")

    let narrow = engine.layout(
      .init(row: row(message(String(repeating: "wrap me ", count: 40))), viewState: .init()),
      context: context(width: 320))
    let wide = engine.layout(
      .init(row: row(message(String(repeating: "wrap me ", count: 40))), viewState: .init()),
      context: context(width: 700))
    XCTAssertGreaterThan(narrow.height, wide.height)
  }

  func testSelectionShiftsContentColumn() {
    let engine = RowLayoutEngine()
    let normal = engine.layout(
      .init(row: row(message("hello")), viewState: .init()), context: context(width: 390))
    let selecting = engine.layout(
      .init(row: row(message("hello")), viewState: .init()),
      context: context(width: 390, selection: true))
    guard case .message(let a) = normal.kind, case .message(let b) = selecting.kind else {
      return XCTFail()
    }
    XCTAssertNil(a.selectionDot)
    XCTAssertNotNil(b.selectionDot)
    XCTAssertEqual(b.bodyOrigin.x - a.bodyOrigin.x, 32, accuracy: 0.01)
  }

  func testMarkdownBlocksStackWithSpacing() {
    let engine = RowLayoutEngine()
    let md = """
      ## Title

      > quoted

      - one
      - two

      | A | B |
      | --- | --- |
      | 1 | 2 |

      ```swift
      let x = 1
      ```

      ---
      """
    let layout = engine.layout(
      .init(row: row(message(md)), viewState: .init()), context: context(width: 390))
    guard case .message(let m) = layout.kind else { return XCTFail() }
    let frames = m.body.elements.map(\.frame)
    XCTAssertTrue(
      m.body.elements.contains {
        if case .rail = $0 {
          return true
        }
        return false
      })
    XCTAssertTrue(
      m.body.elements.contains {
        if case .table = $0 {
          return true
        }
        return false
      })
    XCTAssertTrue(
      m.body.elements.contains {
        if case .code = $0 {
          return true
        }
        return false
      })
    XCTAssertTrue(
      m.body.elements.contains {
        if case .rule = $0 {
          return true
        }
        return false
      })
    for frame in frames {
      XCTAssertGreaterThanOrEqual(frame.minY, 0)
      XCTAssertLessThanOrEqual(frame.maxY, m.body.size.height + 0.5)
    }
    XCTAssertEqual(layout.height, ceil(m.bodyOrigin.y + m.body.size.height + 4), accuracy: 0.5)
  }

  func testCollapsibleSystemRowExpandsViaViewState() {
    let engine = RowLayoutEngine()
    let sys = StreamSystemRowData(
      layout: "info",
      segments: [],
      timeLabel: nil,
      taskEvent: nil,
      collapsibleMarkdown: StreamCollapsibleMarkdown(
        badgeLabel: "Onboarding", previewLine: "Welcome",
        markdown: "# Welcome\n\nLine one\n\nLine two")
    )
    let snapshot = StreamRowSnapshot(kind: .systemRow, id: "s1", v: "1", systemRow: sys)
    let collapsed = engine.layout(
      .init(row: snapshot, viewState: .init()), context: context(width: 390))
    var state = RowViewState()
    state.systemExpanded = true
    let expanded = engine.layout(
      .init(row: snapshot, viewState: state), context: context(width: 390))
    XCTAssertGreaterThan(expanded.height, collapsed.height)
  }

  func testBatchLayoutMatchesSequentialAndParseIsCached() {
    let engine = RowLayoutEngine()
    let requests = (0..<40).map { i in
      RowLayoutEngine.Request(
        row: StreamRowSnapshot(
          kind: .message, id: "m\(i)", v: "1",
          message: message("Row \(i) " + String(repeating: "text ", count: i))
        ), viewState: .init())
    }
    let ctx = context(width: 390)
    let batch = engine.layoutBatch(requests, context: ctx)
    let sequential = requests.map { engine.layout($0, context: ctx) }
    XCTAssertEqual(batch.map(\.height), sequential.map(\.height))
    XCTAssertEqual(batch.map(\.rowId), requests.map(\.row.id))

    let a = engine.parse(content: "same **content**", refs: StreamMessageRefs(), resolveTasks: true)
    let b = engine.parse(content: "same **content**", refs: StreamMessageRefs(), resolveTasks: true)
    XCTAssertEqual(a, b)
  }

  // MARK: Geometry

  func testGeometryAnchorSurvivesPrependAndHeightChanges() {
    var geometry = StreamListGeometry(ids: ["a", "b", "c", "d"], heights: [100, 50, 80, 40])
    XCTAssertEqual(geometry.totalHeight, 270)
    XCTAssertEqual(geometry.firstIndex(atOrBelow: 0), 0)
    XCTAssertEqual(geometry.firstIndex(atOrBelow: 120), 1)
    XCTAssertEqual(geometry.firstIndex(atOrBelow: 150), 2)
    XCTAssertEqual(geometry.indices(in: 120, 200), 1..<3)

    // Reader's viewport starts 10pt into row "c".
    let anchor = geometry.anchor(viewportTop: 160)
    XCTAssertEqual(anchor, StreamListGeometry.Anchor(id: "c", offsetInViewport: -10))

    // Prepend two rows above; the anchor maps to a viewport top shifted by their heights.
    geometry.replace(ids: ["y", "z", "a", "b", "c", "d"], heights: [30, 70, 100, 50, 80, 40])
    XCTAssertEqual(geometry.viewportTop(restoring: anchor!), 260)

    // A row above the anchor grows by 25pt; the viewport follows exactly.
    geometry.setHeights(["a": 125])
    XCTAssertEqual(geometry.viewportTop(restoring: anchor!), 285)

    // Rows removed -> anchor gone.
    geometry.replace(ids: ["a"], heights: [100])
    XCTAssertNil(geometry.viewportTop(restoring: anchor!))
  }

  func testClippedTextDrawMatchesFullDrawInTileSlice() throws {
    let refs = StreamMessageRefs(
      tasks: [
        "42": StreamTaskRef(
          id: "t42", number: 42, title: "Fix scroll", status: "todo", statusColor: "#888888")
      ]
    )
    let content = (0..<120)
      .map { "Line \($0): `inline` ~~strike~~ #task:42 [link](https://example.com)" }
      .joined(separator: "\n")
    let blocks = MessageMarkdownEngine.parse(content: content, refs: refs, resolveTasks: true)
    guard case .paragraph(let runs) = blocks.first else {
      return XCTFail("expected paragraph")
    }
    let attributed = InlineTextBuilder.message(runs: runs, env: env, isOwnBubble: false)
    let layout = TextLayout(attributed, width: 260, lineSpacing: 4)
    XCTAssertGreaterThan(layout.lines.count, 120)

    let slice = CGRect(x: 0, y: 640, width: 280, height: 220)
    func render(clipped: Bool) throws -> [UInt8] {
      let width = Int(slice.width)
      let height = Int(slice.height)
      var pixels = [UInt8](repeating: 0, count: width * height * 4)
      let space = CGColorSpaceCreateDeviceRGB()
      let ctx = try XCTUnwrap(
        CGContext(
          data: &pixels,
          width: width,
          height: height,
          bitsPerComponent: 8,
          bytesPerRow: width * 4,
          space: space,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
      )
      // Flip to UIKit y-down coordinates translated so `slice.origin` sits at (0, 0).
      ctx.translateBy(x: -slice.minX, y: slice.maxY)
      ctx.scaleBy(x: 1, y: -1)
      ctx.clip(to: slice)
      layout.draw(in: ctx, at: CGPoint(x: 8, y: 12), clip: clipped ? slice : .infinite)
      return pixels
    }

    let full = try render(clipped: false)
    let clipped = try render(clipped: true)
    XCTAssertTrue(full.contains { $0 != 0 })
    XCTAssertEqual(clipped, full)
  }

  func testVideoCardLayoutIsFullBleedWithOverlayScrim() {
    let fallbackItem = StreamAttachmentItem(
      id: "att-v1",
      kind: "video",
      filename: "logo-loading.mp4",
      sizeLabel: "464.2 KB",
      mimeType: "video/mp4",
      width: nil,
      height: nil,
      downloadPath: "/api/attachments/att-v1"
    )
    let fallbackLayout = VideoCardLayout.make(item: fallbackItem, maxWidth: 320, env: env)
    XCTAssertEqual(fallbackLayout.previewFrame, CGRect(origin: .zero, size: fallbackLayout.size))
    XCTAssertEqual(fallbackLayout.scrimFrame.maxY, fallbackLayout.size.height)
    XCTAssertLessThanOrEqual(fallbackLayout.nameFrame.maxY, fallbackLayout.size.height)
    XCTAssertLessThanOrEqual(fallbackLayout.sizeFrame.maxY, fallbackLayout.size.height)

    let portraitItem = StreamAttachmentItem(
      id: "att-v2",
      kind: "video",
      filename: "portrait.mp4",
      sizeLabel: "464.2 KB",
      mimeType: "video/mp4",
      width: 592,
      height: 1280,
      downloadPath: "/api/attachments/att-v2"
    )
    let portraitLayout = VideoCardLayout.make(item: portraitItem, maxWidth: 320, env: env)
    XCTAssertGreaterThan(portraitLayout.size.height, portraitLayout.size.width)
    XCTAssertEqual(portraitLayout.previewFrame, CGRect(origin: .zero, size: portraitLayout.size))
  }
}
