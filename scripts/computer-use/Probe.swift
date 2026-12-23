import Cocoa
import ScreenCaptureKit

func require(_ ok: Bool, _ reason: String) {
  if !ok {
    print("STOP", reason)
    exit(1)
  }
}

extension AXUIElement {
  func read(_ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(self, name as CFString, &value) == .success else {
      return nil
    }
    return value
  }
  func text(_ name: String) -> String { read(name) as? String ?? "" }
  func descendants(_ depth: Int = 0) -> [AXUIElement] {
    guard depth < 20 else { return [] }
    return [self]
      + ((read("AXChildren") as? [AXUIElement]) ?? []).prefix(100).flatMap {
        $0.descendants(depth + 1)
      }
  }
  func press(_ action: String = "AXPress") -> AXError {
    AXUIElementPerformAction(self, action as CFString)
  }
  func set(_ text: String) -> AXError {
    AXUIElementSetAttributeValue(self, "AXValue" as CFString, text as CFString)
  }
  var y: CGFloat? {
    guard let value = read("AXPosition"), CFGetTypeID(value) == AXValueGetTypeID() else {
      return nil
    }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point.y : nil
  }
}

// No global input events. Abort if the foreground application, frontWindow or mouse changes.
struct Guard {
  let pid: pid_t
  let position: CGPoint
  let frontWindow: CFTypeRef
  let keyCount: UInt32
  init(_ target: pid_t) {
    guard let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != target,
      let mouse = CGEvent(source: nil)?.location,
      let focused = AXUIElementCreateApplication(front.processIdentifier).read("AXFocusedWindow")
    else {
      print("STOP foreground unavailable or target active")
      exit(1)
    }
    pid = front.processIdentifier
    position = mouse
    frontWindow = focused
    keyCount = CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown)
  }
  func check() {
    require(NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, "focus changed")
    require(CGEvent(source: nil)?.location == position, "mouse moved")
    require(
      CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown) == keyCount,
      "keyboard activity")
    guard let window = AXUIElementCreateApplication(pid).read("AXFocusedWindow") else {
      print("STOP lost foreground window")
      exit(1)
    }
    require(CFEqual(frontWindow, window), "foreground window changed")
  }
}

@main struct Probe {
  @MainActor static func main() async throws {
    let args = CommandLine.arguments
    guard (3...4).contains(args.count), let pid = pid_t(args[1]), pid > 1,
      let app = NSRunningApplication(processIdentifier: pid)
    else {
      print("Probe PID native|electron|tauri|linear|textedit [click|text|clear|scroll]")
      exit(1)
    }
    let kind = args[2]
    let linear = kind == "linear"
    let action = args.count == 4 ? args[3] : "all"
    require(["all", "click", "text", "clear", "scroll"].contains(action), "invalid action")
    let names = [
      "textedit": "TextEdit", "native": "HiveNative", "electron": "Electron",
      "tauri": "hive-ax-tauri", "linear": "Linear",
    ]
    require(
      names[kind] != nil && app.executableURL?.lastPathComponent == names[kind], "wrong target")
    require(AXIsProcessTrusted() && CGPreflightScreenCaptureAccess(), "permission missing")
    let monitor = Guard(pid)
    let frontPID = monitor.pid
    let observer = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      if let activated = note.userInfo?[NSWorkspace.applicationUserInfoKey]
        as? NSRunningApplication, activated.processIdentifier != frontPID
      {
        print("STOP activation changed")
        exit(1)
      }
    }
    defer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    let ax = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(ax, 1)
    if linear { require(app.bundleIdentifier == "com.linear", "wrong bundle") }
    if linear || kind == "tauri" {
      AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
      try await Task.sleep(for: .milliseconds(400))
    }
    guard let windows = ax.read("AXWindows") as? [AXUIElement], windows.count == 1,
      let win = windows.first,
      (win.read("AXMinimized") as? Bool) == false
    else {
      print("STOP need one unminimized window")
      exit(1)
    }
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    let matches = content.windows.filter {
      $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.frame.height > 120
    }
    guard matches.count == 1, let window = matches.first else {
      print("STOP ambiguous capture")
      exit(1)
    }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    config.width = 480
    config.height = 320
    config.showsCursor = false
    let frame = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: config)
    print(kind, "capture", frame.width, frame.height, "frontPID", monitor.pid)
    func find(_ role: String, _ label: String? = nil) -> AXUIElement? {
      win.descendants().first { e in
        e.text("AXRole") == role
          && (label == nil
            || ["AXTitle", "AXDescription", "AXValue"].contains { e.text($0) == label })
      }
    }

    func test(
      _ name: String, refreshLogin: Bool = false, _ perform: () -> AXError, _ verify: () -> Bool
    ) async throws {
      monitor.check()
      require(!app.isTerminated && !app.isActive, "target not in background")
      let start = Date()
      let result = perform()
      for i in 0..<160 {
        try await Task.sleep(for: .milliseconds(15))
        monitor.check()
        if i % 20 == 0 {
          _ = try await SCScreenshotManager.captureImage(
            contentFilter: filter, configuration: config)
        }
        if i >= 30 && i % 10 == 0 && verify() { break }
        // Occluded Chromium can keep an old AX tree. Re-select the login field
        // once to refresh it. Never repeat a write or press a submit button.
        if refreshLogin && i == 50,
          let field = find("AXTextField")
        {
          monitor.check()
          require(field.press() == .success, "cannot refresh login field")
        }
      }
      let ok = verify() && result == .success
      monitor.check()
      print(
        name, Int(Date().timeIntervalSince(start) * 1000), "ms", ok ? "PASS" : "FAIL", "AX",
        result.rawValue, "foreground, frontWindow, mouse and key count unchanged")
      if !ok { exit(2) }
    }
    if kind == "textedit" {
      require(
        action == "scroll" && app.bundleIdentifier == "com.apple.TextEdit"
          && win.text("AXDocument").hasSuffix("/hive-scroll.txt"),
        "expected TextEdit scratch document")
    } else if !linear {
      require(find("AXCheckBox", "Probe click") != nil, "wrong fixture")
    }
    if linear && find("AXTextField") == nil {
      require(["all", "click"].contains(action), "expected Linear login screen")
    }
    if linear && find("AXTextField") != nil {
      require(action != "click", "form already open")
      require(find("AXButton", "Continue with email") != nil, "expected login form")
    } else if linear && ["click", "all"].contains(action) {
      guard let button = find("AXButton", "Continue with email"), find("AXTextField") == nil else {
        print("STOP expected login screen")
        exit(1)
      }
      try await test("email form", { button.press() }, { find("AXTextField") != nil })
    } else if !linear && ["click", "all"].contains(action) {
      guard let box = find("AXCheckBox", "Probe click") else {
        print("STOP fixture missing")
        exit(1)
      }
      let value = box.read("AXValue") as? Int
      try await test(
        "click", { box.press() },
        { value != nil && (box.read("AXValue") as? Int) == (value == 1 ? 0 : 1) })
    }
    if ["text", "clear", "all"].contains(action) {
      guard let field = find("AXTextField"), let original = field.read("AXValue") as? String else {
        print("STOP no text field")
        exit(1)
      }
      let sample = "hive-probe@example.invalid"
      func selectField() async throws {
        if ["tauri", "electron", "linear"].contains(kind) {
          monitor.check()
          require(field.press() == .success, "cannot select field")
          for _ in 0..<24 {
            try await Task.sleep(for: .milliseconds(16))
            monitor.check()
          }
        }
      }
      if action != "clear" {
        require(original.isEmpty, "field not empty")
        try await selectField()
        require((field.read("AXValue") as? String) == "", "field changed")
        try await test(
          "set text", refreshLogin: linear, { field.set(sample) },
          { find("AXTextField")?.text("AXValue") == sample })
      }
      if action != "text" {
        require(field.text("AXValue") == sample, "unexpected text")
        try await test(
          "clear", refreshLogin: linear, { field.set("") },
          { (find("AXTextField")?.read("AXValue") as? String) == "" })
      }
    }
    if !["all", "scroll"].contains(action) { exit(0) }
    if ["native", "textedit"].contains(kind),
      let bar = win.descendants().first(where: {
        $0.text("AXRole") == "AXScrollBar" && $0.text("AXOrientation") == "AXVerticalOrientation"
      })
    {
      let before = bar.read("AXValue") as? Double ?? 0
      try await test(
        "scroll",
        {
          AXUIElementSetAttributeValue(
            bar, "AXValue" as CFString, NSNumber(value: before > 0.5 ? 0.1 : 0.8))
        }, { (bar.read("AXValue") as? Double ?? before) != before })
    } else if !linear {
      // Chromium clamps offscreen AX bounds to the scroll container.
      guard let anchor = find("AXStaticText", "Probe row 40"), let before = anchor.y,
        let top = find("AXTextField")?.y,
        let row = find("AXStaticText", before - top < 135 ? "Probe row 0" : "Probe row 40")
      else {
        print("STOP missing scroll target")
        exit(1)
      }
      try await test(
        "scroll", { row.press("AXScrollToVisible") },
        {
          abs((find("AXStaticText", "Probe row 40")?.y ?? before) - before) > 10
        })
    } else {
      print("SKIP scroll")
      if action == "scroll" { exit(2) }
    }

  }
}
