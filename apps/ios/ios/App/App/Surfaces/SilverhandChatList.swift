import SilverhandNative
import UIKit

// The compact Chats list, drawn natively in its page's slot. The page composes
// every row, order and string (`ChatListState`); this draws them and reports a
// tap, a fold, a filter or a long press back as an event naming what it hit.

struct ChatListAvatar: Decodable, Hashable {
  let image: String?
  let initial: String
  let tone: String?
  let shape: String
}

struct ChatListBadge: Decodable, Hashable {
  let tier: String
  let count: Int
}

struct ChatListPreview: Decodable, Hashable {
  let text: String
  let sender: String?
  let thread: Bool
}

struct ChatListDock: Decodable, Equatable {
  let visible: Bool
  let width: Double
  let minWidth: Double
  let maxWidth: Double
  let leading: Double
  let topInset: Double
  let bottom: Double
  let gap: Double
  let inset: Double
  let cornerRadius: Double
  let roundsTrailingCorners: Bool
  let borderWidth: Double
  let borderColor: String?
  let hairline: Bool
  let hairlineColor: String?
  let gripColor: String?

  var horizontalInset: CGFloat { CGFloat(max(0, inset)) }
  /// Edge-to-edge full-height split (open iPhone Duo): top runs to y=0 and bottom
  /// runs to host bottom, with bar clearance applied inside the scroll view.
  var isFullBleed: Bool { bottom <= 0 && cornerRadius <= 0 && gap <= 0 }
}

struct ChatListRow: Decodable, Hashable {
  let id, title: String
  let subtitle: String?
  let preview: ChatListPreview?
  let time: String?
  let badge: ChatListBadge?
  let muted, pinned: Bool
  let selected: Bool?
  let menu: Bool?
  let glyph: String?
  let avatar: ChatListAvatar?
  let marker: String?
  let starLabel: String?
  let starred: Bool?
  let dismissLabel: String?

  var isSelectedRow: Bool { selected == true }
  var allowsMenu: Bool { menu ?? true }
  var isStarred: Bool { starred == true }
}

struct ChatListAction: Decodable, Hashable {
  let id, label, icon: String
  let active: Bool?

  var isActive: Bool { active == true }
}

struct ChatListSidebarHeader: Decodable, Hashable {
  let title: String
  let actions: [ChatListAction]
}

struct ChatListHeader: Decodable, Hashable {
  let title: String
  let avatar: ChatListAvatar?
  let collapsible, expanded: Bool
  let unread: Int?
  let active, muted, menu: Bool
  let actions: [ChatListAction]
}

struct ChatListPlaceholder: Decodable, Hashable {
  let loading: Bool?
  let text: String?
}

struct ChatListSection: Decodable, Hashable {
  let id: String
  let header: ChatListHeader?
  let rows: [ChatListRow]
  let placeholder: ChatListPlaceholder?
}

struct ChatListFilter: Decodable, Hashable {
  let id: String?
  let label: String
  let selected: Bool
}

struct ChatListFilterMenuItem: Decodable, Hashable {
  let id: String
  let label: String
  let icon: String
  let selected: Bool
  let count: String?
}

struct ChatListFilterMenu: Decodable, Hashable {
  let label: String
  let active: Bool
  let items: [ChatListFilterMenuItem]
}

struct ChatListCopy: Decodable, Hashable {
  let unread, muted, starred, thread, loading: String
}

struct ChatListState: Decodable, Equatable {
  let key: String
  let visible: Bool
  let dock: ChatListDock?
  let style: String
  let filters: [ChatListFilter]
  let filterMenu: ChatListFilterMenu?
  let sidebarHeader: ChatListSidebarHeader?
  let sections: [ChatListSection]
  let loading: Bool
  let background: String?
  let copy: ChatListCopy

  var recent: Bool { style == "recent" }
  var framed: Bool { dock != nil }
  var frameInset: CGFloat { dock?.horizontalInset ?? 0 }
  var hasFilterBar: Bool { !filters.isEmpty || filterMenu != nil }
}

enum ChatListItem: Hashable {
  case row(section: String, id: String)
  case skeleton(section: String, index: Int)
  case note(section: String)
}

struct ChatListOpenSeed {
  let conversationId: String
  let bar: PageBarState
}

/// Draws one page's Chats list: a `UICollectionView` keyed by row id, so a fold
/// or a new message animates as rows moving rather than the list redrawing.
@MainActor
final class ChatListView: UIView, UICollectionViewDelegate {
  var onEvent: (([String: Any]) -> Void)?
  var onOpenSeed: ((ChatListOpenSeed) -> Void)?

  let key: String
  let collectionView: UICollectionView
  private(set) var state: ChatListState?
  private var activeMenuSession: DeferredContextMenuSession?

  var listVisible: Bool { state?.visible ?? false }
  var layoutDock: ChatListDock? { state?.dock }
  var isDocked: Bool { layoutDock != nil }
  private(set) var liveDockWidth: CGFloat = 240
  private var lastSyncedDockWidth: Double?

  static let primaryMinWidth: CGFloat = 320
  private static let headerKind = UICollectionView.elementKindSectionHeader
  private static let loadingSection = "\u{1}loading"

  private var dataSource: UICollectionViewDiffableDataSource<String, ChatListItem>!
  private var rows: [ChatListItem: ChatListRow] = [:]
  private var sections: [String: ChatListSection] = [:]
  private let dockBackdropView = UIVisualEffectView(
    effect: UIBlurEffect(style: .systemChromeMaterial)
  )
  private let contentContainer = UIView()
  private let sidebarHeaderView = ChatListSidebarHeaderView()
  private let filtersView = ChatListFiltersView()
  private var contentFullLeading: NSLayoutConstraint!
  private var contentDockedWidth: NSLayoutConstraint!
  private var sidebarHeaderTop: NSLayoutConstraint!
  private var sidebarHeaderHeight: NSLayoutConstraint!
  private var listTop: NSLayoutConstraint!
  private var collectionTop: NSLayoutConstraint!
  private var filtersHeight: NSLayoutConstraint!
  private var screenConstraints: [NSLayoutConstraint] = []
  private var dockConstraints:
    (
      leading: NSLayoutConstraint, top: NSLayoutConstraint,
      bottom: NSLayoutConstraint, width: NSLayoutConstraint
    )?
  private var modeApplied: Bool = false
  private var wasDockedApplied: Bool = false
  private(set) var isAnimatingDockTransition: Bool = false
  private var rawTopClearance: CGFloat = 0
  private var rawBottomClearance: CGFloat = 0
  private var surfaceColor: UIColor = .systemBackground
  private var blocked = false
  private var cutoutsActive = false

  init(key: String) {
    self.key = key
    collectionView = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
    super.init(frame: .zero)
    backgroundColor = .systemBackground

    collectionView.collectionViewLayout = makeLayout()
    collectionView.backgroundColor = .clear
    collectionView.alwaysBounceVertical = true
    collectionView.contentInsetAdjustmentBehavior = .never
    collectionView.automaticallyAdjustsScrollIndicatorInsets = false
    collectionView.delegate = self
    collectionView.register(ChatListTreeCell.self, forCellWithReuseIdentifier: ChatListTreeCell.reuseId)
    collectionView.register(
      ChatListRecentCell.self, forCellWithReuseIdentifier: ChatListRecentCell.reuseId)
    collectionView.register(
      ChatListSkeletonCell.self, forCellWithReuseIdentifier: ChatListSkeletonCell.reuseId)
    collectionView.register(ChatListNoteCell.self, forCellWithReuseIdentifier: ChatListNoteCell.reuseId)
    collectionView.register(
      ChatListHeaderView.self, forSupplementaryViewOfKind: Self.headerKind,
      withReuseIdentifier: ChatListHeaderView.reuseId)
    if #available(iOS 26.0, *) {
      collectionView.topEdgeEffect.isHidden = true
    }
    dockBackdropView.translatesAutoresizingMaskIntoConstraints = false
    dockBackdropView.isUserInteractionEnabled = false
    dockBackdropView.isHidden = true
    addSubview(dockBackdropView)
    NSLayoutConstraint.activate([
      dockBackdropView.topAnchor.constraint(equalTo: topAnchor),
      dockBackdropView.bottomAnchor.constraint(equalTo: bottomAnchor),
      dockBackdropView.leadingAnchor.constraint(equalTo: leadingAnchor),
      dockBackdropView.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])

    contentContainer.translatesAutoresizingMaskIntoConstraints = false
    contentContainer.backgroundColor = .clear
    addSubview(contentContainer)
    contentFullLeading = contentContainer.leadingAnchor.constraint(equalTo: leadingAnchor)
    contentDockedWidth = contentContainer.widthAnchor.constraint(equalToConstant: liveDockWidth)
    NSLayoutConstraint.activate([
      contentContainer.topAnchor.constraint(equalTo: topAnchor),
      contentContainer.bottomAnchor.constraint(equalTo: bottomAnchor),
      contentContainer.trailingAnchor.constraint(equalTo: trailingAnchor),
      contentFullLeading,
    ])

    collectionView.translatesAutoresizingMaskIntoConstraints = false
    contentContainer.addSubview(collectionView)
    // The filter steers the list, so it stays in reach above the rows rather
    // than pinned inside them, where the system draws a scroll pocket behind it.
    filtersView.translatesAutoresizingMaskIntoConstraints = false
    filtersView.isHidden = true
    filtersView.onSelect = { [weak self] id in
      self?.emit(["kind": "filter", "id": id ?? NSNull()])
    }
    filtersView.onSelectMenuItem = { [weak self] id in
      self?.emit(["kind": "open", "id": id])
    }
    contentContainer.addSubview(filtersView)
    sidebarHeaderView.translatesAutoresizingMaskIntoConstraints = false
    sidebarHeaderView.isHidden = true
    sidebarHeaderView.onTap = { [weak self] id in
      self?.emit(["kind": "headerAction", "id": id])
    }
    contentContainer.addSubview(sidebarHeaderView)
    // The list starts at the bar's bottom edge, as the web page's scroller starts
    // below its bar clearance: a Tab root's bar and page read as one, so rows
    // never pass under the title or the bar's buttons.
    sidebarHeaderTop = sidebarHeaderView.topAnchor.constraint(equalTo: contentContainer.topAnchor)
    sidebarHeaderHeight = sidebarHeaderView.heightAnchor.constraint(equalToConstant: 0)
    listTop = filtersView.topAnchor.constraint(equalTo: contentContainer.topAnchor)
    collectionTop = collectionView.topAnchor.constraint(equalTo: contentContainer.topAnchor)
    filtersHeight = filtersView.heightAnchor.constraint(equalToConstant: 0)
    NSLayoutConstraint.activate([
      sidebarHeaderTop,
      sidebarHeaderHeight,
      sidebarHeaderView.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
      sidebarHeaderView.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
      listTop,
      collectionTop,
      filtersHeight,
      filtersView.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
      filtersView.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
      collectionView.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
      collectionView.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
      collectionView.bottomAnchor.constraint(equalTo: contentContainer.bottomAnchor),
    ])

    setupDataSource()
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  // MARK: - Hosting

  private func clearHostConstraints() {
    // Leaving a superview drops only constraints referencing it; self-owned
    // width constraints stay active and would pin the list to its old width
    // after reparenting.
    NSLayoutConstraint.deactivate(screenConstraints)
    screenConstraints = []
    if let d = dockConstraints {
      NSLayoutConstraint.deactivate([d.leading, d.top, d.bottom, d.width])
      dockConstraints = nil
    }
    modeApplied = false
    wasDockedApplied = false
  }

  func install(in host: UIView, aboveView: UIView?) {
    if superview !== host {
      let wasInWindow = window != nil
      let suppressGlass = wasInWindow && host.window != nil
      filtersView.suppressWindowGlassRebuild = suppressGlass
      defer {
        filtersView.suppressWindowGlassRebuild = false
      }
      clearHostConstraints()
      removeFromSuperview()
      translatesAutoresizingMaskIntoConstraints = false
      if let aboveView, aboveView.superview === host {
        host.insertSubview(self, aboveSubview: aboveView)
      } else {
        host.addSubview(self)
      }
      screenConstraints = [
        leadingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.leadingAnchor),
        trailingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.trailingAnchor),
        topAnchor.constraint(equalTo: host.topAnchor),
        bottomAnchor.constraint(equalTo: host.bottomAnchor),
      ]
      dockConstraints = (
        leadingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.leadingAnchor),
        topAnchor.constraint(equalTo: host.topAnchor),
        bottomAnchor.constraint(equalTo: host.bottomAnchor),
        widthAnchor.constraint(equalToConstant: 0)
      )
    }
    placeDock()
  }

  func remove() {
    SilverhandContextMenu.clearDeferred(activeMenuSession)
    activeMenuSession = nil
    clearHostConstraints()
    removeFromSuperview()
  }

  func maxAllowedDockWidth(for dock: ChatListDock, in host: UIView) -> CGFloat {
    let minW = CGFloat(dock.minWidth)
    let maxW = CGFloat(dock.maxWidth)
    let hostWidth = host.bounds.width
    guard hostWidth > 0 else {
      return maxW
    }
    let available = max(
      0,
      hostWidth - host.safeAreaInsets.left - host.safeAreaInsets.right
        - CGFloat(dock.leading) - CGFloat(dock.gap)
    )
    return max(minW, min(maxW, available - Self.primaryMinWidth))
  }

  func clampedDockWidth(_ proposed: CGFloat, for dock: ChatListDock, in host: UIView) -> CGFloat {
    let minW = CGFloat(dock.minWidth)
    let ceiling = maxAllowedDockWidth(for: dock, in: host)
    return round(min(max(proposed, minW), ceiling))
  }

  /// Updates the docked column width synchronously on every drag frame.
  @discardableResult
  func setLiveDockWidth(_ nextWidth: CGFloat) -> CGFloat {
    guard let dock = layoutDock, let host = superview, let d = dockConstraints else {
      return liveDockWidth
    }
    let clamped = clampedDockWidth(nextWidth, for: dock, in: host)
    liveDockWidth = clamped
    if abs(d.width.constant - clamped) > 0.5 || abs(contentDockedWidth.constant - clamped) > 0.5 {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      d.width.constant = clamped
      contentDockedWidth.constant = clamped
      CATransaction.commit()
    }
    return clamped
  }

  /// Animates the outer clip width during a sidebar collapse/expand spring while
  /// keeping `contentContainer` at `liveDockWidth` so rows glide off cleanly without re-wrapping.
  func beginDockTransition(initialWidth: CGFloat) {
    isAnimatingDockTransition = true
    clipsToBounds = true
    contentDockedWidth.constant = liveDockWidth
    dockConstraints?.width.constant = max(0, initialWidth)
    let wasHidden = isHidden
    isHidden = false
    isUserInteractionEnabled = false
    if wasHidden {
      if !filtersView.isHidden {
        filtersView.rebuildGlass()
      }
    }
  }

  func setAnimatedDockWidth(_ width: CGFloat) {
    dockConstraints?.width.constant = max(0, width)
  }

  func finishDockTransition() {
    isAnimatingDockTransition = false
    placeDock()
    updateVisibility()
  }

  /// Re-clamps the docked width after a window resize or rotation; returns the
  /// clamped width if it changed so the host can mirror it to Web.
  func clampDockWidthToHostIfNeeded() -> CGFloat? {
    guard !isAnimatingDockTransition, let dock = layoutDock, let host = superview,
      let d = dockConstraints
    else {
      return nil
    }
    let clamped = clampedDockWidth(liveDockWidth, for: dock, in: host)
    guard abs(d.width.constant - clamped) > 0.5 else {
      return nil
    }
    liveDockWidth = clamped
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    d.width.constant = clamped
    contentDockedWidth.constant = clamped
    CATransaction.commit()
    return clamped
  }

  private func applyDockChrome(_ dock: ChatListDock?) {
    guard let dock else {
      clipsToBounds = false
      dockBackdropView.isHidden = true
      dockBackdropView.contentView.backgroundColor = .clear
      backgroundColor = surfaceColor
      layer.cornerRadius = 0
      layer.borderWidth = 0
      layer.borderColor = nil
      return
    }
    clipsToBounds = true
    let radius = CGFloat(max(0, dock.cornerRadius))
    let useFrostedCard = !dock.isFullBleed && radius > 0
    dockBackdropView.isHidden = !useFrostedCard
    dockBackdropView.contentView.backgroundColor =
      useFrostedCard ? surfaceColor.withAlphaComponent(0.74) : .clear
    backgroundColor = useFrostedCard ? .clear : surfaceColor
    layer.cornerRadius = radius
    layer.cornerCurve = .continuous
    layer.maskedCorners =
      dock.roundsTrailingCorners
      ? [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner]
      : [.layerMinXMinYCorner, .layerMinXMaxYCorner]
    let bw = CGFloat(max(0, dock.borderWidth))
    layer.borderWidth = bw
    if bw > 0, let rawColor = dock.borderColor {
      layer.borderColor = StreamColor.css(rawColor, fallback: .clear).uiColor.cgColor
    } else {
      layer.borderColor = nil
    }
  }

  private func placeDock() {
    guard let host = superview, let d = dockConstraints else {
      return
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if let dock = layoutDock {
      if lastSyncedDockWidth == nil || lastSyncedDockWidth != dock.width {
        liveDockWidth = CGFloat(dock.width)
        lastSyncedDockWidth = dock.width
      }
      let width = clampedDockWidth(liveDockWidth, for: dock, in: host)
      liveDockWidth = width
      if !modeApplied || !wasDockedApplied {
        NSLayoutConstraint.deactivate(screenConstraints)
        NSLayoutConstraint.activate([d.leading, d.top, d.bottom, d.width])
        contentFullLeading.isActive = false
        contentDockedWidth.isActive = true
        modeApplied = true
        wasDockedApplied = true
      }
      clipsToBounds = true
      contentDockedWidth.constant = width
      d.leading.constant = CGFloat(dock.leading)
      d.top.constant = dock.isFullBleed ? 0 : (rawTopClearance + CGFloat(dock.topInset))
      let bottomMargin = dock.isFullBleed
        ? CGFloat(dock.bottom)
        : max(host.safeAreaInsets.bottom, CGFloat(dock.bottom))
      d.bottom.constant = -bottomMargin
      if !isAnimatingDockTransition {
        d.width.constant = width
      }
      applyDockChrome(dock)
    } else {
      lastSyncedDockWidth = nil
      if !modeApplied || wasDockedApplied {
        NSLayoutConstraint.deactivate([d.leading, d.top, d.bottom, d.width])
        NSLayoutConstraint.activate(screenConstraints)
        contentDockedWidth.isActive = false
        contentFullLeading.isActive = true
        modeApplied = true
        wasDockedApplied = false
      }
      clipsToBounds = false
      applyDockChrome(nil)
    }
    host.setNeedsLayout()
  }

  func setBlocked(_ next: Bool) {
    blocked = next
    updateVisibility()
  }

  func setCutoutsActive(_ active: Bool) {
    cutoutsActive = active
    updateVisibility()
  }

  func setTopClearance(_ top: CGFloat) {
    rawTopClearance = top
    if let dock = layoutDock, !dock.isFullBleed, let d = dockConstraints {
      let target = rawTopClearance + CGFloat(dock.topInset)
      if abs(d.top.constant - target) > 0.5 {
        d.top.constant = target
      }
    }
    applyTopClearance()
    applyInsets()
  }

  private func applyTopClearance() {
    let hasHeader = state?.sidebarHeader != nil
    let hasFilters = state?.hasFilterBar == true
    let headerTop: CGFloat
    let headerHeight: CGFloat = hasHeader ? ChatListSidebarHeaderView.height : 0
    let filterTop: CGFloat
    let listContentTop: CGFloat
    if let dock = layoutDock {
      if dock.isFullBleed {
        headerTop = rawTopClearance
        filterTop = rawTopClearance + headerHeight
        listContentTop = hasHeader ? (rawTopClearance + headerHeight) : (hasFilters ? rawTopClearance : 0)
      } else {
        headerTop = hasHeader ? ChatListSidebarHeaderView.framedTopInset : 0
        filterTop = headerTop + headerHeight
        listContentTop = headerTop + headerHeight
      }
    } else {
      headerTop = rawTopClearance
      filterTop = rawTopClearance
      listContentTop = rawTopClearance
    }
    if abs(sidebarHeaderTop.constant - headerTop) > 0.5 {
      sidebarHeaderTop.constant = headerTop
    }
    if abs(sidebarHeaderHeight.constant - headerHeight) > 0.5 {
      sidebarHeaderHeight.constant = headerHeight
    }
    if abs(listTop.constant - filterTop) > 0.5 {
      listTop.constant = filterTop
    }
    if abs(collectionTop.constant - listContentTop) > 0.5 {
      collectionTop.constant = listContentTop
    }
  }

  func setBottomClearance(_ bottom: CGFloat) {
    if abs(rawBottomClearance - bottom) > 0.5 {
      rawBottomClearance = bottom
      applyInsets()
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    applyInsets()
  }

  private func applyInsets() {
    let dock = layoutDock
    let framed = dock != nil
    let hasHeader = state?.sidebarHeader != nil
    let hasFilters = state?.hasFilterBar == true
    let oldTop = collectionView.contentInset.top
    let barHeight = framed ? ChatListFiltersView.framedHeight : ChatListFiltersView.height

    let top: CGFloat
    if let dock {
      if dock.isFullBleed {
        top = hasFilters ? barHeight : (hasHeader ? 0 : rawTopClearance)
      } else {
        top = hasFilters ? barHeight : (hasHeader ? 0 : 6)
      }
    } else {
      top = hasFilters ? barHeight : 0
    }

    let safeBottom = max(collectionView.safeAreaInsets.bottom, superview?.safeAreaInsets.bottom ?? 0)
    let bottom: CGFloat
    if let dock {
      bottom = dock.isFullBleed ? max(safeBottom, 8) : 8
    } else {
      bottom = max(rawBottomClearance, safeBottom) + 16
    }

    let inset = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
    let cornerClear: CGFloat =
      (dock != nil && dock!.cornerRadius > 10) ? CGFloat(dock!.cornerRadius * 0.5) : 0
    let indicatorInset = UIEdgeInsets(
      top: max(top, cornerClear), left: 0, bottom: max(bottom, cornerClear), right: 0)
    let wasAtTop = abs(collectionView.contentOffset.y + oldTop) < 1
    collectionView.contentInset = inset
    collectionView.verticalScrollIndicatorInsets = indicatorInset
    if oldTop != top && wasAtTop {
      collectionView.contentOffset = CGPoint(x: 0, y: -top)
    }
  }

  private func updateVisibility() {
    guard !isAnimatingDockTransition else {
      return
    }
    let wasHidden = isHidden
    isHidden = blocked || !(state?.visible ?? false) || (layoutDock?.visible == false)
    isUserInteractionEnabled = !isHidden && !cutoutsActive
    if wasHidden && !isHidden {
      if !filtersView.isHidden {
        filtersView.rebuildGlass()
      }
    }
  }

  // MARK: - Content

  func apply(_ next: ChatListState) {
    let previous = state
    guard previous != next else {
      return
    }
    state = next
    let parsed = next.background.map { StreamColor.css($0, fallback: .clear) }
    surfaceColor = parsed.flatMap { $0.a > 0 ? $0.uiColor : nil } ?? .systemBackground
    backgroundColor = surfaceColor
    placeDock()
    applyTopClearance()
    updateVisibility()

    let frameInset = next.frameInset
    let filtersWereHidden = filtersView.isHidden
    let filterBarHeight = next.framed ? ChatListFiltersView.framedHeight : ChatListFiltersView.height
    filtersView.isHidden = !next.hasFilterBar
    filtersHeight.constant = next.hasFilterBar ? filterBarHeight : 0
    filtersView.configure(
      next.filters, menu: next.filterMenu, framed: next.framed, inset: frameInset,
      force: (filtersWereHidden && !filtersView.isHidden) || previous?.framed != next.framed)

    sidebarHeaderView.isHidden = next.sidebarHeader == nil
    sidebarHeaderView.configure(next.sidebarHeader, inset: frameInset)

    applyInsets()

    var snapshot = NSDiffableDataSourceSnapshot<String, ChatListItem>()
    var nextRows: [ChatListItem: ChatListRow] = [:]
    if next.loading {
      snapshot.appendSections([Self.loadingSection])
      snapshot.appendItems(
        (0..<8).map { .skeleton(section: Self.loadingSection, index: $0) },
        toSection: Self.loadingSection)
    } else {
      for section in next.sections {
        snapshot.appendSections([section.id])
        if section.rows.isEmpty, let placeholder = section.placeholder {
          snapshot.appendItems(
            placeholder.loading == true
              ? (0..<3).map { .skeleton(section: section.id, index: $0) }
              : [.note(section: section.id)],
            toSection: section.id)
          continue
        }
        let items = section.rows.map { ChatListItem.row(section: section.id, id: $0.id) }
        for (item, row) in zip(items, section.rows) {
          nextRows[item] = row
        }
        snapshot.appendItems(items, toSection: section.id)
      }
    }
    sections = Dictionary(next.sections.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

    let changed = nextRows.compactMap { item, row in
      rows[item].map { $0 == row ? nil : item } ?? nil
    }
    let notes = snapshot.itemIdentifiers.filter {
      if case .note = $0 { return true }
      return false
    }
    rows = nextRows

    if previous?.style != next.style || previous?.framed != next.framed
      || previous?.frameInset != next.frameInset
    {
      dataSource.applySnapshotUsingReloadData(snapshot)
      collectionView.collectionViewLayout.invalidateLayout()
    } else {
      snapshot.reconfigureItems(changed + notes)
      let current = dataSource.snapshot()
      let structureChanged =
        current.sectionIdentifiers != snapshot.sectionIdentifiers
        || current.itemIdentifiers != snapshot.itemIdentifiers
      let animate = structureChanged && previous?.loading == false && window != nil && !isHidden
      dataSource.apply(snapshot, animatingDifferences: animate)
    }
    refreshHeaders()
  }

  private func refreshHeaders() {
    let order = dataSource.snapshot().sectionIdentifiers
    for indexPath in collectionView.indexPathsForVisibleSupplementaryElements(ofKind: Self.headerKind)
    {
      guard indexPath.section < order.count,
        let view = collectionView.supplementaryView(
          forElementKind: Self.headerKind, at: indexPath) as? ChatListHeaderView
      else {
        continue
      }
      configure(header: view, sectionId: order[indexPath.section])
    }
  }

  private func emit(_ payload: [String: Any]) {
    var event = payload
    event["key"] = key
    onEvent?(event)
  }

  private static func swipeSymbol(_ name: String) -> UIImage? {
    let config = UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
    return UIImage(systemName: name, withConfiguration: config)
  }

  private static let dismissSwipeColor = UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(white: 0.32, alpha: 1)
      : UIColor(white: 0.16, alpha: 1)
  }

  func trailingSwipeActionsConfiguration(for indexPath: IndexPath) -> UISwipeActionsConfiguration? {
    guard let item = dataSource.itemIdentifier(for: indexPath),
      case .row(_, let id) = item,
      let row = rows[item]
    else {
      return nil
    }
    var actions: [UIContextualAction] = []
    if let dismissLabel = row.dismissLabel {
      let dismiss = UIContextualAction(style: .normal, title: nil) { [weak self] _, _, completion in
        self?.emit(["kind": "dismiss", "id": id])
        completion(true)
      }
      dismiss.image = Self.swipeSymbol("eye.slash")
      dismiss.accessibilityLabel = dismissLabel
      dismiss.backgroundColor = Self.dismissSwipeColor
      actions.append(dismiss)
    }
    if let starLabel = row.starLabel {
      let star = UIContextualAction(style: .normal, title: nil) { [weak self] _, _, completion in
        self?.emit(["kind": "star", "id": id])
        completion(true)
      }
      star.image = Self.swipeSymbol(row.isStarred ? "star.slash.fill" : "star.fill")
      star.accessibilityLabel = starLabel
      star.backgroundColor = .systemOrange
      actions.append(star)
    }
    guard !actions.isEmpty else {
      return nil
    }
    let swipe = UISwipeActionsConfiguration(actions: actions)
    swipe.performsFirstActionWithFullSwipe = false
    return swipe
  }

  // MARK: - Layout

  private func makeLayout() -> UICollectionViewCompositionalLayout {
    UICollectionViewCompositionalLayout { [weak self] index, environment in
      self?.layoutSection(at: index, environment: environment)
    }
  }

  private func layoutSection(
    at index: Int,
    environment: NSCollectionLayoutEnvironment
  ) -> NSCollectionLayoutSection? {
    let snapshot = dataSource.snapshot()
    let order = snapshot.sectionIdentifiers
    guard index < order.count else {
      return nil
    }
    let recent = state?.recent ?? false
    var config = UICollectionLayoutListConfiguration(appearance: .plain)
    config.showsSeparators = false
    config.backgroundColor = .clear
    config.trailingSwipeActionsConfigurationProvider = { [weak self] indexPath in
      self?.trailingSwipeActionsConfiguration(for: indexPath)
    }
    let section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
    if sections[order[index]]?.header != nil {
      let previousCollapsed = index > 0 && snapshot.numberOfItems(inSection: order[index - 1]) == 0
      let height = ChatListHeaderView.height(
        recent: recent, first: index == 0, previousCollapsed: previousCollapsed)
      let header = NSCollectionLayoutBoundarySupplementaryItem(
        layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .absolute(height)),
        elementKind: Self.headerKind, alignment: .top)
      section.boundarySupplementaryItems = [header]
    }
    return section
  }

  // MARK: - Cells

  private func setupDataSource() {
    dataSource = UICollectionViewDiffableDataSource<String, ChatListItem>(
      collectionView: collectionView
    ) { [weak self] collectionView, indexPath, item in
      let recent = self?.state?.recent ?? false
      let framed = self?.state?.framed ?? false
      let frameInset = self?.state?.frameInset ?? 0
      switch item {
      case .row:
        let row = self?.rows[item]
        let copy = self?.state?.copy
        if recent {
          let cell =
            collectionView.dequeueReusableCell(
              withReuseIdentifier: ChatListRecentCell.reuseId, for: indexPath) as! ChatListRecentCell
          if let row, let copy {
            cell.configure(row, copy: copy, framed: framed, frameInset: frameInset)
          }
          return cell
        }
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: ChatListTreeCell.reuseId, for: indexPath) as! ChatListTreeCell
        if let row, let copy {
          cell.configure(row, copy: copy, framed: framed, frameInset: frameInset)
        }
        return cell

      case .skeleton(_, let index):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: ChatListSkeletonCell.reuseId, for: indexPath)
          as! ChatListSkeletonCell
        cell.configure(
          recent: recent, framed: framed, frameInset: frameInset, index: index,
          label: self?.state?.copy.loading ?? "")
        return cell

      case .note(let sectionId):
        let cell =
          collectionView.dequeueReusableCell(
            withReuseIdentifier: ChatListNoteCell.reuseId, for: indexPath) as! ChatListNoteCell
        cell.configure(
          self?.sections[sectionId]?.placeholder?.text ?? "", framed: framed, frameInset: frameInset)
        return cell
      }
    }

    dataSource.supplementaryViewProvider = { [weak self] collectionView, kind, indexPath in
      let view =
        collectionView.dequeueReusableSupplementaryView(
          ofKind: kind, withReuseIdentifier: ChatListHeaderView.reuseId, for: indexPath)
        as! ChatListHeaderView
      if let self {
        let order = self.dataSource.snapshot().sectionIdentifiers
        if indexPath.section < order.count {
          self.configure(header: view, sectionId: order[indexPath.section])
        }
      }
      return view
    }
  }

  private func configure(header view: ChatListHeaderView, sectionId: String) {
    guard let header = sections[sectionId]?.header, let copy = state?.copy else {
      return
    }
    view.configure(
      header, sectionId: sectionId, copy: copy,
      recent: state?.recent ?? false,
      framed: state?.framed ?? false,
      frameInset: state?.frameInset ?? 0,
      surfaceColor: surfaceColor,
      onToggle: { [weak self] in
        self?.emit(["kind": "toggle", "id": sectionId])
      },
      onAction: { [weak self] id in
        self?.emit(["kind": "sectionAction", "section": sectionId, "id": id])
      },
      onMenu: header.menu
        ? { [weak self] deliver in
          guard let self else {
            deliver([])
            return nil
          }
          let session = SilverhandContextMenu.beginDeferred(deliver: deliver)
          self.activeMenuSession = session
          self.emit(["kind": "sectionMenu", "id": sectionId, "x": 0, "y": 0])
          return session
        }
        : nil)
  }

  // MARK: - Interaction

  func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath)
    -> Bool
  {
    if case .row = dataSource.itemIdentifier(for: indexPath) {
      return true
    }
    return false
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    collectionView.deselectItem(at: indexPath, animated: true)
    SilverhandContextMenu.clearDeferred(activeMenuSession)
    activeMenuSession = nil
    guard let item = dataSource.itemIdentifier(for: indexPath),
      case .row(_, let id) = item
    else {
      return
    }
    if layoutDock == nil, let row = rows[item] {
      onOpenSeed?(Self.openSeed(for: row))
    }
    emit(["kind": "open", "id": id])
  }

  func collectionView(
    _ collectionView: UICollectionView,
    contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
    point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard let indexPath = indexPaths.first,
      let item = dataSource.itemIdentifier(for: indexPath),
      case .row(_, let id) = item,
      rows[item]?.allowsMenu != false
    else {
      return nil
    }
    return UIContextMenuConfiguration(
      identifier: indexPath as NSCopying,
      previewProvider: nil
    ) { [weak self] _ in
      let element = UIDeferredMenuElement.uncached { completion in
        guard let self else {
          completion([])
          return
        }
        let session = SilverhandContextMenu.beginDeferred(deliver: completion)
        self.activeMenuSession = session
        self.emit(["kind": "menu", "id": id, "x": 0, "y": 0])
      }
      return UIMenu(children: [element])
    }
  }

  func collectionView(
    _ collectionView: UICollectionView,
    contextMenuHighlightPreviewForItemAt indexPath: IndexPath
  ) -> UITargetedPreview? {
    rowMenuPreview(at: indexPath)
  }

  func collectionView(
    _ collectionView: UICollectionView,
    contextMenuDismissalPreviewForItemAt indexPath: IndexPath
  ) -> UITargetedPreview? {
    rowMenuPreview(at: indexPath)
  }

  func collectionView(
    _ collectionView: UICollectionView,
    willEndContextMenuInteraction configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    let session = activeMenuSession
    activeMenuSession = nil
    let done = {
      DispatchQueue.main.async {
        session?.finish(nil)
        SilverhandContextMenu.clearDeferred(session)
      }
    }
    if let animator {
      animator.addCompletion(done)
    } else {
      done()
    }
  }

  private func rowMenuPreview(at indexPath: IndexPath) -> UITargetedPreview? {
    guard let cell = collectionView.cellForItem(at: indexPath) else {
      return nil
    }
    // Target `contentView` rather than `cell` so `selectedBackgroundView` never
    // tints the lifted Liquid Glass platter gray.
    let framed = layoutDock != nil
    let pillInset: CGFloat = framed ? (state?.frameInset ?? 0) : 8
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = surfaceColor
    parameters.visiblePath = UIBezierPath(
      roundedRect: cell.contentView.bounds.insetBy(dx: pillInset, dy: 0),
      cornerRadius: framed ? 10 : 14
    )
    return UITargetedPreview(view: cell.contentView, parameters: parameters)
  }

  private static func openSeed(for row: ChatListRow) -> ChatListOpenSeed {
    let titleIcon: PageBarTitleIcon?
    if row.preview?.thread == true {
      titleIcon = nil
    } else if row.avatar?.shape == "circle" {
      if let path = row.avatar?.image, !path.isEmpty,
        let cached = SilverhandMediaCache.shared.cachedImage(for: path)
      {
        titleIcon = .raster(cached, key: "seed:\(path)")
      } else {
        titleIcon = nil
      }
    } else {
      titleIcon = .glyph("hash")
    }
    let bar = PageBarState(
      title: row.title,
      subtitle: nil,
      titleAction: nil,
      titleIcon: titleIcon,
      largeTitle: false,
      back: NativeCopy.back,
      actions: [],
      overflow: nil,
      tabs: nil,
      addTabs: nil
    )
    return ChatListOpenSeed(conversationId: row.id, bar: bar)
  }
}

// MARK: - Parts

private extension SilverhandAvatarView {
  func configure(_ avatar: ChatListAvatar) {
    let background: UIColor
    let textColor: UIColor
    if let tone = avatar.tone {
      background = StreamColor.css(tone, fallback: .black).uiColor
      textColor = .white
    } else {
      background = .tertiarySystemFill
      textColor = .secondaryLabel
    }
    apply(
      image: avatar.image,
      initial: avatar.initial,
      background: background,
      textColor: textColor,
      shape: avatar.shape == "circle" ? .circle : .roundedSquare
    )
  }
}

/// Unread as a count when loud, a dot when quiet.
final class ChatListBadgeView: UIView {
  private let label = UILabel()
  private var badge: ChatListBadge?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemRed
    label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
    label.textColor = .white
    label.textAlignment = .center
    label.translatesAutoresizingMaskIntoConstraints = false
    addSubview(label)
    NSLayoutConstraint.activate([
      label.centerXAnchor.constraint(equalTo: centerXAnchor),
      label.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    setContentHuggingPriority(.required, for: .horizontal)
    setContentCompressionResistancePriority(.required, for: .horizontal)
    isAccessibilityElement = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func configure(_ next: ChatListBadge?, label spoken: String) {
    badge = next
    isHidden = next == nil
    let loud = next?.tier == "loud"
    label.isHidden = !loud
    label.text = next.map { "\($0.count)" }
    accessibilityLabel = next.map { "\($0.count) \(spoken)" }
    invalidateIntrinsicContentSize()
  }

  override var intrinsicContentSize: CGSize {
    guard let badge else {
      return .zero
    }
    if badge.tier != "loud" {
      return CGSize(width: 8, height: 8)
    }
    let width = label.intrinsicContentSize.width + 12
    return CGSize(width: max(20, width), height: 20)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = bounds.height / 2
  }
}

@MainActor
private func markImage(_ identifier: String, size: CGFloat, label: String) -> UIImageView {
  let view = UIImageView(image: BarGlyphs.image(identifier, size: size))
  view.tintColor = .tertiaryLabel
  view.contentMode = .center
  view.isAccessibilityElement = true
  view.accessibilityLabel = label
  view.setContentHuggingPriority(.required, for: .horizontal)
  view.setContentCompressionResistancePriority(.required, for: .horizontal)
  return view
}

@MainActor
private final class ChatListHighlightBackground: UIView {
  private let pill = UIView()
  private var leading: NSLayoutConstraint!
  private var trailing: NSLayoutConstraint!

  init() {
    super.init(frame: .zero)
    backgroundColor = .clear
    pill.backgroundColor = .quaternarySystemFill
    pill.layer.cornerRadius = 12
    pill.layer.cornerCurve = .continuous
    pill.translatesAutoresizingMaskIntoConstraints = false
    addSubview(pill)
    leading = pill.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8)
    trailing = pill.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8)
    NSLayoutConstraint.activate([
      leading,
      trailing,
      pill.topAnchor.constraint(equalTo: topAnchor),
      pill.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func setFramed(_ framed: Bool, inset frameInset: CGFloat = 0) {
    let inset: CGFloat = framed ? frameInset : 8
    leading.constant = inset
    trailing.constant = -inset
    pill.layer.cornerRadius = framed ? 10 : 12
  }
}

@MainActor
private func selectionPillView() -> UIView {
  let pill = UIView()
  pill.backgroundColor = .secondarySystemFill
  pill.layer.cornerRadius = 10
  pill.layer.cornerCurve = .continuous
  pill.isHidden = true
  pill.isUserInteractionEnabled = false
  pill.translatesAutoresizingMaskIntoConstraints = false
  return pill
}

/// A Tree row: one line, a glyph or a small picture before the name.
final class ChatListTreeCell: UICollectionViewListCell {
  static let reuseId = "ChatListTreeCell"

  private let highlightView = ChatListHighlightBackground()
  private let selectionPill = selectionPillView()
  private var rowHeight: NSLayoutConstraint!
  private var pillLeading: NSLayoutConstraint!
  private var pillTrailing: NSLayoutConstraint!
  private var rowLeading: NSLayoutConstraint!
  private var rowTrailing: NSLayoutConstraint!
  private let glyphView = UIImageView()
  private let avatarView = SilverhandAvatarView(side: 24)
  private let titleLabel = UILabel()
  private let markerLabel = UILabel()
  private let mutedView = markImage("bell-off", size: 13, label: "")
  private let badgeView = ChatListBadgeView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    automaticallyUpdatesBackgroundConfiguration = false
    backgroundConfiguration = .clear()
    selectedBackgroundView = highlightView
    rowHeight = contentView.heightAnchor.constraint(equalToConstant: 44)
    rowHeight.priority = .defaultHigh
    rowHeight.isActive = true

    contentView.addSubview(selectionPill)
    pillLeading = selectionPill.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 8)
    pillTrailing = selectionPill.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -8)
    NSLayoutConstraint.activate([
      pillLeading,
      pillTrailing,
      selectionPill.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 2),
      selectionPill.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -2),
    ])

    markerLabel.font = .systemFont(ofSize: 12, weight: .medium)
    markerLabel.textColor = .secondaryLabel
    markerLabel.setContentHuggingPriority(.required, for: .horizontal)
    markerLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

    glyphView.tintColor = .secondaryLabel
    glyphView.contentMode = .center
    let leading = UIView()
    leading.translatesAutoresizingMaskIntoConstraints = false
    for view in [glyphView, avatarView] as [UIView] {
      view.translatesAutoresizingMaskIntoConstraints = false
      leading.addSubview(view)
      NSLayoutConstraint.activate([
        view.centerXAnchor.constraint(equalTo: leading.centerXAnchor),
        view.centerYAnchor.constraint(equalTo: leading.centerYAnchor),
      ])
    }
    NSLayoutConstraint.activate([
      leading.widthAnchor.constraint(equalToConstant: 24),
      leading.heightAnchor.constraint(equalToConstant: 24),
    ])

    titleLabel.font = .systemFont(ofSize: 15.5, weight: .regular)
    titleLabel.textColor = .label
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)

    let stack = UIStackView(arrangedSubviews: [leading, titleLabel, markerLabel, mutedView, badgeView])
    stack.axis = .horizontal
    stack.alignment = .center
    stack.spacing = 11
    stack.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(stack)
    rowLeading = stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16)
    rowTrailing = stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16)
    NSLayoutConstraint.activate([
      rowLeading,
      rowTrailing,
      stack.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
    ])
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func configure(_ row: ChatListRow, copy: ChatListCopy, framed: Bool, frameInset: CGFloat = 0) {
    rowHeight.constant = framed ? 40 : 44
    // Framed lists span the sidebar width edge-to-edge so the scrollbar hugs
    // the divider; `frameInset` carries `--sidebar-inset` (12px open Duo, 6px
    // iPad) and content steps in another 8pt to match web's `px-2`.
    let inset: CGFloat = framed ? frameInset + 8 : 16
    let pillInset: CGFloat = framed ? frameInset : 8
    rowLeading.constant = inset
    rowTrailing.constant = -inset
    pillLeading.constant = pillInset
    pillTrailing.constant = -pillInset
    highlightView.setFramed(framed, inset: frameInset)
    selectionPill.isHidden = !row.isSelectedRow
    accessibilityTraits = row.isSelectedRow ? [.button, .selected] : .button

    if let glyph = row.glyph {
      glyphView.image = BarGlyphs.image(glyph, size: 17)
      glyphView.isHidden = false
      avatarView.isHidden = true
    } else if let avatar = row.avatar {
      avatarView.configure(avatar)
      avatarView.isHidden = false
      glyphView.isHidden = true
    }
    // Unread and muted signal through their trailing markers only; row weight and
    // color stay constant so every channel reads at the same calm register.
    titleLabel.text = row.title
    markerLabel.text = row.marker
    markerLabel.isHidden = row.marker == nil
    mutedView.isHidden = !row.muted
    badgeView.configure(row.badge, label: copy.unread)
    accessibilityLabel = [
      row.title, row.marker, row.muted ? copy.muted : nil, badgeView.accessibilityLabel,
    ]
      .compactMap { $0 }
      .joined(separator: ", ")
  }
}

/// A Recent row: a picture, the name with its project, star and time, and the
/// latest line with what it signals.
final class ChatListRecentCell: UICollectionViewListCell {
  static let reuseId = "ChatListRecentCell"

  private let highlightView = ChatListHighlightBackground()
  private let selectionPill = selectionPillView()
  private var rowHeight: NSLayoutConstraint!
  private var pillLeading: NSLayoutConstraint!
  private var pillTrailing: NSLayoutConstraint!
  private var rowLeading: NSLayoutConstraint!
  private var rowTrailing: NSLayoutConstraint!
  private let avatarView = SilverhandAvatarView(side: 48)
  private let titleLabel = UILabel()
  private let subtitleLabel = UILabel()
  private let timeLabel = UILabel()
  private let previewLabel = UILabel()
  private let mutedView = markImage("bell-off", size: 13, label: "")
  private let badgeView = ChatListBadgeView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    automaticallyUpdatesBackgroundConfiguration = false
    backgroundConfiguration = .clear()
    selectedBackgroundView = highlightView
    rowHeight = contentView.heightAnchor.constraint(equalToConstant: 72)
    rowHeight.priority = .defaultHigh
    rowHeight.isActive = true

    contentView.addSubview(selectionPill)
    pillLeading = selectionPill.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 8)
    pillTrailing = selectionPill.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -8)
    NSLayoutConstraint.activate([
      pillLeading,
      pillTrailing,
      selectionPill.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 2),
      selectionPill.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -2),
    ])

    titleLabel.font = .systemFont(ofSize: 16)
    titleLabel.textColor = .label
    titleLabel.setContentCompressionResistancePriority(.defaultHigh - 1, for: .horizontal)
    titleLabel.setContentHuggingPriority(.required, for: .horizontal)
    subtitleLabel.font = .systemFont(ofSize: 12)
    subtitleLabel.textColor = .secondaryLabel
    subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    subtitleLabel.setContentHuggingPriority(.required, for: .horizontal)
    timeLabel.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
    timeLabel.textColor = .secondaryLabel
    timeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    timeLabel.setContentHuggingPriority(.required, for: .horizontal)
    let spacer = UIView()
    spacer.setContentHuggingPriority(.init(1), for: .horizontal)
    spacer.setContentCompressionResistancePriority(.init(1), for: .horizontal)

    let line1 = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel, spacer, timeLabel])
    line1.axis = .horizontal
    line1.alignment = .firstBaseline
    line1.spacing = 6

    previewLabel.font = .systemFont(ofSize: 14)
    previewLabel.textColor = .secondaryLabel
    previewLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    previewLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let line2 = UIStackView(arrangedSubviews: [previewLabel, mutedView, badgeView])
    line2.axis = .horizontal
    line2.alignment = .center
    line2.spacing = 6

    let text = UIStackView(arrangedSubviews: [line1, line2])
    text.axis = .vertical
    text.spacing = 2

    let row = UIStackView(arrangedSubviews: [avatarView, text])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 12
    row.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(row)
    rowLeading = row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16)
    rowTrailing = row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16)
    NSLayoutConstraint.activate([
      rowLeading,
      rowTrailing,
      row.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
    ])
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  private var shown: (row: ChatListRow, copy: ChatListCopy, framed: Bool, frameInset: CGFloat)?

  func configure(_ row: ChatListRow, copy: ChatListCopy, framed: Bool, frameInset: CGFloat = 0) {
    shown = (row, copy, framed, frameInset)
    rowHeight.constant = framed ? 68 : 72
    let inset: CGFloat = framed ? frameInset + 8 : 16
    let pillInset: CGFloat = framed ? frameInset : 8
    rowLeading.constant = inset
    rowTrailing.constant = -inset
    pillLeading.constant = pillInset
    pillTrailing.constant = -pillInset
    highlightView.setFramed(framed, inset: frameInset)
    selectionPill.isHidden = !row.isSelectedRow
    accessibilityTraits = row.isSelectedRow ? [.button, .selected] : .button
    let unread = row.badge != nil
    if let avatar = row.avatar {
      avatarView.configure(avatar)
    }
    titleLabel.text = row.title
    titleLabel.font = .systemFont(ofSize: 16, weight: unread ? .semibold : .regular)
    subtitleLabel.text = row.subtitle
    subtitleLabel.isHidden = row.subtitle == nil
    timeLabel.attributedText = time(row.time ?? "", pinned: row.pinned)
    mutedView.isHidden = !row.muted
    badgeView.configure(row.badge, label: copy.unread)
    previewLabel.attributedText = preview(row.preview, unread: unread)

    accessibilityLabel = [
      row.title, row.subtitle, row.pinned ? copy.starred : nil, row.time,
      row.preview.map { [$0.thread ? copy.thread : nil, $0.sender, $0.text].compactMap { $0 }.joined(separator: " ") },
      row.muted ? copy.muted : nil, badgeView.accessibilityLabel,
    ]
    .compactMap { $0 }
    .joined(separator: ", ")
  }

  /// Starred rows lead the list out of time order; the star beside the time
  /// says why. It sits in the text so it keeps the text's baseline.
  private func time(_ time: String, pinned: Bool) -> NSAttributedString {
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular),
      .foregroundColor: UIColor.secondaryLabel,
    ]
    let result = NSMutableAttributedString()
    if pinned, let glyph = BarGlyphs.image("star-filled", size: 11) {
      let tint = UIColor.secondaryLabel.resolvedColor(with: traitCollection)
        .withAlphaComponent(0.6)
      let attachment = NSTextAttachment(image: glyph.withTintColor(tint, renderingMode: .alwaysOriginal))
      attachment.bounds = CGRect(x: 0, y: -1, width: 11, height: 11)
      result.append(NSAttributedString(attachment: attachment))
      result.append(NSAttributedString(string: " ", attributes: attributes))
    }
    result.append(NSAttributedString(string: time, attributes: attributes))
    return result
  }

  private func preview(_ preview: ChatListPreview?, unread: Bool) -> NSAttributedString {
    let color = (unread ? UIColor.label : .secondaryLabel).resolvedColor(with: traitCollection)
    let font = UIFont.systemFont(ofSize: 14)
    let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
    let result = NSMutableAttributedString()
    guard let preview else {
      return result
    }
    if preview.thread, let glyph = BarGlyphs.image("thread", size: 12) {
      let attachment = NSTextAttachment(
        image: glyph.withTintColor(color, renderingMode: .alwaysOriginal))
      attachment.bounds = CGRect(x: 0, y: -1, width: 12, height: 12)
      result.append(NSAttributedString(attachment: attachment))
      result.append(NSAttributedString(string: " ", attributes: attributes))
    }
    if let sender = preview.sender {
      result.append(NSAttributedString(string: "\(sender): ", attributes: attributes))
    }
    result.append(NSAttributedString(string: preview.text, attributes: attributes))
    return result
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    // The marks in the text are baked in a colour resolved for one appearance.
    if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle, let shown {
      configure(shown.row, copy: shown.copy, framed: shown.framed, frameInset: shown.frameInset)
    }
  }
}

/// Grey bars in a row's shape while the list loads.
final class ChatListSkeletonCell: UICollectionViewListCell {
  static let reuseId = "ChatListSkeletonCell"

  private let disc = UIView()
  private let bar = UIView()
  private let line = UIView()
  private var rowHeight: NSLayoutConstraint!
  private var discLeading: NSLayoutConstraint!
  private var discSize: NSLayoutConstraint!
  private var barWidth: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    automaticallyUpdatesBackgroundConfiguration = false
    backgroundConfiguration = .clear()
    rowHeight = contentView.heightAnchor.constraint(equalToConstant: 44)
    rowHeight.priority = .defaultHigh
    rowHeight.isActive = true
    for view in [disc, bar, line] {
      view.backgroundColor = .quaternarySystemFill
      view.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(view)
    }
    discLeading = disc.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16)
    discSize = disc.widthAnchor.constraint(equalToConstant: 24)
    barWidth = bar.widthAnchor.constraint(equalTo: contentView.widthAnchor, multiplier: 0.4)
    NSLayoutConstraint.activate([
      discLeading,
      disc.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
      discSize,
      disc.heightAnchor.constraint(equalTo: disc.widthAnchor),
      bar.leadingAnchor.constraint(equalTo: disc.trailingAnchor, constant: 12),
      bar.heightAnchor.constraint(equalToConstant: 12),
      barWidth,
      line.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
      line.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 10),
      line.heightAnchor.constraint(equalToConstant: 10),
      line.widthAnchor.constraint(equalTo: contentView.widthAnchor, multiplier: 0.55),
    ])
    isAccessibilityElement = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  private var barCenter: NSLayoutConstraint?

  func configure(
    recent: Bool, framed: Bool, frameInset: CGFloat = 0, index: Int, label: String
  ) {
    rowHeight.constant = recent ? (framed ? 68 : 72) : (framed ? 40 : 44)
    discLeading.constant = framed ? frameInset + 8 : 16
    discSize.constant = recent ? 48 : 24
    disc.layer.cornerRadius = discSize.constant / 2
    bar.layer.cornerRadius = 6
    line.layer.cornerRadius = 5
    line.isHidden = !recent
    barCenter?.isActive = false
    barCenter =
      recent
      ? bar.bottomAnchor.constraint(equalTo: contentView.centerYAnchor, constant: -4)
      : bar.centerYAnchor.constraint(equalTo: contentView.centerYAnchor)
    barCenter?.isActive = true
    // Varied widths read as text rather than a grid.
    barWidth.isActive = false
    barWidth = bar.widthAnchor.constraint(
      equalTo: contentView.widthAnchor, multiplier: [0.4, 0.28, 0.48, 0.34][index % 4])
    barWidth.isActive = true
    accessibilityLabel = index == 0 ? label : nil
    isAccessibilityElement = index == 0
  }
}

/// A line standing in for an empty section's rows.
final class ChatListNoteCell: UICollectionViewListCell {
  static let reuseId = "ChatListNoteCell"

  private let label = UILabel()
  private var rowHeight: NSLayoutConstraint!
  private var labelLeading: NSLayoutConstraint!
  private var labelTrailing: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    automaticallyUpdatesBackgroundConfiguration = false
    backgroundConfiguration = .clear()
    rowHeight = contentView.heightAnchor.constraint(equalToConstant: 44)
    rowHeight.priority = .defaultHigh
    rowHeight.isActive = true
    label.font = .systemFont(ofSize: 15)
    label.textColor = .secondaryLabel
    label.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(label)
    labelLeading = label.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16)
    labelTrailing = label.trailingAnchor.constraint(
      lessThanOrEqualTo: contentView.trailingAnchor, constant: -16)
    NSLayoutConstraint.activate([
      labelLeading,
      labelTrailing,
      label.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func configure(_ text: String, framed: Bool, frameInset: CGFloat = 0) {
    rowHeight.constant = framed ? 40 : 44
    let inset: CGFloat = framed ? frameInset + 8 : 16
    labelLeading.constant = inset
    labelTrailing.constant = -inset
    label.text = text
  }
}

/// A section's header: its name and what it signals while folded, the fold
/// chevron, and any entries it carries.
final class ChatListHeaderView: UICollectionReusableView, UIContextMenuInteractionDelegate {
  static let reuseId = "ChatListHeaderView"

  /// Tree headers label the rows below them, so they sit close to those rows and
  /// leave the gap above as the break between groups; consecutive folded sections
  /// stay compact instead of stacking full group gaps.
  static func height(recent: Bool, first: Bool, previousCollapsed: Bool) -> CGFloat {
    if recent {
      return 44
    }
    if first {
      return 42
    }
    return previousCollapsed ? 42 : 48
  }

  private let avatarView = SilverhandAvatarView(side: 20)
  private let titleLabel = UILabel()
  private let badgeView = ChatListBadgeView()
  private let activeDot = UIView()
  private let mutedView = markImage("bell-off", size: 13, label: "")
  private let actionsStack = UIStackView()
  private let chevronView = UIImageView()
  private let spacer = UIView()
  private let contentStack = UIStackView()
  private var onToggle: (() -> Void)?
  private var onMenu: ((@escaping ([UIMenuElement]) -> Void) -> DeferredContextMenuSession?)?
  private var headerMenuSession: DeferredContextMenuSession?
  private var collapsible = false
  private var isRecent = false
  private var isFramed = false
  private var frameInset: CGFloat = 0
  private var surfaceColor: UIColor = .systemBackground
  private var shownSectionId: String?
  private var contentLeading: NSLayoutConstraint!
  private var contentTrailing: NSLayoutConstraint!
  private var centered: NSLayoutConstraint!
  private var bottomAligned: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleLabel.setContentHuggingPriority(.required, for: .horizontal)
    spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    activeDot.backgroundColor = .systemGreen
    activeDot.layer.cornerRadius = 3.5
    activeDot.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      activeDot.widthAnchor.constraint(equalToConstant: 7),
      activeDot.heightAnchor.constraint(equalToConstant: 7),
    ])
    chevronView.tintColor = .tertiaryLabel
    chevronView.contentMode = .center
    chevronView.image = BarGlyphs.image("chevron-right", size: 13)
    chevronView.setContentHuggingPriority(.required, for: .horizontal)
    actionsStack.axis = .horizontal
    actionsStack.spacing = 4

    for view in [
      avatarView, titleLabel, spacer, badgeView, activeDot, mutedView, actionsStack, chevronView,
    ] as [UIView] {
      contentStack.addArrangedSubview(view)
    }
    contentStack.axis = .horizontal
    contentStack.alignment = .center
    contentStack.spacing = 8
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(contentStack)
    centered = contentStack.centerYAnchor.constraint(equalTo: centerYAnchor)
    bottomAligned = contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -9)
    contentLeading = contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16)
    contentTrailing = contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16)
    NSLayoutConstraint.activate([
      contentLeading,
      contentTrailing,
      contentStack.heightAnchor.constraint(greaterThanOrEqualToConstant: 24),
    ])

    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    addInteraction(UIContextMenuInteraction(delegate: self))
    isAccessibilityElement = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func configure(
    _ header: ChatListHeader, sectionId: String, copy: ChatListCopy, recent: Bool,
    framed: Bool, frameInset: CGFloat = 0, surfaceColor: UIColor,
    onToggle: @escaping () -> Void, onAction: @escaping (String) -> Void,
    onMenu: ((@escaping ([UIMenuElement]) -> Void) -> DeferredContextMenuSession?)? = nil
  ) {
    let inset: CGFloat = framed ? frameInset + 8 : 16
    contentLeading.constant = inset
    contentTrailing.constant = -inset
    self.onToggle = onToggle
    self.onMenu = onMenu
    self.isRecent = recent
    self.isFramed = framed
    self.frameInset = frameInset
    self.surfaceColor = surfaceColor
    collapsible = header.collapsible
    backgroundColor = recent ? surfaceColor : .clear

    // Tree headers step back so the rows lead; Recent's header names the focused
    // project and stays at row weight.
    if recent {
      titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
      titleLabel.textColor = .label
    } else {
      titleLabel.font = .systemFont(ofSize: 13, weight: .medium)
      titleLabel.textColor = .secondaryLabel
    }
    centered.isActive = recent
    bottomAligned.isActive = !recent

    if let avatar = header.avatar {
      avatarView.configure(avatar)
      avatarView.isHidden = false
    } else {
      avatarView.isHidden = true
    }
    titleLabel.text = header.title
    badgeView.configure(
      header.unread.map { ChatListBadge(tier: "loud", count: $0) }, label: copy.unread)
    activeDot.isHidden = !header.active
    mutedView.isHidden = !header.muted
    chevronView.isHidden = !header.collapsible
    let turn = header.expanded ? CGAffineTransform(rotationAngle: .pi / 2) : .identity
    if shownSectionId == sectionId, chevronView.transform != turn {
      UIView.animate(withDuration: 0.2) {
        self.chevronView.transform = turn
      }
    } else {
      chevronView.transform = turn
    }
    shownSectionId = sectionId

    for view in actionsStack.arrangedSubviews {
      view.removeFromSuperview()
    }
    for action in header.actions {
      let button = UIButton(type: .system)
      button.setImage(BarGlyphs.image(action.icon, size: 18), for: .normal)
      button.tintColor = .secondaryLabel
      button.accessibilityLabel = action.label
      button.addAction(UIAction { _ in onAction(action.id) }, for: .primaryActionTriggered)
      button.translatesAutoresizingMaskIntoConstraints = false
      NSLayoutConstraint.activate([
        button.widthAnchor.constraint(equalToConstant: 32),
        button.heightAnchor.constraint(equalToConstant: 32),
      ])
      actionsStack.addArrangedSubview(button)
    }
    actionsStack.isHidden = header.actions.isEmpty
    // The entries stay reachable on their own; the header reads as one element
    // only when it has none.
    isAccessibilityElement = header.actions.isEmpty
    accessibilityLabel = [header.title, header.muted ? copy.muted : nil, badgeView.accessibilityLabel]
      .compactMap { $0 }
      .joined(separator: ", ")
    accessibilityTraits = header.collapsible ? [.header, .button] : .header
  }

  @objc private func tapped() {
    if collapsible {
      onToggle?()
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard let onMenu else {
      return nil
    }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      let element = UIDeferredMenuElement.uncached { completion in
        guard let self else {
          completion([])
          return
        }
        self.headerMenuSession = onMenu(completion)
      }
      return UIMenu(children: [element])
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration
  ) -> UITargetedPreview? {
    headerMenuPreview()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration
  ) -> UITargetedPreview? {
    headerMenuPreview()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willEndFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    let session = headerMenuSession
    headerMenuSession = nil
    let done = {
      DispatchQueue.main.async {
        session?.finish(nil)
        SilverhandContextMenu.clearDeferred(session)
      }
    }
    if let animator {
      animator.addCompletion(done)
    } else {
      done()
    }
  }

  private func headerMenuPreview() -> UITargetedPreview {
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = surfaceColor
    let pillInset: CGFloat = isFramed ? frameInset : 8
    let targetHeight: CGFloat = isRecent ? bounds.height : min(bounds.height, 42)
    let originY = min(
      max(0, contentStack.frame.midY - targetHeight / 2),
      max(0, bounds.height - targetHeight)
    )
    let box = CGRect(
      x: pillInset,
      y: originY,
      width: max(0, bounds.width - pillInset * 2),
      height: targetHeight
    )
    parameters.visiblePath = UIBezierPath(
      roundedRect: box,
      cornerRadius: isFramed ? 10 : 14
    )
    return UITargetedPreview(view: self, parameters: parameters)
  }
}

/// The project filter: one chip per project, above the rows, with an optional
/// trailing overflow menu (Saved / Archived on iPad Recent).
final class ChatListFiltersView: UIView {
  static let height: CGFloat = 52
  /// Aligns chips vertically with the 48px conversation header on open Duo.
  static let framedHeight: CGFloat = 48

  private let scrollView = UIScrollView()
  private let stack = UIStackView()
  private let menuButton = UIButton(type: .system)
  private var stackLeading: NSLayoutConstraint!
  private var stackTrailing: NSLayoutConstraint!
  private var menuTrailing: NSLayoutConstraint!
  private var scrollTrailingToEdge: NSLayoutConstraint!
  private var scrollTrailingToMenu: NSLayoutConstraint!
  private var filters: [ChatListFilter] = []
  private var filterMenu: ChatListFilterMenu?
  private var framed = false
  private var frameInset: CGFloat = 0
  var suppressWindowGlassRebuild = false
  var onSelect: ((String?) -> Void)?
  var onSelectMenuItem: ((String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    scrollView.showsHorizontalScrollIndicator = false
    scrollView.alwaysBounceHorizontal = true
    scrollView.clipsToBounds = false
    scrollView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(scrollView)
    stack.axis = .horizontal
    stack.spacing = 8
    stack.translatesAutoresizingMaskIntoConstraints = false
    scrollView.addSubview(stack)
    stackLeading = stack.leadingAnchor.constraint(
      equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: 16)
    stackTrailing = stack.trailingAnchor.constraint(
      equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -16)

    var menuConfig = UIButton.Configuration.plain()
    menuConfig.image = BarGlyphs.image("more", size: 16)
    menuConfig.baseForegroundColor = .secondaryLabel
    menuConfig.cornerStyle = .capsule
    menuButton.configuration = menuConfig
    menuButton.showsMenuAsPrimaryAction = true
    menuButton.addAction(
      UIAction { [weak self] _ in
        guard let self, let items = self.filterMenu?.items, items.count == 1 else {
          return
        }
        self.onSelectMenuItem?(items[0].id)
      }, for: .primaryActionTriggered)
    menuButton.isHidden = true
    menuButton.translatesAutoresizingMaskIntoConstraints = false
    addSubview(menuButton)

    scrollTrailingToEdge = scrollView.trailingAnchor.constraint(equalTo: trailingAnchor)
    scrollTrailingToMenu = scrollView.trailingAnchor.constraint(
      equalTo: menuButton.leadingAnchor, constant: -4)
    menuTrailing = menuButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4)

    NSLayoutConstraint.activate([
      scrollView.topAnchor.constraint(equalTo: topAnchor),
      scrollView.bottomAnchor.constraint(equalTo: bottomAnchor),
      scrollView.leadingAnchor.constraint(equalTo: leadingAnchor),
      scrollTrailingToEdge,
      menuTrailing,
      menuButton.centerYAnchor.constraint(equalTo: centerYAnchor),
      menuButton.widthAnchor.constraint(equalToConstant: 32),
      menuButton.heightAnchor.constraint(equalToConstant: 32),
      stackLeading,
      stackTrailing,
      stack.centerYAnchor.constraint(equalTo: scrollView.frameLayoutGuide.centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if !suppressWindowGlassRebuild && window != nil && !isHidden && (!filters.isEmpty || filterMenu != nil) {
      rebuildGlass()
    }
  }

  /// Glass buttons painted while hidden or off-window can freeze flat; rebuild
  /// them when re-entering view.
  func rebuildGlass() {
    guard !filters.isEmpty || filterMenu != nil else {
      return
    }
    configure(filters, menu: filterMenu, framed: framed, inset: frameInset, force: true)
  }

  func configure(
    _ next: [ChatListFilter],
    menu nextMenu: ChatListFilterMenu? = nil,
    framed: Bool = false,
    inset frameInset: CGFloat = 0,
    force: Bool = false
  ) {
    let inset: CGFloat = framed ? frameInset + 4 : 16
    let hasMenu = nextMenu != nil
    // Clip horizontally when framed or beside a trailing action button so
    // scrolled filter pills never bleed over the action button or card edge.
    scrollView.clipsToBounds = framed || hasMenu
    stackLeading.constant = inset
    stackTrailing.constant = hasMenu ? -4 : -inset
    menuTrailing.constant = -(frameInset + 4)
    self.frameInset = frameInset

    menuButton.isHidden = !hasMenu
    scrollTrailingToEdge.isActive = !hasMenu
    scrollTrailingToMenu.isActive = hasMenu
    if let nextMenu {
      var config = menuButton.configuration ?? .plain()
      config.baseForegroundColor = nextMenu.active ? .label : .secondaryLabel
      config.background.backgroundColor = nextMenu.active ? .secondarySystemFill : .clear
      config.background.cornerRadius = 8
      if nextMenu.items.count == 1, let single = nextMenu.items.first {
        config.image = BarGlyphs.image(single.icon, size: 16)
        menuButton.configuration = config
        menuButton.accessibilityLabel = single.label
        menuButton.showsMenuAsPrimaryAction = false
        menuButton.menu = nil
      } else {
        config.image = BarGlyphs.image("more", size: 16)
        menuButton.configuration = config
        menuButton.accessibilityLabel = nextMenu.label
        menuButton.showsMenuAsPrimaryAction = true
        menuButton.menu = UIMenu(
          children: nextMenu.items.map { item in
            UIAction(
              title: item.label,
              subtitle: item.count,
              image: BarGlyphs.image(item.icon, size: 16),
              state: item.selected ? .on : .off
            ) { [weak self] _ in
              self?.onSelectMenuItem?(item.id)
            }
          })
      }
    } else {
      menuButton.showsMenuAsPrimaryAction = false
      menuButton.menu = nil
    }
    filterMenu = nextMenu

    guard force || next != filters || self.framed != framed else {
      return
    }
    self.framed = framed
    filters = next
    for view in stack.arrangedSubviews {
      view.removeFromSuperview()
    }
    for filter in next {
      var configuration: UIButton.Configuration
      if !filter.selected, #available(iOS 26.0, *) {
        configuration = .glass()
      } else {
        configuration = filter.selected ? .filled() : .gray()
      }
      configuration.title = filter.label
      configuration.cornerStyle = .capsule
      configuration.contentInsets = .init(top: 8, leading: 14, bottom: 8, trailing: 14)
      configuration.baseForegroundColor = filter.selected ? .systemBackground : .label
      if filter.selected {
        configuration.baseBackgroundColor = .label
      }
      configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
        var attributes = $0
        attributes.font = .systemFont(ofSize: 14, weight: filter.selected ? .semibold : .regular)
        return attributes
      }
      let button = UIButton(configuration: configuration)
      button.setContentHuggingPriority(.required, for: .horizontal)
      button.setContentCompressionResistancePriority(.required, for: .horizontal)
      button.isSelected = filter.selected
      button.accessibilityTraits = filter.selected ? [.button, .selected] : .button
      button.addAction(
        UIAction { [weak self] _ in
          self?.onSelect?(filter.id)
        }, for: .primaryActionTriggered)
      stack.addArrangedSubview(button)
    }
    layoutIfNeeded()
    if let selected = stack.arrangedSubviews.first(where: { ($0 as? UIButton)?.isSelected == true }) {
      scrollView.scrollRectToVisible(selected.frame.insetBy(dx: -16, dy: 0), animated: false)
    }
  }
}

/// Top header bar pinned above a docked wide sidebar (title + trailing icon
/// actions, matching Desktop and Duo Members/Computers `<Sidebar>`).
@MainActor
final class ChatListSidebarHeaderView: UIView {
  /// Matches `<Sidebar>` `h-10` (40pt) header row and `py-1.5` (6pt) top inset inside cards.
  static let height: CGFloat = 40
  static let framedTopInset: CGFloat = 6

  private final class ActionButton: UIButton {
    private var isActiveState = false

    func applyActive(_ active: Bool) {
      isActiveState = active
      updateAppearance()
    }

    override var isHighlighted: Bool {
      didSet { updateAppearance() }
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
      bounds.insetBy(dx: -8, dy: -8).contains(point)
    }

    private func updateAppearance() {
      tintColor = isActiveState ? .label : .secondaryLabel
      if isActiveState {
        backgroundColor = UIColor.label.withAlphaComponent(isHighlighted ? 0.16 : 0.10)
      } else {
        backgroundColor = isHighlighted ? UIColor.label.withAlphaComponent(0.08) : .clear
      }
    }
  }

  private let titleLabel = UILabel()
  private let actionsStack = UIStackView()
  private let rowStack = UIStackView()
  private var leadingConstraint: NSLayoutConstraint!
  private var trailingConstraint: NSLayoutConstraint!
  private var header: ChatListSidebarHeader?
  private var inset: CGFloat = -1
  var onTap: ((String) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear

    titleLabel.font = .systemFont(ofSize: 18, weight: .semibold)
    titleLabel.textColor = .label
    titleLabel.lineBreakMode = .byTruncatingTail
    titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
    titleLabel.accessibilityTraits = .header

    actionsStack.axis = .horizontal
    actionsStack.alignment = .center
    actionsStack.spacing = 4
    actionsStack.setContentCompressionResistancePriority(.required, for: .horizontal)
    actionsStack.setContentHuggingPriority(.required, for: .horizontal)

    rowStack.axis = .horizontal
    rowStack.alignment = .center
    rowStack.spacing = 4
    rowStack.translatesAutoresizingMaskIntoConstraints = false
    rowStack.addArrangedSubview(titleLabel)
    rowStack.addArrangedSubview(actionsStack)
    addSubview(rowStack)

    leadingConstraint = rowStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10)
    trailingConstraint = rowStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -2)
    NSLayoutConstraint.activate([
      leadingConstraint,
      trailingConstraint,
      rowStack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  func configure(_ next: ChatListSidebarHeader?, inset: CGFloat) {
    if abs(self.inset - inset) > 0.5 {
      self.inset = inset
      // Matches `<Sidebar>` `px-(--sidebar-inset)` + `pl-2.5 pr-0.5`.
      leadingConstraint.constant = inset + 10
      trailingConstraint.constant = -(inset + 2)
    }
    guard next != header else {
      return
    }
    header = next
    for view in actionsStack.arrangedSubviews {
      actionsStack.removeArrangedSubview(view)
      view.removeFromSuperview()
    }
    guard let next else {
      titleLabel.text = nil
      return
    }
    titleLabel.text = next.title
    for action in next.actions {
      let button = ActionButton(type: .system)
      button.translatesAutoresizingMaskIntoConstraints = false
      button.layer.cornerRadius = 8
      button.layer.cornerCurve = .continuous
      let iconSize: CGFloat = action.icon == "filter" ? 15 : 16
      button.setImage(BarGlyphs.image(action.icon, size: iconSize), for: .normal)
      button.applyActive(action.isActive)
      button.accessibilityLabel = action.label
      button.accessibilityTraits = action.isActive ? [.button, .selected] : .button
      button.addAction(
        UIAction { [weak self] _ in
          self?.onTap?(action.id)
        }, for: .primaryActionTriggered)
      NSLayoutConstraint.activate([
        button.widthAnchor.constraint(equalToConstant: 28),
        button.heightAnchor.constraint(equalToConstant: 28),
      ])
      actionsStack.addArrangedSubview(button)
    }
  }
}
