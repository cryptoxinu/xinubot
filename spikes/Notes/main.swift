// The smallest Mac app that asks Apple's Notes something, to see what the sandbox and macOS say to it. It holds made-up
// notes only, and `trial.sh` starts it on a runner alone. It writes numbers, names of its own notes and the kinds of errors.
// `open -n -W --stdout <file> <app> --args <what> [...]`
import AppKit

let words = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn") }
let clock = ContinuousClock()

func say(_ line: String) {
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

/// The words of an answer; of a record each field by its code, so that nothing the dictionary tells is left out.
func told(_ value: NSAppleEventDescriptor) -> String {
  guard value.isRecordDescriptor, value.numberOfItems > 0 else {
    return value.stringValue ?? "a value without words"
  }
  return (1...value.numberOfItems).map { place in
    let code = value.keywordForDescriptor(at: place)
    let letters = String(
      bytes: [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: code >> UInt32($0)) },
      encoding: .macOSRoman)
    return "\(letters ?? "?") = \(value.atIndex(place)?.stringValue ?? "no words")"
  }.joined(separator: ", ")
}

/// Runs one script in this process and says how long it took and what came, or the number of the error.
@discardableResult
func run(_ what: String, _ source: String, shows: Bool = true) -> String? {
  let script = NSAppleScript(
    source:
      "with timeout of 900 seconds\ntell application id \"com.apple.Notes\"\n\(source)\nend tell\nend timeout"
  )
  var error: NSDictionary?
  let began = clock.now
  let answer = script?.executeAndReturnError(&error)
  let took = clock.now - began
  let ms = Int(took.components.seconds * 1000 + took.components.attoseconds / 1_000_000_000_000_000)
  if let error {
    let number = error[NSAppleScript.errorNumber] ?? "?"
    let message = error[NSAppleScript.errorMessage] ?? ""
    say("\(what): ERROR \(number) in \(ms) ms: \(message)")
    return nil
  }
  let text = answer.map(told) ?? ""
  say("\(what): \(ms) ms" + (shows ? ": \(text.prefix(1200))" : ", \(text.utf8.count) bytes"))
  return text
}

/// What macOS says before anything is asked. `asks`: whether it may put its question to the person.
func permission(asks: Bool) {
  let target = NSAppleEventDescriptor(bundleIdentifier: "com.apple.Notes")
  guard let address = target.aeDesc else { return say("permission: no address") }
  let began = clock.now
  let status = AEDeterminePermissionToAutomateTarget(address, typeWildCard, typeWildCard, asks)
  say("permission (asks: \(asks)): \(status) after \(clock.now - began)")
}

let lines = "set AppleScript's text item delimiters to linefeed\n"

func answer() {
  let sandboxed = ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] != nil
  say(
    "sandboxed: \(sandboxed), Notes is running: \(!NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Notes").isEmpty)"
  )
  switch words.first {
  case "permission":
    permission(asks: false)
  case "ask":
    permission(asks: true)
  case "count":
    run("count of folders", "return (count of folders) as text")
  case "look":
    run("accounts", lines + "return (name of every account) as text")
    run(
      "folders with their sharing",
      lines
        + "set found to {}\nrepeat with f in folders\nset end of found to (name of f) & \" | shared \" & (shared of f) & \" | notes \" & (count of notes of f)\nend repeat\nreturn found as text"
    )
    run(
      "notes with their marks",
      lines
        + "set found to {}\nset i to 0\nrepeat with n in notes\nset i to i + 1\nif i > 10 then exit repeat\nset end of found to (name of n) & \" | shared \" & (shared of n) & \" | locked \" & (password protected of n)\nend repeat\nreturn found as text"
    )
  case "make":
    let name = words.dropFirst().first ?? "Trial note"
    run(
      "a folder",
      "if not (exists folder \"Trial\") then make new folder with properties {name:\"Trial\"}\nreturn (exists folder \"Trial\") as text"
    )
    run(
      "sharing of the folder, right before",
      "return (shared of folder \"Trial\") as text")
    run(
      "a new note",
      "set n to make new note at folder \"Trial\" with properties {name:\"\(name)\", body:\"<div>\(name)</div><div>The kettle is blue.</div>\"}\nreturn (id of n) & \" | \" & (name of n) & \" | \" & (shared of n) & \" | \" & (password protected of n)"
    )
    run("one note, its text", "return plaintext of note \"\(name)\" of folder \"Trial\"")
    run("one note, its body", "return body of note \"\(name)\" of folder \"Trial\"")
  case "ids":
    // Lasting names of the places, and whether they stay when a place is renamed.
    run(
      "account, its id",
      lines
        + "set found to {}\nrepeat with a in accounts\nset end of found to (name of a) & \" | \" & (id of a) & \" | upgraded \" & (upgraded of a) & \" | default folder \" & (id of default folder of a)\nend repeat\nreturn found as text"
    )
    run("everything an account says", "return properties of account 1")
    run("everything a folder says", "return properties of folder \"Trial\"")
    if let folder = run("folder, its id", "return id of folder \"Trial\"") {
      run(
        "the folder renamed",
        "set name of folder id \"\(folder)\" to \"Trial, renamed\"\nreturn name of folder id \"\(folder)\""
      )
      run("its id after that", "return id of folder \"Trial, renamed\"")
      run(
        "and back",
        "set name of folder id \"\(folder)\" to \"Trial\"\nreturn name of folder id \"\(folder)\"")
      run(
        "the account of the folder",
        "return (class of container of folder id \"\(folder)\" as text) & \" | \" & (id of container of folder id \"\(folder)\")"
      )
      run("a folder that is not there", "return name of folder id \"\(folder)999\"")
    }
  case "exact":
    // Which note was made by this one call, and can it be found when the answer is lost?
    guard let folder = run("folder, its id", "return id of folder \"Trial\"") else { return }
    let twin =
      "make new note at folder id \"\(folder)\" with properties {name:\"Twin\", body:\"<div>Twin</div><div>Same words.</div>\"}"
    let first = run("first twin gives", "return id of (\(twin))") ?? ""
    let second = run("second twin gives", "return id of (\(twin))") ?? ""
    say("two notes with the same words have two ids: \(!first.isEmpty && first != second)")
    run(
      "the second by its id",
      "set n to note id \"\(second)\"\nreturn (name of n) & \" | \" & (id of container of n)")
    run(
      "a folder to move to",
      "if not (exists folder \"Other\") then make new folder with properties {name:\"Other\"}\nreturn id of folder \"Other\""
    )
    run(
      "the second after a move",
      "move note id \"\(second)\" to folder \"Other\"\nset n to note id \"\(second)\"\nreturn (id of n) & \" | \" & (name of container of n)"
    )
    run(
      "the first after it was deleted",
      "delete note id \"\(first)\"\nset n to note id \"\(first)\"\nreturn (id of n) & \" | \" & (name of container of n)"
    )
    let marked =
      "<div>Marked</div><!-- xinu-mark-1 --><div id=\\\"xinu-mark-2\\\" data-x=\\\"xinu-mark-3\\\">Words</div><div><a href=\\\"https://example.invalid/xinu-mark-4\\\">link</a></div><div>xinu-mark-5</div>"
    run(
      "which marks a body keeps",
      "set n to make new note at folder id \"\(folder)\" with properties {body:\"\(marked)\"}\nreturn body of n"
    )
    run(
      "a creation whose answer is lost",
      "ignoring application responses\nmake new note at folder id \"\(folder)\" with properties {body:\"<div>Lost</div><div>xinu-mark-6</div>\"}\nend ignoring\nreturn \"no id came\""
    )
    run(
      "found again by its mark",
      "delay 3\nreturn (count of (notes of folder id \"\(folder)\" whose plaintext contains \"xinu-mark-6\")) as text"
    )
  case "places":
    // In which folder does a note lie, and what becomes of an id when its folder or note is thrown away?
    guard let folder = run("folder, its id", "return id of folder \"Trial\"") else { return }
    guard
      let note = run(
        "a note",
        "return id of (make new note at folder id \"\(folder)\" with properties {body:\"<div>Place</div>\"})"
      )
    else { return }
    run("its folder, taken first", "set c to container of note id \"\(note)\"\nreturn id of c")
    run("its folder, by get", "return id of (get container of note id \"\(note)\")")
    run("its fields", "return properties of note id \"\(note)\"")
    run(
      "is it in this folder",
      "return (exists (first note of folder id \"\(folder)\" whose id is \"\(note)\")) as text")
    let all =
      lines
      + "set found to {}\nrepeat with f in folders\nset end of found to (name of f) & \" | \" & (id of f) & \" | notes \" & (count of notes of f)\nend repeat\nreturn found as text"
    run("thrown away", "delete note id \"\(note)\"\nreturn \"done\"")
    run("its id after that", "return name of note id \"\(note)\"")
    run(
      "is it still in this folder",
      "return (exists (first note of folder id \"\(folder)\" whose id is \"\(note)\")) as text")
    run("folders then", all)
    guard
      let gone = run(
        "a folder to throw away", "return id of (make new folder with properties {name:\"Gone\"})")
    else { return }
    run("thrown away", "delete folder id \"\(gone)\"\nreturn \"done\"")
    run("its id after that", "return (exists folder id \"\(gone)\") as text")
    run("its name after that", "return name of folder id \"\(gone)\"")
    run(
      "a note made in the folder that was thrown away",
      "return id of (make new note at folder id \"\(gone)\" with properties {body:\"<div>Stray</div>\"})"
    )
    run("folders then", all)
    run(
      "a folder in a folder",
      "set f to make new folder at folder id \"\(folder)\" with properties {name:\"Inner\"}\nreturn properties of f"
    )
  case "still":
    // After Notes was ended and started again.
    let id = words.dropFirst().first ?? ""
    run("the same id", "return name of note id \"\(id)\"")
  case "show":
    let name = words.dropFirst().first ?? "Trial note"
    run("showing \(name)", "activate\nshow note \"\(name)\"\nreturn \"shown\"")
  case "read":
    let name = words.dropFirst().first ?? "Trial note"
    for part in ["name", "password protected", "shared", "modification date", "plaintext", "body"] {
      run("\(part) of \(name)", "return (\(part) of note \"\(name)\") as text")
    }
  case "seed":
    let many = words.dropFirst().first.flatMap { Int($0) } ?? 10
    let began = clock.now
    for start in stride(from: 1, through: many, by: 250) {
      let end = min(start + 249, many)
      let made = run(
        "notes \(start) to \(end)",
        "set f to folder \"Trial\"\nrepeat with i from \(start) to \(end)\nmake new note at f with properties {name:\"Made-up note \" & i, body:\"<div>Made-up note \" & i & \"</div><div>\(String(repeating: "The quick brown fox jumps over the lazy dog. ", count: 12))Number \" & i & \"</div>\"}\nend repeat\nreturn \"made\""
      )
      if made == nil || clock.now - began > .seconds(1200) { break }
    }
    run("count of notes", "return (count of notes) as text")
  case "time":
    run("count of notes", "return (count of notes) as text")
    run("names of all", lines + "return (name of every note) as text", shows: false)
    run("ids of all", lines + "return (id of every note) as text", shows: false)
    run("dates of all", lines + "return (count of (modification date of every note)) as text")
    run("marks of all", "return (count of (password protected of every note)) as text")
    run(
      "search in the names",
      lines + "return (name of (notes whose name contains \"note 4321\")) as text")
    run(
      "search in the texts",
      lines + "return (name of (notes whose plaintext contains \"Number 4321\")) as text")
    run("texts of all", lines + "return (plaintext of every note) as text", shows: false)
    if let id = run("id of one", "return id of note \"Made-up note 77\"") {
      run("one text by its id", "return plaintext of note id \"\(id)\"", shows: false)
    }
  default:
    say("what?")
  }
}

final class Start: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_: Notification) {
    answer()
    exit(0)
  }
}
let app = NSApplication.shared
let start = Start()
app.delegate = start
app.setActivationPolicy(.accessory)
app.run()
