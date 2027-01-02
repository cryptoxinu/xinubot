import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the app says about plug-ins. Every word of their authors stands apart from these.
enum PlugInWords {
  static let title = "Plug-ins"
  static let card = "More that your bots can do"
  static let promise = "Nothing runs before you say so."
  static let stopped = "You stopped it. Nothing was installed."
  static let noBot = "You have no bot yet that you could ask."
  /// What stands in the field of the chat with a bot. The owner says the rest, or sends it as it is.
  static func asks(for link: String) -> String {
    link.isEmpty ? "Find me a plug-in that can " : "Add this plug-in for me: \(link)"
  }
  /// Over what each skill of it says of itself.
  static let makersWords = "In the words of its maker."
  static let answered = "This was answered already, or it is no longer asked."
  static let notYet = "Not yet: programs run only once Xinu Bot has a closed-off place for them."
  /// A program of a skill. Newer daemons run it in the bot's own Mac and say nothing against it.
  static func program(_ one: ExtensionScript) -> String {
    one.unsupported == nil
      ? "Runs in the bot’s own Mac alone, once you turn on what uses it." : notYet
  }

  // MARK: How one is

  /// What the bots can do with it, in one sentence: the first of its maker's, marked as such, or else what it brings by
  /// name.
  static func sentence(_ one: ExtensionShown) -> String {
    let skills = skills(one.items)
    if let said = first(of: one.description)
      ?? (skills.count == 1 ? first(of: skills[0].description) : nil)
    {
      return "Its maker says: \(said)"
    }
    guard !skills.isEmpty else { return "It says nothing about itself." }
    return "For \(skills.map { named($0.name).lowercased() }.formatted(.list(type: .and)))"
  }
  private static func first(of words: String?) -> String? {
    guard let words, !words.isEmpty else { return nil }
    var sentence: String?
    words.enumerateSubstrings(in: words.startIndex..., options: .bySentences) { found, _, _, stop in
      sentence = found
      stop = true
    }
    let trimmed = (sentence ?? words).trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }
  /// `weekly-report` as somebody would write it.
  static func named(_ name: String) -> String {
    let words = name.replacing("-", with: " ").replacing("_", with: " ")
    return words.prefix(1).uppercased() + words.dropFirst()
  }

  /// How it is, under its name on its page.
  static func state(_ one: ExtensionShown) -> String {
    switch one.state {
    case .offered: return "Waits for your yes"
    case .filesChanged: return one.proposalId == nil ? "Off" : "Off. Waits for your yes"
    case .installed, .unknown:
      if let update = one.update {
        return update.way == .back ? "The version before waits for your yes" : "A new version waits"
      }
      return isOn(one)
    }
  }
  /// The same in a word or two, at the end of its row.
  static func short(_ one: ExtensionShown) -> String {
    switch (one.state, one.update?.way) {
    case (.offered, _): "New"
    case (.filesChanged, _): "Off"
    case (_, .back?): "Go back"
    case (_, .some): "Update"
    default: isOn(one)
    }
  }
  private static func isOn(_ one: ExtensionShown) -> String {
    let skills = skills(one.items)
    let on = skills.count(where: \.enabled)
    if skills.isEmpty { return tools(one) }
    return on == 0 ? "Off" : on == skills.count ? "On" : "\(on) of \(skills.count) on"
  }

  /// One without a skill can still bring a program with tools.
  private static func tools(_ one: ExtensionShown) -> String {
    let servers: [ExtensionLocalServer] = one.items.filter(runs).compactMap {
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

  /// What it may touch, in plain words. What leads out of here has a row of its own beside these.
  static func touches(_ one: ExtensionShown) -> [String] {
    var all: [String] = []
    if !skills(one.items).isEmpty {
      all.append(
        "It gives your bots written instructions. What they may read, send or spend stays as you set it."
      )
    }
    let hasPrograms = one.items.contains {
      switch $0 {
      case .script, .localServer: true
      default: false
      }
    }
    if one.items.contains(where: runs) {
      all.append("The programs listed below can run in the bot’s own Mac. Other programs stay off.")
    } else if hasPrograms
      || one.unsupported.contains(where: { [.hook, .agent, .program].contains($0.kind) })
    {
      all.append("It also holds programs. They stay off.")
    }
    return all
  }
  static func servers(_ items: [ExtensionItem]) -> [ExtensionRemoteServer] {
    items.compactMap { if case .remoteServer(let server) = $0 { server } else { nil } }
  }
  static func reaches(_ server: ExtensionRemoteServer) -> String {
    let place =
      server.origin.hasPrefix("https://")
      ? String(server.origin.dropFirst(8)) : server.origin
    return "It wants to reach \(place). It cannot until you connect it."
  }

  /// What only shows when somebody looks into the file.
  static func notes(_ skill: ExtensionSkill, runsScripts: Bool = false) -> [String] {
    var all: [String] = []
    if skill.command == true { all.append("Only you start it, with /\(skill.name)") }
    if runsScripts && skill.scripts > 0 {
      all.append(
        "\(several(skill.scripts, "program in it runs", "programs in it run")) in the bot’s own Mac"
      )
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
  /// What the update does to what the bots can do. Every file of it stands in the technical details and in what is signed.
  static func changes(_ update: ExtensionUpdate, of now: ExtensionShown) -> [String] {
    let names = Dictionary(
      (now.items + update.items).compactMap { item in item.plainName.map { (item.id, $0) } },
      uniquingKeysWith: { $1 })
    func line(_ what: String, _ ids: [String]) -> String? {
      listed(what, ids.compactMap { names[$0] })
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

  // MARK: Its end

  /// What goes with it, which routines relied on it, and what stays. The owner reads it before they remove it.
  static func removal(_ one: ExtensionShown) -> String {
    var all = ["Its files and all that you turned on of it go. No bot can use it any more."]
    if let routines = one.routines, !routines.isEmpty {
      let names = counted(routines.map { "\"\($0)\"" })
      all.append(
        routines.count == 1
          ? "Your routine \(names) has used it and goes on without it."
          : "Your routines \(names) have used it and go on without it.")
    }
    if let connections = one.connections, !connections.isEmpty {
      let names = counted(connections.map(\.name))
      all.append(
        connections.count == 1
          ? "\(names) stays in Connections with its sign-in, unless you disconnect it too."
          : "\(names) stay in Connections with their sign-ins, unless you disconnect them too."
      )
    }
    return all.joined(separator: "\n\n")
  }
  static func removalToo(_ connections: [ExtensionConnection]) -> String {
    "Remove it and disconnect \(counted(connections.map(\.name)))"
  }
  /// So many are named. The others are counted.
  private static let mostNamed = 4
  private static func counted(_ names: [String]) -> String {
    let more = names.count - mostNamed
    let all = more > 1 ? names.prefix(mostNamed) + ["\(more) more"] : names[...]
    return all.formatted(.list(type: .and))
  }

  // MARK: Where it came from

  /// The same in a sentence on the page itself. The version stands in the technical details.
  static func cameFrom(_ source: ExtensionSource?, _ git: ExtensionCommit?) -> String {
    if let git { return "Came from \(place(git))" }
    return switch source {
    case .folder: "Came from a folder on your Mac"
    case .archive: "Came from a file that you chose"
    case .catalogue: "Came from a list that you chose"
    default: "Nobody knows any more where it came from"
    }
  }
  private static func place(_ git: ExtensionCommit) -> String {
    git.url.hasPrefix("https://") ? String(git.url.dropFirst(8)) : git.url
  }

  static func from(_ source: ExtensionSource?, _ git: ExtensionCommit?) -> String {
    if let git {
      return git.version.map { "\(place(git)), \($0)" } ?? place(git)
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
    case let failure as PlugInFailure: why(failure)
    case is PlugInTooSlow:
      "Your Mac did not come to an end with it. Nothing was installed. Try again later."
    // Only the daemon knows what is wrong with an address or a file, and says it in plain words.
    case DaemonError.refused(let body) where body.code == .invalidArgument:
      sentence(body.message) ?? Words.problem(error)
    default: ImportWords.problem(error)
    }
  }
  /// What the Mac says of a repository, in the words of somebody who has pasted a link.
  private static func why(_ failure: PlugInFailure) -> String {
    switch (failure.code, failure.field, failure.reason) {
    case (_, _, "no_plug_in"): "There is nothing at this link that a bot can use."
    case ("not_found", "version", _), ("not_found", "commit", _):
      "It has no such version. Check the link, or take the newest."
    case ("not_found", "subdir", _): "It has no such folder. Check the link."
    case ("not_found", "url", _):
      "Nothing at this link is open to everybody. Check that it is written right."
    default: sentence(failure.message) ?? "Your Mac could not go through it. Try it once more."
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
  /// Nil for a file and a program, which only somebody who knows them can tell by name.
  var plainName: String? {
    switch self {
    case .skill(let one): PlugInWords.named(one.name)
    case .remoteServer(let one): one.name
    case .script, .localServer, .unknown: nil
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
