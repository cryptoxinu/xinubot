import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// From a link, a folder or an archive to a plug-in that waits for the signature. Nothing is installed here.
@MainActor @Observable
final class AddPlugInModel {
  enum Step: Equatable {
    case choosing
    /// The file is on its way to the Mac.
    case sending
    case reading
    case list(PlugInCatalogue)
    /// The link can mean more than one thing, and only the owner knows which.
    case which([PlugInMeaning])
    case failed(String)
    /// It is among the others now, and waits.
    case done(String)
  }

  private(set) var step = Step.choosing
  var link = ""
  /// One that the owner wants instead of the newest.
  var version = ""
  /// Why no chat with a bot could be begun.
  private(set) var problem: String?
  private(set) var isAsking = false
  let workspace: Workspace
  @ObservationIgnored private let importing: PlugInImport
  /// What the list that is shown was read from.
  @ObservationIgnored private var files: JSONValue?
  /// The work that goes on, and which one it is. What an earlier one still says is for nobody.
  @ObservationIgnored private var work: Task<Void, Never>?
  @ObservationIgnored private var attempt = 0

  init(
    _ workspace: Workspace, pause: Duration = .milliseconds(500),
    patience: Duration = PlugInImport.patience
  ) {
    self.workspace = workspace
    importing = PlugInImport(workspace, pause: pause, patience: patience)
  }

  var isWorking: Bool { step == .sending || step == .reading }

  // MARK: What is asked for

  /// A folder goes as an archive. A list of plug-ins comes the same way as one of them, so nobody is asked which it is.
  func take(_ picked: URL) async {
    await begin(.sending) { mine in
      let sha = try await self.workspace.handOver(picked)
      let archive = JSONValue.object(["kind": .string("archive"), "blob": .string(sha)])
      try self.goesOn(mine)
      self.files = archive
      self.step = .reading
      do { return try await self.importing.run(archive) } catch let failure as PlugInFailure {
        // It is no plug-in itself. When it is no list either, the first answer is the one that helps.
        do { return try await self.importing.run(Self.catalogue(archive)) } catch is PlugInFailure {
          throw failure
        }
      }
    }
  }

  /// The link as it was pasted. The Mac reads it, and takes the newest version unless one was typed.
  var wish: JSONValue? {
    let typed = link.trimmingCharacters(in: .whitespacesAndNewlines)
    guard PlugInLink.isOne(typed) else { return nil }
    let version = version.trimmingCharacters(in: .whitespacesAndNewlines)
    var source: JSONObject = ["kind": .string("link"), "link": .string(typed)]
    if !version.isEmpty { source["version"] = .string(version) }
    return .object(source)
  }

  func fetch() async {
    guard let wish else { return }
    await bring(wish)
  }

  func take(_ meaning: PlugInMeaning) async { await bring(meaning.source) }

  func take(entry: PlugInCatalogue.Entry) async {
    if let source = entry.source {
      await bring(source)
    } else if let files {
      await bring(Self.catalogue(files, entry: entry.name))
    }
  }

  /// A new chat with the owner's first bot, with the words that only the owner sends.
  func ask() async -> Wish? {
    guard !isAsking, !isWorking else { return nil }
    isAsking = true
    defer { isAsking = false }
    problem = nil
    let typed = link.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let bot = await workspace.mainBot(), let space = bot.usualSpace else {
      problem = PlugInWords.noBot
      return nil
    }
    do {
      let chat = try await workspace.newThread(bot: bot.slug, space: space)
      return Wish(bot: bot.slug, thread: chat.id, words: PlugInWords.asks(for: typed))
    } catch {
      problem = Words.problem(error)
      return nil
    }
  }

  // MARK: Its end

  /// The Mac gives up where it is. What it still says of it comes too late.
  func stop() { end(at: .failed(PlugInWords.stopped)) }

  /// The page is gone. The link stays, for whoever comes back to it.
  func leave() { end(at: .choosing) }

  func back() { if !isWorking { step = .choosing } }

  private func end(at step: Step) {
    guard isWorking else { return }
    attempt += 1
    self.step = step
    work?.cancel()
    work = nil
  }

  private func bring(_ source: JSONValue) async {
    await begin(.reading) { _ in try await self.importing.run(source) }
  }

  private func begin(
    _ first: Step, _ find: @escaping @MainActor (Int) async throws -> PlugInImport.Report
  ) async {
    guard !isWorking else { return }
    attempt += 1
    let mine = attempt
    step = first
    let work = Task {
      let end: Step
      do {
        end =
          switch try await find(mine) {
          case .plugIn(let id, _): .done(id)
          case .catalogue(let list): .list(list)
          case .which(let meanings): .which(meanings)
          }
      } catch { end = .failed(PlugInWords.problem(error)) }
      if self.attempt == mine { self.step = end }
    }
    self.work = work
    await work.value
  }

  private func goesOn(_ mine: Int) throws {
    if attempt != mine { throw CancellationError() }
  }

  private static func catalogue(_ files: JSONValue, entry: String? = nil) -> JSONValue {
    var source: JSONObject = ["kind": .string("catalogue"), "in": files]
    source["entry"] = entry.map(JSONValue.string)
    return .object(source)
  }
}

/// Whether something typed can be the link of a plug-in. What it means only the Mac says, which can look there.
enum PlugInLink {
  static func isOne(_ words: String) -> Bool {
    let typed = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !typed.isEmpty, !typed.contains(where: \.isWhitespace) else { return false }
    let parts = URLComponents(string: typed.contains("://") ? typed : "https://\(typed)")
    guard let parts, parts.scheme?.lowercased() == "https", parts.host?.contains(".") == true else {
      return false
    }
    return parts.path.split(separator: "/").count >= 2
  }
}
