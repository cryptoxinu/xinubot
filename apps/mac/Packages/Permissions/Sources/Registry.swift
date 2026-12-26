import HelperCore

/// One thing that macOS lets the owner give to Xinu Host, or that Xinu Host asks for itself.
public struct PermissionRow: Sendable, Equatable, Identifiable {
  public let id: String
  public let title: String
  /// One sentence on what it is for.
  public let why: String
  /// One sentence on what works without it.
  public let without: String
  public let symbol: String
  /// The place in the order of R-196, point 5.
  public let order: Int
  /// Shown when one of them is installed. Nil for what the app itself needs.
  public let namespace: String?
  /// Where in System Settings it is changed. Nil when macOS has no part in it.
  public let settings: String?
  /// macOS lets the app use it only after the app was started anew.
  public let needsRestart: Bool
  /// macOS has no question for it: the owner switches it on in System Settings.
  public let manual: Bool

  public init(
    id: String, title: String, why: String, without: String, symbol: String, order: Int,
    namespace: String? = nil, settings: String?, needsRestart: Bool = false, manual: Bool = false
  ) {
    self.id = id
    self.title = title
    self.why = why
    self.without = without
    self.symbol = symbol
    self.order = order
    self.namespace = namespace
    self.settings = settings
    self.needsRestart = needsRestart
    self.manual = manual
  }
}

public enum PermissionState: Sendable, Equatable {
  case granted
  /// macOS would show its question.
  case notAsked
  /// It is not there, and macOS does not say whether the owner was asked.
  case missing
  case denied
  /// It could not be read. It counts as missing.
  case unknown
}

/// Reads a state with a status call. It never raises a dialog.
public struct PermissionProbe: Sendable {
  let read: @Sendable () async -> PermissionState
  public init(_ read: @escaping @Sendable () async -> PermissionState) { self.read = read }
}

/// What a button does. Only the guide calls it, and nothing on the helper channel reaches it.
public struct PermissionRequest: Sendable {
  /// Raises the question of macOS and comes back when it was answered, or at once.
  let ask: @Sendable () async -> Void
  /// Opens the right place of System Settings.
  let openSettings: @Sendable () async -> Void

  public init(
    ask: @escaping @Sendable () async -> Void, openSettings: @escaping @Sendable () async -> Void
  ) {
    self.ask = ask
    self.openSettings = openSettings
  }
}

/// The rows a build knows. A lane that installs a namespace registers its row with its probe and its request here.
public struct PermissionRegistry: Sendable {
  struct Entry: Sendable {
    let row: PermissionRow
    let probe: PermissionProbe
    let request: PermissionRequest
  }
  private var entries: [Entry] = []

  public init() {}

  public mutating func register(
    _ row: PermissionRow, _ probe: PermissionProbe, _ request: PermissionRequest
  ) {
    precondition(!entries.contains { $0.row.id == row.id }, "the row \(row.id) is there twice")
    entries.append(.init(row: row, probe: probe, request: request))
  }

  /// In the order of R-196, and only what an installed namespace or the app itself needs.
  func shown(_ installed: Set<String>) -> [Entry] {
    entries.filter { $0.row.namespace.map(installed.contains) ?? true }
      .sorted { ($0.row.order, $0.row.id) < ($1.row.order, $1.row.id) }
  }

  public func rows(_ installed: Set<String>) -> [PermissionRow] { shown(installed).map(\.row) }
}
