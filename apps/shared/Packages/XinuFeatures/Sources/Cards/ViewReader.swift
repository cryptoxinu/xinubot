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
  /// Why neither the daemon nor this device gives it.
  private(set) var missing: KitFreshness.Why?
  var isMissing: Bool { missing != nil }
  /// A card can still be on screen after its view was removed or its words were taken out.
  private var discarded = false

  func fallback(_ current: CardRecord) -> String? {
    guard missing == .cannotReach, !discarded, case .view(let body) = current.body,
      body.viewId == id, body.rev == wanted
    else { return nil }
    return current.fallback
  }

  @ObservationIgnored private let id: ViewId
  @ObservationIgnored private let card: CardRecord
  @ObservationIgnored private let stage: Stage
  /// The newest revision that anybody told of.
  private var wanted: Int
  @ObservationIgnored private var shown = 0
  /// When the daemon gave it last.
  @ObservationIgnored private var readAt: ContinuousClock.Instant?
  @ObservationIgnored var instant: () -> ContinuousClock.Instant = { .now }
  @ObservationIgnored private var images: [Sha256: CGImage] = [:]
  @ObservationIgnored private var saving: Task<Void, Never>?
  @ObservationIgnored private var loading: Task<Void, Never>?

  /// A tap that waits longer is not sent any more, and the card says so (R-416).
  private static let tapTime: Millis = 24 * 60 * 60 * 1000
  /// How long the offer to undo a change stands (rule 20).
  @ObservationIgnored var undoTime: Duration = .seconds(30)
  /// A view with rows of a source is read anew when it is opened, but not at every turn of a list.
  @ObservationIgnored var readsAgainAfter: Duration = .seconds(60)

  /// The card and the page of a view have one reader.
  static func of(_ body: ViewCard, _ context: CardContext) -> ViewReader {
    context.stage.one("view.\(body.viewId)") { ViewReader(body, context) }
  }

  /// The same one for a place that has no card, such as a tile.
  static func of(_ view: KeptView, bot: BotFace, _ stage: Stage) -> ViewReader {
    of(
      ViewCard(viewId: view.id, rev: view.rev),
      CardContext(card: view.card, status: CardStatus(), bot: bot, stage: stage))
  }

  init(_ body: ViewCard, _ context: CardContext) {
    id = body.viewId
    wanted = body.rev
    card = context.card
    stage = context.stage
    model = Self.empty(body.viewId)
  }

  private static func empty(_ id: ViewId) -> KitModel {
    let model = KitModel(KitView(id: id, rev: 0, title: "", blocks: []))
    model.freshness = .waiting(nil)
    return model
  }

  /// Shows the copy of this device, then every newer revision, as long as somebody looks.
  func follow(_ rev: Int) async {
    wanted = max(wanted, rev)
    if shown == 0, !discarded, let kept = await stage.host.keptView(id), shown == 0, !discarded {
      missing = nil
      model = KitModel(kept.view, state: kept.state)
      shown = kept.view.rev
      if shown < wanted { model.freshness = .old(.notRefreshed) }
    }
    await load(again: isDue)
    for await latest in stage.host.revisions(of: id) {
      guard let latest else {
        // Words went out of it that may stand here, or the Mac came back from a backup with another one under this
        // revision. So nothing of it stays on the screen until it is read again.
        guard shown > 0 else { continue }
        discard()
        await load(again: true)
        continue
      }
      guard latest > shown else { continue }
      wanted = max(wanted, latest)
      await load()
    }
  }

  func read() { Task { await load(again: true) } }

  private func discard() {
    discarded = true
    (model, shown, wanted) = (Self.empty(id), 0, 0)
    images.removeAll()
    saving?.cancel()
    readAt = nil
  }

  /// The day may be another one, and nothing tells of a file that somebody saved.
  private var isDue: Bool {
    guard model.view.ready != nil || model.view.sources?.isEmpty == false else { return false }
    return readAt.map { $0.duration(to: instant()) >= readsAgainAfter } ?? true
  }

  /// One after the other. The card and the page ask for the same revision, and one answer is enough for both.
  private func load(again: Bool = false) async {
    let task = Task { [before = loading] in
      await before?.value
      if again || shown < wanted { await fetch() }
    }
    loading = task
    await task.value
  }

  /// Always the newest one: this device may not have heard of it yet, and an old one would stand there as fresh.
  private func fetch() async {
    do {
      let answer = try await stage.host.view(id, rev: nil, in: card.threadId)
      discarded = false
      missing = nil
      model.said = nil
      if shown == 0 {
        model = KitModel(answer.view, state: Self.object(answer.state))
      } else {
        // What the owner holds or types stays: only what changed moves.
        model.take(answer.view)
      }
      shown = answer.view.rev
      readAt = instant()
      // A failed source may be new. The answer still holds yesterday's page, without it.
      if let unread = answer.unread, !unread.isEmpty {
        model.freshness = .old(.because(Words.unread(unread, in: answer.view)))
      } else {
        model.freshness = .fresh
      }
      offerUndo(answer.changed)
    } catch is CancellationError {} catch {
      if case DaemonError.refused(let body) = error, body.code == .notFound { discard() }
      if shown == 0 { missing = Self.why(error) } else { model.freshness = .old(Self.why(error)) }
    }
  }

  /// A Mac that answers can be reached, whatever it says.
  private static func why(_ error: any Error) -> KitFreshness.Why {
    switch error {
    case DaemonError.refused, DaemonError.notVerified, DaemonError.tooOld:
      .because(Words.problem(error))
    case is TransportError, is DaemonError: .cannotReach
    default: .because(String(localized: "This could not be read."))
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
    let left = undoTime - .milliseconds(max(0, Date.now.millis - change.at))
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
    // The place that shows the view does these.
    case .open, .picture: break
    case .copy(let words): Compat.copy(words)
    case .retry: read()
    case .undo:
      guard let undo else { return }
      model.changed = nil
      Task { await stage.perform(undo, card: card) }
    case .ask(let act): Task { await send(act) }
    case .step(let act): Task { [version] in await send(act, version: version) }
    // The rows of other lanes take changes from L90b on.
    case .record: stage.problem = Words.refusal(.unsupported)
    }
  }

  /// What the app asks before it sends a tap, where the view wants it. A button does no more for it (L41b, rule 40).
  func question(_ outgoing: KitOutgoing) -> String? {
    let act: KitAct
    switch outgoing {
    case .ask(let it), .step(let it), .record(let it): act = it
    case .open, .picture, .copy, .undo, .retry: return nil
    }
    guard let action = model.view.actions?.first(where: { $0.id == act.action }),
      action.confirm == true
    else { return nil }
    return String(localized: "“\(MarkedText.legible(action.label))”: do this now?")
  }

  /// The version of the system that drew this page. An entry is for no other one (rule 38).
  private var version: String? {
    let page = model.view.sources?.first { $0.name == .system }
    if case .string(let digest)? = page?.query?["digest"] { return digest } else { return nil }
  }

  var undo: ActionEffect? {
    guard model.changed != nil else { return nil }
    return card.answer("undo_change", ["rev": .integer(Int64(shown))])
  }

  /// Now, where the daemon listens, so that the card can say that the bot is still at the last tap. Else it waits in
  /// the outbox like everything the owner does.
  private func send(_ act: KitAct, version: String? = nil) async {
    var body: JSONObject = [
      "rev": .integer(Int64(act.rev)), "action": .string(act.action),
      "values": .object(act.values),
    ]
    // Many rows may have one act. The bot is told which of them was tapped.
    body["row"] = act.row.map { .string($0) }
    body["digest"] = version.map { .string($0) }
    let tap = Mutation(
      kind: .other, route: "POST /views/\(id)/act", body: body,
      expiresAt: Date.now.millis + Self.tapTime, threadId: card.threadId, cardId: card.id)
    do {
      guard stage.host.link.isLive else {
        try await stage.host.queue(tap)
        // The frame of the card says that it waits.
        model.said = nil
        return
      }
      let answer = try await stage.host.now(tap)
      let taken = try JSONDecoder().decode(ViewActAnswer.self, from: JSONEncoder().encode(answer))
      model.said = taken.held.map { Words.held($0.why) }
      if taken.fired != nil {
        model.entered(act)
        model.said = String(localized: "Taken. The page follows in a moment.")
      }
    } catch DaemonError.refused(let body) where body.code == .conflict {
      // The view changed under the finger. The new one is shown, and nothing was asked. Where it is still the same one
      // it was refused for another reason, and what did not happen is not said.
      if let newest = body.details?["rev"]?.double.flatMap(Int.init(exactly:)) {
        wanted = max(wanted, newest)
      }
      await load(again: true)
      let isOther = body.details?["reason"] == .string("changed_since")
      stage.problem =
        body.details?["reason"] == .string("not_now")
        ? SystemWords.notNow
        : Words.refusal(isOther || max(shown, wanted) > act.rev ? .conflict : .unknown(""))
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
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

extension Words {
  /// Why a view stands as it was: one of its sources could not be read, and no half of it is newer (R-621).
  static func unread(_ ids: [String], in view: KitView) -> String {
    if view.ready == "money" {
      if ids.contains("payments") { return String(localized: "Your payments could not be read.") }
      if ids.contains("holdings") { return String(localized: "Your holdings could not be read.") }
      if ids.contains("accounts") || ids.contains(where: { $0.hasPrefix("in_") }) {
        return String(localized: "Your accounts could not be read.")
      }
    }
    guard let source = view.sources?.first(where: { ids.contains($0.id) }) else {
      return String(localized: "What it shows could not be read.")
    }
    let named: (String) -> String? = { key in
      if case .string(let name)? = source.query?[key], !name.isEmpty { name } else { nil }
    }
    switch source.name {
    case .tracker:
      guard let name = named("tracker") else { break }
      return String(localized: "The tracker “\(name)” could not be read.")
    case .file:
      // One that was sent is named by its digest, which says nothing to anybody.
      guard let path = named("file"), path.contains(".") else {
        return String(localized: "Its file could not be read.")
      }
      let name = path.split(separator: "/").last.map(String.init) ?? path
      return String(localized: "The file “\(name)” could not be read.")
    case .reminders: return String(localized: "Your reminders could not be read.")
    case .calendar: return String(localized: "Your calendar could not be read.")
    case .system: return String(localized: "Its system could not be read.")
    default: break
    }
    return String(localized: "What it shows could not be read.")
  }
}
