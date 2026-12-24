import Foundation

public struct PushRegistration: Sendable, Equatable {
  public let token: String
  public let environment: String
  public let topic: String
  public let pushKey: String

  public init(token: String, environment: String, topic: String, pushKey: String) {
    self.token = token
    self.environment = environment
    self.topic = topic
    self.pushKey = pushKey
  }
}

public struct Notice: Sendable, Equatable {
  /// The card or the thread it is about.
  public let id: String
  public let title: String
  public let body: String
  public let urgent: Bool

  public init(id: String, title: String, body: String, urgent: Bool = false) {
    self.id = id
    self.title = title
    self.body = body
    self.urgent = urgent
  }
}

public protocol Notifier: Sendable {
  /// Nil where notices are local.
  func register() async throws -> PushRegistration?
  func show(_ notice: Notice) async
  func withdraw(_ ids: [String]) async
  func delivered() async -> [String]
  func setBadge(_ count: Int) async
}
