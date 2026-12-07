import UIKit

/// Coordinates the wide-layout split divider between a docked `ChatListView`
/// and adjacent detail panes (`MessageStreamView` / `ComposerView` + Web stage).
@MainActor
final class SplitDividerCoordinator {
  private struct ActiveDrag {
    let list: ChatListView
    let dock: ChatListDock
    let startWidth: CGFloat
    let maxAllowed: CGFloat
    var hitBound: Int
    let streams: [MessageStreamView]
    let composers: [ComposerView]
    let headers: [ChannelHeaderView]
  }

  let divider = ChatListSplitDividerView()
  private var activeDrag: ActiveDrag?
  private let boundaryFeedback = UIImpactFeedbackGenerator(style: .light)

  var isDragging: Bool {
    activeDrag != nil
  }

  func sync(
    in slot: PageSlotController,
    chatLists: [String: ChatListView],
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    if let list = chatLists.values.first(where: { $0.superview === slot.view && $0.isDocked }),
      let dock = list.layoutDock
    {
      divider.install(in: slot.view, trailingOf: list, dock: dock)
      divider.isHidden = list.isHidden
    } else if divider.superview === slot.view {
      endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
      divider.remove()
    }
  }

  func syncVisibility(
    chatLists: [String: ChatListView],
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    if let list = chatLists.values.first(where: { $0.isDocked && $0.superview != nil }) {
      divider.isHidden = list.isHidden
      if list.isHidden && activeDrag != nil {
        endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
      }
    } else {
      divider.isHidden = true
    }
  }

  func cancelIfDragging(
    list: ChatListView,
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    if activeDrag?.list === list {
      endDrag(cancelled: true, publishReserved: publishReserved, onResize: nil)
    }
  }

  func remove() {
    divider.remove()
  }

  func beginDrag(
    chatLists: [String: ChatListView],
    messageStreams: [String: MessageStreamView],
    composers: [String: ComposerView],
    channelHeaders: [String: ChannelHeaderView]
  ) {
    guard activeDrag == nil,
      let list = chatLists.values.first(where: { $0.isDocked && !$0.isHidden }),
      let dock = list.layoutDock,
      let host = list.superview
    else {
      return
    }
    let startWidth = list.liveDockWidth
    let maxAllowed = list.maxAllowedDockWidth(for: dock, in: host)
    let listMaxX =
      list.frame.width > 0
      ? list.frame.maxX
      : (host.safeAreaInsets.left + CGFloat(dock.leading) + startWidth)
    let oldDetailLeading = listMaxX + CGFloat(dock.gap)

    var capturedStreams: [MessageStreamView] = []
    for stream in messageStreams.values
    where stream.superview === host && !stream.isHidden && stream.layoutFrame != nil {
      if let left = stream.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        stream.beginLeadingEdgeDrag()
        capturedStreams.append(stream)
      }
    }
    var capturedComposers: [ComposerView] = []
    for composer in composers.values
    where composer.superview === host && !composer.isHidden && composer.state?.frame != nil {
      if let left = composer.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        composer.beginLeadingEdgeDrag()
        capturedComposers.append(composer)
      }
    }
    var capturedHeaders: [ChannelHeaderView] = []
    for header in channelHeaders.values
    where header.superview === host && !header.isHidden {
      if let left = header.currentFrameLeft, abs(left - oldDetailLeading) <= 8 {
        header.beginLeadingEdgeDrag()
        capturedHeaders.append(header)
      }
    }
    boundaryFeedback.prepare()
    activeDrag = ActiveDrag(
      list: list,
      dock: dock,
      startWidth: startWidth,
      maxAllowed: maxAllowed,
      hitBound: 0,
      streams: capturedStreams,
      composers: capturedComposers,
      headers: capturedHeaders
    )
  }

  func updateDrag(
    translationX: CGFloat,
    publishReserved: (CGFloat, CGFloat) -> Void
  ) {
    guard var drag = activeDrag, let host = drag.list.superview else {
      return
    }
    let minW = CGFloat(drag.dock.minWidth)
    let raw = drag.startWidth + translationX
    let nextWidth = drag.list.setLiveDockWidth(raw)
    let boundState = raw <= minW ? -1 : (raw >= drag.maxAllowed ? 1 : 0)
    if boundState != 0 && boundState != drag.hitBound {
      boundaryFeedback.impactOccurred(intensity: 0.45)
    }
    drag.hitBound = boundState
    activeDrag = drag

    let delta = nextWidth - drag.startWidth
    for stream in drag.streams {
      stream.applyLeadingEdgeDrag(delta: delta)
    }
    for composer in drag.composers {
      composer.applyLeadingEdgeDrag(delta: delta)
    }
    for header in drag.headers {
      header.applyLeadingEdgeDrag(delta: delta)
    }
    host.layoutIfNeeded()
    publishReserved(nextWidth, CGFloat(drag.dock.gap))
  }

  func endDrag(
    cancelled: Bool,
    publishReserved: (CGFloat, CGFloat) -> Void,
    onResize: ((String, Int) -> Void)?
  ) {
    guard let drag = activeDrag else {
      return
    }
    activeDrag = nil
    let finalWidth: CGFloat
    if cancelled {
      finalWidth = drag.list.setLiveDockWidth(drag.startWidth)
      for stream in drag.streams {
        stream.applyLeadingEdgeDrag(delta: 0)
      }
      for composer in drag.composers {
        composer.applyLeadingEdgeDrag(delta: 0)
      }
      for header in drag.headers {
        header.applyLeadingEdgeDrag(delta: 0)
      }
      drag.list.superview?.layoutIfNeeded()
      publishReserved(finalWidth, CGFloat(drag.dock.gap))
    } else {
      finalWidth = drag.list.liveDockWidth
    }
    for stream in drag.streams {
      stream.endLeadingEdgeDrag()
    }
    for composer in drag.composers {
      composer.endLeadingEdgeDrag()
    }
    for header in drag.headers {
      header.endLeadingEdgeDrag()
    }
    if !cancelled {
      onResize?(drag.list.key, Int(round(finalWidth)))
    }
  }
}
