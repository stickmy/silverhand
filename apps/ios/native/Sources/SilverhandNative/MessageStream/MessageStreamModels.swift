import CoreGraphics
import Foundation

public struct StreamFrame: Codable, Equatable, Sendable {
  public let left: Double
  public let top: Double
  public let width: Double
  public let height: Double
  public let cornerRadius: Double?

  public init(
    left: Double, top: Double, width: Double, height: Double, cornerRadius: Double? = nil
  ) {
    self.left = left
    self.top = top
    self.width = width
    self.height = height
    self.cornerRadius = cornerRadius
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

public enum StreamScrollKind: String, Codable, Sendable {
  case bottom
  case row
}

public enum StreamScrollAlign: String, Codable, Sendable {
  case start
  case center
}

public struct StreamScrollCommand: Codable, Equatable, Sendable {
  public let kind: StreamScrollKind
  public let animated: Bool?
  public let id: String?
  public let align: StreamScrollAlign?
  public let flash: Bool?

  public init(
    kind: StreamScrollKind, animated: Bool? = nil, id: String? = nil,
    align: StreamScrollAlign? = nil, flash: Bool? = nil
  ) {
    self.kind = kind
    self.animated = animated
    self.id = id
    self.align = align
    self.flash = flash
  }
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
  public let kind: String  // "human" | "agent" | "system"
  public let id: String
  public let handle: String
  public let displayName: String
  public let avatarPath: String?
  public let fallbackGlyph: String?
}

public struct StreamMentionRef: Codable, Hashable, Sendable {
  public let kind: String  // "human" | "agent"
  public let id: String
  public let label: String
}

public struct StreamChannelRef: Codable, Hashable, Sendable {
  public let id: String
  public let title: String
}

public struct StreamTaskRef: Codable, Hashable, Sendable {
  public let id: String
  public let number: Int
  public let title: String
  public let status: String
  public let statusColor: String
}

public struct StreamArtifactRef: Codable, Hashable, Sendable {
  public let id: String
  public let number: Int
  public let title: String
  public let status: String

  public init(id: String, number: Int, title: String, status: String) {
    self.id = id
    self.number = number
    self.title = title
    self.status = status
  }
}

public struct StreamLocatorRef: Codable, Hashable, Sendable {
  public let kind: String  // "workspace" | "channel" | "direct_pair"
  public let label: String
  public let clickable: Bool
  public let dimmed: Bool?

  public init(
    kind: String,
    label: String,
    clickable: Bool,
    dimmed: Bool? = nil
  ) {
    self.kind = kind
    self.label = label
    self.clickable = clickable
    self.dimmed = dimmed
  }
}

public struct StreamMessageRefs: Codable, Hashable, Sendable {
  public let mentions: [String: StreamMentionRef]?
  public let channels: [String: StreamChannelRef]?
  public let conversations: [String: StreamChannelRef]?
  public let tasks: [String: StreamTaskRef]?
  public let artifacts: [String: StreamArtifactRef]?
  public let locators: [String: StreamLocatorRef]?

  public init(
    mentions: [String: StreamMentionRef]? = nil,
    channels: [String: StreamChannelRef]? = nil,
    conversations: [String: StreamChannelRef]? = nil,
    tasks: [String: StreamTaskRef]? = nil,
    artifacts: [String: StreamArtifactRef]? = nil,
    locators: [String: StreamLocatorRef]? = nil
  ) {
    self.mentions = mentions
    self.channels = channels
    self.conversations = conversations
    self.tasks = tasks
    self.artifacts = artifacts
    self.locators = locators
  }
}

public struct StreamAttachmentItem: Codable, Equatable, Sendable {
  public let id: String
  public let kind: String  // "image" | "audio" | "video" | "html" | "file"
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
  public let authorAvatarPath: String?
  public let authorInitial: String?
  public let excerpt: String
  public let targetMessageId: String
  public let unavailable: Bool?

  public init(
    authorName: String,
    authorAvatarPath: String? = nil,
    authorInitial: String? = nil,
    excerpt: String,
    targetMessageId: String,
    unavailable: Bool? = nil
  ) {
    self.authorName = authorName
    self.authorAvatarPath = authorAvatarPath
    self.authorInitial = authorInitial
    self.excerpt = excerpt
    self.targetMessageId = targetMessageId
    self.unavailable = unavailable
  }
}

public struct StreamMessageData: Codable, Equatable, Sendable {
  public let messageId: String
  public let clientId: String?
  public let state: String  // "committed" | "pending" | "failed"
  public let failedLabel: String?
  public let retryLabel: String?
  public let isOwn: Bool
  public let grouped: Bool
  public let author: StreamAuthor
  public let timeLabel: String
  public let editedLabel: String?
  public let content: String
  public let taskReferences: String  // "resolve" | "raw"
  public let refs: StreamMessageRefs
  public let attachments: [StreamAttachmentItem]?
  public let reactions: [StreamReactionItem]?
  public let linkedTask: StreamLinkedTask?
  public let options: StreamMessageOptions?
  public let threadSummary: StreamThreadSummary?
  public let replyPreview: StreamReplyPreview?
}

public struct StreamSystemAction: Codable, Equatable, Sendable {
  public let kind: String  // "task" | "message" | "channel" | "conversation" | "author"
  public let id: String
  public let authorKind: String?
}

public struct StreamSystemSegment: Codable, Equatable, Sendable {
  public let text: String
  public let tone: String?  // "muted" | "primary" | "badge"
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
  public let layout: String  // "inline" | "info"
  public let segments: [StreamSystemSegment]
  public let timeLabel: String?
  public let taskEvent: StreamTaskEventLine?
  public let collapsibleMarkdown: StreamCollapsibleMarkdown?
}

public struct StreamActivityClusterData: Codable, Equatable, Sendable {
  public let rows: [StreamSystemRowData]
}

public enum StreamRowKind: String, Codable, Sendable {
  case dayDivider = "day_divider"
  case unreadDivider = "unread_divider"
  case message
  case systemRow = "system_row"
  case activityCluster = "activity_cluster"
}

public struct StreamRowSnapshot: Codable, Equatable, Sendable {
  public let kind: StreamRowKind
  public let id: String
  /// Short Web-computed digest of the row view-model; changes iff the row changed.
  public let v: String?
  public let label: String?
  public let message: StreamMessageData?
  public let systemRow: StreamSystemRowData?
  public let cluster: StreamActivityClusterData?

  public init(
    kind: StreamRowKind,
    id: String,
    v: String? = nil,
    label: String? = nil,
    message: StreamMessageData? = nil,
    systemRow: StreamSystemRowData? = nil,
    cluster: StreamActivityClusterData? = nil
  ) {
    self.kind = kind
    self.id = id
    self.v = v
    self.label = label
    self.message = message
    self.systemRow = systemRow
    self.cluster = cluster
  }

  /// Version used for change detection and layout caching.
  public var version: String {
    v ?? "\(kind.rawValue):\(label ?? "")"
  }
}

public enum StreamRestAt: String, Codable, Sendable {
  case bottom
  case top
}

/// Geometry lane: latest-wins, never queued behind content patches.
public struct MessageStreamLayoutState: Codable, Equatable, Sendable {
  public let key: String
  /// Null in compact layout (fills the page area); pane-relative rect in wide layout.
  public let frame: StreamFrame?
  public let visible: Bool

  public init(key: String, frame: StreamFrame?, visible: Bool) {
    self.key = key
    self.frame = frame
    self.visible = visible
  }
}

/// Seamless vector wallpaper configuration for a native message stream.
public struct MessageStreamWallpaper: Codable, Equatable, Hashable, Sendable {
  public let preset: String
  public let tileSize: Double
  public let patternColor: String
  public let patternOpacity: Double

  public init(
    preset: String,
    tileSize: Double,
    patternColor: String,
    patternOpacity: Double
  ) {
    self.preset = preset
    self.tileSize = tileSize
    self.patternColor = patternColor
    self.patternOpacity = patternOpacity
  }
}

/// Stream-level presentation state, sent only when it changes.
public struct MessageStreamChrome: Codable, Equatable, Sendable {
  public let restAt: StreamRestAt
  public let palette: MessageStreamPalette
  public let wallpaper: MessageStreamWallpaper?
  public let edges: StreamEdges
  public let selection: StreamSelectionState?
  public let loading: Bool?
  public let empty: StreamEmptyState?

  public init(
    restAt: StreamRestAt,
    palette: MessageStreamPalette,
    wallpaper: MessageStreamWallpaper? = nil,
    edges: StreamEdges,
    selection: StreamSelectionState? = nil,
    loading: Bool? = nil,
    empty: StreamEmptyState? = nil
  ) {
    self.restAt = restAt
    self.palette = palette
    self.wallpaper = wallpaper
    self.edges = edges
    self.selection = selection
    self.loading = loading
    self.empty = empty
  }
}

/// Content lane: ordered deltas against an acknowledged baseline.
/// `base == 0` carries a full snapshot that replaces whatever native holds.
public struct MessageStreamSync: Codable, Equatable, Sendable {
  public let key: String
  public let base: Int
  public let revision: Int
  public let chrome: MessageStreamChrome?
  public let order: [String]?
  public let upserts: [StreamRowSnapshot]?
  public let removes: [String]?
  public let scroll: StreamScrollCommand?

  public init(
    key: String,
    base: Int,
    revision: Int,
    chrome: MessageStreamChrome? = nil,
    order: [String]? = nil,
    upserts: [StreamRowSnapshot]? = nil,
    removes: [String]? = nil,
    scroll: StreamScrollCommand? = nil
  ) {
    self.key = key
    self.base = base
    self.revision = revision
    self.chrome = chrome
    self.order = order
    self.upserts = upserts
    self.removes = removes
    self.scroll = scroll
  }
}
