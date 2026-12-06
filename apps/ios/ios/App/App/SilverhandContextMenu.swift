import Capacitor
import UIKit

struct ContextMenuItem {
  let id: String
  let label: String
  let icon: String
  var checked = false
  var disabled = false
  var destructive = false
  /// Opens these groups as a submenu instead of being chosen itself.
  var children: [[ContextMenuItem]]? = nil

  static func sections(_ value: Any?) -> [[ContextMenuItem]] {
    (value as? JSArray ?? []).map { section in
      (section as? JSArray ?? []).compactMap { value in
        guard let item = value as? JSObject, let id = item["id"] as? String else { return nil }
        return ContextMenuItem(
          id: id,
          label: item["label"] as? String ?? "",
          icon: item["icon"] as? String ?? "",
          checked: item["checked"] as? Bool ?? false,
          disabled: item["disabled"] as? Bool ?? false,
          destructive: item["destructive"] as? Bool ?? false,
          children: item["children"].map { sections($0) })
      }
    }
  }
}

struct ContextMenuRequest {
  let point: CGPoint
  let reactions: [(emoji: String, label: String)]
  let sections: [[ContextMenuItem]]
}

enum ContextMenuChoice {
  case item(String)
  case react(String)
}

/// Bridges a native `UIContextMenuInteraction` / `UICollectionView` context menu's
/// `UIDeferredMenuElement` with web's asynchronous `contextMenu.show` call so native
/// lists get the system platter lift and Liquid Glass menu while web still owns items.
@MainActor
final class DeferredContextMenuSession {
  private var deliverElements: (([UIMenuElement]) -> Void)?
  private var replyToWeb: ((ContextMenuChoice?) -> Void)?
  private var finished = false

  init(deliver: @escaping ([UIMenuElement]) -> Void) {
    self.deliverElements = deliver
  }

  func populate(
    _ request: ContextMenuRequest,
    completion: @escaping (ContextMenuChoice?) -> Void
  ) {
    guard !finished, let deliver = deliverElements else {
      completion(nil)
      return
    }
    deliverElements = nil
    replyToWeb = completion
    if #available(iOS 17.4, *) {
      let elements = SilverhandContextMenu.groups(request.sections) { [weak self] choice in
        self?.finish(choice)
      }
      deliver(elements)
    } else {
      deliver([])
      finish(nil)
    }
  }

  func finish(_ choice: ContextMenuChoice?) {
    guard !finished else {
      return
    }
    finished = true
    if let deliver = deliverElements {
      deliverElements = nil
      deliver([])
    }
    if let reply = replyToWeb {
      replyToWeb = nil
      reply(choice)
    }
  }
}

/// The page's context menu as the system draws it: above the native composer
/// and bars, clear of the screen's edges and the keyboard. The page sends the
/// actions and strings; the choice goes back, or nil when dismissed.
@MainActor
enum SilverhandContextMenu {
  private static var showing: AnchorButton?
  private static var pendingDeferred: DeferredContextMenuSession?

  /// Where it is not, the page keeps its own menu.
  nonisolated static var isAvailable: Bool {
    if #available(iOS 17.4, *) { return true }
    return false
  }

  static func beginDeferred(deliver: @escaping ([UIMenuElement]) -> Void) -> DeferredContextMenuSession {
    pendingDeferred?.finish(nil)
    let session = DeferredContextMenuSession(deliver: deliver)
    pendingDeferred = session
    return session
  }

  static func clearDeferred(_ session: DeferredContextMenuSession? = nil) {
    if let session, pendingDeferred !== session {
      return
    }
    pendingDeferred?.finish(nil)
    pendingDeferred = nil
  }

  static func present(
    _ request: ContextMenuRequest, over web: UIView,
    completion: @escaping (ContextMenuChoice?) -> Void
  ) -> Bool {
    if let session = pendingDeferred {
      pendingDeferred = nil
      session.populate(request, completion: completion)
      return true
    }
    guard #available(iOS 17.4, *), let host = web.superview else { return false }
    showing?.finish(nil)

    // A system menu opens from a control; an invisible one stands at the press.
    let anchor = AnchorButton(frame: CGRect(origin: .zero, size: CGSize(width: 1, height: 1)))
    anchor.center = web.convert(request.point, to: host)
    anchor.isAccessibilityElement = false
    anchor.onFinish = { choice in
      anchor.removeFromSuperview()
      if showing === anchor { showing = nil }
      completion(choice)
    }
    anchor.menu = menu(for: request) { choice in anchor.finish(choice) }
    anchor.showsMenuAsPrimaryAction = true
    // Opened upward, the system would otherwise reverse it.
    anchor.preferredMenuElementOrder = .fixed
    host.addSubview(anchor)
    showing = anchor
    anchor.performPrimaryAction()
    return true
  }

  @available(iOS 17.4, *)
  private static func menu(
    for request: ContextMenuRequest, choose: @escaping (ContextMenuChoice) -> Void
  ) -> UIMenu {
    var children: [UIMenuElement] = []
    if !request.reactions.isEmpty {
      let row = UIMenu(
        options: .displayInline,
        children: request.reactions.map { reaction in
          let action = UIAction(title: reaction.emoji) { _ in choose(.react(reaction.emoji)) }
          action.accessibilityLabel = reaction.label
          return action
        })
      row.preferredElementSize = .small
      children.append(row)
    }
    children += groups(request.sections, choose: choose)
    return UIMenu(children: children)
  }

  @available(iOS 17.4, *)
  static func groups(
    _ sections: [[ContextMenuItem]], choose: @escaping (ContextMenuChoice) -> Void
  ) -> [UIMenuElement] {
    sections.filter { !$0.isEmpty }.map { section in
      UIMenu(
        options: .displayInline,
        children: section.map { item -> UIMenuElement in
          let image = BarGlyphs.image(item.icon, size: 18)
          if let children = item.children {
            return UIMenu(title: item.label, image: image, children: groups(children, choose: choose))
          }
          let action = UIAction(title: item.label, image: image) { _ in choose(.item(item.id)) }
          action.state = item.checked ? .on : .off
          if item.disabled {
            action.attributes.insert(.disabled)
          }
          if item.destructive {
            action.attributes.insert(.destructive)
          }
          return action
        })
    }
  }
}

/// Reports the choice once: an action's, or nil as the menu closes without one.
private final class AnchorButton: UIButton {
  var onFinish: ((ContextMenuChoice?) -> Void)?

  func finish(_ choice: ContextMenuChoice?) {
    guard let onFinish else { return }
    self.onFinish = nil
    onFinish(choice)
  }

  override func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    // A chosen action runs as the menu finishes closing; only then is
    // "nothing chosen" known.
    let dismissed = { [weak self] in DispatchQueue.main.async { self?.finish(nil) } }
    if let animator { animator.addCompletion(dismissed) } else { dismissed() }
  }
}
