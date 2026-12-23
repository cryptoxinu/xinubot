import Foundation

/// A message for the Messages app, which the owner sends there.
public struct ComposeRequest: Sendable, Equatable {
  public let participants: [String]
  public let text: String

  public init(participants: [String], text: String) {
    self.participants = participants
    self.text = text
  }
}

public enum ComposeResult: Sendable, Equatable { case opened, copied, failed }

public protocol LinkOpener: Sendable {
  /// The system browser, after the app's own confirmation.
  func browse(_ url: URL) async -> Bool
  /// The app of the private network, or its page in the store.
  func openNetworkApp() async
  func consent(_ url: URL, callbackScheme: String) async throws -> URL
  func compose(_ request: ComposeRequest) async -> ComposeResult
}
