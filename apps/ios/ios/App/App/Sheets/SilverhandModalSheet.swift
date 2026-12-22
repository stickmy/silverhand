import SwiftUI
import UIKit

// MARK: - Protocol State

struct CreateAgentSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let cancelLabel: String
  let submitLabel: String
  let submittingLabel: String
  let submitting: Bool
  let canSubmit: Bool
  let error: String?
  let computer: ComputerSection
  let nameField: NameField
  let sessionModel: SessionModelSection
  let runtime: RuntimeSection
  let model: ModelSection

  struct ComputerOption: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
    let available: Bool
    let unavailableLabel: String?
  }

  struct ComputerSection: Decodable, Equatable {
    let label: String
    let placeholder: String
    let emptyLabel: String
    let selectedId: String?
    let options: [ComputerOption]
  }

  struct NameHint: Decodable, Equatable {
    let text: String
    let tone: String
  }

  struct NameField: Decodable, Equatable {
    let label: String
    let placeholder: String
    let value: String
    let checking: Bool?
    let hint: NameHint?
  }

  struct SessionOption: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
  }

  struct SessionModelSection: Decodable, Equatable {
    let label: String
    let selected: String
    let description: String
    let options: [SessionOption]
  }

  struct RuntimeOption: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
    let disabled: Bool
    let disabledLabel: String?
  }

  struct RuntimeSection: Decodable, Equatable {
    let label: String
    let selected: String
    let detecting: Bool
    let detectingLabel: String
    let recheckLabel: String
    let canRecheck: Bool
    let hint: String?
    let options: [RuntimeOption]
  }

  struct ModelSuggestion: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
  }

  struct ModelSection: Decodable, Equatable {
    let label: String
    let placeholder: String
    let value: String
    let refreshLabel: String
    let refreshing: Bool
    let canRefresh: Bool
    let pickerTitle: String
    let searchPlaceholder: String
    let emptyLabel: String
    let suggestions: [ModelSuggestion]
  }
}

struct NewComputerSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let subtitle: String?
  let cancelLabel: String
  let phase: String
  let creatingLabel: String
  let errorMessage: String?
  let waiting: WaitingSection?
  let naming: NamingSection?

  struct WaitingSection: Decodable, Equatable {
    let commandLabel: String
    let command: String
    let maskedCommand: String
    let revealLabel: String
    let hideLabel: String
    let copyLabel: String
    let copiedLabel: String
    let revealOnceNotice: String
    let waitingLabel: String
  }

  struct NamingSection: Decodable, Equatable {
    let connectedText: String
    let nameLabel: String
    let namePlaceholder: String
    let name: String
    let nameError: String?
    let finalizeError: String?
    let finishLabel: String
  }
}

struct DeleteComputerSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let body: String
  let cancelLabel: String
  let mode: String
  let confirmLabel: String
  let confirmPendingLabel: String
  let confirmDestructive: Bool
  let confirmDisabled: Bool
  let busy: Bool
  let impact: ImpactSection?
  let error: String?

  struct ImpactAgent: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let initial: String
  }

  struct ImpactSection: Decodable, Equatable {
    let title: String
    let agents: [ImpactAgent]
  }
}

struct DeleteAccountSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let body: String
  let cancelLabel: String
  let submitLabel: String
  let submittingLabel: String
  let submitting: Bool
  let error: String?
  let blocked: BlockedSection?
  let form: FormSection?

  struct BlockerGroup: Decodable, Equatable {
    let label: String
    let items: [String]
  }

  struct BlockedSection: Decodable, Equatable {
    let resolveFirstLabel: String
    let groups: [BlockerGroup]
  }

  struct FormSection: Decodable, Equatable {
    let passwordLabel: String
    let handleLabel: String
    let expectedHandle: String
  }
}

struct JoinInviteSheetState: Decodable, Equatable {
  let kind: String
  let title: String
  let cancelLabel: String
  let phase: String
  let description: String?
  let inputPlaceholder: String?
  let inputValue: String
  let continueLabel: String
  let checkingLabel: String
  let preview: Preview?
  let serverSwitchWarning: String?
  let primaryLabel: String?
  let primaryPendingLabel: String?
  let submitting: Bool
  let error: String?

  struct Inviter: Decodable, Equatable {
    let label: String
    let initial: String
    let avatarUrl: String?
  }

  struct Preview: Decodable, Equatable {
    let scopeKind: String
    let badge: String
    let headline: String
    let isPrivate: Bool?
    let context: String?
    let inviter: Inviter?
  }
}

enum ModalSheetState: Decodable, Equatable {
  case createAgent(CreateAgentSheetState)
  case newComputer(NewComputerSheetState)
  case deleteComputer(DeleteComputerSheetState)
  case deleteAccount(DeleteAccountSheetState)
  case joinInvite(JoinInviteSheetState)

  private enum KindKey: String, CodingKey { case kind }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: KindKey.self)
    let kind = try container.decode(String.self, forKey: .kind)
    switch kind {
    case "create-agent":
      self = .createAgent(try CreateAgentSheetState(from: decoder))
    case "new-computer":
      self = .newComputer(try NewComputerSheetState(from: decoder))
    case "delete-computer":
      self = .deleteComputer(try DeleteComputerSheetState(from: decoder))
    case "delete-account":
      self = .deleteAccount(try DeleteAccountSheetState(from: decoder))
    case "join-invite":
      self = .joinInvite(try JoinInviteSheetState(from: decoder))
    default:
      throw DecodingError.dataCorruptedError(
        forKey: .kind,
        in: container,
        debugDescription: "Unknown modal sheet kind: \(kind)"
      )
    }
  }

  var kindTag: String {
    switch self {
    case .createAgent:
      return "create-agent"
    case .newComputer:
      return "new-computer"
    case .deleteComputer:
      return "delete-computer"
    case .deleteAccount:
      return "delete-account"
    case .joinInvite:
      return "join-invite"
    }
  }

  var isLocked: Bool {
    switch self {
    case .createAgent(let s):
      return s.submitting
    case .newComputer(let s):
      return s.phase == "committing"
    case .deleteComputer(let s):
      return s.busy
    case .deleteAccount(let s):
      return s.submitting
    case .joinInvite(let s):
      return s.submitting
    }
  }

  var preferredRegularSize: CGSize {
    switch self {
    case .createAgent:
      return CGSize(width: 520, height: 620)
    case .newComputer:
      return CGSize(width: 520, height: 480)
    case .deleteComputer:
      return CGSize(width: 460, height: 440)
    case .deleteAccount:
      return CGSize(width: 460, height: 460)
    case .joinInvite:
      return CGSize(width: 440, height: 400)
    }
  }

  var compactDetents: [UISheetPresentationController.Detent] {
    switch self {
    case .joinInvite:
      return [.medium(), .large()]
    case .createAgent, .newComputer, .deleteComputer, .deleteAccount:
      return [.large()]
    }
  }
}

// MARK: - Model & Presenter

@MainActor
final class ModalSheetModel: ObservableObject {
  @Published var state: ModalSheetState
  @Published var localAgentName = ""
  @Published var localAgentModel = ""
  @Published var localComputerName = ""
  @Published var localInviteInput = ""
  let send: ([String: Any]) -> Void

  init(state: ModalSheetState, send: @escaping ([String: Any]) -> Void) {
    self.state = state
    self.send = send
    syncLocals(from: state, resetAll: true, previous: nil)
  }

  func update(_ next: ModalSheetState) {
    let previous = state
    let kindChanged = previous.kindTag != next.kindTag
    state = next
    syncLocals(from: next, resetAll: kindChanged, previous: previous)
  }

  private func syncLocals(from next: ModalSheetState, resetAll: Bool, previous: ModalSheetState?) {
    switch next {
    case .createAgent(let s):
      if resetAll {
        localAgentName = s.nameField.value
        localAgentModel = s.model.value
      } else if case .createAgent(let prev) = previous, prev.runtime.selected != s.runtime.selected {
        // Mirror runtime-switch model reset from JS.
        localAgentModel = s.model.value
      }
    case .newComputer(let s):
      if resetAll {
        localComputerName = s.naming?.name ?? ""
      } else if case .newComputer(let prev) = previous, prev.phase != s.phase, s.phase == "naming" {
        localComputerName = s.naming?.name ?? localComputerName
      }
    case .joinInvite(let s):
      if resetAll {
        localInviteInput = s.inputValue
      } else if case .joinInvite(let prev) = previous, prev.phase != s.phase, s.phase == "input" {
        localInviteInput = s.inputValue
      }
    case .deleteComputer, .deleteAccount:
      break
    }
  }
}

/// Presents unified native SwiftUI modal sheets (Create Agent, New Computer,
/// Delete Computer, Delete Account) over the host view controller.
@MainActor
final class ModalSheetPresenter {
  var onEvent: (([String: Any]) -> Void)?
  private var activeSheetKind: String?

  private let presenter = NativeSwiftUISheetPresenter<ModalSheetState, ModalSheetModel>(
    configuration: .init(
      makeModel: { state, send in ModalSheetModel(state: state, send: send) },
      updateModel: { model, state in model.update(state) },
      makeView: { model, onCancel in
        AnyView(
          ModalSheetRootView(
            model: model,
            onCancel: {
              guard !model.state.isLocked else { return }
              onCancel()
            }
          )
        )
      },
      isLocked: { $0.isLocked },
      regularSize: { $0.preferredRegularSize },
      compactDetents: [.large()],
      detentsForState: { $0.compactDetents }
    )
  )

  init() {
    presenter.onEvent = { [weak self] payload in
      guard let self else { return }
      var enriched = payload
      if enriched["sheet"] == nil, let sheet = self.activeSheetKind {
        enriched["sheet"] = sheet
      }
      self.onEvent?(enriched)
    }
  }

  func show(_ state: ModalSheetState, from host: UIViewController) -> Bool {
    activeSheetKind = state.kindTag
    return presenter.show(state, from: host)
  }

  func hide() {
    presenter.hide()
  }
}

private struct ModalSheetRootView: View {
  @ObservedObject var model: ModalSheetModel
  let onCancel: () -> Void

  var body: some View {
    switch model.state {
    case .createAgent(let state):
      CreateAgentSheetView(model: model, state: state, onCancel: onCancel)
    case .newComputer(let state):
      NewComputerSheetView(model: model, state: state, onCancel: onCancel)
    case .deleteComputer(let state):
      DeleteComputerSheetView(model: model, state: state, onCancel: onCancel)
    case .deleteAccount(let state):
      DeleteAccountSheetView(model: model, state: state, onCancel: onCancel)
    case .joinInvite(let state):
      JoinInviteSheetView(model: model, state: state, onCancel: onCancel)
    }
  }
}
