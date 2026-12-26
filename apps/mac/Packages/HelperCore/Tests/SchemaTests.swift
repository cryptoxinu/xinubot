import Testing
import XinuProtocol

@testable import HelperCore

/// The limits that the daemon has in `proto/src/validator.ts`.
@Suite("helper-schema") struct SchemaTests {
  struct Limit: Sendable, CustomTestStringConvertible {
    let method: HelperMethod
    let most: Int
    /// What the field holds beside the text in it.
    let beside: Int
    let params: @Sendable (_ text: String) -> JSONValue
    var testDescription: String { method.rawValue }
  }

  static let limits = [
    Limit(method: .appleCalendarUpdate, most: 100_000, beside: 6) {
      .object([
        "id": .string("a"), "version": .string("1"), "scope": .string("this"),
        "changes": .object(["title": .string($0)]),
      ])
    },
    Limit(method: .appleRemindersUpdate, most: 100_000, beside: 6) {
      .object([
        "id": .string("a"), "version": .string("1"), "changes": .object(["title": .string($0)]),
      ])
    },
    Limit(method: .systemPolicySeen, most: 1_048_576, beside: 2) {
      .object([
        "kind": .string("text_rule"), "key": .string("a"),
        "value": .array([.string($0), .null]),
        "signed": .object([
          "body": .string("{}"), "keyId": .string("key"), "signature": .string("sig"),
        ]),
      ])
    },
    Limit(method: .systemSecretPut, most: 100_000, beside: 0) {
      .object(["name": .string("provider.a"), "value": .string($0)])
    },
  ]

  @Test(arguments: limits) func aValueHasTheSizeThatTheSchemaSays(_ limit: Limit) throws {
    // One for each value, and the length of every text and field name in UTF-16.
    let text = "\u{E9}\u{1D11E}" + String(repeating: "x", count: limit.most - limit.beside - 1 - 3)
    try HelperSchema.shared.check(limit.method, from: "daemon", params: limit.params(text))
    let fault = #expect(throws: HelperFailure.self) {
      try HelperSchema.shared.check(limit.method, from: "daemon", params: limit.params(text + "x"))
    }
    #expect(fault?.code == .invalidArgument)
  }
}
