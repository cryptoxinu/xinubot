import Foundation
import XinuProtocol

/// What a daemon takes that can be older than this app: a phone is updated by itself, and the Mac waits for the owner.
struct Spoken: Sendable {
  /// The newest protocol of the daemon, as its greeting said it. Until then nothing but the greeting is sent.
  var max = ProtocolRange.own.max
  /// A test names others than those that ship.
  var additions = Addition.all

  func lacksSomething(of method: String, _ path: String) -> Bool { !newer(method, path).isEmpty }

  private func newer(_ method: String, _ path: String) -> [Addition] {
    let newer = additions.filter { $0.since > max }
    guard !newer.isEmpty, let route = Self.route(method, path, additions) else { return [] }
    return newer.filter { $0.route == route }
  }

  /// Without the fields that this daemon does not know. For a route or a value that it does not know it throws: a
  /// "tonight" that went missing on the way would be done now.
  func fit(_ method: String, _ path: String, _ body: JSONObject) throws -> JSONObject {
    let newer = newer(method, path)
    guard !newer.isEmpty else { return body }
    let isThere = newer.allSatisfy { new in
      guard !new.at.isEmpty else { return false }
      guard let value = new.value else { return true }
      return !JSONValue.object(body).has(.string(value), at: new.at[...])
    }
    guard isThere else { throw DaemonError.tooOld(.daemon) }
    var less = JSONValue.object(body)
    for new in newer where new.value == nil { less.remove(new.at[...]) }
    guard case .object(let fields) = less else { return body }
    return fields
  }

  /// The same for what a path asks after its question mark.
  func fit(_ method: String, _ path: String) throws -> String {
    guard lacksSomething(of: method, path), var parts = URLComponents(string: path) else {
      return path
    }
    let asked = parts.queryItems ?? []
    let fields = asked.map { ($0.name, JSONValue.string($0.value ?? "")) }
    let kept = try fit(method, path, JSONObject(fields) { first, _ in first })
    guard kept.count < fields.count else { return path }
    let rest = asked.filter { kept[$0.name] != nil }
    parts.queryItems = rest.isEmpty ? nil : rest
    return parts.string ?? path
  }

  /// Whether the daemon has this route of the protocol, such as `POST /threads/{id}/messages`.
  func has(_ route: String) -> Bool {
    !additions.contains { $0.route == route && $0.at.isEmpty && $0.since > max }
  }

  /// The route that a path names. Words that stand there win over places that hold anything.
  static func route(_ method: String, _ path: String, _ additions: [Addition]) -> String? {
    let parts = path.prefix { $0 != "?" }.split(separator: "/", omittingEmptySubsequences: false)
    let known = Set(Route.all.map { "\($0.method) \($0.path)" } + additions.map(\.route))
    let fitting = known.filter { route in
      let words = route.split(separator: " ")
      guard words.count == 2, words[0] == method else { return false }
      let steps = words[1].split(separator: "/", omittingEmptySubsequences: false)
      return steps.count == parts.count
        && zip(steps, parts).allSatisfy { $0 == $1 || ($0.hasPrefix("{") && !$1.isEmpty) }
    }
    return fitting.min { $0.count { $0 == "{" } < $1.count { $0 == "{" } }
  }
}

extension JSONValue {
  /// A step is the name of a field, `[]` for each entry of a list, or `type=image` where the value has to be that member.
  fileprivate func has(_ value: JSONValue, at way: ArraySlice<String>) -> Bool {
    guard let step = way.first else { return self == value }
    let rest = way.dropFirst()
    if step == "[]" {
      guard case .array(let entries) = self else { return false }
      return entries.contains { $0.has(value, at: rest) }
    }
    guard case .object(let fields) = self else { return false }
    if let (name, member) = Self.member(step) {
      return fields[name] == .string(member) && has(value, at: rest)
    }
    return fields[step]?.has(value, at: rest) == true
  }

  fileprivate mutating func remove(_ way: ArraySlice<String>) {
    guard let step = way.first else { return }
    let rest = way.dropFirst()
    if step == "[]" {
      guard case .array(var entries) = self else { return }
      for index in entries.indices { entries[index].remove(rest) }
      self = .array(entries)
      return
    }
    guard case .object(var fields) = self else { return }
    if let (name, member) = Self.member(step) {
      if fields[name] == .string(member) { remove(rest) }
      return
    }
    if rest.isEmpty { fields[step] = nil } else { fields[step]?.remove(rest) }
    self = .object(fields)
  }

  private static func member(_ step: String) -> (name: String, value: String)? {
    let parts = step.split(separator: "=", maxSplits: 1)
    return parts.count == 2 ? (String(parts[0]), String(parts[1])) : nil
  }
}
