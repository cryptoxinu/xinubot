import CoreGraphics
import Foundation
import ImageIO
import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

/// Brings a view to the screen and its taps to the daemon. What is on this device is shown at once, whatever the
/// connection does.
@MainActor @Observable
final class ViewReader {
  private(set) var model: KitModel
  /// Neither the daemon nor this device has it.
  private(set) var isMissing = false
  /// Asked for in full size.
  var picture: Sha256?

  @ObservationIgnored private let id: ViewId
  @ObservationIgnored private let card: CardRecord
  @ObservationIgnored private let stage: Stage
  /// The newest revision that anybody told of.
  @ObservationIgnored private var wanted: Int
  @ObservationIgnored private var shown = 0
  @ObservationIgnored private var images: [Sha256: CGImage] = [:]
  @ObservationIgnored private var saving: Task<Void, Never>?

  /// How long the offer to undo a change stands (rule 20).
  private static let undoTime: Duration = .seconds(30)

  init(_ body: ViewCard, _ context: CardContext) {
    id = body.viewId
    wanted = body.rev
    card = context.card
    stage = context.stage
    model = KitModel(KitView(id: body.viewId, rev: 0, title: "", blocks: []))
    model.freshness = .waiting(nil)
  }

  /// Shows the copy of this device, then every newer revision, as long as somebody looks.
  func follow(_ rev: Int) async {
    wanted = max(wanted, rev)
    if shown == 0, let kept = await stage.host.keptView(id) {
      model = KitModel(kept.view, state: kept.state)
      shown = kept.view.rev
      if shown < wanted { model.freshness = .old(.notRefreshed) }
    }
    if shown < wanted { await load() }
    for await latest in stage.host.revisions(of: id) {
      guard let latest, latest > shown else { continue }
      wanted = max(wanted, latest)
      await load()
    }
  }

  func read() { Task { await load() } }

  private func load() async {
    do {
      let answer = try await stage.host.view(id, rev: wanted, in: card.threadId)
      isMissing = false
      model.said = nil
      if shown == 0 {
        model = KitModel(answer.view, state: Self.object(answer.state))
      } else {
        // What the owner holds or types stays: only what changed moves.
        model.take(answer.view)
      }
      shown = answer.view.rev
      model.freshness = .fresh
      offerUndo(answer.changed)
    } catch is CancellationError {} catch {
      if shown == 0 { isMissing = true } else { model.freshness = .old(.cannotReach) }
    }
  }

  private static func object(_ value: JSONValue?) -> JSONObject {
    if case .object(let fields)? = value { fields } else { [:] }
  }

  private func offerUndo(_ change: ViewLastChange?) {
    guard let change else {
      model.changed = nil
      return
    }
    let left = Self.undoTime - .milliseconds(max(0, Date.now.millis - change.at))
    guard left > .zero else { return }
    model.changed = change.line
    Task {
      try? await Task.sleep(for: left)
      if model.changed == change.line { model.changed = nil }
    }
  }

  // MARK: Taps

  func take(_ outgoing: KitOutgoing) {
    switch outgoing {
    case .open: break
    case .picture(let sha): picture = sha
    case .copy(let words): Compat.copy(words)
    case .retry: read()
    case .undo:
      model.changed = nil
      perform(card.answer("undo_change", ["rev": .integer(Int64(shown))]))
    case .ask(let act), .step(let act): Task { await send(act) }
    // The rows of other lanes take changes from L90b on.
    case .record: stage.problem = Words.refusal(.unsupported)
    }
  }

  private func perform(_ effect: ActionEffect) {
    Task { await stage.perform(effect, card: card) }
  }

  /// Now, where the daemon listens, so that the card can say that the bot is still at the last tap. Else it waits in
  /// the outbox like everything the owner does.
  private func send(_ act: KitAct) async {
    let tap = Mutation(
      kind: .other, route: "POST /views/\(id)/act",
      body: [
        "rev": .integer(Int64(act.rev)), "action": .string(act.action),
        "values": .object(act.values),
      ], threadId: card.threadId, cardId: card.id)
    do {
      guard stage.host.link.isLive else {
        try await stage.host.queue(tap)
        // The frame of the card says that it waits.
        model.said = nil
        return
      }
      let answer = try await stage.host.now(tap)
      let taken = try JSONDecoder().decode(ViewActAnswer.self, from: JSONEncoder().encode(answer))
      model.said = taken.held.map(Self.words)
    } catch DaemonError.refused(let body) where body.code == .conflict {
      // The view changed under the finger. The new one is shown, and nothing was asked.
      stage.problem = Words.refusal(.conflict)
      await load()
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }

  private static func words(_ held: ViewHeld) -> String {
    switch held.why {
    case .tooMany: String(localized: "That was a lot of taps. Try again in an hour.")
    case .atWork, .unknown: String(localized: "Still at your last tap. Nothing was sent.")
    }
  }

  /// The place of every control is kept on this device, a moment after the last move.
  func keep(_ state: JSONObject) {
    saving?.cancel()
    saving = Task { [id, stage] in
      try? await Task.sleep(for: .milliseconds(400))
      if !Task.isCancelled { await stage.host.keep(state: state, of: id) }
    }
  }

  // MARK: Pictures

  var pictures: KitPictures {
    KitPictures { [weak self] in
      self?.images[$0]
    } find: { [weak self] sha in
      guard let self, let data = try? await stage.host.blob(sha) else { return nil }
      let image = await Self.decode(data)
      images[sha] = image
      return image
    }
  }

  private nonisolated static let largestSide = 1600

  /// Small enough for the widest place, whatever a camera made.
  private nonisolated static func decode(_ data: Data) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: largestSide,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}
