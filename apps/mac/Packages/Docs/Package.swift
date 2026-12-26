// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "Docs",
  platforms: [.macOS("27.0")],
  products: [
    .library(name: "Docs", targets: ["Docs"]),
    .library(name: "DocsWork", targets: ["DocsWork"]),
  ],
  dependencies: [
    .package(path: "../HelperCore"), .package(path: "../../../shared/Packages/XinuProtocol"),
  ],
  targets: [
    // How the worker ends. Xinu Host knows this and nothing else of it, so it links no reader of files.
    .target(name: "DocsAsk", path: "Sources/Ask"),
    .target(
      name: "Docs",
      dependencies: [
        "DocsAsk", .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
      ],
      path: "Sources/Desk"),
    .target(
      name: "DocsWork",
      dependencies: ["DocsAsk", .product(name: "XinuProtocol", package: "XinuProtocol")],
      path: "Sources/Work"),
    .executableTarget(
      name: "DocsTool",
      dependencies: [
        "DocsAsk", "DocsWork", .product(name: "XinuProtocol", package: "XinuProtocol"),
      ], path: "Tool"),
    .testTarget(
      name: "DocsTests",
      dependencies: [
        "Docs", "DocsWork", "DocsTool",
        .product(name: "HelperTestSupport", package: "HelperCore"),
      ],
      path: "Tests"),
  ]
)
