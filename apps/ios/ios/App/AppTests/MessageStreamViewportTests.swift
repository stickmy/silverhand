import UIKit
import WebKit
import XCTest

@testable import App
@testable import SilverhandNative

@MainActor
final class MessageStreamViewportTests: XCTestCase {
  private var palette: MessageStreamPalette {
    MessageStreamPalette(
      dark: false, background: "#ffffff", elevated: "#eeeeee", border: "#aaaaaa",
      textPrimary: "#000000", textSecondary: "#333333", textMuted: "#555555",
      ownBubble: "#333333", ownText: "#ffffff", otherSurface: "#eeeeee",
      accent: "#0000ff", danger: "#ff0000", highlightFlash: "#ffff00"
    )
  }

  private var tailEdges: StreamEdges {
    StreamEdges(
      hasMoreBefore: true, loadingBefore: false, hasMoreAfter: false,
      loadingAfter: false, isAtTail: true, hasNewerLiveGap: false,
      jumpToLatestLabel: "Latest")
  }

  private func messageRows(count: Int) throws -> [StreamRowSnapshot] {
    try (0..<count).map { index in
      let id = String(index)
      let message: [String: Any] = [
        "messageId": id, "state": "committed", "isOwn": false, "grouped": false,
        "author": ["kind": "human", "id": "u", "handle": "u", "displayName": "User"],
        "timeLabel": "12:00", "taskReferences": "resolve", "refs": [:],
        "content": "Message " + id + "\n\n| A | B |\n|---|---|\n| 中文 | 🌱 |\n\n```swift\nlet id = "
          + id + "\n```",
      ]
      let data = try JSONSerialization.data(withJSONObject: message)
      let body = try JSONDecoder().decode(StreamMessageData.self, from: data)
      return StreamRowSnapshot(kind: .message, id: id, v: id, message: body)
    }
  }

  func testChannelViewportSurvivesNavigationBarRestoration() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let page = UIViewController()
    let navigation = UINavigationController(rootViewController: page)
    window.rootViewController = navigation
    window.isHidden = false
    defer { window.isHidden = true }

    let stream = MessageStreamView(key: "channel")
    stream.install(in: page.view, aboveView: nil)
    stream.applyLayout(.init(key: "channel", frame: nil, visible: true))
    window.layoutIfNeeded()
    stream.setTopClearance(150)
    stream.updateBottomClearance(76, animated: false)
    let rows = try messageRows(count: 40)
    XCTAssertTrue(
      stream.applyContent(
        .init(
          key: "channel", base: 0, revision: 1,
          chrome: .init(restAt: .bottom, palette: palette, edges: tailEdges),
          order: rows.map(\.id), upserts: rows)))
    try await waitUntilDisplayed(stream, count: rows.count)

    let list = stream.collectionView
    for position in [StreamScrollKind.bottom, .row] {
      if position == .row {
        let center = StreamScrollCommand(kind: .row, animated: false, id: "20", align: .center)
        XCTAssertTrue(
          stream.applyContent(.init(key: "channel", base: 1, revision: 2, scroll: center)))
        for _ in 0..<100
        where !list.indexPathsForVisibleItems.contains(IndexPath(item: 20, section: 0)) {
          try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(list.indexPathsForVisibleItems.contains(IndexPath(item: 20, section: 0)))
      }

      let previousOffset = list.contentOffset.y
      stream.applyLayout(.init(key: "channel", frame: nil, visible: false, underlay: true))
      navigation.setNavigationBarHidden(true, animated: false)
      window.layoutIfNeeded()
      stream.applyLayout(.init(key: "channel", frame: nil, visible: true))
      navigation.setNavigationBarHidden(false, animated: false)
      window.layoutIfNeeded()

      XCTAssertEqual(list.contentOffset.y, previousOffset, accuracy: 1)
      XCTAssertEqual(list.adjustedContentInset.top, 158, accuracy: 1)
      XCTAssertEqual(list.adjustedContentInset.bottom, 88, accuracy: 1)
      if position == .bottom {
        let distance =
          list.contentSize.height + list.adjustedContentInset.bottom
          - list.bounds.height - list.contentOffset.y
        XCTAssertEqual(distance, 0, accuracy: 1)
      }
    }
  }

  func testPrependKeepsTheReaderOnTheSameMessage() async throws {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 720))
    let stream = MessageStreamView(key: "test")
    stream.install(in: host, aboveView: nil)
    stream.applyLayout(.init(key: "test", frame: nil, visible: true))
    host.layoutIfNeeded()

    let rows = try messageRows(count: 201)
    let first = Array(rows.dropFirst())
    let initial = MessageStreamSync(
      key: "test", base: 0, revision: 1,
      chrome: .init(restAt: .top, palette: palette, edges: tailEdges),
      order: first.map(\.id), upserts: first
    )
    XCTAssertTrue(stream.applyContent(initial))
    try await waitUntilDisplayed(stream, count: 200)

    let list = stream.collectionView
    let oldPath = IndexPath(item: 90, section: 0)
    let oldFrame = try XCTUnwrap(list.layoutAttributesForItem(at: oldPath)?.frame)
    list.setContentOffset(CGPoint(x: 0, y: oldFrame.minY + 12), animated: false)
    let offsetInRow = list.contentOffset.y - oldFrame.minY
    let prepend = MessageStreamSync(
      key: "test", base: 1, revision: 2, order: rows.map(\.id), upserts: [rows[0]]
    )
    XCTAssertTrue(stream.applyContent(prepend))
    try await waitUntilDisplayed(stream, count: 201)
    let newFrame = try XCTUnwrap(
      list.layoutAttributesForItem(at: IndexPath(item: 91, section: 0))?.frame)
    XCTAssertEqual(list.contentOffset.y - newFrame.minY, offsetInRow, accuracy: 1)
  }

  func testReusedCodeButtonCopiesTheCurrentRow() throws {
    let theme = StreamTheme(palette: palette)
    let environment = StreamLayoutEnvironment(theme: theme, fonts: .coreText, scale: 3)
    let body = BodyView(frame: CGRect(x: 0, y: 0, width: 300, height: 300))
    var copies: [String] = []

    func show(_ value: String) {
      let markdown = "```swift\n" + value + "\n```\n\n| X | Y |\n|---|---|\n| 1 | 2 |"
      let blocks = MessageMarkdownEngine.parse(
        content: markdown, refs: .init(), resolveTasks: false)
      let layout = BodyLayout.make(blocks: blocks, width: 300, env: environment, options: .init())
      var callbacks = MessageCellCallbacks()
      callbacks.onCopyCode = { source in copies.append(value + ":" + source) }
      body.apply(layout, theme: theme, hairline: 1 / 3, callbacks: callbacks)
    }

    show("first")
    let code = try XCTUnwrap(body.subviews.first { $0 is CodeBlockView })
    let table = try XCTUnwrap(body.subviews.first { $0 is TableBlockView })
    let button = try XCTUnwrap(code.subviews.compactMap { $0 as? UIButton }.first)
    show("second")
    XCTAssertTrue(code.superview === body)
    XCTAssertTrue(table.superview === body)
    button.sendActions(for: .touchUpInside)
    XCTAssertEqual(copies.map { $0.trimmingCharacters(in: .newlines) }, ["second:second"])
  }

  func testWebBridgeRequestsSnapshotWhenContentBaseIsStale() async throws {
    func webView(in view: UIView) -> WKWebView? {
      if let web = view as? WKWebView { return web }
      return view.subviews.lazy.compactMap { webView(in: $0) }.first
    }

    var readyWebView: WKWebView?
    for _ in 0..<100 {
      let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        .flatMap(\.windows)
      if let web = windows.lazy.compactMap({ webView(in: $0) }).first,
        (try? await web.evaluateJavaScript("typeof window.Capacitor?.nativePromise === 'function'"))
          as? Bool == true
      {
        readyWebView = web
        break
      }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    let web = try XCTUnwrap(readyWebView)
    let script = """
      const call = (name, options) => window.Capacitor.nativePromise("SilverhandClient", name, options);
      const sync = patch => call("messageStreamSync", {json: JSON.stringify({key, ...patch})});
      try {
        await call("messageStreamLayout", {key, visible: false, frame: null});
        const accepted = await sync({base: 0, revision: 1, order: []});
        const stale = await sync({base: 9, revision: 10});
        const restored = await sync({base: 0, revision: 2, order: []});
        return [accepted.revision, stale.resync, restored.revision];
      } finally {
        await call("messageStreamRemove", {key});
      }
      """
    let response = try await web.callAsyncJavaScript(
      script, arguments: ["key": UUID().uuidString], in: nil, contentWorld: .page)
    let values = try XCTUnwrap(response as? [NSNumber])
    XCTAssertEqual(values, [1, true, 2])
  }

  private func waitUntilDisplayed(_ stream: MessageStreamView, count: Int) async throws {
    let deadline = Date().addingTimeInterval(10)
    while Date() < deadline {
      if stream.collectionView.numberOfSections > 0,
        stream.collectionView.numberOfItems(inSection: 0) == count
      {
        return
      }
      try await Task.sleep(nanoseconds: 20_000_000)
    }
    XCTFail("Timed out waiting for the collection view to commit " + String(count) + " rows")
  }
}
