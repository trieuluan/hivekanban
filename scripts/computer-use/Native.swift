import Cocoa

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(
  contentRect: NSRect(x: 100, y: 150, width: 480, height: 340),
  styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "Hive AX Native"
let box = NSButton(checkboxWithTitle: "Probe click", target: nil, action: nil)
box.frame = NSRect(x: 16, y: 284, width: 150, height: 32)
let input = NSTextField(frame: NSRect(x: 180, y: 284, width: 250, height: 32))
let scroll = NSScrollView(frame: NSRect(x: 16, y: 24, width: 440, height: 240))
scroll.hasVerticalScroller = true
scroll.autohidesScrollers = false
scroll.scrollerStyle = .legacy
let content = NSTextView(frame: NSRect(x: 0, y: 0, width: 400, height: 1400))
content.string = (0..<80).map { "Probe row \($0)" }.joined(separator: "\n")
content.isEditable = false
scroll.documentView = content
for view in [box, input, scroll] as [NSView] {
  window.contentView?.addSubview(view)
}
window.orderBack(nil)
app.run()
