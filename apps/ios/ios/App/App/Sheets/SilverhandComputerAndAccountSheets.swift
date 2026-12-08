import SwiftUI
import UIKit

// MARK: - 2. New Computer Sheet

struct NewComputerSheetView: View {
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

struct DeleteComputerSheetView: View {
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

struct DeleteAccountSheetView: View {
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
