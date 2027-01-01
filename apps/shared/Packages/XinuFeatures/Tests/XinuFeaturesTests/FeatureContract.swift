import Foundation
import Look
import Testing
import XinuCards
import XinuProtocol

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
    #expect(catalog.kinds == Set(CardKind.known.map(\.rawValue)))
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

  /// Rule 30 of L35: what is drawn anew by the clock is drawn at most twice a minute. Seconds count only where the owner
  /// waits for an end: a draft that goes in a moment, the time that is left before a signature, and a secret that is open
  /// for less than a minute, with the code of six digits that changes meanwhile. And at the head of a call that runs: how
  /// long it has lasted, and how long they still wait for the owner. Nothing below that head is drawn with it.
  private static let countsSeconds = [
    "AfterSend.swift": 1, "CallScreen.swift": 1, "Show.swift": 1, "SignedParts.swift": 1,
  ]

  @Test func noPageIsDrawnAnewAllTheTime() throws {
    var found = 0
    for folder in [
      "XinuFeatures/Sources", "XinuCards/Sources", "XinuRooms/Sources", "Look/Sources",
    ] {
      for file in try sources(folder) {
        #expect(
          !file.text.contains(".everyMinute") && !file.text.contains("Timer."), "\(file.name)")
        for match in file.text.matches(of: /\.periodic\(([^)]*)by: ([^)]*)\)/) {
          found += 1
          let step = try #require(Int(match.2), "\(file.name): a number can be checked")
          #expect(step >= 30 || Self.countsSeconds[file.name] == step, "\(file.name): \(step) s")
        }
      }
    }
    #expect(found >= Self.countsSeconds.count)
  }

  @Test func nothingLoadsFromOutside() throws {
    for folder in ["XinuFeatures/Sources", "XinuCards/Sources", "Look/Sources"] {
      for file in try sources(folder) {
        for word in ["AsyncImage", "URLSession", "LPLinkView"] {
          #expect(!file.text.contains(word), "\(file.name) has \(word)")
        }
      }
    }
  }

  /// Rule 29: the app has no web view. A file that may hold one is named here. `FreePage` is off in every build until its
  /// system was verified (`FreeRelease`), and then opens only the page that lies in the app itself.
  private static let withWebView: Set<String> = ["FreePage.swift"]

  @Test func thereIsNoWebView() throws {
    let folders = [
      "XinuFeatures/Sources", "XinuCards/Sources", "Look/Sources", "XinuPlatform/Sources",
      "XinuSync/Sources", "../../ios/App", "../../ios/Platform",
    ]
    var found: Set<String> = []
    for folder in folders {
      for file in try sources(folder) {
        for word in ["WebKit", "WKWebView", "SafariServices", "SFSafariViewController"]
        where file.text.contains(word) {
          found.insert(file.name)
        }
      }
    }
    #expect(found == Self.withWebView)
  }

  /// A module draws a card and lays nothing over the app. Only the frame of the app has sheets, and only it shows the
  /// one that the owner signs. The other sheets say words of the app alone: the owner's own page, why nothing is live, what
  /// a connection may do, whose the other devices are when this one leaves, what the owner tells their bots or puts
  /// right, and what ends with a device.
  @Test func noModulePresentsASheet() throws {
    let covers = [
      ".sheet(", ".fullScreenCover(", ".popover(", ".inspector(", ".alert(", ".ignoresSafeArea(",
      ".zIndex(", ".safeAreaInset(", "UIWindow", "NSWindow", "NSPanel",
    ]
    let cards = try sources("XinuFeatures/Sources/Cards")
    #expect(cards.isEmpty || cards.count > 5)
    for file in cards {
      for word in covers { #expect(!file.text.contains(word), "\(file.name) has \(word)") }
    }
    for file in try sources("XinuFeatures/Sources") where file.name != "AppView.swift" {
      #expect(!file.text.contains(".fullScreenCover("), "\(file.name) has a cover")
      // The window of the Mac is its frame, and holds the sheet that the owner signs over its own talk.
      if file.name != "MacShell.swift" {
        #expect(!file.text.contains(" SigningSheet("), "\(file.name) has the signing sheet")
      }
      let own = [
        "Place.swift", "LinkBanner.swift", "List.swift", "Unpair.swift", "MemoryPage.swift",
        "OtherDevices.swift", "WikiAsks.swift",
      ]
      if !own.contains(file.name) {
        #expect(!file.text.contains(".sheet("), "\(file.name) has a sheet")
      }
    }
  }

  /// The mark stands in one line, for the signing sheet and for the row that points to it.
  @Test func onlyTheSheetWearsTheSealColour() throws {
    let marks = ["import XinuSeal", "SealTint", "SealHead", "Tint.seal"]
    for file in try sources("XinuFeatures/Sources") {
      if marks.contains(where: file.text.contains) {
        #expect(file.name == "SignedParts.swift", "\(file.name)")
      }
      if file.text.contains("SealLine("), file.name != "SignedParts.swift" {
        let sheet = ["SigningSheet.swift", "MacSigning.swift"]
        #expect(sheet.contains(file.name) || file.name == "ApprovalModule.swift", "\(file.name)")
      }
    }
  }
}
