import Foundation
import XinuProtocol
import XinuStore

/// A notice for a card that went once more to the devices that can answer it.
public struct CardNotice: Sendable, Equatable {
  /// How long the next one waits, as the daemon has it too (L35, rule 23).
  public static let rest: TimeInterval = 30

  /// When it was asked for here.
  public let asked: Date
  /// When it went, by device.
  public let sent: [DeviceId: Date]

  public func rests(at now: Date) -> Bool { now.timeIntervalSince(asked) < Self.rest }
}

extension Workspace {
  /// The owner's other devices that can sign.
  public func approvers() async throws -> [DeviceRecord] {
    let answer: DeviceList = try await load("/devices")
    return answer.devices.filter { $0.state == .enrolled && $0.canApprove && $0.id != deviceId }
  }

  /// What the owner calls a device, or nil for one that nobody can name now.
  public func name(of device: DeviceId) async -> String? {
    guard let answer: DeviceList = try? await load("/devices") else { return nil }
    return answer.devices.first { $0.id == device }?.name
  }

  /// Within half a minute of the last one nothing goes, whichever sheet asks.
  public func notify(card: CardId) async throws {
    if notified[card]?.rests(at: now()) == true { return }
    let answer = try await now(
      Mutation(kind: .other, route: "POST /cards/\(card)/notify", cardId: card))
    guard let said: CardNotifyAnswer = Lenient.decode(answer) else { throw DaemonError.unreadable }
    notified[card] = CardNotice(
      asked: now(),
      sent: Dictionary(said.sent.map { ($0.deviceId, Date(millis: $0.at)) }) { max($0, $1) })
  }
}
