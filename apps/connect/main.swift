import AppKit
import Carbon

// One call on standard input, one limited answer on standard output. No text is compiled as code.
typealias Fields = [String: Any]
func finish(_ fields: Fields) -> Never {
  let bytes = try? JSONSerialization.data(withJSONObject: fields)
  if let bytes, bytes.count < 1024 * 1024 {
    FileHandle.standardOutput.write(bytes)
  } else {
    FileHandle.standardOutput.write(Data(#"{"error":true}"#.utf8))
  }
  exit(0)
}

func script(_ source: String, _ arguments: [NSAppleEventDescriptor]) throws
  -> NSAppleEventDescriptor
{
  guard let script = NSAppleScript(source: source) else { throw Failure.invalid }
  let event = NSAppleEventDescriptor(
    eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
    targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
    transactionID: AETransactionID(kAnyTransactionID))
  event.setParam(
    NSAppleEventDescriptor(string: "performrequest"), forKeyword: AEKeyword(keyASSubroutineName))
  let list = NSAppleEventDescriptor.list()
  for value in arguments { list.insert(value, at: list.numberOfItems + 1) }
  event.setParam(list, forKeyword: AEKeyword(keyDirectObject))
  var error: NSDictionary?
  let result = script.executeAppleEvent(event, error: &error)
  if let error { throw Failure.script(error["NSAppleScriptErrorNumber"] as? Int) }
  return result
}

func things(_ input: Fields) throws -> Fields {
  let check = input["check"] as? Bool == true
  let id = input["id"] as? String ?? ""
  let query = input["query"] as? String ?? ""
  guard check || !id.isEmpty || !query.isEmpty else { throw Failure.invalid }
  let found = try script(
    """
    on performrequest(probe, wanted, phrase)
      tell application "Things3"
        if probe then return version
        if wanted is not "" then
          set matchesFound to (every to do whose id is wanted)
        else
          set matchesFound to (every to do whose name contains phrase or notes contains phrase)
        end if
        set output to {}
        repeat with candidate in matchesFound
          set dueDay to due date of candidate
          set dayParts to {}
          if dueDay is not missing value then set dayParts to {year of dueDay, (month of dueDay as integer), day of dueDay}
          set end of output to {id of candidate, name of candidate, notes of candidate, (status of candidate as string), dayParts}
          if (count of output) is 51 then exit repeat
        end repeat
        return output
      end tell
    end performrequest
    """, [.init(boolean: check), .init(string: id), .init(string: query)])
  if check { return ["available": true] }
  var items: [[String: String]] = []
  for index in 0..<min(50, found.numberOfItems) {
    guard let row = found.atIndex(index + 1), let key = row.atIndex(1)?.stringValue else {
      throw Failure.invalid
    }
    var item = [
      "id": key, "title": row.atIndex(2)?.stringValue ?? "",
      "text": row.atIndex(3)?.stringValue ?? "",
      "status": row.atIndex(4)?.stringValue ?? "",
    ]
    item["deadline"] = deadlineText(row.atIndex(5))
    items.append(item)
  }
  return ["items": items, "truncated": found.numberOfItems > 50]
}

func mail(_ input: Fields) throws -> Fields {
  let fm = FileManager.default
  let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
  try fm.createDirectory(
    at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
  defer { try? fm.removeItem(at: root) }
  guard let files = input["files"] as? [[String: String]], let sender = input["from"] as? String,
    let title = input["subject"] as? String, let text = input["text"] as? String
  else { throw Failure.invalid }
  let paths = NSAppleEventDescriptor.list()
  for file in files {
    guard let name = file["name"], !name.isEmpty, ![".", ".."].contains(name), !name.contains("/"),
      !name.contains(":"),
      let raw = file["bytes"], let bytes = Data(base64Encoded: raw)
    else { throw Failure.invalid }
    let dir = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try fm.createDirectory(at: dir, withIntermediateDirectories: false)
    let fileURL = dir.appendingPathComponent(name)
    try bytes.write(to: fileURL, options: .withoutOverwriting)
    paths.insert(.init(string: fileURL.path), at: paths.numberOfItems + 1)
  }
  func people(_ key: String) throws -> NSAppleEventDescriptor {
    guard let addresses = input[key] as? [String] else { throw Failure.invalid }
    let list = NSAppleEventDescriptor.list()
    for value in addresses { list.insert(.init(string: value), at: list.numberOfItems + 1) }
    return list
  }
  let saved = try script(
    """
    on performrequest(addressFrom, original, titleLine, bodyText, toList, ccList, bccList, paths)
      tell application "Mail"
        set choices to {}
        repeat with acct in accounts
          if enabled of acct and (email addresses of acct contains addressFrom) then set end of choices to contents of acct
        end repeat
        if (count of choices) is not 1 then error "Choose one account" number -27001
        if original is "" then
          set msg to make new outgoing message with properties {visible:false, sender:addressFrom}
        else
          set sourceMessage to missing value
          repeat with box in mailboxes of (item 1 of choices)
            set matchesFound to (every message of box whose message id is original)
            if (count of matchesFound) is 1 then
              set sourceMessage to item 1 of matchesFound
              exit repeat
            end if
          end repeat
          if sourceMessage is missing value then error "Open the original in Mail" number -27002
          set msg to reply sourceMessage without opening window
          tell msg
            delete every to recipient
            delete every cc recipient
            delete every bcc recipient
          end tell
        end if
        tell msg
          set sender to addressFrom
          set subject to titleLine
          set content to bodyText
          repeat with personAddress in toList
            make new to recipient at end of to recipients with properties {address:contents of personAddress}
          end repeat
          repeat with personAddress in ccList
            make new cc recipient at end of cc recipients with properties {address:contents of personAddress}
          end repeat
          repeat with personAddress in bccList
            make new bcc recipient at end of bcc recipients with properties {address:contents of personAddress}
          end repeat
          repeat with filePath in paths
            set doc to POSIX file (contents of filePath) as alias
            tell content to make new attachment with properties {file name:doc} at after the last paragraph
          end repeat
        end tell
        if (extract address from (sender of msg)) is not addressFrom then error "Choose the sending address" number -27001
        save msg
        return true
      end tell
    end performrequest
    """,
    [
      .init(string: sender), .init(string: input["reply"] as? String ?? ""), .init(string: title),
      .init(string: text),
      try people("to"), try people("cc"), try people("bcc"), paths,
    ])
  guard saved.booleanValue else { throw Failure.invalid }
  return ["saved": true]
}

// The callback scheme must still belong to this exact application before giving the other app an address.
final class Callback: NSObject, NSApplicationDelegate {
  let nonce = UUID().uuidString.lowercased()
  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls {
      guard url.scheme == "xinu-connect", url.host == nonce else { continue }
      if url.path == "/update-rejected" { finish(["error": Failure.updateRejected.rawValue]) }
      if url.path == "/cancel" { finish(["error": Failure.cancelled.rawValue]) }
      guard url.path == "/ok", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
      else { finish(["error": true]) }
      var result: Fields = ["done": true]
      for item in parts.queryItems ?? []
      where ["x-things-id", "identifier", "title", "note", "notes", "tags"].contains(item.name) {
        guard let value = item.value else { continue }
        if item.name == "notes" || item.name == "tags" {
          guard let rows = try? JSONSerialization.jsonObject(with: Data(value.utf8)) as? [Any]
          else { finish(["error": true]) }
          result[item.name] = Array(rows.prefix(50))
          if rows.count > 50 { result["truncated"] = true }
        } else {
          result[item.name] = value
        }
      }
      finish(result)
    }
  }
  func send(_ input: Fields) throws {
    let bear = input["kind"] as? String == "bear"
    guard let raw = input["url"] as? String, var c = URLComponents(string: raw),
      c.scheme == (bear ? "bear" : "things"),
      bear ? c.host == "x-callback-url" : (c.host ?? "").isEmpty,
      (bear ? ["/tags", "/search", "/open-note", "/add-text", "/create"] : ["/update", "/add"])
        .contains(c.path),
      !(c.queryItems ?? []).contains(where: { $0.name.hasPrefix("x-") })
    else { throw Failure.invalid }
    let back = "xinu-connect://" + nonce
    let workspace = NSWorkspace.shared
    guard let check = URL(string: back + "/ok"),
      workspace.urlForApplication(toOpen: check)?.resolvingSymlinksInPath()
        == Bundle.main.bundleURL.resolvingSymlinksInPath()
    else { throw Failure.invalid }
    let app = URL(fileURLWithPath: bear ? "/Applications/Bear.app" : "/Applications/Things3.app")
    let callbacks = [
      "x-success": "/ok", "x-error": c.path == "/update" ? "/update-rejected" : "/error",
      "x-cancel": "/cancel",
    ]
    c.queryItems =
      (c.queryItems ?? []) + callbacks.map { URLQueryItem(name: $0.key, value: back + $0.value) }
    guard let url = c.url else { throw Failure.invalid }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    workspace.open([url], withApplicationAt: app, configuration: config) { _, error in
      if error != nil { finish(["error": Failure.unavailable.rawValue]) }
    }
  }
}

do {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard data.count <= 40 * 1024 * 1024,
    let input = try JSONSerialization.jsonObject(with: data) as? Fields
  else { throw Failure.invalid }
  switch input["kind"] as? String {
  case "mail": finish(try mail(input))
  case "things" where input["url"] == nil: finish(try things(input))
  case "things", "bear":
    let app = NSApplication.shared
    let callback = Callback()
    app.delegate = callback
    app.finishLaunching()
    try callback.send(input)
    withExtendedLifetime(callback) { app.run() }
  default: throw Failure.invalid
  }
} catch let error as Failure { finish(["error": error.rawValue]) } catch {
  finish(["error": Failure.invalid.rawValue])
}
