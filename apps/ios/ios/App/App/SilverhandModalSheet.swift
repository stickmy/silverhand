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

enum ModalSheetState: Decodable, Equatable {
  case createAgent(CreateAgentSheetState)
  case newComputer(NewComputerSheetState)
  case deleteComputer(DeleteComputerSheetState)
  case deleteAccount(DeleteAccountSheetState)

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
    case .createAgent: return "create-agent"
    case .newComputer: return "new-computer"
    case .deleteComputer: return "delete-computer"
    case .deleteAccount: return "delete-account"
    }
  }

  var isLocked: Bool {
    switch self {
    case .createAgent(let s): return s.submitting
    case .newComputer(let s): return s.phase == "committing"
    case .deleteComputer(let s): return s.busy
    case .deleteAccount(let s): return s.submitting
    }
  }

  var preferredRegularSize: CGSize {
    switch self {
    case .createAgent: return CGSize(width: 520, height: 620)
    case .newComputer: return CGSize(width: 520, height: 480)
    case .deleteComputer: return CGSize(width: 460, height: 440)
    case .deleteAccount: return CGSize(width: 460, height: 460)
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

  private var model: ModalSheetModel?
  private weak var controller: UIViewController?
  private var dismissal: Dismissal?

  func show(_ state: ModalSheetState, from host: UIViewController) -> Bool {
    if let model, let controller, controller.presentingViewController != nil {
      model.update(state)
      controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
      controller.isModalInPresentation = state.isLocked
      return true
    }
    guard host.presentedViewController == nil else {
      return false
    }

    let model = ModalSheetModel(state: state) { [weak self] event in
      self?.onEvent?(event)
    }
    let controller = UIHostingController(rootView: AnyView(EmptyView()))
    controller.rootView = AnyView(
      ModalSheetRootView(
        model: model,
        onCancel: { [weak self, weak controller] in
          guard self?.model?.state.isLocked != true else {
            return
          }
          controller?.dismiss(animated: true) {
            self?.dismissed()
          }
        }
      )
    )
    let dismissal = Dismissal { [weak self] in
      self?.dismissed()
    }
    controller.overrideUserInterfaceStyle = host.traitCollection.userInterfaceStyle
    controller.isModalInPresentation = state.isLocked
    let regular = host.traitCollection.horizontalSizeClass == .regular
    controller.modalPresentationStyle = regular ? .formSheet : .pageSheet
    if regular {
      controller.preferredContentSize = state.preferredRegularSize
    } else if let sheet = controller.sheetPresentationController {
      sheet.detents = [.large()]
      sheet.prefersGrabberVisible = true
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
    }
  }
}

// MARK: - 1. Create Agent Sheet

private struct CreateAgentSheetView: View {
  @ObservedObject var model: ModalSheetModel
  let state: CreateAgentSheetState
  let onCancel: () -> Void

  @FocusState private var nameFocused: Bool
  @State private var didInitialFocus = false

  private var canSubmitNow: Bool {
    !state.submitting
      && state.canSubmit
      && !model.localAgentName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationView {
      Form {
        computerSection
        nameSection
        sessionModelSection
        runtimeSection
        modelSection
        if let error = state.error, !error.isEmpty {
          Section {
            Text(error)
              .font(.footnote)
              .foregroundStyle(.red)
          }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(state.cancelLabel, action: onCancel)
            .disabled(state.submitting)
        }
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
        ToolbarItem(placement: .confirmationAction) {
          if state.submitting {
            ProgressView()
              .controlSize(.small)
              .accessibilityLabel(state.submittingLabel)
          } else {
            Button(action: submit) {
              Text(state.submitLabel).font(.body.weight(.semibold))
            }
            .disabled(!canSubmitNow)
          }
        }
      }
    }
    .navigationViewStyle(.stack)
    .onAppear {
      guard !didInitialFocus else {
        return
      }
      didInitialFocus = true
      if model.localAgentName.isEmpty {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
          nameFocused = true
        }
      }
    }
    .onChange(of: nameFocused) { focused in
      if !focused {
        model.send(["kind": "nameBlur"])
      }
    }
  }

  private var computerSection: some View {
    let selected = state.computer.options.first { $0.id == state.computer.selectedId }

    return Section(state.computer.label) {
      if state.computer.options.isEmpty {
        Text(state.computer.emptyLabel)
          .foregroundStyle(.secondary)
      } else {
        NavigationLink {
          CreateAgentComputerPickerView(model: model, section: state.computer)
        } label: {
          HStack(spacing: 10) {
            Image(systemName: "desktopcomputer")
              .foregroundStyle(.secondary)
            if let selected {
              Text(selected.label)
                .foregroundStyle(.primary)
                .lineLimit(1)
            } else {
              Text(state.computer.placeholder)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            }
          }
        }
        .disabled(state.submitting)
      }
    }
  }

  private var nameSection: some View {
    Section {
      HStack(spacing: 8) {
        TextField(state.nameField.placeholder, text: $model.localAgentName)
          .focused($nameFocused)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.done)
          .disabled(state.submitting)
          .onChange(of: model.localAgentName) { value in
            model.send(["kind": "nameChange", "value": value])
          }
          .onSubmit {
            if canSubmitNow {
              submit()
            }
          }
        if state.nameField.checking == true {
          ProgressView().controlSize(.small)
        }
      }
    } header: {
      Text(state.nameField.label)
    } footer: {
      if let hint = state.nameField.hint {
        Text(hint.text)
          .foregroundStyle(hint.tone == "error" ? .red : .secondary)
      }
    }
  }

  private var sessionModelSection: some View {
    Section {
      Picker(
        state.sessionModel.label,
        selection: Binding(
          get: { state.sessionModel.selected },
          set: { value in
            model.send(["kind": "sessionScopeChange", "scope": value])
          }
        )
      ) {
        ForEach(state.sessionModel.options) { opt in
          Text(opt.label).tag(opt.id)
        }
      }
      .pickerStyle(.segmented)
      .disabled(state.submitting)
    } header: {
      Text(state.sessionModel.label)
    } footer: {
      Text(state.sessionModel.description)
    }
  }

  private var runtimeSection: some View {
    Section {
      ForEach(state.runtime.options) { option in
        let isSelected = !option.disabled && option.id == state.runtime.selected
        Button {
          guard !option.disabled else {
            return
          }
          model.send(["kind": "runtimeChange", "id": option.id])
        } label: {
          HStack(spacing: 10) {
            Text(option.label)
              .foregroundColor(option.disabled ? Color(uiColor: .tertiaryLabel) : .primary)
            Spacer()
            if option.disabled, let disabledLabel = option.disabledLabel {
              Text(disabledLabel)
                .font(.caption)
                .foregroundStyle(.secondary)
            } else if isSelected {
              Image(systemName: "checkmark")
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(option.disabled || state.submitting)
      }
    } header: {
      HStack {
        Text(state.runtime.label)
        if state.runtime.detecting {
          Text(state.runtime.detectingLabel)
            .font(.caption)
            .textCase(nil)
            .foregroundStyle(.secondary)
        }
        Spacer()
        if state.runtime.canRecheck {
          Button {
            model.send(["kind": "recheckRuntime"])
          } label: {
            if state.runtime.detecting {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.caption)
            }
          }
          .accessibilityLabel(state.runtime.recheckLabel)
          .disabled(state.runtime.detecting || state.submitting)
        }
      }
    } footer: {
      if let hint = state.runtime.hint, !hint.isEmpty {
        Text(hint)
      }
    }
  }

  private var modelSection: some View {
    Section {
      TextField(state.model.placeholder, text: $model.localAgentModel)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .disabled(state.submitting)
        .onChange(of: model.localAgentModel) { value in
          model.send(["kind": "modelChange", "value": value])
        }

      if !state.model.suggestions.isEmpty {
        NavigationLink {
          CreateAgentModelPickerView(model: model, section: state.model)
        } label: {
          HStack {
            Text(state.model.pickerTitle)
              .foregroundStyle(.primary)
            Spacer()
            Text("\(state.model.suggestions.count)")
              .foregroundStyle(.secondary)
          }
        }
        .disabled(state.submitting)
      }
    } header: {
      HStack {
        Text(state.model.label)
        Spacer()
        if state.model.canRefresh {
          Button {
            model.send(["kind": "refreshModels"])
          } label: {
            if state.model.refreshing {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: "arrow.clockwise")
                .font(.caption)
            }
          }
          .accessibilityLabel(state.model.refreshLabel)
          .disabled(state.model.refreshing || state.submitting)
        }
      }
    }
  }

  private func submit() {
    nameFocused = false
    model.send([
      "kind": "submitAgent",
      "name": model.localAgentName,
      "model": model.localAgentModel,
    ])
  }
}

private struct CreateAgentComputerPickerView: View {
  @ObservedObject var model: ModalSheetModel
  let section: CreateAgentSheetState.ComputerSection
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    List {
      ForEach(section.options) { host in
        let isSelected = host.id == section.selectedId
        Button {
          guard host.available else {
            return
          }
          model.send(["kind": "hostChange", "id": host.id])
          dismiss()
        } label: {
          HStack(spacing: 10) {
            Image(systemName: "desktopcomputer")
              .foregroundStyle(host.available ? .secondary : .tertiary)
            Text(host.label)
              .foregroundColor(host.available ? .primary : Color(uiColor: .tertiaryLabel))
              .lineLimit(1)
            Spacer()
            if !host.available, let label = host.unavailableLabel {
              Text(label)
                .font(.caption)
                .foregroundStyle(.secondary)
            } else if isSelected {
              Image(systemName: "checkmark")
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!host.available)
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(section.label)
          .font(.headline)
          .lineLimit(1)
      }
    }
  }
}

private struct CreateAgentModelPickerView: View {
  @ObservedObject var model: ModalSheetModel
  let section: CreateAgentSheetState.ModelSection
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""

  private var filtered: [CreateAgentSheetState.ModelSuggestion] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty {
      return section.suggestions
    }
    return section.suggestions.filter {
      $0.id.lowercased().contains(needle) || $0.label.lowercased().contains(needle)
    }
  }

  var body: some View {
    List {
      if filtered.isEmpty {
        Text(section.emptyLabel)
          .foregroundStyle(.secondary)
      } else {
        ForEach(filtered) { item in
          let isSelected = item.id == model.localAgentModel
          Button {
            model.localAgentModel = item.id
            model.send(["kind": "modelChange", "value": item.id])
            dismiss()
          } label: {
            HStack(spacing: 10) {
              VStack(alignment: .leading, spacing: 1) {
                Text(item.label)
                  .foregroundStyle(.primary)
                  .lineLimit(1)
                if item.label != item.id {
                  Text(item.id)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                }
              }
              Spacer()
              if isSelected {
                Image(systemName: "checkmark")
                  .font(.body.weight(.semibold))
                  .foregroundStyle(.primary)
              }
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
    }
    .searchable(
      text: $query,
      placement: .navigationBarDrawer(displayMode: .always),
      prompt: section.searchPlaceholder
    )
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(section.pickerTitle)
          .font(.headline)
          .lineLimit(1)
      }
    }
  }
}

// MARK: - 2. New Computer Sheet

private struct NewComputerSheetView: View {
  @ObservedObject var model: ModalSheetModel
  let state: NewComputerSheetState
  let onCancel: () -> Void

  @State private var revealed = false
  @State private var copied = false
  @State private var copyGeneration = 0
  @FocusState private var nameFocused: Bool

  private var canFinish: Bool {
    state.phase == "naming"
      && !model.localComputerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationView {
      Form {
        if state.phase == "creating" {
          Section {
            HStack(spacing: 10) {
              ProgressView()
              Text(state.creatingLabel)
                .foregroundStyle(.secondary)
            }
            .padding(.vertical, 6)
          }
        } else if state.phase == "error" {
          Section {
            Text(state.errorMessage ?? "")
              .font(.footnote)
              .foregroundStyle(.red)
          }
        } else if (state.phase == "naming" || state.phase == "committing"), let naming = state.naming {
          Section {
            HStack(spacing: 8) {
              Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
              Text(naming.connectedText)
                .font(.subheadline)
            }
          }

          Section {
            TextField(naming.namePlaceholder, text: $model.localComputerName)
              .focused($nameFocused)
              .submitLabel(.done)
              .disabled(state.phase == "committing")
              .onChange(of: model.localComputerName) { value in
                model.send(["kind": "nameChange", "value": value])
              }
              .onSubmit {
                if canFinish {
                  finish()
                }
              }
            if let nameError = naming.nameError, !nameError.isEmpty {
              Text(nameError)
                .font(.footnote)
                .foregroundStyle(.red)
            }
            if let finalizeError = naming.finalizeError, !finalizeError.isEmpty {
              Text(finalizeError)
                .font(.footnote)
                .foregroundStyle(.red)
            }
          } header: {
            Text(naming.nameLabel)
          }
        } else if let waiting = state.waiting {
          if let subtitle = state.subtitle, !subtitle.isEmpty {
            Section {
              Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
          }

          Section {
            Text(revealed ? waiting.command : waiting.maskedCommand)
              .font(.footnote.monospaced())
              .foregroundStyle(.primary)
              .lineSpacing(4)
              .textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.vertical, 6)

            Button {
              guard !waiting.command.isEmpty else {
                return
              }
              UIPasteboard.general.string = waiting.command
              copyGeneration += 1
              let token = copyGeneration
              copied = true
              DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) {
                if copyGeneration == token {
                  copied = false
                }
              }
            } label: {
              HStack(spacing: 10) {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                  .font(.subheadline.weight(.medium))
                  .frame(width: 20, alignment: .center)
                  .foregroundColor(copied ? .green : .primary)
                Text(copied ? waiting.copiedLabel : waiting.copyLabel)
                  .font(.body.weight(.medium))
                  .foregroundColor(copied ? .green : .primary)
                Spacer()
              }
              .contentShape(Rectangle())
            }
            .disabled(waiting.command.isEmpty)
          } header: {
            HStack(spacing: 8) {
              Text(waiting.commandLabel)
              Spacer()
              Button {
                revealed.toggle()
              } label: {
                HStack(spacing: 4) {
                  Image(systemName: revealed ? "eye.slash" : "eye")
                    .font(.caption.weight(.medium))
                  Text(revealed ? waiting.hideLabel : waiting.revealLabel)
                    .font(.footnote.weight(.medium))
                }
                .foregroundStyle(.primary)
                .textCase(nil)
                .padding(.vertical, 2)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .disabled(waiting.command.isEmpty)
            }
          } footer: {
            Text(waiting.revealOnceNotice)
          }

          Section {
            HStack(spacing: 10) {
              ProgressView()
              Text(waiting.waitingLabel)
                .foregroundStyle(.secondary)
            }
          }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(state.cancelLabel, action: onCancel)
            .disabled(state.phase == "committing")
        }
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
        if state.phase == "naming" || state.phase == "committing" {
          ToolbarItem(placement: .confirmationAction) {
            if state.phase == "committing" {
              ProgressView().controlSize(.small)
            } else {
              Button(action: finish) {
                Text(state.naming?.finishLabel ?? "")
                  .font(.body.weight(.semibold))
              }
              .disabled(!canFinish)
            }
          }
        }
      }
    }
    .navigationViewStyle(.stack)
    .onChange(of: state.phase) { phase in
      if phase == "naming" {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
          nameFocused = true
        }
      }
    }
  }

  private func finish() {
    nameFocused = false
    model.send(["kind": "finishComputer", "name": model.localComputerName])
  }
}

// MARK: - 3. Delete Computer Sheet

private struct DeleteComputerSheetView: View {
  @ObservedObject var model: ModalSheetModel
  let state: DeleteComputerSheetState
  let onCancel: () -> Void

  var body: some View {
    NavigationView {
      Form {
        Section {
          Text(state.body)
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }

        if let impact = state.impact, !impact.agents.isEmpty {
          Section {
            ForEach(impact.agents) { agent in
              HStack(spacing: 10) {
                NativeSheetAvatarView(imagePath: nil, initial: agent.initial, size: 28)
                Text(agent.name)
                  .font(.body)
                  .foregroundStyle(.primary)
                  .lineLimit(1)
              }
            }
          } header: {
            Text(impact.title)
              .foregroundStyle(.orange)
          }
        }

        if let error = state.error, !error.isEmpty {
          Section {
            Text(error)
              .font(.footnote)
              .foregroundStyle(.red)
          }
        }

        Section {
          Button(role: state.confirmDestructive ? .destructive : nil) {
            model.send(["kind": "confirmDeleteComputer"])
          } label: {
            HStack {
              Spacer()
              if state.busy || state.mode == "loading" {
                ProgressView()
                  .controlSize(.small)
                  .padding(.trailing, 6)
              }
              Text(state.busy ? state.confirmPendingLabel : state.confirmLabel)
                .font(.body.weight(.semibold))
              Spacer()
            }
          }
          .disabled(state.confirmDisabled || state.busy)
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(state.cancelLabel, action: onCancel)
            .disabled(state.busy)
        }
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
      }
    }
    .navigationViewStyle(.stack)
  }
}

// MARK: - 4. Delete Account Sheet

private struct DeleteAccountSheetView: View {
  @ObservedObject var model: ModalSheetModel
  let state: DeleteAccountSheetState
  let onCancel: () -> Void

  @State private var password = ""
  @State private var typedHandle = ""

  private var canDelete: Bool {
    guard let form = state.form else {
      return false
    }
    return !state.submitting && !password.isEmpty && typedHandle == form.expectedHandle
  }

  var body: some View {
    NavigationView {
      Form {
        Section {
          Text(state.body)
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }

        if let blocked = state.blocked {
          Section {
            Text(blocked.resolveFirstLabel)
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          ForEach(blocked.groups, id: \.label) { group in
            if !group.items.isEmpty {
              Section(group.label) {
                ForEach(group.items, id: \.self) { item in
                  Text(item)
                    .font(.body)
                }
              }
            }
          }
        } else if let form = state.form {
          Section(form.passwordLabel) {
            SecureField(form.passwordLabel, text: $password)
              .textContentType(.password)
              .disabled(state.submitting)
          }

          Section(form.handleLabel) {
            TextField(form.expectedHandle, text: $typedHandle)
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .disabled(state.submitting)
          }

          if let error = state.error, !error.isEmpty {
            Section {
              Text(error)
                .font(.footnote)
                .foregroundStyle(.red)
            }
          }

          Section {
            Button(role: .destructive) {
              model.send([
                "kind": "submitDeleteAccount",
                "password": password,
                "handle": typedHandle,
              ])
            } label: {
              HStack {
                Spacer()
                if state.submitting {
                  ProgressView()
                    .controlSize(.small)
                    .padding(.trailing, 6)
                }
                Text(state.submitting ? state.submittingLabel : state.submitLabel)
                  .font(.body.weight(.semibold))
                Spacer()
              }
            }
            .disabled(!canDelete)
          }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(state.cancelLabel, action: onCancel)
            .disabled(state.submitting)
        }
        ToolbarItem(placement: .principal) {
          Text(state.title)
            .font(.headline)
            .lineLimit(1)
        }
      }
    }
    .navigationViewStyle(.stack)
  }
}
