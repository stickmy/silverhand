import Foundation

public struct StagedUploadFile: Equatable, Sendable {
  public let ref: String
  public let url: URL
  public let size: Int

  public init(ref: String, url: URL, size: Int) {
    self.ref = ref
    self.url = url
    self.size = size
  }
}

public enum StagedUploadError: Error, Equatable {
  case fileTooLarge(size: Int, limit: Int)
  case unreadable
  case missingRef
}

/// Manages temporary on-disk copies of user-selected attachments on iOS so file
/// bytes never cross the JS bridge as base64. JS receives only metadata and an
/// opaque UUID `ref`, then asks native to stream the staged file directly into
/// a multipart upload and release the handle when done.
public final class StagedUploadStore: @unchecked Sendable {
  public static let shared = StagedUploadStore()

  public let rootURL: URL

  public init(rootURL: URL? = nil) {
    self.rootURL =
      rootURL
      ?? FileManager.default.temporaryDirectory
        .appendingPathComponent("silverhand-staged-uploads", isDirectory: true)
  }

  /// Sweeps any staged files left behind by a previous process run.
  public func cleanupAll() {
    let fm = FileManager.default
    try? fm.removeItem(at: rootURL)
    try? fm.createDirectory(at: rootURL, withIntermediateDirectories: true)
  }

  /// Stages an existing on-disk file by copying it without loading its contents
  /// into memory. Enforces `maxBytes` before copying when known.
  public func stage(copyingFrom sourceURL: URL, maxBytes: Int? = nil) throws -> StagedUploadFile {
    let fm = FileManager.default
    if let knownSize = Self.fileSize(at: sourceURL), let maxBytes, knownSize > maxBytes {
      throw StagedUploadError.fileTooLarge(size: knownSize, limit: maxBytes)
    }
    try fm.createDirectory(at: rootURL, withIntermediateDirectories: true)
    let ref = UUID().uuidString
    let destination = fileURL(for: ref)
    do {
      try fm.copyItem(at: sourceURL, to: destination)
    } catch {
      throw StagedUploadError.unreadable
    }
    guard let size = Self.fileSize(at: destination) else {
      try? fm.removeItem(at: destination)
      throw StagedUploadError.unreadable
    }
    if let maxBytes, size > maxBytes {
      try? fm.removeItem(at: destination)
      throw StagedUploadError.fileTooLarge(size: size, limit: maxBytes)
    }
    return StagedUploadFile(ref: ref, url: destination, size: size)
  }

  /// Stages in-memory bytes (camera capture, clipboard image) onto disk so the
  /// same handle-based upload path serves every composer entry point.
  public func stage(data: Data, maxBytes: Int? = nil) throws -> StagedUploadFile {
    if let maxBytes, data.count > maxBytes {
      throw StagedUploadError.fileTooLarge(size: data.count, limit: maxBytes)
    }
    let fm = FileManager.default
    try fm.createDirectory(at: rootURL, withIntermediateDirectories: true)
    let ref = UUID().uuidString
    let destination = fileURL(for: ref)
    do {
      try data.write(to: destination, options: .atomic)
    } catch {
      throw StagedUploadError.unreadable
    }
    return StagedUploadFile(ref: ref, url: destination, size: data.count)
  }

  /// Resolves an opaque UUID handle to its staged file URL, or `nil` if invalid
  /// or already released. Only strict UUID handles are accepted (no path traversal).
  public func resolve(_ ref: String) -> URL? {
    guard UUID(uuidString: ref) != nil else { return nil }
    let candidate = fileURL(for: ref)
    return FileManager.default.fileExists(atPath: candidate.path) ? candidate : nil
  }

  /// Deletes staged files for the given handles (best-effort).
  public func release(_ refs: [String]) {
    let fm = FileManager.default
    for ref in refs where UUID(uuidString: ref) != nil {
      try? fm.removeItem(at: fileURL(for: ref))
    }
  }

  private func fileURL(for ref: String) -> URL {
    rootURL.appendingPathComponent("\(ref).bin", isDirectory: false)
  }

  private static func fileSize(at url: URL) -> Int? {
    if let values = try? url.resourceValues(forKeys: [.fileSizeKey]), let size = values.fileSize {
      return size
    }
    if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let number = attrs[.size] as? NSNumber
    {
      return number.intValue
    }
    return nil
  }
}
