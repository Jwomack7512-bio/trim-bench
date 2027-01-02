#!/usr/bin/env python3
"""Build the Trim Bench Windows installers into dist/.

    python installer/build.py

Makes
  dist/TrimBench-<version>-Setup.exe    one file: double-click to install
  dist/TrimBench-<version>-Windows.zip  the same thing as a zip with "Install Trim Bench.cmd"

The .exe is a self-extracting package made with IExpress, which ships with Windows.
Both carry the official embeddable Python (downloaded once from python.org into
installer/.cache), so the installed app needs nothing else on the PC.
Use --no-python for a small package that relies on the PC's own Python.

Neither file is code-signed, so Windows SmartScreen may ask "Run anyway" the first time.
"""

import os
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
import zlib

VERSION = "4.1"
# The official "embeddable" Python from python.org is bundled so Trim Bench's helper
# (YouTube, saving into folders) runs on PCs without Python.
PYTHON_VERSION = "3.14.11"
PYTHON_URL = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INST = os.path.join(ROOT, "installer")
DIST = os.path.join(ROOT, "dist")

PAYLOAD = [  # (path in repo, path in package)
    ("app", "app"),
    ("trim_bench.py", "trim_bench.py"),
    ("Trim Bench.pyw", "Trim Bench.pyw"),
    ("README.md", "README.md"),
    ("installer/install.ps1", "install.ps1"),
    ("installer/uninstall.ps1", "uninstall.ps1"),
    ("installer/trim-bench.ico", "trim-bench.ico"),
    ("installer/Install Trim Bench.cmd", "Install Trim Bench.cmd"),
]


# ------------------------------------------------------------------- icon
def _png(size, pixels):
    raw = b"".join(b"\x00" + bytes(pixels[y * size * 4:(y + 1) * size * 4]) for y in range(size))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def _render(size):
    """The app logo (see app/icon.svg) drawn in a 24x24 box, 4x4 supersampled."""
    teal = (29, 122, 101)
    bars = [(6, 12, 12), (8.5, 9, 15), (11, 6.5, 17.5), (13.5, 9.5, 14.5), (16, 8, 16), (18.5, 11, 13)]

    def in_rect(x, y):
        r, lo, hi = 5.0, 1.0, 23.0
        if not (lo <= x <= hi and lo <= y <= hi):
            return False
        cx = min(max(x, lo + r), hi - r)
        cy = min(max(y, lo + r), hi - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

    def in_bar(x, y):
        for bx, y0, y1 in bars:
            cy = min(max(y, y0), y1)
            if (x - bx) ** 2 + (y - cy) ** 2 <= 0.95 ** 2:
                return True
        return False

    px, n = [], 4
    for j in range(size):
        for i in range(size):
            a = w = 0
            for sj in range(n):
                for si in range(n):
                    x = (i + (si + 0.5) / n) * 24 / size
                    y = (j + (sj + 0.5) / n) * 24 / size
                    if in_rect(x, y):
                        a += 1
                        if in_bar(x, y):
                            w += 1
            cov, wf = a / (n * n), (w / a if a else 0)
            px += [round(teal[k] * (1 - wf) + 255 * wf) for k in range(3)] + [round(cov * 255)]
    return px


def make_icon(path):
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    images = [_png(s, _render(s)) for s in sizes]
    head = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, img in zip(sizes, images):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    with open(path, "wb") as fh:
        fh.write(head + entries + b"".join(images))


# ------------------------------------------------------------------ python
def bundled_python():
    """Download (once) and unpack the embeddable Python; check its signature."""
    cache = os.path.join(INST, ".cache")
    os.makedirs(cache, exist_ok=True)
    archive = os.path.join(cache, os.path.basename(PYTHON_URL))
    if not os.path.isfile(archive):
        print("downloading", PYTHON_URL)
        req = urllib.request.Request(PYTHON_URL, headers={"User-Agent": "TrimBench-build"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(archive + ".part", "wb") as out:
            shutil.copyfileobj(resp, out)
        os.replace(archive + ".part", archive)
    folder = os.path.join(cache, "python-" + PYTHON_VERSION)
    if not os.path.isfile(os.path.join(folder, "pythonw.exe")):
        shutil.rmtree(folder, ignore_errors=True)
        with zipfile.ZipFile(archive) as z:
            z.extractall(folder)
    # make sure these really are the Python Software Foundation's signed files
    # Windows PowerShell must load its own security module, even when a
    # PowerShell 7 parent supplied a different module path to Python.
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    env["TRIMBENCH_PYTHONW"] = os.path.join(folder, "pythonw.exe")
    ps = ("$s = Get-AuthenticodeSignature -LiteralPath $env:TRIMBENCH_PYTHONW -ErrorAction Stop; "
          "'{0}|{1}' -f $s.Status, $s.SignerCertificate.Subject")
    result = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], env=env, capture_output=True, text=True)
    if result.returncode or result.stderr:
        raise SystemExit("Unable to check the embedded Python signature: " + result.stderr.strip())
    out = result.stdout.strip()
    if not out.startswith("Valid|") or "Python Software Foundation" not in out:
        raise SystemExit("pythonw.exe in the embeddable package is not validly signed: " + out)
    print("bundling Python", PYTHON_VERSION, "(signature:", out.split("|")[1].split(",")[0] + ")")
    return folder


# ---------------------------------------------------------------- packages
def build_zip(path, python_dir=None):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        if python_dir:
            for base, _, files in os.walk(python_dir):
                for f in files:
                    p = os.path.join(base, f)
                    z.write(p, ("python/" + os.path.relpath(p, python_dir)).replace("\\", "/"))
        for src, dst in PAYLOAD:
            full = os.path.join(ROOT, src)
            if os.path.isdir(full):
                for base, _, files in os.walk(full):
                    for f in files:
                        p = os.path.join(base, f)
                        z.write(p, os.path.join(dst, os.path.relpath(p, full)).replace("\\", "/"))
            else:
                z.write(full, dst)


SED = r"""[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName={target}
FriendlyName=Trim Bench Setup
AppLaunched=cmd /c setup.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=cmd /c setup.cmd
UserQuietInstCmd=cmd /c setup.cmd
FILE0="setup.cmd"
FILE1="install.ps1"
FILE2="payload.zip"
[SourceFiles]
SourceFiles0={stage}\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
"""

SETUP_CMD = ('@echo off\r\n'
             'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0install.ps1"\r\n')


def build_exe(target, zip_path):
    iexpress = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "iexpress.exe")
    if not os.path.isfile(iexpress):
        print("IExpress not found; skipping the .exe")
        return False
    stage = tempfile.mkdtemp(prefix="trimbench-exe-")
    try:
        shutil.copy(zip_path, os.path.join(stage, "payload.zip"))
        shutil.copy(os.path.join(INST, "install.ps1"), os.path.join(stage, "install.ps1"))
        with open(os.path.join(stage, "setup.cmd"), "w", newline="") as fh:
            fh.write(SETUP_CMD)
        sed = os.path.join(stage, "setup.sed")
        with open(sed, "w", encoding="mbcs", newline="\r\n") as fh:
            fh.write(SED.format(target=target, stage=stage))
        if os.path.exists(target):
            os.remove(target)
        subprocess.run([iexpress, "/N", "/Q", sed], check=True)
        return os.path.isfile(target)
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def main():
    os.makedirs(DIST, exist_ok=True)
    ico = os.path.join(INST, "trim-bench.ico")
    if not os.path.isfile(ico) or "--icon" in sys.argv:
        make_icon(ico)
        print("made", ico)
    python_dir = None if "--no-python" in sys.argv else bundled_python()
    zip_path = os.path.join(DIST, f"TrimBench-{VERSION}-Windows.zip")
    build_zip(zip_path, python_dir)
    print("made", zip_path, os.path.getsize(zip_path) // 1024, "KB")
    exe = os.path.join(DIST, f"TrimBench-{VERSION}-Setup.exe")
    if build_exe(exe, zip_path):
        print("made", exe, os.path.getsize(exe) // 1024, "KB")


if __name__ == "__main__":
    main()
