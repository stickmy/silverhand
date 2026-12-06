import UIKit

enum PageSlotKey {
  static func pageId(from overlayKey: String) -> String? {
    guard let range = overlayKey.range(of: "::") else {
      return nil
    }
    let prefix = String(overlayKey[..<range.lowerBound])
    if prefix.isEmpty {
      return nil
    }
    return prefix
  }
}

/// A native view that draws its page in the web page's place (the message
/// stream, the Chats list): it fills the slot and scrolls in `scrollView`.
@MainActor
protocol NativeSlotSurface: UIView {
  var fillsSlot: Bool { get }
  var scrollView: UIScrollView { get }
  /// Whether its scrolling drives the top bar. A Tab root's large title stays
  /// put while its list scrolls; only the tab bar follows.
  var drivesTopBar: Bool { get }
}

extension MessageStreamView: NativeSlotSurface {
  var fillsSlot: Bool { layoutFrame == nil && streamVisible }
  var scrollView: UIScrollView { collectionView }
  var drivesTopBar: Bool { true }
}

extension ChatListView: NativeSlotSurface {
  var fillsSlot: Bool { layoutFrame == nil && listVisible }
  var scrollView: UIScrollView { collectionView }
  var drivesTopBar: Bool { false }
}

/// One page slot inside native iOS's authoritative `UINavigationController` stack (Option C).
///
/// Each pushed page gets its own `PageSlotController` hosting any native overlays
/// (`MessageStreamView`, `ComposerView`, `SelectionBarView`, `PageAccessory`) scoped to
/// `pageId`. Web-rendered pages hold a static `webSnapshotView` while buried underneath
/// deeper slots, cleared causally when Web confirms `didCommitPage`.
@MainActor
final class PageSlotController: UIViewController {
  let pageId: String
  let pageBar: PageBar
  var showsTabBar = false
  var hasRecordedTabBarVisibility = false
  var hasSyncedPageBar = false
  var lastBoundWebScroller = false
  var surfaceBackgroundColor: UIColor = .systemBackground {
    didSet {
      if isViewLoaded {
        view.backgroundColor = surfaceBackgroundColor
      }
    }
  }
  private(set) var webSnapshotView: UIView?
  var onDidLayout: ((PageSlotController) -> Void)?

  init(pageId: String) {
    self.pageId = pageId
    let scopedKey = pageId.isEmpty ? nil : pageId
    self.pageBar = PageBar(pageKey: scopedKey)
    super.init(nibName: nil, bundle: nil)
    navigationItem.backButtonDisplayMode = .minimal
    navigationItem.largeTitleDisplayMode = .never
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = surfaceBackgroundColor
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    onDidLayout?(self)
  }

  func activePageBar(fallback: PageBar) -> PageBar {
    if pageId.isEmpty && pageBar.state == nil {
      return fallback
    }
    return pageBar
  }

  func effectiveBarState(fallback: PageBarState?) -> PageBarState? {
    if pageId.isEmpty && pageBar.state == nil {
      return fallback
    }
    return pageBar.state
  }

  func activeAccessoryHeight(fallback: PageBar) -> CGFloat {
    let bar = activePageBar(fallback: fallback)
    guard bar.state != nil else {
      return 0
    }
    guard bar.accessory.superview === view, !bar.accessory.isHidden else {
      return 0
    }
    return bar.accessory.height
  }

  func captureWebSnapshot(from webContainerView: UIView) {
    guard webContainerView.window != nil,
      webContainerView.bounds.width > 0,
      webContainerView.bounds.height > 0
    else {
      return
    }
    let captured =
      webContainerView.snapshotView(afterScreenUpdates: false)
      ?? webContainerView.snapshotView(afterScreenUpdates: true)
    guard let snapshot = captured else {
      return
    }
    webSnapshotView?.removeFromSuperview()
    snapshot.frame = view.bounds
    snapshot.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    snapshot.isUserInteractionEnabled = false
    if webContainerView.superview === view {
      view.insertSubview(snapshot, aboveSubview: webContainerView)
    } else {
      view.insertSubview(snapshot, at: 0)
    }
    webSnapshotView = snapshot
  }

  func clearWebSnapshot(animated: Bool = false) {
    guard let currentSnapshot = webSnapshotView else {
      return
    }
    if !animated {
      currentSnapshot.removeFromSuperview()
      if webSnapshotView === currentSnapshot {
        webSnapshotView = nil
      }
      return
    }
    UIView.animate(
      withDuration: 0.10,
      delay: 0,
      options: [.beginFromCurrentState, .curveEaseOut, .allowUserInteraction]
    ) {
      currentSnapshot.alpha = 0
    } completion: { [weak self] _ in
      currentSnapshot.removeFromSuperview()
      if self?.webSnapshotView === currentSnapshot {
        self?.webSnapshotView = nil
      }
    }
  }
}
