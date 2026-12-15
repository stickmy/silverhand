import Foundation
import XCTest

@testable import SilverhandNative

final class StagedUploadTests: XCTestCase {
  private var tempRoot: URL!

  override func setUpWithError() throws {
    tempRoot = FileManager.default.temporaryDirectory
      .appendingPathComponent("silverhand-staged-tests-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: tempRoot)
  }

  func testStageCopyRespectsMaxBytesAndReleasesCleanly() throws {
    let store = StagedUploadStore(rootURL: tempRoot.appendingPathComponent("staging", isDirectory: true))
    let source = tempRoot.appendingPathComponent("clip.mp4")
    let payload = Data(repeating: 0x42, count: 4096)
    try payload.write(to: source)

    // Oversized file is rejected before staging.
    XCTAssertThrowsError(try store.stage(copyingFrom: source, maxBytes: 2048)) { error in
      XCTAssertEqual(error as? StagedUploadError, .fileTooLarge(size: 4096, limit: 2048))
    }

    // In-limit file is staged by copy and resolvable by UUID ref.
    let staged = try store.stage(copyingFrom: source, maxBytes: 4096)
    XCTAssertEqual(staged.size, 4096)
    XCTAssertEqual(store.resolve(staged.ref), staged.url)
    XCTAssertEqual(try Data(contentsOf: staged.url), payload)

    // Path traversal / non-UUID refs are always rejected.
    XCTAssertNil(store.resolve("../clip.mp4"))
    XCTAssertNil(store.resolve("not-a-uuid"))

    // Releasing deletes the staged file.
    store.release([staged.ref])
    XCTAssertNil(store.resolve(staged.ref))
  }

  func testCleanupAllSweepsLeftovers() throws {
    let store = StagedUploadStore(rootURL: tempRoot.appendingPathComponent("staging", isDirectory: true))
    let staged = try store.stage(data: Data("hello".utf8), maxBytes: 1024)
    XCTAssertNotNil(store.resolve(staged.ref))

    store.cleanupAll()
    XCTAssertNil(store.resolve(staged.ref))
  }

  @MainActor
  func testStreamingMultipartUploadMatchesInMemoryFormatAndCleansTempBody() async throws {
    let store = StagedUploadStore(rootURL: tempRoot.appendingPathComponent("staging", isDirectory: true))
    let payload = Data((0..<150_000).map { UInt8($0 & 0xff) })
    let staged = try store.stage(data: payload)

    var capturedBody: Data?
    var capturedContentType: String?
    var capturedBodyURL: URL?

    let sessionStore = MemorySessionStore(
      record: SessionRecord(serverURL: "https://example.test", updatedAt: 1, token: "tok"))
    let session = try ClientSession(
      store: sessionStore,
      uploadFromFile: { request, bodyURL in
        capturedContentType = request.value(forHTTPHeaderField: "Content-Type")
        capturedBodyURL = bodyURL
        capturedBody = try Data(contentsOf: bodyURL)
        return HTTPResult(status: 201, data: Data(#"{"id":"att-1"}"#.utf8))
      })

    let result = try await session.upload(
      path: "/api/channels/c1/attachments",
      fields: [(name: "note", value: "demo")],
      files: [
        ClientSession.UploadFile(
          fieldName: "file", filename: "clip.mp4", contentType: "video/mp4", fileURL: staged.url)
      ])

    XCTAssertEqual(result["status"] as? Int, 201)
    XCTAssertTrue(capturedContentType?.hasPrefix("multipart/form-data; boundary=silverhand-") == true)
    let body = try XCTUnwrap(capturedBody)
    XCTAssertTrue(body.range(of: Data("filename=\"clip.mp4\"".utf8)) != nil)
    XCTAssertTrue(body.range(of: Data("Content-Type: video/mp4".utf8)) != nil)
    XCTAssertTrue(body.range(of: payload) != nil)
    let bodyURL = try XCTUnwrap(capturedBodyURL)
    XCTAssertEqual(bodyURL.deletingLastPathComponent(), StagedUploadStore.shared.rootURL)
    XCTAssertFalse(FileManager.default.fileExists(atPath: bodyURL.path))
  }

  @MainActor
  func testStreamingUploadAbortsWhenSessionChangesDuringMultipartWrite() async throws {
    let store = StagedUploadStore(rootURL: tempRoot.appendingPathComponent("staging", isDirectory: true))
    let payload = Data(repeating: 0x55, count: 1_000_000)
    let staged = try store.stage(data: payload)

    var uploadInvoked = false
    let sessionStore = MemorySessionStore(
      record: SessionRecord(serverURL: "https://old.example", updatedAt: 1, token: "old-tok"))
    let session = try ClientSession(
      store: sessionStore,
      uploadFromFile: { _, _ in
        uploadInvoked = true
        return HTTPResult(status: 401, data: Data())
      })

    let uploadTask = Task { @MainActor in
      try await session.upload(
        path: "/api/channels/c1/attachments",
        fields: [],
        files: [
          ClientSession.UploadFile(
            fieldName: "file", filename: "clip.mp4", contentType: "video/mp4", fileURL: staged.url)
        ])
    }
    // Let `upload` start on @MainActor and suspend at the detached multipart write,
    // then clear the profile mid-write to verify generation was captured before await.
    await Task.yield()
    _ = try session.clearProfile()
    do {
      _ = try await uploadTask.value
      XCTFail("Expected staleSession error")
    } catch let error as ClientError {
      guard case .staleSession = error else {
        XCTFail("Expected staleSession, got \(error)")
        return
      }
    }
    XCTAssertFalse(uploadInvoked)
  }
}

private final class MemorySessionStore: SessionStore {
  var record: SessionRecord?
  init(record: SessionRecord?) { self.record = record }
  func read() throws -> SessionRecord? { record }
  func write(_ record: SessionRecord?) throws { self.record = record }
  func clear() throws { record = nil }
}
