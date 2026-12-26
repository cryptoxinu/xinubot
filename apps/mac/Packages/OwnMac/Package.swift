// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "OwnMac",
  platforms: [.macOS("27.0")],
  products: [.library(name: "OwnMac", targets: ["OwnMac"])],
  targets: [
    .target(name: "OwnMac", path: "Sources"),
    .testTarget(name: "OwnMacTests", dependencies: ["OwnMac"], path: "Tests"),
  ]
)
