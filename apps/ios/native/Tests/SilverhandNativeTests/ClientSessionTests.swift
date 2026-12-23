import XCTest

@testable import SilverhandNative

private final class MemoryStore: SessionStore {
  var value: SessionRecord?
  var failWrites = false
  init(_ record: SessionRecord? = nil) { value = record }
  func read() throws -> SessionRecord? { value }
  func write(_ record: SessionRecord?) throws {
    if failWrites { throw ClientError.storage(-1) }
    value = record
  }
}

@MainActor
final class ClientSessionTests: XCTestCase {
  private let initial = SessionRecord(
    serverURL: "https://a.example", updatedAt: 1, token: "A-secret")
  private func response(_ status: Int = 200, _ json: String = "{}") -> HTTPResult {
    HTTPResult(status: status, data: Data(json.utf8))
  }
  private var info: HTTPResult {
    response(
      200, #"{"signup_enabled":true,"desktop_api":{"current_epoch":4,"minimum_client_epoch":4}}"#)
  }

  func testBundledDefaultNeverOverwritesSavedServerOrToken() throws {
    let empty = MemoryStore()
    let client = try ClientSession(store: empty, defaultServerURL: "https://silverhand.ai")
    XCTAssertEqual(try client.profile()["server_url"] as? String, "https://silverhand.ai")
    XCTAssertNil(empty.value, "Reading the bundled default must not persist or invent credentials")
    let saved = MemoryStore(initial)
    let restored = try ClientSession(store: saved, defaultServerURL: "https://silverhand.ai")
    XCTAssertEqual(try restored.profile()["server_url"] as? String, initial.serverURL)
    XCTAssertEqual(saved.value?.token, "A-secret")
  }

  func testNoBundledDefaultRequiresServerSelectionUnlessSaved() throws {
    let empty = MemoryStore()
    let client = try ClientSession(store: empty)
    XCTAssertTrue(try client.profile()["server_url"] is NSNull)
    XCTAssertNil(empty.value)
    let restored = try ClientSession(store: MemoryStore(initial))
    XCTAssertEqual(try restored.profile()["server_url"] as? String, initial.serverURL)
  }

  func testDefaultDiscoveryFailureNeverSendsLoginCredentials() async throws {
    var paths: [String] = []
    let client = try ClientSession(store: MemoryStore(), fetch: { request in
      paths.append(request.url!.path)
      return self.response(200, #"{"signup_enabled":true,"desktop_api":"invalid"}"#)
    }, defaultServerURL: "https://silverhand.ai")
    _ = try client.profile()
    do {
      _ = try await client.authenticate(action: "login", body: #"{"password":"never-send"}"#)
      XCTFail("Malformed discovery must block authentication")
    } catch {}
    XCTAssertEqual(paths.count, 1)
    XCTAssertFalse(paths.contains { $0.contains("login") })
  }

  func testOriginsAreHTTPSOnlyAndCanonical() throws {
    XCTAssertEqual(try ClientSession.origin("https://Example.com:443/"), "https://example.com")
    for url in [
      "http://localhost", "http://server.example", "https://user:pw@server.example",
      "https://server.example/api", "https://server.example?x=1", "https://server.example#fragment",
      "file:///tmp",
    ] {
      XCTAssertThrowsError(try ClientSession.origin(url), url)
    }
  }

  func testSwitchClearsBearerAndPersistsOneOriginBoundRecord() async throws {
    let store = MemoryStore(initial)
    let client = try ClientSession(store: store, fetch: { _ in self.info })
    _ = try await client.saveProfile("https://b.example")
    XCTAssertEqual(store.value?.serverURL, "https://b.example")
    XCTAssertNil(store.value?.token)
  }

  func testMalformedDiscoveryNeverChangesProfileOrBearer() async throws {
    let malformed = [
      #"{"signup_enabled":true,"desktop_api":"invalid"}"#,
      #"{"signup_enabled":1}"#,
      #"{"signup_enabled":true,"desktop_api":null}"#,
      #"{"signup_enabled":true,"desktop_api":{"current_epoch":true,"minimum_client_epoch":1}}"#,
      #"{"signup_enabled":true,"outbound_protocol_version":-1}"#,
      #"{"signup_enabled":true,"bind_address_scope":"invalid"}"#,
      #"{"signup_enabled":true,"features":null}"#,
      #"{"signup_enabled":true,"features":{"password_recovery_enabled":1}}"#,
      #"{"signup_enabled":true,"features":{"signup_enabled":"no"}}"#,
    ]
    for initialRecord in [initial, nil] {
      for json in malformed {
        let store = MemoryStore(initialRecord)
        let client = try ClientSession(store: store, fetch: { _ in self.response(200, json) })
        do {
          _ = try await client.saveProfile("https://b.example")
          XCTFail("Malformed discovery must fail: \(json)")
        } catch {}
        XCTAssertEqual(store.value, initialRecord)
      }
    }
  }

  func testDiscoveryAcceptsFeaturesAndOlderResponsesWithoutThem() async throws {
    for json in [
      #"{"signup_enabled":true}"#,
      #"{"signup_enabled":true,"features":{}}"#,
      #"{"signup_enabled":true,"features":{"signup_enabled":false,"password_recovery_enabled":true}}"#,
    ] {
      let store = MemoryStore(initial)
      let client = try ClientSession(store: store, fetch: { _ in self.response(200, json) })
      _ = try await client.saveProfile("https://b.example")
      XCTAssertEqual(store.value?.serverURL, "https://b.example", json)
    }
  }

  func testPasswordRecoveryIsAnonymousAndKeepsTheSession() async throws {
    let store = MemoryStore(initial)
    var seen: URLRequest?
    let client = try ClientSession(store: store, fetch: { request in
      seen = request
      return self.response(202, #"{"ok":true}"#)
    })
    let result = try await client.passwordRecovery(
      action: "request", body: #"{"email":"a@example.com"}"#)
    XCTAssertEqual(result["status"] as? Int, 202)
    XCTAssertEqual(seen?.url?.absoluteString, "https://a.example/auth/password-recovery/request")
    XCTAssertNil(seen?.value(forHTTPHeaderField: "Authorization"))
    XCTAssertEqual(store.value, initial)
    do {
      _ = try await client.passwordRecovery(action: "login", body: "{}")
      XCTFail("Only recovery actions are allowed")
    } catch {}
  }

  func testLateRecoveryResponseAfterServerSwitchIsRefused() async throws {
    let store = MemoryStore(initial)
    var continuation: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if request.url?.path == "/auth/password-recovery/reset" {
          return await withCheckedContinuation { continuation = $0 }
        }
        return self.info
      })
    let reset = Task { try await client.passwordRecovery(action: "reset", body: "{}") }
    while continuation == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    continuation?.resume(returning: response(200, #"{"ok":true}"#))
    do {
      _ = try await reset.value
      XCTFail("must reject a late recovery response")
    } catch {}
  }

  func testStorageFailureDoesNotCommitNewServer() async throws {
    let store = MemoryStore(initial)
    let client = try ClientSession(store: store, fetch: { _ in self.info })
    store.failWrites = true
    do {
      _ = try await client.saveProfile("https://b.example")
      XCTFail("must reject")
    } catch {}
    XCTAssertEqual(store.value, initial)
    XCTAssertEqual(try client.profile()["server_url"] as? String, initial.serverURL)
  }

  func testDelayedLoginCannotPersistTokenForNewOrigin() async throws {
    let store = MemoryStore(initial)
    var continuation: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if request.url?.path == "/auth/login" {
          return await withCheckedContinuation { continuation = $0 }
        }
        return self.info
      })
    let login = Task { try await client.authenticate(action: "login", body: "{}") }
    while continuation == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    continuation?.resume(
      returning: response(200, #"{"user_token":"late-secret","user":{"id":"A"}}"#))
    do {
      _ = try await login.value
      XCTFail("must reject stale login")
    } catch {}
    XCTAssertEqual(store.value?.serverURL, "https://b.example")
    XCTAssertNil(store.value?.token)
  }

  func testLate401DoesNotClearNewSession() async throws {
    let store = MemoryStore(initial)
    var continuation: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if request.url?.path == "/api/messages" {
          return await withCheckedContinuation { continuation = $0 }
        }
        if request.url?.path == "/auth/login" {
          return self.response(200, #"{"user_token":"B-secret","user":{"id":"B"}}"#)
        }
        return self.info
      })
    var invalidated = false
    client.onInvalidated = { invalidated = true }
    let pending = Task { try await client.proxy(path: "/api/messages") }
    while continuation == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    _ = try await client.authenticate(action: "login", body: "{}")
    continuation?.resume(returning: response(401))
    do {
      _ = try await pending.value
      XCTFail("must reject stale result")
    } catch {}
    XCTAssertEqual(store.value?.token, "B-secret")
    XCTAssertFalse(invalidated)
  }

  func testAuthenticationOnlyReturnsUserNotBearer() async throws {
    let store = MemoryStore(initial)
    let client = try ClientSession(
      store: store,
      fetch: { _ in
        self.response(
          200, #"{"user_token":"new-secret","user":{"id":"A","user_token":"nested-secret"}}"#)
      })
    let result = try await client.authenticate(action: "login", body: "{}")
    let wire = String(data: try JSONSerialization.data(withJSONObject: result), encoding: .utf8)!
    XCTAssertFalse(wire.contains("secret"))
    XCTAssertEqual(store.value?.token, "new-secret")
  }

  func testProxyRestrictsPathsAndReplacesCallerCredentials() async throws {
    let store = MemoryStore(initial)
    var requests: [URLRequest] = []
    let client = try ClientSession(
      store: store,
      fetch: { request in
        requests.append(request)
        return self.response()
      })
    for path in [
      "https://evil.example/api/me", "//evil.example/api/me", "/api/../auth/login",
      "/api/%2e%2e/auth/login", "/auth/login", "/api/\\evil",
    ] {
      do {
        _ = try await client.proxy(path: path)
        XCTFail(path)
      } catch {}
    }
    XCTAssertTrue(requests.isEmpty)
    _ = try await client.proxy(
      path: "/api/me",
      headers: [
        "Authorization": "Bearer injected", "Cookie": "injected", "Origin": "https://evil.example",
        "Idempotency-Key": "create-1",
      ])
    XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Authorization"), "Bearer A-secret")
    XCTAssertNil(requests.last?.value(forHTTPHeaderField: "Cookie"))
    XCTAssertNil(requests.last?.value(forHTTPHeaderField: "Origin"))
    XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Idempotency-Key"), "create-1")
  }

  func testDownloadKeepsProxyBoundariesAndReturnsTheBody() async throws {
    let store = MemoryStore(initial)
    var requests: [URLRequest] = []
    var status = 200
    let client = try ClientSession(
      store: store,
      fetch: { request in
        requests.append(request)
        return HTTPResult(status: status, data: Data([1, 2, 3]))
      })
    for path in ["https://evil.example/api/attachments/a", "/api/../auth/login", "/auth/login"] {
      do {
        _ = try await client.download(path: path)
        XCTFail(path)
      } catch {}
    }
    XCTAssertTrue(requests.isEmpty)
    let body = try await client.download(path: "/api/attachments/a")
    XCTAssertEqual(body, Data([1, 2, 3]))
    XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "Authorization"), "Bearer A-secret")
    status = 404
    do {
      _ = try await client.download(path: "/api/attachments/a")
      XCTFail("a failed read has no body to show")
    } catch {}
    status = 401
    _ = try? await client.download(path: "/api/attachments/a")
    XCTAssertNil(store.value?.token)
  }

  func testPasswordSuccessInvalidatesButFailureKeepsSession() async throws {
    let store = MemoryStore(initial)
    var status = 400
    let client = try ClientSession(store: store, fetch: { _ in self.response(status) })
    var invalidations = 0
    client.onInvalidated = { invalidations += 1 }
    _ = try await client.proxy(path: "/api/me/password", method: "POST", body: "{}")
    XCTAssertEqual(store.value?.token, "A-secret")
    status = 200
    _ = try await client.proxy(path: "/api/me/password", method: "POST", body: "{}")
    XCTAssertNil(store.value?.token)
    XCTAssertEqual(invalidations, 1)
  }

  func testDeletionFailureBlocksFurtherRequests() async throws {
    let store = MemoryStore(initial)
    let client = try ClientSession(store: store, fetch: { _ in self.response(401) })
    store.failWrites = true
    do {
      _ = try await client.proxy(path: "/api/me")
      XCTFail("cleanup must fail")
    } catch {}
    do {
      _ = try await client.proxy(path: "/api/me")
      XCTFail("stale disk token must not rehydrate")
    } catch {}
    XCTAssertThrowsError(try client.profile())
  }

  func testTransientValidationFailurePreservesCredential() async throws {
    let store = MemoryStore(initial)
    let client = try ClientSession(
      store: store,
      fetch: { request in request.url?.path == "/api/server/info" ? self.info : self.response(503) }
    )
    _ = try await client.authState()
    XCTAssertEqual(store.value?.token, "A-secret")
  }

  func testLogoutPinsRemoteRequestToOldServer() async throws {
    let store = MemoryStore(initial)
    var request: URLRequest?
    var continuation: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { input in
        if input.url?.path == "/auth/logout" {
          request = input
          return await withCheckedContinuation { continuation = $0 }
        }
        return self.info
      })
    let logout = Task { try await client.logout() }
    while continuation == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    continuation?.resume(returning: response())
    try await logout.value
    XCTAssertEqual(request?.url?.host, "a.example")
    XCTAssertEqual(request?.value(forHTTPHeaderField: "Authorization"), "Bearer A-secret")
    XCTAssertNil(store.value?.token)
  }

  func testUploadKeepsProxyBoundariesAndEncodesTheForm() async throws {
    let store = MemoryStore(initial)
    var requests: [URLRequest] = []
    var status = 201
    let client = try ClientSession(
      store: store,
      fetch: { request in
        requests.append(request)
        return self.response(status)
      })
    let file = ClientSession.UploadFile(
      fieldName: "file", filename: "a\"b.png", contentType: "image/png", data: Data([1, 2]))
    for path in ["/auth/login", "/api/../auth/login", "https://evil.example/api/x"] {
      do {
        _ = try await client.upload(path: path, fields: [], files: [file])
        XCTFail(path)
      } catch {}
    }
    XCTAssertTrue(requests.isEmpty)

    _ = try await client.upload(
      path: "/api/agents/a/direct-messages", fields: [("payload", "{}")], files: [file])
    let sent = try XCTUnwrap(requests.last)
    XCTAssertEqual(sent.httpMethod, "POST")
    XCTAssertEqual(sent.url?.host, "a.example")
    XCTAssertEqual(sent.value(forHTTPHeaderField: "Authorization"), "Bearer A-secret")
    let type = try XCTUnwrap(sent.value(forHTTPHeaderField: "Content-Type"))
    let boundary = try XCTUnwrap(type.components(separatedBy: "boundary=").last)
    let body = try XCTUnwrap(sent.httpBody)
    let text = String(decoding: body, as: UTF8.self)
    XCTAssertTrue(text.hasPrefix("--\(boundary)\r\n"))
    XCTAssertTrue(text.contains("name=\"payload\"\r\n\r\n{}\r\n"))
    XCTAssertTrue(text.contains("filename=\"a%22b.png\"\r\nContent-Type: image/png\r\n\r\n"))
    XCTAssertTrue(body.range(of: Data([1, 2, 13, 10])) != nil)
    XCTAssertTrue(text.hasSuffix("--\(boundary)--\r\n"))

    status = 401
    _ = try await client.upload(path: "/api/x", fields: [], files: [file])
    XCTAssertNil(store.value?.token)
  }

  func testLateUploadResultIsRejectedAfterSessionChange() async throws {
    let store = MemoryStore(initial)
    var continuation: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if request.url?.path == "/api/upload" {
          return await withCheckedContinuation { continuation = $0 }
        }
        return self.info
      })
    let pending = Task { try await client.upload(path: "/api/upload", fields: [], files: []) }
    while continuation == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    continuation?.resume(returning: response(401))
    do {
      _ = try await pending.value
      XCTFail("must reject stale result")
    } catch {}
  }

  func testAuthStateFetchesServerInfoAndMeInParallel() async throws {
    let store = MemoryStore(initial)
    var infoCont: CheckedContinuation<HTTPResult, Never>?
    var meCont: CheckedContinuation<HTTPResult, Never>?
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if request.url?.path == "/api/server/info" {
          return await withCheckedContinuation { infoCont = $0 }
        }
        if request.url?.path == "/api/me" {
          return await withCheckedContinuation { meCont = $0 }
        }
        XCTFail("unexpected path: \(request.url?.path ?? "")")
        return self.response(500)
      })
    let pending = Task { try await client.authState() }
    while infoCont == nil || meCont == nil {
      await Task.yield()
    }
    // Both requests are in flight simultaneously before either resolves.
    infoCont?.resume(returning: info)
    meCont?.resume(returning: response(200, #"{"id":"u1"}"#))
    let result = try await pending.value
    XCTAssertEqual(result["serverUrl"] as? String, initial.serverURL)
    XCTAssertEqual((result["me"] as? [String: Any])?["status"] as? Int, 200)
  }

  func testPrewarmedAuthStateIsReusedOnceAndDefersInvalidationUntilConsumed() async throws {
    let store = MemoryStore(initial)
    var calls = 0
    var invalidations = 0
    let client = try ClientSession(
      store: store,
      fetch: { request in
        calls += 1
        return request.url?.path == "/api/server/info" ? self.info : self.response(401)
      })
    client.onInvalidated = { invalidations += 1 }
    client.prewarmAuthState()
    // Let the prewarmed task finish before authState() consumes it.
    for _ in 0..<10 { await Task.yield() }
    XCTAssertEqual(calls, 2)
    XCTAssertEqual(invalidations, 0, "401 cleanup must wait until JS calls authState()")
    XCTAssertEqual(store.value?.token, "A-secret")

    let result = try await client.authState()
    XCTAssertEqual(calls, 2, "authState() must reuse the prewarmed result without refetching")
    XCTAssertEqual((result["me"] as? [String: Any])?["status"] as? Int, 401)
    XCTAssertEqual(invalidations, 1)
    XCTAssertNil(store.value?.token)
  }

  func testPrewarmedAuthStateIsDiscardedAfterServerSwitch() async throws {
    let store = MemoryStore(initial)
    var infoCont: CheckedContinuation<HTTPResult, Never>?
    var hosts: [String] = []
    let client = try ClientSession(
      store: store,
      fetch: { request in
        if let host = request.url?.host { hosts.append(host) }
        if request.url?.host == "a.example", request.url?.path == "/api/server/info" {
          return await withCheckedContinuation { infoCont = $0 }
        }
        return self.info
      })
    client.prewarmAuthState()
    while infoCont == nil { await Task.yield() }
    _ = try await client.saveProfile("https://b.example")
    infoCont?.resume(returning: info)

    let state = try await client.authState()
    XCTAssertEqual(state["serverUrl"] as? String, "https://b.example")
    XCTAssertTrue(hosts.contains("b.example"))
  }

  func testClientTelemetryNormalizesVersionAndAttachesHeader() async throws {
    XCTAssertEqual(ClientTelemetry.normalizedSemver("1.0"), "1.0.0")
    XCTAssertEqual(ClientTelemetry.normalizedSemver("1.2.3"), "1.2.3")
    XCTAssertEqual(ClientTelemetry.normalizedSemver("1.2.3-beta.1"), "1.2.3-beta.1")
    XCTAssertNil(ClientTelemetry.normalizedSemver("invalid"))
    XCTAssertNil(ClientTelemetry.normalizedSemver(""))

    let header = try XCTUnwrap(
      ClientTelemetry.makeHeader(
        appVersion: "1.0",
        installationId: "3F2504E0-4F89-41D3-9A0C-0305E82C3301",
        desktopApiEpoch: 4,
        minimumServerApiEpoch: 4,
        arch: "arm64"
      )
    )
    let json = try XCTUnwrap(
      JSONSerialization.jsonObject(with: Data(header.utf8)) as? [String: Any]
    )
    XCTAssertEqual(json["client_surface"] as? String, "ios")
    XCTAssertEqual(json["deployment"] as? String, "remote-only")
    XCTAssertEqual(json["platform"] as? String, "ios")
    XCTAssertEqual(json["app_version"] as? String, "1.0.0")
    XCTAssertEqual(json["arch"] as? String, "arm64")
    XCTAssertEqual(json["installation_id"] as? String, "3f2504e0-4f89-41d3-9a0c-0305e82c3301")
    XCTAssertEqual(json["desktop_api_epoch"] as? Int, 4)
    XCTAssertEqual(json["minimum_server_api_epoch"] as? Int, 4)

    var seenHeader: String?
    let client = try ClientSession(
      store: MemoryStore(initial),
      fetch: { request in
        seenHeader = request.value(forHTTPHeaderField: ClientTelemetry.headerName)
        return self.info
      },
      clientInfoHeader: header
    )
    _ = try await client.serverInfo()
    XCTAssertEqual(seenHeader, header)
  }
}
