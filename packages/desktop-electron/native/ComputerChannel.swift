import Cocoa

// One private, single-use channel per LaunchServices instance. Neither actions
// nor window identifiers need to be passed through LaunchServices.
func channel(_ path: String, server: Bool) -> Int32 {
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
  guard path.utf8.count < MemoryLayout.size(ofValue: addr.sun_path) else { exit(1) }
  _ = withUnsafeMutableBytes(of: &addr.sun_path) { Data(path.utf8).copyBytes(to: $0) }
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  let len = socklen_t(addr.sun_len)
  let result = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      server ? bind(fd, $0, len) : connect(fd, $0, len)
    }
  }
  guard result == 0 else { exit(1) }
  return fd
}

func peer(_ fd: Int32) -> pid_t {
  var pid: pid_t = 0
  var size = socklen_t(MemoryLayout<pid_t>.size)
  guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0, pid > 1 else { exit(1) }
  return pid
}

#if LAUNCHER
@main struct Launcher {
  @MainActor static func main() async throws {
    let args = Array(CommandLine.arguments.dropFirst())
    let directory = Bundle.main.executableURL!.deletingLastPathComponent()
    // A packaged launcher may only relay commands from its enclosing desktop.
    // Permit read-only health checks for distribution verification.
    if directory.path.hasSuffix("/Contents/Resources/bin"), args != ["--status"] {
      let contents = directory.deletingLastPathComponent().deletingLastPathComponent()
      let desktop = contents.appendingPathComponent("MacOS/HiveKanban")
      guard let parent = NSRunningApplication(processIdentifier: getppid())?.executableURL,
        parent.resolvingSymlinksInPath().path == desktop.resolvingSymlinksInPath().path
      else { exit(1) }
    }
    let path = "/tmp/hive-cu-" + UUID().uuidString
    umask(0o077)
    let listener = channel(path, server: true)
    defer { unlink(path) }
    guard listen(listener, 1) == 0 else { return }
    #if HIVE_TEST
    let bundle = directory.appendingPathComponent("HiveKanban Computer Use Test.app")
    #elseif HIVE_DEV
    let bundle = directory.appendingPathComponent("HiveKanban Computer Use Dev.app")
    #else
    let bundle = directory.appendingPathComponent("HiveKanban Computer Use.app")
    #endif
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    config.createsNewApplicationInstance = true
    config.addsToRecentItems = false
    config.arguments = [path]
    let app = try await NSWorkspace.shared.openApplication(at: bundle, configuration: config)
    guard app.bundleURL?.resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path
    else { return }
    var pending = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
    guard poll(&pending, 1, 6000) > 0 else { return }
    let fd = accept(listener, nil, nil)
    unlink(path)
    close(listener)
    guard fd >= 0, peer(fd) == app.processIdentifier else { return }
    var header = try JSONEncoder().encode([String(getppid())] + args)
    header.append(10)
    try FileHandle(fileDescriptor: fd).write(contentsOf: header)
    let interactive = args.first.map { !$0.hasPrefix("--") } ?? false
    var inputs = [pollfd(fd: fd, events: Int16(POLLIN), revents: 0)]
    if interactive { inputs.append(pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)) }
    var buffer = [UInt8](repeating: 0, count: 65536)
    while true {
      let count = poll(&inputs, nfds_t(inputs.count), -1)
      if count < 0 && errno == EINTR { continue }
      if count <= 0 { return }
      for input in inputs where input.revents != 0 {
        let n = read(input.fd, &buffer, buffer.count)
        if n <= 0 { return }
        let destination = input.fd == fd ? STDOUT_FILENO : fd
        try FileHandle(fileDescriptor: destination).write(contentsOf: Data(buffer.prefix(n)))
      }
    }
  }
}
#else
func connectLauncher() -> [String] {
  let args = CommandLine.arguments
  guard args.count == 2, args[1].hasPrefix("/tmp/hive-cu-"),
    UUID(uuidString: String(args[1].dropFirst("/tmp/hive-cu-".count))) != nil else { exit(1) }
  let fd = channel(args[1], server: false)
  var name = [CChar](repeating: 0, count: 4096)
  let pid = peer(fd)
  let size = proc_pidpath(pid, &name, UInt32(name.count))
  let launcher = Bundle.main.bundleURL.deletingLastPathComponent()
    .appendingPathComponent("hive-computer-use").resolvingSymlinksInPath()
  guard size > 0,
    URL(fileURLWithPath: String(cString: name)).resolvingSymlinksInPath().path == launcher.path,
    dup2(fd, STDIN_FILENO) >= 0, dup2(fd, STDOUT_FILENO) >= 0 else { exit(1) }
  close(fd)
  var header = Data()
  var byte: UInt8 = 0
  repeat {
    guard read(STDIN_FILENO, &byte, 1) == 1, header.count < 4096 else { exit(1) }
    header.append(byte)
  } while byte != 10
  guard let request = try? JSONDecoder().decode([String].self, from: header),
    !request.isEmpty else { exit(1) }
  return request
}
#endif
