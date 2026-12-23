import Foundation

/// Builds the bounded `x-silverhand-client-info` JSON header reported by the iOS app
/// on authenticated HTTP and event-WS requests (`#task:3364`).
public enum ClientTelemetry {
  public static let headerName = "x-silverhand-client-info"
  private static let installationIdDefaultsKey = "silverhand.installation_id"

  private struct Payload: Encodable {
    let client_surface: String
    let deployment: String
    let app_version: String
    let build_commit: String
    let build_dirty: Bool
    let platform: String
    let arch: String
    let installation_id: String
    let desktop_api_epoch: Int
    let minimum_server_api_epoch: Int
  }

  /// Normalizes Apple marketing versions (`1.0` -> `1.0.0`) to the strict semver shape
  /// required by the server telemetry parser (`^\d{1,6}\.\d{1,6}\.\d{1,6}...`).
  public static func normalizedSemver(_ raw: String?) -> String? {
    guard let raw else {
      return nil
    }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.utf8.count <= 40 else {
      return nil
    }
    let parts = trimmed.split(separator: ".", omittingEmptySubsequences: false)
    if parts.count == 2, parts.allSatisfy(isNumericSegment) {
      let normalized = "\(parts[0]).\(parts[1]).0"
      return normalized.utf8.count <= 40 ? normalized : nil
    }
    if isValidSemver(trimmed) {
      return trimmed
    }
    return nil
  }

  public static func currentArch() -> String {
    #if arch(arm64)
      return "arm64"
    #elseif arch(x86_64)
      return "x64"
    #else
      return "unknown"
    #endif
  }

  public static func loadOrCreateInstallationId(defaults: UserDefaults = .standard) -> String {
    if let existing = defaults.string(forKey: installationIdDefaultsKey),
      UUID(uuidString: existing) != nil
    {
      return existing.lowercased()
    }
    let created = UUID().uuidString.lowercased()
    defaults.set(created, forKey: installationIdDefaultsKey)
    return created
  }

  public static func makeHeader(
    appVersion: String?,
    installationId: String,
    desktopApiEpoch: Int,
    minimumServerApiEpoch: Int,
    arch: String = currentArch()
  ) -> String? {
    guard let semver = normalizedSemver(appVersion),
      UUID(uuidString: installationId) != nil,
      minimumServerApiEpoch >= 0,
      desktopApiEpoch >= minimumServerApiEpoch
    else {
      return nil
    }
    let payload = Payload(
      client_surface: "ios",
      deployment: "remote-only",
      app_version: semver,
      build_commit: "dev",
      build_dirty: false,
      platform: "ios",
      arch: arch,
      installation_id: installationId.lowercased(),
      desktop_api_epoch: desktopApiEpoch,
      minimum_server_api_epoch: minimumServerApiEpoch
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(payload),
      data.count <= 1024
    else {
      return nil
    }
    return String(data: data, encoding: .utf8)
  }

  public static func makeDefaultHeader(
    contract: WireContract,
    bundle: Bundle = .main,
    defaults: UserDefaults = .standard
  ) -> String? {
    let rawVersion = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    guard normalizedSemver(rawVersion) != nil else {
      return nil
    }
    return makeHeader(
      appVersion: rawVersion,
      installationId: loadOrCreateInstallationId(defaults: defaults),
      desktopApiEpoch: contract.desktopApi,
      minimumServerApiEpoch: contract.desktopMinServer
    )
  }

  private static func isNumericSegment(_ segment: Substring) -> Bool {
    guard (1...6).contains(segment.count) else {
      return false
    }
    return segment.utf8.allSatisfy { $0 >= 48 && $0 <= 57 }
  }

  private static func isValidSuffix(_ suffix: Substring) -> Bool {
    guard (1...32).contains(suffix.count) else {
      return false
    }
    return suffix.utf8.allSatisfy { byte in
      (byte >= 48 && byte <= 57)
        || (byte >= 65 && byte <= 90)
        || (byte >= 97 && byte <= 122)
        || byte == 46
        || byte == 45
    }
  }

  private static func isValidSemver(_ value: String) -> Bool {
    let withoutBuild: Substring
    if let plus = value.firstIndex(of: "+") {
      let buildMeta = value[value.index(after: plus)...]
      guard isValidSuffix(buildMeta) else {
        return false
      }
      withoutBuild = value[..<plus]
    } else {
      withoutBuild = value[...]
    }
    let core: Substring
    if let dash = withoutBuild.firstIndex(of: "-") {
      let prerelease = withoutBuild[withoutBuild.index(after: dash)...]
      guard isValidSuffix(prerelease) else {
        return false
      }
      core = withoutBuild[..<dash]
    } else {
      core = withoutBuild
    }
    let parts = core.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count == 3 && parts.allSatisfy(isNumericSegment)
  }
}
