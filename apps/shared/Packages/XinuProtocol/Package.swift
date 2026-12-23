// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuProtocol",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuProtocol", targets: ["XinuProtocol"]),
    .library(name: "XinuSigning", targets: ["XinuSigning"]),
  ],
  targets: [
    .target(name: "XinuProtocol"),
    .target(name: "XinuSigning", dependencies: ["XinuProtocol"]),
    .testTarget(name: "XinuProtocolTests", dependencies: ["XinuProtocol", "XinuSigning"]),
  ]
)
