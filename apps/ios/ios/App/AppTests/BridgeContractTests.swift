import Foundation
import XCTest
@testable import App
@testable import SilverhandNative

/// Round-trip contract tests decoding the TS-generated JSON fixtures
/// (`apps/ios/ios/App/AppTests/Fixtures/bridge-contract-fixtures.json`) with
/// Swift's real `JSONDecoder` for every `{ json: string }` method on
/// `NativeBridge`. Paired with `apps/ios/src/bridge-contract.test.ts`, which
/// binds every fixture via TS `satisfies` and enforces 100% method coverage.
@MainActor
final class BridgeContractTests: XCTestCase {
  private static let expectedMethods: Set<String> = [
    "messageStreamSync",
    "chatListSync",
    "mePageSync",
    "navRailSync",
    "channelHeaderSync",
    "createSheetShow",
    "projectSettingsSheetShow",
    "modalSheetShow",
  ]

  private func loadFixturesRoot() throws -> [String: Any] {
    let fixtureURL = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .appendingPathComponent("Fixtures/bridge-contract-fixtures.json")
    let data = try Data(contentsOf: fixtureURL)
    let object = try JSONSerialization.jsonObject(with: data)
    return try XCTUnwrap(object as? [String: Any], "Root fixture JSON must be an object")
  }

  private func decodePayloads<T: Decodable>(
    _ type: T.Type,
    method: String,
    tier: String,
    from root: [String: Any]
  ) throws -> [T] {
    let methodDict = try XCTUnwrap(
      root[method] as? [String: Any],
      "Missing fixture section for bridge method '\(method)'"
    )
    let items = try XCTUnwrap(
      methodDict[tier] as? [Any],
      "Missing '\(tier)' array for bridge method '\(method)'"
    )
    XCTAssertFalse(items.isEmpty, "'\(method).\(tier)' must contain at least one fixture")
    let decoder = JSONDecoder()
    return try items.enumerated().map { index, item in
      let data = try JSONSerialization.data(withJSONObject: item)
      do {
        return try decoder.decode(type, from: data)
      } catch {
        XCTFail("Failed to decode \(T.self) for \(method).\(tier)[\(index)]: \(error)")
        throw error
      }
    }
  }

  func testFixtureRootMatchesAllRegisteredSwiftDecoders() throws {
    let root = try loadFixturesRoot()
    XCTAssertEqual(Set(root.keys), Self.expectedMethods)
  }

  func testMessageStreamSyncContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(MessageStreamSync.self, method: "messageStreamSync", tier: "minimal", from: root)
    let maximal = try decodePayloads(MessageStreamSync.self, method: "messageStreamSync", tier: "maximal", from: root)

    XCTAssertEqual(minimal[0].key, "stream:min")
    XCTAssertNil(minimal[0].chrome)
    XCTAssertEqual(maximal[0].key, "stream:max")
    XCTAssertEqual(maximal[0].revision, 5)
    XCTAssertEqual(maximal[0].order?.count, 5)
    XCTAssertEqual(maximal[0].upserts?.count, 5)
    XCTAssertEqual(maximal[0].removes, ["msg-old"])
    XCTAssertEqual(maximal[0].scroll?.kind, .row)
    XCTAssertNotNil(maximal[0].chrome?.selection)
    XCTAssertEqual(maximal[0].chrome?.wallpaper?.preset, "pets")
    XCTAssertEqual(maximal[0].chrome?.wallpaper?.tileSize, 340)
  }

  func testChatListSyncContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(ChatListState.self, method: "chatListSync", tier: "minimal", from: root)
    let maximal = try decodePayloads(ChatListState.self, method: "chatListSync", tier: "maximal", from: root)

    XCTAssertEqual(minimal[0].style, "tree")
    XCTAssertNil(minimal[0].dock)
    XCTAssertEqual(maximal[0].style, "recent")
    XCTAssertEqual(maximal[0].dock?.cornerRadius, 22)
    XCTAssertEqual(maximal[0].dock?.leading, 68)
    XCTAssertEqual(maximal[0].sections.count, 3)
    XCTAssertEqual(maximal[0].filterMenu?.items.count, 1)
    XCTAssertEqual(maximal[0].sidebarHeader?.title, "Chats")
    XCTAssertEqual(maximal[0].sidebarHeader?.actions.map(\.id), ["unread-only", "create-workspace"])
    XCTAssertEqual(maximal[0].sidebarHeader?.actions.first?.isActive, true)
  }

  func testMePageSyncContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(MePageState.self, method: "mePageSync", tier: "minimal", from: root)
    let maximal = try decodePayloads(MePageState.self, method: "mePageSync", tier: "maximal", from: root)

    XCTAssertNil(minimal[0].user)
    XCTAssertNil(minimal[0].activity)
    XCTAssertEqual(maximal[0].headerTitle, "Me")
    XCTAssertEqual(maximal[0].user?.handle, "shiki")
    XCTAssertEqual(maximal[0].activity?.cells.count, 1)
    XCTAssertEqual(maximal[0].rows.count, 4)
    XCTAssertEqual(maximal[0].rows.map(\.id), ["members", "computers", "join-invite", "settings"])
  }

  func testNavRailSyncContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(NavRailState.self, method: "navRailSync", tier: "minimal", from: root)
    let maximal = try decodePayloads(NavRailState.self, method: "navRailSync", tier: "maximal", from: root)

    XCTAssertFalse(minimal[0].visible)
    XCTAssertTrue(maximal[0].visible)
    XCTAssertEqual(maximal[0].frame.width, 68)
    XCTAssertEqual(maximal[0].items.count, 2)
  }

  func testChannelHeaderSyncContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(ChannelHeaderState.self, method: "channelHeaderSync", tier: "minimal", from: root)
    let maximal = try decodePayloads(ChannelHeaderState.self, method: "channelHeaderSync", tier: "maximal", from: root)

    XCTAssertEqual(minimal[0].identity.kind, "glyph")
    XCTAssertEqual(maximal[0].identity.kind, "avatar")
    XCTAssertEqual(maximal[0].members?.count, 1)
    XCTAssertEqual(maximal[0].addMemberPicker?.groups.count, 1)
    XCTAssertEqual(maximal[0].tabs?.count, 3)
    XCTAssertEqual(maximal[0].addTabs?.items.count, 1)
  }

  func testCreateSheetShowContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(CreateSheetState.self, method: "createSheetShow", tier: "minimal", from: root)
    let maximal = try decodePayloads(CreateSheetState.self, method: "createSheetShow", tier: "maximal", from: root)

    XCTAssertEqual(minimal[0].kind, "new-project")
    XCTAssertNil(minimal[0].channelPicker)
    XCTAssertEqual(maximal[0].kind, "new-task")
    XCTAssertEqual(maximal[0].visibility?.options.count, 2)
    XCTAssertEqual(maximal[0].members?.candidates.count, 1)
    XCTAssertEqual(maximal[0].channelPicker?.selectedId, "chan-1")
    XCTAssertEqual(maximal[0].descriptionField?.maxLength, 4000)
  }

  func testProjectSettingsSheetShowContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(ProjectSettingsState.self, method: "projectSettingsSheetShow", tier: "minimal", from: root)
    let maximal = try decodePayloads(ProjectSettingsState.self, method: "projectSettingsSheetShow", tier: "maximal", from: root)

    XCTAssertEqual(minimal[0].initialSection, "general")
    XCTAssertNil(minimal[0].members)
    XCTAssertNil(minimal[0].invites)
    XCTAssertNil(minimal[0].permissions)
    XCTAssertEqual(maximal[0].initialSection, "agents")
    XCTAssertEqual(maximal[0].members?.items.count, 2)
    XCTAssertEqual(maximal[0].invites?.items.count, 2)
    XCTAssertEqual(maximal[0].invites?.expiryOptions.count, 4)
    XCTAssertEqual(maximal[0].permissions?.agents.count, 1)
    XCTAssertEqual(maximal[0].permissions?.humans.items.count, 1)
    XCTAssertNotNil(maximal[0].general.deleteAction?.confirm)
  }

  func testModalSheetShowContract() throws {
    let root = try loadFixturesRoot()
    let minimal = try decodePayloads(ModalSheetState.self, method: "modalSheetShow", tier: "minimal", from: root)
    let maximal = try decodePayloads(ModalSheetState.self, method: "modalSheetShow", tier: "maximal", from: root)

    let expectedTags = [
      "create-agent",
      "new-computer",
      "delete-computer",
      "delete-account",
      "join-invite",
    ]
    XCTAssertEqual(minimal.map(\.kindTag), expectedTags)
    XCTAssertEqual(maximal.map(\.kindTag), expectedTags)
  }
}
