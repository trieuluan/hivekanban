// Private line-delimited JSON over the parent process pipes. Never inject
// global events, activate an application, use the clipboard or persist frames.
import Cocoa
import Security
import ScreenCaptureKit

private var desktopPID: pid_t = 0

typealias Object = [String: Any]

func reply(_ value: Object) {
  guard var data = try? JSONSerialization.data(withJSONObject: value) else { exit(1) }
  data.append(10)
  FileHandle.standardOutput.write(data)
}

func check(_ allowed: Bool, _ error: String) {
  if !allowed {
    reply(["error": error])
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
  func text(_ key: String) -> String { read(key) as? String ?? "" }
  var role: String { text("AXRole") }
  var label: String {
    for key in ["AXTitle", "AXDescription", "AXPlaceholderValue"] {
      let value = text(key)
      if !value.isEmpty { return String(value.prefix(160)) }
    }
    return ""
  }
  var secure: Bool {
    text("AXSubrole") == "AXSecureTextField" || (read("AXProtectedContent") as? Bool == true)
  }
  func supports(_ name: String) -> Bool {
    var actions: CFArray?
    return AXUIElementCopyActionNames(self, &actions) == .success
      && (actions as? [String])?.contains(name) == true
  }
  func press(_ action: String = "AXPress") -> AXError {
    AXUIElementPerformAction(self, action as CFString)
  }
  var writable: Bool {
    var writable = DarwinBoolean(false)
    return ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role)
      && AXUIElementIsAttributeSettable(self, "AXValue" as CFString, &writable) == .success
      && writable.boolValue
  }
  var vertical: Bool { role == "AXScrollBar" && text("AXOrientation") == "AXVerticalOrientation" }
}

struct Target {
  let app: NSRunningApplication
  let windowID: CGWindowID
  var key: String {
    "\(app.processIdentifier)-\(windowID)-\(app.launchDate?.timeIntervalSince1970 ?? 0)"
  }
  // Bind remembered permissions to the live signed process, not its display name.
  var signer: String {
    let flags = SecCSFlags()
    var guest: SecCode?
    var code: SecStaticCode?
    var info: CFDictionary?
    var requirement: SecRequirement?
    guard let bundle = app.bundleIdentifier, !bundle.isEmpty,
      SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: app.processIdentifier] as CFDictionary, flags, &guest) == errSecSuccess,
      let guest,
      SecRequirementCreateWithString("anchor apple generic" as CFString, flags, &requirement) == errSecSuccess,
      SecCodeCheckValidity(guest, flags, requirement) == errSecSuccess,
      SecCodeCopyStaticCode(guest, flags, &code) == errSecSuccess, let code,
      SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
      let fields = info as? [String: Any],
      fields[kSecCodeInfoIdentifier as String] as? String == bundle,
      let team = fields[kSecCodeInfoTeamIdentifier as String] as? String
    else { return "" }
    return team
  }
  var summary: Object {
    [
      "key": key, "signer": signer, "name": app.localizedName ?? app.executableURL?.lastPathComponent ?? "App",
      "bundle": app.bundleIdentifier ?? "", "pid": app.processIdentifier,
    ]
  }
  // Check window identity without starting another ScreenCaptureKit session
  // for each owner preview frame.
  static func available() -> [Target] {
    guard
      let info = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { return [] }
    var windows = [pid_t: [CGWindowID]]()
    for item in info {
      guard let pid = item[kCGWindowOwnerPID as String] as? pid_t, pid > 1, pid != desktopPID,
        let id = item[kCGWindowNumber as String] as? CGWindowID,
        item[kCGWindowLayer as String] as? Int == 0,
        let bounds = item[kCGWindowBounds as String] as? [String: CGFloat],
        (bounds["Width"] ?? 0) > 100, (bounds["Height"] ?? 0) > 100
      else { continue }
      windows[pid, default: []].append(id)
    }
    return windows.compactMap { pid, ids in
      guard ids.count == 1, let id = ids.first,
        let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy != .prohibited,
        !app.isHidden, !app.isTerminated
      else { return nil }
      return Target(app: app, windowID: id)
    }.sorted { $0.app.localizedName ?? "" < $1.app.localizedName ?? "" }
  }

  @MainActor func captureWindow() async throws -> SCWindow? {
    let share = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    return share.windows.first {
      $0.windowID == windowID && $0.owningApplication?.processID == app.processIdentifier
    }
  }

  @MainActor func capture(_ window: SCWindow, limit: CGFloat) async throws -> Object {
    let config = SCStreamConfiguration()
    let scale = min(1, limit / max(window.frame.width, window.frame.height))
    config.width = max(1, Int(window.frame.width * scale))
    config.height = max(1, Int(window.frame.height * scale))
    config.showsCursor = false
    let frame = try await SCScreenshotManager.captureImage(
      contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
    guard
      let data = NSBitmapImageRep(cgImage: frame).representation(
        using: .jpeg, properties: [.compressionFactor: 0.72])
    else { return ["error": "Capture unavailable"] }
    return ["jpeg": data.base64EncodedString()]
  }
}

struct Ref {
  let node: AXUIElement
  let role: String
  let label: String
  let value: String
}

@MainActor final class Session {
  let target: Target
  let root: AXUIElement
  var previewWindow: SCWindow?
  var window: AXUIElement?
  var refs = [String: Ref]()

  init(_ target: Target) {
    self.target = target
    root = AXUIElementCreateApplication(target.app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.6)
  }

  var accessError: String {
    "macOS Accessibility unavailable for \(target.app.bundleIdentifier ?? "this app"). Check Accessibility settings or confirm the macOS prompt, then reopen the session."
  }

  func authorized(prompt: Bool) -> Bool {
    #if HIVE_AX_PER_TARGET
    if #available(macOS 27.3, *), let bundle = target.app.bundleIdentifier, !bundle.isEmpty {
      let options: [String: Any] = [
        kAXTrustedCheckOptionTargetBundleIdentifier as String: bundle,
        kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt,
      ]
      return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
    #endif
    return AXIsProcessTrusted()
  }

  func validate() -> AXUIElement {
    check(
      !target.app.isTerminated && !target.app.isHidden && !target.app.isActive
        && NSWorkspace.shared.frontmostApplication?.processIdentifier
          != target.app.processIdentifier,
      "Target must stay in background")
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(root, "AXWindows" as CFString, &value)
    check(result != .apiDisabled, accessError)
    guard result == .success, let windows = value as? [AXUIElement], windows.count == 1,
      let w = windows.first,
      w.read("AXMinimized") as? Bool == false, window.map({ CFEqual($0, w) }) ?? true
    else {
      reply(["error": "Window changed, minimized or ambiguous"])
      exit(1)
    }
    window = w
    return w
  }

  func snapshot(_ win: AXUIElement, matching: Ref? = nil) -> Object {
    refs.removeAll()
    var items = [Object]()
    var count = 0
    var matched = false
    func visit(_ node: AXUIElement, _ depth: Int) {
      guard count < 500, depth < 24, items.count < 220 else { return }
      count += 1
      var pid: pid_t = 0
      guard AXUIElementGetPid(node, &pid) == .success, pid == target.app.processIdentifier,
        !node.secure
      else { return }
      guard
        !["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"].contains(
          node.text("AXSubrole"))
      else { return }
      let role = node.role
      let label = node.label
      let value = String(node.text("AXValue").prefix(300))
      if let matching, CFEqual(node, matching.node), role == matching.role, label == matching.label,
        value == matching.value
      {
        matched = true
      }
      if matching == nil && !["AXWindow", "AXGroup", "AXUnknown", ""].contains(role) {
        let id = UUID().uuidString
        refs[id] = Ref(node: node, role: role, label: label, value: value)
        var actions = [String]()
        if node.supports("AXPress") { actions.append("press") }
        if node.writable { actions.append("set_text") }
        if node.vertical || node.supports("AXScrollToVisible") { actions.append("scroll") }
        var item: Object = ["role": role, "label": label, "value": value, "depth": depth]
        if node.vertical { item["vertical"] = true }
        if let raw = node.read("AXPosition"), CFGetTypeID(raw) == AXValueGetTypeID() {
          var point = CGPoint.zero
          if AXValueGetValue(raw as! AXValue, .cgPoint, &point) { item["y"] = point.y }
        }
        if let number = node.read("AXValue") as? NSNumber { item["value"] = number }
        if !actions.isEmpty {
          item["element"] = id
          item["actions"] = actions
        }
        items.append(item)
      }
      for child in (node.read("AXChildren") as? [AXUIElement] ?? []).prefix(500) {
        if matched || count >= 500 || items.count >= 220 { break }
        visit(child, depth + 1)
      }
    }
    visit(win, 0)
    check(matching == nil || matched, "Stale element. Open a new session and inspect state")
    return ["elements": items, "truncated": count >= 500 || items.count >= 220]
  }

  func handle(_ request: Object) async throws -> Object {
    check(AXIsProcessTrusted() && CGPreflightScreenCaptureAccess(), "Permission revoked")
    let action = request["action"] as? String ?? ""
    // Only owner-approved opens can trigger an asynchronous per-app prompt.
    if action == "open", !authorized(prompt: false), !authorized(prompt: true) {
      let deadline = ContinuousClock.now + .seconds(45)
      while ContinuousClock.now < deadline && !authorized(prompt: false) {
        try await Task.sleep(for: .milliseconds(250))
        var channel = pollfd(fd: STDIN_FILENO, events: 0, revents: 0)
        if poll(&channel, 1, 0) > 0 || target.app.isTerminated { exit(1) }
      }
    }
    check(authorized(prompt: false), accessError)
    if action == "open" {
      check(CGPreflightScreenCaptureAccess(), "Permission revoked")
      _ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
      try await Task.sleep(for: .milliseconds(400))
    }
    guard let current = Target.available().first(where: { $0.key == target.key }) else {
      return ["error": "Window unavailable"]
    }
    let win = validate()
    switch action {
    case "open": return ["ready": true]
    case "snapshot":
      // WebKit can expose only a scroll area while its accessibility tree warms up.
      var result = snapshot(win)
      if refs.count < 3 {
        try await Task.sleep(for: .milliseconds(500))
        result = snapshot(validate())
      }
      if refs.isEmpty {
        result["hint"] = "No accessible elements. Use screenshot for observation only. Do not attempt input."
      }
      return result
    case "watch", "screenshot":
      let watching = action == "watch"
      var source = watching ? previewWindow : nil
      if source == nil { source = try await current.captureWindow() }
      guard let source else { return ["error": "Window unavailable"] }
      if watching { previewWindow = source }
      let frame = try await current.capture(source, limit: watching ? 640 : 1280)
      _ = validate()
      return frame
    default: break
    }
    guard let key = request["element"] as? String, let ref = refs[key] else {
      return ["error": "Take a fresh snapshot"]
    }
    _ = snapshot(win, matching: ref)
    let node = ref.node
    check(
      !node.secure && (node.read("AXEnabled") as? Bool) != false, "Protected or disabled element")
    guard let front = NSWorkspace.shared.frontmostApplication,
      let original = AXUIElementCreateApplication(front.processIdentifier).read("AXFocusedWindow")
    else { return ["error": "Cannot verify foreground"] }
    let observer = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { note in
      if (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?
        .processIdentifier != front.processIdentifier
      {
        reply(["error": "Focus changed. Verify state before continuing"])
        exit(1)
      }
    }
    defer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    func guardFocus() {
      _ = validate()
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == front.processIdentifier,
        let now = AXUIElementCreateApplication(front.processIdentifier).read("AXFocusedWindow"),
        CFEqual(now, original)
      else {
        reply(["error": "Foreground changed. Verify state"])
        exit(1)
      }
    }
    guardFocus()
    let result: AXError
    switch action {
    case "press" where node.supports("AXPress"): result = node.press()
    case "scroll":
      switch request["direction"] as? String {
      case "visible" where node.supports("AXScrollToVisible"):
        result = node.press("AXScrollToVisible")
      case "up", "down":
        guard node.vertical, let before = node.read("AXValue") as? Double else {
          return ["error": "Select a vertical scrollbar"]
        }
        let offset = request["direction"] as? String == "up" ? -0.5 : 0.5
        result = AXUIElementSetAttributeValue(
          node, "AXValue" as CFString, NSNumber(value: min(1, max(0, before + offset))))
      default: return ["error": "Unsupported scroll"]
      }
    case "set_text":
      guard node.writable, let text = request["text"] as? String, text.utf8.count <= 4096 else {
        return ["error": "Invalid text target or length"]
      }
      if node.role == "AXTextField" && node.supports("AXPress") {
        check(node.press() == .success, "Cannot select field")
        try await Task.sleep(for: .milliseconds(400))
        guardFocus()
        check(
          !node.secure && node.label == ref.label
            && String(node.text("AXValue").prefix(300)) == ref.value, "Field changed")
      }
      result = AXUIElementSetAttributeValue(node, "AXValue" as CFString, text as CFString)
    default: return ["error": "Action unavailable"]
    }
    check(result == .success, "AX action uncertain. Inspect state before continuing")
    try await Task.sleep(for: .milliseconds(650))
    guardFocus()
    if action == "set_text", let text = request["text"] as? String {
      if (node.read("AXValue") as? String) != text && node.role == "AXTextField"
        && node.supports("AXPress") && !node.secure && node.label == ref.label
      {
        _ = node.press()
        try await Task.sleep(for: .milliseconds(500))
        guardFocus()
      }
      check((node.read("AXValue") as? String) == text, "Write unverified. Do not retry blindly")
      return ["verified": true]
    }
    return [
      "dispatched": true, "next": "Inspect a fresh snapshot or screenshot to verify the effect",
    ]
  }
}

@main struct ComputerUse {
  @MainActor static func main() async {
    do {
      // Initialize the WindowServer connection before creating any ScreenCaptureKit filters.
      _ = CGEvent(source: nil)?.location
      NSApplication.shared.finishLaunching()
      let args = connectLauncher()
      desktopPID = pid_t(args[0]) ?? 0
      let mode = args.dropFirst().first
      if mode == "--request-accessibility" || mode == "--permissions" {
        // AX schedules its prompt asynchronously. Keep this one-shot app alive
        // while the main run loop hands the request to macOS.
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true]
        if !AXIsProcessTrustedWithOptions(options as CFDictionary) {
          try await Task.sleep(for: .seconds(1))
        }
      }
      if (mode == "--request-capture" || mode == "--permissions") && !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
      }
      if mode == "--status" || mode == "--request-capture" || mode == "--request-accessibility" {
        reply(["accessibility": AXIsProcessTrusted(), "capture": CGPreflightScreenCaptureAccess()])
        return
      }
      if args.count == 1 || mode == "--permissions" {
        let capture = CGPreflightScreenCaptureAccess()
        let targets = capture ? Target.available().map { $0.summary } : []
        reply(["accessibility": AXIsProcessTrusted(), "capture": capture, "targets": targets])
        return
      }
      guard args.count == 2,
        let t = Target.available().first(where: { $0.key == args[1] })
      else {
        reply(["error": "Target unavailable"])
        return
      }
      let session = Session(t)
      for try await line in FileHandle.standardInput.bytes.lines {
        guard let msg = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object else {
          break
        }
        reply(try await session.handle(msg))
      }
    } catch { reply(["error": "macOS helper failed. Check permissions and window state"]) }
  }
}
