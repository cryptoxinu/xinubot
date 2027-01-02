// swift-tools-version:6.0
import PackageDescription

let package = Package(
  name: "E11",
  platforms: [.macOS("27.0")],
  targets: [
    .executableTarget(name: "e11vm", swiftSettings: [.swiftLanguageMode(.v5)]),
    .executableTarget(name: "e11guest", swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)
