import Foundation

/// How far a removal came. A second run goes on from the step that failed (L70, rule 32).
struct Removal: Codable, Equatable {
  enum Step: Int, Codable, CaseIterable {
    case told = 1
    case link, services, stopped, deleted, marked, relay, receipt
  }
  var record: HostedRecord
  var account: String
  var home: String
  var linkId: String?
  var isDiscard: Bool
  var begunAt: Int
  var done: [Step] = []
  /// Lines of the receipt, in words of this command alone.
  var removed: [String] = []
  var unconfirmed: [String] = []
}

/// Leaving and removal (R-249, point 6). It names what it will delete, has it typed, and refuses the operator's own.
extension Command {
  /// What has to be typed when nobody has signed that they have their copy or give the data up.
  static let discardWords = "give up the data"

  private func removalPath(_ generation: Int) -> String {
    "\(paths.root)/removals/\(generation).json"
  }
  private func unfinished(_ generation: Int) -> Removal? {
    FileManager.default.contents(atPath: removalPath(generation))
      .flatMap { try? JSONDecoder().decode(Removal.self, from: $0) }
  }

  func remove(_ generation: Int, discard: Bool) throws {
    var removal: Removal
    if let begun = unfinished(generation) {
      removal = begun
      talk.say("a removal of number \(generation) was begun and goes on")
      try confirm(removal.record)
    } else {
      let bound = try bound(generation)
      let status = status(bound.record)
      if !discard, status?.retire == nil {
        throw ActFault(
          "the person has not signed in the app that they leave. Nothing was changed. If they cannot, and the data is given up: xinu-install remove --discard \(generation)"
        )
      }
      talk.say("This deletes for good, on this Mac:")
      talk.say("  the account \(bound.account.name) with its home folder \(bound.account.home)")
      talk.say(
        "  the volume \(bound.volume.name), \(bound.volume.uuid.prefix(8)), with \(bound.volume.usedGB) GB: everything that bot knows"
      )
      talk.say("  its own copy of the app, its record and its folders. Your own bot is not touched")
      try confirm(bound.record)
      if discard,
        talk.ask("Nobody has signed for this. Type: \(Self.discardWords)") != Self.discardWords
      {
        throw ActFault("Nothing was changed")
      }
      removal = Removal(
        record: bound.record, account: bound.account.name, home: bound.account.home,
        linkId: status?.linkId, isDiscard: status?.retire == nil, begunAt: system.now())
      try keep(removal)
    }
    try logged(.remove, generation) {
      for step in Removal.Step.allCases where !removal.done.contains(step) {
        do {
          try take(step, &removal)
        } catch let fault as ActFault {
          throw ActFault(
            "step \(step.rawValue) did not work: \(fault.description). Run the same again, and it goes on from there"
          )
        }
        removal.done.append(step)
        try keep(removal)
      }
    }
    try FileManager.default.removeItem(atPath: removalPath(generation))
    if let text = FileManager.default.contents(atPath: paths.receipt(generation)) {
      for line in String(decoding: text, as: UTF8.self).split(separator: "\n") {
        talk.say(String(line))
      }
    }
  }

  private func keep(_ removal: Removal) throws {
    try RootFile.write(json(removal), to: removalPath(removal.record.generation), mode: 0o600)
  }

  /// The three things that name it, typed by the operator (R-242).
  private func confirm(_ record: HostedRecord) throws {
    let asked = [
      ("Type the account", record.account),
      ("Type the first eight characters of the volume", String(record.volumeUUID.prefix(8))),
      ("Type the number", String(record.generation)),
    ]
    for (question, answer) in asked {
      guard let typed = talk.ask(question), typed.uppercased() == answer.uppercased() else {
        throw ActFault("Nothing was changed")
      }
    }
  }

  private func take(_ step: Removal.Step, _ removal: inout Removal) throws {
    let record = removal.record
    let n = record.generation
    let account = try system.account(named: removal.account)
    // Whoever has that name now has to be the one that was made for it, in each step and in each run.
    if account != nil { _ = try theirs(record) }
    switch step {
    case .told: break
    case .link:
      removal.linkId = removal.linkId ?? status(record)?.linkId
      if let link = removal.linkId {
        talk.say("Take this key out of HOST_KEYS of your relay: \(link)")
      } else {
        talk.say(
          "It never said which key it had at the relay. Take out every key of HOST_KEYS that is not your own"
        )
      }
    case .services:
      // It ends its connections at the services while it has its keys, as soon as it reads that it is being removed.
      guard let account, record.off == nil, try system.isSignedIn(account.uid),
        status(record)?.isFresh(system.now()) == true
      else {
        removal.unconfirmed.append(
          "connections at services: it was not running, so none of them was ended")
        return
      }
      let since = system.now()
      talk.say("It ends its connections at the services now. That can take up to 15 minutes")
      while system.now() - since < Self.servicesMs {
        if let now = status(record), let at = now.at, at >= since, now.state == .stopped { return }
        talk.wait(5000)
      }
      removal.unconfirmed.append(
        "connections at services: it did not say in 15 minutes that they are ended")
    case .stopped:
      var stopped = record
      stopped.off = .init(at: system.now(), why: .operator)
      try registry.write(stopped, system)
      if let account {
        // So that launchd does not bring the app back. Whatever it answers, what still runs is looked at next.
        try? system.endSessionJob(account)
        try WardenRound.stop(record, system, andSession: true, talk.wait)
      }
    case .deleted: try delete(&removal, account)
    case .marked:
      try registry.retire(n, at: system.now())
      try leaveHost()
    case .relay:
      let answer = talk.ask(
        "Is that key out of HOST_KEYS at the relay? Type yes, or press Return if not yet")
      if answer?.lowercased() != "yes" {
        removal.unconfirmed.append(
          "the key at the relay: take \(removal.linkId ?? "it") out of HOST_KEYS")
      }
    case .receipt:
      try RootFile.write(Data(receipt(removal).utf8), to: paths.receipt(n), mode: 0o600)
    }
  }
  static let servicesMs = 15 * 60 * 1000

  /// With the last record goes all that watched over it, so that nothing of it is left to say anything to the operator's own.
  private func leaveHost() throws {
    let isLast = try registry.entries().allSatisfy { if case .removed = $0 { true } else { false } }
    guard isLast else { return }
    try system.endJob(HostPaths.wardenLabel)
    for path in [paths.wardenJob, paths.host, paths.heavyLock]
    where FileManager.default.fileExists(atPath: path) {
      try FileManager.default.removeItem(atPath: path)
    }
  }

  private func delete(_ removal: inout Removal, _ account: HostAccount?) throws {
    let record = removal.record
    let n = record.generation
    let files = FileManager.default
    func note(_ what: String) { removal.removed.append("\(Self.time(system.now()))  \(what)") }
    func take(_ path: String, _ what: String?) throws {
      // Only folders that carry the number or the account of this one.
      let name = (path as NSString).lastPathComponent
      guard name == String(n) || name == record.account || name.contains(record.account) else {
        throw ActFault("\(path) is not of number \(n)")
      }
      guard files.fileExists(atPath: path) else { return }
      try files.removeItem(atPath: path)
      if let what { note(what) }
    }
    let label = HostPaths.openerLabel(record.account)
    try? system.endJob(label)
    try take(paths.openerJob(record.account), "the job that opened its volume")
    if let volume = try system.volumes().first(where: { same($0.uuid, record.volumeUUID) }) {
      guard volume.name == HostedRecord.volumeName(n) else {
        throw ActFault("the volume has another name now")
      }
      try system.deleteVolume(volume)
      guard try !system.volumes().contains(where: { same($0.uuid, record.volumeUUID) }) else {
        throw ActFault("the volume is still there, so its key stays")
      }
      note("the volume with all its data")
    }
    // Its key goes only once the volume is seen to be gone.
    try take(paths.home(ofVolume: record.account), "the key of the volume and its folder")
    if let account {
      try system.deleteAccount(account)
      guard try system.account(named: record.account) == nil else {
        throw ActFault("macOS did not delete the account")
      }
      try system.forgetTraces(of: account)
      note("the account with its home folder, its keychain and what started it at sign-in")
    }
    try take(paths.releases(n), "its copy of the app")
    try take(paths.statusFolder(n), nil)
    try take(paths.drop(n), "its record and its folders")
  }

  private func receipt(_ removal: Removal) -> String {
    let lines =
      [
        "Receipt for the removal of number \(removal.record.generation)",
        "Begun \(Self.time(removal.begunAt))",
      ]
      + [
        removal.isDiscard
          ? "Nobody signed for it: the operator typed that the data is given up."
          : "The person signed in the app that they leave."
      ]
      + ["", "Removed:"] + removal.removed.map { "  \($0)" }
      + ["", "Not confirmed:"]
      + (removal.unconfirmed.isEmpty ? ["  nothing"] : removal.unconfirmed.map { "  \($0)" })
      + [
        "", "What stays with others, and this command cannot reach:",
        "  the person's own copy and their recovery key",
        "  their accounts at services and at the makers of models",
        "  their entry as a tester of the app", "  what macOS keeps for its own diagnosis",
        "  any backup or snapshot of this Mac that was made by other means", "",
      ]
    return lines.joined(separator: "\n")
  }
}
