const __cx_import_meta_url = require('node:url').pathToFileURL(__filename).href;
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// server/engine/consoleHelper.ts
var consoleHelper_exports = {};
__export(consoleHelper_exports, {
  HELPER_FLAG: () => HELPER_FLAG,
  WRITE_ATTEMPTS: () => WRITE_ATTEMPTS,
  createHelperState: () => createHelperState,
  createWin32Loader: () => createWin32Loader,
  handleLine: () => handleLine,
  handleRequest: () => handleRequest,
  isHelperEntry: () => isHelperEntry,
  isInvalidHandle: () => isInvalidHandle,
  release: () => release,
  runHelper: () => runHelper
});
module.exports = __toCommonJS(consoleHelper_exports);
var import_node_module = require("node:module");
var import_node_readline = require("node:readline");

// server/engine/consoleRecords.ts
var RECORD_SIZE = 20;
var KEY_EVENT = 1;
var SHIFT_PRESSED = 16;
var LEFT_CTRL_PRESSED = 8;
var LEFT_ALT_PRESSED = 2;
var VK_RETURN = 13;
var VK_ESCAPE = 27;
var NAMED = {
  esc: { vk: VK_ESCAPE, char: 27 },
  enter: { vk: VK_RETURN, char: 13 }
};
function named(key, layout) {
  const { vk, char } = NAMED[key];
  return { vk, scan: layout.mapVirtualKey(vk), char, ctrl: 0 };
}
function stroke(code, layout) {
  if (code === 13) return named("enter", layout);
  if (code === 27) return named("esc", layout);
  if (code === 10) return { vk: VK_RETURN, scan: layout.mapVirtualKey(VK_RETURN), char: 10, ctrl: 0 };
  const r = layout.vkKeyScan(code) & 65535;
  if (r === 65535) return { vk: 0, scan: 0, char: code, ctrl: 0 };
  const vk = r & 255;
  const mods = r >> 8;
  let ctrl = 0;
  if (mods & 1) ctrl |= SHIFT_PRESSED;
  if (mods & 2) ctrl |= LEFT_CTRL_PRESSED;
  if (mods & 4) ctrl |= LEFT_ALT_PRESSED;
  return { vk, scan: layout.mapVirtualKey(vk), char: code, ctrl };
}
function encode(strokes) {
  const buf = Buffer.alloc(strokes.length * 2 * RECORD_SIZE);
  strokes.forEach((s, i) => {
    for (const down of [true, false]) {
      const o = (i * 2 + (down ? 0 : 1)) * RECORD_SIZE;
      buf.writeUInt16LE(KEY_EVENT, o);
      buf.writeInt32LE(down ? 1 : 0, o + 4);
      buf.writeUInt16LE(1, o + 8);
      buf.writeUInt16LE(s.vk, o + 10);
      buf.writeUInt16LE(s.scan, o + 12);
      buf.writeUInt16LE(s.char, o + 14);
      buf.writeUInt32LE(s.ctrl, o + 16);
    }
  });
  return buf;
}
function textRecords(text, layout) {
  const strokes = [];
  for (let i = 0; i < text.length; i++) strokes.push(stroke(text.charCodeAt(i), layout));
  return encode(strokes);
}
function keyRecords(key, layout) {
  return encode([named(key, layout)]);
}

// server/engine/consoleHelper.ts
var WRITE_ATTEMPTS = 20;
function createHelperState() {
  return { pid: null, conin: null, conout: null };
}
var fail = (error, win32) => win32 === void 0 ? { ok: false, error } : { ok: false, error, win32 };
function safeClose(win32, h) {
  try {
    win32.closeHandle(h);
  } catch {
  }
}
function closeHandles(win32, state) {
  if (state.conin !== null) safeClose(win32, state.conin);
  if (state.conout !== null) safeClose(win32, state.conout);
  state.pid = state.conin = state.conout = null;
}
function release(win32, state) {
  closeHandles(win32, state);
  win32.freeConsole();
}
function withPending(win32, h) {
  const pending = win32.pendingInput(h);
  return pending === null ? { ok: true } : { ok: true, pending };
}
function attach(win32, state, pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return fail("bad pid");
  closeHandles(win32, state);
  win32.freeConsole();
  if (!win32.attachConsole(pid)) return fail("attach failed", win32.lastError());
  const conin = win32.openConsole("CONIN$");
  if (conin === null) {
    const code = win32.lastError();
    win32.freeConsole();
    return fail("CONIN$ open failed", code);
  }
  const conout = win32.openConsole("CONOUT$");
  if (conout === null) {
    const code = win32.lastError();
    safeClose(win32, conin);
    win32.freeConsole();
    return fail("CONOUT$ open failed", code);
  }
  Object.assign(state, { pid, conin, conout });
  return withPending(win32, conin);
}
function write(win32, h, records) {
  const count = records.length / RECORD_SIZE;
  let written = 0;
  for (let attempt = 0; written < count && attempt < WRITE_ATTEMPTS; attempt++) {
    const n = win32.writeConsoleInput(h, records.subarray(written * RECORD_SIZE));
    if (n === null) return { ...fail("write failed", win32.lastError()), written };
    written += n;
  }
  if (written < count) return { ...fail(`short write ${written}/${count}`), written };
  return { ...withPending(win32, h), written };
}
function screen(win32, h) {
  const info = win32.screenInfo(h);
  if (!info) return fail("screen info failed", win32.lastError());
  const rows = [];
  for (let y = info.top; y <= info.bottom; y++) {
    const row = win32.readRow(h, y, info.width);
    if (row === null) return fail("screen read failed", win32.lastError());
    rows.push(row.trimEnd());
  }
  return { ok: true, rows };
}
function handleRequest(win32, state, req) {
  if (typeof req !== "object" || req === null || Array.isArray(req)) return fail("bad request");
  const r = req;
  const op = r.op;
  if (op === "attach") return attach(win32, state, r.pid);
  if (op === "detach") {
    release(win32, state);
    return { ok: true };
  }
  if (op !== "keys" && op !== "key" && op !== "screen") return fail(`unknown op: ${String(op)}`);
  if (state.conin === null || state.conout === null) return fail("not attached");
  if (op === "screen") return screen(win32, state.conout);
  if (op === "keys") {
    if (typeof r.text !== "string") return fail("bad text");
    return write(win32, state.conin, textRecords(r.text, win32));
  }
  if (r.key !== "esc" && r.key !== "enter") return fail("bad key");
  return write(win32, state.conin, keyRecords(r.key, win32));
}
function handleLine(win32, state, line) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return { reply: fail("bad json"), exit: false };
  }
  try {
    const reply = handleRequest(win32, state, req);
    return { reply, exit: req?.op === "detach" };
  } catch (e) {
    return { reply: fail(e instanceof Error ? e.message : String(e)), exit: false };
  }
}
async function runHelper(io) {
  const loaded = io.load();
  if ("error" in loaded) {
    await io.write(JSON.stringify(fail(loaded.error)));
    return io.exit(1);
  }
  const { win32 } = loaded;
  const state = createHelperState();
  const rl = (0, import_node_readline.createInterface)({ input: io.input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const { reply, exit } = handleLine(win32, state, line);
    await io.write(JSON.stringify(reply));
    if (exit) {
      rl.close();
      return io.exit(0);
    }
  }
  release(win32, state);
  io.exit(0);
}
var GENERIC_READ_WRITE = 3221225472;
var FILE_SHARE_READ_WRITE = 3;
var OPEN_EXISTING = 3;
var CSBI_SIZE = 22;
var INVALID_HANDLES = /* @__PURE__ */ new Set([0n, -1n, 2n ** 64n - 1n, 0xffffffffn]);
function isInvalidHandle(raw) {
  if (raw === null || raw === void 0) return true;
  if (typeof raw !== "number" && typeof raw !== "bigint") return true;
  if (typeof raw === "number" && !Number.isInteger(raw)) return true;
  return INVALID_HANDLES.has(BigInt(raw));
}
function bindKoffi(koffi) {
  const k32 = koffi.load("kernel32.dll");
  const u32 = koffi.load("user32.dll");
  koffi.struct("COORD", { X: "int16_t", Y: "int16_t" });
  const FreeConsole = k32.func("int __stdcall FreeConsole()");
  const AttachConsole = k32.func("int __stdcall AttachConsole(uint32_t pid)");
  const CreateFileW = k32.func(
    "intptr_t __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *sa, uint32_t disp, uint32_t flags, void *tmpl)"
  );
  const CloseHandle = k32.func("int __stdcall CloseHandle(intptr_t h)");
  const WriteConsoleInputW = k32.func("int __stdcall WriteConsoleInputW(intptr_t h, void *recs, uint32_t n, _Out_ uint32_t *written)");
  const GetNumberOfConsoleInputEvents = k32.func("int __stdcall GetNumberOfConsoleInputEvents(intptr_t h, _Out_ uint32_t *n)");
  const GetConsoleScreenBufferInfo = k32.func("int __stdcall GetConsoleScreenBufferInfo(intptr_t h, void *info)");
  const ReadConsoleOutputCharacterW = k32.func(
    "int __stdcall ReadConsoleOutputCharacterW(intptr_t h, void *buf, uint32_t len, COORD pos, _Out_ uint32_t *read)"
  );
  const GetLastError = k32.func("uint32_t __stdcall GetLastError()");
  const VkKeyScanW = u32.func("int16_t __stdcall VkKeyScanW(uint16_t ch)");
  const MapVirtualKeyW = u32.func("uint32_t __stdcall MapVirtualKeyW(uint32_t code, uint32_t mapType)");
  return {
    freeConsole: () => FreeConsole() !== 0,
    attachConsole: (pid) => AttachConsole(pid) !== 0,
    openConsole: (name) => {
      const h = CreateFileW(name, GENERIC_READ_WRITE, FILE_SHARE_READ_WRITE, null, OPEN_EXISTING, 0, null);
      return isInvalidHandle(h) ? null : Number(h);
    },
    closeHandle: (h) => void CloseHandle(h),
    writeConsoleInput: (h, recs) => {
      const out = [0];
      return WriteConsoleInputW(h, recs, recs.length / RECORD_SIZE, out) !== 0 ? out[0] : null;
    },
    pendingInput: (h) => {
      const out = [0];
      return GetNumberOfConsoleInputEvents(h, out) !== 0 ? out[0] : null;
    },
    screenInfo: (h) => {
      const b = Buffer.alloc(CSBI_SIZE);
      if (GetConsoleScreenBufferInfo(h, b) === 0) return null;
      return { width: b.readInt16LE(0), top: b.readInt16LE(12), bottom: b.readInt16LE(16) };
    },
    readRow: (h, y, width) => {
      const b = Buffer.alloc(width * 2);
      const out = [0];
      if (ReadConsoleOutputCharacterW(h, b, width, { X: 0, Y: y }, out) === 0) return null;
      return b.toString("utf16le", 0, out[0] * 2);
    },
    lastError: () => GetLastError(),
    vkKeyScan: (code) => VkKeyScanW(code),
    mapVirtualKey: (vk) => MapVirtualKeyW(vk, 0)
  };
}
function createWin32Loader(req, platform = process.platform) {
  return () => {
    if (platform !== "win32") return { error: "not windows" };
    let koffi;
    try {
      const mod = req("koffi");
      koffi = mod.default ?? mod;
    } catch {
      return { error: "koffi missing" };
    }
    try {
      return { win32: bindKoffi(koffi) };
    } catch (e) {
      return { error: `win32 bind failed: ${e instanceof Error ? e.message : String(e)}` };
    }
  };
}
var HELPER_FLAG = "--cx-console-helper";
function isHelperEntry(argv = process.argv) {
  return argv.includes(HELPER_FLAG);
}
if (isHelperEntry()) {
  void runHelper({
    load: createWin32Loader((id) => (0, import_node_module.createRequire)(__cx_import_meta_url)(id)),
    input: process.stdin,
    write: (line) => new Promise((done) => process.stdout.write(`${line}
`, () => done())),
    exit: (code) => process.exit(code)
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  HELPER_FLAG,
  WRITE_ATTEMPTS,
  createHelperState,
  createWin32Loader,
  handleLine,
  handleRequest,
  isHelperEntry,
  isInvalidHandle,
  release,
  runHelper
});
