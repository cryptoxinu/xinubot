// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "E15Kit",
  platforms: [.macOS("26.0"), .iOS("26.0")],
  products: [.library(name: "VaultKit", targets: ["VaultKit"])],
  targets: [
    .target(name: "VaultKit"),
    .executableTarget(name: "keys", dependencies: ["VaultKit"]),
    .executableTarget(name: "reader"),
    .testTarget(name: "VaultKitTests", dependencies: ["VaultKit"]),
  ]
)
