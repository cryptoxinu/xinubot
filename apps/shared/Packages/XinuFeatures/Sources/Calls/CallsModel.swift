import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// What the page of the calls knows and does. Everything on it is read from the Mac, and nothing is kept here.
@MainActor @Observable
final class CallsModel {
  private(set) var view: CallsView?
  private(set) var isBusy = false
  var problem: String?

  // What the owner writes before it is offered.
  var account: String?
  var line = ""
  var lineMonth = 20
  var name = ""
  var number = ""
  var code = ""
  var minutes = 5
  var answerMonth = 20
  var calendar: String?
  var days = Days.workdays
  var from = 9
  var to = 17
  var length = 30
  var mayMove = false

  @ObservationIgnored let host: any CallsHost
  @ObservationIgnored private let zone: String

  /// 0 is Sunday.
  enum Days: String, CaseIterable, Hashable {
    case workdays = "Monday to Friday"
    case noSunday = "Monday to Saturday"
    case all = "every day"

    var numbers: [Int] {
      switch self {
      case .workdays: [1, 2, 3, 4, 5]
      case .noSunday: [1, 2, 3, 4, 5, 6]
      case .all: [0, 1, 2, 3, 4, 5, 6]
      }
    }
  }

  init(_ host: any CallsHost, zone: String = TimeZone.current.identifier) {
    self.host = host
    self.zone = zone
  }

  var lineAccount: String? { account ?? view?.lines.first?.accountId }
  var isLineOn: Bool { view?.line?.state == .on }

  func read() async { await run { try await $0.callsView() } }

  func choose(
    keepText: Bool? = nil, takes: CallsChoice.Takes? = nil, opening: CallsChoice.Opening? = nil,
    voice: CallVoice? = nil
  ) async {
    let choice = CallsChoice(
      clientOpId: "", keepText: keepText, takes: takes, opening: opening, voice: voice)
    await run { try await $0.choose(choice) }
  }

  func sendCode() async {
    let said = CallsNumber(clientOpId: "", name: name, number: number)
    await run { try await $0.say(said) }
  }

  func checkCode() async {
    let said = CallsNumber(clientOpId: "", code: code)
    code = ""
    await run { try await $0.say(said) }
  }

  func endLine() async { await run { try await $0.endLine() } }
  func endAnswering() async { await run { try await $0.endAnswering() } }

  /// The sheet of the phone service, to be read and signed. Nil: `problem` says why there is none.
  func lineSheet() async -> OwnerBody? {
    guard let account = lineAccount else { return nil }
    let wish = PhoneLineWish(
      clientOpId: "", accountId: account, number: line, monthMicro: lineMonth * Self.dollar)
    return await offered {
      .phoneLine(
        OwnerPhoneLine(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", sheet: try await $0.offer(wish).sheet))
    }
  }

  func answeringSheet() async -> OwnerBody? {
    let times = calendar.map {
      AnsweringTimes(
        accountId: $0, zone: zone,
        open: [CallOpenTime(days: days.numbers, from: Self.hour(from), to: Self.hour(to))],
        minutes: length, mayMove: mayMove)
    }
    let wish = AnsweringWish(
      clientOpId: "", minutes: minutes, monthMicro: answerMonth * Self.dollar, appointments: times)
    return await offered {
      .answering(
        OwnerAnswering(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", sheet: try await $0.offer(wish).sheet))
    }
  }

  static let dollar = 1_000_000
  static func hour(_ hour: Int) -> String { hour < 10 ? "0\(hour):00" : "\(hour):00" }

  private func offered(
    _ work: @MainActor (any CallsHost) async throws -> OwnerBody
  ) async -> OwnerBody? {
    guard !isBusy else { return nil }
    (isBusy, problem) = (true, nil)
    defer { isBusy = false }
    do { return try await work(host) } catch is CancellationError { return nil } catch {
      problem = Words.problem(error)
      return nil
    }
  }

  private func run(_ work: @MainActor (any CallsHost) async throws -> CallsView) async {
    guard !isBusy else { return }
    (isBusy, problem) = (true, nil)
    defer { isBusy = false }
    do { view = try await work(host) } catch is CancellationError {} catch {
      problem = Words.problem(error)
    }
  }
}
