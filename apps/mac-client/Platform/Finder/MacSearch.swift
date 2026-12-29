import Darwin
import Foundation
import UniformTypeIdentifiers
import XinuProtocol

enum MacSearch {
  struct Result: Sendable {
    var matches: [(URL, MacFileMatch)] = []
    var namesOnly = true
    var cut = false
  }

  private static func version(_ info: stat) throws -> String {
    guard info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1 else {
      throw CocoaError(.fileReadNoPermission)
    }
    return
      "\(info.st_dev)-\(info.st_ino)-\(info.st_size)-\(info.st_mtimespec.tv_sec)-\(info.st_mtimespec.tv_nsec)-\(info.st_ctimespec.tv_sec)-\(info.st_ctimespec.tv_nsec)"
  }

  static func identity(_ url: URL) throws -> String {
    var info = stat()
    guard lstat(url.path, &info) == 0 else { throw CocoaError(.fileNoSuchFile) }
    return try version(info)
  }

  static func bytes(_ url: URL, expected: MacFileMatch) throws -> Data {
    let fd = open(url.path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
    guard fd >= 0 else { throw CocoaError(.fileNoSuchFile) }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? handle.close() }
    func verify() throws {
      var info = stat()
      guard fstat(fd, &info) == 0, info.st_size == expected.size, info.st_size <= 50 * 1024 * 1024,
        try version(info) == expected.version
      else { throw CocoaError(.fileReadNoPermission) }
    }
    try verify()
    let data = try handle.read(upToCount: expected.size + 1) ?? Data()
    guard data.count == expected.size else { throw CocoaError(.fileReadCorruptFile) }
    try verify()
    return data
  }

  @MainActor private static func spotlight(_ words: [String], roots: [URL]) async -> [URL] {
    let query = NSMetadataQuery()
    query.searchScopes = roots
    query.predicate = NSCompoundPredicate(
      andPredicateWithSubpredicates: words.map {
        NSPredicate(
          format: "%K CONTAINS[cd] %@ OR %K CONTAINS[cd] %@", NSMetadataItemFSNameKey, $0,
          "kMDItemTextContent", $0)
      })
    guard query.start() else { return [] }
    defer { query.stop() }
    let until = ContinuousClock.now.advanced(by: .milliseconds(1200))
    while query.isGathering && query.resultCount < 200 && ContinuousClock.now < until {
      do { try await Task.sleep(for: .milliseconds(20)) } catch { return [] }
    }
    query.disableUpdates()
    return (0..<min(query.resultCount, 200)).compactMap {
      guard
        let path = (query.result(at: $0) as? NSMetadataItem)?.value(
          forAttribute: NSMetadataItemPathKey) as? String
      else { return nil }
      return URL(fileURLWithPath: path)
    }
  }

  static func find(_ words: [String], space: String, folders: [MacFolder]) async -> Result {
    let roots = folders.filter { $0.space == space }.map(\.url)
    guard !roots.isEmpty else { return Result() }
    let indexed = await spotlight(words, roots: roots)
    return collect(indexed, words: words, space: space, folders: folders)
  }

  /// If Spotlight has no matches the volume may be unindexed. Read directory entries only, never file contents.
  static func collect(_ indexed: [URL], words: [String], space: String, folders: [MacFolder])
    -> Result
  {
    var result = Result()
    var seen = Set<String>()
    let until = ContinuousClock.now.advanced(by: .seconds(2))
    var left = 20_000
    func add(_ url: URL, fromIndex: Bool) {
      guard seen.insert(url.path).inserted else { return }
      let byName = words.allSatisfy { url.lastPathComponent.localizedStandardContains($0) }
      guard byName || fromIndex, MacFolder.allows(url, space: space, folders: folders),
        let version = try? identity(url),
        let facts = try? url.resourceValues(forKeys: [
          .fileSizeKey, .contentModificationDateKey, .contentTypeKey,
          .ubiquitousItemDownloadingStatusKey,
        ]),
        let size = facts.fileSize
      else { return }
      if fromIndex { result.namesOnly = false }
      let match = MacFileMatch(
        ref: UUID().uuidString, name: url.lastPathComponent, size: size,
        modified: Int(max(0, facts.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000),
        version: version,
        mediaType: facts.contentType?.preferredMIMEType ?? "application/octet-stream",
        inText: !byName,
        notDownloaded: facts.ubiquitousItemDownloadingStatus == .notDownloaded)
      result.matches.append((url, match))
    }
    for url in indexed.prefix(200) {
      if result.matches.count == 20 || ContinuousClock.now >= until {
        result.cut = true
        break
      }
      add(url, fromIndex: true)
    }
    guard result.matches.isEmpty else { return result }
    for root in folders where root.space == space {
      guard
        let entries = FileManager.default.enumerator(
          at: root.url, includingPropertiesForKeys: [.isDirectoryKey],
          options: [.skipsHiddenFiles, .skipsPackageDescendants])
      else { continue }
      for case let url as URL in entries {
        if left == 0 || ContinuousClock.now >= until || result.matches.count == 20 {
          result.cut = true
          return result
        }
        left -= 1
        if (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
          if !MacFolder.allows(url, space: space, folders: folders) { entries.skipDescendants() }
        } else {
          add(url, fromIndex: false)
        }
      }
    }
    return result
  }
}
