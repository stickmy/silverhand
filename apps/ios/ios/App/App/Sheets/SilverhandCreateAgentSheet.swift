import SwiftUI

// MARK: - 1. Create Agent Sheet

struct CreateAgentSheetView: View {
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

struct CreateAgentComputerPickerView: View {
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

struct CreateAgentModelPickerView: View {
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
