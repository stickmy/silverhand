import UIKit

enum NavigationTopology: Equatable {
  /// Compact horizontal iPhone / folded Duo: outer `UINavigationController` hosts
  /// `[tabController] + detailSlots`, while `childStack` holds `[rootSlot]`.
  case compactHorizontal
  /// Unfolded Duo compact with system vertical tab bar: outer stays `[tabController]`,
  /// while `childStack` hosts the full stack `[rootSlot, detail1, ...]`.
  case compactVerticalBar
  /// Regular width (iPad / unfolded Duo wide): outer stays `[tabController]`,
  /// while `childStack` hosts only `[activeSlot]`.
  case regular
}

/// Single snapshot capture/clear helper for shared `WKWebView` transitions.
///
/// Under Option C, Web never switches DOM before native processes a `push` or `pop`,
/// so snapshot capture is causally ordered and released by `didCommitPage(revision:pageId:)`
/// without wall-clock timers.
@MainActor
enum WebSnapshotHandoff {
  static func captureIfNeeded(
    outgoing slot: PageSlotController,
    contentHost: PageSlotController?,
    contentView: UIView,
    hasVisibleNativeStream: Bool,
    restack: (PageSlotController) -> Void
  ) {
    guard contentHost === slot, !hasVisibleNativeStream else {
      return
    }
    slot.captureWebSnapshot(from: contentView)
    restack(slot)
  }

  static func clear(slot: PageSlotController, animated: Bool) {
    slot.clearWebSnapshot(animated: animated)
  }
}

@MainActor
struct NavigationStackReconcilerContext {
  let outerStack: UINavigationController
  let tabController: UITabBarController
  let childStack: UINavigationController
  let contentHostSlot: () -> PageSlotController?
  let activeContentView: () -> UIView
  let hasVisibleNativeStream: (PageSlotController) -> Bool
  let slotContainerBounds: () -> CGRect
  let attachContent: (PageSlotController) -> Void
  let restackOverlays: (PageSlotController) -> Void
  let applyBarsForSlots: (PageSlotController, [PageSlotController]) -> Void
  let bindScrollForPushIncoming: (PageSlotController) -> Void
  let recordOutgoingPopWebScroller: () -> Void
  let clearOutgoingPopWebScroller: () -> Void
  let setReconciling: (Bool) -> Void
  let scheduleDeferredReconcile: (UIViewControllerTransitionCoordinator) -> Void
}

/// Single unified reconciler projecting `NativeNavigationModel`'s active Tab stack
/// onto UIKit across `.compactHorizontal`, `.compactVerticalBar`, and `.regular`.
@MainActor
enum NavigationStackReconciler {
  static func reconcile(
    topology: NavigationTopology,
    slots fullStackSlots: [PageSlotController],
    transition: NativeNavigationTransition,
    isSelectedTab: Bool,
    allowAnimation: Bool,
    context: NavigationStackReconcilerContext
  ) {
    guard let rootSlot = fullStackSlots.first, let topSlot = fullStackSlots.last else {
      return
    }

    // 1. Regular width: outer stays at `[tabController]`, child hosts `[topSlot]`.
    if topology == .regular {
      if isSelectedTab, let coordinator = context.outerStack.transitionCoordinator {
        context.scheduleDeferredReconcile(coordinator)
        return
      }
      collapseOuterIfNeeded(isSelectedTab: isSelectedTab, context: context)
      let currentChild = (context.childStack.viewControllers as? [PageSlotController]) ?? []
      if currentChild.count != 1 || currentChild.first !== topSlot {
        if let currentHost = context.contentHostSlot(),
          currentHost !== topSlot,
          fullStackSlots.contains(where: { $0 === currentHost })
        {
          WebSnapshotHandoff.captureIfNeeded(
            outgoing: currentHost,
            contentHost: currentHost,
            contentView: context.activeContentView(),
            hasVisibleNativeStream: context.hasVisibleNativeStream(currentHost),
            restack: context.restackOverlays
          )
        }
        UIView.performWithoutAnimation {
          context.childStack.setViewControllers([topSlot], animated: false)
        }
      }
      if isSelectedTab {
        WebSnapshotHandoff.clear(slot: topSlot, animated: false)
        context.attachContent(topSlot)
      }
      return
    }

    // 2. Determine which UINavigationController executes push/pop and its target controllers.
    let targetNav: UINavigationController
    let desiredControllers: [UIViewController]
    let detailSlots = Array(fullStackSlots.dropFirst())

    switch topology {
    case .compactVerticalBar:
      collapseOuterIfNeeded(isSelectedTab: isSelectedTab, context: context)
      targetNav = context.childStack
      desiredControllers = fullStackSlots

    case .compactHorizontal:
      let currentChild = (context.childStack.viewControllers as? [PageSlotController]) ?? []
      let childMatchesRoot = currentChild.count == 1 && currentChild.first === rootSlot
      if !isSelectedTab {
        if !childMatchesRoot {
          UIView.performWithoutAnimation {
            context.childStack.setViewControllers([rootSlot], animated: false)
          }
        }
        return
      }
      targetNav = context.outerStack
      desiredControllers = [context.tabController] + detailSlots

      if let coordinator = targetNav.transitionCoordinator,
        transition != .tabSwitch && transition != .reset
      {
        context.scheduleDeferredReconcile(coordinator)
        return
      }
      if !childMatchesRoot {
        if let currentHost = context.contentHostSlot(),
          currentHost !== topSlot,
          fullStackSlots.contains(where: { $0 === currentHost }),
          !detailSlots.contains(where: { $0 === currentHost })
        {
          WebSnapshotHandoff.captureIfNeeded(
            outgoing: currentHost,
            contentHost: currentHost,
            contentView: context.activeContentView(),
            hasVisibleNativeStream: context.hasVisibleNativeStream(currentHost),
            restack: context.restackOverlays
          )
        }
        UIView.performWithoutAnimation {
          context.childStack.setViewControllers([rootSlot], animated: false)
        }
      }

    case .regular:
      return
    }

    if topology == .compactVerticalBar, let coordinator = targetNav.transitionCoordinator,
      isSelectedTab
    {
      context.scheduleDeferredReconcile(coordinator)
      return
    }

    let currentControllers = targetNav.viewControllers
    let alreadyMatches =
      currentControllers.count == desiredControllers.count
      && zip(currentControllers, desiredControllers).allSatisfy { $0 === $1 }

    if alreadyMatches {
      if isSelectedTab {
        context.attachContent(topSlot)
      }
      return
    }

    let canAnimate =
      isSelectedTab
      && allowAnimation
      && targetNav.view.window != nil
      && UIView.areAnimationsEnabled
      && !UIAccessibility.isReduceMotionEnabled

    // 3. Single push (`[...prev] -> [...prev, incoming]`).
    let isSinglePush =
      transition == .push
      && desiredControllers.count == currentControllers.count + 1
      && zip(currentControllers, desiredControllers.dropLast()).allSatisfy { $0 === $1 }

    if canAnimate, isSinglePush {
      context.clearOutgoingPopWebScroller()
      let outgoing = (currentControllers.last as? PageSlotController) ?? rootSlot
      WebSnapshotHandoff.captureIfNeeded(
        outgoing: outgoing,
        contentHost: context.contentHostSlot(),
        contentView: context.activeContentView(),
        hasVisibleNativeStream: context.hasVisibleNativeStream(outgoing),
        restack: context.restackOverlays
      )
      WebSnapshotHandoff.clear(slot: topSlot, animated: false)
      let bounds = context.slotContainerBounds()
      if bounds.width > 0 && bounds.height > 0 {
        topSlot.view.frame = bounds
      }
      context.attachContent(topSlot)
      context.applyBarsForSlots(rootSlot, detailSlots)
      topSlot.view.layoutIfNeeded()
      context.bindScrollForPushIncoming(topSlot)

      context.setReconciling(true)
      targetNav.pushViewController(topSlot, animated: true)
      context.setReconciling(false)
      return
    }

    // 4. Programmatic pop to ancestor (`[...prefix, leaving] -> [...prefix]`).
    let isAncestorPop =
      transition == .pop
      && !desiredControllers.isEmpty
      && desiredControllers.count < currentControllers.count
      && zip(currentControllers.prefix(desiredControllers.count), desiredControllers)
        .allSatisfy { $0 === $1 }

    if canAnimate, isAncestorPop, let landingController = desiredControllers.last {
      context.recordOutgoingPopWebScroller()
      if let leaving = currentControllers.last as? PageSlotController {
        WebSnapshotHandoff.captureIfNeeded(
          outgoing: leaving,
          contentHost: context.contentHostSlot(),
          contentView: context.activeContentView(),
          hasVisibleNativeStream: context.hasVisibleNativeStream(leaving),
          restack: context.restackOverlays
        )
      }
      // Attach WebView behind `topSlot.webSnapshotView`; snapshot stays visible until
      // Web sends causal `didCommitPage(revision:pageId:)`.
      context.attachContent(topSlot)

      context.setReconciling(true)
      targetNav.popToViewController(landingController, animated: true)
      context.setReconciling(false)
      return
    }

    // 5. Non-animated projection (bootstrap, tab switch, replace, reset, fold/unfold).
    context.applyBarsForSlots(rootSlot, detailSlots)
    if let currentHost = context.contentHostSlot(),
      currentHost !== topSlot,
      fullStackSlots.contains(where: { $0 === currentHost })
    {
      WebSnapshotHandoff.captureIfNeeded(
        outgoing: currentHost,
        contentHost: currentHost,
        contentView: context.activeContentView(),
        hasVisibleNativeStream: context.hasVisibleNativeStream(currentHost),
        restack: context.restackOverlays
      )
    }
    if isSelectedTab {
      if transition != .tabSwitch || topSlot.webSnapshotView == nil {
        WebSnapshotHandoff.clear(slot: topSlot, animated: false)
      }
      context.attachContent(topSlot)
    }

    context.setReconciling(true)
    UIView.performWithoutAnimation {
      targetNav.setViewControllers(desiredControllers, animated: false)
    }
    context.setReconciling(false)
  }

  private static func collapseOuterIfNeeded(
    isSelectedTab: Bool,
    context: NavigationStackReconcilerContext
  ) {
    guard isSelectedTab, context.outerStack.viewControllers.count > 1 else {
      return
    }
    context.setReconciling(true)
    UIView.performWithoutAnimation {
      context.outerStack.setViewControllers([context.tabController], animated: false)
    }
    context.setReconciling(false)
  }
}
