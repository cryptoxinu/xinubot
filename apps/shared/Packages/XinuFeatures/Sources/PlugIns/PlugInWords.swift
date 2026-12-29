import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the app says about plug-ins. Every word of their authors stands apart from these.
enum PlugInWords {
  static let title = "Plug-ins"
  static let card = "Skills that others wrote"
  static let promise = "Nothing in it runs, and nothing is on before you say so."
  static let answered = "This was answered already, or it is no longer asked."
  static let notYet = "Not yet: programs run only once Xinu Bot has a closed-off place for them."
  /// A program of a skill. Newer daemons run it in the bot's own Mac and say nothing against it.
  static func program(_ one: ExtensionScript) -> String {
    one.unsupported == nil ? "Runs in the bot’s own Mac alone, once you turn on what uses it." : notYet
  }

  // MARK: How one is

  /// The line under its name in the list.
  static func line(_ one: ExtensionShown) -> String {
    switch one.state {
    case .offered: return "Waits for your yes"
    case .filesChanged: return one.proposalId == nil ? "Off" : "Off. Waits for your yes"
    case .installed, .unknown:
      if let update = one.update {
        return update.way == .back ? "The version before waits for your yes" : "A new version waits"
      }
      let skills = skills(one.items)
      guard !skills.isEmpty else { return tools(one) }
      let on = skills.count(where: \.enabled)
      if on == 0 { return "Nothing is on" }
      return "\(on) of \(several(skills.count, "skill", "skills")) on"
    }
  }

  /// One without a skill can still bring a program with tools.
  private static func tools(_ one: ExtensionShown) -> String {
    let servers = one.items.filter(runs).compactMap {
      if case .localServer(let server) = $0 { server } else { nil }
    }
    guard one.state == .installed, !servers.isEmpty else {
      return "Nothing in it can be turned on yet"
    }
    return servers.contains { $0.added != nil } ? "Its tools are added" : "Its tools can be added"
  }

  static func skills(_ items: [ExtensionItem]) -> [ExtensionSkill] {
    items.compactMap { if case .skill(let skill) = $0 { skill } else { nil } }
  }

  /// Why it is off, and what comes next.
  static func off(_ off: ExtensionOff, _ source: ExtensionSource?) -> String {
    let start = "Its files on your Mac are gone or are not those that you signed, so it is off."
    return "\(start) \(found(off.found, isArchive: isArchive(source)))"
  }
  private static func found(_ found: ExtensionOff.Found, isArchive: Bool) -> String {
    switch found {
    case .offered: "What you signed is here again. Sign once more, then turn on what you need."
    case .looking: "Your Mac is fetching it again."
    case .sameFiles: "What you signed is still where it came from."
    case .otherFiles: "Where it came from there is something else now."
    case .unreachable where isArchive: "Choose its file again to go on with it."
    case .unreachable: "Where it came from cannot be reached. Your Mac tries again by itself."
    case .importAgain:
      "Your Mac stopped trying after two interrupted downloads. Import it again to continue."
    case .notLooked: "Nobody has looked yet whether it is still where it came from."
    case .notKnown, .unknown: "Nobody knows any more where it came from. Add it once more."
    }
  }
  static func isArchive(_ source: ExtensionSource?) -> Bool {
    switch source {
    case .archive: true
    case .catalogue(let list): if case .archive = list.in { true } else { false }
    default: false
    }
  }

  // MARK: What it brings

  /// What only shows when somebody looks into the file.
  static func notes(_ skill: ExtensionSkill, runsScripts: Bool = false) -> [String] {
    var all: [String] = []
    if skill.command == true { all.append("Only you start it, with /\(skill.name)") }
    if skill.scripts > 0 {
      all.append(
        runsScripts
          ? "\(several(skill.scripts, "program in it runs", "programs in it run")) in the bot’s own Mac"
          : "\(several(skill.scripts, "program in it stays", "programs in it stay")) off")
    }
    if skill.hidden.characters > 0 {
      all.append(
        "Holds \(several(skill.hidden.characters, "character", "characters")) that nobody sees")
    }
    if skill.hidden.comments > 0 {
      all.append("Holds \(several(skill.hidden.comments, "comment", "comments")) that nobody sees")
    }
    return all
  }

  static func wants(_ server: ExtensionLocalServer) -> [String] {
    [
      ("Starts", [server.commandLine.joined(separator: " ")].filter { !$0.isEmpty }),
      ("Would reach", server.hosts), ("Would read", server.readPaths),
      ("Would write", server.writePaths), ("Would be given", server.secrets),
      ("Also names", server.more),
    ].compactMap { listed($0.0, $0.1) }
  }
  static func wants(_ server: ExtensionRemoteServer) -> [String] {
    [("Leads to", [server.origin]), ("Wants", server.secrets), ("Also names", server.more)]
      .compactMap { listed($0.0, $0.1) }
  }
  static func listed(_ what: String, _ all: [String]) -> String? {
    all.isEmpty ? nil : "\(what): \(all.joined(separator: ", "))"
  }

  static func never(_ kind: ExtensionUnsupported.Kind) -> String {
    switch kind {
    case .hook: "A hook, which would run by itself"
    case .agent: "A bot of its own"
    case .program: "A program that nothing here starts"
    case .other, .unknown: "Nothing here knows what to do with it"
    }
  }

  // MARK: Another version

  static func way(_ update: ExtensionUpdate) -> String {
    let version = update.version.map { " \($0)" } ?? ""
    return update.way == .back ? "Back to version\(version)" : "New version\(version)"
  }
  /// What the update does to the skills and all else, by the names of the things.
  static func changes(_ update: ExtensionUpdate, of now: ExtensionShown) -> [String] {
    let names = Dictionary(
      (now.items + update.items).map { ($0.id, $0.name) }, uniquingKeysWith: { $1 })
    func line(_ what: String, _ ids: [String]) -> String? {
      listed(what, ids.map { names[$0] ?? $0 })
    }
    return [
      line("New, and off", update.added), line("Changed, and off", update.changed),
      line("No longer in it", update.gone),
    ].compactMap(\.self)
  }
  static func files(_ update: ExtensionUpdate) -> String {
    guard let all = update.differences else {
      return "The files of the version you have are gone, so nothing can be compared."
    }
    let count = all.count + (update.moreDifferences ?? 0)
    return count == 0 ? "No file is different" : "\(several(count, "file", "files")) different"
  }
  static func what(_ difference: ExtensionDifference.What) -> String {
    switch difference {
    case .new: "New"
    case .gone: "Gone"
    case .changed, .unknown: "Changed"
    }
  }

  // MARK: Where it came from

  static func from(_ source: ExtensionSource?, _ git: ExtensionCommit?) -> String {
    if let git {
      let place = git.url.hasPrefix("https://") ? String(git.url.dropFirst(8)) : git.url
      return git.version.map { "\(place), \($0)" } ?? place
    }
    return switch source {
    case .folder: "A folder on your Mac"
    case .archive: "A file that you chose"
    case .catalogue: "A list that you chose"
    default: "Not known any more"
    }
  }

  // MARK: What went wrong

  static func problem(_ error: any Error) -> String {
    switch error {
    case let failure as PlugInFailure:
      sentence(failure.message) ?? "Your Mac could not go through it. Try it once more."
    // Only the daemon knows what is wrong with an address or a file, and says it in plain words.
    case DaemonError.refused(let body) where body.code == .invalidArgument:
      sentence(body.message) ?? Words.problem(error)
    default: ImportWords.problem(error)
    }
  }
  static func sentence(_ words: String?) -> String? {
    guard let words, let first = words.first else { return nil }
    let end = [".", "?", "!"].contains { words.hasSuffix($0) } ? "" : "."
    return first.uppercased() + words.dropFirst() + end
  }

  static func several(_ count: Int, _ one: String, _ more: String) -> String {
    "\(count) \(count == 1 ? one : more)"
  }
}

extension ExtensionItem {
  var id: String {
    switch self {
    case .skill(let one): one.id
    case .script(let one): one.id
    case .localServer(let one): one.id
    case .remoteServer(let one): one.id
    case .unknown(let kind, _): kind
    }
  }
  var name: String {
    switch self {
    case .skill(let one): one.name
    case .script(let one): one.path
    case .localServer(let one): one.name
    case .remoteServer(let one): one.name
    case .unknown(let kind, _): kind
    }
  }
}

/// The question of a plug-in on the sheet that signs it. The daemon writes it as the first line of the text, and the two
/// lines after it say which one it is about, so that no other text passes for one.
struct PlugInQuestion: Equatable {
  let title: String
  let act: String

  init?(_ change: String) {
    let lines = change.split(separator: "\n", maxSplits: 3, omittingEmptySubsequences: false)
    guard lines.count > 3, lines[1].wholeMatch(of: /Its name here: [a-z0-9\-]+/) != nil,
      lines[2].wholeMatch(of: /Its digest: [0-9a-f]{64}/) != nil
    else { return nil }
    let first = String(lines[0])
    let acts = [
      ("Install the plug-in \"", "Install"), ("Update the plug-in \"", "Update"),
      ("Go back to the version before of the plug-in \"", "Go back"),
    ]
    guard let act = acts.first(where: { first.hasPrefix($0.0) }) else { return nil }
    (title, self.act) = (first, act.1)
  }
}
