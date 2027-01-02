#!/usr/bin/env python3
"""Trim Bench desktop helper.

Serves the Trim Bench app on 127.0.0.1, opens it in a chromeless Edge/Chrome
window, fetches audio from YouTube links with yt-dlp, and saves exported songs
straight into a folder.  Standard library only (Python 3.8+).

    pythonw trim_bench.py            start (or focus) Trim Bench
    python  trim_bench.py --dev      keep running with no window, log to console
    python  trim_bench.py --no-window   normal helper (quits when the last window closes), no window
"""

import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

VERSION = "4.1"
DEFAULT_PORT = 47815
HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.join(HERE, "app")
TOOLS_DIR = os.path.join(HERE, "tools")
CACHE_DIR = os.path.join(HERE, "cache")
CONFIG_PATH = os.path.join(HERE, "config.json")
LOG_PATH = os.path.join(HERE, "trim-bench.log")
YTDLP_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
DENO_URL = "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TOKEN = secrets.token_urlsafe(24)
ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json",
    ".m4a": "audio/mp4",
    ".mp4": "video/mp4",
    ".webm": "audio/webm",
    ".opus": "audio/ogg",
    ".ogg": "audio/ogg",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
}

# --------------------------------------------------------------------- logging
_log_lock = threading.Lock()


def log(msg):
    line = time.strftime("%H:%M:%S ") + str(msg)
    with _log_lock:
        if sys.stderr is not None:
            try:
                print(line, file=sys.stderr)
            except Exception:
                pass
        try:
            with open(LOG_PATH, "a", encoding="utf-8") as fh:
                fh.write(line + "\n")
        except Exception:
            pass


# ---------------------------------------------------------------------- config
def default_output_dir():
    return os.path.join(os.path.expanduser("~"), "Music", "Trim Bench")


def load_config():
    cfg = {"output_dir": default_output_dir()}
    try:
        with open(CONFIG_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            cfg.update({k: v for k, v in data.items() if isinstance(v, str)})
    except (OSError, ValueError):
        pass
    return cfg


def save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
    os.replace(tmp, CONFIG_PATH)


CONFIG = load_config()

# ------------------------------------------------------------------- utilities
WIN_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}


def clean_name(text, fallback):
    """Make one safe Windows path component out of arbitrary text."""
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", str(text or ""))
    s = re.sub(r"\s+", " ", s).strip().strip(".").strip()
    s = s[:120].rstrip(". ")
    if not s:
        s = fallback
    if s.split(".")[0].upper() in WIN_RESERVED:
        s = "_" + s
    return s


def find_ytdlp():
    local = os.path.join(TOOLS_DIR, "yt-dlp.exe")
    if os.path.isfile(local):
        return [local]
    found = shutil.which("yt-dlp")
    if found:
        return [found]
    return None


def js_runtime():
    """yt-dlp needs a JavaScript runtime to read YouTube pages: the Deno copy that
    Trim Bench downloads into tools/, else Deno or Node.js already on this PC."""
    local = os.path.join(TOOLS_DIR, "deno.exe")
    if os.path.isfile(local):
        return "deno", ["--js-runtimes", "deno:" + local]
    if shutil.which("deno"):
        return "deno", []
    if shutil.which("node"):
        return "node", ["--js-runtimes", "node"]
    return None, []


_version_cache = {}


def tool_version(cmd, refresh=False):
    key = tuple(cmd)
    if not refresh and key in _version_cache:
        return _version_cache[key]
    try:
        out = subprocess.run(cmd + ["--version"], capture_output=True, timeout=60,
                             creationflags=NO_WINDOW)
        ver = out.stdout.decode("utf-8", "replace").strip().splitlines()[0] if out.returncode == 0 else None
    except Exception as exc:  # noqa: BLE001
        log(f"version check failed for {cmd}: {exc}")
        ver = None
    _version_cache[key] = ver
    return ver


def clean_cache(max_age_hours=48):
    if not os.path.isdir(CACHE_DIR):
        return
    cutoff = time.time() - max_age_hours * 3600
    for name in os.listdir(CACHE_DIR):
        path = os.path.join(CACHE_DIR, name)
        try:
            if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                os.remove(path)
        except OSError:
            pass


# ------------------------------------------------------------------------ jobs
class Job:
    def __init__(self, kind):
        self.id = uuid.uuid4().hex[:12]
        self.kind = kind
        self.state = "running"  # running | done | error | cancelled
        self.phase = "Starting"
        self.percent = None
        self.detail = ""
        self.error = ""
        self.result = None
        self.proc = None
        self.tail = []

    def view(self):
        return {"id": self.id, "kind": self.kind, "state": self.state, "phase": self.phase,
                "percent": self.percent, "detail": self.detail, "error": self.error,
                "result": self.result}

    def fail(self, msg):
        if self.state == "running":
            self.state = "error"
            self.error = msg
        log(f"job {self.id} ({self.kind}) failed: {msg}")


JOBS = {}
JOBS_LOCK = threading.Lock()


def new_job(kind, target, *args):
    job = Job(kind)
    with JOBS_LOCK:
        JOBS[job.id] = job

    def runner():
        try:
            target(job, *args)
        except Exception as exc:  # noqa: BLE001
            job.fail(str(exc) or exc.__class__.__name__)

    threading.Thread(target=runner, daemon=True).start()
    return job


def jobs_busy():
    with JOBS_LOCK:
        return any(j.state == "running" for j in JOBS.values())


def run_lines(job, args):
    """Run a command, feeding each output line to the caller. Returns the exit code."""
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    job.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, env=env, creationflags=NO_WINDOW)
    for raw in job.proc.stdout:
        line = ANSI.sub("", raw.decode("utf-8", "replace")).rstrip()
        if not line:
            continue
        job.tail = (job.tail + [line])[-30:]
        yield line
    job.proc.wait()
    return


def fetch_media(job, url):
    exe = find_ytdlp()
    if not exe:
        raise RuntimeError("yt-dlp is not installed yet")
    os.makedirs(CACHE_DIR, exist_ok=True)
    _, js_args = js_runtime()
    args = exe + [
        "--newline", "--no-playlist", "--no-mtime", "--encoding", "utf-8",
        "-f", "bestaudio[ext=webm]/bestaudio/best",  # Opus/WebM: very long uploads can be opened in pieces
        "--write-info-json",
        "--progress-template",
        "download:TBPROG %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "-o", os.path.join(CACHE_DIR, job.id + ".%(ext)s"),
    ] + js_args + ["--", url]
    log("yt-dlp " + " ".join(args[1:]))
    job.phase = "Looking up the video"
    errors = []
    for line in run_lines(job, args):
        if line.startswith("TBPROG "):
            pct, speed, eta = (line[7:].split("|") + ["", "", ""])[:3]
            job.phase = "Downloading audio"
            try:
                job.percent = float(pct.strip().rstrip("%"))
            except ValueError:
                pass
            speed, eta = speed.strip(), eta.strip()
            bits = [b for b in (speed if speed and "N/A" not in speed else "",
                                (eta + " left") if eta and "N/A" not in eta and "Unknown" not in eta else "") if b]
            job.detail = " · ".join(bits)
        elif line.startswith("ERROR:"):
            errors.append(line[6:].strip())
        elif line.startswith("[info]") and "Downloading" in line:
            job.phase = "Starting download"
        if job.state == "cancelled":
            break
    code = job.proc.wait()
    if job.state == "cancelled":
        return
    if code != 0:
        msg = errors[-1] if errors else (job.tail[-1] if job.tail else f"yt-dlp exited with code {code}")
        raise RuntimeError(msg)

    media = None
    for name in os.listdir(CACHE_DIR):
        if name.startswith(job.id + ".") and not name.endswith((".json", ".part", ".ytdl", ".tmp")):
            media = os.path.join(CACHE_DIR, name)
    if not media:
        raise RuntimeError("yt-dlp finished but no audio file was written")
    info = {}
    try:
        with open(os.path.join(CACHE_DIR, job.id + ".info.json"), encoding="utf-8") as fh:
            info = json.load(fh)
    except (OSError, ValueError):
        pass
    chapters = []
    for ch in info.get("chapters") or []:
        try:
            chapters.append({"start": float(ch.get("start_time") or 0),
                             "end": float(ch.get("end_time") or 0),
                             "title": str(ch.get("title") or "")})
        except (TypeError, ValueError):
            pass
    job.result = {
        "media": job.id,
        "ext": os.path.splitext(media)[1].lstrip("."),
        "size": os.path.getsize(media),
        "title": info.get("title") or "",
        "uploader": info.get("uploader") or info.get("channel") or "",
        "artist": info.get("artist") or info.get("creator") or "",
        "album": info.get("album") or "",
        "release_year": info.get("release_year") or "",
        "upload_date": info.get("upload_date") or "",
        "duration": info.get("duration") or 0,
        "webpage_url": info.get("webpage_url") or url,
        "description": (info.get("description") or "")[:20000],
        "chapters": chapters,
    }
    job.phase = "Downloaded"
    job.percent = 100
    job.state = "done"


def download_to(job, url, dest):
    """Download url to dest with progress on the job. False if cancelled."""
    tmp = dest + ".download"
    req = urllib.request.Request(url, headers={"User-Agent": "TrimBench/" + VERSION})
    with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        got = 0
        while True:
            if job.state == "cancelled":
                break
            chunk = resp.read(1 << 16)
            if not chunk:
                break
            out.write(chunk)
            got += len(chunk)
            if total:
                job.percent = round(got * 100 / total, 1)
                job.detail = f"{got / 1048576:.1f} of {total / 1048576:.1f} MB"
    if job.state == "cancelled":
        os.remove(tmp)
        return False
    os.replace(tmp, dest)
    return True


def youtube_needs():
    return {"ytdlp": not find_ytdlp(), "js": js_runtime()[0] is None}


def install_ytdlp(job):
    """Set up YouTube downloads: get yt-dlp, and Deno when the PC has no JavaScript runtime."""
    os.makedirs(TOOLS_DIR, exist_ok=True)
    need = youtube_needs()
    steps = [k for k in ("ytdlp", "js") if need[k]]
    for n, step in enumerate(steps, 1):
        of = f" ({n} of {len(steps)})" if len(steps) > 1 else ""
        job.percent = 0
        if step == "ytdlp":
            job.phase = "Downloading yt-dlp" + of
            dest = os.path.join(TOOLS_DIR, "yt-dlp.exe")
            if not download_to(job, YTDLP_URL, dest):
                return
            job.phase = "Checking yt-dlp"
            job.percent = None
            if not tool_version([dest], refresh=True):
                raise RuntimeError("yt-dlp was downloaded but would not start")
        else:
            job.phase = "Downloading Deno, which reads YouTube pages" + of
            archive = os.path.join(TOOLS_DIR, "deno.zip")
            if not download_to(job, DENO_URL, archive):
                return
            job.phase = "Unpacking Deno"
            job.percent = None
            dest = os.path.join(TOOLS_DIR, "deno.exe")
            with zipfile.ZipFile(archive) as z:
                member = next((m for m in z.namelist() if os.path.basename(m).lower() == "deno.exe"), None)
                if not member:
                    raise RuntimeError("the Deno download didn't contain deno.exe")
                with z.open(member) as src, open(dest + ".tmp", "wb") as out:
                    shutil.copyfileobj(src, out, 1 << 20)
            os.replace(dest + ".tmp", dest)
            os.remove(archive)
            if not tool_version([dest], refresh=True):
                raise RuntimeError("Deno was downloaded but would not start")
    exe = find_ytdlp()
    job.result = {"version": tool_version(exe) if exe else None, "js_runtime": js_runtime()[0]}
    job.phase = "Installed"
    job.state = "done"


def update_ytdlp(job):
    exe = find_ytdlp()
    if not exe:
        raise RuntimeError("yt-dlp is not installed yet")
    job.phase = "Updating yt-dlp"
    last = ""
    for line in run_lines(job, exe + ["-U"]):
        last = line
        job.detail = line[:160]
    if job.proc.returncode != 0:
        raise RuntimeError(last or "update failed")
    job.result = {"version": tool_version(exe, refresh=True), "message": last}
    job.phase = "Up to date"
    job.state = "done"


# ------------------------------------------------------------ client tracking
CLIENTS = {}
CLIENTS_LOCK = threading.Lock()
SEEN_CLIENT = threading.Event()


def touch_client(cid):
    with CLIENTS_LOCK:
        CLIENTS[str(cid)[:64]] = time.time()
    SEEN_CLIENT.set()


def drop_client(cid):
    with CLIENTS_LOCK:
        CLIENTS.pop(str(cid)[:64], None)


def idle_watch(server):
    """Exit once every Trim Bench window has been closed."""
    started = time.time()
    quiet_since = None
    while True:
        time.sleep(2)
        now = time.time()
        with CLIENTS_LOCK:
            for cid, seen in list(CLIENTS.items()):
                if now - seen > 150:
                    del CLIENTS[cid]
            active = len(CLIENTS)
        if active or jobs_busy():
            quiet_since = None
            continue
        if not SEEN_CLIENT.is_set():
            if now - started > 120:
                break
            continue
        quiet_since = quiet_since or now
        if now - quiet_since > 12:
            break
    log("no open windows; shutting down")
    server.shutdown()


# ---------------------------------------------------------------- HTTP server
class Handler(BaseHTTPRequestHandler):
    server_version = "TrimBench/" + VERSION

    def log_message(self, fmt, *args):  # noqa: N802 - request lines are not worth logging
        return

    # ---- guards
    def host_ok(self):
        return (self.headers.get("Host") or "").lower() in self.server.hosts

    def origin_ok(self):
        origin = self.headers.get("Origin")
        return origin is None or origin.lower() in self.server.origins

    def token_ok(self, query=None):
        tok = self.headers.get("X-TB-Token") or ((query or {}).get("token") or [""])[0]
        return secrets.compare_digest(str(tok), TOKEN)

    # ---- responses
    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, code, msg):
        self.send_json({"error": msg}, code)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1 << 20:
            raise ValueError("request too large")
        raw = self.rfile.read(length) if length else b""
        return json.loads(raw.decode("utf-8")) if raw else {}

    def send_file(self, path, ctype, inject=None):
        if inject is not None:
            with open(path, "rb") as fh:
                data = fh.read().replace(b'name="trim-bench-helper" content=""',
                                         ('name="trim-bench-helper" content="' + TOKEN + '"').encode())
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        with open(path, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile, 1 << 20)

    # ---- routing
    def do_GET(self):  # noqa: N802
        if not self.host_ok():
            return self.send_error_json(403, "bad host")
        url = urlparse(self.path)
        path, query = url.path, parse_qs(url.query)
        if path == "/api/hello":
            return self.send_json({"app": "trim-bench", "version": VERSION})
        if path.startswith("/api/"):
            if not self.token_ok(query):
                return self.send_error_json(403, "missing token")
            return self.api_get(path, query)
        return self.static(path)

    def do_POST(self):  # noqa: N802
        if not self.host_ok() or not self.origin_ok():
            return self.send_error_json(403, "bad origin")
        url = urlparse(self.path)
        path, query = url.path, parse_qs(url.query)
        if not self.token_ok(query):
            return self.send_error_json(403, "missing token")
        try:
            return self.api_post(path, query)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001
            log(f"POST {path} failed: {exc}")
            try:
                self.send_error_json(500, str(exc))
            except Exception:
                pass

    def static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        rel = os.path.normpath(path.lstrip("/"))
        full = os.path.join(APP_DIR, rel)
        if rel.startswith("..") or os.path.isabs(rel) or not os.path.isfile(full):
            return self.send_error_json(404, "not found")
        ext = os.path.splitext(full)[1].lower()
        self.send_file(full, MIME.get(ext, "application/octet-stream"),
                       inject=True if rel == "index.html" else None)

    def api_get(self, path, query):
        if path == "/api/status":
            exe = find_ytdlp()
            runtime, _ = js_runtime()
            needs = youtube_needs()
            return self.send_json({
                "version": VERSION,
                "ytdlp": {"path": exe[0], "version": tool_version(exe)} if exe else None,
                "js_runtime": runtime,
                "needs": needs,
                "output_dir": CONFIG["output_dir"],
            })
        m = re.fullmatch(r"/api/job/([0-9a-f]{12})", path)
        if m:
            job = JOBS.get(m.group(1))
            return self.send_json(job.view()) if job else self.send_error_json(404, "no such job")
        m = re.fullmatch(r"/api/media/([0-9a-f]{12})", path)
        if m:
            for name in os.listdir(CACHE_DIR) if os.path.isdir(CACHE_DIR) else []:
                if name.startswith(m.group(1) + ".") and not name.endswith(".json"):
                    full = os.path.join(CACHE_DIR, name)
                    ext = os.path.splitext(name)[1].lower()
                    return self.send_file(full, MIME.get(ext, "application/octet-stream"))
            return self.send_error_json(404, "media not found")
        return self.send_error_json(404, "unknown endpoint")

    def api_post(self, path, query):
        if path == "/api/ping":
            touch_client(self.read_json().get("client", "?"))
            return self.send_json({"ok": True})
        if path == "/api/bye":
            drop_client((query.get("client") or ["?"])[0])
            return self.send_json({"ok": True})
        if path == "/api/fetch":
            url = str(self.read_json().get("url") or "").strip()
            if not re.match(r"^https?://\S+$", url):
                return self.send_error_json(400, "That doesn't look like a web link.")
            if not find_ytdlp():
                return self.send_error_json(409, "yt-dlp is not installed yet")
            return self.send_json(new_job("fetch", fetch_media, url).view())
        if path == "/api/setup/ytdlp":
            return self.send_json(new_job("install", install_ytdlp).view())
        if path == "/api/setup/update":
            return self.send_json(new_job("update", update_ytdlp).view())
        m = re.fullmatch(r"/api/job/([0-9a-f]{12})/cancel", path)
        if m:
            job = JOBS.get(m.group(1))
            if job and job.state == "running":
                job.state = "cancelled"
                if job.proc and job.proc.poll() is None:
                    job.proc.kill()
            return self.send_json({"ok": True})
        if path == "/api/save":
            return self.save_upload(query)
        if path == "/api/keep-source":
            return self.keep_source(self.read_json())
        if path == "/api/open-folder":
            folder = self.target_dir(str(self.read_json().get("folder") or ""), create=False)
            if not os.path.isdir(folder):
                folder = CONFIG["output_dir"]
                os.makedirs(folder, exist_ok=True)
            os.startfile(folder)  # noqa: S606 - Windows only
            return self.send_json({"ok": True, "path": folder})
        if path == "/api/choose-folder":
            chosen = choose_folder(CONFIG["output_dir"])
            if chosen:
                CONFIG["output_dir"] = os.path.normpath(chosen)
                save_config(CONFIG)
            return self.send_json({"output_dir": CONFIG["output_dir"], "changed": bool(chosen)})
        return self.send_error_json(404, "unknown endpoint")

    # ---- files
    def target_dir(self, folder, create=True):
        root = CONFIG["output_dir"]
        path = os.path.join(root, clean_name(folder, "Trim Bench export")) if folder else root
        if create:
            os.makedirs(path, exist_ok=True)
        return path

    def save_upload(self, query):
        name = clean_name((query.get("name") or [""])[0], "")
        ext = os.path.splitext(name)[1].lower()
        if not name or ext not in (".mp3", ".m4a", ".flac", ".wav", ".zip"):
            return self.send_error_json(400, "bad file name")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 4 * 1024 ** 3:
            return self.send_error_json(400, "bad length")
        folder = self.target_dir((query.get("folder") or [""])[0])
        dest = os.path.join(folder, name)
        tmp = dest + ".partial"
        left = length
        with open(tmp, "wb") as out:
            while left > 0:
                chunk = self.rfile.read(min(left, 1 << 20))
                if not chunk:
                    break
                out.write(chunk)
                left -= len(chunk)
        if left:
            os.remove(tmp)
            return self.send_error_json(400, "upload was cut short")
        os.replace(tmp, dest)
        return self.send_json({"ok": True, "path": dest, "folder": folder})

    def keep_source(self, body):
        media = str(body.get("media") or "")
        if not re.fullmatch(r"[0-9a-f]{12}", media):
            return self.send_error_json(400, "bad media id")
        src = None
        for name in os.listdir(CACHE_DIR) if os.path.isdir(CACHE_DIR) else []:
            if name.startswith(media + ".") and not name.endswith(".json"):
                src = os.path.join(CACHE_DIR, name)
        if not src:
            return self.send_error_json(404, "the downloaded audio is no longer cached")
        folder = self.target_dir(str(body.get("folder") or ""))
        dest = os.path.join(folder, clean_name(body.get("name"), "source") + os.path.splitext(src)[1])
        shutil.copyfile(src, dest)
        return self.send_json({"ok": True, "path": dest, "folder": folder})


_dialog_lock = threading.Lock()


PICK_FOLDER_PS = r"""
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }
$owner.Show()
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Choose where Trim Bench saves songs'
$d.ShowNewFolderButton = $true
if ($env:TB_START -and (Test-Path $env:TB_START)) { $d.SelectedPath = $env:TB_START }
$r = $d.ShowDialog($owner)
$owner.Close()
if ($r -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write($d.SelectedPath)
}
"""


def choose_folder(initial):
    with _dialog_lock:
        try:
            import tkinter as tk
            from tkinter import filedialog
        except ImportError:
            # the bundled Python has no tkinter: use Windows' own folder picker instead
            env = dict(os.environ, TB_START=initial or "")
            out = subprocess.run(["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass",
                                  "-Command", PICK_FOLDER_PS], capture_output=True, env=env,
                                 creationflags=NO_WINDOW)
            path = out.stdout.decode("utf-8", "replace").strip()
            return path or None
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        try:
            path = filedialog.askdirectory(parent=root, initialdir=initial if os.path.isdir(initial) else None,
                                           title="Choose where Trim Bench saves songs", mustexist=False)
        finally:
            root.destroy()
        return path or None


# --------------------------------------------------------------------- launch
def browser_exe():
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    pf = os.environ.get("ProgramFiles", r"C:\Program Files")
    local = os.environ.get("LOCALAPPDATA", "")
    for path in (
        os.path.join(pf86, r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(pf, r"Microsoft\Edge\Application\msedge.exe"),
        os.path.join(pf, r"Google\Chrome\Application\chrome.exe"),
        os.path.join(pf86, r"Google\Chrome\Application\chrome.exe"),
        os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
    ):
        if os.path.isfile(path):
            return path
    return None


def open_window(url):
    exe = browser_exe()
    if exe:
        subprocess.Popen([exe, "--app=" + url, "--window-size=1360,880"], creationflags=NO_WINDOW)
    else:
        webbrowser.open(url)


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/hello", timeout=1.5) as resp:
            return json.load(resp).get("app") == "trim-bench"
    except Exception:  # noqa: BLE001
        return False


def main():
    dev = "--dev" in sys.argv
    no_window = dev or "--no-window" in sys.argv
    port = DEFAULT_PORT
    if "--port" in sys.argv:
        port = int(sys.argv[sys.argv.index("--port") + 1])

    if already_running(port):
        if not no_window:
            open_window(f"http://127.0.0.1:{port}/")
        return

    server = None
    for p in range(port, port + 10):
        try:
            server = ThreadingHTTPServer(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if server is None:
        log("could not open a local port")
        return
    server.daemon_threads = True
    server.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    server.origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
    clean_cache()
    url = f"http://127.0.0.1:{port}/"
    log(f"Trim Bench {VERSION} listening on {url}")
    if not dev:
        threading.Thread(target=idle_watch, args=(server,), daemon=True).start()
    if not no_window:
        open_window(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        for job in list(JOBS.values()):
            if job.proc and job.proc.poll() is None:
                job.proc.kill()


if __name__ == "__main__":
    main()
