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
  enum Step {
    case key, models
    case staged(PolicyPendingAnswer)
  }

  var vendor = Vendor.anthropic
  /// Nil means both.
  var space: Slug?
  /// Without this nobody may send them anything private, so no bot could answer.
  var doesNotTrain = false
  var key = "" { didSet { if key != oldValue { keyChanged() } } }

  private(set) var step = Step.key
  private(set) var isBusy = false
  private(set) var problem: String?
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
  var canAdd: Bool { !key.isEmpty && !isBusy && workspace.link.isLive }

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
      try await workspace.keep(secret: secret, as: .provider(vendor.rawValue))
      key = ""
      let offer: ModelOffer = try await workspace.load(
        "/models?provider=\(vendor.rawValue)&spaces=\(chosen.joined(separator: ","))")
      entries = offer.suggested
      models = offer.models.map(\.model)
      picked = Self.roles(offer.suggested.first?.entry)
      step = .models
    }
  }

  func pick(_ model: String, for role: String) { picked[role] = model }

  /// Puts one change down for all chosen spaces, for one signature.
  func use() async -> OwnerBody? {
    await work {
      let staged = try await workspace.stage(entries.map(item))
      step = .staged(staged)
    }
    return ask
  }

  var ask: OwnerBody? {
    if case .staged(let staged) = step { OwnerAsk.policy(staged) } else { nil }
  }

  private func work(_ steps: () async throws -> Void) async {
    isBusy = true
    problem = nil
    do { try await steps() } catch { problem = Self.words(error) }
    isBusy = false
  }

  private static func words(_ error: any Error) -> String {
    if case DaemonError.refused(let body) = error {
      switch body.code {
      case .providerError, .unauthenticated:
        return
          "They did not take this key. Look whether all of it was copied, and that it is still valid."
      case .notFound: return "Your Mac kept the key, but cannot use it yet. Try again in a moment."
      default: break
      }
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
