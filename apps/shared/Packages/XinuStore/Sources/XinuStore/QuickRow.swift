import Foundation
import GRDB
import XinuProtocol

/// One quick question of the Mac: whom it asks, in which space, and the talk that it became. Its words and files are an
/// unsent text like any other, under an id that only this device knows.
public struct QuickQuestion: Sendable, Equatable, Codable, Identifiable {
  public let id: ThreadId
  /// Nil until the list of the bots is here.
  public var bot: Slug?
  /// Nil until the owner chose one. Nothing else ever chooses it.
  public var space: Slug?
  /// The talk that was made of it, once it was sent.
  public var talk: ThreadId?

  public init(bot: Slug? = nil, space: Slug? = nil) {
    id = Self.prefix + UUID().uuidString.lowercased()
    (self.bot, self.space) = (bot, space)
  }

  static let prefix = "quick:"

  /// The daemon has no such talk and never hears of what is written there.
  public static func isOnlyHere(_ thread: ThreadId) -> Bool { thread.hasPrefix(prefix) }
}

/// The quick questions of this Mac, the one in the panel first.
public struct QuickQuestions: Sendable, Equatable, Codable {
  public var all: [QuickQuestion] = []

  public init(_ all: [QuickQuestion] = []) { self.all = all }
}

extension Store {
  public func quickQuestions() async throws -> QuickQuestions {
    try await db.read { db in
      try String.fetchOne(db, sql: "SELECT opened(json) FROM quick").flatMap {
        try? decoded(QuickQuestions.self, $0)
      } ?? QuickQuestions()
    }
  }

  /// Words of a question that is no longer in the list go in the same step. Nothing could show them any more.
  public func keep(_ questions: QuickQuestions) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO quick (id, json) VALUES (1, sealed(?))",
        arguments: [try encoded(questions)])
      let known = Set(questions.all.map(\.id))
      for thread in try String.fetchAll(db, sql: "SELECT thread_id FROM composer")
      where QuickQuestion.isOnlyHere(thread) && !known.contains(thread) {
        try db.execute(sql: "DELETE FROM composer WHERE thread_id = ?", arguments: [thread])
      }
    }
  }
}
