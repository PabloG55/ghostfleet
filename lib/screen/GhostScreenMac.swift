// lib/screen/GhostScreenMac.swift — the Mac half of a ghost's screen: the same JSON lines as the
// Windows half (lib/screen/GhostScreen.cs), answered with macOS's own parts.
//
// lib/ghost-screen.mjs builds it once into an app of its own ("Ghostfleet Screen.app", ad-hoc signed)
// and starts its binary with --serve. Nothing the ghost says rides the command line: every request is
// a JSON line on stdin, every answer one on stdout, each character above 0x7e escaped both ways.
//
// IT IS ITS OWN PROCESS TO macOS'S PRIVACY SWITCHES. A process is judged by the app "responsible" for
// it: a helper started by a ghost's tool inside a terminal is the terminal's, and would quietly use
// whatever the terminal was granted, while one started by the fleet's server is that server's node
// binary, whose grant goes with the next Homebrew update. So the first thing it does is start itself
// again in place (same pid, same pipes) disclaiming its parent, as browsers do for their helpers, and
// from then on Accessibility and Screen Recording are asked of Ghostfleet Screen and nothing else.
// --status says what this app has been granted, from inside that same identity.
//
// THE PERSON'S MOUSE AND KEYBOARD STAY THEIRS. In the background it reads a window through the
// Accessibility API (AXUIElement), sees it with ScreenCaptureKit (one window, even covered), and
// presses only through what the app's accessibility offers: AXPress, AXPick, AXConfirm, a field's
// AXValue or AXSelectedText, a row's AXSelected. None of those moves the cursor, posts a key, or
// brings a window to the front. Each press is read again after, as on Windows: `done` when something
// changed, `none` when it surely did nothing, `unclear` when it was taken and nothing readable moved.
// An Electron or Chromium app shows its insides to accessibility only when asked: AXManualAccessibility
// on its app element (Electron), or AXEnhancedUserInterface (Chromium, and given back on release).
//
// Only after the owner allows the person's mouse and keyboard (the same box as on Windows) does it
// post events, and then only with an event tap that hears their Esc, proved alive before each press.
//
// GHOSTFLEET_SCREEN_FAKE=<json> swaps the Accessibility API, the capture and every posted event for an
// app described in that file (test/fixtures/screen/mac-fake-app.json), so the suite can run this code
// on a runner nobody has granted anything to. GHOSTFLEET_SCREEN_FAKE_LOG names a file each action,
// posted event, cursor warp and activation is written to, which is how a check proves that a press in
// the background posted nothing at all.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

let VERSION = 2
let ENV = ProcessInfo.processInfo.environment
let MARK: Int64 = 0x67686f7374      // "ghost": an event of ours, with the person's mouse and keyboard
let PROBE: Int64 = 0x67686f7375     // the tap's own proof that it is alive, swallowed by the tap
let BUNDLE_NAME = "Ghostfleet Screen"

// ── json ───────────────────────────────────────────────────────────────────────────────────────
func asciiJSON(_ v: Any) -> String {
  guard let data = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "{}" }
  let s = String(decoding: data, as: UTF8.self)
  var out = ""
  out.reserveCapacity(s.utf16.count)
  for u in s.utf16 {
    if u > 0x7e { out += String(format: "\\u%04x", u) } else { out.unicodeScalars.append(Unicode.Scalar(UInt8(u))) }
  }
  return out
}
typealias Req = [String: Any]
func str(_ r: Req, _ k: String) -> String { (r[k] as? String) ?? "" }
func int(_ r: Req, _ k: String, _ d: Int) -> Int { (r[k] as? NSNumber)?.intValue ?? d }
func dbl(_ r: Req, _ k: String) -> Double? { (r[k] as? NSNumber)?.doubleValue }
func bool(_ r: Req, _ k: String) -> Bool { (r[k] as? NSNumber)?.boolValue ?? false }
func strings(_ r: Req, _ k: String) -> [String] { (r[k] as? [Any] ?? []).compactMap { $0 as? String } }
func clip(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n)) : s }
func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

struct Problem: Error {
  let code: String, text: String
  var extra: [String: Any] = [:]
}

// ── who this process is to macOS ───────────────────────────────────────────────────────────────
typealias RespFn = @convention(c) (pid_t) -> pid_t
typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
let SELF_HANDLE = dlopen(nil, RTLD_NOW)
func responsibleFor(_ pid: pid_t) -> pid_t {
  guard let s = dlsym(SELF_HANDLE, "responsibility_get_pid_responsible_for_pid") else { return -1 }
  return unsafeBitCast(s, to: RespFn.self)(pid)
}
func pathOf(_ pid: pid_t) -> String {
  var buf = [CChar](repeating: 0, count: 4096)
  let n = proc_pidpath(pid, &buf, UInt32(buf.count))
  return n > 0 ? String(cString: buf) : ""
}
// Started again in place, disclaiming whoever started it, so that macOS asks Ghostfleet Screen for
// its own grants. POSIX_SPAWN_SETEXEC keeps the pid and the pipes: the caller never sees a second
// process. Done once (the marker in the environment), and when it cannot be done it goes on as it
// is, and --status says whose grants it then has.
func disclaimSelf() {
  if ENV["GHOSTFLEET_SCREEN_DISCLAIMED"] != nil { return }
  let me = getpid()
  if responsibleFor(me) == me { return }
  guard let d = dlsym(SELF_HANDLE, "responsibility_spawnattrs_setdisclaim") else { return }
  setenv("GHOSTFLEET_SCREEN_DISCLAIMED", "1", 1)
  var attr: posix_spawnattr_t? = nil
  posix_spawnattr_init(&attr)
  posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETEXEC))
  _ = unsafeBitCast(d, to: DisclaimFn.self)(&attr, 1)
  let exe = pathOf(me)
  var argv: [UnsafeMutablePointer<CChar>?] = ([exe] + CommandLine.arguments.dropFirst()).map { strdup($0) } + [nil]
  var pid: pid_t = 0
  _ = posix_spawn(&pid, exe, nil, &attr, &argv, environ)
  // Only reached when the exec failed.
  posix_spawnattr_destroy(&attr)
}

// ── the layer: the Accessibility API, the capture and the events, or a stand-in for all three ───
typealias El = AnyObject
struct AppRef { let pid: pid_t; let name: String; let bundle: String }
struct Shot { let image: CGImage; let frame: CGRect }
enum Engine { case none, app, browser }   // whether an app draws with a browser engine, and whether it is a browser
protocol Layer: AnyObject {
  var fake: Bool { get }
  func trusted() -> Bool
  func recording() -> Bool
  func apps() -> [AppRef]
  func appName(_ pid: pid_t) -> String
  func appElement(_ pid: pid_t) -> El
  func systemElement() -> El
  func get(_ e: El, _ a: String) -> Any?
  func children(_ e: El, _ max: Int) -> [El]
  func settable(_ e: El, _ a: String) -> Bool
  func set(_ e: El, _ a: String, _ v: Any) -> Int32
  func actions(_ e: El) -> [String]
  func perform(_ e: El, _ action: String) -> Int32
  func hit(_ e: El, _ x: Double, _ y: Double) -> El?
  func pid(_ e: El) -> pid_t
  func windowId(_ e: El) -> UInt32
  func same(_ a: El, _ b: El) -> Bool
  func hash(_ e: El) -> Int
  func frontPid() -> pid_t
  func captureWindow(_ id: UInt32, _ frame: CGRect) throws -> Shot
  func captureScreen() throws -> Shot
  func cursor() -> CGPoint
  func postMouse(_ type: CGEventType, _ p: CGPoint, right: Bool, clicks: Int64)
  func postKey(_ code: CGKeyCode, down: Bool, flags: CGEventFlags, unicode: [UniChar]?)
  func postProbe()
  func warp(_ p: CGPoint)
  func tapStart() -> Bool
  func tapStop()
  func say(_ text: String, alert: Bool, show: Bool)
  func interactive() -> Bool
  func engine(_ pid: pid_t) -> Engine
  func above(_ id: UInt32) -> [CGRect]?      // the solid windows in front of it; nil when it is not on the screen
  func screens() -> [CGRect]
}

func rect(_ L: Layer, _ e: El) -> CGRect? {
  guard let p = L.get(e, "AXPosition") as? CGPoint, let s = L.get(e, "AXSize") as? CGSize else { return nil }
  return CGRect(origin: p, size: s)
}
func role(_ L: Layer, _ e: El) -> String { (L.get(e, "AXRole") as? String) ?? "" }
func sval(_ v: Any?) -> String {
  if let s = v as? String { return s }
  if let n = v as? Double { return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n) }
  if let b = v as? Bool { return b ? "1" : "0" }
  if let a = v as? NSAttributedString { return a.string }
  return ""
}

final class RealLayer: Layer {
  let fake = false
  let sys = AXUIElementCreateSystemWide()
  init() { AXUIElementSetMessagingTimeout(sys, 2.0) }
  func trusted() -> Bool { AXIsProcessTrusted() }
  func recording() -> Bool { CGPreflightScreenCaptureAccess() }
  func apps() -> [AppRef] {
    let me = getpid()
    return NSWorkspace.shared.runningApplications
      .filter { $0.processIdentifier != me && ($0.activationPolicy == .regular || $0.activationPolicy == .accessory) }
      .map { AppRef(pid: $0.processIdentifier, name: $0.localizedName ?? $0.executableURL?.lastPathComponent ?? "", bundle: $0.bundleIdentifier ?? "") }
  }
  func appName(_ pid: pid_t) -> String {
    let a = NSRunningApplication(processIdentifier: pid)
    return a?.localizedName ?? a?.executableURL?.lastPathComponent ?? (pathOf(pid) as NSString).lastPathComponent
  }
  func appElement(_ pid: pid_t) -> El { let a = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(a, 2.0); return a }
  func systemElement() -> El { sys }
  func conv(_ v: CFTypeRef) -> Any? {
    let t = CFGetTypeID(v)
    if t == CFStringGetTypeID() { return v as? String }
    if t == CFURLGetTypeID() { return (v as? NSURL)?.absoluteString }
    if t == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
    if t == CFNumberGetTypeID() { return (v as? NSNumber)?.doubleValue }
    if t == AXUIElementGetTypeID() { return v }
    if t == CFAttributedStringGetTypeID() { return (v as? NSAttributedString)?.string }
    if t == AXValueGetTypeID() {
      let av = v as! AXValue
      switch AXValueGetType(av) {
      case .cgPoint: var p = CGPoint.zero; return AXValueGetValue(av, .cgPoint, &p) ? p : nil
      case .cgSize: var s = CGSize.zero; return AXValueGetValue(av, .cgSize, &s) ? s : nil
      case .cfRange: var r = CFRange(); return AXValueGetValue(av, .cfRange, &r) ? NSRange(location: r.location, length: r.length) : nil
      default: return nil
      }
    }
    if t == CFArrayGetTypeID() { return (v as? [AnyObject] ?? []).compactMap { conv($0 as CFTypeRef) } }
    return nil
  }
  func get(_ e: El, _ a: String) -> Any? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e as! AXUIElement, a as CFString, &v) == .success, let v else { return nil }
    return conv(v)
  }
  func children(_ e: El, _ max: Int) -> [El] {
    var v: CFArray?
    guard AXUIElementCopyAttributeValues(e as! AXUIElement, kAXChildrenAttribute as CFString, 0, max, &v) == .success, let v else { return [] }
    return (v as [AnyObject]).filter { CFGetTypeID($0) == AXUIElementGetTypeID() }
  }
  func settable(_ e: El, _ a: String) -> Bool {
    var s: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(e as! AXUIElement, a as CFString, &s) == .success && s.boolValue
  }
  func set(_ e: El, _ a: String, _ v: Any) -> Int32 {
    let cf: CFTypeRef
    if let b = v as? Bool { cf = b ? kCFBooleanTrue : kCFBooleanFalse }
    else if let s = v as? String { cf = s as CFString }
    else if var p = v as? CGPoint { cf = AXValueCreate(.cgPoint, &p)! }
    else if let r = v as? NSRange { var c = CFRange(location: r.location, length: r.length); cf = AXValueCreate(.cfRange, &c)! }
    else { return AXError.illegalArgument.rawValue }
    return AXUIElementSetAttributeValue(e as! AXUIElement, a as CFString, cf).rawValue
  }
  func actions(_ e: El) -> [String] {
    var v: CFArray?
    guard AXUIElementCopyActionNames(e as! AXUIElement, &v) == .success, let v else { return [] }
    return (v as? [String]) ?? []
  }
  func perform(_ e: El, _ action: String) -> Int32 { AXUIElementPerformAction(e as! AXUIElement, action as CFString).rawValue }
  func hit(_ e: El, _ x: Double, _ y: Double) -> El? {
    var out: AXUIElement?
    return AXUIElementCopyElementAtPosition(e as! AXUIElement, Float(x), Float(y), &out) == .success ? out : nil
  }
  func pid(_ e: El) -> pid_t { var p: pid_t = 0; AXUIElementGetPid(e as! AXUIElement, &p); return p }
  func windowId(_ e: El) -> UInt32 { var id: CGWindowID = 0; return _AXUIElementGetWindow(e as! AXUIElement, &id) == .success ? id : 0 }
  func same(_ a: El, _ b: El) -> Bool { CFEqual(a, b) }
  func hash(_ e: El) -> Int { Int(bitPattern: UInt(CFHash(e))) }
  func frontPid() -> pid_t {
    if let a = get(sys, "AXFocusedApplication") { return pid(a as El) }
    return NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
  }
  func shareable() throws -> SCShareableContent {
    let sem = DispatchSemaphore(value: 0)
    var got: SCShareableContent?, err: Error?
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { c, e in got = c; err = e; sem.signal() }
    if sem.wait(timeout: .now() + 10) == .timedOut { throw Problem(code: "no-picture", text: "macOS did not say which windows can be seen") }
    guard let got else { throw Problem(code: "no-picture", text: "macOS would not list the windows to see: \(err?.localizedDescription ?? "no answer")") }
    return got
  }
  func shoot(_ f: SCContentFilter, _ size: CGSize) throws -> CGImage {
    let c = SCStreamConfiguration()
    let s = CGFloat(f.pointPixelScale)
    c.width = max(1, Int((size.width * s).rounded())); c.height = max(1, Int((size.height * s).rounded()))
    c.showsCursor = false
    if #available(macOS 14.2, *) { c.ignoreShadowsSingleWindow = true }
    let sem = DispatchSemaphore(value: 0)
    var img: CGImage?, err: Error?
    SCScreenshotManager.captureImage(contentFilter: f, configuration: c) { i, e in img = i; err = e; sem.signal() }
    if sem.wait(timeout: .now() + 10) == .timedOut { throw Problem(code: "no-picture", text: "the picture did not come in time") }
    guard let img else { throw Problem(code: "no-picture", text: "that window would not give a picture: \(err?.localizedDescription ?? "no answer")") }
    return img
  }
  func captureWindow(_ id: UInt32, _ frame: CGRect) throws -> Shot {
    let content = try shareable()
    guard let w = content.windows.first(where: { $0.windowID == id }) else { throw Problem(code: "no-window", text: "that window cannot be seen now") }
    let f = SCContentFilter(desktopIndependentWindow: w)
    return Shot(image: try shoot(f, f.contentRect.size), frame: CGRect(origin: frame.origin, size: f.contentRect.size))
  }
  func captureScreen() throws -> Shot {
    let content = try shareable()
    let main = CGMainDisplayID()
    guard let d = content.displays.first(where: { $0.displayID == main }) ?? content.displays.first else { throw Problem(code: "no-picture", text: "there is no screen to see") }
    // Without its own banner: what the person sees, minus what this helper put there.
    let mine = content.applications.filter { $0.processID == getpid() }
    let f = SCContentFilter(display: d, excludingApplications: mine, exceptingWindows: [])
    return Shot(image: try shoot(f, d.frame.size), frame: CGDisplayBounds(d.displayID))
  }
  func cursor() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
  let src = CGEventSource(stateID: .privateState)
  func postMouse(_ type: CGEventType, _ p: CGPoint, right: Bool, clicks: Int64) {
    guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: right ? .right : .left) else { return }
    e.setIntegerValueField(.mouseEventClickState, value: clicks)
    e.setIntegerValueField(.eventSourceUserData, value: MARK)
    e.post(tap: .cghidEventTap)
  }
  func postKey(_ code: CGKeyCode, down: Bool, flags: CGEventFlags, unicode: [UniChar]?) {
    guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { return }
    e.flags = flags
    if var u = unicode { e.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u) }
    e.setIntegerValueField(.eventSourceUserData, value: MARK)
    e.post(tap: .cghidEventTap)
  }
  // A move to where the cursor already is and the release of a key no keyboard has, marked so the tap
  // counts them and swallows them: nothing moves and no app hears either.
  func postProbe() {
    let at = cursor()
    if let m = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left) {
      m.setIntegerValueField(.eventSourceUserData, value: PROBE); m.post(tap: .cghidEventTap)
    }
    if let k = CGEvent(keyboardEventSource: src, virtualKey: 0x7F, keyDown: false) {
      k.setIntegerValueField(.eventSourceUserData, value: PROBE); k.post(tap: .cghidEventTap)
    }
  }
  func warp(_ p: CGPoint) { CGWarpMouseCursorPosition(p); CGAssociateMouseAndMouseCursorPosition(1) }
  func tapStart() -> Bool { Tap.start() }
  func tapStop() { Tap.stop() }
  func say(_ text: String, alert: Bool, show: Bool) { Banner.say(text, alert: alert, show: show) }
  func interactive() -> Bool {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    return (d["kCGSSessionOnConsoleKey"] as? Bool) ?? false
  }
  // AN APP THAT CARRIES A BROWSER ENGINE, told by what is in its bundle and not by a list of names:
  // Chromium's renderer is a helper app of its own, "<Product> Helper (Renderer).app", in the
  // Frameworks folder of an Electron app and in Helpers inside the framework of a browser.
  var engines: [pid_t: Engine] = [:]
  func engine(_ pid: pid_t) -> Engine {
    if let e = engines[pid] { return e }
    let fm = FileManager.default
    func renderer(_ d: URL) -> Bool { ((try? fm.contentsOfDirectory(atPath: d.path)) ?? []).contains { $0.hasSuffix("Helper (Renderer).app") } }
    var kind = Engine.none
    if let b = NSRunningApplication(processIdentifier: pid)?.bundleURL {
      let fw = b.appendingPathComponent("Contents/Frameworks")
      if renderer(fw) { kind = .app }
      else if ((try? fm.contentsOfDirectory(atPath: fw.path)) ?? []).contains(where: {
        $0.hasSuffix(".framework") && renderer(fw.appendingPathComponent($0).appendingPathComponent("Versions/Current/Helpers"))
      }) { kind = .browser }
    }
    engines[pid] = kind
    return kind
  }
  // Only where windows are and in what order: macOS gives those without the Screen Recording switch.
  // One that is see-through is not counted, nor the menu bar, the Dock and what sits above them.
  func above(_ id: UInt32) -> [CGRect]? {
    var out: [CGRect] = []
    for w in (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? [] {
      if (w[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id { return out }
      let layer = (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0, alpha = (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
      if layer >= 0, layer < 20, alpha >= 1, let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) { out.append(r) }
    }
    return nil
  }
  func screens() -> [CGRect] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16), n: UInt32 = 0
    guard CGGetActiveDisplayList(16, &ids, &n) == .success else { return [] }
    return ids.prefix(Int(n)).map { CGDisplayBounds($0) }
  }
}
@_silgen_name("_AXUIElementGetWindow") func _AXUIElementGetWindow(_ e: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError

// ── the stand-in: an app described in a file, for a runner with no grants ────────────────────────
final class FNode {
  var id = "", role = "", subrole = "", title = "", desc = "", help = "", placeholder = "", ident = ""
  var value: Any? = nil
  var enabled = true, minimized = false, web = false
  var frame = CGRect.zero
  var children: [FNode] = []
  weak var parent: FNode?
  var actions: [String] = []
  var settableAttrs = Set<String>()
  var ignores = Set<String>()
  var selected: Bool? = nil
  var disclosing: Bool? = nil
  var sel = NSRange(location: 0, length: 0)
  var on: [String: [[String: Any]]] = [:]
  var pid: pid_t = 0
  var windowId: UInt32 = 0
  var attrs: [String: Any] = [:]
  var under: [CGRect] = []       // a window: what is in front of it
  var app: FApp? = nil
}
final class FApp {
  var pid: pid_t = 0, name = "", bundle = ""
  var needs = ""                 // the attribute its web content waits for: AXManualAccessibility or AXEnhancedUserInterface
  var missing = false            // while it waits there is no web area at all (Chrome, Brave), not an empty one
  var engine = Engine.none
  var flags: [String: Bool] = [:]
  var seen = Set<UInt32>()       // windows whose page has been on the screen since the switch came on
  var late: [(UInt32, () -> Void)] = []   // what a covered page did and has not said yet
  var windows: [FNode] = []
  var focused: String = ""
  let node = FNode()
}
final class FakeLayer: Layer {
  let fake = true
  var apps_: [FApp] = []
  var grants = (ax: true, rec: true)
  var front: pid_t = 0
  var cur = CGPoint.zero
  var byId: [String: FNode] = [:]
  var logPath: String?
  var tapOn = false
  var banner = ""
  var bannerShown = false
  init(path: String) {
    logPath = ENV["GHOSTFLEET_SCREEN_FAKE_LOG"]
    guard let d = FileManager.default.contents(atPath: path), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return }
    if let g = j["grants"] as? [String: Any] { grants = ((g["accessibility"] as? Bool) ?? true, (g["recording"] as? Bool) ?? true) }
    front = pid_t((j["front"] as? NSNumber)?.intValue ?? 0)
    if let c = j["cursor"] as? [NSNumber], c.count == 2 { cur = CGPoint(x: c[0].doubleValue, y: c[1].doubleValue) }
    for a in j["apps"] as? [[String: Any]] ?? [] {
      let app = FApp()
      app.pid = pid_t((a["pid"] as? NSNumber)?.intValue ?? 0); app.name = (a["name"] as? String) ?? ""; app.bundle = (a["bundle"] as? String) ?? ""
      app.needs = (a["needs"] as? String) ?? ""; app.focused = (a["focused"] as? String) ?? ""
      app.missing = (a["missing"] as? Bool) ?? false; app.engine = (a["engine"] as? String) == "browser" || app.missing ? .browser : app.needs.isEmpty ? .none : .app
      app.node.role = "AXApplication"; app.node.title = app.name; app.node.pid = app.pid; app.node.app = app
      app.node.settableAttrs = ["AXManualAccessibility", "AXEnhancedUserInterface", "AXFrontmost"]
      if app.needs == "AXEnhancedUserInterface" { app.node.settableAttrs.remove("AXManualAccessibility") }
      for w in a["windows"] as? [[String: Any]] ?? [] { addWindow(w, app) }
      apps_.append(app)
    }
  }
  func rects(_ v: Any?) -> [CGRect] {
    (v as? [[NSNumber]] ?? []).filter { $0.count == 4 }.map { CGRect(x: $0[0].doubleValue, y: $0[1].doubleValue, width: $0[2].doubleValue, height: $0[3].doubleValue) }
  }
  // What happens on the Mac while the ghost works: a browser opens a window (and may take the front
  // with it), or other windows come to cover one.
  func simulate(_ r: Req) {
    if str(r, "kind") == "window", let app = apps_.first(where: { $0.pid == pid_t(int(r, "pid", 0)) }), let w = r["window"] as? [String: Any] {
      addWindow(w, app)
      if bool(r, "front") { front = app.pid }
    }
    if str(r, "kind") == "cover", let n = apps_.flatMap({ $0.windows }).first(where: { Int($0.windowId) == int(r, "handle", 0) }) { n.under = rects(r["under"]); catchUp(n) }
  }
  func addWindow(_ w: [String: Any], _ app: FApp) {
    let n = build(w, app: app, parent: app.node, wid: UInt32((w["id"] as? NSNumber)?.intValue ?? 0))
    n.role = "AXWindow"; n.minimized = (w["minimized"] as? Bool) ?? false
    n.settableAttrs.formUnion(["AXMinimized", "AXMain", "AXPosition"]); n.actions.append("AXRaise")
    n.under = rects(w["under"])
    app.windows.append(n)
  }
  func build(_ j: [String: Any], app: FApp, parent: FNode?, wid: UInt32) -> FNode {
    let n = FNode()
    n.id = (j["id"] as? String) ?? UUID().uuidString
    n.role = (j["role"] as? String) ?? "AXGroup"; n.subrole = (j["subrole"] as? String) ?? ""
    n.title = (j["title"] as? String) ?? ""; n.desc = (j["description"] as? String) ?? ""; n.help = (j["help"] as? String) ?? ""
    n.placeholder = (j["placeholder"] as? String) ?? ""; n.ident = (j["identifier"] as? String) ?? ""
    if let u = j["url"] as? String { n.attrs["AXURL"] = u }
    n.value = j["value"]; n.enabled = (j["enabled"] as? Bool) ?? true; n.web = n.role == "AXWebArea"
    if let f = j["frame"] as? [NSNumber], f.count == 4 { n.frame = CGRect(x: f[0].doubleValue, y: f[1].doubleValue, width: f[2].doubleValue, height: f[3].doubleValue) }
    n.actions = (j["actions"] as? [String]) ?? []
    n.settableAttrs = Set((j["settable"] as? [String]) ?? [])
    n.ignores = Set((j["ignores"] as? [String]) ?? [])
    n.selected = j["selected"] as? Bool; n.disclosing = j["disclosing"] as? Bool
    if let s = n.value as? String { n.sel = NSRange(location: (s as NSString).length, length: 0) }
    n.on = (j["on"] as? [String: [[String: Any]]]) ?? [:]
    n.pid = app.pid; n.windowId = wid; n.parent = parent; n.app = app
    byId[n.id] = n
    for c in j["children"] as? [[String: Any]] ?? [] { n.children.append(build(c, app: app, parent: n, wid: wid)) }
    return n
  }
  func log(_ d: [String: Any]) {
    guard let p = logPath else { return }
    let line = asciiJSON(d) + "\n"
    if let h = FileHandle(forWritingAtPath: p) { h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile() }
    else { FileManager.default.createFile(atPath: p, contents: Data(line.utf8)) }
  }
  func trusted() -> Bool { grants.ax }
  func recording() -> Bool { grants.rec }
  func apps() -> [AppRef] { apps_.map { AppRef(pid: $0.pid, name: $0.name, bundle: $0.bundle) } }
  func appName(_ pid: pid_t) -> String { apps_.first { $0.pid == pid }?.name ?? "" }
  func appElement(_ pid: pid_t) -> El { apps_.first { $0.pid == pid }?.node ?? FNode() }
  let sysNode = FNode()
  func systemElement() -> El { sysNode }
  // A BROWSER'S COVERED PAGE, as Chrome 159 was measured: a page that has not been on the screen since
  // the switch came on is not there at all; one that has stays, and takes presses and text, and says
  // nothing of what they did until some of its window shows again.
  func dark(_ n: FNode) -> Bool {
    guard let a = n.app, a.missing, let w = a.windows.first(where: { $0.windowId == n.windowId }), n !== w else { return false }
    return coverOf(w.windowId, w.frame).covered
  }
  func hidden(_ n: FNode) -> Bool {
    guard let a = n.app, n.web, !a.needs.isEmpty else { return false }
    if a.flags[a.needs] != true { a.seen.removeAll(); return true }
    if a.missing && !a.seen.contains(n.windowId) { if dark(n) { return true }; a.seen.insert(n.windowId) }
    return false
  }
  func catchUp(_ w: FNode) {
    guard let app = w.app, !coverOf(w.windowId, w.frame).covered else { return }
    let l = app.late.filter { $0.0 == w.windowId }
    app.late.removeAll { $0.0 == w.windowId }
    for x in l { x.1() }
  }
  func above(_ id: UInt32) -> [CGRect]? { apps_.flatMap { $0.windows }.first { $0.windowId == id && !$0.minimized }?.under }
  func screens() -> [CGRect] { [CGRect(x: 0, y: 0, width: 1440, height: 900)] }
  func kids(_ n: FNode) -> [FNode] {
    if n.role == "AXApplication" { return n.app?.windows ?? [] }
    if hidden(n) { return [] }
    return n.children.filter { !(hidden($0) && $0.app?.missing == true) }
  }
  func get(_ e: El, _ a: String) -> Any? {
    let n = e as! FNode
    if n === sysNode {
      if a == "AXFocusedApplication" { return apps_.first { $0.pid == front }?.node }
      if a == "AXFocusedUIElement" { return apps_.first { $0.pid == front }.flatMap { byId[$0.focused] } }
      return nil
    }
    switch a {
    case "AXRole": return n.role
    case "AXSubrole": return n.subrole.isEmpty ? nil : n.subrole
    case "AXTitle": return n.title.isEmpty ? nil : n.title
    case "AXDescription": return n.desc.isEmpty ? nil : n.desc
    case "AXHelp": return n.help.isEmpty ? nil : n.help
    case "AXPlaceholderValue": return n.placeholder.isEmpty ? nil : n.placeholder
    case "AXIdentifier": return n.ident.isEmpty ? nil : n.ident
    case "AXValue": return n.value
    case "AXEnabled": return n.enabled
    case "AXMinimized": return n.role == "AXWindow" ? n.minimized : nil
    case "AXSelected": return n.selected
    case "AXDisclosing": return n.disclosing
    case "AXPosition": return n.frame == .zero ? nil : n.frame.origin
    case "AXSize": return n.frame == .zero ? nil : n.frame.size
    case "AXNumberOfCharacters": return (n.value as? String).map { Double(($0 as NSString).length) }
    case "AXSelectedTextRange": return n.value is String ? n.sel : nil
    case "AXChildren": return kids(n)
    case "AXWindows": return n.role == "AXApplication" ? n.app?.windows : nil
    case "AXWindow": var c: FNode? = n; while let x = c, x.role != "AXWindow" { c = x.parent }; return c
    case "AXParent": return n.parent
    case "AXFocusedUIElement": return n.role == "AXApplication" ? n.app.flatMap { byId[$0.focused] } : nil
    case "AXFocusedWindow", "AXMainWindow": return n.role == "AXApplication" ? n.app?.windows.first { !$0.minimized } : nil
    case "AXFrontmost": return n.role == "AXApplication" ? n.pid == front : nil
    case "AXManualAccessibility", "AXEnhancedUserInterface": return n.role == "AXApplication" ? n.app?.flags[a] : nil
    default: return n.attrs[a]
    }
  }
  func children(_ e: El, _ max: Int) -> [El] { Array(kids(e as! FNode).prefix(max)) }
  func settable(_ e: El, _ a: String) -> Bool { (e as! FNode).settableAttrs.contains(a) }
  func templ(_ s: String) -> String {
    var out = s
    while let r = out.range(of: "\\{\\{[^}]+\\}\\}", options: .regularExpression) {
      let key = String(out[r].dropFirst(2).dropLast(2))
      out.replaceSubrange(r, with: sval(byId[key]?.value))
    }
    return out
  }
  func react(_ n: FNode, _ key: String) {
    let ops = n.on[key] ?? []
    // Every {{id}} is read before any op runs: "You: {{prompt}}" is what the field held when pressed.
    let filled: [[String: Any]] = ops.map { op in
      var o = op
      if let v = op["value"] as? String { o["value"] = templ(v) }
      if var nd = op["node"] as? [String: Any] { for k in ["value", "title", "description"] { if let v = nd[k] as? String { nd[k] = templ(v) } }; o["node"] = nd }
      return o
    }
    for op in filled {
      switch (op["op"] as? String) ?? "" {
      case "set":
        guard let t = byId[(op["id"] as? String) ?? ""] else { continue }
        let attr = (op["attr"] as? String) ?? "AXValue"
        if attr == "AXValue" { t.value = op["value"]; if let s = t.value as? String { t.sel = NSRange(location: (s as NSString).length, length: 0) } }
        else if attr == "AXSelected" { t.selected = op["value"] as? Bool } else { t.attrs[attr] = op["value"] }
      case "add":
        guard let p = byId[(op["parent"] as? String) ?? ""], let nd = op["node"] as? [String: Any], let app = p.app else { continue }
        p.children.append(build(nd, app: app, parent: p, wid: p.windowId))
      case "remove":
        guard let t = byId[(op["id"] as? String) ?? ""], let p = t.parent else { continue }
        p.children.removeAll { $0 === t }
      case "front":
        front = pid_t((op["pid"] as? NSNumber)?.intValue ?? 0)
      case "focus":
        if let t = byId[(op["id"] as? String) ?? ""] { t.app?.focused = t.id }
      default: break
      }
    }
  }
  func set(_ e: El, _ a: String, _ v: Any) -> Int32 {
    let n = e as! FNode
    // Text is logged by its length only, so a check can say a password never reached the log either.
    log(["ev": "set", "node": n.id.isEmpty ? n.role : n.id, "attr": a] + (a == "AXValue" || a == "AXSelectedText" ? ["length": ((v as? String) ?? "").count] : [:])
        + ((v as? Bool).map { ["value": $0] } ?? [:]))
    guard n.settableAttrs.contains(a) else { return AXError.attributeUnsupported.rawValue }
    if n.ignores.contains(a) { return 0 }
    if dark(n) {
      log(["ev": "page", "node": n.id, "attr": a] + (a == "AXValue" ? ["length": ((v as? String) ?? "").count] : [:]))
      n.app?.late.append((n.windowId, { self.take(n, a, v) }))
      return 0
    }
    return take(n, a, v)
  }
  @discardableResult func take(_ n: FNode, _ a: String, _ v: Any) -> Int32 {
    switch a {
    case "AXPosition":
      guard let p = v as? CGPoint else { return AXError.illegalArgument.rawValue }
      n.frame.origin = p
      catchUp(n)
    // Chrome and Brave take the switch and answer kAXErrorNotImplemented all the same (measured), so
    // the stand-in for a browser does too: whether it was taken is read back, never the answer.
    case "AXManualAccessibility", "AXEnhancedUserInterface":
      n.app?.flags[a] = (v as? Bool) ?? false
      if n.app?.missing == true { return AXError.notImplemented.rawValue }
    case "AXFrontmost": if (v as? Bool) == true { front = n.pid; log(["ev": "activate", "pid": Int(n.pid)]) }
    case "AXMinimized": n.minimized = (v as? Bool) ?? false
    case "AXValue": n.value = v; if let s = v as? String { n.sel = NSRange(location: (s as NSString).length, length: 0) }
    case "AXSelectedTextRange": if let r = v as? NSRange { n.sel = r }
    case "AXSelectedText":
      let old = (sval(n.value)) as NSString
      let r = NSRange(location: min(n.sel.location, old.length), length: min(n.sel.length, max(0, old.length - n.sel.location)))
      let ins = (v as? String) ?? ""
      n.value = old.replacingCharacters(in: r, with: ins)
      n.sel = NSRange(location: r.location + (ins as NSString).length, length: 0)
    case "AXSelected": n.selected = (v as? Bool) ?? false
    case "AXDisclosing": n.disclosing = (v as? Bool) ?? false
    case "AXFocused": if (v as? Bool) == true { n.app?.focused = n.id }
    default: n.attrs[a] = v
    }
    react(n, a)
    return 0
  }
  func actions(_ e: El) -> [String] { (e as! FNode).actions }
  func perform(_ e: El, _ action: String) -> Int32 {
    let n = e as! FNode
    log(["ev": "perform", "node": n.id, "action": action])
    guard n.actions.contains(action) else { return AXError.actionUnsupported.rawValue }
    if action == "AXRaise" { return 0 }
    if dark(n) { log(["ev": "page", "node": n.id, "action": action]); n.app?.late.append((n.windowId, { self.react(n, action) })); return 0 }
    if n.role == "AXCheckBox" && action == "AXPress" && !n.ignores.contains(action) { n.value = Double(sval(n.value) == "1" ? 0 : 1) }
    react(n, action)
    return 0
  }
  func hit(_ e: El, _ x: Double, _ y: Double) -> El? {
    let n = e as! FNode
    let pt = CGPoint(x: x, y: y)
    let wins: [FNode]
    if n === sysNode { wins = (apps_.first { $0.pid == front }?.windows ?? []) + apps_.filter { $0.pid != front }.flatMap { $0.windows } }
    else if n.role == "AXApplication" { wins = n.app?.windows ?? [] } else { wins = [n] }
    for w in wins where !w.minimized && w.frame.contains(pt) {
      var cur = w
      while let c = kids(cur).filter({ $0.frame.contains(pt) }).min(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) { cur = c }
      return cur
    }
    return nil
  }
  func pid(_ e: El) -> pid_t { (e as! FNode).pid }
  func windowId(_ e: El) -> UInt32 { (e as! FNode).windowId }
  func same(_ a: El, _ b: El) -> Bool { a === b }
  func hash(_ e: El) -> Int { ObjectIdentifier(e).hashValue }
  func frontPid() -> pid_t { front }
  func solid(_ w: Int, _ h: Int) -> CGImage {
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(CGColor(red: 0.9, green: 0.92, blue: 0.95, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    return ctx.makeImage()!
  }
  func captureWindow(_ id: UInt32, _ frame: CGRect) throws -> Shot {
    log(["ev": "capture", "window": Int(id)])
    return Shot(image: solid(max(1, Int(frame.width) * 2), max(1, Int(frame.height) * 2)), frame: frame)
  }
  func captureScreen() throws -> Shot { log(["ev": "capture", "window": 0]); return Shot(image: solid(2880, 1800), frame: CGRect(x: 0, y: 0, width: 1440, height: 900)) }
  func cursor() -> CGPoint { cur }
  func postMouse(_ type: CGEventType, _ p: CGPoint, right: Bool, clicks: Int64) {
    log(["ev": "post", "kind": type == .mouseMoved ? "move" : type == .leftMouseDown || type == .rightMouseDown ? "down" : "up", "x": Double(p.x), "y": Double(p.y), "right": right, "clicks": Int(clicks)])
    cur = p
    W.seen(key: false, ours: true, keycode: 0, down: false, at: p)
  }
  func postKey(_ code: CGKeyCode, down: Bool, flags: CGEventFlags, unicode: [UniChar]?) {
    log(["ev": "post", "kind": down ? "keydown" : "keyup", "code": Int(code), "flags": Int(flags.rawValue), "chars": unicode.map { String(utf16CodeUnits: $0, count: $0.count) } ?? ""])
    W.seen(key: true, ours: true, keycode: Int(code), down: down, at: cur)
  }
  // A probe is an event posted like any other, so it is written down like one.
  func postProbe() { log(["ev": "post", "kind": "probe"]); if tapOn { W.probeSeen(key: false); W.probeSeen(key: true) } }
  func warp(_ p: CGPoint) { log(["ev": "warp", "x": Double(p.x), "y": Double(p.y)]); cur = p }
  func tapStart() -> Bool { tapOn = ENV["GHOSTFLEET_SCREEN_FAKE_NOTAP"] == nil; return tapOn }
  func tapStop() { tapOn = false }
  func say(_ text: String, alert: Bool, show: Bool) { banner = show ? text : ""; bannerShown = show }
  func interactive() -> Bool { true }
  func engine(_ pid: pid_t) -> Engine { apps_.first { $0.pid == pid }?.engine ?? .none }
}
func + (a: [String: Any], b: [String: Any]) -> [String: Any] { a.merging(b) { _, x in x } }

// ── the person's hands: what the tap hears ───────────────────────────────────────────────────────
final class Watch {
  let lock = NSLock()
  var mode = ""             // "", background, foreground, stopped
  var paused = false, pausedBy = ""
  var physical: Int64 = 0, oursMouse: Int64 = 0, oursKey: Int64 = 0, probeMouse: Int64 = 0, probeKey: Int64 = 0, fought: Int64 = 0
  var lastKeyMs: Int64 = 0
  var last = CGPoint.zero
  var alerted = false
  var installed = false
  func begin(_ m: String) { lock.lock(); paused = false; pausedBy = ""; alerted = false; mode = m; lock.unlock() }
  func probeSeen(key: Bool) { lock.lock(); if key { probeKey += 1 } else { probeMouse += 1 }; lock.unlock() }
  // Nothing here may be slow: it runs inside every mouse move and key on the machine.
  func seen(key: Bool, ours: Bool, keycode: Int, down: Bool, at: CGPoint) {
    lock.lock()
    if ours { if key { oursKey += 1 } else { oursMouse += 1 }; lock.unlock(); return }
    physical += 1
    if key { lastKeyMs = nowMs() } else { last = at }
    guard mode == "foreground", !paused else { lock.unlock(); return }
    if key {
      // ONE Esc of the person's stops it, at once and for everything. The Esc itself still reaches
      // their app, as it would have without the ghost.
      if keycode == 53 && down {
        pausedBy = "escape"; paused = true; mode = "stopped"
        lock.unlock()
        L.say(Words.stopped(), alert: false, show: true)
        return
      }
      lock.unlock(); return
    }
    // A move of the person's mouse does not stop the ghost: it is counted, the cursor goes back where
    // they took it after the press, and the banner turns to an alert so they see what is happening.
    fought += 1
    let first = !alerted
    alerted = true
    lock.unlock()
    if first { L.say(Words.alert(Helper.ghost), alert: true, show: true) }
  }
}
let W = Watch()

enum Tap {
  static var port: CFMachPort?
  static let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let p = Tap.port { CGEvent.tapEnable(tap: p, enable: true) }
      return Unmanaged.passUnretained(event)
    }
    let mark = event.getIntegerValueField(.eventSourceUserData)
    let key = type == .keyDown || type == .keyUp || type == .flagsChanged
    if mark == PROBE { W.probeSeen(key: key); return nil }
    W.seen(key: key, ours: mark == MARK, keycode: Int(event.getIntegerValueField(.keyboardEventKeycode)), down: type == .keyDown, at: event.location)
    return Unmanaged.passUnretained(event)
  }
  // An active tap at the session: it needs Accessibility only (a listen-only one would need Input
  // Monitoring, a third switch), and it passes every event on untouched except its own probes.
  static func start() -> Bool {
    if let p = port { CGEvent.tapEnable(tap: p, enable: true); return CGEvent.tapIsEnabled(tap: p) }
    let types: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDragged, .rightMouseDragged, .leftMouseDown, .rightMouseDown]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    var made: CFMachPort?
    DispatchQueue.main.sync {
      made = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap, eventsOfInterest: mask, callback: callback, userInfo: nil)
      if let m = made {
        let src = CFMachPortCreateRunLoopSource(nil, m, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
        CGEvent.tapEnable(tap: m, enable: true)
      }
    }
    port = made
    return made != nil
  }
  static func stop() {
    guard let p = port else { return }
    DispatchQueue.main.sync { CGEvent.tapEnable(tap: p, enable: false); CFMachPortInvalidate(p) }
    port = nil
  }
}

// ── the banner: on top, click-through, never focused, and left out of every picture ─────────────
enum Words {
  static var spanish: Bool { (Locale.preferredLanguages.first ?? "").lowercased().hasPrefix("es") }
  static func who(_ n: String) -> String { n.isEmpty ? "Ghost" : n }
  static func inW(_ w: String, _ es: Bool) -> String { w.isEmpty ? "" : (es ? " en " : " in ") + w }
  static func background(_ n: String, _ w: String) -> String {
    spanish ? who(n) + " est\u{e1} trabajando en segundo plano" + inW(w, true) : who(n) + " is working in the background" + inW(w, false)
  }
  static func foreground(_ n: String, _ w: String) -> String {
    spanish ? who(n) + " est\u{e1} usando tu mouse y teclado" + inW(w, true) + " \u{2014} Esc lo detiene"
            : who(n) + " is using your mouse and keyboard" + inW(w, false) + " \u{2014} Esc stops it"
  }
  static func alert(_ n: String) -> String {
    spanish ? who(n) + " est\u{e1} usando tu mouse \u{2014} Esc para detenerlo" : who(n) + " is using your mouse \u{2014} Esc to stop it"
  }
  static func stopped() -> String { spanish ? "Detenido \u{2014} la pantalla es tuya" : "Stopped \u{2014} the screen is yours" }
}
enum Banner {
  static var panel: NSPanel?
  static var label: NSTextField?
  static var box: NSView?
  static var text = ""
  static var alerting = false
  static var showing = false
  static func say(_ t: String, alert: Bool, show: Bool) {
    text = show ? t : ""; alerting = show && alert; showing = show
    DispatchQueue.main.async { draw() }
  }
  static func draw() {
    if !showing { panel?.orderOut(nil); return }
    if panel == nil {
      let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 420, height: 34), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      p.level = .statusBar
      p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = true
      p.ignoresMouseEvents = true; p.hidesOnDeactivate = false; p.isFloatingPanel = true; p.becomesKeyOnlyIfNeeded = true
      p.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
      p.sharingType = .none
      let v = NSView(frame: p.contentRect(forFrameRect: p.frame))
      v.wantsLayer = true; v.layer?.cornerRadius = 10
      let l = NSTextField(labelWithString: "")
      l.font = NSFont.systemFont(ofSize: 13, weight: .medium); l.textColor = .white; l.lineBreakMode = .byTruncatingTail
      v.addSubview(l); p.contentView = v
      panel = p; label = l; box = v
    }
    guard let p = panel, let l = label, let v = box else { return }
    l.stringValue = text
    l.sizeToFit()
    let w = min(760, max(220, l.frame.width + 32)), h: CGFloat = 34
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    p.setFrame(NSRect(x: screen.midX - w / 2, y: screen.maxY - h - 8, width: w, height: h), display: true)
    v.frame = NSRect(x: 0, y: 0, width: w, height: h)
    v.layer?.backgroundColor = alerting ? CGColor(red: 0.69, green: 0.11, blue: 0.11, alpha: 0.94) : CGColor(red: 0.08, green: 0.09, blue: 0.11, alpha: 0.92)
    l.frame = NSRect(x: 16, y: (h - l.frame.height) / 2, width: w - 32, height: l.frame.height)
    // Shown without activating anything: this app never becomes the active one, so the person's
    // window keeps their keyboard.
    p.orderFrontRegardless()
  }
}

// ── the helper ───────────────────────────────────────────────────────────────────────────────────
let fakePath = ENV["GHOSTFLEET_SCREEN_FAKE"]
if fakePath == nil { disclaimSelf() }
let L: Layer = fakePath.map { FakeLayer(path: $0) } ?? RealLayer()

enum Helper {
  static var ghost = ""
  static var selfTest = false
  // The element registry: an AXUIElement has no id of its own, so each one the ghost is shown gets one
  // here, and a press finds the very element again by it.
  static var byHash: [Int: [(El, String)]] = [:]
  static var byId: [String: El] = [:]
  static var order: [String] = []
  static var n = 0
  static func idOf(_ e: El) -> String {
    let h = L.hash(e)
    if let list = byHash[h] { for (x, id) in list where L.same(x, e) { return id } }
    n += 1
    let id = "\(L.pid(e)).\(n)"
    byHash[h, default: []].append((e, id)); byId[id] = e; order.append(id)
    if order.count > 40000 {
      let drop = Set(order.prefix(10000)); order.removeFirst(10000)
      for d in drop { byId[d] = nil }
      for (k, v) in byHash { let kept = v.filter { !drop.contains($0.1) }; byHash[k] = kept.isEmpty ? nil : kept }
    }
    return id
  }
  // Apps whose accessibility this helper turned on, to give back: AXEnhancedUserInterface changes how
  // an app animates its windows, so it is undone on release; AXManualAccessibility only when it exits.
  static var woke = Set<pid_t>()
  static var gaveUp: [UInt32: Int64] = [:]   // windows in view whose page never came, and when that was found
  // What was last put in a field of a page, and what the field said before: a covered page goes on
  // saying the old text, and typing on after it would drop what was just typed.
  static var typed: [String: (before: String, now: String)] = [:]
  static var manual = Set<pid_t>()
  static var enhanced = Set<pid_t>()
}

func needAX() throws {
  if !L.trusted() { throw Problem(code: "no-grant", text: noAXWords) }
}
let noAXWords = "this Mac has not let ghostfleet's screen helper use Accessibility, so nothing in a window can be read or pressed. Nothing was done. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, says which switch to turn on"
let noRecWords = "this Mac has not let ghostfleet's screen helper record the screen, so no window can be seen. tree, click and type still work. Tell the owner in one line: the Edit sheet of this ghost, under Use the screen, says which switch to turn on"

func handle(_ req: Req) throws -> [String: Any] {
  switch str(req, "op") {
  case "hello": return try hello()
  case "echo": return ["echo": req]
  case "watch": return try doWatch(req)
  case "release": return release()
  case "state": return state()
  case "windows": try needAX(); return windows()
  case "focus": try needAX(); return try focus(req)
  case "look": try needAX(); return try look(req)
  case "tree": try needAX(); return try tree(req)
  case "page": try needAX(); return try page(req)
  case "handback": try needAX(); return try handBack(req)
  case "strip": try needAX(); return try strip(req)
  case "resolve": try needAX(); return try resolve(req)
  case "focused": try needAX(); return try focused(req)
  case "bg": try needAX(); return try bg(req)
  case "click": try needAX(); return try click(req)
  case "type": try needAX(); return try typeKeys(req)
  case "simulate": return try simulate(req)
  default: throw Problem(code: "bad-request", text: "no such op: \(str(req, "op"))")
  }
}

func macos() -> String { let v = ProcessInfo.processInfo.operatingSystemVersion; return "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)" }
func status() -> [String: Any] {
  let me = getpid(), r = responsibleFor(me)
  return ["version": VERSION, "accessibility": L.trusted(), "recording": L.recording(), "macos": macos(),
          "self": L.fake ? "fake" : pathOf(me), "responsible": L.fake ? "fake" : (r > 0 ? pathOf(r) : ""), "disclaimed": L.fake || r == me, "fake": L.fake]
}
func hello() throws -> [String: Any] {
  var d = status()
  d["background"] = true; d["pid"] = Int(getpid()); d["selfTest"] = Helper.selfTest; d["platform"] = "mac"
  d["interactive"] = L.interactive(); d["spanish"] = Words.spanish
  if !L.trusted() { throw Problem(code: "no-grant", text: noAXWords, extra: d) }
  return d
}

func doWatch(_ req: Req) throws -> [String: Any] {
  Helper.ghost = clip(str(req, "name"), 40)
  let whereTo = clip(str(req, "where"), 120)
  let mode = str(req, "mode") == "foreground" ? "foreground" : "background"
  if mode == "foreground" {
    W.installed = L.tapStart()
    if !W.installed { throw Problem(code: "no-hook", text: "the Esc safety could not start, so the person's mouse and keyboard were not used") }
  }
  W.begin(mode)
  L.say(mode == "foreground" ? Words.foreground(Helper.ghost, whereTo) : Words.background(Helper.ghost, whereTo), alert: false, show: true)
  return state()
}
func giveBack() {
  for p in Helper.enhanced { _ = L.set(L.appElement(p), "AXEnhancedUserInterface", false) }
  Helper.woke.subtract(Helper.enhanced); Helper.enhanced.removeAll(); Helper.gaveUp.removeAll(); Helper.typed.removeAll()
}
func release() -> [String: Any] {
  W.lock.lock(); W.mode = ""; W.lock.unlock()
  L.say("", alert: false, show: false)
  if W.installed { L.tapStop(); W.installed = false }
  giveBack()
  return state()
}
func state() -> [String: Any] {
  W.lock.lock(); defer { W.lock.unlock() }
  var d: [String: Any] = ["watching": W.mode == "background" || W.mode == "foreground", "mode": W.mode, "paused": W.paused, "pausedBy": W.pausedBy,
                          "hook": W.installed, "physical": W.physical, "oursMouse": W.oursMouse, "oursKey": W.oursKey, "ours": W.oursMouse + W.oursKey,
                          "fought": W.fought, "sinceKeyMs": W.lastKeyMs == 0 ? -1 : nowMs() - W.lastKeyMs]
  let c = L.cursor()
  d["cursor"] = [Double(c.x), Double(c.y)]
  let fp = L.frontPid()
  d["front"] = ["pid": Int(fp), "process": L.appName(fp)]
  d["foreground"] = Int(frontWindowId())
  if let f = L as? FakeLayer { d["banner"] = f.bannerShown; d["bannerText"] = f.banner } else { d["banner"] = Banner.showing }
  d["alert"] = Banner.alerting || ((L as? FakeLayer).map { $0.banner == Words.alert(Helper.ghost) } ?? false)
  return d
}
func paused() -> Problem { Problem(code: "paused", text: "paused: the person pressed Esc") }
func needForeground() throws {
  W.lock.lock(); let p = W.paused, m = W.mode; W.lock.unlock()
  if p { throw paused() }
  if m != "foreground" { throw Problem(code: "not-foreground", text: "the person's mouse and keyboard were not taken: that needs the owner's yes first") }
}
// AN ESC MUST BE HEARD BEFORE ANYTHING IS PRESSED WITH THE PERSON'S MOUSE AND KEYBOARD, and that is
// proved every time: a probe the tap must see and swallow. A tap macOS turned off would otherwise
// leave the ghost pressing while the person's Esc went nowhere.
func probe() throws {
  try needForeground()
  if !W.installed { throw Problem(code: "no-hook", text: "the Esc safety is not running, so nothing was pressed") }
  W.lock.lock(); let m0 = W.probeMouse, k0 = W.probeKey; W.lock.unlock()
  L.postProbe()
  var ok = false
  for _ in 0..<40 {
    W.lock.lock(); ok = W.probeMouse > m0 && W.probeKey > k0; W.lock.unlock()
    if ok { break }
    usleep(10000)
  }
  if !ok {
    L.tapStop(); W.installed = L.tapStart()
    throw Problem(code: "no-hook", text: "an Esc could not have been heard (the safety tap is not answering), so nothing was pressed")
  }
  try needForeground()
}

// ── windows ──────────────────────────────────────────────────────────────────────────────────────
func frontWindowId() -> UInt32 {
  let fp = L.frontPid()
  guard fp > 0, let w = L.get(L.appElement(fp), "AXFocusedWindow") else { return 0 }
  return L.windowId(w as El)
}
func windowInfo(_ w: El) -> [String: Any] {
  let pid = L.pid(w)
  var d: [String: Any] = ["handle": Int(L.windowId(w)), "title": (L.get(w, "AXTitle") as? String) ?? "", "pid": Int(pid), "process": L.appName(pid),
                          "minimized": (L.get(w, "AXMinimized") as? Bool) ?? false]
  if let r = rect(L, w) { d["rect"] = [Int(r.minX), Int(r.minY), Int(r.width), Int(r.height)] }
  return d
}
func allWindows() -> [El] {
  var out: [El] = []
  for a in L.apps() {
    let app = L.appElement(a.pid)
    for w in (L.get(app, "AXWindows") as? [Any] ?? []) { out.append(w as El) }
  }
  return out
}
func windows() -> [String: Any] {
  var list: [Any] = []
  for w in allWindows() {
    let title = (L.get(w, "AXTitle") as? String) ?? ""
    if title.isEmpty || L.windowId(w) == 0 { continue }
    list.append(windowInfo(w))
  }
  return ["windows": list, "foreground": Int(frontWindowId())]
}
// A window by its handle or by words in its title; `need` with neither is the window in front.
func windowArg(_ req: Req, need: Bool) throws -> El? {
  let h = int(req, "handle", 0)
  if h != 0 {
    if let w = allWindows().first(where: { L.windowId($0) == UInt32(truncatingIfNeeded: h) }) { return w }
    throw Problem(code: "gone", text: "that window is no longer open: look again")
  }
  let title = str(req, "window")
  if title.isEmpty {
    if !need { return nil }
    let fp = L.frontPid()
    return fp > 0 ? L.get(L.appElement(fp), "AXFocusedWindow").map { $0 as El } : nil
  }
  var found: [El] = [], names: [String] = []
  for w in allWindows() {
    let n = (L.get(w, "AXTitle") as? String) ?? ""
    if n.range(of: title, options: [.caseInsensitive, .diacriticInsensitive]) != nil && L.windowId(w) != 0 { found.append(w); names.append(n) }
  }
  if found.count == 1 { return found[0] }
  if found.isEmpty { throw Problem(code: "no-window", text: "no window's title has \"\(title)\" in it") }
  throw Problem(code: "ambiguous", text: "more than one window's title has \"\(title)\" in it", extra: ["windows": names])
}
// AN APP THAT DRAWS ITS WINDOW WITH A BROWSER ENGINE shows nothing inside it to accessibility until it
// is asked to: Electron by AXManualAccessibility on its app element, Chromium by
// AXEnhancedUserInterface, the switch a screen reader flips. A window that already shows its page is
// left alone, and so is an app with no engine and no web area.
//   Measured on Chrome 159 and Brave 157, each with a profile of its own:
//   - Not asked, their window has its toolbar and tabs and NO web area at all, not an empty one.
//   - They answer the switch with kAXErrorNotImplemented and take it all the same, so whether it was
//     taken is read back. Trusting the answer left it on for good: nothing was written down to undo.
//   - The page comes 2.0 s after the switch, since Chromium waits that long for it to settle.
//   - A window manager that moves windows turns the switch off and on around each move, and the page
//     goes away and comes back 2 s later. So a page that is missing while the switch is on is waited
//     for again, on every call, and is not a page that is not there.
//   - A page that has not been on the screen since the switch came on never comes: a window that is
//     fully covered is one macOS says cannot be seen, and the browser does no work for it. Once it has
//     been seen for a moment its page stays when it is covered again (coverOf, strip).
let PAGE_MS = 7000, COVERED_MS = 2600, GAVE_UP_MS: Int64 = 60000
enum Page { case shown, empty, none }
func wake(_ w: El) {
  let pid = L.pid(w), id = L.windowId(w)
  let at0 = pageState(w)
  if at0 == .shown || (at0 == .none && L.engine(pid) == .none) { return }
  if let at = Helper.gaveUp[id], nowMs() - at < GAVE_UP_MS { return }
  let app = L.appElement(pid)
  // A switch someone else turned on (a screen reader) is theirs: it is neither set again nor, later,
  // turned off.
  func ask(_ a: String) -> Bool {
    if (L.get(app, a) as? Bool) == true { return false }
    return L.set(app, a, true) == 0 || (L.get(app, a) as? Bool) == true
  }
  if !Helper.woke.contains(pid) {
    Helper.woke.insert(pid)
    if ask("AXManualAccessibility") { Helper.manual.insert(pid); if waitPage(w, 1500) { return } }
  }
  if ask("AXEnhancedUserInterface") { Helper.enhanced.insert(pid) }
  // A covered window is waited for a little on every call and never given up on: it may be shown at any
  // moment, and one behind a see-through window only looks covered (coverOf).
  let dark = isCovered(w)
  if !waitPage(w, dark ? COVERED_MS : PAGE_MS) && !dark { Helper.gaveUp[id] = nowMs() }
}
// IS ANYTHING OF A WINDOW ON THE SCREEN, and if not, the smallest move that shows a strip of it. By
// where the windows in front of it are: the screens are cut along their edges, and what none of them
// covers is free. A strip a few points wide is enough for a browser to go on working (measured).
//   It can say covered of a window that shows through a see-through one, since macOS does not tell
// which are. So it only ever makes the helper wait, move the ghost's own window, or say that a press
// cannot be read; a page that answers is believed whatever this says.
func coverOf(_ id: UInt32, _ f: CGRect) -> (covered: Bool, to: CGPoint?) {
  guard f.width > 0, f.height > 0 else { return (false, nil) }
  // Not on the screen at all: minimized, or on another Space.
  guard let over = L.above(id) else { return (true, nil) }
  let screens = L.screens()
  var xs = Set<CGFloat>(), ys = Set<CGFloat>()
  for r in over + screens { xs.formUnion([r.minX, r.maxX]); ys.formUnion([r.minY, r.maxY]) }
  let x = xs.sorted(), y = ys.sorted()
  var best: (CGFloat, CGPoint)? = nil
  for i in 0..<max(0, x.count - 1) {
    for j in 0..<max(0, y.count - 1) {
      var c = CGRect(x: x[i], y: y[j], width: x[i + 1] - x[i], height: y[j + 1] - y[j])
      let mid = CGPoint(x: c.midX, y: c.midY)
      guard let s = screens.first(where: { $0.contains(mid) }), !over.contains(where: { $0.contains(mid) }) else { continue }
      let seen = c.intersection(f)
      if !seen.isNull && seen.width >= 2 && seen.height >= 2 { return (false, nil) }
      // Under the menu bar is no place for a window.
      let top = s.minY + 44
      if c.minY < top { c = CGRect(x: c.minX, y: top, width: c.width, height: c.maxY - top) }
      if c.height <= 0 || min(c.width, c.height) < 6 || max(c.width, c.height) < 40 { continue }
      let w = min(c.width, 24, f.width), h = min(c.height, 200, f.height)
      let dx = f.maxX < c.minX + w ? c.minX + w - f.maxX : f.minX > c.maxX - w ? c.maxX - w - f.minX : 0
      let dy = f.maxY < c.minY + h ? c.minY + h - f.maxY : f.minY > c.maxY - h ? c.maxY - h - f.minY : 0
      if f.minY + dy < top { continue }
      let far = abs(dx) + abs(dy)
      if best == nil || far < best!.0 { best = (far, CGPoint(x: f.minX + dx, y: f.minY + dy)) }
    }
  }
  return (true, best?.1)
}
func isCovered(_ w: El) -> Bool { rect(L, w).map { coverOf(L.windowId(w), $0).covered } ?? false }
// A STRIP OF THE GHOST'S OWN WINDOW IS KEPT IN VIEW, so its page goes on saying what it shows. It is
// moved behind the person's windows and never put in front of one; the ghost's side asks this only for
// a window `open` made. With no free place the window is left where it is.
func strip(_ req: Req) throws -> [String: Any] {
  guard let w = try windowArg(req, need: false) else { throw Problem(code: "bad-request", text: "say which window") }
  guard let f = rect(L, w), (L.get(w, "AXMinimized") as? Bool) != true else { return ["covered": false, "moved": false] }
  let c = coverOf(L.windowId(w), f)
  guard c.covered, let to = c.to else { return ["covered": c.covered, "moved": false] }
  if L.set(w, "AXPosition", to) != 0 { return ["covered": true, "moved": false] }
  for _ in 0..<10 { usleep(50000); if !isCovered(w) { break } }
  let still = isCovered(w)
  if !still { usleep(L.fake ? 0 : 200000) }
  return ["covered": still, "moved": true]
}
func waitPage(_ w: El, _ ms: Int) -> Bool {
  let end = nowMs() + Int64(L.fake ? min(ms, 300) : ms)
  while true {
    if pageState(w) == .shown { return true }
    if nowMs() >= end { return false }
    usleep(100000)
  }
}
// The page a window shows: its first web area with something in it. A browser keeps it behind some
// eight groups and after its whole toolbar and tab strip, whose insides are not looked through.
func pageArea(_ w: El) -> (El?, Page) {
  var queue: [(El, Int)] = [(w, 0)], seen = 0, empty: El? = nil
  while !queue.isEmpty && seen < 1500 {
    let (e, d) = queue.removeFirst(); seen += 1
    let r = role(L, e)
    let kids = L.children(e, 100)
    if r == "AXWebArea" { if !kids.isEmpty { return (e, .shown) }; empty = empty ?? e; continue }
    if d < 24 && !["AXToolbar", "AXTabGroup", "AXMenuBar"].contains(r) { queue.append(contentsOf: kids.map { ($0, d + 1) }) }
  }
  return (empty, empty == nil ? .none : .empty)
}
func pageState(_ w: El) -> Page { pageArea(w).1 }
func webInfo(_ a: El) -> [String: Any] {
  ["url": (L.get(a, "AXURL") as? String) ?? "", "title": (L.get(a, "AXTitle") as? String) ?? ""]
}
// The page an element is on: the outermost web area above it, with the address of every frame in
// between, so a page inside a page is known by both.
func pageOf(_ e: El) -> [String: Any]? {
  var cur: El? = e, areas: [El] = []
  for _ in 0..<80 {
    guard let c = cur else { break }
    let r = role(L, c)
    if r == "AXWebArea" { areas.append(c) }
    if r == "AXWindow" || r == "AXApplication" { break }
    cur = L.get(c, "AXParent").map { $0 as El }
  }
  guard let top = areas.last else { return nil }
  var d = webInfo(top)
  d["frames"] = areas.dropLast().map { (L.get($0, "AXURL") as? String) ?? "" }
  return d
}
// A browser's own address bar: a text field of its toolbar and not of the page. An address typed there
// needs an Enter that only a keyboard has, so the ghost is sent to `open` instead.
func inAddressBar(_ e: El, _ r: String) -> Bool {
  guard TEXT_ROLES.contains(r) || r == "AXComboBox", L.engine(L.pid(e)) == .browser else { return false }
  var cur: El? = e
  for _ in 0..<12 {
    guard let c = cur else { return false }
    let r = role(L, c)
    if r == "AXToolbar" { return true }
    if r == "AXWebArea" || r == "AXWindow" { return false }
    cur = L.get(c, "AXParent").map { $0 as El }
  }
  return false
}
// The page a window shows now, for the window `open` made and for a press that must be on the page
// the ghost read.
func page(_ req: Req) throws -> [String: Any] {
  guard let w = try windowArg(req, need: false) else { throw Problem(code: "bad-request", text: "say which window") }
  wake(w)
  let (a, st) = pageArea(w)
  var d: [String: Any] = ["window": windowInfo(w), "shown": st == .shown]
  if let a { d["page"] = webInfo(a) }
  return d
}
// THE PERSON'S OWN WINDOW GIVEN BACK TO THEM: only when `from`, the browser that was just asked to
// open an address, took the front by itself. It can put nothing else in front.
func handBack(_ req: Req) throws -> [String: Any] {
  let from = pid_t(int(req, "from", 0)), to = pid_t(int(req, "pid", 0)), h = UInt32(truncatingIfNeeded: int(req, "handle", 0))
  if from == 0 || to == 0 || L.frontPid() != from { return ["front": Int(L.frontPid()), "gaveBack": false] }
  if h != 0, let w = allWindows().first(where: { L.windowId($0) == h && L.pid($0) == to }) { _ = L.perform(w, "AXRaise"); _ = L.set(w, "AXMain", true) }
  if from != to { _ = L.set(L.appElement(to), "AXFrontmost", true) }
  for _ in 0..<30 where L.frontPid() != to { usleep(10000) }
  return ["front": Int(L.frontPid()), "gaveBack": L.frontPid() == to]
}
func focus(_ req: Req) throws -> [String: Any] {
  guard let w = try windowArg(req, need: false) else { throw Problem(code: "bad-request", text: "say which window") }
  let minimized = (L.get(w, "AXMinimized") as? Bool) ?? false
  if bool(req, "activate") { try probe(); try bring(w) } else { wake(w) }
  return ["window": windowInfo(w), "foreground": frontWindowId() == L.windowId(w), "restored": false, "minimized": minimized && !bool(req, "activate")]
}
// Only ever with the person's mouse and keyboard (probe has run): its app made the front one and the
// window raised, through accessibility, the way a window manager does it.
func bring(_ w: El) throws {
  let pid = L.pid(w)
  if (L.get(w, "AXMinimized") as? Bool) == true { _ = L.set(w, "AXMinimized", false) }
  _ = L.perform(w, "AXRaise")
  _ = L.set(w, "AXMain", true)
  if L.frontPid() != pid { _ = L.set(L.appElement(pid), "AXFrontmost", true) }
  if !L.fake && L.frontPid() != pid { NSRunningApplication(processIdentifier: pid)?.activate() }
  for _ in 0..<30 where L.frontPid() != pid { usleep(10000) }
}

// ── look ─────────────────────────────────────────────────────────────────────────────────────────
func pngOf(_ img: CGImage) -> Data {
  let d = NSMutableData()
  guard let dst = CGImageDestinationCreateWithData(d, UTType.png.identifier as CFString, 1, nil) else { return Data() }
  CGImageDestinationAddImage(dst, img, nil); CGImageDestinationFinalize(dst)
  return d as Data
}
func scaled(_ img: CGImage, _ w: Int, _ h: Int) -> CGImage {
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return img }
  ctx.interpolationQuality = .high
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage() ?? img
}
func look(_ req: Req) throws -> [String: Any] {
  let max = int(req, "max", 1568)
  let w = try windowArg(req, need: false)
  if w == nil {
    if !bool(req, "whole") { throw Problem(code: "bad-request", text: "say which window to look at") }
    W.lock.lock(); let m = W.mode; W.lock.unlock()
    if m != "foreground" { throw Problem(code: "not-foreground", text: "the whole screen is what the person sees: only while their mouse and keyboard are in use") }
  }
  if !L.recording() { throw Problem(code: "no-grant", text: noRecWords) }
  if let w { wake(w) }
  let shot: Shot
  if let w {
    // A minimized window cannot be seen, and on a Mac it cannot be opened behind the others either:
    // opening it brings it forward. So it is left as it is, and the ghost is told.
    if (L.get(w, "AXMinimized") as? Bool) == true {
      throw Problem(code: "minimized", text: "that window is minimized, and on a Mac a minimized window cannot be opened without bringing it to the front, so it was left as it is. tree still reads it; to see it, ask the owner in one line to open it")
    }
    guard let r = rect(L, w) else { throw Problem(code: "no-picture", text: "that window has no place on the screen") }
    shot = try L.captureWindow(L.windowId(w), r)
  } else { shot = try L.captureScreen() }
  let pw = shot.image.width, ph = shot.image.height
  let s = min(1.0, Double(max) / Double(Swift.max(pw, ph)))
  let ow = Swift.max(1, Int((Double(pw) * s).rounded())), oh = Swift.max(1, Int((Double(ph) * s).rounded()))
  let out = s < 1 ? scaled(shot.image, ow, oh) : shot.image
  // `scale` is the picture's pixels per point of the screen: a click at x of the picture is at
  // origin + x / scale on the screen, the units the Accessibility API places elements in.
  var d: [String: Any] = ["png": pngOf(out).base64EncodedString(), "width": ow, "height": oh,
                          "origin": [Double(shot.frame.minX), Double(shot.frame.minY)], "size": [Double(shot.frame.width), Double(shot.frame.height)],
                          "scale": Double(ow) / Double(Swift.max(1, shot.frame.width)), "restored": false]
  if let w { d["window"] = windowInfo(w); if let a = pageArea(w).0 { d["page"] = webInfo(a); if isCovered(w) { d["covered"] = true } } }
  return d
}

// ── what an element is, as the guard reads it ───────────────────────────────────────────────────
// Its role in the words the guard and the Windows half already use, so one set of rules reads both.
func typeOf(_ role: String, _ sub: String) -> String {
  switch role {
  case "AXButton": return "Button"
  case "AXMenuButton", "AXPopUpButton": return "SplitButton"
  case "AXCheckBox": return sub == "AXSwitch" ? "CheckBox" : "CheckBox"
  case "AXRadioButton": return sub == "AXTabButton" ? "TabItem" : "RadioButton"
  case "AXTextField", "AXSecureTextField", "AXTextArea", "AXSearchField": return "Edit"
  case "AXComboBox": return "ComboBox"
  case "AXStaticText", "AXHeading": return "Text"
  case "AXLink": return "Hyperlink"
  case "AXImage": return "Image"
  case "AXRow": return sub == "AXOutlineRow" ? "TreeItem" : "DataItem"
  case "AXCell": return "DataItem"
  case "AXList": return "List"
  case "AXTable": return "Table"
  case "AXOutline": return "Tree"
  case "AXTabGroup": return "Tab"
  case "AXMenu": return "Menu"
  case "AXMenuBar": return "MenuBar"
  case "AXMenuItem", "AXMenuBarItem": return "MenuItem"
  case "AXSlider": return "Slider"
  case "AXIncrementor": return "Spinner"
  case "AXProgressIndicator", "AXBusyIndicator", "AXLevelIndicator": return "ProgressBar"
  case "AXToolbar": return "ToolBar"
  case "AXWindow", "AXSheet", "AXDrawer": return "Window"
  case "AXWebArea": return "Document"
  case "AXScrollArea", "AXSplitGroup", "AXLayoutArea": return "Pane"
  case "AXScrollBar": return "ScrollBar"
  case "AXDisclosureTriangle": return "Button"
  case "AXGroup", "AXGenericElement", "AXUnknown", "AXLayoutItem", "AXSplitter", "AXGrowArea", "AXMatte", "AXRuler", "AXRulerMarker": return "Group"
  default: return "Custom"
  }
}
let CONTAINERS: Set<String> = ["AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXGenericElement", "AXUnknown"]
let TEXT_ROLES: Set<String> = ["AXTextField", "AXSecureTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
// A NAME, the way a person would say it: its title, then its description (an icon button's), then the
// text a static text shows, then the label tied to it, then a field's placeholder.
func nameOf(_ e: El, _ r: String) -> String {
  if let t = L.get(e, "AXTitle") as? String, !t.isEmpty { return t }
  if let t = L.get(e, "AXDescription") as? String, !t.isEmpty { return t }
  if r == "AXStaticText" || r == "AXHeading" { let v = sval(L.get(e, "AXValue")); if !v.isEmpty { return v } }
  if let lab = L.get(e, "AXTitleUIElement") {
    let le = lab as El
    let v = (L.get(le, "AXValue") as? String) ?? (L.get(le, "AXTitle") as? String) ?? ""
    if !v.isEmpty { return v }
  }
  if TEXT_ROLES.contains(r), let p = L.get(e, "AXPlaceholderValue") as? String, !p.isEmpty { return p }
  // A row of a table or a list says nothing of its own: it is called by the first text it shows.
  if r == "AXRow" || r == "AXCell" { return firstText(e, 3) }
  return ""
}
func firstText(_ e: El, _ depth: Int) -> String {
  for c in L.children(e, 20) {
    let r = role(L, c)
    if r == "AXStaticText" { let v = sval(L.get(c, "AXValue")); if !v.isEmpty { return v } }
    if depth > 1 { let t = firstText(c, depth - 1); if !t.isEmpty { return t } }
  }
  return ""
}
func isPassword(_ r: String, _ sub: String) -> Bool { r == "AXSecureTextField" || sub == "AXSecureTextField" }
func editable(_ e: El, _ r: String) -> Bool {
  TEXT_ROLES.contains(r) && (L.settable(e, "AXValue") || L.settable(e, "AXSelectedText"))
}
func element(_ e: El, withValue: Bool) -> [String: Any] {
  let r = role(L, e), sub = (L.get(e, "AXSubrole") as? String) ?? ""
  let pw = isPassword(r, sub)
  var d: [String: Any] = ["name": nameOf(e, r), "help": (L.get(e, "AXHelp") as? String) ?? "", "type": typeOf(r, sub), "role": r,
                          "automationId": (L.get(e, "AXIdentifier") as? String) ?? (L.get(e, "AXDOMIdentifier") as? String) ?? "",
                          "className": sub, "enabled": (L.get(e, "AXEnabled") as? Bool) ?? true, "password": pw, "offscreen": false, "runtimeId": Helper.idOf(e)]
  if let b = rect(L, e) { d["rect"] = [Int(b.minX), Int(b.minY), Int(b.width), Int(b.height)] }
  if withValue && !pw && r != "AXStaticText" {
    let v = sval(L.get(e, "AXValue"))
    if !v.isEmpty { d["value"] = clip(v, 200) }
  }
  return d
}
// A container with no name and nothing to press is only layout: its children stand in its place.
func flat(_ e: El, _ r: String) -> Bool {
  CONTAINERS.contains(r) && nameOf(e, r).isEmpty && !L.actions(e).contains("AXPress")
}
func windowOf(_ e: El) -> El? {
  if role(L, e) == "AXWindow" { return e }
  if let w = L.get(e, "AXWindow") { return w as El }
  if let w = L.get(e, "AXTopLevelUIElement") { return w as El }
  return nil
}

// ── tree ─────────────────────────────────────────────────────────────────────────────────────────
func tree(_ req: Req) throws -> [String: Any] {
  guard let w = try windowArg(req, need: true) else { throw Problem(code: "no-window", text: "there is no window in front") }
  wake(w)
  let depthMax = int(req, "depth", 12), max = int(req, "max", 300)
  var items: [Any] = []
  var top = element(w, withValue: false); top["depth"] = 0; items.append(top)
  func walk(_ e: El, _ depth: Int, _ real: Int) {
    if items.count >= max || real > 40 { return }
    let own = nameOf(e, role(L, e))
    for c in L.children(e, 400) {
      if items.count >= max { return }
      let r = role(L, c)
      if flat(c, r) { walk(c, depth, real + 1); continue }
      // A button's own label, said again as text inside it, is the button.
      if r == "AXStaticText" && !own.isEmpty && sval(L.get(c, "AXValue")) == own && L.children(c, 1).isEmpty { continue }
      var d = element(c, withValue: true); d["depth"] = depth + 1
      items.append(d)
      if depth + 1 < depthMax { walk(c, depth + 1, real + 1) }
    }
  }
  walk(w, 0, 0)
  var d: [String: Any] = ["window": windowInfo(w), "elements": items, "truncated": items.count >= max]
  let (a, st) = pageArea(w)
  if let a { d["page"] = webInfo(a) }
  if L.engine(L.pid(w)) != .none {
    if st != .shown { d["pageMissing"] = true }
    if isCovered(w) { d["covered"] = true }
  }
  return d
}

// ── resolve: what is at a point, or which element a name means, before anything is done ─────────
func norm(_ s: String) -> String {
  s.replacingOccurrences(of: "&", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
    .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX")).lowercased()
}
// What is at a point of a window that may be covered: its app's own element at that point when it is
// in this window, else the smallest of the window's own elements that holds it, from the top down.
func elementAtIn(_ w: El, _ x: Double, _ y: Double) -> El? {
  let pt = CGPoint(x: x, y: y)
  if let h = L.hit(L.appElement(L.pid(w)), x, y), let hw = windowOf(h), L.windowId(hw) == L.windowId(w) { return h }
  var cur = w
  for _ in 0..<40 {
    var next: El? = nil, best = Double.greatestFiniteMagnitude
    for c in L.children(cur, 400) {
      guard let b = rect(L, c), b.contains(pt) else { continue }
      let area = Double(b.width * b.height)
      if area < best { best = area; next = c }
    }
    guard let n = next else { break }
    cur = n
  }
  return cur
}
func resolve(_ req: Req) throws -> [String: Any] {
  var el: El
  var x: Double, y: Double
  if let rx = dbl(req, "x"), let ry = dbl(req, "y") {
    x = rx; y = ry
    if int(req, "handle", 0) != 0, let w = try windowArg(["handle": req["handle"] as Any], need: false) {
      wake(w)
      guard let e = elementAtIn(w, x, y) else { throw Problem(code: "not-found", text: "nothing is at that point") }
      el = e
    } else {
      guard let e = L.hit(L.systemElement(), x, y) else { throw Problem(code: "not-found", text: "nothing is at that point") }
      el = e
    }
  } else {
    guard let w = try windowArg(req, need: true) else { throw Problem(code: "no-window", text: "there is no window in front") }
    wake(w)
    let name = norm(str(req, "name")), aid = str(req, "automationId")
    if name.isEmpty && aid.isEmpty { throw Problem(code: "bad-request", text: "say a name, an automation id, or a point") }
    let wr = rect(L, w)
    var hits: [El] = [], offs: [El] = []
    var visited = 0
    // A thing and the text inside it often share a name (a button "Send" holding the text "Send"):
    // the outermost one is the one that is pressed, so nothing inside a hit is a hit of its own.
    func walk(_ e: El, _ depth: Int) {
      if visited > 6000 || depth > 60 { return }
      for c in L.children(e, 400) {
        visited += 1
        let r = role(L, c)
        let match = aid.isEmpty ? (norm(nameOf(c, r)) == name) : (((L.get(c, "AXIdentifier") as? String) ?? (L.get(c, "AXDOMIdentifier") as? String) ?? "") == aid)
        if match {
          let b = rect(L, c)
          if let b, let wr, !b.intersects(wr) || b.width == 0 || b.height == 0 { offs.append(c) } else { hits.append(c) }
          continue
        }
        walk(c, depth + 1)
      }
    }
    walk(w, 0)
    if hits.isEmpty { hits = offs }
    let index = int(req, "index", -1)
    if hits.isEmpty {
      // Not found in a browser that shows no page is not the same as not there.
      let away = L.engine(L.pid(w)) != .none && pageState(w) != .shown
      throw Problem(code: "not-found", text: "nothing in that window is called that", extra: away ? ["pageMissing": true, "covered": isCovered(w)] : [:])
    }
    // A page prints a field's label beside the field, and both are called by it. The words are not a
    // thing to press or type into, so when one thing that is not text is left, that is the one meant.
    if hits.count > 1 && index < 0 {
      let things = hits.filter { role(L, $0) != "AXStaticText" }
      if things.count == 1 { hits = things }
    }
    if hits.count > 1 && (index < 0 || index >= hits.count) {
      throw Problem(code: "ambiguous", text: "\(hits.count) things in that window are called that: say which with index (0 is the first)",
                    extra: ["candidates": hits.map { element($0, withValue: false) }])
    }
    el = hits[hits.count > 1 ? index : 0]
    guard let b = rect(L, el) else { throw Problem(code: "not-found", text: "that has no place on the screen") }
    x = Double(b.midX); y = Double(b.midY)
  }
  var t = element(el, withValue: false)
  t["editable"] = editable(el, role(L, el))
  if inAddressBar(el, role(L, el)) { t["addressBar"] = true }
  var d: [String: Any] = ["target": t, "point": [Int(x.rounded()), Int(y.rounded())]]
  if let p = pageOf(el) { d["page"] = p; if let w = windowOf(el), isCovered(w) { d["covered"] = true } }
  if let w = windowOf(el) { d["window"] = windowInfo(w) }
  return d
}
// The field the keyboard would type into: in a window, its app's own focus, which every app keeps in
// front or not and can be read without bringing anything forward; with no window, the screen's.
func focused(_ req: Req) throws -> [String: Any] {
  let w = try windowArg(req, need: false)
  var el: El?
  if let w {
    wake(w)
    el = L.get(L.appElement(L.pid(w)), "AXFocusedUIElement").map { $0 as El }
    if let e = el, let ew = windowOf(e), L.windowId(ew) != L.windowId(w) { el = nil }
    if el == nil { throw Problem(code: "not-found", text: "nothing in that window has the keyboard's focus: say the field by its name") }
  } else {
    el = L.get(L.systemElement(), "AXFocusedUIElement").map { $0 as El }
  }
  guard let e = el else { throw Problem(code: "not-found", text: "nothing has the focus") }
  var t = element(e, withValue: false)
  t["editable"] = editable(e, role(L, e))
  if inAddressBar(e, role(L, e)) { t["addressBar"] = true }
  var d: [String: Any] = ["target": t]
  if let p = pageOf(e) { d["page"] = p; if let w = windowOf(e), isCovered(w) { d["covered"] = true } }
  if let ew = windowOf(e) { d["window"] = windowInfo(ew) }
  return d
}

// ── bg: one way in the background, read again after ───────────────────────────────────────────
//   none     it surely did nothing: not offered, refused, or a state that can be read did not move
//   done     the app changed (a state, a field's text, its tree, a window's title, its focus, a window
//            of the app that opened or closed)
//   unclear  it was taken, and nothing that can be read changed
// IN A WEB PAGE A PRESS THAT WAS TAKEN IS NEVER `none`. The browser hands the press to the page and says
// what the page did when it next draws it, which for a covered window is not at all: measured in
// Chrome, text put in a field, a button and a form sent all reached the page while every element went
// on saying what it had said before. Read as "nothing happened", the same text was put in again by the
// next way, and then the person was asked for their keyboard to type it a third time.
let COVERED_WHY = "its window is fully covered, and a browser does not say what a covered page shows"
func alive(_ e: El) -> Bool { L.get(e, "AXRole") != nil }
func bg(_ req: Req) throws -> [String: Any] {
  W.lock.lock(); let p = W.paused; W.lock.unlock()
  if p { throw paused() }
  let route = str(req, "route"), expect = str(req, "expect")
  if expect.isEmpty { throw Problem(code: "bad-request", text: "a press in the background needs what the guard was shown (expect)") }
  // THE TARGET IS READ AGAIN AT THE LAST MOMENT: what the guard allowed was this element, and if it is
  // gone, nothing is pressed.
  guard let el = Helper.byId[expect], alive(el) else { throw Problem(code: "gone", text: "it is no longer there: look again") }
  let pid = L.pid(el)
  let top = windowOf(el)
  // THE WINDOW AND THE PAGE TOO: a tab the person changed, or a page that went on by itself, leaves
  // the element there to press and nobody looking at it.
  let h = int(req, "handle", 0)
  if h != 0, let t = top, L.windowId(t) != 0, L.windowId(t) != UInt32(truncatingIfNeeded: h) { throw Problem(code: "changed", text: "it is in another window now, so nothing was pressed: look again") }
  let onPage = pageOf(el)
  let dark = onPage != nil && top.map(isCovered) == true
  if let want = req["page"] as? String, !want.isEmpty, (onPage?["url"] as? String) != want { throw Problem(code: "changed", text: "that window shows another page now, so nothing was pressed: look again") }
  if (L.get(el, "AXEnabled") as? Bool) == false { return result("none", "it is disabled", false) }
  let r = role(L, el), sub = (L.get(el, "AXSubrole") as? String) ?? ""
  let pw = isPassword(r, sub)
  let own0 = ownState(el, route, r, pw)
  if (route == "select" && own0 == "1") || (route == "press" && r == "AXRadioButton" && own0 == "1") { return result("done", "it was already selected", false) }
  if (route == "value" || route == "seltext") && bool(req, "replace") && own0 != nil && !pw && own0 == str(req, "text") { return result("done", "it already held that", false) }
  let snap0 = snapshot(pid, top)
  let fg0 = L.frontPid()
  if let why = deliver(route, el, r, req, pw, own0) { return result("none", why, false) }
  var verdict: String? = nil
  for ms in [150, 250, 400] {
    usleep(useconds_t(ms * 1000))
    // A page that is away for a moment (wake) would read as a change the press made.
    if onPage != nil, !dark, let t = top, alive(t), Helper.enhanced.contains(pid), pageState(t) != .shown { _ = waitPage(t, 3000) }
    verdict = effect(route, el, r, req, pw, own0, snap0, pid, top)
    if verdict != nil { break }
  }
  let moved = L.frontPid() != fg0
  // A rich text box takes the text and its page is sent no input event (measured), so an editor that
  // keeps its own copy may not know. It is told apart from a plain field by holding its text as parts.
  if verdict == "done" && route == "value" && onPage != nil && r == "AXTextArea" && !L.children(el, 1).isEmpty {
    return result("unclear", "the box shows the text, but it is a rich text box, and its page is not told that it changed", moved)
  }
  // A covered page can still say an older press while this one is asked about: that is not this one's.
  if let v = verdict, !(dark && v == "unclear") { return result(v, v == "unclear" ? "it changed, but not as asked" : "", moved) }
  if dark { return result("unclear", COVERED_WHY, moved) + ["covered": true] }
  if own0 != nil && !alive(el) { return result("unclear", "it went away as it was pressed", moved) }
  if own0 != nil && onPage != nil && route != "seltext" { return result("unclear", "the page did not show what it changed", moved) }
  if own0 != nil { return result("none", "\(routeWords(route)) was taken, and nothing it changes changed", moved) }
  return result("unclear", "", moved)
}
func result(_ r: String, _ why: String, _ moved: Bool) -> [String: Any] {
  var d: [String: Any] = ["result": r]
  if !why.isEmpty { d["why"] = why }
  if moved { d["focusMoved"] = true }
  return d
}
func routeWords(_ route: String) -> String {
  ["press": "AXPress", "pick": "AXPick", "confirm": "AXConfirm", "open": "AXOpen", "select": "AXSelected", "expand": "AXDisclosing",
   "value": "AXValue", "seltext": "AXSelectedText", "keys": "the key"][route] ?? route
}
// The one state of the target a way is meant to change, where it can be read.
func ownState(_ e: El, _ route: String, _ r: String, _ pw: Bool) -> String? {
  switch route {
  case "press": return r == "AXCheckBox" || r == "AXRadioButton" ? sval(L.get(e, "AXValue")) : nil
  case "select": return (L.get(e, "AXSelected") as? Bool).map { $0 ? "1" : "0" }
  case "expand": return (L.get(e, "AXDisclosing") as? Bool).map { $0 ? "1" : "0" }
  case "value", "seltext": return fieldText(e, pw)
  default: return nil
  }
}
// A field's text, or for a password field only how long it is: its characters are never read.
func fieldText(_ e: El, _ pw: Bool) -> String? {
  if pw {
    if let n = L.get(e, "AXNumberOfCharacters") as? Double { return "#\(Int(n))" }
    return (L.get(e, "AXValue") as? String).map { "#\(($0 as NSString).length)" }
  }
  let v = L.get(e, "AXValue")
  if v == nil { return nil }
  return sval(v)
}
func inWeb(_ e: El) -> Bool {
  var cur: El? = e
  for _ in 0..<40 {
    guard let c = cur else { return false }
    if role(L, c) == "AXWebArea" { return true }
    cur = L.get(c, "AXParent").map { $0 as El }
  }
  return false
}
// A NATIVE MENU TAKES THE MOUSE AND KEYBOARD WHILE IT IS OPEN: AppKit tracks it modally, so a pop-up
// pressed in the background would hold the person's input until it closed. A web page's own menus are
// part of the page and take nothing, except a <select>, which the engine shows as a native pop-up.
func opensMenu(_ e: El, _ r: String) -> Bool {
  if r == "AXPopUpButton" || r == "AXMenuBarItem" || r == "AXComboBox" { return true }
  if r == "AXMenuButton" { return !inWeb(e) }
  return false
}
let MENU_WHY = "it opens a menu, and on a Mac a menu holds the mouse and keyboard while it is open"
func deliver(_ route: String, _ e: El, _ r: String, _ req: Req, _ pw: Bool, _ own0: String?) -> String? {
  let text = str(req, "text"), replace = bool(req, "replace")
  func act(_ a: String) -> String? {
    if !L.actions(e).contains(a) { return "it offers no \(a)" }
    let err = L.perform(e, a)
    return err == 0 || err == AXError.cannotComplete.rawValue ? nil : "\(a) was refused (\(err))"
  }
  switch route {
  case "press": return opensMenu(e, r) ? MENU_WHY : act("AXPress")
  case "pick": return opensMenu(e, r) ? MENU_WHY : act("AXPick")
  case "confirm": return TEXT_ROLES.contains(r) || r == "AXButton" ? act("AXConfirm") : "it offers no AXConfirm"
  case "open": return act("AXOpen")
  case "select":
    if !L.settable(e, "AXSelected") { return "it cannot be selected" }
    let err = L.set(e, "AXSelected", true)
    return err == 0 ? nil : "AXSelected was refused (\(err))"
  case "expand":
    guard let d = L.get(e, "AXDisclosing") as? Bool, L.settable(e, "AXDisclosing") else { return "it has nothing to expand" }
    let err = L.set(e, "AXDisclosing", !d)
    return err == 0 ? nil : "AXDisclosing was refused (\(err))"
  case "seltext":
    // Chrome and Brave take this for a page's field and do nothing with it (measured).
    if L.engine(L.pid(e)) == .browser && inWeb(e) { return "a page's field takes no text at its caret from outside" }
    // Typing at the end of what the field holds, the way a keyboard would: the caret put there (or all
    // of it chosen, to replace it) and the text put in its place. An editor that keeps its own model of
    // the text hears this as typing, which a field whose whole value is set does not always.
    if !L.settable(e, "AXSelectedText") { return "it takes no text at its caret" }
    if !L.settable(e, "AXSelectedTextRange") { return "its caret cannot be put at its end" }
    let len: Int
    if let n = L.get(e, "AXNumberOfCharacters") as? Double { len = Int(n) } else { len = ((L.get(e, "AXValue") as? String) ?? "" as String).utf16.count }
    if L.set(e, "AXSelectedTextRange", NSRange(location: replace ? 0 : len, length: replace ? len : 0)) != 0 { return "its caret could not be put at its end" }
    let err = L.set(e, "AXSelectedText", text)
    return err == 0 ? nil : "AXSelectedText was refused (\(err))"
  case "value":
    if !L.settable(e, "AXValue") { return "its text cannot be set" }
    var now = text
    if !replace {
      if pw { if own0 != "#0" { return "a password field that is not empty can only be typed into with a keyboard" } }
      else {
        var held = own0 ?? ""
        if let t = Helper.typed[Helper.idOf(e)], t.before == held, let w = windowOf(e), isCovered(w) { held = t.now }
        now = held + text
      }
    }
    let err = L.set(e, "AXValue", now)
    if err == 0 && !pw && inWeb(e) { Helper.typed[Helper.idOf(e)] = (own0 ?? "", now) }
    return err == 0 ? nil : "AXValue was refused (\(err))"
  case "keys":
    // Only a key the element itself offers as an action: Enter as AXConfirm, Esc as AXCancel. A key
    // posted to an app in the background would go to whatever has the person's keyboard instead.
    for k in strings(req, "keys") {
      let a = ["enter": "AXConfirm", "return": "AXConfirm", "escape": "AXCancel", "esc": "AXCancel"][k.lowercased()]
      guard let a else { return "\(k) cannot be pressed in the background on a Mac" }
      if let why = act(a) { return why }
    }
    return nil
  default:
    return "there is no such way on a Mac: \(route)"
  }
}
// What the app shows, as one string to compare: its windows, the window's title and its focus, and up
// to 300 of its elements' roles, names, states and values. Kept in memory and never sent anywhere.
func snapshot(_ pid: pid_t, _ top: El?) -> String {
  let app = L.appElement(pid)
  var s = (L.get(app, "AXWindows") as? [Any] ?? []).map { String(L.windowId($0 as El)) }.sorted().joined(separator: ",")
  if let t = top { s += "|" + ((L.get(t, "AXTitle") as? String) ?? "") }
  if let f = L.get(app, "AXFocusedUIElement") { s += "|f" + String(L.hash(f as El)) }
  guard let t = top else { return s }
  var queue: [El] = [t], n = 0
  while !queue.isEmpty && n < 300 {
    let e = queue.removeFirst(); n += 1
    let r = role(L, e), sub = (L.get(e, "AXSubrole") as? String) ?? ""
    s += "|" + r + ":" + nameOf(e, r) + ":" + sval(L.get(e, "AXEnabled"))
    if !isPassword(r, sub) { s += ":" + clip(sval(L.get(e, "AXValue")), 200) } else { s += ":#" + sval(L.get(e, "AXNumberOfCharacters")) }
    s += ":" + sval(L.get(e, "AXSelected")) + sval(L.get(e, "AXDisclosing"))
    queue.append(contentsOf: L.children(e, 100))
  }
  return s
}
func effect(_ route: String, _ e: El, _ r: String, _ req: Req, _ pw: Bool, _ own0: String?, _ snap0: String, _ pid: pid_t, _ top: El?) -> String? {
  if let o0 = own0 {
    guard let o1 = ownState(e, route, r, pw), o1 != o0 else { return nil }
    if route == "select" { return o1 == "1" ? "done" : nil }
    if route == "value" || route == "seltext" { return tookText(req, o0, o1, pw) ? "done" : "unclear" }
    return "done"
  }
  return snapshot(pid, top) != snap0 ? "done" : nil
}
func tookText(_ req: Req, _ before: String, _ after: String, _ pw: Bool) -> Bool {
  let text = str(req, "text"), replace = bool(req, "replace")
  if pw {
    guard let b = Int(before.dropFirst()), let a = Int(after.dropFirst()) else { return false }
    return replace ? a == text.utf16.count : a == b + text.utf16.count
  }
  let t = text.replacingOccurrences(of: "\r\n", with: "\n"), got = after.replacingOccurrences(of: "\r\n", with: "\n")
  return replace ? got == t : got.utf16.count == before.replacingOccurrences(of: "\r\n", with: "\n").utf16.count + t.utf16.count && got.contains(t)
}

// ── with the person's mouse and keyboard: only on what the guard was shown ───────────────────────
func isExpected(_ e: El?, _ id: String) -> Bool {
  guard let want = Helper.byId[id] else { return false }
  var cur = e
  for _ in 0..<4 {
    guard let c = cur else { return false }
    if L.same(c, want) { return true }
    cur = L.get(c, "AXParent").map { $0 as El }
  }
  return false
}
func click(_ req: Req) throws -> [String: Any] {
  try needForeground()
  guard let x = dbl(req, "x"), let y = dbl(req, "y") else { throw Problem(code: "bad-request", text: "a click needs x and y") }
  let expect = str(req, "expect")
  try probe()
  if int(req, "handle", 0) != 0, let w = try windowArg(["handle": req["handle"] as Any], need: false) { try bring(w) }
  // THE TARGET IS READ AGAIN AT THE LAST MOMENT: a sheet that opened since, or a list that scrolled,
  // puts something else under the point.
  let now = L.hit(L.systemElement(), x, y)
  if !expect.isEmpty && !isExpected(now, expect) {
    throw Problem(code: "changed", text: "the screen changed: something else is at that point now, so nothing was clicked",
                  extra: now.map { ["now": element($0, withValue: false)] } ?? [:])
  }
  let before = L.cursor()
  W.lock.lock(); let f0 = W.fought; W.lock.unlock()
  let right = str(req, "button") == "right"
  let times: Int64 = bool(req, "double") ? 2 : 1
  let p = CGPoint(x: x, y: y)
  L.postMouse(.mouseMoved, p, right: right, clicks: 0)
  for i in 1...times {
    L.postMouse(right ? .rightMouseDown : .leftMouseDown, p, right: right, clicks: i)
    L.postMouse(right ? .rightMouseUp : .leftMouseUp, p, right: right, clicks: i)
  }
  usleep(40000)
  // The cursor goes back to the person: where they had it, or where they moved it meanwhile.
  W.lock.lock(); let fought = W.fought - f0; let last = W.last; W.lock.unlock()
  let back = fought > 0 ? last : before
  L.warp(back)
  return ["clicked": [x, y], "fought": fought, "cursor": [Double(back.x), Double(back.y)]]
}
let VK: [String: CGKeyCode] = {
  var k: [String: CGKeyCode] = ["enter": 36, "return": 36, "tab": 48, "escape": 53, "esc": 53, "space": 49, "backspace": 51, "delete": 117, "del": 117,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111]
  let letters: [Character: CGKeyCode] = ["a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34,
    "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46]
  for (c, v) in letters { k[String(c)] = v }
  return k
}()
let MODS: [String: CGEventFlags] = ["ctrl": .maskControl, "control": .maskControl, "alt": .maskAlternate, "option": .maskAlternate, "opt": .maskAlternate,
                                    "shift": .maskShift, "cmd": .maskCommand, "command": .maskCommand, "meta": .maskCommand, "win": .maskCommand]
func chord(_ c: String) throws {
  var flags: CGEventFlags = []
  var key: CGKeyCode? = nil
  for raw in c.split(separator: "+") {
    let p = raw.trimmingCharacters(in: .whitespaces).lowercased()
    if let m = MODS[p] { flags.insert(m) } else if let k = VK[p] { key = k } else { throw Problem(code: "bad-request", text: "no such key: \(p)") }
  }
  guard let k = key else { throw Problem(code: "bad-request", text: "\(c) names no key to press") }
  L.postKey(k, down: true, flags: flags, unicode: nil)
  L.postKey(k, down: false, flags: flags, unicode: nil)
}
func quiet(_ sent: Int, _ keysSent: Int, _ q: Int, _ f0: Int64, _ replaced: Bool) throws {
  W.lock.lock(); let p = W.paused, last = W.lastKeyMs, fought = W.fought - f0; W.lock.unlock()
  if p { throw paused() }
  let ago = nowMs() - last
  if last != 0 && ago < Int64(q) {
    throw Problem(code: "typing", text: "the person is typing", extra: ["sent": sent, "keysSent": keysSent, "waitMs": Int64(q) - ago, "fought": fought, "replaced": replaced])
  }
}
func typeKeys(_ req: Req) throws -> [String: Any] {
  try needForeground()
  let expect = str(req, "expect")
  let q = int(req, "quietMs", 1500)
  try probe()
  if int(req, "handle", 0) != 0, let w = try windowArg(["handle": req["handle"] as Any], need: false) { try bring(w) }
  if !expect.isEmpty {
    let f = L.get(L.systemElement(), "AXFocusedUIElement").map { $0 as El }
    if f == nil || !L.same(f!, Helper.byId[expect] ?? NSNull()) {
      guard let el = Helper.byId[expect], alive(el) else { throw Problem(code: "gone", text: "that field is no longer there: look again") }
      _ = L.set(el, "AXFocused", true)
      usleep(60000)
      let g = L.get(L.systemElement(), "AXFocusedUIElement").map { $0 as El }
      if g == nil || !L.same(g!, el) { throw Problem(code: "changed", text: "the focus could not be put on that field, so nothing was typed") }
    }
  }
  W.lock.lock(); let f0 = W.fought; W.lock.unlock()
  let text = str(req, "text")
  let keys = strings(req, "keys")
  var replaced = false
  if bool(req, "replace") { try quiet(0, 0, q, f0, false); try chord("cmd+a"); replaced = true }
  var sentChars = 0
  for ch in text {
    try quiet(sentChars, 0, q, f0, replaced)
    let u = Array(String(ch).utf16)
    L.postKey(0, down: true, flags: [], unicode: u)
    L.postKey(0, down: false, flags: [], unicode: u)
    sentChars += 1
  }
  for (j, k) in keys.enumerated() { try quiet(sentChars, j, q, f0, replaced); try chord(k) }
  W.lock.lock(); let fought = W.fought - f0; W.lock.unlock()
  return ["typed": sentChars, "keys": keys.count, "fought": fought, "replaced": replaced]
}

// The person's own hand, as the tap would hear it, for a check: the same procedure the tap calls, on
// the path a hand on the mouse or the keyboard takes. A real helper answers it only in a self-test.
func simulate(_ req: Req) throws -> [String: Any] {
  if !L.fake && !Helper.selfTest { throw Problem(code: "bad-request", text: "simulate is for a self-test") }
  switch str(req, "kind") {
  case "esc": W.seen(key: true, ours: false, keycode: 53, down: true, at: L.cursor())
  case "key": W.seen(key: true, ours: false, keycode: 0, down: true, at: L.cursor())
  case "mouse": W.seen(key: false, ours: false, keycode: 0, down: false, at: CGPoint(x: dbl(req, "x") ?? 0, y: dbl(req, "y") ?? 0))
  case "window", "cover":
    guard let f = L as? FakeLayer else { throw Problem(code: "bad-request", text: "simulate \(str(req, "kind")) is for the stand-in") }
    f.simulate(req)
  default: throw Problem(code: "bad-request", text: "simulate esc, key or mouse")
  }
  return state()
}

// ── the entry ────────────────────────────────────────────────────────────────────────────────────
let out = FileHandle.standardOutput
func emit(_ d: [String: Any]) { out.write(Data((asciiJSON(d) + "\n").utf8)) }

func serve() {
  Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
      let t = line.trimmingCharacters(in: .whitespaces)
      if t.isEmpty { continue }
      guard let req = (try? JSONSerialization.jsonObject(with: Data(t.utf8))) as? Req else { continue }
      var ans: [String: Any]
      do { ans = try handle(req); ans["ok"] = true }
      catch let p as Problem { ans = ["ok": false, "error": p.code, "text": p.text].merging(p.extra) { a, _ in a } }
      catch { ans = ["ok": false, "error": "failed", "text": "\(error)"] }
      ans["id"] = req["id"] ?? NSNull()
      emit(ans)
    }
    _ = release()
    for p in Helper.manual { _ = L.set(L.appElement(p), "AXManualAccessibility", false) }
    exit(0)
  }
  if L.fake { dispatchMain() }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  app.run()
}

let argv = CommandLine.arguments
Helper.selfTest = argv.contains("--self-test")
if argv.contains("--status") {
  emit(status()); exit(0)
} else if let i = argv.firstIndex(of: "--request") {
  // Only ever from the owner's own button (lib/ghosts.mjs screenSetup): macOS then lists this app
  // under the switch, and may ask the owner in a box of its own. Nothing here turns a switch on.
  let which = i + 1 < argv.count ? argv[i + 1] : "both"
  if !L.fake {
    if which != "recording" && !L.trusted() { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
    if which != "accessibility" && !L.recording() { _ = CGRequestScreenCaptureAccess() }
  }
  emit(status()); exit(0)
} else if argv.contains("--serve") {
  serve()
} else {
  FileHandle.standardError.write(Data("usage: ghost-screen --serve | --status | --request accessibility|recording\n".utf8))
  exit(2)
}
