// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "HelperCore",
  platforms: [.macOS("27.0")],
  products: [.library(name: "HelperCore", targets: ["HelperCore"])],
  dependencies: [.package(path: "../../../shared/Packages/XinuProtocol")],
  targets: [
    .target(
      name: "HelperCore",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ],
      path: "Sources"
    ),
    .testTarget(name: "HelperCoreTests", dependencies: ["HelperCore"], path: "Tests"),
  ]
)
