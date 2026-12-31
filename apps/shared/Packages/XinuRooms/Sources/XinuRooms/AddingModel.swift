import Foundation
import Observation
import SwiftUI
import XinuProtocol
import XinuSync

/// Adding a device, from what is heard at home to the tile of the new thing.
@MainActor @Observable
final class AddingModel {
  enum Step: Equatable {
    case list
    /// Another home app shows a code for it: how that app does that.
    case steps(HomeApp)
    /// A code, for one thing that was heard or for whichever has it. The app is the one that shows the code.
    case code(HouseCandidate?, HomeApp?)
    case adding
    /// It left, and no word came back. The question goes again as soon as there is a way to the server.
    case notKnown
    case added
    case failed(String, HouseCandidate?, HomeApp?)
  }

  private(set) var step = Step.list
  private(set) var isListening = false
  /// The house elsewhere that it is added in. Nil: that of the server.
  private(set) var home: DeviceId?
  /// Said under the list when something did not work there.
  private(set) var problem: String?
  /// What else a change of the new thing did, in the server's words.
  private(set) var alsoChanged: String?
  private let host: any HouseHost
  /// Rooms keeps an adding whose page was closed, so the adding does not keep Rooms.
  @ObservationIgnored private weak var rooms: RoomsModel?
  private let clock: any Clock<Duration>
  /// What is being added, where it was heard.
  private(set) var thing: HouseCandidate?
  /// The iPhone took it in, and iOS keeps it in a list of its own.
  private(set) var isByPhone = false
  /// What was there before the adding.
  private var before: Set<PartId> = []
  @ObservationIgnored private var work: Task<Void, Never>?

  init(rooms: RoomsModel, clock: any Clock<Duration> = ContinuousClock()) {
    self.rooms = rooms
    host = rooms.host
    self.clock = clock
  }

  // MARK: What is heard

  /// What the owner may add with a yes: it waits for somebody to add it.
  var new: [HouseCandidate] {
    candidates.filter { canAdd($0) && !Self.isShared($0) && !speakers.dropFirst().contains($0) }
  }
  /// Speakers that name each other: one yes adds them all, so they are one question.
  var speakers: [HouseCandidate] { candidates.filter { $0.sign == "sonos" && canAdd($0) } }
  /// What lives in another home app already and is shared from there.
  var shared: [HouseCandidate] { candidates.filter { canAdd($0) && Self.isShared($0) } }
  /// It can be heard, and there is no way to it yet.
  var others: [HouseCandidate] { candidates.filter { !canAdd($0) } }

  /// It says so itself, with the sign of Matter for a thing that has a home. When it was first heard says nothing of
  /// that: on the first evening everything is heard for the first time.
  static func isShared(_ thing: HouseCandidate) -> Bool { thing.sign == "matter" }

  private var candidates: [HouseCandidate] {
    (rooms?.view?.candidates ?? []).filter { $0.home == home }
  }

  /// The houses to choose from, by name. Empty while there is one alone.
  var houses: [(home: DeviceId?, name: String)] {
    let others = rooms?.elsewhere ?? []
    return others.isEmpty ? [] : [(nil, "Home")] + others.map { ($0.id, $0.name) }
  }
  private var elsewhere: HouseElsewhere? { rooms?.elsewhere.first { $0.id == home } }
  /// The network that the owner is asked about is one of the server, so it says nothing of another house.
  var network: HouseNetwork? { home == nil ? rooms?.network : nil }
  var isAway: Bool {
    elsewhere.map { $0.place != .here } ?? (rooms?.view?.place == .away || network != nil)
  }
  /// Nothing can be found in the house of the server.
  var isDiscoveryOff: Bool { home == nil && rooms?.view?.discoveryOff == true }

  /// Another house: what is heard there stands on the page from then on.
  func look(in home: DeviceId?) async {
    guard step == .list, home != self.home, !isListening else { return }
    self.home = home
    problem = nil
    await listen()
  }
  private func canAdd(_ thing: HouseCandidate) -> Bool {
    thing.way == .code || thing.way == .nothing
  }

  /// "6 things can be heard at home."
  var sentence: String {
    if isDiscoveryOff {
      return "Device discovery is off. Add an account in Connections."
    }
    if isAway { return elsewhere?.line ?? rooms?.view?.line ?? HouseWords.notHome }
    let place = elsewhere.map { "in “\($0.name)”" } ?? "at home"
    let count = candidates.count
    if count > 0 {
      return count == 1
        ? "1 thing can be heard \(place)." : "\(count) things can be heard \(place)."
    }
    return isListening ? "Listening for things \(place)." : "Nothing new can be heard \(place)."
  }

  /// Asks the server to listen, and returns when it has done so.
  func listen() async {
    let isThere =
      elsewhere.map { $0.place == .here }
      ?? (!isDiscoveryOff && rooms?.view?.place == .here)
    guard isThere, !isListening else { return }
    isListening = true
    problem = nil
    do {
      let until = try await host.findDevices(in: home)
      let left = max(0, until - (rooms?.view?.asOf ?? until))
      try? await clock.sleep(for: min(.milliseconds(left), Self.longest))
    } catch { problem = Self.words(error) }
    isListening = false
  }

  /// All that one question is about.
  func together(_ thing: HouseCandidate) -> [HouseCandidate] {
    speakers.contains(thing) ? speakers : [thing]
  }

  func putAway(_ thing: HouseCandidate) {
    problem = nil
    Task {
      do {
        for one in together(thing) { try await host.putAway(candidate: one.key) }
      } catch { problem = Self.words(error) }
    }
  }

  // MARK: Adding

  func choose(_ thing: HouseCandidate) {
    if thing.way == .nothing { add(thing, code: nil) } else { step = .code(thing, nil) }
  }

  func show(_ app: HomeApp) { step = .steps(app) }
  /// From the steps of an app it asks for the code that this app shows.
  func askForCode() {
    let shows: HomeApp? = if case .steps(let app) = step { app } else { nil }
    step = .code(nil, shows)
  }
  /// What was under way without a word is not asked about any more.
  func backToList() {
    work?.cancel()
    step = .list
  }
  func tryAgain() {
    guard case .failed(_, let thing, let app) = step else { return }
    if let thing { choose(thing) } else { step = .code(nil, app) }
  }

  /// The code goes into the request. Nothing else holds it, and no longer than until it is known how that ended.
  func add(_ thing: HouseCandidate?, code: String?) {
    let shows: HomeApp? = if case .code(_, let app) = step { app } else { nil }
    before = Set(rooms?.view?.parts.map(\.id) ?? [])
    self.thing = thing
    isByPhone = false
    step = .adding
    work = Task {
      do {
        let ended = try await answer(candidate: thing?.key, code: code)
        if Task.isCancelled { return }
        guard ended.state == .added else {
          step = .failed(ended.words, thing, shows)
          return
        }
      } catch {
        if Task.isCancelled || error is CancellationError { return }
        step = .failed(Self.words(error), thing, shows)
        return
      }
      // It is added, whatever becomes of this reading. What it is stands there as soon as one succeeds.
      await rooms?.readAgain()
      if Task.isCancelled { return }
      step = .added
    }
  }

  /// The iPhone takes it in with the pages of the system, and the server joins with the code that comes out of them. It
  /// begins only while the server is at home, for nobody else could join.
  func takeNew(_ way: any NewDevices) {
    problem = nil
    guard let view = rooms?.view, view.place == .here else {
      problem = rooms?.view?.line ?? HouseWords.notHome
      return
    }
    Task {
      do {
        try await way.take { [self] given in
          guard let code = Self.code(in: given) else { return false }
          add(nil, code: code)
          isByPhone = true
          await work?.value
          return step == .added
        }
      } catch {
        // Whoever has begun to join says itself how that ends.
        if step == .list { problem = "The iPhone did not take it in, so nothing was added." }
      }
    }
  }

  /// The server waits for a button on the thing itself, for half a minute.
  var isForButton: Bool { thing?.sign == "hue" }

  /// How it ended. Once it has left, only the server knows: the same question goes until it says so, and adds nothing
  /// twice.
  private func answer(candidate: String?, code: String?) async throws -> HousePairAnswer {
    let op = UUID()
    var hasLeft = false
    while true {
      do {
        return try await host.pair(candidate: candidate, code: code, as: op, in: home)
      } catch let error as HouseError where error == .noWord || (error == .notSent && hasLeft) {
        hasLeft = true
        try Task.checkCancellation()
        step = .notKnown
        try await clock.sleep(for: Self.pause)
        guard await rooms?.hasWay() == true else { throw CancellationError() }
        try Task.checkCancellation()
      }
    }
  }

  /// The parts that came with it.
  var added: [HousePart] { (rooms?.view?.parts ?? []).filter { !before.contains($0.id) } }

  /// The page is closed. What is under way goes on, and how it ends waits in Rooms.
  func close() { rooms?.left = [.adding, .notKnown].contains(step) ? self : nil }

  /// How it stands, for the page of the rooms.
  var short: LocalizedStringKey {
    switch step {
    case .added: "Added a device"
    case .failed: "Not added"
    case .notKnown: "Not known yet"
    default: "Adding a device"
    }
  }

  /// Only what reads as a code of such a device: the text of a square, or eleven digits, or twenty-one.
  static func code(in text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.uppercased().hasPrefix("MT:") { return text.uppercased() }
    let digits = text.filter { !"- ".contains($0) }
    let isCode =
      [11, 21].contains(digits.count) && digits.allSatisfy { $0.isASCII && $0.isNumber }
    return isCode ? digits : nil
  }

  // MARK: The new thing

  func rename(_ id: PartId, _ name: String) {
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else { return }
    change(id, ["name": .string(name)])
  }

  func move(_ id: PartId, to room: RoomId) { change(id, ["room": .string(room)]) }

  func move(_ id: PartId, toNew room: String) {
    let room = room.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !room.isEmpty else { return }
    change(id, ["newRoom": .string(room)])
  }

  private func change(_ id: PartId, _ change: JSONObject) {
    (problem, alsoChanged) = (nil, nil)
    Task {
      do {
        alsoChanged = try await host.change(id, change)
      } catch {
        problem = Self.words(error)
        return
      }
      await rooms?.readAgain()
    }
  }

  static func words(_ error: any Error) -> String {
    switch error as? HouseError {
    case .notSent: "Not sent: no way to the server."
    case .noWord: "No word from the server. Look in Rooms before you try again."
    default: "That did not work."
    }
  }

  /// Where the code is.
  static func place(of thing: HouseCandidate?, from app: HomeApp?) -> String {
    if let app { return "\(app.shows) shows it: a small square, or eleven digits." }
    let name = thing?.kind.map { "the \(HouseWords.kind($0))" } ?? "the thing"
    return "It is on \(name) or on its box: a small square with eleven digits beside it."
  }

  private static let longest: Duration = .seconds(60)
  /// Between two questions about the same adding.
  static let pause: Duration = .seconds(3)
}

/// The home app a thing lives in. It shows a code of its own, and these are its words for that.
enum HomeApp: CaseIterable, Hashable {
  case alexa, appleHome, other

  var name: String {
    switch self {
    case .alexa: "The Alexa app"
    case .appleHome: "Apple Home"
    case .other: "Another home app"
    }
  }

  /// At the start of a sentence.
  var shows: String { self == .other ? "The app it lives in" : name }

  /// Inside a sentence.
  var mid: String { self == .alexa ? "the Alexa app" : name }

  var symbol: String {
    switch self {
    case .alexa: "hifispeaker"
    case .appleHome: "house"
    case .other: "square.split.2x2"
    }
  }

  /// The last step names the button under the steps.
  func steps(button: String) -> [String] {
    switch self {
    case .alexa:
      [
        "In the Alexa app open Devices and tap the thing.",
        "Tap Other Assistants and Apps, then Add Another.",
        "It shows eleven digits, good for 15 minutes. Choose \(button).",
      ]
    case .appleHome:
      [
        "In the Home app hold the thing and open its settings.",
        "Choose Turn On Pairing Mode.",
        "It shows a code, good for 15 minutes. Choose \(button).",
      ]
    case .other:
      [
        "Open the settings of the thing in its app.",
        "Look for Matter, for sharing, or for linked services.",
        "It shows a code, good for 15 minutes. Choose \(button).",
      ]
    }
  }
}
