import Foundation
import XCTest
@testable import SilverhandNative

private struct SharedFixture: Decodable {
  struct ExpectedToken: Decodable {
    let kind: String
    let value: String?
    let id: String?
    let text: String?
  }

  struct TextCase: Decodable {
    let name: String
    let taskReferences: String
    let input: String
    let expected: [ExpectedToken]
  }

  struct MarkdownCase: Decodable {
    let name: String
    let taskReferences: String
    let input: String
    let expectedAutolinks: [String]
    let expectedInertDestinations: [String]
  }

  let textCases: [TextCase]
  let markdownCases: [MarkdownCase]
}

final class MessageStreamTests: XCTestCase {
  private func loadSharedFixture() throws -> SharedFixture {
    // .../apps/ios/native/Tests/SilverhandNativeTests/MessageStreamTests.swift -> repo root
    let fileURL = URL(fileURLWithPath: #filePath)
    let repoRoot = fileURL
      .deletingLastPathComponent() // SilverhandNativeTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // native
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // apps
      .deletingLastPathComponent() // repo root
    let fixtureURL = repoRoot.appendingPathComponent("packages/shared/fixtures/markdown-refs.json")
    let data = try Data(contentsOf: fixtureURL)
    return try JSONDecoder().decode(SharedFixture.self, from: data)
  }

  func testSharedCrossPlatformRefFixtureParity() throws {
    let fixture = try loadSharedFixture()
    XCTAssertFalse(fixture.textCases.isEmpty)

    for tc in fixture.textCases {
      let actual = SilverhandRefScanner.scanText(tc.input, resolveTasks: tc.taskReferences == "resolve")
      let expected = tc.expected.map { item -> RefToken in
        let kind = RefTokenKind(rawValue: item.kind)!
        if kind == .text {
          return .text(item.value ?? "")
        }
        return .ref(kind, id: item.id ?? "", text: item.text ?? "")
      }
      XCTAssertEqual(actual, expected, "Mismatch in textCase: \(tc.name)")
    }

    for mc in fixture.markdownCases {
      let refs = StreamMessageRefs(
        mentions: ["Norman": StreamMentionRef(kind: "agent", id: "Norman", label: "Norman")],
        locators: [
          "silverhand://workspace/silverhand/ui%20polish": StreamLocatorRef(
            kind: "channel",
            label: "ui polish",
            clickable: true
          )
        ]
      )
      let blocks = MessageMarkdownEngine.parse(
        content: mc.input,
        refs: refs,
        resolveTasks: mc.taskReferences == "resolve"
      )
      guard case let .paragraph(runs) = blocks.first else {
        XCTFail("Expected paragraph block in \(mc.name)")
        return
      }
      var chipIds: [String] = []
      var inertCount = 0
      for run in runs {
        switch run {
        case let .chip(kind, id, _, _, _):
          if kind == .mention && id == "Norman" {
            chipIds.append("silverhand://agent/Norman")
          } else if kind == .locator {
            chipIds.append(id)
          }
        case .inertReference:
          inertCount += 1
        default:
          break
        }
      }
      XCTAssertEqual(chipIds, mc.expectedAutolinks, "Autolink mismatch in \(mc.name)")
      XCTAssertEqual(inertCount, mc.expectedInertDestinations.count, "Inert count mismatch in \(mc.name)")
    }
  }

  func testMarkdownEngineBlocksAndOversizedBudget() {
    let md = """
    ## Title

    Hello **bold** `code` and #task:42 plus #999

    > Quoted line

    - [x] Done item
    - [ ] Open item

    | ColA | ColB |
    | --- | --- |
    | 1 | 2 |

    ```swift
    let x = 1
    ```

    ```mermaid
    flowchart TD
      A[开始] --> B[结束]
    ```
    """

    let refs = StreamMessageRefs(
      tasks: ["42": StreamTaskRef(id: "t42", number: 42, title: "Fix scroll", status: "in_review", statusColor: "#f59e0b")]
    )
    let blocks = MessageMarkdownEngine.parse(content: md, refs: refs, resolveTasks: true)
    XCTAssertEqual(blocks.count, 7)
    if case let .heading(level, _) = blocks[0] { XCTAssertEqual(level, 2) } else { XCTFail("Expected heading") }
    if case let .paragraph(runs) = blocks[1] {
      XCTAssertTrue(runs.contains(where: {
        if case let .chip(.task, id, _, _, true) = $0 { return id == "t42" }
        return false
      }))
      // Unresolved bare #999 demotes to plain text
      XCTAssertTrue(runs.contains(.text("#999", [])))
    } else {
      XCTFail("Expected paragraph")
    }
    if case .blockquote = blocks[2] {} else { XCTFail("Expected blockquote") }
    if case let .list(ordered, _, items) = blocks[3] {
      XCTAssertFalse(ordered)
      XCTAssertEqual(items.count, 2)
      XCTAssertEqual(items[0].checkbox, true)
      XCTAssertEqual(items[1].checkbox, false)
    } else {
      XCTFail("Expected list")
    }
    if case let .table(headers, rows) = blocks[4] {
      XCTAssertEqual(headers.count, 2)
      XCTAssertEqual(rows.count, 1)
    } else {
      XCTFail("Expected table")
    }
    if case let .codeBlock(lang, code) = blocks[5] {
      XCTAssertEqual(lang, "swift")
      XCTAssertEqual(code, "let x = 1")
    } else {
      XCTFail("Expected swift codeBlock")
    }
    if case let .mermaid(src) = blocks[6] {
      XCTAssertTrue(src.contains("flowchart TD"))
    } else {
      XCTFail("Expected mermaid block")
    }

    // Oversized message falls back cleanly without parsing
    let huge = String(repeating: "a", count: MessageMarkdownEngine.renderBudgetBytes + 100)
    let hugeBlocks = MessageMarkdownEngine.parse(content: huge)
    XCTAssertEqual(hugeBlocks.count, 1)
    if case .oversizedPlainText = hugeBlocks[0] {} else { XCTFail("Expected oversizedPlainText") }
  }

  func testBeautifulMermaidChineseAndDarkAndInvalidFallback() throws {
    let flowchart = """
    flowchart TD
      A["消息窗口更新"] --> B{"Swift 后台解析"}
      B -->|成功| C["CoreText 预排缓存"]
      B -->|失败| D["降级源码显示"]
    """
    let light = try MessageMermaidEngine.renderPNG(source: flowchart, dark: false, scale: 2.0)
    XCTAssertGreaterThan(light.pngData.count, 1000)
    XCTAssertGreaterThan(light.width, 50)
    XCTAssertGreaterThan(light.height, 50)

    let dark = try MessageMermaidEngine.renderPNG(source: flowchart, dark: true, scale: 2.0)
    XCTAssertGreaterThan(dark.pngData.count, 1000)

    let sequence = """
    sequenceDiagram
      participant Web as WKWebView
      participant Native as MessageStreamView
      Web->>Native: MessageStreamSync(order, upserts)
      Native-->>Web: MessageStreamEvent(reachTop)
    """
    let seqRes = try MessageMermaidEngine.renderPNG(source: sequence, dark: false, scale: 2.0)
    XCTAssertGreaterThan(seqRes.pngData.count, 1000)

    XCTAssertThrowsError(try MessageMermaidEngine.renderPNG(source: "", dark: false))
  }

  func testMessageStreamStoreIncrementalPatchAndRevisionGuard() {
    let palette = MessageStreamPalette(
      dark: false,
      background: "#ffffff",
      elevated: "#f4f4f5",
      border: "#e4e4e7",
      textPrimary: "#09090b",
      textSecondary: "#52525b",
      textMuted: "#71717a",
      ownBubble: "#09090b",
      ownText: "#ffffff",
      otherSurface: "#f4f4f5",
      accent: "#09090b",
      danger: "#dc2626",
      highlightFlash: "#fef08a"
    )
    let edges = StreamEdges(
      hasMoreBefore: true,
      loadingBefore: false,
      hasMoreAfter: false,
      loadingAfter: false,
      isAtTail: true,
      hasNewerLiveGap: false,
      jumpToLatestLabel: "Jump to latest"
    )
    var store = MessageStreamStore()
    let row1 = StreamRowSnapshot(kind: "day_divider", id: "d1", rowHash: "h1", label: "Today", message: nil, systemRow: nil, cluster: nil)
    let row2 = StreamRowSnapshot(kind: "unread_divider", id: "u1", rowHash: "h2", label: "New", message: nil, systemRow: nil, cluster: nil)

    let out1 = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 1,
      frame: nil,
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: ["d1", "u1"],
      upserts: [row1, row2],
      removes: nil,
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    XCTAssertTrue(out1.accepted)
    XCTAssertEqual(store.orderedRows.map(\.id), ["d1", "u1"])

    // Stale revision rejected
    let stale = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 1,
      frame: nil,
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: ["d1"],
      upserts: nil,
      removes: ["u1"],
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    XCTAssertFalse(stale.accepted)
    XCTAssertEqual(store.orderedRows.count, 2)

    // Incremental remove preserves untouched row1
    let out2 = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 2,
      frame: nil,
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: ["d1"],
      upserts: nil,
      removes: ["u1"],
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    XCTAssertTrue(out2.accepted)
    XCTAssertTrue(out2.orderChanged)
    XCTAssertEqual(store.orderedRows.map(\.id), ["d1"])
  }

  func testPendingCommitCoalescesSupersededRowEditsAndScrollCommands() {
    let palette = MessageStreamPalette(
      dark: false,
      background: "#ffffff",
      elevated: "#f4f4f5",
      border: "#e4e4e7",
      textPrimary: "#09090b",
      textSecondary: "#52525b",
      textMuted: "#71717a",
      ownBubble: "#09090b",
      ownText: "#ffffff",
      otherSurface: "#f4f4f5",
      accent: "#09090b",
      danger: "#dc2626",
      highlightFlash: "#fef08a"
    )
    let edges = StreamEdges(
      hasMoreBefore: false,
      loadingBefore: false,
      hasMoreAfter: false,
      loadingAfter: false,
      isAtTail: true,
      hasNewerLiveGap: false,
      jumpToLatestLabel: "Jump to latest"
    )
    var store = MessageStreamStore()
    let v1 = StreamRowSnapshot(kind: "day_divider", id: "m1", rowHash: "v1", label: "v1", message: nil, systemRow: nil, cluster: nil)
    let v2 = StreamRowSnapshot(kind: "day_divider", id: "m1", rowHash: "v2", label: "v2", message: nil, systemRow: nil, cluster: nil)
    let older = StreamRowSnapshot(kind: "day_divider", id: "m0", rowHash: "v0", label: "v0", message: nil, systemRow: nil, cluster: nil)

    // 1. Initial row committed to dataSource
    _ = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 1,
      frame: nil,
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: ["m1"],
      upserts: [v1],
      removes: nil,
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    let firstCommit = store.takePendingCommit()
    XCTAssertTrue(firstCommit.wasEmpty)
    XCTAssertEqual(firstCommit.changedRowIds, ["m1"])

    // 2. Patch 2 edits m1 + requests scroll, but async prepare hasn't committed yet
    let scrollCmd = StreamScrollCommand(kind: "row", animated: false, id: "m1", align: "center", flash: true)
    _ = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 2,
      frame: nil,
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: ["m0", "m1"],
      upserts: [older, v2],
      removes: nil,
      scroll: scrollCmd,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))

    // 3. Patch 3 arrives with metadata-only frame change before Patch 2 commits
    let metaOutcome = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 3,
      frame: StreamFrame(left: 100, top: 0, width: 400, height: 800),
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: nil,
      upserts: nil,
      removes: nil,
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    XCTAssertTrue(metaOutcome.accepted)
    XCTAssertTrue(metaOutcome.changedRowIds.isEmpty)
    XCTAssertNil(metaOutcome.scrollCommand)

    // Patch 3's commit still drains Patch 2's unrendered edits, prepend, and scroll command
    XCTAssertEqual(store.pendingChangedRows.map(\.id), ["m0", "m1"])
    let coalesced = store.takePendingCommit()
    XCTAssertFalse(coalesced.wasEmpty)
    XCTAssertTrue(coalesced.didPrepend)
    XCTAssertEqual(coalesced.changedRowIds, ["m0", "m1"])
    XCTAssertEqual(coalesced.scrollCommand, scrollCmd)

    // Subsequent metadata-only patch sees clean pending state
    _ = store.apply(MessageStreamSync(
      key: "ch1",
      revision: 4,
      frame: StreamFrame(left: 200, top: 0, width: 400, height: 800),
      visible: true,
      restAt: "bottom",
      palette: palette,
      order: nil,
      upserts: nil,
      removes: nil,
      scroll: nil,
      edges: edges,
      selection: nil,
      loading: false,
      empty: nil
    ))
    let clean = store.takePendingCommit()
    XCTAssertTrue(clean.changedRowIds.isEmpty)
    XCTAssertFalse(clean.reconfigureAll)
    XCTAssertNil(clean.scrollCommand)
    XCTAssertFalse(clean.didPrepend)
  }
}
