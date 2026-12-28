import CoreGraphics
import Foundation
import ImageIO
import Observation
import XinuProtocol
import XinuSync

/// The owner's look at one camera: a tap, what it shows, and its end. Nothing of it is kept, and it does not begin by
/// itself. The server ends it in any case; this only makes that visible.
@MainActor @Observable
final class CameraLook {
  enum State: Equatable {
    case idle, opening, showing
    /// With a sentence on why.
    case over(String)
  }

  private(set) var state = State.idle
  private(set) var picture: CGImage?
  var isOn: Bool { state == .opening || state == .showing }

  @ObservationIgnored private let host: any HouseHost
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let speaker: any LookSound
  @ObservationIgnored private let view = UUID().uuidString.lowercased()
  @ObservationIgnored private var now: (id: String, work: [Task<Void, Never>])?

  /// So often the server is told that the view is open. It waits for 5 seconds.
  static let beat: Duration = .seconds(2)
  /// The longer side of what is drawn. A small file can name a size that no memory holds.
  nonisolated static let side = 1920

  init(
    host: any HouseHost, clock: any Clock<Duration> = ContinuousClock(),
    speaker: any LookSound = LookSpeaker()
  ) {
    self.host = host
    self.clock = clock
    self.speaker = speaker
  }

  /// The owner's tap, on the camera as this tile shows it.
  func begin(_ part: HousePart) {
    guard let camera = part.look, camera.picture else { return }
    end()
    guard let screen = host.lookScreen else {
      state = .over("The live connection isn’t ready. Tap once more.")
      return
    }
    let id = UUID().uuidString.lowercased()
    // It listens before it asks: a picture can come before the answer.
    let frames = host.frames(of: id) { [weak self] over in
      self?.close(id, Self.state(after: over ?? .unseen))
    }
    state = .opening
    now = (
      id,
      [
        Task { await ask(id, part.id, camera.rev, screen) },
        Task { await show(id, frames) },
      ]
    )
  }

  /// The view has closed, the app is not in front any more, or the owner has seen enough.
  func end() {
    guard let id = now?.id else { return }
    close(id, .idle)
    Task { [host] in await host.endLook(id) }
  }

  private func ask(_ id: String, _ part: PartId, _ rev: Int, _ screen: String) async {
    guard now?.id == id else { return }
    do {
      let answer = try await host.look(part, rev: rev, view: view, id: id, screen: screen)
      if let refused = answer.refused { return close(id, .over(Self.words(refused))) }
      guard answer.id == id, let until = answer.until, let at = await host.lookTime(), at >= 0
      else { return close(id, .over(Self.lost)) }
      guard now?.id == id else { return }
      guard until > at else { return close(id, Self.state(after: .time)) }
      // The heartbeat can still be waiting for an answer when the look expires.
      now?.work.append(Task { await heartbeat(id) })
      try await clock.sleep(for: .milliseconds(min(until - at, 300_000)))
      close(id, Self.state(after: .time))
    } catch {
      return close(id, .over(Self.words(error)))
    }
  }

  private func heartbeat(_ id: String) async {
    while (try? await clock.sleep(for: Self.beat)) != nil, now?.id == id {
      // Without a word back nobody knows whether it goes on, and an old picture must not pass for one of now.
      do { try await host.keepLooking(id) } catch { return close(id, .over(Self.lost)) }
    }
  }

  private func show(_ id: String, _ frames: AsyncStream<HouseFrame>) async {
    for await frame in frames {
      guard now?.id == id else { return }
      if let over = frame.over { return close(id, Self.state(after: over)) }
      if let sound = frame.sound.flatMap({ Data(base64Encoded: $0) }) { speaker.play(sound) }
      guard let data = frame.picture.flatMap({ Data(base64Encoded: $0) }),
        let image = await Self.image(data), now?.id == id
      else { continue }
      (picture, state) = (image, .showing)
    }
    close(id, .over(Self.lost))
  }

  private func close(_ id: String, _ state: State) {
    guard let now, now.id == id else { return }
    self.now = nil
    for task in now.work { task.cancel() }
    speaker.stop()
    (picture, self.state) = (nil, state)
  }

  /// No larger than a screen, whatever the file says of itself.
  @concurrent nonisolated private static func image(_ data: Data) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: side, kCGImageSourceShouldCacheImmediately: true,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  // MARK: Words

  private static let lost = "The connection was gone for a moment."
  private static let another = "The camera was changed. Tap once more."
  private static let away = "The server is not at home."
  private static let silent = "The camera did not answer."

  static func state(after over: HouseFrame.Over) -> State {
    switch over {
    case .closed, .device: .idle
    case .time: .over("Your 5 minutes are over.")
    case .unseen: .over(lost)
    case .changed: .over(another)
    case .camera: .over(silent)
    case .away: .over(away)
    case .unknown: .over("It has ended.")
    }
  }

  private static func words(_ refused: HouseLookAnswer.Refused) -> String {
    refused == .conflict ? another : "That took too long. Tap once more."
  }

  private static func words(_ error: any Error) -> String {
    switch error {
    case HouseError.notSent: "Not sent: no way to the server."
    case HouseError.refused(.houseNotHome): away
    default: silent
    }
  }
}
