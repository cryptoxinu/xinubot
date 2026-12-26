import Foundation

/// A message for the Messages app, which the owner sends there.
public struct ComposeRequest: Sendable, Equatable {
  public let participants: [String]
  public let text: String

  public init(participants: [String], text: String) {
    self.participants = participants
    self.text = text
  }

  /// The chat with one person, for where Messages can only be opened and not filled in. A group has no address. The
  /// words are not part of it, as an address can be written down on its way.
  public var chat: URL? {
    guard participants.count == 1, let one = participants.first,
      let handle = one.addingPercentEncoding(withAllowedCharacters: Self.ofAHandle), !handle.isEmpty
    else { return nil }
    return URL(string: "sms:\(handle)")
  }
  private static let ofAHandle = CharacterSet(
    charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+@.-_")
}

public enum ComposeResult: Sendable, Equatable {
  /// It was filled in and shown. Whether it went, only the owner knows.
  case opened
  /// Messages is open, and the text is on the pasteboard.
  case copied
  /// The owner closed it and sent nothing.
  case closed
  case failed
}

public protocol LinkOpener: Sendable {
  /// The system browser, after the app's own confirmation.
  func browse(_ url: URL) async -> Bool
  func consent(_ url: URL, callbackScheme: String) async throws -> URL
  /// False: this device can only take the text along, and the button says so.
  @MainActor var fillsInMessages: Bool { get }
  /// Shows Messages with this text and these people. It sends nothing.
  func compose(_ request: ComposeRequest) async -> ComposeResult
}
