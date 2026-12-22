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

// MARK: - 5. Join Invite Sheet

struct JoinInviteSheetView: View {
  @ObservedObject var model: ModalSheetModel
  let state: JoinInviteSheetState
  let onCancel: () -> Void

  @FocusState private var inputFocused: Bool

  private var trimmedInput: String {
    model.localInviteInput.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var canContinue: Bool {
    state.phase == "input" && !trimmedInput.isEmpty && !state.submitting
  }

  var body: some View {
    NavigationView {
      Form {
        if state.phase == "loading" {
          Section {
            HStack(spacing: 10) {
              ProgressView()
              Text(state.checkingLabel)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            .padding(.vertical, 6)
          }
        } else if state.phase == "preview", let preview = state.preview {
          Section {
            VStack(alignment: .leading, spacing: 10) {
              HStack(spacing: 6) {
                if let glyph = BarGlyphs.image("invite-link", size: 14) {
                  Image(uiImage: glyph)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 14, height: 14)
                    .foregroundStyle(.secondary)
                }
                Text(preview.badge)
                  .font(.caption.weight(.semibold))
                  .foregroundStyle(.secondary)
              }

              HStack(spacing: 6) {
                if preview.scopeKind == "conversation" {
                  Image(systemName: preview.isPrivate == true ? "lock.fill" : "number")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                }
                Text(preview.headline)
                  .font(.title3.weight(.semibold))
                  .foregroundStyle(.primary)
                  .lineLimit(2)
              }

              if let context = preview.context, !context.isEmpty {
                Text(context)
                  .font(.subheadline)
                  .foregroundStyle(.secondary)
              }

              if let inviter = preview.inviter {
                HStack(spacing: 8) {
                  InviteInviterAvatarView(
                    urlString: inviter.avatarUrl,
                    initial: inviter.initial,
                    size: 24
                  )
                  Text(inviter.label)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                }
                .padding(.top, 2)
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 6)
          }

          if let warning = state.serverSwitchWarning, !warning.isEmpty {
            Section {
              HStack(alignment: .top, spacing: 10) {
                Image(systemName: "server.rack")
                  .font(.subheadline)
                  .foregroundStyle(.orange)
                  .padding(.top, 2)
                Text(warning)
                  .font(.footnote)
                  .foregroundStyle(.primary)
                  .fixedSize(horizontal: false, vertical: true)
              }
              .padding(.vertical, 2)
            }
          }

          if let error = state.error, !error.isEmpty {
            Section {
              Text(error)
                .font(.footnote)
                .foregroundStyle(.red)
            }
          }

          if let primaryLabel = state.primaryLabel, !primaryLabel.isEmpty {
            Section {
              Button {
                model.send(["kind": "confirmJoin"])
              } label: {
                HStack(spacing: 8) {
                  Spacer()
                  if state.submitting {
                    ProgressView()
                      .controlSize(.small)
                      .tint(Color(uiColor: .systemBackground))
                  }
                  Text(
                    state.submitting
                      ? (state.primaryPendingLabel ?? primaryLabel)
                      : primaryLabel
                  )
                  .font(.body.weight(.semibold))
                  Spacer()
                }
                .frame(maxWidth: .infinity, minHeight: 50)
                .foregroundStyle(Color(uiColor: .systemBackground))
                .background(
                  Capsule()
                    .fill(Color(uiColor: .label))
                )
                .opacity(state.submitting ? 0.72 : 1)
              }
              .buttonStyle(.plain)
              .listRowInsets(EdgeInsets())
              .listRowBackground(Color.clear)
              .disabled(state.submitting)
            }
          }
        } else {
          Section {
            TextField(
              state.inputPlaceholder ?? "",
              text: $model.localInviteInput
            )
            .focused($inputFocused)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.continue)
            .disabled(state.submitting)
            .onChange(of: model.localInviteInput) { value in
              model.send(["kind": "inputChange", "value": value])
            }
            .onSubmit {
              submitInput()
            }

            if let error = state.error, !error.isEmpty {
              Text(error)
                .font(.footnote)
                .foregroundStyle(.red)
            }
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
        if state.phase == "input" {
          ToolbarItem(placement: .confirmationAction) {
            Button(state.continueLabel) {
              submitInput()
            }
            .font(.body.weight(.semibold))
            .disabled(!canContinue)
          }
        }
      }
      .onAppear {
        if state.phase == "input" {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            inputFocused = true
          }
        }
      }
    }
    .navigationViewStyle(.stack)
  }

  private func submitInput() {
    guard canContinue else {
      return
    }
    model.send([
      "kind": "submitInput",
      "value": model.localInviteInput,
    ])
  }
}

private struct InviteInviterAvatarView: View {
  let urlString: String?
  let initial: String
  let size: CGFloat

  var body: some View {
    Group {
      if let urlString, let url = URL(string: urlString), url.scheme == "http" || url.scheme == "https" {
        AsyncImage(url: url) { phase in
          switch phase {
          case .success(let image):
            image
              .resizable()
              .scaledToFill()
          default:
            fallback
          }
        }
      } else {
        fallback
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .overlay(
      Circle()
        .strokeBorder(Color(uiColor: .separator), lineWidth: 0.5)
    )
  }

  private var fallback: some View {
    ZStack {
      Circle()
        .fill(Color(uiColor: .tertiarySystemFill))
      Text(initial)
        .font(.system(size: round(size * 0.44), weight: .semibold))
        .foregroundStyle(.secondary)
    }
  }
}
