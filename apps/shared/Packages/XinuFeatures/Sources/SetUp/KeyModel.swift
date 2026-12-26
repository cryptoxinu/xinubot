import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// The company whose models think for the bots, and what the daemon calls it.
enum Vendor: String, CaseIterable, Identifiable {
  case anthropic, openai, google
  var id: String { rawValue }
  var name: String {
    switch self {
    case .anthropic: "Anthropic"
    case .openai: "OpenAI"
    case .google: "Google"
    }
  }
}

/// Hands one key to the Mac, asks which models it opens, and puts the change of the rules down that lets them answer.
/// The key stands in this object only while it is typed.
@MainActor @Observable
final class KeyModel {
  /// So long an untouched key stays in the field.
  static let forget: Duration = .seconds(120)
  static let jobs = [
    Job(role: "primary", title: "Talks with you"),
    Job(role: "writing", title: "Writes to other people"),
    Job(role: "background", title: "Works in the background"),
  ]

  struct Job: Identifiable {
    let role, title: String
    var id: String { role }
  }
  enum Step { case key, models }

  var vendor = Vendor.anthropic { didSet { if vendor != oldValue { doesNotTrain = false } } }
  /// Nil means both.
  var space: Slug?
  /// Without this nobody may send them anything private, so no bot could answer. It is said of one company, and of the
  /// terms of one key.
  var doesNotTrain = false
  var key = "" { didSet { if key != oldValue { keyChanged() } } }

  private(set) var step = Step.key
  /// The change that was put down for a signature. Another press of the button takes its place.
  private(set) var staged: PolicyPendingAnswer?
  /// Whose key the Mac holds already, so that the list of models can be asked for again without it.
  private(set) var kept: Vendor?
  private(set) var isBusy = false
  private(set) var problem: String?
  /// The Mac keeps the key aside until the owner has said elsewhere that this device is theirs.
  private(set) var isAside = false
  /// What the key opens, and which of it does what.
  private(set) var models: [String] = []
  private(set) var picked: [String: String] = [:]

  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private var entries: [ModelOffer.Suggestion] = []
  @ObservationIgnored private var forgetting: Task<Void, Never>?

  init(workspace: Workspace, clock: any Clock<Duration> = ContinuousClock()) {
    self.workspace = workspace
    self.clock = clock
  }

  static let spaces: [Slug] = ["personal", "work"]
  private var chosen: [Slug] { space.map { [$0] } ?? Self.spaces }
  /// The Mac has the key, and only the list of its models is missing.
  var isKept: Bool { key.isEmpty && kept == vendor }
  var canAdd: Bool { (!key.isEmpty || isKept) && !isBusy && workspace.link.isLive }

  private func keyChanged() {
    problem = nil
    forgetting?.cancel()
    guard !key.isEmpty else { return }
    forgetting = Task { [clock] in
      try? await clock.sleep(for: Self.forget)
      if !Task.isCancelled { key = "" }
    }
  }

  /// The app is no longer in front, or the page is gone.
  func drop() { key = "" }

  func add() async {
    guard canAdd else { return }
    let secret = key.trimmingCharacters(in: .whitespacesAndNewlines)
    await work {
      if !secret.isEmpty {
        kept = nil
        let counts = try await workspace.keep(secret: secret, as: .provider(vendor.rawValue))
        key = ""
        isAside = !counts
        guard counts else { return }
        kept = vendor
      }
      try await ask(vendor)
    }
  }

  /// A key that was handed over earlier and never put to use needs no second pasting. It says nothing when there is none.
  func goOn() async {
    guard case .key = step, kept == nil, key.isEmpty, !isBusy, workspace.link.isLive else { return }
    for vendor in Vendor.allCases {
      do { try await ask(vendor, unless: { !self.key.isEmpty || self.isBusy }) } catch { continue }
      return
    }
  }

  /// Back to the field, for another key.
  func useAnother() {
    kept = nil
    doesNotTrain = false
    problem = nil
    step = .key
  }

  private func ask(_ vendor: Vendor, unless isLate: () -> Bool = { false }) async throws {
    let offer: ModelOffer = try await workspace.load(
      "/models?provider=\(vendor.rawValue)&spaces=\(chosen.joined(separator: ","))")
    // The owner has begun to type a key meanwhile.
    guard !isLate() else { return }
    self.vendor = vendor
    kept = vendor
    isAside = false
    entries = offer.suggested
    models = offer.models.map(\.model)
    picked = Self.roles(offer.suggested.first?.entry)
    step = .models
  }

  func pick(_ model: String, for role: String) { picked[role] = model }

  /// Puts one change down for all chosen spaces, for one signature. It is a new one each time: the rules, or the choice
  /// on this page, may be others than at the last look.
  func use() async -> OwnerBody? {
    let before = staged
    staged = nil
    await work {
      let new = try await workspace.stage(entries.map(item))
      staged = new
      // Whether the one before still waited makes no difference.
      if let before { try? await workspace.decline(change: before.pendingId) }
    }
    return staged.map { OwnerAsk.policy($0) }
  }

  /// The page is done when the Mac says that a key is in use. The Mac says so at every look, and only the first may put
  /// the page away: a second one would take the page behind it too.
  func ends() -> Bool {
    defer { staged = nil }
    return staged != nil
  }

  private func work(_ steps: () async throws -> Void) async {
    isBusy = true
    problem = nil
    do { try await steps() } catch {
      if Self.isRefused(error) {
        kept = nil
        key = ""
      }
      problem = words(error)
    }
    isBusy = false
  }

  private static func isRefused(_ error: any Error) -> Bool {
    if case DaemonError.refused(let body) = error { body.code == .providerAuth } else { false }
  }

  private func words(_ error: any Error) -> String {
    if Self.isRefused(error) {
      return
        "\(vendor.name) did not take this key. Look whether all of it was copied, and that it is still valid."
    }
    if step == .key, kept == vendor {
      return "Your Mac has the key, but \(vendor.name) did not answer. Try again in a moment."
    }
    if case DaemonError.refused(let body) = error, body.code == .providerError {
      return
        "\(vendor.name) did not answer, so this key was not tried and the one before stays. Try again in a moment."
    }
    return Words.problem(error)
  }

  private func item(_ suggestion: ModelOffer.Suggestion) -> JSONValue {
    var entry = suggestion.entry
    entry["trains"] = .string(doesNotTrain ? "no" : "unknown")
    if !picked.isEmpty {
      entry["models"] = .array(
        Self.jobs.compactMap { job in
          picked[job.role].map { .object(["model": .string($0), "role": .string(job.role)]) }
        })
    }
    return .object([
      "kind": .string("provider_entry"), "key": .string("\(suggestion.space)/\(vendor.rawValue)"),
      "value": .object(entry),
    ])
  }

  private static func roles(_ entry: JSONObject?) -> [String: String] {
    guard case .array(let models)? = entry?["models"] else { return [:] }
    return models.reduce(into: [:]) { all, value in
      guard case .object(let fields) = value, case .string(let model)? = fields["model"],
        case .string(let role)? = fields["role"]
      else { return }
      all[role] = model
    }
  }
}
