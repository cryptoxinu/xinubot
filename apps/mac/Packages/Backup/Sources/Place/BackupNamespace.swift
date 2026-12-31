import Foundation
import HelperCore
import XinuProtocol

/// The operations `backup.*`: between `backup/outbox/` or `backup/inbox/` of the data folder and the one folder that the
/// owner chose, and no other path (rule 13).
public struct BackupNamespace: NamespaceHandling {
  /// A copy may take an hour. The threads of the app are not for that.
  private static let queue = DispatchQueue(
    label: "xinu.backup", qos: .utility, attributes: .concurrent)

  private let memory: any PlaceMemory
  private let data: URL
  private let names: @Sendable (URL) throws -> [String]
  private let back: OwnersCopy?

  /// `back`: who puts the copy of the owner in place, on the computer of another person (R-725).
  public init(memory: any PlaceMemory, data: URL, back: OwnersCopy? = nil) {
    self.init(memory: memory, data: data, back: back) { try Files.names(in: $0, .place) }
  }
  init(
    memory: any PlaceMemory, data: URL, back: OwnersCopy? = nil,
    names: @escaping @Sendable (URL) throws -> [String]
  ) {
    (self.memory, self.data, self.back, self.names) = (memory, data, back, names)
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    if method == .backupPlaceBack, let back {
      try await back.begin(fromJSON(BackupPlaceBackParams.self, params))
      return .object(["ok": .bool(true)])
    }
    return try await answered(method, params)
  }
  private func answered(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try await withCheckedThrowingContinuation { one in
      Self.queue.async { one.resume(with: Result { try answer(method, params) }) }
    }
  }

  private func answer(_ method: HelperMethod, _ params: JSONValue) throws -> JSONValue {
    let place = FolderPlace(root: try memory.load()?.folder(), data: data, names: names)
    switch method {
    case .backupStat: return try jsonValue(place.stat())
    case .backupList:
      let files = try place.list(fromJSON(BackupListParams.self, params).prefix)
      return try jsonValue(BackupFiles(files: files))
    case .backupPut:
      let name = try name(params)
      return try jsonValue(place.put(name, from: own("outbox", name)))
    case .backupGet:
      let name = try name(params)
      return try jsonValue(place.get(name, to: own("inbox", name)))
    case .backupRemove:
      try place.remove(name(params))
      return .object(["ok": .bool(true)])
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  /// Checked before it becomes a part of any path.
  private func name(_ params: JSONValue) throws -> String {
    let name = try fromJSON(BackupName.self, params).name
    guard StoredName.isOurs(name) else {
      throw HelperFailure(.invalidArgument, "no file of a backup has this name")
    }
    return name
  }
  private func own(_ folder: String, _ name: String) throws -> URL {
    guard let data = try? Files.real(data) else {
      throw HelperFailure(.toolFailed, "the data folder is not there")
    }
    return data.appending(path: "backup").appending(path: folder).appending(path: name)
  }
}
