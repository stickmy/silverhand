import SwiftUI
import UIKit

/// Shared lifecycle presenter for Web-driven native SwiftUI sheets (`CreateSheet`,
/// `ProjectSettingsSheet`, `ModalSheet`, `FilterSheet`). Handles live in-place
/// updates, theme style inheritance, adaptive `.formSheet`/`.pageSheet` sizing,
/// dismissal locking (`isModalInPresentation`), and swipe-down `dismiss` events.
@MainActor
final class NativeSwiftUISheetPresenter<State, Model: AnyObject> {
  struct Configuration {
    let makeModel: (State, @escaping ([String: Any]) -> Void) -> Model
    let updateModel: (Model, State) -> Void
    let makeView: (Model, @escaping () -> Void) -> AnyView
    let isLocked: (State) -> Bool
    let regularSize: (State) -> CGSize?
    let compactDetents: [UISheetPresentationController.Detent]
    let detentsForState: ((State) -> [UISheetPresentationController.Detent])?

    init(
      makeModel: @escaping (State, @escaping ([String: Any]) -> Void) -> Model,
      updateModel: @escaping (Model, State) -> Void,
      makeView: @escaping (Model, @escaping () -> Void) -> AnyView,
      isLocked: @escaping (State) -> Bool,
      regularSize: @escaping (State) -> CGSize?,
      compactDetents: [UISheetPresentationController.Detent],
      detentsForState: ((State) -> [UISheetPresentationController.Detent])? = nil
    ) {
      self.makeModel = makeModel
      self.updateModel = updateModel
      self.makeView = makeView
      self.isLocked = isLocked
      self.regularSize = regularSize
      self.compactDetents = compactDetents
      self.detentsForState = detentsForState
    }
  }

  var onEvent: (([String: Any]) -> Void)?

  private let config: Configuration
  private var model: Model?
  private weak var controller: UIViewController?
  private var dismissal: Dismissal?

  init(configuration: Configuration) {
    self.config = configuration
  }

  func show(_ state: State, from host: UIViewController) -> Bool {
    if let model, let controller, controller.presentingViewController != nil {
      config.updateModel(model, state)
      controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
      controller.isModalInPresentation = config.isLocked(state)
      if let sheet = controller.sheetPresentationController {
        sheet.detents = config.detentsForState?(state) ?? config.compactDetents
      }
      return true
    }
    guard host.presentedViewController == nil else {
      return false
    }

    let model = config.makeModel(state) { [weak self] event in
      self?.onEvent?(event)
    }
    let controller = UIHostingController(rootView: AnyView(EmptyView()))
    controller.rootView = config.makeView(model) { [weak self, weak controller] in
      controller?.dismiss(animated: true) {
        self?.dismissed()
      }
    }
    let dismissal = Dismissal { [weak self] in
      self?.dismissed()
    }
    controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
    controller.isModalInPresentation = config.isLocked(state)
    let regular = host.traitCollection.horizontalSizeClass == .regular
    if regular, let regularSize = config.regularSize(state) {
      controller.modalPresentationStyle = .formSheet
      controller.preferredContentSize = regularSize
    } else {
      controller.modalPresentationStyle = .pageSheet
      if let sheet = controller.sheetPresentationController {
        sheet.detents = config.detentsForState?(state) ?? config.compactDetents
        sheet.prefersGrabberVisible = true
      }
    }
    controller.presentationController?.delegate = dismissal
    self.model = model
    self.controller = controller
    self.dismissal = dismissal
    host.present(controller, animated: true)
    return true
  }

  func hide() {
    guard let controller, controller.presentingViewController != nil else {
      model = nil
      dismissal = nil
      return
    }
    model = nil
    dismissal = nil
    controller.dismiss(animated: true)
  }

  private func dismissed() {
    guard model != nil else {
      return
    }
    model = nil
    controller = nil
    dismissal = nil
    onEvent?(["kind": "dismiss"])
  }

  private final class Dismissal: NSObject, UIAdaptivePresentationControllerDelegate {
    let onDismiss: () -> Void

    init(onDismiss: @escaping () -> Void) {
      self.onDismiss = onDismiss
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
      onDismiss()
    }
  }
}
