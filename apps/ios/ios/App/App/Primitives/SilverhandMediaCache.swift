import AVFoundation
import AVKit
import Foundation
import SilverhandNative
import UIKit

/// Two-level (memory + Caches disk) authenticated media & Mermaid diagram cache.
/// Fetches avatars and image attachments directly via `ClientSession.download(path:)`
/// so binary media never crosses the JS Capacitor bridge as base64.
@MainActor
final class SilverhandMediaCache {
  static let shared = SilverhandMediaCache()

  var download: (@Sendable (String) async throws -> Data)?
  var authorizedMediaRequest: (@MainActor (String) throws -> ClientSession.AuthorizedMediaRequest)?

  private let memory = NSCache<NSString, UIImage>()
  private let mermaidMemory = NSCache<NSString, UIImage>()
  private var inFlight: [String: Task<UIImage?, Never>] = [:]
  private let diskDir: URL

  private init() {
    memory.countLimit = 300
    memory.totalCostLimit = 64 * 1024 * 1024
    mermaidMemory.countLimit = 64
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSTemporaryDirectory())
    diskDir = caches.appendingPathComponent("silverhand-media", isDirectory: true)
    try? FileManager.default.createDirectory(at: diskDir, withIntermediateDirectories: true)
  }

  func cachedImage(for path: String) -> UIImage? {
    memory.object(forKey: path as NSString)
  }

  func loadImage(path: String) async -> UIImage? {
    if let hit = memory.object(forKey: path as NSString) {
      return hit
    }
    if let existing = inFlight[path] {
      return await existing.value
    }

    let fetcher = download
    let fileURL = diskFileURL(for: path)
    let task = Task<UIImage?, Never> {
      // 1. Check disk cache on background thread
      if let diskImage = await Task.detached(priority: .userInitiated, operation: { () -> UIImage? in
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return UIImage(data: data)
      }).value {
        return diskImage
      }

      // 2. Fetch via authenticated ClientSession
      guard let fetcher else { return nil }
      do {
        let data = try await fetcher(path)
        let image = await Task.detached(priority: .userInitiated) { () -> UIImage? in
          try? data.write(to: fileURL, options: .atomic)
          return UIImage(data: data)
        }.value
        return image
      } catch {
        return nil
      }
    }

    inFlight[path] = task
    let image = await task.value
    inFlight.removeValue(forKey: path)
    if let image {
      let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
      memory.setObject(image, forKey: path as NSString, cost: max(1, cost))
    }
    return image
  }

  func cachedMermaid(source: String, dark: Bool) -> UIImage? {
    mermaidMemory.object(forKey: mermaidKey(source: source, dark: dark) as NSString)
  }

  func renderMermaid(source: String, dark: Bool) async -> UIImage? {
    let key = mermaidKey(source: source, dark: dark)
    if let hit = mermaidMemory.object(forKey: key as NSString) {
      return hit
    }
    let scale = UIScreen.main.scale
    let rendered = await Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let result = try? MessageMermaidEngine.renderPNG(source: source, dark: dark, scale: scale) else {
        return nil
      }
      return UIImage(data: result.pngData, scale: scale)
    }.value
    if let rendered {
      mermaidMemory.setObject(rendered, forKey: key as NSString)
    }
    return rendered
  }

  func cachedVideoThumbnail(for path: String) -> UIImage? {
    memory.object(forKey: "vthumb:\(path)" as NSString)
  }

  /// Generates and caches a first-frame thumbnail for an authenticated video
  /// attachment using AVURLAsset over HTTP Range streaming (never downloads the
  /// full file).
  func loadVideoThumbnail(path: String) async -> UIImage? {
    let cacheKey = "vthumb:\(path)"
    if let hit = memory.object(forKey: cacheKey as NSString) {
      return hit
    }
    if let existing = inFlight[cacheKey] {
      return await existing.value
    }
    guard let request = try? authorizedMediaRequest?(path) else {
      return nil
    }
    let fileURL = diskFileURL(for: cacheKey)
    let task = Task<UIImage?, Never> {
      if let diskImage = await Task.detached(priority: .userInitiated, operation: { () -> UIImage? in
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return UIImage(data: data)
      }).value {
        return diskImage
      }
      let generated: UIImage? = await Task.detached(priority: .utility) { () -> UIImage? in
        let asset = AVURLAsset(
          url: request.url,
          options: ["AVURLAssetHTTPHeaderFieldsKey": request.headers]
        )
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 640, height: 360)
        let cgImage: CGImage?
        if #available(iOS 16.0, *) {
          cgImage = try? await generator.image(at: .zero).image
        } else {
          cgImage = try? generator.copyCGImage(at: .zero, actualTime: nil)
        }
        guard let cgImage else {
          return nil
        }
        let image = UIImage(cgImage: cgImage)
        if let jpeg = image.jpegData(compressionQuality: 0.75) {
          try? jpeg.write(to: fileURL, options: .atomic)
        }
        return image
      }.value
      return generated
    }
    inFlight[cacheKey] = task
    let image = await task.value
    inFlight.removeValue(forKey: cacheKey)
    if let image {
      let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
      memory.setObject(image, forKey: cacheKey as NSString, cost: max(1, cost))
    }
    return image
  }

  func clearMemory() {
    memory.removeAllObjects()
    mermaidMemory.removeAllObjects()
    SilverhandInlineAudioPlayer.shared.stop()
  }

  private func mermaidKey(source: String, dark: Bool) -> String {
    "\(dark ? "d" : "l"):\(source.hashValue):\(source.count)"
  }

  private func diskFileURL(for path: String) -> URL {
    // Deterministic filename safe for filesystem
    var hash: UInt64 = 14695981039346656037
    for byte in path.utf8 {
      hash ^= UInt64(byte)
      hash &*= 1099511628211
    }
    return diskDir.appendingPathComponent(String(format: "%016llx.bin", hash))
  }
}

/// Shared single-active inline audio player for message stream audio cards.
/// Streams directly via authenticated `AVURLAsset` HTTP Range requests.
@MainActor
final class SilverhandInlineAudioPlayer {
  struct Snapshot {
    let activePath: String?
    let isPlaying: Bool
    let failed: Bool
    let currentSeconds: Double
    let durationSeconds: Double
  }

  static let shared = SilverhandInlineAudioPlayer()

  private var player: AVPlayer?
  private var activePath: String?
  private var isPlaying = false
  private var failed = false
  private var currentSeconds: Double = 0
  private var durationSeconds: Double = 0
  private var timeObserver: Any?
  private var endObserver: NSObjectProtocol?
  private var failObserver: NSObjectProtocol?
  private var statusObservation: NSKeyValueObservation?
  private var listeners: [UUID: (Snapshot) -> Void] = [:]

  private init() {}

  func snapshot() -> Snapshot {
    Snapshot(
      activePath: activePath,
      isPlaying: isPlaying,
      failed: failed,
      currentSeconds: currentSeconds,
      durationSeconds: durationSeconds
    )
  }

  func addListener(_ handler: @escaping (Snapshot) -> Void) -> UUID {
    let id = UUID()
    listeners[id] = handler
    handler(snapshot())
    return id
  }

  func removeListener(_ id: UUID) {
    listeners.removeValue(forKey: id)
  }

  func toggle(path: String) {
    if activePath == path, !failed, let player {
      if isPlaying {
        player.pause()
        isPlaying = false
        emit()
      } else {
        configureAudioSession()
        if durationSeconds > 0, currentSeconds >= durationSeconds - 0.15 {
          player.seek(to: .zero)
          currentSeconds = 0
        }
        player.play()
        isPlaying = true
        emit()
      }
      return
    }
    start(path: path)
  }

  func seek(path: String, fraction: Double) {
    guard activePath == path, !failed, let player, durationSeconds.isFinite, durationSeconds > 0 else {
      return
    }
    let clamped = min(max(fraction, 0), 1)
    let target = clamped * durationSeconds
    currentSeconds = target
    player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
    emit()
  }

  func stop() {
    tearDownPlayer()
    activePath = nil
    isPlaying = false
    failed = false
    currentSeconds = 0
    durationSeconds = 0
    emit()
  }

  private func start(path: String) {
    tearDownPlayer()
    guard let req = try? SilverhandMediaCache.shared.authorizedMediaRequest?(path) else {
      activePath = path
      isPlaying = false
      failed = true
      currentSeconds = 0
      durationSeconds = 0
      emit()
      return
    }
    configureAudioSession()
    let asset = AVURLAsset(url: req.url, options: ["AVURLAssetHTTPHeaderFieldsKey": req.headers])
    let item = AVPlayerItem(asset: asset)
    let newPlayer = AVPlayer(playerItem: item)
    player = newPlayer
    activePath = path
    isPlaying = true
    failed = false
    currentSeconds = 0
    durationSeconds = 0

    statusObservation = item.observe(\.status, options: [.new]) { [weak self] observedItem, _ in
      guard observedItem.status == .failed else { return }
      Task { @MainActor [weak self] in
        guard let self, self.activePath == path else { return }
        self.isPlaying = false
        self.failed = true
        self.emit()
      }
    }

    failObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemFailedToPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self, self.activePath == path else { return }
        self.isPlaying = false
        self.failed = true
        self.emit()
      }
    }

    timeObserver = newPlayer.addPeriodicTimeObserver(
      forInterval: CMTime(seconds: 0.25, preferredTimescale: 600),
      queue: .main
    ) { [weak self] time in
      Task { @MainActor [weak self] in
        guard let self, self.activePath == path else { return }
        let sec = time.seconds
        if sec.isFinite, sec >= 0 { self.currentSeconds = sec }
        if let dur = self.player?.currentItem?.duration.seconds, dur.isFinite, dur > 0 {
          self.durationSeconds = dur
        }
        self.emit()
      }
    }

    endObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self, self.activePath == path else { return }
        self.isPlaying = false
        self.currentSeconds = self.durationSeconds
        self.emit()
      }
    }

    newPlayer.play()
    emit()
  }

  private func tearDownPlayer() {
    statusObservation?.invalidate()
    statusObservation = nil
    if let player, let timeObserver {
      player.removeTimeObserver(timeObserver)
    }
    timeObserver = nil
    if let endObserver {
      NotificationCenter.default.removeObserver(endObserver)
    }
    endObserver = nil
    if let failObserver {
      NotificationCenter.default.removeObserver(failObserver)
    }
    failObserver = nil
    player?.pause()
    player = nil
  }

  private func configureAudioSession() {
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default)
    try? session.setActive(true)
  }

  private func emit() {
    let snap = snapshot()
    for handler in listeners.values {
      handler(snap)
    }
  }
}

/// Presents native AVPlayerViewController streaming an authenticated media attachment.
@MainActor
enum MediaPreviewController {
  private final class DismissTrackingPlayerViewController: AVPlayerViewController {
    var onDismiss: (() -> Void)?

    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      if isBeingDismissed || presentingViewController == nil {
        player?.pause()
        let callback = onDismiss
        onDismiss = nil
        callback?()
      }
    }
  }

  static func present(
    request: ClientSession.AuthorizedMediaRequest,
    from host: UIViewController,
    onDismiss: @escaping () -> Void
  ) {
    SilverhandInlineAudioPlayer.shared.stop()
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .moviePlayback)
    try? session.setActive(true)

    let asset = AVURLAsset(
      url: request.url,
      options: ["AVURLAssetHTTPHeaderFieldsKey": request.headers]
    )
    let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    let controller = DismissTrackingPlayerViewController()
    controller.player = player
    controller.onDismiss = onDismiss
    host.present(controller, animated: true) {
      player.play()
    }
  }
}
