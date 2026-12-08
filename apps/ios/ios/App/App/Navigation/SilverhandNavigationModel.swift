import Capacitor
import Foundation

struct NativePageEntry: Equatable {
  let id: String
  var url: String
  var showsTabBar: Bool

  func toDictionary() -> [String: Any] {
    [
      "id": id,
      "url": url,
    ]
  }
}

enum NativeNavigationTransition: Equatable {
  case unchanged
  case push
  case pop
  case replace
  case tabSwitch
  case reset
}

struct NativeNavigationSnapshot: Equatable {
  let session: String
  let revision: Int
  let tab: String
  let activePageId: String
  let stack: [NativePageEntry]
  let keptPageIds: [String]
  let canBack: Bool
  let tabBarHeight: CGFloat
  let transitioning: Bool

  func toDictionary() -> [String: Any] {
    [
      "session": session,
      "revision": revision,
      "tab": tab,
      "activePageId": activePageId,
      "stack": stack.map { $0.toDictionary() },
      "keptPageIds": keptPageIds,
      "canBack": canBack,
      "tabBarHeight": tabBarHeight,
      "transitioning": transitioning,
    ]
  }
}

enum NativeNavigationCommand: Equatable {
  case bootstrap(
    session: String,
    initialUrl: String,
    initialPageId: String,
    tab: String,
    showsTabBar: Bool,
    compact: Bool,
    leaveGuarded: Bool,
    blocked: Bool,
    modalVersion: Int,
    dark: Bool
  )
  case push(session: String, url: String, showsTabBar: Bool)
  case replace(session: String, url: String, showsTabBar: Bool)
  case pop(session: String, count: Int, fallbackUrl: String?, fallbackShowsTabBar: Bool)
  case selectTab(session: String, tab: String, rootUrl: String, rootShowsTabBar: Bool)
  case openSection(session: String, tab: String, url: String, showsTabBar: Bool)
  case external(session: String, tab: String?, url: String, showsTabBar: Bool)
  case updateState(
    session: String,
    compact: Bool,
    leaveGuarded: Bool,
    blocked: Bool,
    modalVersion: Int,
    dark: Bool,
    showsTabBar: Bool
  )

  var session: String {
    switch self {
    case .bootstrap(let session, _, _, _, _, _, _, _, _, _),
      .push(let session, _, _),
      .replace(let session, _, _),
      .pop(let session, _, _, _),
      .selectTab(let session, _, _, _),
      .openSection(let session, _, _, _),
      .external(let session, _, _, _),
      .updateState(let session, _, _, _, _, _, _):
      return session
    }
  }

  static func parse(from call: CAPPluginCall) -> NativeNavigationCommand? {
    guard let kind = call.getString("kind"), let session = call.getString("session"), !session.isEmpty
    else {
      return nil
    }
    switch kind {
    case "bootstrap":
      return .bootstrap(
        session: session,
        initialUrl: call.getString("initialUrl") ?? "/chat",
        initialPageId: call.getString("initialPageId") ?? UUID().uuidString,
        tab: call.getString("tab") ?? "chat",
        showsTabBar: call.getBool("showsTabBar") ?? true,
        compact: call.getBool("compact") ?? true,
        leaveGuarded: call.getBool("leaveGuarded") ?? false,
        blocked: call.getBool("blocked") ?? false,
        modalVersion: call.getInt("modalVersion") ?? 0,
        dark: call.getBool("dark") ?? false
      )
    case "push":
      guard let url = call.getString("url"), !url.isEmpty else { return nil }
      return .push(session: session, url: url, showsTabBar: call.getBool("showsTabBar") ?? false)
    case "replace":
      guard let url = call.getString("url"), !url.isEmpty else { return nil }
      return .replace(session: session, url: url, showsTabBar: call.getBool("showsTabBar") ?? false)
    case "pop":
      return .pop(
        session: session,
        count: max(1, call.getInt("count") ?? 1),
        fallbackUrl: call.getString("fallbackUrl"),
        fallbackShowsTabBar: call.getBool("fallbackShowsTabBar") ?? true
      )
    case "selectTab":
      guard let tab = call.getString("tab"), !tab.isEmpty else { return nil }
      return .selectTab(
        session: session,
        tab: tab,
        rootUrl: call.getString("rootUrl") ?? "/\(tab)",
        rootShowsTabBar: call.getBool("rootShowsTabBar") ?? true
      )
    case "openSection":
      guard let tab = call.getString("tab"), let url = call.getString("url"), !url.isEmpty else {
        return nil
      }
      return .openSection(
        session: session,
        tab: tab,
        url: url,
        showsTabBar: call.getBool("showsTabBar") ?? false
      )
    case "external":
      guard let url = call.getString("url"), !url.isEmpty else { return nil }
      return .external(
        session: session,
        tab: call.getString("tab"),
        url: url,
        showsTabBar: call.getBool("showsTabBar") ?? false
      )
    case "updateState":
      return .updateState(
        session: session,
        compact: call.getBool("compact") ?? true,
        leaveGuarded: call.getBool("leaveGuarded") ?? false,
        blocked: call.getBool("blocked") ?? false,
        modalVersion: call.getInt("modalVersion") ?? 0,
        dark: call.getBool("dark") ?? false,
        showsTabBar: call.getBool("showsTabBar") ?? true
      )
    default:
      return nil
    }
  }
}

/// Authoritative Option C navigation state machine owned by native iOS.
///
/// Owns all 4 per-Tab page stacks, the active Tab index, and a monotonic `revision`.
/// Web mirrors snapshots produced here and sends explicit commands when user actions
/// inside Web content request navigation.
struct NativeNavigationModel {
  static let tabNames = ["chat", "activity", "tasks", "me"]
  static let keptPerTab = 8

  private(set) var session = ""
  private(set) var revision = 0
  private(set) var activeTab = 0
  private(set) var stacks: [[NativePageEntry]] = Array(repeating: [], count: 4)
  private(set) var compactLayout = true
  private(set) var leaveGuarded = false
  private(set) var blocked = false
  private(set) var modalVersion = 0
  private(set) var darkTheme = false
  private var invalidatedSessions = Set<String>()
  private let makeId: () -> String

  init(makeId: @escaping () -> String = { UUID().uuidString }) {
    self.makeId = makeId
  }

  var activeStack: [NativePageEntry] {
    stacks[activeTab]
  }

  var activeEntry: NativePageEntry? {
    stacks[activeTab].last
  }

  var activePageId: String {
    activeEntry?.id ?? ""
  }

  var activeTabShowsBar: Bool {
    activeEntry?.showsTabBar ?? false
  }

  var keptPageIds: [String] {
    stacks.flatMap { stack in
      stack.suffix(Self.keptPerTab).map(\.id)
    }
  }

  func isInvalidated(_ session: String) -> Bool {
    session.isEmpty || invalidatedSessions.contains(session)
  }

  mutating func invalidateCurrentSession() {
    if !session.isEmpty {
      invalidatedSessions.insert(session)
    }
    reset(session: session)
  }

  @discardableResult
  mutating func reset(session expected: String) -> Bool {
    guard expected == session else {
      return false
    }
    session = ""
    revision = 0
    activeTab = 0
    stacks = Array(repeating: [], count: 4)
    compactLayout = true
    leaveGuarded = false
    blocked = false
    modalVersion = 0
    darkTheme = false
    return true
  }

  func snapshot(tabBarHeight: CGFloat, transitioning: Bool = false) -> NativeNavigationSnapshot {
    let current = stacks[activeTab]
    return NativeNavigationSnapshot(
      session: session,
      revision: revision,
      tab: Self.tabNames[activeTab],
      activePageId: current.last?.id ?? "",
      stack: current,
      keptPageIds: keptPageIds,
      canBack: current.count > 1,
      tabBarHeight: tabBarHeight,
      transitioning: transitioning
    )
  }

  mutating func apply(_ command: NativeNavigationCommand) -> NativeNavigationTransition? {
    let cmdSession = command.session
    guard !isInvalidated(cmdSession) else {
      return nil
    }

    switch command {
    case .bootstrap(
      let nextSession,
      let initialUrl,
      let initialPageId,
      let tab,
      let showsTabBar,
      let compact,
      let guarded,
      let isBlocked,
      let nextModalVersion,
      let dark
    ):
      compactLayout = compact
      leaveGuarded = guarded
      blocked = isBlocked
      modalVersion = nextModalVersion
      darkTheme = dark

      if session == nextSession && !stacks[activeTab].isEmpty {
        return .unchanged
      }

      session = nextSession
      let targetTab = Self.tabIndex(for: tab) ?? 0
      activeTab = targetTab
      stacks = Self.tabNames.enumerated().map { index, name in
        if index == targetTab {
          let resolvedId = initialPageId.isEmpty ? makeId() : initialPageId
          return [NativePageEntry(id: resolvedId, url: initialUrl, showsTabBar: showsTabBar)]
        }
        return [NativePageEntry(id: makeId(), url: "/\(name)", showsTabBar: true)]
      }
      revision += 1
      return .reset

    case .push(let nextSession, let url, let showsTabBar):
      guard nextSession == session, !stacks[activeTab].isEmpty else {
        return nil
      }
      if stacks[activeTab].last?.url == url {
        return .unchanged
      }
      var nextStack = stacks[activeTab]
      nextStack.append(NativePageEntry(id: makeId(), url: url, showsTabBar: showsTabBar))
      if nextStack.count > Self.keptPerTab {
        nextStack = Array(nextStack.suffix(Self.keptPerTab))
      }
      stacks[activeTab] = nextStack
      revision += 1
      return .push

    case .replace(let nextSession, let url, let showsTabBar):
      guard nextSession == session, !stacks[activeTab].isEmpty else {
        return nil
      }
      let currentStack = stacks[activeTab]
      if currentStack.last?.url == url {
        if currentStack.last?.showsTabBar != showsTabBar {
          stacks[activeTab][currentStack.count - 1].showsTabBar = showsTabBar
        }
        return .unchanged
      }
      // Closing an overlay targeting the parent URL pops rather than duplicating the stack.
      if currentStack.count > 1 && currentStack[currentStack.count - 2].url == url {
        stacks[activeTab].removeLast()
        revision += 1
        return .pop
      }
      stacks[activeTab][currentStack.count - 1].url = url
      stacks[activeTab][currentStack.count - 1].showsTabBar = showsTabBar
      revision += 1
      return .replace

    case .pop(let nextSession, let count, let fallbackUrl, let fallbackShowsTabBar):
      guard nextSession == session, !stacks[activeTab].isEmpty else {
        return nil
      }
      let currentStack = stacks[activeTab]
      if currentStack.count > 1 {
        let dropCount = min(max(1, count), currentStack.count - 1)
        stacks[activeTab].removeLast(dropCount)
        revision += 1
        return .pop
      }
      if let fallbackUrl, !fallbackUrl.isEmpty, currentStack[0].url != fallbackUrl {
        stacks[activeTab][0].url = fallbackUrl
        stacks[activeTab][0].showsTabBar = fallbackShowsTabBar
        revision += 1
        return .replace
      }
      return .unchanged

    case .selectTab(let nextSession, let tab, let rootUrl, let rootShowsTabBar):
      guard nextSession == session, let targetTab = Self.tabIndex(for: tab) else {
        return nil
      }
      if targetTab != activeTab {
        activeTab = targetTab
        revision += 1
        return .tabSwitch
      }
      let currentStack = stacks[activeTab]
      if currentStack.count > 1 {
        stacks[activeTab] = [currentStack[0]]
        if stacks[activeTab][0].url != rootUrl {
          stacks[activeTab][0].url = rootUrl
          stacks[activeTab][0].showsTabBar = rootShowsTabBar
        }
        revision += 1
        return .pop
      }
      if !currentStack.isEmpty && currentStack[0].url != rootUrl {
        stacks[activeTab][0].url = rootUrl
        stacks[activeTab][0].showsTabBar = rootShowsTabBar
        revision += 1
        return .replace
      }
      return .unchanged

    case .openSection(let nextSession, let tab, let url, let showsTabBar):
      guard nextSession == session, let targetTab = Self.tabIndex(for: tab) else {
        return nil
      }
      let changedTab = targetTab != activeTab
      activeTab = targetTab
      if stacks[activeTab].last?.url != url {
        var nextStack = stacks[activeTab]
        nextStack.append(NativePageEntry(id: makeId(), url: url, showsTabBar: showsTabBar))
        if nextStack.count > Self.keptPerTab {
          nextStack = Array(nextStack.suffix(Self.keptPerTab))
        }
        stacks[activeTab] = nextStack
        revision += 1
        return changedTab ? .tabSwitch : .push
      }
      if changedTab {
        revision += 1
        return .tabSwitch
      }
      return .unchanged

    case .external(let nextSession, let tab, let url, let showsTabBar):
      guard nextSession == session else {
        return nil
      }
      var changedTab = false
      if let tab, let targetTab = Self.tabIndex(for: tab) {
        if targetTab != activeTab {
          activeTab = targetTab
          changedTab = true
        } else if url == "/\(tab)" && stacks[activeTab].count > 1 {
          stacks[activeTab] = [stacks[activeTab][0]]
          if stacks[activeTab][0].url != url {
            stacks[activeTab][0].url = url
            stacks[activeTab][0].showsTabBar = showsTabBar
          }
          revision += 1
          return .pop
        }
      }
      if stacks[activeTab].last?.url != url {
        var nextStack = stacks[activeTab]
        nextStack.append(NativePageEntry(id: makeId(), url: url, showsTabBar: showsTabBar))
        if nextStack.count > Self.keptPerTab {
          nextStack = Array(nextStack.suffix(Self.keptPerTab))
        }
        stacks[activeTab] = nextStack
        revision += 1
        return changedTab ? .tabSwitch : .push
      }
      if changedTab {
        revision += 1
        return .tabSwitch
      }
      return .unchanged

    case .updateState(
      let nextSession,
      let compact,
      let guarded,
      let isBlocked,
      let nextModalVersion,
      let dark,
      let showsTabBar
    ):
      guard nextSession == session else {
        return nil
      }
      compactLayout = compact
      leaveGuarded = guarded
      blocked = isBlocked
      modalVersion = nextModalVersion
      darkTheme = dark
      if !stacks[activeTab].isEmpty {
        stacks[activeTab][stacks[activeTab].count - 1].showsTabBar = showsTabBar
      }
      return .unchanged
    }
  }

  /// Commits a user-driven native pop (system Back button or interactive swipe-back)
  /// once UIKit settles on `landedPageId`.
  mutating func commitNativePop(toPageId landedPageId: String) -> Bool {
    guard !session.isEmpty, !landedPageId.isEmpty else {
      return false
    }
    let current = stacks[activeTab]
    guard let targetIndex = current.lastIndex(where: { $0.id == landedPageId }),
      targetIndex < current.count - 1
    else {
      return false
    }
    stacks[activeTab] = Array(current.prefix(targetIndex + 1))
    revision += 1
    return true
  }

  /// Commits a user-driven native `UITabBar` tap.
  mutating func commitNativeTabSelect(index: Int) -> NativeNavigationTransition? {
    guard !session.isEmpty, !blocked, index >= 0, index < stacks.count else {
      return nil
    }
    if index != activeTab {
      activeTab = index
      revision += 1
      return .tabSwitch
    }
    if stacks[activeTab].count > 1 {
      stacks[activeTab] = [stacks[activeTab][0]]
      revision += 1
      return .pop
    }
    let rootUrl = "/\(Self.tabNames[activeTab])"
    if !stacks[activeTab].isEmpty && stacks[activeTab][0].url != rootUrl {
      stacks[activeTab][0].url = rootUrl
      stacks[activeTab][0].showsTabBar = true
      revision += 1
      return .replace
    }
    return nil
  }

  static func tabIndex(for name: String) -> Int? {
    tabNames.firstIndex(of: name)
  }
}
