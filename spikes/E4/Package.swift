// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "E4",
  platforms: [.macOS("27.0")],
  dependencies: [.package(path: "../../apps/mac/Packages/OwnMac")],
  targets: [
    .executableTarget(
      name: "e4",
      dependencies: [
        .product(name: "GuestCore", package: "OwnMac"),
        .product(name: "MacCore", package: "OwnMac"),
      ])
  ]
)
