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
    /// A code, for one thing that was heard or for whichever has it.
    case code(HouseCandidate?)
    case adding
    case added
    case failed(String, HouseCandidate?)
  }

  private(set) var step = Step.list
  private(set) var isListening = false
  /// Said under the list when something did not work there.
  private(set) var problem: String?
  /// What else a change of the new thing did, in the server's words.
  private(set) var alsoChanged: String?
  private let host: any HouseHost
  private let rooms: RoomsModel
  private let clock: any Clock<Duration>
  /// What was there before the adding.
  private var before: Set<PartId> = []

  init(rooms: RoomsModel, clock: any Clock<Duration> = ContinuousClock()) {
    self.rooms = rooms
    host = rooms.host
    self.clock = clock
  }

  // MARK: What is heard

  /// What the owner may add with a yes: it waits for somebody to add it.
  var new: [HouseCandidate] { candidates.filter { canAdd($0) && !Self.isShared($0) } }
  /// What lives in another home app already and is shared from there.
  var shared: [HouseCandidate] { candidates.filter { canAdd($0) && Self.isShared($0) } }
  /// It can be heard, and there is no way to it yet.
  var others: [HouseCandidate] { candidates.filter { !canAdd($0) } }

  /// It says so itself, with the sign of Matter for a thing that has a home. When it was first heard says nothing of
  /// that: on the first evening everything is heard for the first time.
  static func isShared(_ thing: HouseCandidate) -> Bool { thing.sign == "matter" }

  private var candidates: [HouseCandidate] { rooms.view?.candidates ?? [] }
  private func canAdd(_ thing: HouseCandidate) -> Bool {
    thing.way == .code || thing.way == .nothing
  }

  /// "6 things can be heard at home."
  var sentence: String {
    if rooms.view?.place == .away { return rooms.view?.line ?? HouseWords.notHome }
    let count = candidates.count
    if count > 0 {
      return count == 1 ? "1 thing can be heard at home." : "\(count) things can be heard at home."
    }
    return isListening ? "Listening for things at home." : "Nothing new can be heard at home."
  }

  /// Asks the server to listen, and returns when it has done so.
  func listen() async {
    guard rooms.view?.place == .here, !isListening else { return }
    isListening = true
    problem = nil
    do {
      let until = try await host.findDevices()
      let left = max(0, until - (rooms.view?.asOf ?? until))
      try? await clock.sleep(for: min(.milliseconds(left), Self.longest))
    } catch { problem = Self.words(error) }
    isListening = false
  }

  func putAway(_ thing: HouseCandidate) {
    problem = nil
    Task {
      do { try await host.putAway(candidate: thing.key) } catch { problem = Self.words(error) }
    }
  }

  // MARK: Adding

  func choose(_ thing: HouseCandidate) {
    if thing.way == .nothing { add(thing, code: nil) } else { step = .code(thing) }
  }

  func show(_ app: HomeApp) { step = .steps(app) }
  func askForCode() { step = .code(nil) }
  func backToList() { step = .list }

  /// The code goes into the request and is kept nowhere.
  func add(_ thing: HouseCandidate?, code: String?) {
    before = Set(rooms.view?.parts.map(\.id) ?? [])
    step = .adding
    Task {
      do {
        let answer = try await host.pair(candidate: thing?.key, code: code)
        guard answer.state == .added else {
          step = .failed(answer.words, thing)
          return
        }
      } catch {
        step = .failed(Self.words(error), thing)
        return
      }
      // It is added, whatever becomes of this reading. What it is stands there as soon as one succeeds.
      await rooms.readAgain()
      step = .added
    }
  }

  /// The parts that came with it.
  var added: [HousePart] { (rooms.view?.parts ?? []).filter { !before.contains($0.id) } }

  /// The page is closed. What is under way goes on, and how it ends waits in Rooms.
  func close() { rooms.left = step == .adding ? self : nil }

  /// How it stands, for the page of the rooms.
  var short: LocalizedStringKey {
    switch step {
    case .added: "Added a device"
    case .failed: "Not added"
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
      await rooms.readAgain()
    }
  }

  static func words(_ error: any Error) -> String {
    switch error as? HouseError {
    case .notSent: "Not sent: no way to the server."
    case .noWord: "No word from the server. Look in Rooms before you try again."
    default: "That did not work."
    }
  }

  private static let longest: Duration = .seconds(60)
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
