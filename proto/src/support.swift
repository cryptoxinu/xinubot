import Foundation

/// Any JSON value. A whole number stays one; `canonicalJson` refuses the others.
public enum JSONValue: Codable, Sendable, Hashable {
  case null
  case bool(Bool)
  case integer(Int64)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  /// As in `proto/src/validator.ts`.
  public static let maxDepth = 64

  public init(from decoder: any Decoder) throws {
    guard decoder.codingPath.count <= Self.maxDepth else {
      throw decoder.fault("nested too deeply")
    }
    let value = try decoder.singleValueContainer()
    if value.decodeNil() {
      self = .null
    } else if let bool = try? value.decode(Bool.self) {
      self = .bool(bool)
    } else if let integer = try? value.decode(Int64.self) {
      self = .integer(integer)
    } else if let number = try? value.decode(Double.self) {
      self = .number(number)
    } else if let string = try? value.decode(String.self) {
      self = .string(string)
    } else if var list = try? decoder.unkeyedContainer() {
      var items: [JSONValue] = []
      while !list.isAtEnd { items.append(try list.decode(JSONValue.self)) }
      self = .array(items)
    } else {
      let fields = try decoder.container(keyedBy: AnyKey.self)
      var object: [String: JSONValue] = [:]
      for key in fields.allKeys {
        object[key.stringValue] = try fields.decode(JSONValue.self, forKey: key)
      }
      self = .object(object)
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var value = encoder.singleValueContainer()
    switch self {
    case .null: try value.encodeNil()
    case .bool(let bool): try value.encode(bool)
    case .integer(let integer): try value.encode(integer)
    case .number(let number): try value.encode(number)
    case .string(let string): try value.encode(string)
    case .array(let items): try value.encode(items)
    case .object(let object): try value.encode(object)
    }
  }
}

public typealias JSONObject = [String: JSONValue]

/// A field that is always there and may be null.
public enum Nullable<Value: Codable & Sendable & Equatable>: Codable, Sendable, Equatable {
  case null
  case value(Value)

  public var value: Value? {
    if case .value(let value) = self { value } else { nil }
  }

  public init(from decoder: any Decoder) throws {
    let single = try decoder.singleValueContainer()
    self = single.decodeNil() ? .null : .value(try single.decode(Value.self))
  }

  public func encode(to encoder: any Encoder) throws {
    var single = encoder.singleValueContainer()
    switch self {
    case .null: try single.encodeNil()
    case .value(let value): try single.encode(value)
    }
  }
}

/// A list of words that a newer daemon may have made longer.
public protocol OpenEnum: Codable, Sendable, Hashable {
  init(rawValue: String)
  var rawValue: String { get }
}

extension OpenEnum {
  public init(from decoder: any Decoder) throws {
    self.init(rawValue: try decoder.singleValueContainer().decode(String.self))
  }

  public func encode(to encoder: any Encoder) throws {
    var value = encoder.singleValueContainer()
    try value.encode(rawValue)
  }
}

public struct AnyKey: CodingKey {
  public let stringValue: String
  public var intValue: Int? { nil }
  public init(stringValue: String) { self.stringValue = stringValue }
  public init?(intValue: Int) { nil }
}

extension Decoder {
  func fault(_ why: String) -> DecodingError {
    .dataCorrupted(.init(codingPath: codingPath, debugDescription: why))
  }

  func require(_ condition: Bool, _ field: String) throws {
    if !condition { throw fault("\(field) is not allowed") }
  }

  /// For a signed body: refuses a field that this version does not know.
  func allowOnly(_ names: Set<String>) throws {
    let keys = try container(keyedBy: AnyKey.self).allKeys
    try require(keys.allSatisfy { names.contains($0.stringValue) }, "an unknown field")
  }

  func tag(_ name: String) throws -> String {
    try container(keyedBy: AnyKey.self).decode(String.self, forKey: AnyKey(stringValue: name))
  }
}
