import Foundation
import Look
import SwiftUI
import Testing
import XinuSeal

/// A bot must not be able to look like the app when it asks for a signature. So nothing that draws for a bot can even
/// reach the mark: what a target links is read from the package files themselves.
@Suite struct PackageGraphTests {
  /// Those that may link the mark: the signing sheet lives in the first, the second hunts for the colour in tests.
  private static let allowed: Set = ["XinuFeatures", "XinuCardsTesting", "XinuDemo"]
  /// What bots' own screens are made of. `XinuKit` comes with lane L90a and is held to the same from its first day.
  private static let drawsForBots: Set = ["Look", "XinuCards", "XinuKit"]

  /// Every target that is no test, with the products that it names. A product has the name of its target.
  private static func graph() throws -> [String: Set<String>] {
    let packages = URL(filePath: #filePath).appending(path: "../../../..").standardized
    var graph: [String: Set<String>] = [:]
    for folder in try FileManager.default.contentsOfDirectory(
      at: packages, includingPropertiesForKeys: nil)
    {
      let file = folder.appending(path: "Package.swift")
      guard let text = try? String(contentsOf: file, encoding: .utf8) else { continue }
      for part in text.split(separator: /\.(?=target\(|testTarget\(|binaryTarget\()/).dropFirst()
      where part.hasPrefix("target(") {
        // A comment before the next target may name anything.
        let code = part.replacing(/\/\/[^\n]*/, with: "")
        let words = code.matches(of: /(package: |path: )?"([^"]+)"/)
          .filter { $0.1 == nil }.map { String($0.2) }
        guard let name = words.first else { continue }
        graph[name] = Set(words.dropFirst())
      }
    }
    return graph
  }

  private static func reached(from start: String, in graph: [String: Set<String>]) -> Set<String> {
    var (seen, open) = (Set<String>(), [start])
    while let next = open.popLast() {
      for name in graph[next] ?? [] where seen.insert(name).inserted { open.append(name) }
    }
    return seen
  }

  @Test func theFilesAreRead() throws {
    let graph = try Self.graph()
    #expect(graph.count >= 12)
    #expect(Self.reached(from: "XinuFeatures", in: graph).contains("XinuSeal"))
    #expect(Self.reached(from: "XinuFeatures", in: graph).contains("XinuCompat"))
    #expect(Self.reached(from: "XinuCards", in: graph).isSuperset(of: ["Look", "XinuVerify"]))
  }

  @Test func onlyTheSheetReachesTheMark() throws {
    let graph = try Self.graph()
    for name in graph.keys where !Self.allowed.contains(name) {
      #expect(!Self.reached(from: name, in: graph).contains("XinuSeal"), "\(name) links the mark")
    }
  }

  @Test func nothingThatDrawsForABotReachesTheSheet() throws {
    let graph = try Self.graph()
    for name in Self.drawsForBots {
      let reached = Self.reached(from: name, in: graph)
      #expect(reached.isDisjoint(with: Self.allowed.union(["XinuSeal"])), "\(name)")
    }
  }

  /// `rooms.no_kit`: the owner's devices are the app's own page. No bot draws a switch of the house.
  @Test func roomsLinkNothingThatBotsDrawWith() throws {
    let graph = try Self.graph()
    #expect(Self.reached(from: "XinuFeatures", in: graph).contains("XinuRooms"))
    let reached = Self.reached(from: "XinuRooms", in: graph)
    #expect(reached.contains("Look"))
    #expect(reached.isDisjoint(with: ["XinuKit", "XinuCards", "XinuFeatures"]))
  }

  @Test func theWordsBesideTheMarkAreReadable() {
    for (seal, grounds) in [
      (SealTint.light, [0xFFFFFF] as [UInt32]), (SealTint.dark, [0x101010, 0x1F1F1F]),
    ] {
      for ground in grounds { #expect(Mix(seal).contrast(Mix(ground)) >= 4.5) }
    }
  }
}
