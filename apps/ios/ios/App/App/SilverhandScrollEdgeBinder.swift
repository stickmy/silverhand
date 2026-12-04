import UIKit

/// Binds iOS 26/27 `UIScrollEdgeEffect`, large-title `UIScrollView` observation,
/// and `PageAccessory` scroll tracking causally (no retry timers).
@MainActor
final class SilverhandScrollEdgeBinder {
  private weak var outgoingPopWebScroller: UIScrollView?
  private var awaitingWebCommitRevision: Int?

  func recordOutgoingPopWebScroller(in root: UIScrollView?, awaitingRevision revision: Int) {
    outgoingPopWebScroller = root.flatMap(mainScroller(in:))
    awaitingWebCommitRevision = revision
  }

  func clearOutgoingPopGuard() {
    outgoingPopWebScroller = nil
    awaitingWebCommitRevision = nil
  }

  func markWebPageCommitted(revision: Int) {
    if let awaiting = awaitingWebCommitRevision, revision >= awaiting {
      outgoingPopWebScroller = nil
      awaitingWebCommitRevision = nil
    }
  }

  var isAwaitingWebCommit: Bool {
    awaitingWebCommitRevision != nil
  }

  func bind(
    for host: PageSlotController,
    tabController: UITabBarController,
    webRootScrollView: UIScrollView?,
    activeStream: MessageStreamView?,
    hasTitlebar: Bool,
    slotBarState: PageBarState?,
    isAtTabRoot: Bool,
    currentTabBarVisible: Bool,
    accessory: PageAccessory
  ) {
    guard #available(iOS 26.0, *) else {
      return
    }
    tabController.tabBarMinimizeBehavior = currentTabBarVisible ? .onScrollDown : .never

    // While waiting for Web to commit the landed page after a pop, keep existing
    // root scroll binding untouched so the outgoing page's WKChildScrollView never
    // triggers a transient large-title zoom flash.
    if activeStream == nil && awaitingWebCommitRevision != nil {
      return
    }

    let webScroller = webRootScrollView.flatMap(mainScroller(in:))
    if activeStream == nil {
      if let outgoing = outgoingPopWebScroller, webScroller === outgoing {
        return
      }
      outgoingPopWebScroller = nil
      if webScroller == nil && host.lastBoundWebScroller && host.webSnapshotView != nil {
        return
      }
      host.lastBoundWebScroller = webScroller != nil
    } else {
      outgoingPopWebScroller = nil
    }

    let scroller: UIScrollView? = activeStream?.collectionView ?? webScroller
    let hasPageBar = !hasTitlebar && slotBarState != nil
    let clearTopEdge =
      hasTitlebar
      || slotBarState.map { $0.backdrop || ($0.largeTitle && $0.back == nil) } ?? false

    if isAtTabRoot {
      // Clear child slot first so the hidden child UINavigationController never
      // steals the single UIScrollView observer from the outer UINavigationController.
      host.setContentScrollView(nil, for: .top)
      host.setContentScrollView(nil, for: .bottom)
      tabController.setContentScrollView(hasPageBar ? scroller : nil, for: .top)
      tabController.setContentScrollView(currentTabBarVisible ? scroller : nil, for: .bottom)
    } else {
      host.setContentScrollView(hasPageBar ? scroller : nil, for: .top)
      host.setContentScrollView(currentTabBarVisible ? scroller : nil, for: .bottom)
    }

    for targetView in [webRootScrollView, scroller].compactMap({ $0 }) {
      targetView.topEdgeEffect.isHidden = clearTopEdge
    }
    accessory.observe(hasPageBar ? scroller : nil)
  }

  func mainScroller(in root: UIScrollView) -> UIScrollView? {
    var best: UIScrollView?
    var bestArea: CGFloat = 0
    var stack: [UIView] = root.subviews
    while let next = stack.popLast() {
      guard !next.isHidden, next.alpha > 0.01 else {
        continue
      }
      stack.append(contentsOf: next.subviews)
      guard let scroller = next as? UIScrollView,
        scroller.window != nil,
        scroller.contentSize.height > scroller.bounds.height + 1
      else {
        continue
      }
      let area = scroller.bounds.width * scroller.bounds.height
      if area > bestArea {
        best = scroller
        bestArea = area
      }
    }
    return best
  }
}
