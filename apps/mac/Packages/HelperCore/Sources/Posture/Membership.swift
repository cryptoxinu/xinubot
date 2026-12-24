import XinuProtocol

/// Who is in a group of this Mac, with groups inside it and in the way macOS itself decides it.
enum Members: Sendable, Equatable {
  case names(Set<String>)
  /// macOS has no such group.
  case noGroup
  case unknown
}

struct Membership: Sendable {
  let commands: any CommandRunner

  private static let directory = "/usr/bin/dscl"
  /// Accounts of people begin here. The ones of macOS itself have a lower number or a name that begins with `_`.
  private static let firstPerson = 500

  func members(of group: String) async -> Members {
    var visited: Set<String> = []
    let listed = await walk(group, &visited)
    guard case .names(let names) = listed else { return listed }
    guard let people = await people() else { return .unknown }
    // A person can be in the group by an id alone, which no list of names shows. So macOS is asked about each one.
    let inside = await withTaskGroup(of: (String, Bool?).self) { asked in
      for name in people { asked.addTask { (name, await isMember(name, group)) } }
      var inside: Set<String>? = []
      for await (name, answer) in asked {
        guard let answer else {
          inside = nil
          continue
        }
        if answer { inside?.insert(name) }
      }
      return inside
    }
    return inside.map { .names(names.union($0)) } ?? .unknown
  }

  /// The names in the group and in every group inside it.
  private func walk(_ group: String, _ visited: inout Set<String>) async -> Members {
    guard visited.insert(group).inserted else { return .names([]) }
    let answer = await commands.run(
      Self.directory, [".", "-read", "/Groups/\(group)", "GroupMembership", "NestedGroups"])
    guard let answer else { return .unknown }
    // The status and the text with which the tool says that the record is not there.
    if answer.status == 56 && answer.output.contains("eDSRecordNotFound") { return .noGroup }
    guard answer.status == 0, let members = values("GroupMembership", answer.output),
      let nested = values("NestedGroups", answer.output)
    else { return .unknown }
    var names = Set(members.filter { $0 != "root" && !$0.hasPrefix("_") })
    for id in nested {
      guard let inner = await name(ofGroup: id), case .names(let more) = await walk(inner, &visited)
      else { return .unknown }
      names.formUnion(more)
    }
    return .names(names)
  }

  /// The words of one key. Nil when the answer says neither what they are nor that there are none.
  private func values(_ key: String, _ output: String) -> [String]? {
    let lines = output.split(separator: "\n")
    if lines.contains("No such key: \(key)") { return [] }
    guard let first = lines.firstIndex(where: { $0.hasPrefix("\(key):") }) else { return nil }
    let own = lines[first].dropFirst(key.count + 1).split(separator: " ")
    // Long lists go on in lines that begin with a space.
    let more = lines[(first + 1)...].prefix { $0.hasPrefix(" ") }.flatMap {
      $0.split(separator: " ")
    }
    let all = (own + more).map(String.init)
    return all.isEmpty ? nil : all
  }

  private func name(ofGroup id: String) async -> String? {
    guard id.wholeMatch(of: /[0-9A-Fa-f-]{36}/) != nil else { return nil }
    let answer = await commands.run(
      Self.directory, [".", "-search", "/Groups", "GeneratedUID", id])
    guard let answer, answer.status == 0, let line = answer.output.split(separator: "\n").first,
      line.contains("GeneratedUID"), let end = line.firstIndex(of: "\t")
    else { return nil }
    return String(line[..<end])
  }

  private func people() async -> [String]? {
    let answer = await commands.run(Self.directory, [".", "-list", "/Users", "UniqueID"])
    guard let answer, answer.status == 0 else { return nil }
    var names: [String] = []
    for line in answer.output.split(separator: "\n") {
      let words = line.split(separator: " ")
      guard words.count == 2, let id = Int(words[1]) else { return nil }
      if id >= Self.firstPerson && !words[0].hasPrefix("_") { names.append(String(words[0])) }
    }
    return names.isEmpty ? nil : names
  }

  func isMember(_ name: String, _ group: String) async -> Bool? {
    let answer = await commands.run(
      "/usr/bin/dsmemberutil", ["checkmembership", "-U", name, "-G", group])
    guard let answer, answer.status == 0 else { return nil }
    if answer.output.contains("is not a member") { return false }
    return answer.output.contains("is a member") ? true : nil
  }
}
