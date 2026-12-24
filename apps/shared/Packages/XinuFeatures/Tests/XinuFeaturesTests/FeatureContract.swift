import Foundation
import Look
import Testing
import XinuCards

@testable import XinuFeatures

/// Looks at the sources themselves: what a lane may not do here is found before anybody runs it (rules 15 and 29).
@MainActor @Suite struct FeatureContract {
  private static let packages = URL(filePath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent()

  private func sources(_ folder: String) throws -> [(name: String, text: String)] {
    let root = Self.packages.appending(path: folder)
    // A test that runs on a device sees no sources. The Mac run and the simulator see them.
    guard let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
    else { return [] }
    return try files.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
      .map { ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8)) }
  }

  @Test func theListIsRight() {
    let catalog = Catalog(registrations)
    #expect(catalog.problems.isEmpty)
    #expect(catalog.kinds.count == 13)
    #expect(!catalog.kinds.contains("digest"))
  }

  @Test func featuresNameNoSignerAndNoPlatform() throws {
    let files = try sources("XinuFeatures/Sources")
    #expect(files.count > 20)
    for file in files {
      for word in ["XinuSecurity", "XinuPlatform", "UIKit", "AppKit", "GRDB", "CryptoKit"] {
        #expect(!file.text.contains("import \(word)"), "\(file.name) imports \(word)")
      }
      #expect(!file.text.contains("#if os("), "\(file.name)")
      #expect(!file.text.contains("canImport"), "\(file.name)")
    }
  }

  @Test func nothingLoadsFromOutside() throws {
    for folder in ["XinuFeatures/Sources", "XinuCards/Sources", "Look/Sources"] {
      for file in try sources(folder) {
        for word in ["AsyncImage", "WKWebView", "import WebKit", "URLSession", "LPLinkView"] {
          #expect(!file.text.contains(word), "\(file.name) has \(word)")
        }
      }
    }
  }

  /// The mark stands in one line, for the signing sheet and for the row that points to it.
  @Test func onlyTheSheetAndItsRowWearTheMark() throws {
    for file in try sources("XinuFeatures/Sources") where file.text.contains("XinuSeal") {
      #expect(file.name == "SignedParts.swift")
    }
    for file in try sources("XinuFeatures/Sources") where file.text.contains("SealLine(") {
      #expect(["SigningSheet.swift", "ApprovalModule.swift"].contains(file.name), "\(file.name)")
    }
  }
}
