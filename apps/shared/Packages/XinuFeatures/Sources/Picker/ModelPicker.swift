import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the picker and the page of the sign-ins need of the open app.
@MainActor
protocol PickerHost: AnyObject, Sendable {
  var link: LinkState { get }
  var canApprove: Bool { get }
  func modelPicker(_ query: ModelPickerQuery) async throws -> ModelPickerAnswer
  func modelDoors() async throws -> ModelDoorsAnswer
  func modelLeaves() async throws -> ModelLeavesAnswer
  func policy() async throws -> PolicyNow
  func botNames() async -> [Slug: String]
  func now(_ mutation: Mutation) async throws -> JSONValue
  func browse(_ url: URL) async -> Bool
  func keep(secret value: String, as name: XinuSync.SecretName) async throws -> Bool
  func tell(price input: Int, _ output: Int, of model: Prices.Missing) async throws
}

extension Workspace: PickerHost {}

/// For whom a model is chosen.
enum PickerPlace: Hashable, Sendable {
  case thread(ThreadId)
  case bot(Slug)
  case everyone

  var query: ModelPickerQuery {
    switch self {
    case .thread(let id): ModelPickerQuery(scope: .thread, id: id)
    case .bot(let bot): ModelPickerQuery(scope: .bot, id: bot)
    case .everyone: ModelPickerQuery(scope: .everyone)
    }
  }
}

/// What a choice for everyone would do, as the daemon answers it.
struct EveryonePreview: Decodable, Equatable, Sendable {
  struct Line: Decodable, Equatable, Sendable {
    let bot: Slug
    let name: String
    let space: Slug
    let from: String?
    let to: String?
    var keeps: String?
    var blocked: String?
  }
  let id: String
  let digest: String
  let lines: [Line]
  let talks: Int
}

/// Which model answers, and the taps that change it. One sheet shows it, and its pages take turns there.
@MainActor @Observable
final class ModelPicker {
  enum Page: Equatable { case models, bounds, everyone, price }

  @ObservationIgnored let host: any PickerHost
  @ObservationIgnored private let stage: Stage
  /// The narrowest first. It opens on that one.
  let places: [PickerPlace]
  private(set) var place: PickerPlace
  private(set) var page = Page.models
  private(set) var answer: ModelPickerAnswer?
  /// The ways to a first model, read only when there is none.
  private(set) var doors: [ModelDoor] = []
  /// What is shown is from before: the Mac did not answer just now.
  private(set) var isOld = false
  private(set) var problem: String?
  private(set) var isBusy = false
  private(set) var isDone = false
  private(set) var botName: String?
  /// The change for everyone that is being looked at, and the model of it. Nil in there is Automatic.
  private(set) var preview: EveryonePreview?
  private(set) var wanted: PickerModel?
  /// The one whose price the owner is asked for.
  private(set) var unpriced: PickerModel?
  private(set) var keepsOwn = true
  /// Something changed while the owner looked, so what is shown is a new look.
  private(set) var hasChanged = false
  /// Runs once the sheet is gone, because the app shows one sheet at a time.
  @ObservationIgnored private var after: ActionEffect?

  init(_ places: [PickerPlace], host: any PickerHost, stage: Stage) {
    self.places = places.isEmpty ? [.everyone] : places
    place = self.places[0]
    (self.host, self.stage) = (host, stage)
  }

  var isLive: Bool { host.link.isLive }
  /// One of the sign-ins is a plan, and a plan is asked before a key.
  var hasPlan: Bool { answer?.groups.contains { $0.paid.contains(.plan) } == true }
  var hasModels: Bool { answer?.groups.isEmpty == false }
  /// The companies of the sign-ins that are there, for the one that is asked first.
  var companies: [(vendor: String, name: String)] {
    (answer?.groups ?? []).map { ($0.vendor, $0.name) }
  }

  func title(_ place: PickerPlace) -> String {
    switch place {
    case .thread: "This chat"
    case .bot(let bot): botName ?? Words.space(bot)
    case .everyone: "Default"
    }
  }

  // MARK: Reading

  func load() async {
    if botName == nil, let bot = places.lazy.compactMap(Self.bot).first {
      botName = await host.botNames()[bot]
    }
    let asked = place
    do {
      let new = try await host.modelPicker(asked.query)
      // The owner looks at another place by now.
      guard asked == place else { return }
      answer = new
      if new.groups.isEmpty { doors = try await host.modelDoors().doors }
      (isOld, problem) = (false, nil)
    } catch is CancellationError {} catch {
      guard asked == place else { return }
      isOld = answer != nil
      if answer == nil { problem = Words.problem(error) }
    }
  }

  private static func bot(_ place: PickerPlace) -> Slug? {
    if case .bot(let bot) = place { bot } else { nil }
  }

  func look(at place: PickerPlace) async {
    guard place != self.place else { return }
    self.place = place
    // What was read for one place is never shown, or changed, under the name of another.
    (answer, isOld, problem) = (nil, false, nil)
    await load()
  }

  func show(_ page: Page) {
    problem = nil
    self.page = page
  }

  // MARK: Choosing

  /// Nil leaves it to Automatic.
  func choose(_ model: PickerModel?) async {
    if place == .everyone { return await look(atEveryone: model) }
    let query = place.query
    await work {
      let made = try await self.host.now(
        Mutation(
          kind: .other, route: "POST /models/choice",
          body: [
            "role": .string("talk"), "scope": .string(query.scope.rawValue),
            "id": .string(query.id ?? ""), "choice": Self.choice(model),
          ])
      ).read(Made.self)
      self.finish(
        PickerWords.chosen(model?.name, for: self.title(self.place)), undo: made.changeId)
    }
  }
  private struct Made: Decodable { let changeId: String? }

  private static func choice(_ model: PickerModel?) -> JSONValue {
    guard let ref = model?.ref else {
      return .object(["refs": .array([]), "mode": .string("automatic")])
    }
    var choice: JSONObject = ["refs": .array([ref.json]), "mode": .string("fixed")]
    if let effort = model?.effort { choice["effort"] = .string(effort.rawValue) }
    return .object(choice)
  }

  /// Changing the default can also clear bot choices, but never space or chat choices.
  var canResetBots: Bool {
    keepsOwn && preview?.lines.contains(where: { $0.keeps == "bot" }) == true
  }

  private func look(atEveryone model: PickerModel?) async {
    await work {
      try await self.lookAtEveryone(model, keepingBots: true)
      self.hasChanged = false
    }
  }

  func keepOwn(_ keepsOwn: Bool) async {
    await work { try await self.lookAtEveryone(self.wanted, keepingBots: keepsOwn) }
  }

  private func lookAtEveryone(_ model: PickerModel?, keepingBots: Bool) async throws {
    preview = try await host.now(
      Mutation(
        kind: .other, route: "POST /models/everyone/preview",
        body: [
          "role": .string("talk"), "choice": Self.choice(model), "keepPerBot": .bool(keepingBots),
        ])
    ).read(EveryonePreview.self)
    // Only change the displayed model and scope once we have their matching digest.
    (wanted, keepsOwn) = (model, keepingBots)
    page = .everyone
  }

  func applyToEveryone() async {
    guard let preview else { return }
    await work {
      do {
        _ = try await self.host.now(
          Mutation(
            kind: .other, route: "POST /models/everyone/apply",
            body: ["id": .string(preview.id), "digest": .string(preview.digest)]))
      } catch DaemonError.refused(let body) where body.code == .conflict {
        // It is never put in force unseen.
        try await self.lookAtEveryone(self.wanted, keepingBots: self.keepsOwn)
        self.hasChanged = true
        return
      }
      let result = "\(self.wanted?.name ?? "Automatic") is now the default."
      self.finish(self.keepsOwn ? result : "\(result) Bot choices were reset.", undo: preview.id)
    }
  }

  private func finish(_ words: String, undo change: String?) {
    stage.done = DoneLine(
      words,
      undo: change.map {
        Mutation(kind: .other, route: "POST /models/everyone/undo", body: ["id": .string($0)])
      })
    isDone = true
  }

  // MARK: What stands in the way

  /// The button of a model that cannot be used now.
  func help(_ model: PickerModel) async {
    if model.not?.help == .price {
      unpriced = model
      return show(.price)
    }
    guard let signIn = model.ref.profile else { return }
    switch model.not?.help {
    case .allow:
      // Where nothing of this sign-in is allowed yet, the owner is asked for all of it, once.
      if isAllowed(anyOf: signIn) {
        await sign(
          ModelAllow(profile: signIn, spaces: space, models: [model.ref.model]))
      } else {
        leave(for: SignInsSurface.route(to: signIn))
      }
    case .signIn: leave(for: SignInsSurface.route(to: signIn))
    case .price, .unknown, nil: break
    }
  }

  /// What a million tokens of it cost, in and out. Nothing may ask it before.
  func tell(price input: Int, _ output: Int) async {
    guard let model = unpriced else { return }
    await work {
      try await self.host.tell(
        price: input, output,
        of: Prices.Missing(provider: model.ref.provider, model: model.ref.model))
      await self.load()
      self.page = .models
    }
  }

  private func isAllowed(anyOf signIn: AccountId) -> Bool {
    (answer?.groups ?? []).flatMap(\.models).contains {
      $0.ref.profile == signIn && $0.not?.help != .allow
    }
  }

  private var space: [Slug] { [answer?.space ?? "personal"] }

  /// The page of the sign-ins, or one of its ways to a new one.
  func leave(for route: SurfaceRoute) {
    after = .open(surface: route.surface, route.parameters)
    isDone = true
  }

  // MARK: The bounds of Automatic

  /// One of the dearest class is turned on with a signature. Everything else holds at once.
  func turn(_ family: AutomaticFamily) async {
    guard !family.isOn, family.needsSignature else {
      return await bound([family.isOn ? "off" : "on": .array([.string(family.id)])])
    }
    guard let ref = family.ref, let signIn = ref.profile else { return }
    await sign(
      ModelAllow(profile: signIn, spaces: space, models: [ref.model], automatic: true))
  }

  /// Nil: a plan before a key, and then the company that was allowed first.
  func ask(first vendor: String?) async {
    await bound(["askFirst": vendor.map(JSONValue.string) ?? .null])
  }

  /// Nil: the usual part of the limit of the day.
  func careful(from micro: Int?) async {
    await bound(["carefulFromMicro": micro.map { .integer(Int64($0)) } ?? .null])
  }

  func strong(today isOn: Bool) async { await bound(["strongToday": .bool(isOn)]) }

  private func bound(_ change: JSONObject) async {
    await work {
      let state = try await self.host.now(
        Mutation(kind: .other, route: "POST /models/automatic", body: change)
      ).read(AutomaticState.self)
      self.answer?.automatic = state
      // Which model answers now may be another one.
      await self.load()
    }
  }

  private func sign(_ allow: ModelAllow) async {
    await work {
      if let effect = try await allow.staged(at: self.host) { self.after = effect }
      self.isDone = true
    }
  }

  // MARK: Helpers

  private func work(_ steps: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    problem = nil
    defer { isBusy = false }
    do { try await steps() } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// The sheet is gone.
  func closed() {
    guard let after else { return }
    self.after = nil
    let stage = stage
    Task { await stage.perform(after, card: nil) }
  }
}

extension ModelRef {
  /// One model of one sign-in.
  var key: String { [provider, model, profile ?? ""].joined(separator: "/") }

  var json: JSONValue {
    var fields: JSONObject = ["provider": .string(provider), "model": .string(model)]
    if let profile { fields["profile"] = .string(profile) }
    return .object(fields)
  }
}

/// What spaces may use of a sign-in. It holds only once the owner has signed it.
struct ModelAllow {
  let profile: AccountId
  let spaces: [Slug]
  /// Those that may use it now and shall not any more.
  var without: [Slug] = []
  var every = false
  var models: [String] = []
  var automatic = false
  /// What the owner says of training, or that it is so no longer. Without their word nothing is said.
  var trainsNot: Bool?
  /// The same where it is so for some of the spaces only.
  var trainsNotIn: [Slug]?
  var noExtraUse = false
  /// Who pays for it, where the bots are on the computer of another person (R-248).
  var payer: SignInPayer?

  private var body: JSONObject {
    var body: JSONObject = [
      "profile": .string(profile), "spaces": .array(spaces.map(JSONValue.string)),
    ]
    if !without.isEmpty { body["without"] = .array(without.map(JSONValue.string)) }
    if every { body["every"] = .bool(true) }
    if !models.isEmpty { body["models"] = .array(models.map(JSONValue.string)) }
    if automatic { body["automatic"] = .bool(true) }
    if let trainsNot { body["trainsNot"] = .bool(trainsNot) }
    if let trainsNotIn { body["trainsNotIn"] = .array(trainsNotIn.map(JSONValue.string)) }
    if noExtraUse { body["noExtraUse"] = .bool(true) }
    if let payer { body["payer"] = .string(payer.rawValue) }
    return body
  }

  /// Puts it down at the Mac and leads to the sheet that signs it. Nil: all of it is in force already.
  @MainActor
  func staged(at host: any PickerHost) async throws -> ActionEffect? {
    guard host.canApprove else {
      throw (host as? Workspace)?.isTryOut == true
        ? WorkspaceError.onlyTryOut : WorkspaceError.cannotApprove
    }
    let answer = try await host.now(
      Mutation(kind: .other, route: "POST /models/allow", body: body)
    ).read(ModelAllowAnswer.self)
    guard let id = answer.pendingId else { return nil }
    let policy = try await host.policy()
    guard let change = policy.pending.first(where: { $0.pendingId == id }) else {
      throw WorkspaceError.askedNoLonger
    }
    return .sign(
      .owner(
        .policy(
          OwnerPolicy(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: change.pendingId,
            diffDigest: change.diffDigest,
            policyVersion: change.policyVersion ?? policy.policyVersion,
            automations: change.automations))))
  }
}
