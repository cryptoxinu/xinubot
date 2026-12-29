import Foundation

/// The one record that a hosted installation exists by (R-242). Only `xinu-install` writes it.
public struct HostedRecord: Codable, Sendable, Equatable {
  public struct Limits: Codable, Sendable, Equatable {
    public var diskGB: Int
    public var peakMB: Int
    public var runs: Int
    public init(diskGB: Int, peakMB: Int, runs: Int) {
      self.diskGB = diskGB
      self.peakMB = peakMB
      self.runs = runs
    }
  }
  public struct Off: Codable, Sendable, Equatable {
    public enum Why: String, Codable, Sendable { case `operator`, warden }
    public var at: Int
    public var why: Why
    public init(at: Int, why: Why) {
      self.at = at
      self.why = why
    }
  }

  public var v: Int
  public var generation: Int
  public var role: String
  public var accountUUID: String
  public var uid: UInt32
  public var account: String
  public var volumeUUID: String
  public var dataRoot: String
  public var installId: String?
  public var releaseDir: String
  public var operatorName: String
  public var limits: Limits
  public var nightlyHour: Int
  public var off: Off?

  public init(
    generation: Int, accountUUID: String, uid: UInt32, account: String, volumeUUID: String,
    dataRoot: String, installId: String? = nil, releaseDir: String, operatorName: String,
    limits: Limits, nightlyHour: Int, off: Off? = nil
  ) {
    v = 1
    role = "hosted"
    self.generation = generation
    self.accountUUID = accountUUID
    self.uid = uid
    self.account = account
    self.volumeUUID = volumeUUID
    self.dataRoot = dataRoot
    self.installId = installId
    self.releaseDir = releaseDir
    self.operatorName = operatorName
    self.limits = limits
    self.nightlyHour = nightlyHour
    self.off = off
  }

  /// The names that `add` gives. A record with others was not written by it, so no act runs on it.
  public static func accountName(_ generation: Int) -> String { "xinuhosted\(generation)" }
  public static func volumeName(_ generation: Int) -> String { "XinuHosted\(generation)" }
  static func isVolumeName(_ name: String) -> Bool {
    Int(name.dropFirst("XinuHosted".count)).map { $0 > 0 && volumeName($0) == name } ?? false
  }

  /// Whether every field is one that `add` can have written, for the file it stands in.
  public func isWhole(as generation: Int) -> Bool {
    v == 1 && role == "hosted" && self.generation == generation && generation >= 1
      && account == Self.accountName(generation) && uid > 500
      && UUID(uuidString: accountUUID) != nil && UUID(uuidString: volumeUUID) != nil
      && dataRoot.hasPrefix("/") && releaseDir.hasPrefix("/")
      && !dataRoot.split(separator: "/").contains("..")
      && !releaseDir.split(separator: "/").contains("..")
      && !operatorName.isEmpty && operatorName.count <= 80
      && limits.diskGB >= 1 && limits.peakMB >= 1 && limits.runs >= 1
      && (0...23).contains(nightlyHour)
  }
}

/// What stays of a removed one: its number, so that nobody gets it again. It says nothing of a person.
public struct RemovedMarker: Codable, Sendable, Equatable {
  public var v = 1
  public var generation: Int
  public var removedAt: Int
  public init(generation: Int, removedAt: Int) {
    self.generation = generation
    self.removedAt = removedAt
  }
}

public enum RegistryEntry: Sendable, Equatable {
  case hosted(HostedRecord)
  case removed(RemovedMarker)
  /// It can be read and is not as `xinu-install` leaves one. No act runs while there is one.
  case damaged(generation: Int)

  public var generation: Int {
    switch self {
    case .hosted(let one): one.generation
    case .removed(let one): one.generation
    case .damaged(let generation): generation
    }
  }
}

public enum RegistryFault: String, Sendable, Equatable, Error {
  case missing, unreadable, doubled, otherAccount, otherVolume, otherGeneration
}

/// What the helper stored at its first start on a record. From then on nothing else will do.
public struct Binding: Codable, Sendable, Equatable {
  public var generation: Int
  public var volumeUUID: String
  public init(generation: Int, volumeUUID: String) {
    self.generation = generation
    self.volumeUUID = volumeUUID
  }
}

/// Whose installation this account carries.
public enum Standing: Sendable, Equatable {
  /// The operator's own, or that of a Mac with one owner: it runs on the defaults, whatever lies in the registry.
  case own
  case hosted(HostedRecord)
  /// It does not start, and no folder is made (R-242).
  case refused(RegistryFault)
}

public struct Registry: Sendable {
  public let paths: HostPaths
  public init(_ paths: HostPaths = .standard) { self.paths = paths }

  /// Every entry that this process may read, by its number. Only root may read all.
  public func entries() throws -> [RegistryEntry] {
    guard FileManager.default.fileExists(atPath: paths.registry) else { return [] }
    let names = try FileManager.default.contentsOfDirectory(atPath: paths.registry)
    return
      names.compactMap { name -> Int? in
        guard name.hasSuffix(".json") else { return nil }
        return Int(name.dropLast(5))
      }
      .sorted()
      .compactMap(entry)
  }

  /// Nil when there is none, or when this account may not read it: then it is of somebody else.
  public func entry(_ generation: Int) -> RegistryEntry? {
    let path = paths.record(generation)
    guard let handle = FileHandle(forReadingAtPath: path) else { return nil }
    defer { try? handle.close() }
    guard let bytes = try? handle.readToEnd() ?? Data(), bytes.count <= 64 * 1024 else {
      return .damaged(generation: generation)
    }
    if let record = try? JSONDecoder().decode(HostedRecord.self, from: bytes) {
      return record.isWhole(as: generation) ? .hosted(record) : .damaged(generation: generation)
    }
    if let gone = try? JSONDecoder().decode(RemovedMarker.self, from: bytes), gone.v == 1,
      gone.generation == generation
    {
      return .removed(gone)
    }
    return .damaged(generation: generation)
  }

  /// Asked once at the start of a helper. `bound`: what it stored at its first start. `marked`: root's list beside the
  /// volume of this account says that it was made for a hosted one. `volume`: the identity of the volume that is open.
  public func standing(
    account: String, uuid: String, uid: UInt32, volume: String?, bound: Binding?, marked: Bool
  ) -> Standing {
    let entries = (try? entries()) ?? []
    let ours = entries.compactMap { entry -> HostedRecord? in
      guard case .hosted(let one) = entry else { return nil }
      return one.uid == uid || same(one.accountUUID, uuid) || one.account == account ? one : nil
    }
    let isHosted = bound != nil || marked
    let damaged = entries.contains { if case .damaged = $0 { true } else { false } }
    if ours.isEmpty {
      // The operator's own starts whatever has become of the record of another one.
      guard isHosted else { return .own }
      // A file that names nobody any more, and that this account was allowed to read: it was ours.
      return .refused(damaged ? .unreadable : .missing)
    }
    guard ours.count == 1, let one = ours.first else { return .refused(.doubled) }
    if damaged { return .refused(.doubled) }
    guard one.uid == uid, same(one.accountUUID, uuid), one.account == account else {
      return .refused(.otherAccount)
    }
    if let bound {
      guard bound.generation == one.generation else { return .refused(.otherGeneration) }
      guard same(bound.volumeUUID, one.volumeUUID) else { return .refused(.otherVolume) }
    }
    guard let volume, same(volume, one.volumeUUID) else { return .refused(.otherVolume) }
    return .hosted(one)
  }

  private func same(_ a: String, _ b: String) -> Bool { a.uppercased() == b.uppercased() }

  /// A number that was never given on this host. A marker keeps those of the removed ones.
  public func nextGeneration() throws -> Int { (try entries().map(\.generation).max() ?? 0) + 1 }

  // For `xinu-install` alone, which runs as root.

  /// The one account it is about may read it too, from the moment that it stands there.
  func write(_ record: HostedRecord, _ system: any HostSystem) throws {
    try RootFile.write(json(record), to: paths.record(record.generation), mode: 0o400) {
      try system.letRead(record.account, $0)
    }
  }
  public func retire(_ generation: Int, at now: Int) throws {
    let marker = RemovedMarker(generation: generation, removedAt: now)
    try RootFile.write(json(marker), to: paths.record(generation), mode: 0o400)
  }
}

func json(_ value: some Encodable) throws -> Data {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
  return try encoder.encode(value) + Data("\n".utf8)
}

/// Files that root writes: whole or not at all, and never through a link.
public enum RootFile {
  /// `opens`: whom it is opened for beside root, done before it takes its place, so that nobody ever finds it closed.
  public static func write(
    _ data: Data, to path: String, mode: Int, opens: (String) throws -> Void = { _ in }
  ) throws {
    let folder = (path as NSString).deletingLastPathComponent
    try FileManager.default.createDirectory(
      atPath: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    let fresh = "\(folder)/.new-\(UUID().uuidString)"
    guard
      FileManager.default.createFile(
        atPath: fresh, contents: nil, attributes: [.posixPermissions: 0o600]),
      let handle = FileHandle(forWritingAtPath: fresh)
    else { throw ActFault("\(folder) cannot be written") }
    do {
      try handle.write(contentsOf: data)
      try handle.synchronize()
      try handle.close()
      try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: fresh)
      try opens(fresh)
      guard rename(fresh, path) == 0 else { throw ActFault("\(path) cannot be written") }
    } catch {
      try? FileManager.default.removeItem(atPath: fresh)
      throw error
    }
  }
}

/// Why an act did not go on, in one sentence for the operator. It never holds anything of the installation.
public struct ActFault: Error, Sendable, Equatable, CustomStringConvertible {
  public let description: String
  public init(_ description: String) { self.description = description }
}
