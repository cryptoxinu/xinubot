import AppKit
import Foundation

/// Why Messages did not take a text. Only `unsure` leaves open whether it left.
public enum MessagesFault: Error, Equatable, Sendable {
  /// macOS lets this app tell Messages nothing.
  case notAllowed
  case noChat
  /// Nothing was said to it: it did not start, or the chat could not be named.
  case notTold
  /// It was too slow, or said that something went wrong. The text may have left.
  case unsure
}

/// The app Messages, as far as it is asked for anything here.
public protocol MessagesApp: Sendable {
  /// Whether macOS lets this app speak to Messages. `asks`: macOS may show its question, after a click of the owner.
  func mayBeTold(asks: Bool) async -> Bool
  /// Hands over one text for a chat, once. It comes back when Messages has taken it.
  func send(_ text: String, to chat: String) async throws(MessagesFault)
}

/// Speaks to Messages with the one event of its dictionary that sends (`send … to chat id …`). There is no script: the text
/// and the chat are values of the event, so nothing that stands in them can be read as a command.
public struct SystemMessages: MessagesApp {
  static let bundle = "com.apple.MobileSMS"
  /// Together they are shorter than the daemon waits (`LIMITS` of its client).
  static let starts: Duration = .seconds(8)
  static let answers: TimeInterval = 10

  public init() {}

  public func mayBeTold(asks: Bool) async -> Bool {
    guard await start() else { return false }
    return await Self.aside {
      let messages = NSAppleEventDescriptor(bundleIdentifier: Self.bundle)
      guard let target = messages.aeDesc else { return false }
      // The pointer is part of the descriptor, so that has to live as long as the call.
      return withExtendedLifetime(messages) {
        AEDeterminePermissionToAutomateTarget(target, Code.suite, Code.send, asks) == noErr
      }
    }
  }

  public func send(_ text: String, to chat: String) async throws(MessagesFault) {
    guard await start() else { throw .notTold }
    let result = await Self.aside { Self.tell(text, chat) }
    try result.get()
  }

  private static func tell(_ text: String, _ chat: String) -> Result<Void, MessagesFault> {
    guard let event = Self.event(text, chat) else { return .failure(.notTold) }
    do {
      // Never a question of macOS here: nobody has to be at the Mac.
      let options: NSAppleEventDescriptor.SendOptions = [
        .waitForReply, .neverInteract, .init(rawValue: UInt(kAEDoNotPromptForUserConsent)),
      ]
      let answer = try event.sendEvent(options: options, timeout: answers)
      let code = answer.paramDescriptor(forKeyword: AEKeyword(keyErrorNumber))?.int32Value ?? 0
      return code == 0 ? .success(()) : .failure(fault(Int(code)))
    } catch { return .failure(fault((error as NSError).code)) }
  }
  /// Nil when the chat cannot be named: without it the event would name nobody.
  static func event(_ text: String, _ chat: String) -> NSAppleEventDescriptor? {
    let event = NSAppleEventDescriptor(
      eventClass: Code.suite, eventID: Code.send,
      targetDescriptor: NSAppleEventDescriptor(bundleIdentifier: bundle),
      returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID)
    )
    event.setParam(NSAppleEventDescriptor(string: text), forKeyword: AEKeyword(keyDirectObject))
    let place = NSAppleEventDescriptor.record()
    place.setDescriptor(.init(typeCode: Code.chat), forKeyword: AEKeyword(keyAEDesiredClass))
    place.setDescriptor(.null(), forKeyword: AEKeyword(keyAEContainer))
    place.setDescriptor(
      .init(enumCode: OSType(formUniqueID)), forKeyword: AEKeyword(keyAEKeyForm))
    place.setDescriptor(.init(string: chat), forKeyword: AEKeyword(keyAEKeyData))
    guard let object = place.coerce(toDescriptorType: DescType(typeObjectSpecifier)) else {
      return nil
    }
    event.setParam(object, forKeyword: Code.to)
    return event
  }
  static func fault(_ code: Int) -> MessagesFault {
    switch code {
    // Not allowed, or macOS would have to ask first.
    case Int(errAEEventNotPermitted), -1744: .notAllowed
    // There is no such object: the event was refused before anything was done with it.
    case Int(errAENoSuchObject): .noChat
    default: .unsure
    }
  }

  /// In the background, and it stays there.
  private func start() async -> Bool {
    let isThere = {
      !NSRunningApplication.runningApplications(withBundleIdentifier: Self.bundle).isEmpty
    }
    if isThere() { return true }
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.bundle) else {
      return false
    }
    let how = NSWorkspace.OpenConfiguration()
    how.activates = false
    how.hides = true
    how.promptsUserIfNeeded = false
    // Not waited for: the loop below looks for itself, and has an end.
    NSWorkspace.shared.openApplication(at: app, configuration: how, completionHandler: nil)
    let until = ContinuousClock.now + Self.starts
    while ContinuousClock.now < until {
      if isThere() { return true }
      guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return false }
    }
    return false
  }

  /// The calls of the system wait, so they get a thread of their own.
  private static func aside<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
    await withCheckedContinuation { waits in
      Thread.detachNewThread { waits.resume(returning: work()) }
    }
  }

  /// From the dictionary of Messages.
  private enum Code {
    static let suite = four("icht")
    static let send = four("send")
    static let to = four("TO  ")
    static let chat = four("imct")
    static func four(_ s: String) -> FourCharCode {
      s.utf8.reduce(0) { $0 << 8 | FourCharCode($1) }
    }
  }
}
