import CoreGraphics
import CoreText
import Foundation

// MARK: - View state

/// Per-row UI state that changes a row's geometry. Owned by the native view,
/// survives cell reuse, and is part of the layout cache key.
public struct RowViewState: Hashable, Sendable {
  public var imagesExpanded = false
  public var systemExpanded: Bool?
  public var mermaidSource: Set<Int> = []
  public var optionsOtherOpen = false

  public init() {}
}

// MARK: - Extras

public struct ImageStackLayout: @unchecked Sendable {
  public enum Mode: Sendable {
    case single
    case deck
    case grid
  }

  public struct Tile: @unchecked Sendable {
    public let item: StreamAttachmentItem
    public let frame: CGRect
    public let rotation: CGFloat
  }

  public let mode: Mode
  public let tiles: [Tile]
  public let badge: TextLayout?
  public let badgeFrame: CGRect
  public let collapseLabel: TextLayout?
  public let collapseFrame: CGRect
  public let size: CGSize

  static func make(
    images: [StreamAttachmentItem], expanded: Bool, collapseTitle: String,
    env: StreamLayoutEnvironment
  ) -> ImageStackLayout {
    if images.count == 1, let item = images.first {
      return ImageStackLayout(
        mode: .single,
        tiles: [Tile(item: item, frame: CGRect(x: 0, y: 0, width: 220, height: 180), rotation: 0)],
        badge: nil, badgeFrame: .zero, collapseLabel: nil, collapseFrame: .zero,
        size: CGSize(width: 220, height: 180)
      )
    }
    if !expanded {
      let angles: [CGFloat] = [0, 0.06, -0.07]
      let offsets: [CGPoint] = [.zero, CGPoint(x: 8, y: 4), CGPoint(x: -5, y: 7)]
      var tiles: [Tile] = []
      for idx in (0..<min(3, images.count)).reversed() {
        tiles.append(
          Tile(
            item: images[idx],
            frame: CGRect(
              x: 6 + 10 + offsets[idx].x, y: 6 + 6 + offsets[idx].y, width: 176, height: 150),
            rotation: angles[idx]
          ))
      }
      let badge = TextLayout.singleLine(
        InlineTextBuilder.plain(
          "\(images.count)", font: env.fonts.font(12, .semibold), color: .white),
        width: 60
      )
      let badgeW = max(24, badge.size.width + 12)
      let badgeFrame = CGRect(
        x: 6 + 196 - 16 - badgeW, y: 6 + 164 - 14 - 22, width: badgeW, height: 22)
      return ImageStackLayout(
        mode: .deck, tiles: tiles, badge: badge, badgeFrame: badgeFrame,
        collapseLabel: nil, collapseFrame: .zero, size: CGSize(width: 208, height: 176)
      )
    }
    var tiles: [Tile] = []
    for (idx, item) in images.enumerated() {
      let col = CGFloat(idx % 2)
      let row = CGFloat(idx / 2)
      tiles.append(
        Tile(
          item: item, frame: CGRect(x: col * 140, y: row * 120, width: 132, height: 112),
          rotation: 0))
    }
    let rows = CGFloat((images.count + 1) / 2)
    let gridH = rows * 112 + max(0, rows - 1) * 8
    let label = TextLayout.singleLine(
      InlineTextBuilder.plain(
        collapseTitle, font: env.fonts.font(12, .medium), color: env.theme.textSecondary),
      width: 200
    )
    let collapseFrame = CGRect(x: 0, y: gridH + 8, width: label.size.width + 16, height: 28)
    return ImageStackLayout(
      mode: .grid, tiles: tiles, badge: nil, badgeFrame: .zero,
      collapseLabel: label, collapseFrame: collapseFrame,
      size: CGSize(width: 272, height: collapseFrame.maxY)
    )
  }
}

public struct FileCardLayout: @unchecked Sendable {
  public let item: StreamAttachmentItem
  public let name: TextLayout
  public let nameFrame: CGRect
  public let sizeLabel: TextLayout
  public let sizeFrame: CGRect
  public let iconFrame: CGRect
  public let size: CGSize

  static func make(item: StreamAttachmentItem, maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> FileCardLayout
  {
    let nameAttr = InlineTextBuilder.plain(
      item.filename, font: env.fonts.font(13.5, .medium), color: env.theme.textPrimary)
    let sizeAttr = InlineTextBuilder.plain(
      item.sizeLabel, font: env.fonts.font(11.5), color: env.theme.textMuted)
    let natural = max(
      TextLayout(nameAttr, width: 100_000).size.width,
      TextLayout(sizeAttr, width: 100_000).size.width)
    let width = min(maxWidth, 10 + 20 + 8 + natural + 12)
    let textW = max(1, width - 50)
    let name = TextLayout.singleLine(nameAttr, width: textW, truncation: .middle)
    let size = TextLayout.singleLine(sizeAttr, width: textW)
    let height = max(36, 8 + name.size.height + 1 + size.size.height + 8)
    return FileCardLayout(
      item: item,
      name: name,
      nameFrame: CGRect(origin: CGPoint(x: 38, y: 8), size: name.size),
      sizeLabel: size,
      sizeFrame: CGRect(origin: CGPoint(x: 38, y: 8 + name.size.height + 1), size: size.size),
      iconFrame: CGRect(x: 10, y: (height - 20) / 2, width: 20, height: 20),
      size: CGSize(width: width, height: height)
    )
  }
}

public struct AudioCardLayout: @unchecked Sendable {
  public let item: StreamAttachmentItem
  public let name: TextLayout
  public let nameFrame: CGRect
  public let sizeLabel: TextLayout
  public let sizeFrame: CGRect
  public let buttonFrame: CGRect
  public let sliderFrame: CGRect
  public let timeFrame: CGRect
  public let size: CGSize

  static func make(item: StreamAttachmentItem, maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> AudioCardLayout
  {
    let width = min(maxWidth, 272)
    let buttonFrame = CGRect(x: 10, y: 12, width: 34, height: 34)
    let textX: CGFloat = 52
    let rightPad: CGFloat = 10
    let textW = max(1, width - textX - rightPad)
    let nameAttr = InlineTextBuilder.plain(
      item.filename, font: env.fonts.font(13, .medium), color: env.theme.textPrimary)
    let sizeAttr = InlineTextBuilder.plain(
      item.sizeLabel, font: env.fonts.font(11), color: env.theme.textMuted)
    let name = TextLayout.singleLine(nameAttr, width: textW, truncation: .middle)
    let size = TextLayout.singleLine(sizeAttr, width: textW)
    let nameFrame = CGRect(origin: CGPoint(x: textX, y: 8), size: name.size)
    let sliderY = nameFrame.maxY + 4
    let timeW: CGFloat = 62
    let sliderW = max(40, textW - timeW - 6)
    let sliderFrame = CGRect(x: textX, y: sliderY, width: sliderW, height: 20)
    let timeFrame = CGRect(x: sliderFrame.maxX + 6, y: sliderY + 2, width: timeW, height: 16)
    let sizeFrame = CGRect(origin: CGPoint(x: textX, y: sliderFrame.maxY + 2), size: size.size)
    let height = max(62, ceil(sizeFrame.maxY + 8))
    return AudioCardLayout(
      item: item,
      name: name,
      nameFrame: nameFrame,
      sizeLabel: size,
      sizeFrame: sizeFrame,
      buttonFrame: buttonFrame,
      sliderFrame: sliderFrame,
      timeFrame: timeFrame,
      size: CGSize(width: width, height: height)
    )
  }
}

public struct VideoCardLayout: @unchecked Sendable {
  public let item: StreamAttachmentItem
  public let previewFrame: CGRect
  public let scrimFrame: CGRect
  public let name: TextLayout
  public let nameFrame: CGRect
  public let sizeLabel: TextLayout
  public let sizeFrame: CGRect
  public let size: CGSize

  static func make(item: StreamAttachmentItem, maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> VideoCardLayout
  {
    let maxCardWidth = min(maxWidth, 240)
    let maxCardHeight: CGFloat = 260
    let width: CGFloat
    let height: CGFloat
    if let rawW = item.width, let rawH = item.height, rawW > 0, rawH > 0 {
      let aspect = min(2.2, max(9.0 / 16.0, CGFloat(rawW) / CGFloat(rawH)))
      let clampedH = min(maxCardHeight, maxCardWidth / aspect)
      width = round(clampedH * aspect)
      height = round(clampedH)
    } else {
      width = maxCardWidth
      height = round(maxCardWidth * 3 / 4)
    }
    let previewFrame = CGRect(x: 0, y: 0, width: width, height: height)
    let scrimHeight: CGFloat = 34
    let scrimFrame = CGRect(x: 0, y: height - scrimHeight, width: width, height: scrimHeight)
    let primaryInk = StreamColor.white.withAlpha(0.94)
    let secondaryInk = StreamColor.white.withAlpha(0.74)
    let sizeAttr = InlineTextBuilder.plain(
      item.sizeLabel, font: env.fonts.font(10.5), color: secondaryInk)
    let size = TextLayout.singleLine(sizeAttr, width: max(1, width - 20))
    let nameW = max(1, width - 20 - size.size.width - 8)
    let nameAttr = InlineTextBuilder.plain(
      item.filename, font: env.fonts.font(11.5, .medium), color: primaryInk)
    let name = TextLayout.singleLine(nameAttr, width: nameW, truncation: .middle)
    let bottomPad: CGFloat = 7
    let nameFrame = CGRect(
      origin: CGPoint(x: 10, y: height - bottomPad - name.size.height),
      size: name.size
    )
    let sizeFrame = CGRect(
      origin: CGPoint(
        x: width - 10 - size.size.width,
        y: height - bottomPad - size.size.height
      ),
      size: size.size
    )
    return VideoCardLayout(
      item: item,
      previewFrame: previewFrame,
      scrimFrame: scrimFrame,
      name: name,
      nameFrame: nameFrame,
      sizeLabel: size,
      sizeFrame: sizeFrame,
      size: CGSize(width: width, height: height)
    )
  }
}

public struct OptionsCardLayout: @unchecked Sendable {
  public static let otherId = "__other__"

  public struct Row: @unchecked Sendable {
    public let id: String
    public let title: TextLayout
    public let titleFrame: CGRect
    public let answerer: TextLayout?
    public let answererFrame: CGRect
    public let markFrame: CGRect
    public let frame: CGRect
    /// Server-side selection (single-choice) or answered "Other".
    public let committedSelected: Bool
  }

  public struct Button: @unchecked Sendable {
    public let title: TextLayout
    public let frame: CGRect
  }

  public let options: StreamMessageOptions
  public let rows: [Row]
  public let fieldFrame: CGRect?
  public let fieldSubmit: Button?
  public let footerSubmit: Button?
  public let withdraw: Button?
  public let size: CGSize

  static func make(
    options: StreamMessageOptions, otherOpen: Bool, maxWidth: CGFloat, env: StreamLayoutEnvironment
  ) -> OptionsCardLayout {
    let width = min(440, maxWidth)
    let rowW = width - 12
    var rows: [Row] = []
    var cursor: CGFloat = 6
    let theme = env.theme

    func addRow(id: String, label: String, selected: Bool, answerer: String?) {
      if !rows.isEmpty {
        cursor += 4
      }
      var whoLayout: TextLayout?
      var whoWidth: CGFloat = 0
      if let answerer, !answerer.isEmpty {
        let who = TextLayout.singleLine(
          InlineTextBuilder.plain(answerer, font: env.fonts.font(11.5), color: theme.textMuted),
          width: rowW / 2
        )
        whoLayout = who
        whoWidth = who.size.width + 8
      }
      let titleW = max(1, rowW - 16 - 16 - 8 - whoWidth)
      let title = TextLayout(
        InlineTextBuilder.plain(label, font: env.fonts.font(14), color: theme.textPrimary),
        width: titleW)
      let contentH = max(16, title.size.height, whoLayout?.size.height ?? 0)
      let rowH = contentH + 14
      let frame = CGRect(x: 6, y: cursor, width: rowW, height: rowH)
      let titleFrame = CGRect(
        x: 8 + 16 + 8, y: (rowH - title.size.height) / 2, width: title.size.width,
        height: title.size.height)
      let whoFrame =
        whoLayout.map {
          CGRect(
            x: rowW - 8 - $0.size.width, y: (rowH - $0.size.height) / 2, width: $0.size.width,
            height: $0.size.height)
        } ?? .zero
      rows.append(
        Row(
          id: id, title: title, titleFrame: titleFrame, answerer: whoLayout,
          answererFrame: whoFrame,
          markFrame: CGRect(x: 8, y: (rowH - 16) / 2, width: 16, height: 16),
          frame: frame, committedSelected: selected
        ))
      cursor += rowH
    }

    for item in options.items {
      addRow(
        id: item.id, label: item.label, selected: item.selected,
        answerer: item.selected ? options.answererLabel : nil)
    }
    if let answeredOther = options.answeredOther, !answeredOther.isEmpty, !otherOpen {
      addRow(
        id: otherId, label: "Other: \(answeredOther)", selected: true,
        answerer: options.answererLabel)
    } else if !options.disabled {
      addRow(
        id: otherId, label: options.otherLabel ?? "Other...", selected: otherOpen, answerer: nil)
    }

    func button(_ text: String, size: CGFloat, weight: StreamFontWeight, color: StreamColor)
      -> TextLayout
    {
      TextLayout.singleLine(
        InlineTextBuilder.plain(text, font: env.fonts.font(size, weight), color: color), width: rowW
      )
    }

    var fieldFrame: CGRect?
    var fieldSubmit: Button?
    if otherOpen && !options.disabled {
      cursor += 4
      let rowFrame = CGRect(x: 6, y: cursor, width: rowW, height: 38)
      var fieldW = rowW - 12
      if !options.multi {
        let title = button(
          options.submitLabel ?? "Submit", size: 13, weight: .semibold, color: theme.accent)
        let bw = title.size.width + 12
        fieldW -= bw + 6
        fieldSubmit = Button(
          title: title,
          frame: CGRect(
            x: rowFrame.minX + 6 + fieldW + 6, y: rowFrame.minY + 2, width: bw, height: 34))
      }
      fieldFrame = CGRect(x: rowFrame.minX + 6, y: rowFrame.minY + 2, width: fieldW, height: 34)
      cursor += 38
    }

    var footerSubmit: Button?
    var withdraw: Button?
    if (options.multi && !options.disabled) || options.canWithdraw {
      cursor += 4
      let footerTop = cursor + 4
      if options.multi && !options.disabled {
        let title = button(
          options.submitLabel ?? "Submit", size: 13, weight: .semibold, color: theme.accent)
        footerSubmit = Button(
          title: title, frame: CGRect(x: 12, y: footerTop, width: title.size.width + 8, height: 30))
      }
      if options.canWithdraw {
        let title = button(
          options.withdrawLabel ?? "Withdraw answer", size: 12, weight: .medium,
          color: theme.textMuted)
        let w = title.size.width + 8
        withdraw = Button(
          title: title, frame: CGRect(x: width - 12 - w, y: footerTop, width: w, height: 30))
      }
      cursor += 36
    }
    cursor += 6
    return OptionsCardLayout(
      options: options, rows: rows, fieldFrame: fieldFrame, fieldSubmit: fieldSubmit,
      footerSubmit: footerSubmit, withdraw: withdraw, size: CGSize(width: width, height: cursor)
    )
  }
}

public struct LinkedTaskLayout: @unchecked Sendable {
  public let task: StreamLinkedTask
  public let cubeFrame: CGRect
  public let number: TextLayout
  public let numberFrame: CGRect
  public let title: TextLayout
  public let titleFrame: CGRect
  public let separatorFrame: CGRect?
  public let assignee: TextLayout?
  public let assigneeFrame: CGRect
  public let size: CGSize

  static func make(task: StreamLinkedTask, maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> LinkedTaskLayout
  {
    let theme = env.theme
    let height: CGFloat = 32
    let number = TextLayout.singleLine(
      InlineTextBuilder.plain(
        "#\(task.number)", font: env.fonts.font(12.5, .medium, design: .monospacedDigits),
        color: theme.textMuted),
      width: 120
    )
    let titleAttr = InlineTextBuilder.plain(
      task.title, font: env.fonts.font(13), color: theme.textPrimary)
    var assignee: TextLayout?
    var assigneeBlock: CGFloat = 0
    if let name = task.assigneeName, !name.isEmpty {
      let a = TextLayout.singleLine(
        InlineTextBuilder.plain(name, font: env.fonts.font(12), color: theme.textSecondary),
        width: maxWidth / 3)
      assignee = a
      assigneeBlock = 6 + env.hairline + 6 + a.size.width
    }
    let fixed = 4 + 24 + 6 + number.size.width + 6 + assigneeBlock + 10
    let titleNatural = TextLayout(titleAttr, width: 100_000).size.width
    let titleW = max(0, min(titleNatural, maxWidth - fixed))
    let title = TextLayout.singleLine(titleAttr, width: max(1, titleW))
    var x: CGFloat = 4
    let cube = CGRect(x: x, y: 4, width: 24, height: 24)
    x += 24 + 6
    let numberFrame = CGRect(
      x: x, y: (height - number.size.height) / 2, width: number.size.width,
      height: number.size.height)
    x += number.size.width + 6
    let titleFrame = CGRect(
      x: x, y: (height - title.size.height) / 2, width: titleW, height: title.size.height)
    x += titleW
    var sepFrame: CGRect?
    var assigneeFrame = CGRect.zero
    if let a = assignee {
      x += 6
      sepFrame = CGRect(x: x, y: (height - 12) / 2, width: env.hairline, height: 12)
      x += env.hairline + 6
      assigneeFrame = CGRect(
        x: x, y: (height - a.size.height) / 2, width: a.size.width, height: a.size.height)
      x += a.size.width
    }
    x += 10
    return LinkedTaskLayout(
      task: task, cubeFrame: cube, number: number, numberFrame: numberFrame, title: title,
      titleFrame: titleFrame,
      separatorFrame: sepFrame, assignee: assignee, assigneeFrame: assigneeFrame,
      size: CGSize(width: min(maxWidth, x), height: height)
    )
  }
}

public struct ReactionsLayout: @unchecked Sendable {
  public struct Chip: @unchecked Sendable {
    public let item: StreamReactionItem
    public let text: TextLayout
    public let frame: CGRect
  }

  public let chips: [Chip]
  public let contentWidth: CGFloat
  public let size: CGSize

  static func make(reactions: [StreamReactionItem], maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> ReactionsLayout
  {
    var chips: [Chip] = []
    var x: CGFloat = 0
    for item in reactions {
      let attr = NSMutableAttributedString(
        attributedString: InlineTextBuilder.plain(
          item.emoji, font: env.fonts.font(13), color: env.theme.textPrimary))
      attr.append(
        InlineTextBuilder.plain(
          " \(item.count)",
          font: env.fonts.font(12, .semibold, design: .monospacedDigits),
          color: item.reacted ? env.theme.textPrimary : env.theme.textMuted
        ))
      let text = TextLayout.singleLine(attr, width: 200)
      if !chips.isEmpty {
        x += 6
      }
      let w = text.size.width + 16
      chips.append(Chip(item: item, text: text, frame: CGRect(x: x, y: 0, width: w, height: 24)))
      x += w
    }
    return ReactionsLayout(
      chips: chips, contentWidth: x, size: CGSize(width: min(maxWidth, x), height: 24))
  }
}

public struct ThreadSummaryLayout: @unchecked Sendable {
  public enum Element: @unchecked Sendable {
    case threadIcon(CGRect)
    case clockIcon(CGRect)
    case clipIcon(CGRect)
    case text(TextLayout, CGRect)
    case avatar(path: String?, initial: TextLayout, frame: CGRect)
  }

  public let summary: StreamThreadSummary
  public let elements: [Element]
  public let hasPreviews: Bool
  public let size: CGSize

  static func make(summary: StreamThreadSummary, maxWidth: CGFloat, env: StreamLayoutEnvironment)
    -> ThreadSummaryLayout
  {
    let theme = env.theme
    let previews = summary.previews ?? []
    let hasPreviews = !previews.isEmpty
    let vPad: CGFloat = hasPreviews ? 8 : 4
    let hPad: CGFloat = hasPreviews ? 10 : 8
    var elements: [Element] = []

    let count = TextLayout.singleLine(
      InlineTextBuilder.plain(
        summary.countLabel, font: env.fonts.font(12, .medium), color: theme.textSecondary),
      width: maxWidth
    )
    var trailing: (TextLayout, Bool)?
    if let unread = summary.unreadLabel, !unread.isEmpty {
      trailing = (
        TextLayout.singleLine(
          InlineTextBuilder.plain(unread, font: env.fonts.font(12, .medium), color: theme.danger),
          width: maxWidth), false
      )
    } else if let time = summary.lastReplyLabel, !time.isEmpty {
      let available = max(1, maxWidth - hPad * 2 - 12.5 - 6 - count.size.width - 6 - 11 - 3)
      trailing = (
        TextLayout.singleLine(
          InlineTextBuilder.plain(time, font: env.fonts.font(11.5), color: theme.textMuted),
          width: available), true
      )
    }
    let headerH = max(14, count.size.height, trailing?.0.size.height ?? 0)
    var x = hPad
    let headerTop = vPad
    elements.append(
      .threadIcon(CGRect(x: x, y: headerTop + (headerH - 12.5) / 2, width: 12.5, height: 12.5)))
    x += 12.5 + 6
    elements.append(
      .text(
        count,
        CGRect(
          x: x, y: headerTop + (headerH - count.size.height) / 2, width: count.size.width,
          height: count.size.height)))
    x += count.size.width
    if let (label, withClock) = trailing {
      x += 6
      if withClock {
        elements.append(
          .clockIcon(CGRect(x: x, y: headerTop + (headerH - 11) / 2, width: 11, height: 11)))
        x += 11 + 3
      }
      elements.append(
        .text(
          label,
          CGRect(
            x: x, y: headerTop + (headerH - label.size.height) / 2, width: label.size.width,
            height: label.size.height)))
      x += label.size.width
    }
    var width = min(maxWidth, x + hPad)
    var cursor = headerTop + headerH

    if hasPreviews {
      width = maxWidth
      cursor += 8
      let innerW = width - hPad * 2
      for (idx, line) in previews.enumerated() {
        if idx > 0 {
          cursor += 6
        }
        var lx = hPad
        let initial = TextLayout.singleLine(
          InlineTextBuilder.plain(
            String(line.authorName.prefix(1)).uppercased(), font: env.fonts.font(8.5, .semibold),
            color: theme.textSecondary),
          width: 14
        )
        let name = TextLayout.singleLine(
          InlineTextBuilder.plain(
            line.authorName, font: env.fonts.font(12, .medium), color: theme.textSecondary),
          width: 110
        )
        var attachment: TextLayout?
        var attachmentBlock: CGFloat = 0
        if let att = line.attachmentLabel, !att.isEmpty {
          let a = TextLayout.singleLine(
            InlineTextBuilder.plain(att, font: env.fonts.font(12), color: theme.textMuted),
            width: innerW / 3)
          attachment = a
          attachmentBlock = 6 + 11 + 3 + a.size.width
        }
        let lineH = max(14, name.size.height)
        lx += 14 + 6
        let avatarFrame = CGRect(x: hPad, y: cursor + (lineH - 14) / 2, width: 14, height: 14)
        elements.append(.avatar(path: line.authorAvatarPath, initial: initial, frame: avatarFrame))
        elements.append(
          .text(
            name,
            CGRect(
              x: lx, y: cursor + (lineH - name.size.height) / 2, width: name.size.width,
              height: name.size.height)))
        lx += name.size.width
        if let excerpt = line.excerpt, !excerpt.isEmpty {
          lx += 6
          let available = max(1, hPad + innerW - lx - attachmentBlock)
          let body = TextLayout.singleLine(
            InlineTextBuilder.plain(excerpt, font: env.fonts.font(12), color: theme.textMuted),
            width: available)
          elements.append(
            .text(
              body,
              CGRect(
                x: lx, y: cursor + (lineH - body.size.height) / 2, width: body.size.width,
                height: body.size.height)))
          lx += body.size.width
        }
        if let a = attachment {
          lx += 6
          elements.append(
            .clipIcon(CGRect(x: lx, y: cursor + (lineH - 11) / 2, width: 11, height: 11)))
          lx += 11 + 3
          elements.append(
            .text(
              a,
              CGRect(
                x: lx, y: cursor + (lineH - a.size.height) / 2, width: a.size.width,
                height: a.size.height)))
        }
        cursor += lineH
      }
    }
    cursor += vPad
    return ThreadSummaryLayout(
      summary: summary, elements: elements, hasPreviews: hasPreviews,
      size: CGSize(width: width, height: cursor))
  }
}

public enum MessageExtra: @unchecked Sendable {
  case images(ImageStackLayout, CGRect)
  case audio(AudioCardLayout, CGRect)
  case video(VideoCardLayout, CGRect)
  case file(FileCardLayout, CGRect)
  case options(OptionsCardLayout, CGRect)
  case linkedTask(LinkedTaskLayout, CGRect)
  case reactions(ReactionsLayout, CGRect)
  case thread(ThreadSummaryLayout, CGRect)

  public var frame: CGRect {
    switch self {
    case .images(_, let f), .audio(_, let f), .video(_, let f), .file(_, let f),
      .options(_, let f), .linkedTask(_, let f), .reactions(_, let f), .thread(_, let f):
      return f
    }
  }
}

// MARK: - Rows

public struct ReplyPreviewLayout: @unchecked Sendable {
  public let frame: CGRect
  public let avatarPath: String?
  public let avatarInitial: TextLayout?
  public let avatarFrame: CGRect?
  public let author: TextLayout?
  public let authorFrame: CGRect
  public let excerpt: TextLayout?
  public let excerptFrame: CGRect
  public let targetMessageId: String
  public let unavailable: Bool

  static func make(
    preview: StreamReplyPreview,
    maxWidth: CGFloat,
    originX: CGFloat,
    y: CGFloat,
    alignRight: Bool,
    env: StreamLayoutEnvironment
  ) -> ReplyPreviewLayout {
    let theme = env.theme
    let unavailable = preview.unavailable == true
    let padX: CGFloat = 10
    let height: CGFloat = 26
    let avatarSize: CGFloat = 16
    let gap: CGFloat = 6
    let maxInner = max(20, maxWidth - padX * 2)

    var cursorX = padX
    var avatarFrame: CGRect?
    var avatarInitial: TextLayout?
    var authorLayout: TextLayout?
    var authorFrame = CGRect.zero
    if !unavailable && !preview.authorName.isEmpty {
      avatarFrame = CGRect(
        x: cursorX, y: (height - avatarSize) / 2, width: avatarSize, height: avatarSize)
      let initialText =
        preview.authorInitial.flatMap { $0.isEmpty ? nil : $0 }
        ?? String(preview.authorName.prefix(1)).uppercased()
      avatarInitial = TextLayout.singleLine(
        InlineTextBuilder.plain(
          initialText, font: env.fonts.font(9.5, .semibold), color: theme.textSecondary),
        width: avatarSize)
      cursorX += avatarSize + gap

      let maxAuthorW = min(maxInner * 0.42, max(24, maxInner - (cursorX - padX)))
      let a = TextLayout.singleLine(
        InlineTextBuilder.plain(
          preview.authorName, font: env.fonts.font(12, .medium), color: theme.textPrimary),
        width: maxAuthorW)
      authorLayout = a
      authorFrame = CGRect(
        x: cursorX, y: (height - a.size.height) / 2, width: a.size.width, height: a.size.height)
      cursorX += a.size.width + gap
    }

    var excerptLayout: TextLayout?
    var excerptFrame = CGRect.zero
    let remaining = max(0, padX + maxInner - cursorX)
    if !preview.excerpt.isEmpty && remaining > 12 {
      let e = TextLayout.singleLine(
        InlineTextBuilder.plain(
          preview.excerpt, font: env.fonts.font(12),
          color: unavailable ? theme.textMuted : theme.textSecondary),
        width: remaining)
      excerptLayout = e
      excerptFrame = CGRect(
        x: cursorX, y: (height - e.size.height) / 2, width: e.size.width, height: e.size.height)
      cursorX += e.size.width
    } else if authorLayout != nil {
      cursorX -= gap
    }

    let chipW = min(maxWidth, max(padX * 2 + 12, ceil(cursorX + padX)))
    let x = alignRight ? (originX + maxWidth - chipW) : originX
    return ReplyPreviewLayout(
      frame: CGRect(x: x, y: y, width: chipW, height: height),
      avatarPath: unavailable ? nil : preview.authorAvatarPath,
      avatarInitial: avatarInitial,
      avatarFrame: avatarFrame,
      author: authorLayout,
      authorFrame: authorFrame,
      excerpt: excerptLayout,
      excerptFrame: excerptFrame,
      targetMessageId: preview.targetMessageId,
      unavailable: unavailable
    )
  }
}

public struct MessageRowLayout: @unchecked Sendable {
  public let message: StreamMessageData
  public let selectionDot: CGRect?
  public let avatar: CGRect?
  public let avatarHidden: Bool
  public let avatarInitial: TextLayout?
  public let name: TextLayout?
  public let nameFrame: CGRect
  public let time: TextLayout?
  public let timeFrame: CGRect
  /// Structured quote-reply preview chip above the body/bubble (nil when not quoting).
  public let replyPreview: ReplyPreviewLayout?
  /// Filled own-message bubble; nil for left-aligned messages or no body.
  public let bubbleFrame: CGRect?
  public let body: BodyLayout
  public let bodyOrigin: CGPoint
  public let extras: [MessageExtra]
}

public struct TaskEventLayout: @unchecked Sendable {
  public let event: StreamTaskEventLine
  public let cubeFrame: CGRect
  public let cubeColor: StreamColor
  public let number: TextLayout
  public let numberFrame: CGRect
  public let title: TextLayout?
  public let titleFrame: CGRect
  public let meta: TextLayout?
  public let metaFrame: CGRect
  public let size: CGSize

  static func make(event: StreamTaskEventLine, width: CGFloat, env: StreamLayoutEnvironment)
    -> TaskEventLayout
  {
    let theme = env.theme
    let font = env.fonts.font(12.5)
    let number = TextLayout.singleLine(
      InlineTextBuilder.plain(
        event.taskNumberLabel, font: env.fonts.font(12.5, .medium, design: .monospacedDigits),
        color: theme.textMuted),
      width: width
    )
    let titleText = event.taskTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let metaText = event.metaText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let degraded = event.degradedMetaText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let hasTitle = !titleText.isEmpty
    let showMeta =
      hasTitle ? (width >= 420 && !metaText.isEmpty) : (!metaText.isEmpty || !degraded.isEmpty)
    var meta: TextLayout?
    if showMeta {
      meta = TextLayout.singleLine(
        InlineTextBuilder.plain(
          metaText.isEmpty ? degraded : metaText, font: font, color: theme.textMuted),
        width: width / 2)
    }
    let metaBlock = meta.map { 8 + $0.size.width } ?? 0
    let titleAvailable = max(0, width - 7 - 8 - number.size.width - 4 - metaBlock)
    var title: TextLayout?
    if hasTitle {
      title = TextLayout.singleLine(
        InlineTextBuilder.plain(titleText, font: font, color: theme.textSecondary),
        width: max(1, titleAvailable))
    }
    let lineH = max(number.size.height, title?.size.height ?? 0, meta?.size.height ?? 0)
    let h = lineH + 4
    var x: CGFloat = 0
    let cube = CGRect(x: x, y: (h - 7) / 2, width: 7, height: 7)
    x += 7 + 8
    let numberFrame = CGRect(
      x: x, y: (h - number.size.height) / 2, width: number.size.width, height: number.size.height)
    x += number.size.width
    var titleFrame = CGRect.zero
    if let t = title {
      x += 4
      titleFrame = CGRect(
        x: x, y: (h - t.size.height) / 2, width: t.size.width, height: t.size.height)
      x += t.size.width
    }
    var metaFrame = CGRect.zero
    if let m = meta {
      x += 8
      metaFrame = CGRect(
        x: x, y: (h - m.size.height) / 2, width: m.size.width, height: m.size.height)
    }
    return TaskEventLayout(
      event: event, cubeFrame: cube, cubeColor: .css(event.cubeColor, fallback: theme.textMuted),
      number: number, numberFrame: numberFrame, title: title, titleFrame: titleFrame,
      meta: meta, metaFrame: metaFrame, size: CGSize(width: width, height: h)
    )
  }
}

public enum SystemLineLayout: @unchecked Sendable {
  case text(TextLayout, CGRect)
  case taskEvent(TaskEventLayout, CGRect)
}

public struct CollapsibleCardLayout: @unchecked Sendable {
  public let expanded: Bool
  public let defaultExpanded: Bool
  public let chevronFrame: CGRect
  public let badge: TextLayout
  public let badgeFrame: CGRect
  /// Tap target that toggles expansion (header, plus the preview line when collapsed).
  public let toggleFrame: CGRect
  public let preview: TextLayout?
  public let previewFrame: CGRect
  public let body: BodyLayout?
  public let bodyOrigin: CGPoint
}

public struct SystemRowLayout: @unchecked Sendable {
  public enum Content: @unchecked Sendable {
    case line(SystemLineLayout)
    case collapsible(CollapsibleCardLayout)
  }

  public let card: CGRect
  public let cardFill: StreamColor
  public let cardBorder: StreamColor?
  public let content: Content
}

public struct ClusterLayout: @unchecked Sendable {
  public let lines: [SystemLineLayout]
}

public struct DividerLayout: @unchecked Sendable {
  public let label: TextLayout
  public let labelFrame: CGRect
  public let leftLine: CGRect
  public let rightLine: CGRect
  public let lineColor: StreamColor
}

/// Complete, immutable geometry for one row at one width. Reference type so
/// cells can skip work when re-bound to the identical layout.
public final class RowLayout: @unchecked Sendable {
  public enum Kind: @unchecked Sendable {
    case message(MessageRowLayout)
    case system(SystemRowLayout)
    case cluster(ClusterLayout)
    case divider(DividerLayout)
  }

  public let rowId: String
  public let version: String
  public let width: CGFloat
  public let height: CGFloat
  public let kind: Kind

  init(rowId: String, version: String, width: CGFloat, height: CGFloat, kind: Kind) {
    self.rowId = rowId
    self.version = version
    self.width = width
    self.height = height
    self.kind = kind
  }
}

// MARK: - Builder

public enum RowLayoutBuilder {
  public struct Copy: Sendable {
    public var collapse: String

    public init(collapse: String = "Collapse") {
      self.collapse = collapse
    }
  }

  public static func message(
    rowId: String,
    version: String,
    message msg: StreamMessageData,
    blocks: [ParsedMessageBlock],
    width: CGFloat,
    selectionActive: Bool,
    viewState: RowViewState,
    copy: Copy,
    env: StreamLayoutEnvironment
  ) -> RowLayout {
    let theme = env.theme
    let top: CGFloat = msg.grouped ? 2 : 8
    var x: CGFloat = 14
    var selectionDot: CGRect?
    if selectionActive {
      selectionDot = CGRect(x: x, y: top, width: 22, height: 22)
      x += 32
    }
    var avatar: CGRect?
    var initial: TextLayout?
    if !msg.isOwn {
      avatar = CGRect(x: x, y: top, width: 32, height: 32)
      initial = TextLayout.singleLine(
        InlineTextBuilder.plain(
          String(msg.author.displayName.prefix(1)).uppercased(),
          font: env.fonts.font(13, .semibold), color: theme.textSecondary),
        width: 32
      )
      x += 42
    }
    let contentX = x
    let contentW = max(40, width - 14 - contentX)
    var y = top
    var placedAny = false
    func gap(_ spacing: CGFloat) {
      if placedAny {
        y += spacing
      }
      placedAny = true
    }

    var name: TextLayout?
    var nameFrame = CGRect.zero
    var time: TextLayout?
    var timeFrame = CGRect.zero
    if !msg.isOwn && !msg.grouped {
      gap(4)
      let t = TextLayout.singleLine(
        InlineTextBuilder.plain(msg.timeLabel, font: env.fonts.font(11.5), color: theme.textMuted),
        width: contentW / 2)
      let n = TextLayout.singleLine(
        InlineTextBuilder.plain(
          msg.author.displayName, font: env.fonts.font(14, .semibold), color: theme.textPrimary),
        width: max(1, contentW - t.size.width - 6)
      )
      let nameBaseline = n.lines.first?.origin.y ?? 0
      let timeBaseline = t.lines.first?.origin.y ?? 0
      nameFrame = CGRect(x: contentX, y: y, width: n.size.width, height: n.size.height)
      timeFrame = CGRect(
        x: contentX + n.size.width + 6, y: y + nameBaseline - timeBaseline, width: t.size.width,
        height: t.size.height)
      name = n
      time = t
      y += n.size.height
    }

    var replyPreview: ReplyPreviewLayout?
    if let preview = msg.replyPreview {
      gap(4)
      let rawMaxW = msg.isOwn ? max(40, contentW - 44) : contentW
      let previewMaxW = min(rawMaxW, max(120, floor(rawMaxW * 0.76)), 280)
      let previewOriginX = msg.isOwn ? (contentX + contentW - previewMaxW) : contentX
      let layout = ReplyPreviewLayout.make(
        preview: preview,
        maxWidth: previewMaxW,
        originX: previewOriginX,
        y: y,
        alignRight: msg.isOwn,
        env: env
      )
      replyPreview = layout
      y = layout.frame.maxY
    }

    var body = BodyLayout.empty
    var bodyOrigin = CGPoint(x: contentX, y: y)
    var bubbleFrame: CGRect?
    if !blocks.isEmpty {
      gap(4)
      if msg.isOwn {
        let maxInner = max(20, contentW - 44 - 26)
        body = BodyLayout.make(
          blocks: blocks, width: maxInner, env: env,
          options: .init(isOwnBubble: true, mermaidShowingSource: viewState.mermaidSource))
        let bubbleW = min(contentW - 44, body.size.width + 26)
        let frame = CGRect(
          x: contentX + contentW - bubbleW, y: y, width: bubbleW, height: body.size.height + 18)
        bubbleFrame = frame
        bodyOrigin = CGPoint(x: frame.minX + 13, y: frame.minY + 9)
        y = frame.maxY
      } else {
        body = BodyLayout.make(
          blocks: blocks, width: contentW, env: env,
          options: .init(isOwnBubble: false, mermaidShowingSource: viewState.mermaidSource))
        bodyOrigin = CGPoint(x: contentX, y: y)
        y += body.size.height
      }
    }

    var extras: [MessageExtra] = []
    let extraMax = msg.isOwn ? contentW - 44 : contentW
    func place(_ size: CGSize) -> CGRect {
      if extras.isEmpty {
        gap(4)
      } else {
        y += 6
      }
      let frame = CGRect(
        x: msg.isOwn ? contentX + contentW - size.width : contentX, y: y, width: size.width,
        height: size.height)
      y += size.height
      return frame
    }
    if let attachments = msg.attachments, !attachments.isEmpty {
      let images = attachments.filter { $0.kind == "image" }
      if !images.isEmpty {
        let layout = ImageStackLayout.make(
          images: images, expanded: viewState.imagesExpanded, collapseTitle: copy.collapse, env: env
        )
        extras.append(.images(layout, place(layout.size)))
      }
      for attachment in attachments where attachment.kind != "image" {
        switch attachment.kind {
        case "audio":
          let layout = AudioCardLayout.make(item: attachment, maxWidth: extraMax, env: env)
          extras.append(.audio(layout, place(layout.size)))
        case "video":
          let layout = VideoCardLayout.make(item: attachment, maxWidth: extraMax, env: env)
          extras.append(.video(layout, place(layout.size)))
        default:
          let layout = FileCardLayout.make(item: attachment, maxWidth: extraMax, env: env)
          extras.append(.file(layout, place(layout.size)))
        }
      }
    }
    if let options = msg.options {
      let layout = OptionsCardLayout.make(
        options: options, otherOpen: viewState.optionsOtherOpen, maxWidth: extraMax, env: env)
      extras.append(.options(layout, place(layout.size)))
    }
    if let task = msg.linkedTask {
      let layout = LinkedTaskLayout.make(task: task, maxWidth: extraMax, env: env)
      extras.append(.linkedTask(layout, place(layout.size)))
    }
    if let reactions = msg.reactions, !reactions.isEmpty {
      let layout = ReactionsLayout.make(reactions: reactions, maxWidth: extraMax, env: env)
      extras.append(.reactions(layout, place(layout.size)))
    }
    if let thread = msg.threadSummary {
      let layout = ThreadSummaryLayout.make(summary: thread, maxWidth: extraMax, env: env)
      extras.append(.thread(layout, place(layout.size)))
    }

    let contentBottom = max(y, avatar.map { $0.maxY } ?? 0, selectionDot.map { $0.maxY } ?? 0)
    let height = ceil(contentBottom + 4)
    let layout = MessageRowLayout(
      message: msg,
      selectionDot: selectionDot,
      avatar: avatar,
      avatarHidden: msg.grouped,
      avatarInitial: initial,
      name: name, nameFrame: nameFrame,
      time: time, timeFrame: timeFrame,
      replyPreview: replyPreview,
      bubbleFrame: bubbleFrame,
      body: body, bodyOrigin: bodyOrigin,
      extras: extras
    )
    return RowLayout(
      rowId: rowId, version: version, width: width, height: height, kind: .message(layout))
  }

  public static func divider(
    rowId: String, version: String, label: String, unread: Bool, width: CGFloat,
    env: StreamLayoutEnvironment
  ) -> RowLayout {
    let color = unread ? env.theme.danger : env.theme.textMuted
    let text = TextLayout.singleLine(
      InlineTextBuilder.plain(label, font: env.fonts.font(12, .medium), color: color),
      width: max(1, width - 32 - 40))
    let height = ceil(10 + text.size.height + 10)
    let labelX = (width - text.size.width) / 2
    let labelFrame = CGRect(x: labelX, y: 10, width: text.size.width, height: text.size.height)
    let midY = (height - env.hairline) / 2
    let left = CGRect(x: 16, y: midY, width: max(0, labelX - 10 - 16), height: env.hairline)
    let right = CGRect(
      x: labelFrame.maxX + 10, y: midY, width: max(0, width - 16 - labelFrame.maxX - 10),
      height: env.hairline)
    let layout = DividerLayout(
      label: text, labelFrame: labelFrame, leftLine: left, rightLine: right,
      lineColor: unread ? env.theme.danger.withAlpha(0.5) : env.theme.border
    )
    return RowLayout(
      rowId: rowId, version: version, width: width, height: height, kind: .divider(layout))
  }

  static func systemLine(_ row: StreamSystemRowData, width: CGFloat, env: StreamLayoutEnvironment)
    -> (SystemLineLayout, CGFloat)
  {
    if let event = row.taskEvent {
      let layout = TaskEventLayout.make(event: event, width: width, env: env)
      return (.taskEvent(layout, CGRect(origin: .zero, size: layout.size)), layout.size.height)
    }
    let text = TextLayout(InlineTextBuilder.systemSegments(row, env: env), width: width)
    // Historical 2pt top/bottom text inset.
    return (
      .text(text, CGRect(x: 0, y: 2, width: text.size.width, height: text.size.height)),
      text.size.height + 4
    )
  }

  public static func system(
    rowId: String,
    version: String,
    row: StreamSystemRowData,
    collapsibleBlocks: [ParsedMessageBlock],
    width: CGFloat,
    viewState: RowViewState,
    env: StreamLayoutEnvironment
  ) -> RowLayout {
    let theme = env.theme
    if let card = row.collapsibleMarkdown {
      let defaultExpanded = card.defaultExpanded ?? false
      let expanded = viewState.systemExpanded ?? defaultExpanded
      let cardX: CGFloat = 16
      let cardW = max(40, width - cardX - 16)
      let innerW = cardW - 24
      let badge = TextLayout.singleLine(
        InlineTextBuilder.plain(
          card.badgeLabel.uppercased(), font: env.fonts.font(11, .semibold), color: theme.accent,
          kern: 0.6),
        width: innerW - 16
      )
      let headerH = max(12, badge.size.height)
      var y: CGFloat = 10
      let chevronFrame = CGRect(x: 12, y: y + (headerH - 12) / 2, width: 10, height: 12)
      let badgeFrame = CGRect(
        x: 12 + 10 + 6, y: y + (headerH - badge.size.height) / 2, width: badge.size.width,
        height: badge.size.height)
      var toggle = CGRect(x: 0, y: 0, width: cardW, height: y + headerH)
      y += headerH + 6
      var preview: TextLayout?
      var previewFrame = CGRect.zero
      var body: BodyLayout?
      var bodyOrigin = CGPoint.zero
      if expanded {
        let laid = BodyLayout.make(
          blocks: collapsibleBlocks, width: innerW, env: env,
          options: .init(
            isOwnBubble: false, blockSpacing: 6, mermaidShowingSource: viewState.mermaidSource))
        body = laid
        bodyOrigin = CGPoint(x: 12, y: y)
        y += laid.size.height
      } else {
        let p = TextLayout.singleLine(
          InlineTextBuilder.plain(
            card.previewLine, font: env.fonts.font(13.5), color: theme.textMuted), width: innerW)
        preview = p
        previewFrame = CGRect(x: 12, y: y, width: p.size.width, height: p.size.height)
        y += p.size.height
        toggle = CGRect(x: 0, y: 0, width: cardW, height: y + 10)
      }
      y += 10
      let cardFrame = CGRect(x: cardX, y: 4, width: cardW, height: y)
      let layout = SystemRowLayout(
        card: cardFrame,
        cardFill: theme.dark
          ? StreamColor.white.withAlpha(0.05) : StreamColor.black.withAlpha(0.035),
        cardBorder: nil,
        content: .collapsible(
          CollapsibleCardLayout(
            expanded: expanded, defaultExpanded: defaultExpanded,
            chevronFrame: chevronFrame, badge: badge, badgeFrame: badgeFrame, toggleFrame: toggle,
            preview: preview, previewFrame: previewFrame, body: body, bodyOrigin: bodyOrigin
          ))
      )
      return RowLayout(
        rowId: rowId, version: version, width: width, height: ceil(cardFrame.maxY + 4),
        kind: .system(layout))
    }

    let isInfo = row.layout == "info"
    let cardX: CGFloat = isInfo ? 14 : 56
    let cardW = max(40, width - cardX - 16)
    let (line, lineH) = systemLine(row, width: cardW - 16, env: env)
    let shifted: SystemLineLayout
    switch line {
    case .text(let t, let f):
      shifted = .text(t, f.offsetBy(dx: 8, dy: 4))
    case .taskEvent(let t, let f):
      shifted = .taskEvent(t, f.offsetBy(dx: 8, dy: 4))
    }
    let cardFrame = CGRect(x: cardX, y: 4, width: cardW, height: lineH + 8)
    let layout = SystemRowLayout(
      card: cardFrame,
      cardFill: isInfo ? theme.elevated : .clear,
      cardBorder: isInfo ? theme.border : nil,
      content: .line(shifted)
    )
    return RowLayout(
      rowId: rowId, version: version, width: width, height: ceil(cardFrame.maxY + 4),
      kind: .system(layout))
  }

  public static func cluster(
    rowId: String, version: String, cluster: StreamActivityClusterData, width: CGFloat,
    env: StreamLayoutEnvironment
  ) -> RowLayout {
    let x: CGFloat = 56
    let w = max(40, width - x - 16)
    var y: CGFloat = 6
    var lines: [SystemLineLayout] = []
    for (idx, row) in cluster.rows.enumerated() {
      if idx > 0 {
        y += 4
      }
      let (line, h) = systemLine(row, width: w, env: env)
      switch line {
      case .text(let t, let f):
        lines.append(.text(t, f.offsetBy(dx: x, dy: y)))
      case .taskEvent(let t, let f):
        lines.append(.taskEvent(t, f.offsetBy(dx: x, dy: y)))
      }
      y += h
    }
    y += 6
    return RowLayout(
      rowId: rowId, version: version, width: width, height: ceil(y),
      kind: .cluster(ClusterLayout(lines: lines)))
  }
}
