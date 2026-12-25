"""Drive the actual Windows SEA through ConPTY, returning its terminal output."""

import _winapi as win
import ctypes as ct
from ctypes import wintypes as wt
import os
import re
import signal
import subprocess
import sys
from threading import Thread
import time


def shell():
    os.environ["PATH"] = os.path.join(os.environ["SystemRoot"], "System32")
    kernel = ct.WinDLL("kernel32", use_last_error=True)

    def modes():
        flags = []
        for fd in (-10, -11):
            value = wt.DWORD()
            check(kernel.GetConsoleMode(wt.HANDLE(win.GetStdHandle(fd)), ct.byref(value)))
            flags.append(value.value)
        print("CONSOLE_STATE", kernel.GetConsoleCP(), kernel.GetConsoleOutputCP(), *flags, flush=True)
        pids = (wt.DWORD * 64)()
        print("ATTACHED", kernel.GetConsoleProcessList(pids, 64), flush=True)

    exe = os.environ.get("PROBE_SHELL", "cmd.exe")
    args = sys.argv[2:]
    if exe.lower().endswith("cmd.exe"):
        # cmd.exe itself disables ENABLE_MOUSE_INPUT on first launch.
        subprocess.run([exe, "/d", "/c", "exit", "0"], check=True)
        command = [exe, "/d", "/c", *args]
    else:
        command = [exe, "-NoProfile", "-NoLogo", "-Command",
                   "& " + " ".join("'" + arg.replace("'", "''") + "'" for arg in args)]
    modes()
    signal.signal(signal.SIGINT, lambda *_: None)
    # Count the entire test process tree, including detached helpers.
    kernel.CreateJobObjectW.restype = wt.HANDLE
    job = wt.HANDLE(kernel.CreateJobObjectW(None, None))
    check(job)
    check(kernel.AssignProcessToJobObject(job, wt.HANDLE(-1)))
    rc = subprocess.call(command)
    accounting = (wt.DWORD * 12)()
    for _ in range(50):
        check(kernel.QueryInformationJobObject(job, 1, accounting, ct.sizeof(accounting), None))
        if accounting[10] == 1:  # ActiveProcesses, including this driver
            break
        time.sleep(0.1)
    print("ACTIVE", accounting[10], flush=True)
    win.CloseHandle(job.value)
    modes()
    print("SHELL_EXIT", rc, flush=True)


class StartupInfoEx(ct.Structure):
    # STARTUPINFOW, followed by lpAttributeList (64-bit Windows).
    _fields_ = [("cb", wt.DWORD), ("fields", ct.c_byte * 100), ("attrs", wt.LPVOID)]


class ProcessInfo(ct.Structure):
    _fields_ = [("process", wt.HANDLE), ("thread", wt.HANDLE),
                ("pid", wt.DWORD), ("tid", wt.DWORD)]


def check(result):
    if not result:
        raise ct.WinError(ct.get_last_error())


def main():
    assert ct.sizeof(wt.HANDLE) == 8
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    reader, stdin = win.CreatePipe(None, 0)
    stdout, writer = win.CreatePipe(None, 0)
    console = wt.HANDLE()
    result = kernel.CreatePseudoConsole(140 | (40 << 16), wt.HANDLE(reader),
                                        wt.HANDLE(writer), 0, ct.byref(console))
    if result:
        raise OSError(f"CreatePseudoConsole HRESULT {result:#x}")
    win.CloseHandle(reader)
    win.CloseHandle(writer)
    size = ct.c_size_t()
    kernel.InitializeProcThreadAttributeList(None, 1, 0, ct.byref(size))
    attrs = ct.create_string_buffer(size.value)
    check(kernel.InitializeProcThreadAttributeList(attrs, 1, 0, ct.byref(size)))
    check(kernel.UpdateProcThreadAttribute(attrs, 0, 0x00020016, console,
                                            ct.c_size_t(ct.sizeof(console)), None, None))
    si = StartupInfoEx(cb=ct.sizeof(StartupInfoEx), attrs=ct.addressof(attrs))
    info = ProcessInfo()
    command = ct.create_unicode_buffer(subprocess.list2cmdline(
        [sys.executable, "-B", __file__, "--child", *sys.argv[1:]]))
    if os.getenv("PROBE_SHELL") == "pwsh.exe":
        import shutil
        os.environ["PROBE_SHELL"] = shutil.which("pwsh.exe")
    transcript = bytearray()

    def drain():
        while True:
            try:
                data, _ = win.ReadFile(stdout, 65536)
            except BrokenPipeError:
                break
            if not data:
                break
            transcript.extend(data)

    pump = Thread(target=drain, daemon=True)
    pump.start()
    try:
        # The test runner pipes its stdout. Don't pass these redirects on to
        # the console process, even when bInheritHandles is false.
        saved = {fd: win.GetStdHandle(fd) for fd in (-10, -11, -12)}
        try:
            for fd in saved:
                check(kernel.SetStdHandle(fd, None))
            check(kernel.CreateProcessW(None, command, None, None, False, 0x80000, None,
                                        None, ct.byref(si), ct.byref(info)))
        finally:
            for fd, handle in saved.items():
                check(kernel.SetStdHandle(fd, wt.HANDLE(handle)))
        def wait_for(*markers, start=0, timeout=60):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                screen = re.sub(rb"\x1b\[[0-?]*[ -/]*[@-~]", b"", bytes(transcript[start:]))
                for marker in markers:
                    if marker.encode() in screen:
                        return marker
                if win.WaitForSingleObject(info.process, 80) == win.WAIT_OBJECT_0:
                    return None
            raise TimeoutError(str(markers))

        def enter(text):
            if text:
                win.WriteFile(stdin, text.encode())
                time.sleep(0.25)
            win.WriteFile(stdin, b"\r")

        ready = "Type your message"
        if os.getenv("PROBE_FLOW") == "setup":
            wait_for("SHELL_EXIT", timeout=120)
            return
        if wait_for("Trust folder", ready, "Sign in to get started", timeout=120) == "Trust folder":
            # Only the disposable test workspace can be trusted here.
            assert os.path.basename(os.getcwd()) == "work"
            assert os.path.basename(os.path.dirname(os.getcwd())).startswith("slim-tui-")
            time.sleep(0.25)
            enter("")
            wait_for(ready)
        time.sleep(0.6)
        for prompt, reply in [("hi", "TUI_REPLY_OK"), ("你好世界", "TUI_CHINESE_OK")]:
            start = len(transcript)
            enter(prompt)
            wait_for(reply, start=start)
            # A streamed reply can be visible while the composer is still busy.
            # Wait for the app's ready title before typing the next command.
            offset = transcript.index(reply.encode(), start) + len(reply)
            wait_for(" | Ready", start=offset)
            time.sleep(0.3)
        if os.getenv("PROBE_FLOW") == "anthropic":
            for cmd, marker in [("/help", "Keyboard Shortcuts"), ("/model", "Select Model")]:
                start = len(transcript)
                enter(cmd)
                wait_for(marker, start=start)
                time.sleep(0.3)
                win.WriteFile(stdin, b"\x1b")
                time.sleep(0.8)
            enter("/compact")
            wait_for("Conversation compacted")
            time.sleep(0.6)
            start = len(transcript)
            enter("/clear")
            wait_for(ready, start=start)
            time.sleep(0.5)
            enter("after-clear-probe")
            wait_for("NEW_CONVERSATION_OK")
            time.sleep(0.6)
        if os.getenv("PROBE_FLOW") == "openai":
            win.WriteFile(stdin, b"\x03")
            time.sleep(0.45)
            if win.WaitForSingleObject(info.process, 0) == win.WAIT_TIMEOUT:
                win.WriteFile(stdin, b"\x03")
        else:
            enter("/exit")
        wait_for("SHELL_EXIT")
    finally:
        if info.process:
            if win.WaitForSingleObject(info.process, 3000) == win.WAIT_TIMEOUT:
                win.TerminateProcess(info.process, 0)
                win.WaitForSingleObject(info.process, 5000)
            win.CloseHandle(info.thread)
            win.CloseHandle(info.process)
        kernel.DeleteProcThreadAttributeList(attrs)
        kernel.ClosePseudoConsole(console)
        win.CloseHandle(stdin)
        pump.join(timeout=2)
        win.CloseHandle(stdout)
        sys.stdout.buffer.write(transcript)


if __name__ == "__main__":
    if sys.argv[1] == "--child":
        shell()
    else:
        main()
