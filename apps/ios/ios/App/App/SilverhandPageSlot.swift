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

/// One page entry inside a Tab's `UINavigationController` stack.
///
/// Each pushed compact page gets its own `PageSlotController` so UIKit owns
/// full-page push, pop, interactive left-edge back, `UINavigationBar` item
/// morphing, and `hidesBottomBarWhenPushed` horizontal Tab Bar transitions.
/// Native `MessageStreamView`, `ComposerView`, and `PageAccessory` instances
/// belonging to `pageId` live directly inside `view`, while Web-rendered pages
/// retain a static `webSnapshotView` while buried underneath deeper slots.
@MainActor
final class PageSlotController: UIViewController {
  let pageId: String
  let pageBar: PageBar
  var showsTabBar = false
  var hasRecordedTabBarVisibility = false
  var hasSyncedPageBar = false
  var lastBoundWebScroller = false
  private(set) var webSnapshotView: UIView?
  private var snapshotCleanupItem: DispatchWorkItem?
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

  deinit {
    snapshotCleanupItem?.cancel()
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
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

  var hasPendingSnapshotHandoff: Bool {
    webSnapshotView != nil && snapshotCleanupItem != nil
  }

  func cancelSnapshotCleanup() {
    snapshotCleanupItem?.cancel()
    snapshotCleanupItem = nil
    if let webSnapshotView {
      webSnapshotView.layer.removeAllAnimations()
      webSnapshotView.alpha = 1
    }
  }

  func captureWebSnapshot(from webContainerView: UIView) {
    snapshotCleanupItem?.cancel()
    snapshotCleanupItem = nil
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

  func clearWebSnapshot(
    afterDelay delay: TimeInterval = 0,
    fadeDuration: TimeInterval = 0
  ) {
    snapshotCleanupItem?.cancel()
    snapshotCleanupItem = nil
    guard let currentSnapshot = webSnapshotView else {
      return
    }
    let finishRemoval = { [weak self, weak currentSnapshot] in
      guard let currentSnapshot else {
        return
      }
      if fadeDuration <= 0 {
        currentSnapshot.removeFromSuperview()
        if self?.webSnapshotView === currentSnapshot {
          self?.webSnapshotView = nil
        }
        return
      }
      UIView.animate(
        withDuration: fadeDuration,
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
    if delay <= 0 {
      finishRemoval()
      return
    }
    let item = DispatchWorkItem { [weak self] in
      guard let self else {
        return
      }
      self.snapshotCleanupItem = nil
      finishRemoval()
    }
    snapshotCleanupItem = item
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
  }
}
