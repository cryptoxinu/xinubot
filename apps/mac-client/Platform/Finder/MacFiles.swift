import CryptoKit
import Darwin
import Foundation
import OSLog
import UniformTypeIdentifiers
import XinuPlatform
import XinuProtocol

struct MacFolder: Sendable {
  let url: URL
  let space: String

  // Component comparisons also keep a similarly named sibling outside the grant.
  static func parts(_ url: URL) -> [String] {
    url.standardizedFileURL.pathComponents.map {
      $0.precomposedStringWithCanonicalMapping.uppercased().lowercased()
    }
  }

  private static let forbidden = Set([
    "backups.backupdb", "id_rsa", "id_ed25519", "id_dsa", "id_ecdsa",
    "sudoers", "sudoers.d", "pam.d", "dslocal", "keychains", "passwords", "tokens",
  ])
  private static let endings = Set(
    "app appex bundle framework plugin kext pkg xcodeproj xcworkspace xcassets photoslibrary photolibrary musiclibrary tvlibrary imovielibrary fcpbundle logicx sparsebundle backupbundle backup vmwarevm pvm utm vmdk vhd vhdx vdi qcow qcow2 hdd dmg sparseimage pem p12 pfx p7b p7c ppk key crt cer der csr p8 gpg kdb kdbx keychain keychain-db 1pux 1pif agilekeychain opvault ovpn mobileprovision token"
      .split(separator: " ").map(String.init))
  static func visible(_ parts: [String], selected: [String]) -> Bool {
    for (i, part) in parts.enumerated() {
      if part == "library" {
        guard selected.count > i + 2,
          ["mobile documents", "cloudstorage"].contains(selected[i + 1]),
          parts.starts(with: selected)
        else { return false }
      }
      if part.hasPrefix(".") || forbidden.contains(part)
        || endings.contains((part as NSString).pathExtension)
        || part.contains("token") || part.contains("password") || part.contains("credentials")
        || part.hasPrefix("bitwarden_export") || part.hasPrefix("lastpass")
        || part.hasPrefix("1password")
      {
        return false
      }
    }
    return true
  }

  static func allows(_ url: URL, space: String, folders: [MacFolder]) -> Bool {
    let parts = parts(url)
    let choices = folders.filter { parts.starts(with: Self.parts($0.url)) }
    guard let root = choices.max(by: { $0.url.pathComponents.count < $1.url.pathComponents.count }),
      root.space == space, visible(parts, selected: Self.parts(root.url)),
      url.standardizedFileURL.path == url.resolvingSymlinksInPath().path
    else { return false }
    var check = url
    while check.pathComponents.count >= root.url.pathComponents.count {
      guard
        let flags = try? check.resourceValues(forKeys: [
          .isSymbolicLinkKey, .isHiddenKey, .isPackageKey, .isAliasFileKey, .contentTypeKey,
        ]),
        flags.isSymbolicLink != true, flags.isHidden != true, flags.isPackage != true,
        flags.isAliasFile != true
      else { return false }
      if let type = flags.contentType,
        type.conforms(to: .package) || type.conforms(to: .applicationBundle)
          || type.conforms(to: .diskImage) || type.identifier.contains("certificate")
          || type.identifier.contains("keychain")
          || type.identifier.contains("pkcs")
      {
        return false
      }
      if check.pathComponents.count == root.url.pathComponents.count { break }
      check.deleteLastPathComponent()
    }
    return true
  }
}

/// One selected set per pairing. The URL and every candidate reference stay in this Mac's encrypted container.
actor MacFiles: OwnerFiles {
  struct Folder: Codable {
    let bookmark: Data
    let space: String
    let name: String
  }
  struct Selection: Codable {
    let id: String
    let folders: [Folder]
  }
  struct Candidate: Sendable {
    let file: URL
    let match: MacFileMatch
    let space: String
    let selection: String
    let device: DeviceId
  }
  private let vault: any MirrorVault
  private var memory: [DeviceId: Selection] = [:]
  private var candidates: [String: Candidate] = [:]
  private var busy = false
  private var queued: [CheckedContinuation<Void, Never>] = []
  private let log = Logger(subsystem: "dev.example.xinubot", category: "Files")
  init(vault: any MirrorVault) { self.vault = vault }

  func selected(_ device: DeviceId) throws -> Selection? {
    let place = try vault.open(device)
    guard let folder = place.folder, let key = place.key else { return memory[device] }
    let url = folder.appendingPathComponent("folders.sealed")
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let box = try AES.GCM.SealedBox(combined: Data(contentsOf: url))
    let data = try AES.GCM.open(
      box, using: SymmetricKey(data: key), authenticating: Data(("folders/" + device).utf8))
    return try JSONDecoder().decode(Selection.self, from: data)
  }

  func choose(_ urls: [URL], spaces: [String], device: DeviceId) throws -> JSONValue {
    guard urls.count == spaces.count, urls.count <= 50 else {
      throw CocoaError(.fileReadNoPermission)
    }
    let place = try vault.open(device)
    let file = place.folder?.appendingPathComponent("folders.sealed")
    candidates.removeAll()
    if urls.isEmpty {
      memory[device] = nil
      if let file, FileManager.default.fileExists(atPath: file.path) {
        try FileManager.default.removeItem(at: file)
      }
      return .null
    }
    let folders = try zip(urls, spaces).map { url, space in
      let chosen = MacFolder(url: url, space: space)
      guard MacFolder.allows(url, space: space, folders: [chosen]) else {
        throw CocoaError(.fileReadNoPermission)
      }
      let data = try url.bookmarkData(
        options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
        includingResourceValuesForKeys: nil, relativeTo: nil)
      return Folder(bookmark: data, space: space, name: url.lastPathComponent)
    }
    let selection = Selection(id: UUID().uuidString, folders: folders)
    if let file, let key = place.key {
      try FileManager.default.createDirectory(
        at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      let box = try AES.GCM.seal(
        JSONEncoder().encode(selection), using: SymmetricKey(data: key),
        authenticating: Data(("folders/" + device).utf8))
      guard let data = box.combined else { throw CocoaError(.fileWriteUnknown) }
      try data.write(to: file, options: .atomic)
    } else {
      memory[device] = selection
    }
    return .object([
      "selection": .string(selection.id),
      "folders": .array(
        folders.map {
          .object(["space": .string($0.space), "name": .string($0.name)])
        }),
    ])
  }

  /// The two live connections can both have a search in flight. Open scopes only on our turn.
  func inTurn<T: Sendable>(_ work: @Sendable (isolated MacFiles) async -> T) async -> T {
    if busy {
      await withCheckedContinuation { queued.append($0) }
    } else {
      busy = true
    }
    defer {
      if queued.isEmpty { busy = false } else { queued.removeFirst().resume() }
    }
    return await work(self)
  }

  func answer(_ request: MacFileRequest, device: DeviceId) async -> (MacFileAnswer, Data?) {
    if request.what == .find {
      return await inTurn { await $0.respond(request, device: device) }
    }
    return await respond(request, device: device)
  }

  private func respond(_ request: MacFileRequest, device: DeviceId) async -> (MacFileAnswer, Data?)
  {
    let id = request.askId
    func failed(_ reason: MacFileAnswer.Reason) -> (MacFileAnswer, Data?) {
      log.notice("File request did not complete: \(reason.rawValue, privacy: .public)")
      return (MacFileAnswer(askId: id, reason: reason), nil)
    }
    guard !Task.isCancelled, let grant = try? selected(device), grant.id == request.selection else {
      return failed(.off)
    }
    var folders: [MacFolder] = []
    defer { for folder in folders { folder.url.stopAccessingSecurityScopedResource() } }
    do {
      // Resolve every nested grant or none. A missing Work bookmark must never widen Personal.
      for item in grant.folders {
        var stale = false
        let url = try URL(
          resolvingBookmarkData: item.bookmark,
          options: [.withSecurityScope, .withoutUI, .withoutMounting], relativeTo: nil,
          bookmarkDataIsStale: &stale)
        guard !stale, url.startAccessingSecurityScopedResource() else { return failed(.off) }
        folders.append(MacFolder(url: url, space: item.space))
      }
      let space = request.space
      switch request.what {
      case .find:
        guard let words = request.words, !words.isEmpty, !words.contains("") else {
          return failed(.failed)
        }
        let result = await MacSearch.find(words, space: space, folders: folders)
        guard try selected(device)?.id == grant.id else { return failed(.off) }
        if candidates.count > 380 { candidates.removeAll() }
        for (url, hit) in result.matches {
          candidates[hit.ref] = Candidate(
            file: url, match: hit, space: space, selection: grant.id, device: device)
        }
        return (
          MacFileAnswer(
            askId: id, matches: result.matches.map { $0.1 }, namesOnly: result.namesOnly,
            cut: result.cut), nil
        )
      case .check, .send:
        guard let ref = request.ref, let item = candidates[ref], item.device == device,
          item.space == space, item.selection == grant.id,
          MacFolder.allows(item.file, space: space, folders: folders),
          try MacSearch.identity(item.file) == item.match.version
        else { return failed(.changed) }
        if request.what == .check { return (MacFileAnswer(askId: id, matches: [item.match]), nil) }
        guard item.match.size <= 50 * 1024 * 1024 else { return failed(.changed) }
        candidates[ref] = nil
        guard let data = try await bytesIfAllowed(item) else { return failed(.off) }
        return (MacFileAnswer(askId: id), data)
      default: return failed(.failed)
      }
    } catch { return failed(.changed) }
  }

  /// Leave the actor free for a folder withdrawal while reading. Recheck before releasing any bytes.
  func bytesIfAllowed(_ item: Candidate) async throws -> Data? {
    let data = try await Task.detached {
      try MacSearch.bytes(item.file, expected: item.match)
    }.value
    guard !Task.isCancelled, try selected(item.device)?.id == item.selection else { return nil }
    return data
  }
}
