import Foundation

/// Copy drawn by native chrome. It follows the language the web page resolved,
/// so tabs and sheets never disagree with the page they frame.
enum NativeLocale: String {
  case en, zh
}

@MainActor
enum NativeCopy {
  /// English until the page reports the language it resolved.
  private(set) static var locale: NativeLocale = .en

  /// Returns whether the language changed, so callers redraw only then.
  static func set(_ raw: String?) -> Bool {
    guard let raw, let next = NativeLocale(rawValue: raw), next != locale else { return false }
    locale = next
    return true
  }

  private static func pick(_ en: String, _ zh: String) -> String {
    locale == .zh ? zh : en
  }

  /// Tab titles in tab order: Chats, Activity, Tasks, Me.
  static var tabTitles: [String] {
    [pick("Chats", "聊天"), pick("Activity", "动态"), pick("Tasks", "任务"), pick("Me", "我")]
  }

  static var makeAvatar: String { pick("Make an avatar", "制作头像") }
  static var avatarPreview: String { pick("Avatar preview", "头像预览") }
  static var random: String { pick("Random", "随机") }
  static var undo: String { pick("Undo", "撤销") }
  static var reset: String { pick("Reset", "重置") }
  static var cancel: String { pick("Cancel", "取消") }
  static var back: String { pick("Back", "返回") }
  static var close: String { pick("Close", "关闭") }
  static var share: String { pick("Share", "分享") }
  static var collapse: String { pick("Collapse", "收起") }
  static var use: String { pick("Use", "使用") }
  static var none: String { pick("None", "无") }
  static var saved: String { pick("Saved", "已收藏") }
  static var search: String { pick("Search", "搜索") }
  static var members: String { pick("Members", "成员") }
  static var computers: String { pick("Computers", "计算机") }
  static var settings: String { pick("Settings", "设置") }
  static var retry: String { pick("Retry", "重试") }
  static var previewLoadFailed: String {
    pick("Couldn't load preview. The link may have expired.", "无法加载预览，链接可能已过期。")
  }

  static func settingsSection(_ section: String) -> String? {
    switch section {
    case "account": return pick("Account", "账号")
    case "language": return pick("Language", "语言")
    case "appearance": return pick("Appearance", "外观")
    case "connection": return pick("Connection", "连接")
    case "archived": return pick("Archived", "已归档")
    case "changelog": return pick("Changelog", "更新日志")
    case "about": return pick("About", "关于")
    default: return nil
    }
  }

  static func taskStatus(_ status: String) -> String {
    switch status {
    case "todo": return pick("todo", "待办")
    case "in_progress": return pick("in progress", "进行中")
    case "in_review": return pick("in review", "待复核")
    case "done": return pick("done", "已完成")
    case "closed": return pick("closed", "已关闭")
    default: return status
    }
  }

  static func avatarCategory(_ id: String) -> String {
    switch id {
    case "eyebrows": return pick("Brows", "眉毛")
    case "eyes": return pick("Eyes", "眼睛")
    case "nose": return pick("Nose", "鼻子")
    case "mouth": return pick("Mouth", "嘴巴")
    case "hair": return pick("Hair", "发型")
    case "glasses": return pick("Glasses", "眼镜")
    case "headwear": return pick("Headwear", "头饰")
    case "status": return pick("Mood", "心情")
    case "gesture": return pick("Gesture", "手势")
    case "buddy": return pick("Buddy", "伙伴")
    case "background": return pick("Color", "颜色")
    default: return id
    }
  }
}
