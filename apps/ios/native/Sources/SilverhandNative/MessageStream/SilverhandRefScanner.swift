import Foundation

public enum RefTokenKind: String, Equatable, Sendable {
  case text
  case mention
  case channel
  case conv
  case task
  case artifact
  case bareTask = "bare_task"
}

public struct RefToken: Equatable, Sendable {
  public let kind: RefTokenKind
  public let value: String?
  public let id: String?
  public let text: String?

  public static func text(_ value: String) -> RefToken {
    RefToken(kind: .text, value: value, id: nil, text: nil)
  }

  public static func ref(_ kind: RefTokenKind, id: String, text: String) -> RefToken {
    RefToken(kind: kind, value: nil, id: id, text: text)
  }
}

/// Exact Swift mirror of `packages/app-ui/src/features/messages/model/remark-refs.ts`
/// and `reference-href.ts`. Guarded by `packages/shared/fixtures/markdown-refs.json`
/// in both Vitest and `swift test`.
public enum SilverhandRefScanner {
  public static let referencePrefix = "silverhand://"
  public static let entityNameMaxLength = 64

  // Exact same 6-branch grammar as `REF_RE` in `remark-refs.ts`:
  // 1: #conv:<16-char addressable id>
  // 2: #task:<positive int>
  // 3: #artifact:<positive int>
  // 4: @<handle>
  // 5: #<channel> (excluding #conv:, #task:, and #artifact:)
  // 6: #<11+> bare task number
  private static let refRegex: NSRegularExpression = {
    let pattern =
      #"(?:#conv:([A-Za-z0-9_-]{16})(?![A-Za-z0-9_-])"# +
      #"|#task:([1-9]\d*)(?!\w)"# +
      #"|#artifact:([1-9]\d*)(?!\w)"# +
      #"|@([a-zA-Z][a-zA-Z0-9_-]*)(?![A-Za-z0-9_-]|[A-Za-z0-9_.~-]*[/@])"# +
      #"|#(?!conv:|task:|artifact:)([a-zA-Z][a-zA-Z0-9_-]*)"# +
      #"|#((?:1[1-9]|[2-9]\d|[1-9]\d{2,}))(?!\w))"#
    return try! NSRegularExpression(pattern: pattern, options: [])
  }()

  private static let canonicalReferenceRegex: NSRegularExpression = {
    let pattern = #"^silverhand://(human|agent)/([a-zA-Z][a-zA-Z0-9_-]*)$"#
    return try! NSRegularExpression(pattern: pattern, options: [])
  }()

  public static func isReferenceScheme(_ href: String) -> Bool {
    guard href.count >= referencePrefix.count else { return false }
    return href.prefix(referencePrefix.count).lowercased() == referencePrefix
  }

  public struct CanonicalReference: Equatable, Sendable {
    public let kind: String // "human" | "agent"
    public let handle: String
  }

  public static func parseCanonicalReference(_ href: String) -> CanonicalReference? {
    let ns = href as NSString
    let full = NSRange(location: 0, length: ns.length)
    guard let match = canonicalReferenceRegex.firstMatch(in: href, options: [], range: full) else {
      return nil
    }
    let kind = ns.substring(with: match.range(at: 1))
    let handle = ns.substring(with: match.range(at: 2))
    guard handle.count <= entityNameMaxLength else { return nil }
    return CanonicalReference(kind: kind, handle: handle)
  }

  /// Splits plain prose text into text and live ref tokens using the exact
  /// boundary rules of `remark-refs.ts:pushSplit` + `canStartRef`.
  public static func scanText(
    _ text: String,
    resolveTasks: Bool = true
  ) -> [RefToken] {
    guard text.contains("@") || text.contains("#") else {
      return text.isEmpty ? [] : [.text(text)]
    }

    let ns = text as NSString
    let length = ns.length
    let matches = refRegex.matches(in: text, options: [], range: NSRange(location: 0, length: length))
    guard !matches.isEmpty else {
      return [.text(text)]
    }

    var out: [RefToken] = []
    var last = 0
    var lastRefEnd = -1
    var matchedAny = false

    func appendText(_ piece: String) {
      guard !piece.isEmpty else { return }
      if let prev = out.last, prev.kind == .text, let existing = prev.value {
        out[out.count - 1] = .text(existing + piece)
      } else {
        out.append(.text(piece))
      }
    }

    for match in matches {
      let fullRange = match.range(at: 0)
      let index = fullRange.location
      guard canStartRef(ns: ns, index: index, lastRefEnd: lastRefEnd) else {
        continue
      }

      matchedAny = true
      if index > last {
        appendText(ns.substring(with: NSRange(location: last, length: index - last)))
      }

      let refEnd = index + fullRange.length

      if match.range(at: 1).location != NSNotFound {
        let convId = ns.substring(with: match.range(at: 1))
        out.append(.ref(.conv, id: convId, text: "#conv:\(convId)"))
      } else if match.range(at: 2).location != NSNotFound {
        let taskNum = ns.substring(with: match.range(at: 2))
        if resolveTasks {
          out.append(.ref(.task, id: taskNum, text: "#task:\(taskNum)"))
        } else {
          appendText(ns.substring(with: fullRange))
        }
      } else if match.range(at: 3).location != NSNotFound {
        let artifactNum = ns.substring(with: match.range(at: 3))
        out.append(.ref(.artifact, id: artifactNum, text: "#artifact:\(artifactNum)"))
      } else if match.range(at: 4).location != NSNotFound {
        let handle = ns.substring(with: match.range(at: 4))
        out.append(.ref(.mention, id: handle, text: "@\(handle)"))
      } else if match.range(at: 5).location != NSNotFound {
        let channel = ns.substring(with: match.range(at: 5))
        out.append(.ref(.channel, id: channel, text: "#\(channel)"))
      } else if match.range(at: 6).location != NSNotFound {
        let bareNum = ns.substring(with: match.range(at: 6))
        if resolveTasks {
          out.append(.ref(.bareTask, id: bareNum, text: "#\(bareNum)"))
        } else {
          appendText(ns.substring(with: fullRange))
        }
      }

      last = refEnd
      lastRefEnd = refEnd
    }

    if !matchedAny {
      return [.text(text)]
    }
    if last < length {
      appendText(ns.substring(from: last))
    }
    return out
  }

  /// Mirrors `canStartRef` in `remark-refs.ts`:
  /// - Start of string: allowed
  /// - Preceded by `/`: allowed only when immediately preceded by another live ref
  /// - Otherwise: allowed iff preceding UTF-16 unit is not ASCII `\w` (`[A-Za-z0-9_]`)
  private static func canStartRef(ns: NSString, index: Int, lastRefEnd: Int) -> Bool {
    if index == 0 {
      return true
    }
    let prev = ns.character(at: index - 1)
    if prev == 0x2F { // '/'
      return lastRefEnd == index - 1
    }
    return !isAsciiWord(prev)
  }

  private static func isAsciiWord(_ codeUnit: unichar) -> Bool {
    (codeUnit >= 0x30 && codeUnit <= 0x39) // 0-9
      || (codeUnit >= 0x41 && codeUnit <= 0x5A) // A-Z
      || (codeUnit >= 0x61 && codeUnit <= 0x7A) // a-z
      || codeUnit == 0x5F // _
  }
}
