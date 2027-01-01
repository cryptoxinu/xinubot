import Foundation
import XinuCards
import XinuProtocol
import XinuRooms
import XinuSync

/// What the owner's own signed requests do, in full sentences.
enum OwnerWords {
  /// `change`: the text that is signed with it, where there is one.
  /// `account`: the account, plan or site the owner saw on the previous page.
  static func title(_ body: OwnerBody, _ change: String? = nil, of account: String? = nil) -> String
  {
    switch body {
    case .policy where change.map(ChangeWords.isFullAccess) == true: "Turn on full access"
    case .policy: (change.map(RuleChange.init) ?? .other).title
    case .limit(let limit): SpendingLimit(key: limit.limit).allow(limit.ceilingMicro)
    case .proposal(let proposal) where proposal.confirmReplace: "Replace what is believed now"
    case .proposal where change.flatMap(PlugInQuestion.init) != nil:
      change.flatMap(PlugInQuestion.init)?.title ?? "Install a plug-in"
    case .proposal where change.map(ChangeWords.isDiff) == true: "Accept these changes"
    case .proposal: "Keep this suggestion"
    case .automation(let automation):
      automation.purpose == .enable ? "Switch on automations" : "Bring automations back"
    case .purge(let purge) where purge.refs == [HealthDaysWords.all]:
      "Delete the numbers from Apple Health"
    case .purge(let purge):
      isAllOfAccounts(purge)
        ? "Delete everything read from \(account ?? "one connection")" : "Delete for good"
    case .resume(let resume):
      resume.only == nil ? "Let Xinu Bot work again" : "Do not restart the Mac"
    case .houseRemove: "Remove the house, with its devices, rooms and scenes"
    case .houseNoHeat(let thing): "Let \(thing.name) go on without your signature"
    case .houseAct(let act):
      switch act.ability {
      case "lock": "Unlock \(act.name)"
      case "cover": "Open \(act.name)"
      default: "Set \(act.name) once"
      }
    case .houseChoice(let thing):
      if let (least, most) = limits(thing) {
        "Let \(thing.name) be set between \(least) and \(most)"
      } else if thing.choice == .always {
        "Let your bots work \(thing.name)"
      } else {
        "Let your bots ask to work \(thing.name)"
      }
    case .houseCamera(let camera):
      "Switch \(camera.on ? "on" : "off") the picture of \(camera.name)"
    case .houseCameraSound(let camera):
      "Switch \(camera.on ? "on" : "off") the sound of \(camera.name)"
    case .houseNetwork: "The server Mac is at your home"
    case .siteFill(let fill): "Sign in to \(site(fill))"
    case .codeSource: CodeWords.title(account)
    case .linkRelay(let relay):
      relay.url == nil ? "Stop using your own relay" : "Use your own relay"
    case .healthKinds: "Read these numbers from Apple Health"
    case .ownerPlace: "Let this phone say roughly where you are"
    case .planLeave(let leave): PlanLeaveWords.title(leave.work, account ?? "your plan")
    case .export(let export): "Export all of \(Words.space(export.space))"
    case .folder(let folder):
      folder.access == .write
        ? "Let your bots read and change this folder" : "Let your bots read this folder"
    case .resolve(let resolve):
      resolve.outcome == .confirmed ? "Say that this happened" : "Say that this did not happen"
    case .device(let device): "Let “\(device.name)” use Xinu Bot"
    case .release(let release):
      "Install version \(release.version) on your Mac\(release.tonight == true ? " tonight" : "")"
    case .rollback(let rollback): "Go back to version \(rollback.version)"
    case .restart: "Stop everything for a restart of your Mac"
    case .takeover(let take):
      take.scope == .full ? "Take over your bot's computer" : "Solve the check on this page"
    case .vaultSetup: "Set up your vault"
    case .vaultChoice: "Choose what bots may use"
    case .vaultDevice: "Let a device open your vault"
    case .vaultRekey: "Change the key of your vault"
    case .vaultShow: "Show hidden things of your vault"
    case .mandate(let sheet): "Let \(sheet.bot) work without asking"
    case .hostedNotice(let notice): "\(notice.host) runs this computer"
    case .retire(let retire):
      retire.choice == .copy
        ? "Leave this computer with your copy" : "Leave this computer without a copy"
    case .restore(let copy):
      copy.step == .place ? "Put your copy in place" : "Bring your copy to this computer"
    case .call(let call): "Call \(call.sheet.business) once"
    case .phoneLine: "Let your bots call through \(CallWords.service)"
    case .answering: "Let a bot answer your calls"
    case .unlock: "Open Xinu Bot"
    case .lock(let lock): lock.isOn ? "Change how Xinu Bot locks" : "Turn off the lock of Xinu Bot"
    case .pin(let pin): pin.purpose == .off ? "Turn off your PIN" : "Set a new PIN"
    }
  }

  /// What stands on the button that signs it.
  static func act(_ body: OwnerBody, _ change: String? = nil) -> String {
    switch body {
    case .policy where change.map(ChangeWords.isFullAccess) == true: "Turn on"
    case .policy: (change.map(RuleChange.init) ?? .other).act
    case .limit(let limit): "Allow \(Money.words(limit.ceilingMicro))"
    case .proposal(let proposal) where proposal.confirmReplace: "Replace"
    case .proposal where change.flatMap(PlugInQuestion.init) != nil:
      change.flatMap(PlugInQuestion.init)?.act ?? "Install"
    case .proposal where change.map(ChangeWords.isDiff) == true: "Accept changes"
    case .proposal: "Keep"
    case .automation(let automation):
      automation.purpose == .enable ? "Switch on" : "Bring back"
    case .purge: "Delete for good"
    case .resume(let resume): resume.only == nil ? "Let it work" : "Do not restart it"
    case .houseRemove: "Remove the house"
    case .houseNoHeat: "It doesn't heat anything"
    case .houseAct(let act): act.ability == "lock" ? "Unlock" : "Do this once"
    case .houseChoice(let thing): thing.choice == .ask ? "Let them ask" : "Allow"
    case .houseCamera(let camera): camera.on ? "Switch on" : "Switch off"
    case .houseCameraSound(let camera): camera.on ? "Switch on" : "Switch off"
    case .houseNetwork: "This is my home"
    case .siteFill: "Sign in"
    case .codeSource: "Read these codes"
    case .linkRelay(let relay): relay.url == nil ? "Stop using it" : "Use this relay"
    case .healthKinds: "Read them"
    case .ownerPlace: "Allow"
    case .planLeave(let leave): PlanLeaveWords.allow(leave.turnsPerDay)
    case .export: "Export"
    case .folder: "Give access"
    case .resolve(let resolve): resolve.outcome == .confirmed ? "It happened" : "It did not happen"
    case .device: "Let it in"
    case .release(let release): release.tonight == true ? "Install tonight" : "Install"
    case .rollback: "Go back"
    case .restart: "Stop everything"
    case .takeover(let take): take.scope == .full ? "Take over" : "Solve it"
    case .vaultSetup: "Set up"
    case .vaultChoice: "Allow"
    case .vaultDevice: "Let it open"
    case .vaultRekey: "Change the key"
    case .vaultShow: "Show on all devices"
    case .mandate: "Let it do this"
    case .hostedNotice: "I know this"
    case .retire: "Leave for good"
    case .restore(let copy): copy.step == .place ? "Put it in place" : "Bring it"
    case .call: CallWords.act
    case .phoneLine: "Use this number"
    case .answering: "Let it answer"
    case .unlock: "Open"
    case .lock(let lock): lock.isOn ? "Use this" : "Turn it off"
    case .pin(let pin): pin.purpose == .off ? "Turn it off" : "Use this PIN"
    }
  }

  /// Nothing brings back what it takes.
  static func isForGood(_ body: OwnerBody) -> Bool {
    switch body {
    case .purge, .houseRemove, .retire: true
    default: false
    }
  }

  private static let others =
    "Other people may be seen and heard here. In many places they must know of it, above all where there is sound."

  private static func limits(_ thing: OwnerHouseChoice) -> (String, String)? {
    guard let min = thing.min, let max = thing.max else { return nil }
    return (HouseSigned.degrees(min), HouseSigned.degrees(max))
  }

  /// As the address itself has it: letters of another alphabet would pass for the site that they imitate.
  private static func site(_ fill: OwnerSiteFill) -> String {
    URLComponents(string: fill.address)?.encodedHost ?? fill.address
  }

  static func fields(_ body: OwnerBody, now: Date = .now) -> [ActionWords.Field] {
    let pairs: [(String, String?)] =
      switch body {
      // Its whole text stands below.
      case .policy: []
      case .limit(let limit):
        [("Counts for", SpendingLimit(key: limit.limit).line)]
      case .proposal: []
      case .automation: []
      case .purge(let purge) where purge.refs == [HealthDaysWords.all]:
        [
          ("What goes", "Every number on your Mac, and each answer that was made with one"),
          ("Stays", "What is in Apple Health on your iPhone"), ("Undo", "Not possible"),
        ]
      case .purge(let purge):
        isAllOfAccounts(purge)
          ? [
            ("What goes", "Everything that was read through it, and what your bots made of that"),
            ("Stays", "What you wrote yourself"), ("Undo", "Not possible"),
          ] : [("What goes", things(purge.refs.count))]
      case .resume: []
      case .houseRemove: []
      case .houseNoHeat(let thing):
        [("Thing", thing.name), ("What you say of it", "What it runs does not heat")]
      case .houseAct(let act): [("Thing", act.name)]
      case .houseChoice(let thing) where thing.choice == .always:
        [
          ("Thing", thing.name),
          ("Your bots", "Open it or turn it on when you ask them to, without a signature"),
          ("Your routines", "Do the same when you arrive, if you signed the routine"),
          (
            "Text from outside",
            "Gives no orders, and takes nothing from yours. What you did not ask for needs your signature"
          ),
        ]
      case .houseChoice(let thing) where thing.choice == .ask:
        [
          ("Thing", thing.name),
          (
            "Your bots",
            "Show you a card when you ask them to open it or turn it on, and you sign it each time"
          ),
        ]
      case .houseChoice(let thing):
        [
          ("Thing", thing.name),
          ("Who can set it", "You, your bots and your routines, without a signature"),
          ("Beyond that", "You sign each time"),
        ]
      case .houseCamera(let camera):
        camera.on
          ? [
            ("Camera", camera.name),
            ("You", "Look with a tap, for 5 minutes at most"),
            (
              "Your bots",
              "Take one picture when you ask, or when a routine of yours names this camera. A model sees it, and it is kept only if you say so"
            ),
            ("Sound", "Stays off"), ("Other people", others),
          ] : [("Camera", camera.name), ("Sound", "Goes off too")]
      case .houseCameraSound(let camera):
        camera.on
          ? [
            ("Camera", camera.name), ("When", "Only while you look at its picture"),
            ("Other people", others),
          ] : [("Camera", camera.name), ("Picture", "Stays on")]
      case .houseNetwork(let network):
        [
          ("From now on", "I look for your things on the network that the server is on"),
          (
            "How long",
            network.passing == true
              ? "Until the connection breaks. This network does not say which one it is, so I ask again then"
              : "For good. I do not ask again at this home"
          ),
        ]
      case .siteFill(let fill):
        [
          ("Page", PlainPlace.site(fill.address)),
          ("Keep it", fill.keep ? "In your vault, if the sign-in works" : "No"),
        ]
      case .codeSource(let source): CodeWords.fields(source)
      case .linkRelay(let relay):
        [
          ("Address", relay.url.map(PlainPlace.site)),
          (
            "What it learns",
            relay.url == nil
              ? nil
              : "When your devices and your Mac connect, from which internet addresses, and how much they send. No content"
          ),
          ("The bill comes on day", relay.billDay.map(String.init)),
        ]
      case .healthKinds(let health):
        [
          (
            "What is read",
            HealthDaysWords.list(health.kinds.map { HealthKind(rawValue: $0.rawValue) })
          ),
          ("How much", "One number a day for each, and no single measurement"),
          ("Older days too", health.from.map { "All since \(HealthDaysWords.day($0))" }),
          ("Goes to", "Your own Mac"),
          ("Who sees it", "You, and a model that runs on your own Mac. No model in a cloud"),
        ]
      case .ownerPlace: NearMeWords.signed
      case .planLeave(let leave):
        [
          ("What may use it", PlanLeaveWords.scope(leave.work)),
          ("Each day", PlanLeaveWords.amount(leave.turnsPerDay)),
          (
            "After that", "Another model that you allow goes on, or the work waits for the next day"
          ),
          ("Until", "You stop it on the page Models"),
        ]
      case .export(let export):
        [
          (
            "What goes",
            "The chats, files, notes and facts of this space, in one file that only a key opens"
          ),
          (
            "Opens with",
            export.recipients.recovery == nil
              ? "The key that this device has shown you, and no other"
              : "The key that this device has shown you, or your recovery key"
          ),
        ]
      case .folder(let folder):
        [
          ("Folder", PlainPlace.folder(folder.path)),
          ("Access", folder.access == .write ? "Read and change" : "Read only"),
          ("Used for", Words.space(folder.space)), ("Copied by", folder.copiedBy),
          (
            "Before a change",
            folder.access == .read
              ? nil
              : folder.copiedBy == nil
                ? "Your bots ask when others can read it too" : "Your bots ask each time"
          ),
          ("Folders inside", "One that you took back stays closed until you share it itself"),
        ]
      case .resolve: []
      case .device(let device):
        [
          ("Name", device.name), ("Kind", Self.words(device.deviceKind)),
          (
            "Can approve",
            device.approvePub == nil
              ? "No" : "Yes, with its own \(device.deviceKind == .phone ? "Face ID" : "Touch ID")"
          ),
        ]
      case .release(let release):
        [("Version", release.version)]
      case .mandate(let sheet): [("What it is for", sheet.purpose)]
      // It has a page of its own, where all of it stands.
      case .call(let call): [("Number", CallWords.number(call.sheet.number))]
      case .phoneLine(let line):
        [
          ("Calls come from", CallWords.number(line.sheet.number)),
          ("A call begins like this", line.sheet.opening),
          ("In a month at most", CallWords.money(line.sheet.monthMicro)),
          ("Each call", "Has a sheet of its own that you sign"),
        ]
      case .answering(let answering):
        [
          ("It says first", answering.sheet.greeting),
          ("You are reached at", CallWords.number(answering.sheet.callback.number)),
          ("Appointments", CallWords.times(answering.sheet.appointments)),
          ("At most", CallWords.month(answering.sheet)),
          ("Tells about you", "Nothing"),
          ("Pays or signs", "Never"),
        ]
      case .rollback(let rollback): [("Version", rollback.version)]
      case .restart(let restart):
        [("Back about", Words.moment(Date(millis: restart.expectedBackAt), now: now))]
      case .takeover(let take):
        [
          ("Your bot", take.scope == .full ? "Waits until you hand back" : "Goes on elsewhere"),
          ("Your steps", take.record ? "Are written down for your bot" : nil),
          ("The phone or Mac that has it now", take.force ? "Loses it" : nil),
        ]
      case .vaultSetup: []
      case .vaultChoice(let choice):
        [
          ("Bots may use", VaultWords.word(.init(rawValue: choice.choice.rawValue)))
        ]
      case .vaultDevice: []
      case .vaultRekey(let rekey): [("Items", rekey.items.formatted())]
      case .hostedNotice(let notice): [("Who runs it", notice.host)]
      case .retire(let retire):
        [
          ("What goes", "Your bot, with every chat, file and key on that computer"),
          (
            "Your copy", retire.choice == .copy ? "Stays where you put it" : "None. Nothing is left"
          ),
          ("Undo", "Not possible"),
        ]
      case .vaultShow(let show): [("Items", show.items.formatted())]
      case .restore(let copy):
        [
          ("Your copy", CopySet(copy.set).map { "From \(Words.moment($0.at, now: now))" }),
          (
            "Files it lacks",
            copy.step == .place && copy.without > 0 ? copy.without.formatted() : nil
          ),
        ]
      case .unlock, .pin: []
      case .lock(let lock):
        lock.isOn
          ? [
            ("Closes by itself", "After \(lock.idleMinutes) min without use"),
            ("Scheduled work while it is closed", lock.pausesStanding ? "Pauses" : "Goes on"),
          ] : [("From then on", "Each act asks for a signature of its own")]
      }
    return pairs.compactMap { name, value in
      value.map { ActionWords.Field(id: name, name: name, value: $0) }
    }
  }

  /// Exact names and numbers that get signed too, and tell the owner nothing. What the act is about stands in its title
  /// and in `fields`.
  static func technical(_ body: OwnerBody) -> [ActionWords.Field] {
    let pairs: [(String, String?)] =
      switch body {
      case .limit(let limit): [("The task", limit.runId)]
      case .linkRelay(let relay): [("The address", relay.url)]
      case .planLeave(let leave):
        [("The sign-in", leave.account), ("The routine", leave.work.routine?.slug)]
      case .folder(let folder): [("The whole path", folder.path)]
      case .resolve(let resolve): [("The act", resolve.actionId)]
      case .release(let release): [("Commit", release.commit), ("Digest", release.digest)]
      case .vaultChoice(let choice): [("The item", choice.item)]
      case .vaultDevice(let device): [("The device", device.forDevice)]
      default: []
      }
    return pairs.compactMap { name, value in
      value.map { ActionWords.Field(id: name, name: name, value: $0) }
    }
  }

  /// What the owner goes without after it, or what else they have to know before they sign.
  static func warning(_ body: OwnerBody, now: Date) -> String? {
    switch body {
    case .release(let release) where release.tonight == true:
      "Your Mac waits for a quiet hour between two and six at night, when no bot is at work. Your bots then stop for a few minutes. If the new version does not come up, or falls in its first ten minutes at work, the one before returns."
    case .release:
      "Your bots stop for a few minutes. If the new version does not come up, or falls in its first ten minutes at work, the one before returns."
    case .rollback(let rollback):
      if let from = rollback.dataFrom {
        "Everything that came in after \(Words.moment(Date(millis: from), now: now)) leaves your bots and your chats: messages, drafts and what your bots learned. It is put aside on your Mac until you delete it, and the version before cannot read it. What was already sent stays sent. Bots stay paused until you resume.\n\nEvery “Never”, every device that you removed and everything that you deleted for good stays as you left it. A rule that you changed since then lets nothing through until you sign it again. What you only told a bot to forget or to keep to itself comes back as it was then."
      } else {
        "Your data stays as it is. Your bots stop for a few minutes."
      }
    case .phoneLine(let line): line.sheet.rules
    case .restart:
      "Your bots stop, and what is on its way gets up to 30 seconds to end. Xinu Bot restarts nothing itself: somebody does that at the Mac. Everything goes on by itself when the Mac is back, or half an hour after the time above if nobody restarts it."
    case .device(let device) where device.deviceKind == .node:
      "It reads none of your talks and approves nothing. It may do nothing at all until you choose that on its page, under Devices. Go on only if this is your own Mac and its code is in front of you now."
    case .device(let device):
      "It will read all your talks and write to your bots as you. Go on only if this is your own Mac and its code is in front of you now."
        + (device.hostInstalled
          ? " Xinu Host runs on that Mac too, so it approves nothing. Your other devices keep doing that."
          : "")
    case .retire:
      "Your bot stops now and does not start again. Then the one who runs the computer removes everything of it there."
    case .restore(let copy) where copy.step == .place:
      "The new bot makes way for yours, and every device is removed. You pair again with a new code from the one who runs the computer, and with your recovery key."
    case .restore:
      "The files go to the computer as they are, sealed. Nothing there changes before you sign once more."
    default: nil
    }
  }

  /// All that came from one account, as an item of a purge.
  static func readFrom(_ account: AccountId) -> String { all + account }
  private static let all = "from:"
  private static func isAllOfAccounts(_ purge: OwnerPurge) -> Bool {
    !purge.refs.isEmpty && purge.refs.allSatisfy { $0.hasPrefix(all) }
  }

  private static func words(_ kind: OwnerDevice.DeviceKind) -> String {
    switch kind {
    case .phone: "Phone"
    case .mac: "Mac"
    case .node: "Mac that helps"
    }
  }

  /// Each automation whose digest is signed, by bot, name and version (R-120).
  static func automations(_ body: OwnerBody) -> [AutomationRef] {
    switch body {
    case .policy(let policy): policy.automations ?? []
    case .proposal(let proposal): proposal.automations ?? []
    case .automation(let automation): automation.items
    default: []
    }
  }

  /// A change of a bot holds without each of its automations. One that is itself what gets signed has no tick.
  static func offersTicks(_ body: OwnerBody) -> Bool {
    switch body {
    case .policy, .proposal: true
    default: false
    }
  }

  static func money(_ micro: Int) -> String {
    (Double(micro) / 1_000_000).formatted(.currency(code: "USD"))
  }

  /// Their ids say nothing to anybody. What they are stood on the list that this sheet came from.
  static func things(_ count: Int) -> String {
    count == 1
      ? "The one thing on the list before this"
      : "The \(count) things you picked on the list before this"
  }

  /// A change that waits, one sentence for each thing in it. What gets signed is the exact text.
  static func lines(_ change: WaitingChanges.Change) -> [String] {
    if let folder = change.folder {
      let may = folder.access == "write" ? "read and change" : "read"
      let line =
        "Your bots may \(may) \(PlainPlace.folder(folder.path)), for \(Words.space(folder.space))"
      let others: String? =
        switch folder.place {
        case "copied": "\(folder.copiedBy ?? "A service") copies it"
        case "shared": "Others can read it"
        case "unknown": "Nobody could tell who else can read it"
        default: nil
        }
      guard folder.access == "write", let others else { return [line] }
      return [line, "\(others), so they ask before each change"]
    }
    if let words = change.words, !words.isEmpty { return words }
    return change.diff.split(separator: "\n").map(String.init)
  }
}
