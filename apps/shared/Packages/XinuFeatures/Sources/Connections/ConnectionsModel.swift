import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What the page needs of the open app.
@MainActor
protocol ConnectionsHost: AnyObject, Sendable {
  var link: LinkState { get }
  var canApprove: Bool { get }
  var now: @Sendable () -> Date { get }
  func connections() async throws -> AccountsAnswer
  func connections(choicesOf id: AccountId, conversation: String?) async throws -> AccountsAnswer
  func policy() async throws -> PolicyNow
  func connectionChanges() async -> AsyncStream<Void>
  func botNames() async -> [Slug: String]
  func botNames(in space: Slug) async -> [Slug: String]
  func now(_ mutation: Mutation) async throws -> JSONValue
  func openSite(_ account: AccountId) async throws -> SignInAnswer
  func consent(_ url: URL, callbackScheme: String) async throws -> URL
  func browse(_ url: URL) async -> Bool
}

extension Workspace: ConnectionsHost {}

/// The list as the daemon has it now. The app keeps none of it.
@MainActor @Observable
final class ConnectionsModel {
  @ObservationIgnored let host: any ConnectionsHost
  private(set) var answer: AccountsAnswer?
  private(set) var bots: [Slug: String] = [:]
  /// One sentence, when the list cannot be read.
  private(set) var problem: String?

  init(host: any ConnectionsHost) { self.host = host }

  /// Reads the list at once and after each change, for as long as somebody looks at it. `then` runs after each reading.
  func follow(_ then: @MainActor () -> Void = {}) async {
    let changes = await host.connectionChanges()
    await load()
    then()
    for await _ in changes {
      await load()
      then()
    }
  }

  func load() async {
    bots = await host.botNames()
    do {
      answer = try await host.connections()
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// Asks each service how it is: one account at a time of the same service, and the services beside each other.
  func refresh() async {
    let rows = connected.filter { $0.words == .working || $0.words == .needsYou }
    let all = Dictionary(grouping: rows, by: \.service).values
    await withTaskGroup { group in
      for rows in all {
        group.addTask {
          for row in rows {
            // What is wrong stands on the row afterwards.
            _ = try? await self.host.now(.connection(row.id, "reauth", ["mode": .string("check")]))
          }
        }
      }
    }
    await load()
  }

  var connected: [ConnectionView] {
    (answer?.accounts ?? []).filter { $0.words != .notFinished }
  }
  var unfinished: [ConnectionView] {
    (answer?.accounts ?? []).filter { $0.words == .notFinished }
  }

  /// What can be connected, under one heading: both suites first, and what fits nowhere last.
  var services: [ServiceView] {
    let all = (answer?.services ?? []).filter(\.available)
    let known = Self.order.flatMap { group in all.filter { $0.group == group } }
    return known + all.filter { !Self.order.contains($0.group) }
  }
  private static let order = [
    "suite", "mail", "calendar", "chat", "files", "apple", "home", "models",
  ]
  /// The same for these words. A service that lets nobody in is among them, so that the owner learns why.
  func found(_ words: String) -> [ServiceView] {
    let closed = (answer?.services ?? []).filter { !$0.available }
    let isSearch = words.contains { !$0.isWhitespace }
    return ServiceSearch.find(words, in: services + (isSearch ? closed : []))
  }
  /// The way for what no list has.
  var byAddress: ServiceView? { services.first { $0.id == AddByAddress.service } }

  /// The way to any site that has an account. Nil while the Mac offers none.
  var site: ServiceView? { services.first { $0.id == AddSite.service } }

  func row(_ id: AccountId?) -> ConnectionView? { answer?.accounts.first { $0.id == id } }
  func service(_ id: String?) -> ServiceView? { answer?.services.first { $0.id == id } }
  func row(ruledBy thing: String?) -> ConnectionView? {
    thing.flatMap { thing in answer?.accounts.first { $0.settings == thing } }
  }
  /// What the row says of itself comes before what the list says of its service.
  func service(of row: ConnectionView?) -> ServiceView? { row?.own ?? service(row?.service) }
  /// A connection may outlive the part of the app that knew its service.
  func name(_ row: ConnectionView) -> String { service(of: row)?.name ?? row.label }
}

extension Mutation {
  /// A request about one connection.
  static func connection(_ id: AccountId, _ path: String, _ body: JSONObject = [:]) -> Self {
    Mutation(kind: .other, route: "POST /accounts/\(id)/\(path)", body: body)
  }
}

extension JSONValue {
  func read<Value: Decodable>(_ type: Value.Type) throws -> Value {
    guard let value = try? JSONDecoder().decode(type, from: JSONEncoder().encode(self)) else {
      throw DaemonError.unreadable
    }
    return value
  }
}

extension ConnectionView {
  /// An account at a site, at which the owner signs in on a page of the bot's browser.
  var isSite: Bool { service == AddSite.service }

  /// Until when a sign-in holds that ends soon, so that it is renewed ahead of time.
  func ends(within days: Int, of now: Date) -> Date? {
    deadlines.filter { $0.kind == .signIn || $0.kind == .grant }.map { Date(millis: $0.at) }.min()
      .flatMap { $0 < now.addingTimeInterval(Double(days) * 86_400) ? $0 : nil }
  }
}
