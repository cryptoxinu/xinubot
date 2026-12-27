// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "HelperCore",
  platforms: [.macOS("27.0")],
  products: [
    .library(name: "HelperCore", targets: ["HelperCore"]),
    .library(name: "HelperTestSupport", targets: ["HelperTestSupport"]),
    .library(name: "MediaWork", targets: ["MediaWork"]),
  ],
  dependencies: [.package(path: "../../../shared/Packages/XinuProtocol")],
  targets: [
    .target(
      name: "HelperCore",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
      ],
      path: "Sources"
    ),
    .target(name: "MediaWork", path: "MediaWork"),
    .executableTarget(name: "MediaTool", dependencies: ["MediaWork"], path: "MediaTool"),
    .target(name: "HelperTestSupport", dependencies: ["HelperCore"], path: "TestSupport"),
    .testTarget(
      name: "HelperCoreTests",
      dependencies: ["HelperCore", "HelperTestSupport", "MediaWork", "MediaTool"],
      path: "Tests"),
  ]
)
