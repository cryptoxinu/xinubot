import Foundation
import XinuProtocol

/// Checks a value against the generated schema: an unknown method, an extra field and an oversized value are refused.
public struct HelperSchema: Sendable {
  public static let shared = HelperSchema(text: helperSchemaText)

  private struct Method {
    let from: String
    /// After such a call without an answer nobody knows whether it was carried out.
    let changes: Bool
    /// It carries a permission that the owner signed.
    let isSigned: Bool
    let params: JSONObject
    let result: JSONObject
  }

  private let methods: [String: Method]
  private let types: [String: JSONObject]
  private let patterns: [String: NSRegularExpression]

  init(text: String) {
    guard case .object(let root)? = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    else { preconditionFailure("the generated schema is not JSON") }
    let types = root.object("$defs").mapValues(\.fields)
    self.types = types
    func isSigned(_ node: JSONObject) -> Bool {
      if ["#/$defs/SignedAuthority", "#/$defs/OwnerSigned"].contains(node["$ref"]?.text) {
        return true
      }
      if let ref = node["$ref"]?.text {
        return isSigned(types[String(ref.dropFirst("#/$defs/".count))] ?? [:])
      }
      return node.object("properties").values.contains { isSigned($0.fields) }
    }
    methods = root.object("methods").mapValues { value in
      let m = value.fields
      return Method(
        from: m["from"]?.text ?? "", changes: m["changes"] != .bool(false),
        isSigned: isSigned(m.object("params")), params: m.object("params"),
        result: m.object("result"))
    }
    var found: [String: NSRegularExpression] = [:]
    func collect(_ value: JSONValue) {
      switch value {
      case .object(let fields):
        if let pattern = fields["pattern"]?.text {
          found[pattern] = try? NSRegularExpression(pattern: pattern)
        }
        fields.values.forEach(collect)
      case .array(let items): items.forEach(collect)
      default: break
      }
    }
    collect(.object(root))
    patterns = found
  }

  func changes(_ method: HelperMethod) -> Bool { methods[method.rawValue]?.changes ?? true }
  func isSigned(_ method: HelperMethod) -> Bool { methods[method.rawValue]?.isSigned ?? true }

  /// Throws unless `method` belongs to that caller and the parameters are right.
  public func check(_ method: HelperMethod, from: String, params: JSONValue) throws {
    guard let m = methods[method.rawValue], m.from == from else {
      throw HelperFailure(.unsupported, "no such operation")
    }
    guard fits(params, m.params) else {
      throw HelperFailure(.invalidArgument, "\(method.rawValue) got a wrong argument")
    }
  }

  public func check(_ method: HelperMethod, result: JSONValue) throws {
    guard let m = methods[method.rawValue], fits(result, m.result) else {
      throw HelperFailure(.toolFailed, "\(method.rawValue) got an answer of another form")
    }
  }

  private func fits(_ value: JSONValue, _ node: JSONObject) -> Bool {
    if let most = node["maxSize"]?.integer, value.size > most { return false }
    if let ref = node["$ref"]?.text {
      guard let type = types[String(ref.dropFirst("#/$defs/".count))] else { return false }
      return fits(value, type)
    }
    if let any = node["anyOf"]?.items { return any.contains { fits(value, $0.fields) } }
    if let constant = node["const"] { return value == constant }
    if let one = node["oneOf"]?.items {
      return one.filter { fits(value, $0.fields) }.count == 1
    }
    switch node["type"]?.text {
    case "object":
      guard case .object(let fields) = value else { return false }
      guard node["additionalProperties"] == .bool(false) else { return true }
      let known = node.object("properties")
      let required = node["required"]?.items ?? []
      return required.allSatisfy { fields[$0.text ?? ""] != nil }
        && fields.allSatisfy { name, inner in known[name].map { fits(inner, $0.fields) } ?? false }
    case "array":
      guard case .array(let items) = value else { return false }
      if let most = node["maxItems"]?.integer, items.count > most { return false }
      let item = node.object("items")
      return items.allSatisfy { fits($0, item) }
    case "string":
      guard case .string(let text) = value else { return false }
      if let most = node["maxLength"]?.integer, text.utf16.count > most { return false }
      if let words = node["enum"]?.items, !words.contains(value) { return false }
      if let pattern = node["pattern"]?.text {
        let all = NSRange(location: 0, length: text.utf16.count)
        // `$` also matches before a last line break, which the other side does not allow.
        guard !text.hasSuffix("\n"), let expression = patterns[pattern],
          expression.firstMatch(in: text, range: all) != nil
        else { return false }
      }
      return true
    case "integer":
      guard case .integer(let number) = value else { return false }
      return number >= node["minimum"]?.integer ?? .min
        && number <= node["maximum"]?.integer ?? .max
    case "boolean":
      if case .bool = value { return true }
      return false
    case "null": return value == .null
    default: return true
    }
  }
}

extension JSONValue {
  var fields: JSONObject { if case .object(let fields) = self { fields } else { [:] } }
  var items: [JSONValue]? { if case .array(let items) = self { items } else { nil } }
  var text: String? { if case .string(let text) = self { text } else { nil } }
  var integer: Int64? { if case .integer(let number) = self { number } else { nil } }
  /// `sizeOf` in `proto/src/validator.ts`: one for each value, and the length of every string and field name.
  var size: Int {
    switch self {
    case .string(let text): 1 + text.utf16.count
    case .array(let items): items.reduce(1) { $0 + $1.size }
    case .object(let fields): fields.reduce(1) { $0 + $1.key.utf16.count + $1.value.size }
    default: 1
    }
  }
}

extension JSONObject {
  func object(_ name: String) -> JSONObject { self[name]?.fields ?? [:] }
}
