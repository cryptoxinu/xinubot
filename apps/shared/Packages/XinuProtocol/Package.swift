// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuProtocol",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuProtocol", targets: ["XinuProtocol"]),
    .library(name: "XinuSigning", targets: ["XinuSigning"]),
    .library(name: "XinuVaultBox", targets: ["XinuVaultBox"]),
    .library(name: "XinuWords", targets: ["XinuWords"]),
  ],
  targets: [
    .target(name: "XinuProtocol"),
    .target(name: "XinuSigning", dependencies: ["XinuProtocol"]),
    .target(name: "XinuVaultBox", dependencies: ["XinuProtocol", "XinuSigning"]),
    // What the apps and Xinu Host say of these types in the same words. XinuProtocol holds generated files only.
    .target(name: "XinuWords", dependencies: ["XinuProtocol"]),
    .testTarget(
      name: "XinuProtocolTests", dependencies: ["XinuProtocol", "XinuSigning", "XinuWords"]),
    .testTarget(
      name: "XinuVaultBoxTests", dependencies: ["XinuProtocol", "XinuSigning", "XinuVaultBox"]),
  ]
)
