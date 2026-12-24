import SwiftUI
import UIKit

// MARK: - Invite Links Sub-view

struct ProjectInviteLinksView: View {
  @ObservedObject var model: ProjectSettingsSheetModel

  @State private var copiedInviteId: String?
  @State private var copyResetTask: Task<Void, Never>?
  @State private var awaitingNewInvite = false
  @State private var knownInviteIds: Set<String> = []
  @State private var editingInvite: ProjectSettingsInviteRow?
  @State private var pendingRevoke: ProjectSettingsInviteRow?

  private static let editSwipeTint = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? UIColor(white: 0.32, alpha: 1)
        : UIColor(white: 0.16, alpha: 1)
    }
  )

  private static func swipeGlyph(_ name: String) -> UIImage {
    BarGlyphs.image(name, size: 20) ?? UIImage()
  }

  private var invites: ProjectSettingsState.Invites? { model.state.invites }

  private var inviteIds: [String] {
    invites?.items.map(\.id) ?? []
  }

  var body: some View {
    List {
      if let error = invites?.error, !error.isEmpty {
        Section {
          Text(error)
            .font(.footnote)
            .foregroundStyle(.red)
        }
      }

      if let invites {
        if invites.loading {
          Section {
            HStack {
              Spacer()
              ProgressView()
              Spacer()
            }
          }
        } else if invites.items.isEmpty {
          Section {
            Text(invites.emptyLabel)
              .foregroundStyle(.secondary)
          }
        } else {
          Section {
            ForEach(invites.items) { row in
              inviteRow(row, invites: invites)
            }
          }
        }
      }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(invites?.title ?? "")
          .font(.headline)
          .lineLimit(1)
      }
      if let invites {
        ToolbarItem(placement: .navigationBarTrailing) {
          Button {
            knownInviteIds = Set(invites.items.map(\.id))
            awaitingNewInvite = true
            model.send(["kind": "createInviteLink"])
          } label: {
            if invites.createPending {
              ProgressView()
                .controlSize(.small)
            } else {
              Image(systemName: "plus")
            }
          }
          .accessibilityLabel(invites.createLabel)
          .disabled(invites.createPending)
        }
      }
    }
    .onChange(of: inviteIds) { _ in
      guard awaitingNewInvite, let items = invites?.items else {
        return
      }
      if let created = items.first(where: { !knownInviteIds.contains($0.id) }) {
        awaitingNewInvite = false
        copyInvite(created)
      }
    }
    .onChange(of: invites?.createPending ?? false) { pending in
      if !pending && awaitingNewInvite {
        if let created = invites?.items.first(where: { !knownInviteIds.contains($0.id) }) {
          copyInvite(created)
        }
        awaitingNewInvite = false
      }
    }
    .onDisappear {
      copyResetTask?.cancel()
      copyResetTask = nil
    }
    .sheet(item: $editingInvite) { row in
      if let invites {
        ProjectInviteLinkEditSheet(
          invite: row,
          invites: invites,
          onSave: { expiryPreset, maxUses in
            model.send([
              "kind": "updateInviteLink",
              "inviteId": row.id,
              "expiryPreset": expiryPreset,
              "maxUses": maxUses ?? NSNull(),
            ])
            editingInvite = nil
          },
          onCancel: {
            editingInvite = nil
          }
        )
      }
    }
    .alert(
      invites?.revokeConfirm.title ?? "",
      isPresented: Binding(
        get: { pendingRevoke != nil },
        set: { if !$0 { pendingRevoke = nil } }
      ),
      presenting: pendingRevoke
    ) { row in
      Button(invites?.revokeConfirm.cancelLabel ?? "", role: .cancel) {}
      Button(invites?.revokeConfirm.confirmLabel ?? "", role: .destructive) {
        model.send(["kind": "revokeInviteLink", "inviteId": row.id])
        pendingRevoke = nil
      }
    } message: { _ in
      Text(invites?.revokeConfirm.message ?? "")
    }
  }

  private func inviteRow(
    _ row: ProjectSettingsInviteRow,
    invites: ProjectSettingsState.Invites
  ) -> some View {
    let isCopied = copiedInviteId == row.id

    return Button {
      copyInvite(row)
    } label: {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          Text(row.displayUrl)
            .font(.footnote.monospaced())
            .foregroundStyle(.primary)
            .lineLimit(1)
            .truncationMode(.middle)
          HStack(spacing: 4) {
            Text(row.expiryLabel)
              .foregroundStyle(row.expired ? .red : .secondary)
            Text("·")
              .foregroundStyle(.secondary)
            Text(row.usesLabel)
              .foregroundStyle(row.exhausted ? .red : .secondary)
          }
          .font(.caption)
          .lineLimit(1)
        }
        Spacer(minLength: 8)
        Image(isCopied ? "Glyphs/check" : "Glyphs/copy")
          .renderingMode(.template)
          .resizable()
          .scaledToFit()
          .frame(width: 16, height: 16)
          .foregroundStyle(isCopied ? .green : .secondary)
          .accessibilityLabel(isCopied ? invites.copiedLabel : invites.copyLabel)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      Button(role: .destructive) {
        pendingRevoke = row
      } label: {
        Image(uiImage: Self.swipeGlyph("delete"))
      }
      .accessibilityLabel(invites.revokeLabel)
      .disabled(invites.revokePending)

      Button {
        editingInvite = row
      } label: {
        Image(uiImage: Self.swipeGlyph("edit"))
      }
      .accessibilityLabel(invites.editLabel)
      .tint(Self.editSwipeTint)
      .disabled(invites.updatePending)
    }
    .contextMenu {
      Button {
        copyInvite(row)
      } label: {
        Label {
          Text(invites.copyLabel)
        } icon: {
          Image("Glyphs/copy")
            .renderingMode(.template)
        }
      }
      Button {
        editingInvite = row
      } label: {
        Label {
          Text(invites.editLabel)
        } icon: {
          Image("Glyphs/edit")
            .renderingMode(.template)
        }
      }
      Button(role: .destructive) {
        pendingRevoke = row
      } label: {
        Label {
          Text(invites.revokeLabel)
        } icon: {
          Image("Glyphs/delete")
            .renderingMode(.template)
        }
      }
    }
  }

  private func copyInvite(_ row: ProjectSettingsInviteRow) {
    UIPasteboard.general.string = row.url
    copiedInviteId = row.id
    copyResetTask?.cancel()
    copyResetTask = Task {
      try? await Task.sleep(nanoseconds: 1_800_000_000)
      guard !Task.isCancelled else {
        return
      }
      if copiedInviteId == row.id {
        copiedInviteId = nil
      }
    }
  }
}

// MARK: - Edit Invite Link Sheet

private struct ProjectInviteLinkEditSheet: View {
  let invite: ProjectSettingsInviteRow
  let invites: ProjectSettingsState.Invites
  let onSave: (String, Int?) -> Void
  let onCancel: () -> Void

  @State private var expiryPreset: String
  @State private var maxUsesText: String

  init(
    invite: ProjectSettingsInviteRow,
    invites: ProjectSettingsState.Invites,
    onSave: @escaping (String, Int?) -> Void,
    onCancel: @escaping () -> Void
  ) {
    self.invite = invite
    self.invites = invites
    self.onSave = onSave
    self.onCancel = onCancel
    _expiryPreset = State(initialValue: invite.expiryPreset)
    _maxUsesText = State(initialValue: invite.maxUses.map(String.init) ?? "")
  }

  private var parsedMaxUses: (valid: Bool, value: Int?) {
    let trimmed = maxUsesText.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      return (true, nil)
    }
    guard trimmed.allSatisfy(\.isNumber), let value = Int(trimmed), value >= 1 else {
      return (false, nil)
    }
    return (true, value)
  }

  private var hasChanges: Bool {
    expiryPreset != invite.expiryPreset || parsedMaxUses.value != invite.maxUses
  }

  var body: some View {
    NavigationView {
      Form {
        Section {
          Text(invite.displayUrl)
            .font(.footnote.monospaced())
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .truncationMode(.middle)
        }

        Section {
          Picker(invites.expiryLabel, selection: $expiryPreset) {
            if invite.expiryPreset == "keep" {
              Text(invite.expiryLabel).tag("keep")
            }
            ForEach(invites.expiryOptions) { option in
              Text(option.label).tag(option.value)
            }
          }

          HStack {
            Text(invites.maxUsesLabel)
            Spacer()
            TextField(invites.maxUsesPlaceholder, text: $maxUsesText)
              .keyboardType(.numberPad)
              .multilineTextAlignment(.trailing)
              .frame(maxWidth: 120)
          }
        }
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(invites.cancelLabel, action: onCancel)
        }
        ToolbarItem(placement: .principal) {
          Text(invites.editLabel)
            .font(.headline)
            .lineLimit(1)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(invites.updatePending ? invites.savingLabel : invites.saveLabel) {
            let parsed = parsedMaxUses
            guard parsed.valid else {
              return
            }
            onSave(expiryPreset, parsed.value)
          }
          .font(.body.weight(.semibold))
          .disabled(invites.updatePending || !parsedMaxUses.valid || !hasChanges)
        }
      }
    }
    .navigationViewStyle(.stack)
  }
}
