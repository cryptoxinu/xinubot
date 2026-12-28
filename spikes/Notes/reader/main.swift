// Checks the code with which the Mac app reads Notes, against made-up notes that `reader.sh` has laid there. It writes one
// line for each check, "ok" or "NOT", and never a text that is not made up.
import AppKit
import XinuProtocol

let words = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn") }

func say(_ line: String) { FileHandle.standardOutput.write(Data((line + "\n").utf8)) }
func check(_ name: String, _ isSo: Bool, _ seen: Any = "") {
  say(isSo ? "ok: \(name)" : "NOT: \(name) \(String(describing: seen).prefix(600))")
}

let notes = MacOwnerNotes()
@MainActor func ask(_ asked: NotesAsked) async -> NotesAnswer {
  let began = ContinuousClock.now
  let said = await notes.answer(asked)
  say("  \(asked.what.rawValue) \(asked.text ?? "") took \(ContinuousClock.now - began)")
  return said
}
@MainActor func find(
  _ text: String? = nil, folders: [String]? = nil, within: String? = nil, since: Millis? = nil
) async -> NotesAnswer {
  await ask(
    NotesAsked(
      askId: "q", what: .find, folders: folders, text: text, within: within, since: since))
}
@MainActor func get(_ id: String, folders: [String]? = nil) async -> NotesAnswer {
  await ask(NotesAsked(askId: "q", what: .get, folders: folders, id: id))
}

/// `thrown`: the id of a note that lies in "Recently Deleted".
@MainActor func all(thrown: String) async {
  let look = await ask(NotesAsked(askId: "q", what: .look))
  let folders = look.folders ?? []
  check("it may look", look.reason == nil, look)
  check("there is an account", look.accounts?.isEmpty == false, look)
  check("a folder is there once", Set(folders.map(\.id)).count == folders.count, look)
  check("a folder within a folder is there", folders.contains { $0.name == "Inner" }, look)
  check(
    "what was thrown away is no folder", !folders.contains { $0.name == "Recently Deleted" }, look)
  check("nothing is called shared", folders.allSatisfy { $0.shared == nil }, look)
  guard let trial = folders.first(where: { $0.name == "Trial" }),
    let other = folders.first(where: { $0.name == "Other" })
  else { return check("the folders of the trial are there", false, look) }

  let kettle = await find("kettle")
  let first = kettle.notes?.first
  check("a word in the text is found", first?.folder == trial.id, kettle)
  check("its words stand around it", first?.excerpt?.contains("kettle is blue") == true, kettle)
  check(
    "it has its dates", (first?.changed ?? 0) > 1_700_000_000_000 && first?.created != nil, kettle)
  let large = await find("KETTLE")
  check("large letters find the same", large.notes?.map(\.id) == kettle.notes?.map(\.id), large)
  let script = await find("\" & (do shell script \"id\") & \"")
  check("words are never a script", script.reason == nil && script.notes?.isEmpty == true, script)
  let elsewhere = await find("kettle", folders: [other.id])
  check("another folder does not have it", elsewhere.notes?.isEmpty == true, elsewhere)
  let named = await find(within: "trial")
  check(
    "a folder is found by its name", named.notes?.allSatisfy { $0.folder == trial.id } == true,
    named)
  check(
    "the newest comes first",
    named.notes.map { $0 == $0.sorted { $0.changed > $1.changed } } == true, named)
  check("no such folder", await find(within: "Garden").reason == .gone)
  let later = await find(since: Millis(Date().timeIntervalSince1970 * 1000) + 86_400_000)
  check("nothing was changed tomorrow", later.reason == nil && later.notes?.isEmpty == true, later)

  if let first {
    let one = await get(first.id)
    check("one note comes with its text", one.text?.contains("The kettle is blue.") == true, one)
    check(
      "not from a folder that is closed", await get(first.id, folders: [other.id]).reason == .gone)
    let none = await get(first.id + "999999")
    check("a note that is not there", none.reason == .gone && none.text == nil, none)
  }
  let folder = await get(trial.id)
  check("a folder is no note", folder.reason != nil && folder.text == nil, folder)
  let thrownAway = await get(thrown)
  check(
    "what was thrown away is gone", thrownAway.reason == .gone && thrownAway.text == nil, thrownAway
  )
  let place = await find("Place")
  check("and is not found", place.notes?.contains { $0.id == thrown } == false, place)
}

@MainActor func many() async {
  let began = ContinuousClock.now
  let all = await find()
  check("fifty of many, and more", all.notes?.count == 50 && all.more == true, all.reason as Any)
  let one = await find("Number 777")
  check("one of many by its text", one.notes?.map(\.title) == ["Made-up note 777"], one)
  check("in time", ContinuousClock.now - began < .seconds(20))
}

/// The note "Lock me", once it is locked.
@MainActor func locked() async {
  let said = await find("Lock me")
  guard let note = said.notes?.first(where: { $0.title == "Lock me" }), note.locked == true else {
    return say("unknown: no note is locked here, \(said)")
  }
  check("of a locked note only the title is found", note.excerpt == nil, said)
  let one = await get(note.id)
  check("and nothing of its text is read", one.text == nil && one.notes?.first?.locked == true, one)
}

final class Start: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_: Notification) {
    Task { @MainActor in
      switch words.first {
      case "all": await all(thrown: words.dropFirst().first ?? "")
      case "many": await many()
      case "locked": await locked()
      case "reason":
        say("reason: \(await ask(NotesAsked(askId: "q", what: .look)).reason?.rawValue ?? "none")")
      default: say("what?")
      }
      exit(0)
    }
  }
}
let app = NSApplication.shared
let start = Start()
app.delegate = start
app.setActivationPolicy(.accessory)
app.run()
