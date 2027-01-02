import LinkProgram

// xinu-link: the host's end of the link (R-351). Xinu Host starts it and speaks with it on descriptor 3.
await LinkMain.run(CommandLine.arguments)
