import CoreGraphics
import Foundation

public struct StreamFrame: Codable, Equatable, Sendable {
  public let left: Double
  public let top: Double
  public let width: Double
  public let height: Double

  public init(left: Double, top: Double, width: Double, height: Double) {
    self.left = left
    self.top = top
    self.width = width
    self.height = height
  }

  public var cgRect: CGRect {
    CGRect(x: left, y: top, width: max(0, width), height: max(0, height))
  }
}

public struct MessageStreamPalette: Codable, Equatable, Hashable, Sendable {
  public let dark: Bool
  public let background: String
  public let elevated: String
  public let border: String
  public let textPrimary: String
  public let textSecondary: String
  public let textMuted: String
  public let ownBubble: String
  public let ownText: String
  public let otherSurface: String
  public let accent: String
  public let danger: String
  public let highlightFlash: String

  public init(
    dark: Bool,
    background: String,
    elevated: String,
    border: String,
    textPrimary: String,
    textSecondary: String,
    textMuted: String,
    ownBubble: String,
    ownText: String,
    otherSurface: String,
    accent: String,
    danger: String,
    highlightFlash: String
  ) {
    self.dark = dark
    self.background = background
    self.elevated = elevated
    self.border = border
    self.textPrimary = textPrimary
    self.textSecondary = textSecondary
    self.textMuted = textMuted
    self.ownBubble = ownBubble
    self.ownText = ownText
    self.otherSurface = otherSurface
    self.accent = accent
    self.danger = danger
    self.highlightFlash = highlightFlash
  }
}

public struct StreamScrollCommand: Codable, Equatable, Sendable {
  public let kind: String // "bottom" | "row"
  public let animated: Bool?
  public let id: String?
  public let align: String? // "start" | "center"
  public let flash: Bool?
}

public struct StreamEdges: Codable, Equatable, Sendable {
  public let hasMoreBefore: Bool
  public let loadingBefore: Bool
  public let hasMoreAfter: Bool
  public let loadingAfter: Bool
  public let isAtTail: Bool
  public let hasNewerLiveGap: Bool
  public let jumpToLatestLabel: String
}

public struct StreamSelectionState: Codable, Equatable, Sendable {
  public let active: Bool
  public let selectedIds: [String]
}

public struct StreamEmptyState: Codable, Equatable, Sendable {
  public let title: String
  public let description: String?
}

public struct StreamAuthor: Codable, Equatable, Sendable {
  public let kind: String // "human" | "agent" | "system"
  public let id: String
  public let handle: String
  public let displayName: String
  public let avatarPath: String?
  public let fallbackGlyph: String?
}

public struct StreamMentionRef: Codable, Equatable, Sendable {
  public let kind: String // "human" | "agent"
  public let id: String
  public let label: String
}

public struct StreamChannelRef: Codable, Equatable, Sendable {
  public let id: String
  public let title: String
}

public struct StreamTaskRef: Codable, Equatable, Sendable {
  public let id: String
  public let number: Int
  public let title: String
  public let status: String
  public let statusColor: String
}

public struct StreamLocatorRef: Codable, Equatable, Sendable {
  public let kind: String // "workspace" | "channel" | "direct_pair"
  public let label: String
  public let clickable: Bool
}

public struct StreamMessageRefs: Codable, Equatable, Sendable {
  public let mentions: [String: StreamMentionRef]?
  public let channels: [String: StreamChannelRef]?
  public let conversations: [String: StreamChannelRef]?
  public let tasks: [String: StreamTaskRef]?
  public let locators: [String: StreamLocatorRef]?

  public init(
    mentions: [String: StreamMentionRef]? = nil,
    channels: [String: StreamChannelRef]? = nil,
    conversations: [String: StreamChannelRef]? = nil,
    tasks: [String: StreamTaskRef]? = nil,
    locators: [String: StreamLocatorRef]? = nil
  ) {
    self.mentions = mentions
    self.channels = channels
    self.conversations = conversations
    self.tasks = tasks
    self.locators = locators
  }
}

public struct StreamAttachmentItem: Codable, Equatable, Sendable {
  public let id: String
  public let kind: String // "image" | "html" | "file"
  public let filename: String
  public let sizeLabel: String
  public let mimeType: String?
  public let width: Int?
  public let height: Int?
  public let downloadPath: String
}

public struct StreamReactionItem: Codable, Equatable, Sendable {
  public let emoji: String
  public let count: Int
  public let reacted: Bool
}

public struct StreamLinkedTask: Codable, Equatable, Sendable {
  public let id: String
  public let number: Int
  public let title: String
  public let status: String
  public let statusColor: String
  public let assigneeName: String?
  public let canMutate: Bool
}

public struct StreamOptionItem: Codable, Equatable, Sendable {
  public let id: String
  public let label: String
  public let selected: Bool
  public let count: Int?
}

public struct StreamMessageOptions: Codable, Equatable, Sendable {
  public let multi: Bool
  public let disabled: Bool
  public let items: [StreamOptionItem]
  public let otherLabel: String?
  public let otherPlaceholder: String?
  public let answeredOther: String?
  public let answererLabel: String?
  public let submitLabel: String?
  public let withdrawLabel: String?
  public let canWithdraw: Bool
}

public struct StreamThreadReplyPreviewLine: Codable, Equatable, Sendable {
  public let messageId: String
  public let authorName: String
  public let authorAvatarPath: String?
  public let excerpt: String?
  public let attachmentLabel: String?
}

public struct StreamThreadSummary: Codable, Equatable, Sendable {
  public let rootMessageId: String
  public let firstUnreadMessageId: String?
  public let countLabel: String
  public let unreadLabel: String?
  public let lastReplyLabel: String?
  public let unread: Bool
  public let participantAvatarPaths: [String]
  public let previews: [StreamThreadReplyPreviewLine]?
}

public struct StreamReplyPreview: Codable, Equatable, Sendable {
  public let authorName: String
  public let excerpt: String
  public let targetMessageId: String
}

public struct StreamMessageData: Codable, Equatable, Sendable {
  public let messageId: String
  public let clientId: String?
  public let state: String // "committed" | "pending" | "failed"
  public let failedLabel: String?
  public let retryLabel: String?
  public let isOwn: Bool
  public let grouped: Bool
  public let author: StreamAuthor
  public let timeLabel: String
  public let editedLabel: String?
  public let content: String
  public let taskReferences: String // "resolve" | "raw"
  public let refs: StreamMessageRefs
  public let attachments: [StreamAttachmentItem]?
  public let reactions: [StreamReactionItem]?
  public let linkedTask: StreamLinkedTask?
  public let options: StreamMessageOptions?
  public let threadSummary: StreamThreadSummary?
  public let replyPreview: StreamReplyPreview?
}

public struct StreamSystemAction: Codable, Equatable, Sendable {
  public let kind: String // "task" | "message" | "channel" | "conversation" | "author"
  public let id: String
  public let authorKind: String?
}

public struct StreamSystemSegment: Codable, Equatable, Sendable {
  public let text: String
  public let tone: String? // "muted" | "primary" | "badge"
  public let badgeColor: String?
  public let action: StreamSystemAction?
}

public struct StreamTaskEventLine: Codable, Equatable, Sendable {
  public let cubeKind: String
  public let cubeColor: String
  public let taskNumberLabel: String
  public let taskTitle: String?
  public let metaText: String?
  public let degradedMetaText: String?
  public let taskId: String?
}

public struct StreamCollapsibleMarkdown: Codable, Equatable, Sendable {
  public let badgeLabel: String
  public let previewLine: String
  public let markdown: String
  public let refs: StreamMessageRefs?
  public let defaultExpanded: Bool?

  public init(
    badgeLabel: String,
    previewLine: String,
    markdown: String,
    refs: StreamMessageRefs? = nil,
    defaultExpanded: Bool? = nil
  ) {
    self.badgeLabel = badgeLabel
    self.previewLine = previewLine
    self.markdown = markdown
    self.refs = refs
    self.defaultExpanded = defaultExpanded
  }
}

public struct StreamSystemRowData: Codable, Equatable, Sendable {
  public let layout: String // "inline" | "info"
  public let segments: [StreamSystemSegment]
  public let timeLabel: String?
  public let taskEvent: StreamTaskEventLine?
  public let collapsibleMarkdown: StreamCollapsibleMarkdown?
}

public struct StreamActivityClusterData: Codable, Equatable, Sendable {
  public let rows: [StreamSystemRowData]
}

public struct StreamRowSnapshot: Codable, Equatable, Sendable {
  public let kind: String // "day_divider" | "unread_divider" | "message" | "system_row" | "activity_cluster"
  public let id: String
  public let rowHash: String?
  public let label: String?
  public let message: StreamMessageData?
  public let systemRow: StreamSystemRowData?
  public let cluster: StreamActivityClusterData?

  public var effectiveHash: String {
    rowHash ?? "\(kind):\(id):\(label ?? "")"
  }
}

public struct MessageStreamSync: Codable, Equatable, Sendable {
  public let key: String
  public let revision: Int
  public let frame: StreamFrame?
  public let visible: Bool
  public let underlay: Bool?
  public let restAt: String // "bottom" | "top"
  public let palette: MessageStreamPalette
  public let order: [String]?
  public let upserts: [StreamRowSnapshot]?
  public let removes: [String]?
  public let scroll: StreamScrollCommand?
  public let edges: StreamEdges
  public let selection: StreamSelectionState?
  public let loading: Bool?
  public let empty: StreamEmptyState?

  public init(
    key: String,
    revision: Int,
    frame: StreamFrame?,
    visible: Bool,
    underlay: Bool? = nil,
    restAt: String,
    palette: MessageStreamPalette,
    order: [String]?,
    upserts: [StreamRowSnapshot]?,
    removes: [String]?,
    scroll: StreamScrollCommand?,
    edges: StreamEdges,
    selection: StreamSelectionState?,
    loading: Bool?,
    empty: StreamEmptyState?
  ) {
    self.key = key
    self.revision = revision
    self.frame = frame
    self.visible = visible
    self.underlay = underlay
    self.restAt = restAt
    self.palette = palette
    self.order = order
    self.upserts = upserts
    self.removes = removes
    self.scroll = scroll
    self.edges = edges
    self.selection = selection
    self.loading = loading
    self.empty = empty
  }
}
