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
        case let .chip(kind, id, _, _, _, _):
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
    if case let .heading(level, _) = blocks[0] {
      XCTAssertEqual(level, 2)
    } else {
      XCTFail("Expected heading")
    }
    if case let .paragraph(runs) = blocks[1] {
      XCTAssertTrue(runs.contains(where: {
        if case let .chip(.task, id, _, _, true, _) = $0 {
          return id == "t42"
        }
        return false
      }))
      // Unresolved bare #999 demotes to plain text
      XCTAssertTrue(runs.contains(.text("#999", [])))
    } else {
      XCTFail("Expected paragraph")
    }
    switch blocks[2] {
    case .blockquote:
      break
    default:
      XCTFail("Expected blockquote")
    }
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
    switch hugeBlocks[0] {
    case .oversizedPlainText:
      break
    default:
      XCTFail("Expected oversizedPlainText")
    }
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
    let dark = try MessageMermaidEngine.renderPNG(source: flowchart, dark: true, scale: 2.0)
    XCTAssertGreaterThan(dark.pngData.count, 1000)

    let cache = MermaidRenderCache()
    let rendered = try XCTUnwrap(cache.render(source: flowchart, dark: false, scale: 2))
    XCTAssertGreaterThan(rendered.size.width, 50)
    XCTAssertGreaterThan(rendered.size.height, 50)
    // Second call is served from cache (same image object).
    XCTAssertTrue(cache.render(source: flowchart, dark: false, scale: 2)?.image === rendered.image)

    XCTAssertThrowsError(try MessageMermaidEngine.renderPNG(source: "", dark: false))
    XCTAssertNil(cache.render(source: "", dark: false, scale: 2))
  }

  // MARK: Store

  static let palette = MessageStreamPalette(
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

  static let edges = StreamEdges(
    hasMoreBefore: true,
    loadingBefore: false,
    hasMoreAfter: false,
    loadingAfter: false,
    isAtTail: true,
    hasNewerLiveGap: false,
    jumpToLatestLabel: "Jump to latest"
  )

  static func chrome(selection: StreamSelectionState? = nil, dark: Bool = false) -> MessageStreamChrome {
    let p = palette
    let pal = dark
      ? MessageStreamPalette(
        dark: true, background: "#18181b", elevated: p.elevated, border: p.border, textPrimary: p.textPrimary,
        textSecondary: p.textSecondary, textMuted: p.textMuted, ownBubble: p.ownBubble, ownText: p.ownText,
        otherSurface: p.otherSurface, accent: p.accent, danger: p.danger, highlightFlash: p.highlightFlash
      )
      : p
    return MessageStreamChrome(restAt: .bottom, palette: pal, edges: edges, selection: selection, loading: false)
  }

  func testStoreAppliesDeltasOnlyAgainstAcknowledgedBase() {
    var store = MessageStreamStore(key: "ch1")
    let d1 = StreamRowSnapshot(kind: .dayDivider, id: "d1", v: "h1", label: "Today")
    let u1 = StreamRowSnapshot(kind: .unreadDivider, id: "u1", v: "h2", label: "New")

    // Snapshot (base 0) is always accepted.
    let first = store.apply(MessageStreamSync(key: "ch1", base: 0, revision: 1, chrome: Self.chrome(), order: ["d1", "u1"], upserts: [d1, u1]))
    XCTAssertEqual(first, .applied(changedRowIds: ["d1", "u1"], orderChanged: true, chromeChanged: true))
    XCTAssertEqual(store.orderedRows.map(\.id), ["d1", "u1"])
    XCTAssertEqual(store.revision, 1)

    // Delta against a base native never acknowledged -> resync, state untouched.
    let stale = store.apply(MessageStreamSync(key: "ch1", base: 5, revision: 6, order: ["d1"], removes: ["u1"]))
    XCTAssertEqual(stale, .resync)
    XCTAssertEqual(store.orderedRows.count, 2)
    XCTAssertEqual(store.revision, 1)

    // Delta against the acknowledged base applies.
    let delta = store.apply(MessageStreamSync(key: "ch1", base: 1, revision: 2, order: ["d1"], removes: ["u1"]))
    XCTAssertEqual(delta, .applied(changedRowIds: ["u1"], orderChanged: true, chromeChanged: false))
    XCTAssertEqual(store.orderedRows.map(\.id), ["d1"])

    // A fresh store (native view recreated) cannot accept deltas.
    var fresh = MessageStreamStore(key: "ch1")
    XCTAssertEqual(fresh.apply(MessageStreamSync(key: "ch1", base: 2, revision: 3, order: ["d1"])), .resync)
  }

  func testSnapshotKeepsUnchangedRowsAndDropsMissingOnes() {
    var store = MessageStreamStore(key: "ch1")
    let a1 = StreamRowSnapshot(kind: .dayDivider, id: "a", v: "1", label: "A")
    let b1 = StreamRowSnapshot(kind: .dayDivider, id: "b", v: "1", label: "B")
    _ = store.apply(MessageStreamSync(key: "ch1", base: 0, revision: 1, chrome: Self.chrome(), order: ["a", "b"], upserts: [a1, b1]))
    _ = store.takePendingCommit()

    let a2 = StreamRowSnapshot(kind: .dayDivider, id: "a", v: "1", label: "A")
    let c1 = StreamRowSnapshot(kind: .dayDivider, id: "c", v: "1", label: "C")
    let result = store.apply(MessageStreamSync(key: "ch1", base: 0, revision: 7, order: ["a", "c"], upserts: [a2, c1]))
    XCTAssertEqual(result, .applied(changedRowIds: ["c"], orderChanged: true, chromeChanged: false))
    XCTAssertEqual(store.orderedRows.map(\.id), ["a", "c"])
    XCTAssertNil(store.rowsById["b"])
    XCTAssertEqual(store.revision, 7)
  }

  func testPendingCommitCoalescesSupersededEditsSelectionAndScroll() {
    var store = MessageStreamStore(key: "ch1")
    let m1 = StreamRowSnapshot(kind: .dayDivider, id: "m1", v: "v1", label: "v1")
    _ = store.apply(MessageStreamSync(key: "ch1", base: 0, revision: 1, chrome: Self.chrome(), order: ["m1"], upserts: [m1]))
    let firstCommit = store.takePendingCommit()
    XCTAssertTrue(firstCommit.wasEmpty)
    XCTAssertEqual(firstCommit.changedRowIds, ["m1"])
    XCTAssertTrue(firstCommit.relayoutAll, "first palette arrival requires a full layout")

    // Patch 2 edits m1 + prepends m0 + requests scroll; its layout pass is superseded.
    let scroll = StreamScrollCommand(kind: .row, animated: false, id: "m1", align: .center, flash: true)
    let m0 = StreamRowSnapshot(kind: .dayDivider, id: "m0", v: "v0", label: "v0")
    let m1b = StreamRowSnapshot(kind: .dayDivider, id: "m1", v: "v2", label: "v2")
    _ = store.apply(MessageStreamSync(key: "ch1", base: 1, revision: 2, order: ["m0", "m1"], upserts: [m0, m1b], scroll: scroll))
    // Patch 3 only changes selection.
    _ = store.apply(MessageStreamSync(
      key: "ch1", base: 2, revision: 3,
      chrome: Self.chrome(selection: StreamSelectionState(active: false, selectedIds: []))
    ))

    let coalesced = store.takePendingCommit()
    XCTAssertFalse(coalesced.wasEmpty)
    XCTAssertEqual(coalesced.changedRowIds, ["m0", "m1"])
    XCTAssertEqual(coalesced.scrollCommand, scroll)
    XCTAssertFalse(coalesced.relayoutAll)

    // Entering selection relayouts everything; toggling within selection only touches the flipped rows.
    _ = store.apply(MessageStreamSync(key: "ch1", base: 3, revision: 4, chrome: Self.chrome(selection: StreamSelectionState(active: true, selectedIds: []))))
    XCTAssertTrue(store.takePendingCommit().relayoutAll)
    _ = store.apply(MessageStreamSync(key: "ch1", base: 4, revision: 5, chrome: Self.chrome(selection: StreamSelectionState(active: true, selectedIds: ["m1"]))))
    let toggle = store.takePendingCommit()
    XCTAssertFalse(toggle.relayoutAll)
    XCTAssertEqual(toggle.selectionRowIds, ["m1"])
    XCTAssertTrue(toggle.changedRowIds.isEmpty)
    XCTAssertTrue(store.isSelected("m1"))

    // Theme change relayouts everything.
    _ = store.apply(MessageStreamSync(key: "ch1", base: 5, revision: 6, chrome: Self.chrome(selection: StreamSelectionState(active: true, selectedIds: ["m1"]), dark: true)))
    XCTAssertTrue(store.takePendingCommit().relayoutAll)
  }

  func testSyncPatchDecodesFromWebJSON() throws {
    let json = """
    {"key":"ch1","base":0,"revision":3,
     "chrome":{"restAt":"top","palette":{"dark":false,"background":"#fff","elevated":"#eee","border":"#ddd","textPrimary":"#000","textSecondary":"#333","textMuted":"#777","ownBubble":"#000","ownText":"#fff","otherSurface":"#eee","accent":"#000","danger":"#f00","highlightFlash":"#ff0"},
               "edges":{"hasMoreBefore":false,"loadingBefore":false,"hasMoreAfter":false,"loadingAfter":false,"isAtTail":true,"hasNewerLiveGap":false,"jumpToLatestLabel":"Latest"}},
     "order":["day:m1","m1"],
     "upserts":[{"kind":"day_divider","id":"day:m1","v":"abc","label":"Today"}],
     "scroll":{"kind":"row","id":"m1","align":"center","flash":true}}
    """
    let patch = try JSONDecoder().decode(MessageStreamSync.self, from: Data(json.utf8))
    XCTAssertEqual(patch.base, 0)
    XCTAssertEqual(patch.chrome?.restAt, .top)
    XCTAssertEqual(patch.upserts?.first?.kind, .dayDivider)
    XCTAssertEqual(patch.scroll?.kind, .row)
    XCTAssertEqual(patch.scroll?.align, .center)
  }

  func testContinuationLineAutolinkAndDimmedLocatorChip() {
    let href = "silverhand://workspace/Northstar/UI%2FUX%20优化"
    let spoofHref = "silverhand://workspace/Northstar/spoof"
    let md = """
    - First line of list item
      continuation with <\(href)> and shortcut [\(spoofHref)]

    > Quoted first line
    >   indented continuation <\(href)>

    [\(spoofHref)]: \(spoofHref)
    """

    let refs = StreamMessageRefs(
      locators: [
        href: StreamLocatorRef(
          kind: "channel",
          label: "Northstar / #UI/UX 优化",
          clickable: true,
          dimmed: true
        ),
        spoofHref: StreamLocatorRef(
          kind: "channel",
          label: "Northstar / #spoof",
          clickable: true
        ),
      ]
    )

    let blocks = MessageMarkdownEngine.parse(content: md, refs: refs, resolveTasks: true)
    var locatorChips: [(id: String, dimmed: Bool)] = []
    var inertTexts: [String] = []

    func collectRuns(from blockList: [ParsedMessageBlock]) {
      for block in blockList {
        switch block {
        case .paragraph(let runs), .heading(_, let runs):
          for run in runs {
            if case let .chip(.locator, id, _, _, _, dimmed) = run {
              locatorChips.append((id: id, dimmed: dimmed))
            } else if case let .inertReference(text) = run {
              inertTexts.append(text)
            }
          }
        case .blockquote(let nested):
          collectRuns(from: nested)
        case .list(_, _, let items):
          for item in items {
            collectRuns(from: item.blocks)
          }
        default:
          break
        }
      }
    }

    collectRuns(from: blocks)
    XCTAssertEqual(locatorChips.count, 2)
    XCTAssertEqual(locatorChips[0].id, href)
    XCTAssertTrue(locatorChips[0].dimmed)
    XCTAssertEqual(locatorChips[1].id, href)
    XCTAssertTrue(locatorChips[1].dimmed)
    XCTAssertEqual(inertTexts, [spoofHref])

    let env = StreamLayoutEnvironment(
      theme: StreamTheme(palette: Self.palette),
      fonts: .coreText,
      scale: 2
    )
    let dimmedStr = InlineTextBuilder.message(
      runs: [
        .chip(
          kind: .locator,
          id: href,
          label: "Northstar / #UI/UX 优化",
          statusColor: nil,
          clickable: true,
          dimmed: true
        )
      ],
      env: env,
      isOwnBubble: false
    )
    let normalStr = InlineTextBuilder.message(
      runs: [
        .chip(
          kind: .locator,
          id: href,
          label: "Northstar / #UI/UX 优化",
          statusColor: nil,
          clickable: true,
          dimmed: false
        )
      ],
      env: env,
      isOwnBubble: false
    )
    let dimmedPill = dimmedStr.attribute(StreamTextKey.pill, at: 0, effectiveRange: nil) as? StreamPill
    let normalPill = normalStr.attribute(StreamTextKey.pill, at: 0, effectiveRange: nil) as? StreamPill
    XCTAssertNotNil(dimmedPill)
    XCTAssertNotNil(normalPill)
    if let dimmedPill, let normalPill {
      XCTAssertEqual(dimmedPill.fill.a, normalPill.fill.a * 0.6, accuracy: 0.001)
    }
  }

  func testOwnBubbleCodeBlockUsesDarkSurfacePaletteOnLightTheme() throws {
    let env = StreamLayoutEnvironment(
      theme: StreamTheme(palette: Self.palette),
      fonts: .coreText,
      scale: 2
    )
    let blocks: [ParsedMessageBlock] = [.codeBlock(language: "ts", code: "const x = 'ok'")]
    let ownBody = BodyLayout.make(
      blocks: blocks, width: 280, env: env, options: BodyLayout.Options(isOwnBubble: true))
    let otherBody = BodyLayout.make(
      blocks: blocks, width: 280, env: env, options: BodyLayout.Options(isOwnBubble: false))

    guard case let .code(ownCode, _) = ownBody.elements.first else {
      return XCTFail("Expected own code block element")
    }
    guard case let .code(otherCode, _) = otherBody.elements.first else {
      return XCTFail("Expected other code block element")
    }

    XCTAssertTrue(ownCode.isOwnBubble)
    XCTAssertFalse(otherCode.isOwnBubble)
    // Headerless code blocks omit the 30pt header row from their total height.
    XCTAssertEqual(ownCode.height(hairline: 0.5), max(CodeBlockLayout.minHeight, ownCode.codeAreaHeight))

    let ownStr = InlineTextBuilder.code("plain", env: env, onDarkSurface: true)
    let lightStr = InlineTextBuilder.code("plain", env: env, onDarkSurface: false)
    let ownColor = ownStr.attribute(StreamTextKey.color, at: 0, effectiveRange: nil) as! CGColor
    let lightColor = lightStr.attribute(StreamTextKey.color, at: 0, effectiveRange: nil) as! CGColor
    let ownLum = try XCTUnwrap(ownColor.components?.first)
    let lightLum = try XCTUnwrap(lightColor.components?.first)
    XCTAssertGreaterThan(ownLum, 0.8)
    XCTAssertLessThan(lightLum, 0.25)
  }

  func testWallpaperUpdateChangesChromeWithoutRowRelayout() {
    var store = MessageStreamStore(key: "ch-wp")
    let row = StreamRowSnapshot(kind: .dayDivider, id: "d1", v: "v1", label: "Today")
    let baseChrome = Self.chrome()
    _ = store.apply(
      MessageStreamSync(
        key: "ch-wp",
        base: 0,
        revision: 1,
        chrome: baseChrome,
        order: ["d1"],
        upserts: [row]
      )
    )
    _ = store.takePendingCommit()

    let wallpaper = MessageStreamWallpaper(
      preset: "pets",
      tileSize: 340,
      patternColor: "#355a45",
      patternOpacity: 0.1265,
      gradientColors: ["#eaf1e8", "#dfeae2", "#eef2e5"]
    )
    let updatedChrome = MessageStreamChrome(
      restAt: baseChrome.restAt,
      palette: baseChrome.palette,
      wallpaper: wallpaper,
      edges: baseChrome.edges,
      selection: baseChrome.selection,
      loading: baseChrome.loading
    )
    let result = store.apply(
      MessageStreamSync(key: "ch-wp", base: 1, revision: 2, chrome: updatedChrome)
    )
    XCTAssertEqual(result, .applied(changedRowIds: [], orderChanged: false, chromeChanged: true))
    XCTAssertEqual(store.wallpaper, wallpaper)

    let commit = store.takePendingCommit()
    XCTAssertFalse(commit.relayoutAll)
  }
}
