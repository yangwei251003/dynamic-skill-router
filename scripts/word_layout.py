"""Desktop-only layout readback of a trusted, locally generated Word document."""
import argparse
from bisect import bisect_right
import ctypes
import hashlib
import io
import json
import os
from pathlib import Path
import posixpath
import re
import stat
import subprocess
import sys
import tempfile
import time
import uuid
import xml.parsers.expat as expat
import zipfile


class Unsupported(ValueError):
    """Outside this adapter's supported document or environment."""


def local_source(name):
    path = Path(os.path.abspath(name))
    if (path.suffix.lower() != ".docx" or not re.fullmatch(r"[A-Za-z]:", path.drive)
            or ":" in str(path)[2:] or ctypes.windll.kernel32.GetDriveTypeW(path.anchor) != 3):
        raise Unsupported("local-docx-required")
    for part in [*reversed(path.parents), path]:
        if part.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise Unsupported("linked-path-unsupported")
    try:
        with open(str(path) + ":Zone.Identifier", "rb"):
            raise Unsupported("marked-external-file")
    except FileNotFoundError:
        pass
    with path.open("rb") as file:
        data = file.read(32 * 1024 * 1024 + 1)
    if len(data) > 32 * 1024 * 1024:
        raise Unsupported("package-too-large")
    return data


# Text and tables plus embedded raster images. Conservative basic DOCX subset.
PART = re.compile(
    r"\[Content_Types\]\.xml|_rels/\.rels|docProps/(?:core|app|custom)\.xml|"
    r"docProps/thumbnail\.(?:jpeg|png)|word/(?:document|styles(?:WithEffects)?|numbering|"
    r"settings|fontTable|webSettings|footnotes|endnotes|comments|header\d+|footer\d+)\.xml|"
    r"word/theme/theme\d+\.xml|word/_rels/[A-Za-z0-9_-]+\.xml\.rels|"
    r"word/media/[A-Za-z0-9_-]+\.(?:png|jpe?g|bmp|gif)|"
    r"customXml/(?:item|itemProps)\d+\.xml|customXml/_rels/item\d+\.xml\.rels", re.I)
BLOCKED = {"object", "oleobject", "control", "altchunk", "attachedtemplate", "subdoc",
           "mailmerge", "fldsimple", "fldchar", "instrtext", "delinstrtext", "movie",
           "script", "include", "html", "olelink", "externaldata", "linkstyles",
           "savethroughxslt", "datasource", "recipientdata"}
RELATIONSHIPS = {
    "officedocument", "core-properties", "extended-properties", "custom-properties",
    "thumbnail", "styles", "styleswitheffects", "numbering", "settings", "fonttable",
    "websettings", "theme", "footnotes", "endnotes", "header", "footer", "comments",
    "image", "customxml", "customxmlprops",
}


def validate_package(data):
    def reject(*_):
        raise Unsupported("unsupported-active-or-external-content")

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = [i for i in archive.infolist() if not i.is_dir()]
        names = {i.filename for i in entries}
        if (len(entries) > 512 or len({n.casefold() for n in names}) != len(entries)
                or sum(i.file_size for i in entries) > 64 * 1024 * 1024
                or not {"[Content_Types].xml", "_rels/.rels", "word/document.xml"} <= names):
            raise Unsupported("unsupported-package")
        main_type = False
        for info in entries:
            name = info.filename
            if not PART.fullmatch(name) or info.flag_bits & 1:
                raise Unsupported("unsupported-package-part")
            if not name.lower().endswith((".xml", ".rels")):
                continue
            parser = expat.ParserCreate(namespace_separator="|")
            parser.StartDoctypeDeclHandler = reject
            parser.ExternalEntityRefHandler = reject
            parser.ProcessingInstructionHandler = reject

            def element(tag, attrs):
                nonlocal main_type
                local = tag.rsplit("|", 1)[-1].lower()
                values = {k.rsplit("|", 1)[-1].lower(): v for k, v in attrs.items()}
                if local in BLOCKED:
                    reject()
                for attr in ("href", "src", "base"):
                    if values.get(attr) and not values[attr].startswith("#"):
                        reject()
                if local == "relationship":
                    target = values.get("target", "")
                    base = "" if name == "_rels/.rels" else name.split("/_rels/")[0]
                    if (values.get("targetmode", "Internal").lower() != "internal"
                            or not re.fullmatch(r"[A-Za-z0-9_./-]+", target)
                            or posixpath.normpath(posixpath.join(base, target)) not in names):
                        reject()
                    kind = values.get("type", "").rsplit("/", 1)[-1].lower()
                    if kind not in RELATIONSHIPS:
                        reject()
                if name == "[Content_Types].xml":
                    content_type = values.get("contenttype", "").lower()
                    if any(active in content_type for active in ("macroenabled", "vbaproject", "oleobject", "activex", "html")):
                        reject()
                    if local == "override" and values.get("partname") == "/word/document.xml":
                        if main_type or content_type != "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml":
                            reject()
                        main_type = True
            parser.StartElementHandler = element
            parser.Parse(archive.read(info), True)
        if not main_type:
            raise Unsupported("unsupported-document-type")


def word_object(hwnd):
    """Native Word Window for one verified _WwG HWND (OBJID_NATIVEOM)."""
    import pythoncom
    from win32com.client import Dispatch
    out = ctypes.c_void_p()
    iid = ctypes.create_string_buffer(uuid.UUID(str(pythoncom.IID_IDispatch)).bytes_le)
    fn = ctypes.windll.oleacc.AccessibleObjectFromWindow
    fn.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    fn.restype = ctypes.c_long
    if fn(hwnd, 0xfffffff0, ctypes.byref(iid), ctypes.byref(out)) == 0:
        return Dispatch(pythoncom.ObjectFromAddress(out.value, pythoncom.IID_IDispatch))
    return None


def matching_pages(page_texts, needle):
    # Range.Text uses Python code points after COM marshaling. Joining per-page
    # strings preserves matches across a physical break, including astral text.
    boundaries = []
    length = 0
    for value in page_texts:
        length += len(value)
        boundaries.append(length)
    content = "".join(page_texts)
    found = set()
    offset = content.find(needle)
    while offset != -1:
        first = bisect_right(boundaries, offset)
        last = bisect_right(boundaries, offset + len(needle) - 1)
        found.update(range(first + 1, last + 2))
        offset = content.find(needle, offset + 1)
    return sorted(found)


def read_word(word_pid, request):
    import win32api
    import win32gui
    import win32process
    import win32service
    desktop = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
    name = win32service.GetUserObjectInformation(desktop, win32service.UOI_NAME)
    if not re.fullmatch(r"RouterWord-[a-f0-9]{32}", name):
        raise Unsupported("private-desktop-required")
    app = None
    for _ in range(200):
        candidates = []
        for hwnd in desktop.EnumDesktopWindows():
            if win32process.GetWindowThreadProcessId(hwnd)[1] == word_pid:
                def collect(child, _):
                    if win32gui.GetClassName(child) == "_WwG":
                        candidates.append(child)
                win32gui.EnumChildWindows(hwnd, collect, None)
        if candidates:
            window = word_object(candidates[0])
            if window is not None:
                app = window.Application
                break
        time.sleep(0.1)
    if app is None:
        raise Unsupported("word-window-unavailable")
    app.DisplayAlerts = 0
    app.AutomationSecurity = 3
    doc = None
    try:
        # Positional parameters: filename, confirm conversions, read-only, add to recent files.
        doc = app.Documents.Open(str(Path("input.docx").resolve()), False, True, False)
        if str(doc.Name).lower() != "input.docx":
            raise Unsupported("private-document-unavailable")
        if not doc.ReadOnly:
            raise Unsupported("readonly-open-unavailable")
        doc.Repaginate()
        pages = int(doc.ComputeStatistics(2))
        result = {"status": "pass", "pages": pages, "engine": "Microsoft Word " + str(app.Version)}
        if request.get("pages") is not None and request["pages"] != pages:
            result["status"] = "fail"
        text = request.get("text")
        if text:
            if not 1 <= pages <= 10000:
                raise Unsupported("page-boundaries-unavailable")
            # wdGoToPage / wdGoToAbsolute give positions in Word's main story.
            # A Find in a table may wrap to the same match despite wdFindStop.
            cuts = [int(doc.Content.Start)]
            for page in range(2, pages + 1):
                start = doc.GoTo(1, 1, page)
                if start.Start < cuts[-1] or int(start.Information(3)) != page:
                    raise Unsupported("page-boundaries-unavailable")
                cuts.append(int(start.Start))
            cuts.append(int(doc.Content.End))
            page_texts = [str(doc.Range(a, b).Text or "") for a, b in zip(cuts, cuts[1:])]
            result["textPages"] = matching_pages(page_texts, text)
            if not result["textPages"] or (request.get("text_page") is not None and result["textPages"] != [request["text_page"]]):
                result["status"] = "fail"
        return result
    finally:
        try:
            app.Quit(0)
        except Exception:
            pass  # The controller owns and reaps the private Word process.


def inspect(args):
    import win32event
    import winreg
    sid = ctypes.c_uint32()
    if not ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid)) or not sid.value:
        raise Unsupported("interactive-user-session-required")
    data = local_source(args.path)
    validate_package(data)
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\WINWORD.EXE") as key:
            word = winreg.QueryValue(key, None)
    except FileNotFoundError:
        raise Unsupported("desktop-word-unavailable") from None
    if Path(word).name.lower() != "winword.exe" or not Path(word).is_file():
        raise Unsupported("desktop-word-unavailable")
    # Office also uses per-user resources. Decline overlapping calls from this
    # adapter immediately, without enumerating or closing any other Word process.
    mutex = win32event.CreateMutex(None, False, r"Local\DynamicSkillRouter.WordLayout")
    try:
        if win32event.WaitForSingleObject(mutex, 0) not in (win32event.WAIT_OBJECT_0, win32event.WAIT_ABANDONED):
            raise Unsupported("word-layout-busy")
        try:
            return inspect_copy(args, data, word)
        finally:
            win32event.ReleaseMutex(mutex)
    finally:
        mutex.Close()


def inspect_copy(args, data, word):
    import win32con
    import win32event
    import win32job
    import win32process
    import win32service
    with tempfile.TemporaryDirectory(prefix="router-word-layout-") as temp:
        folder = Path(temp)
        # Opening the inspected file can close Word's default blank document and
        # invalidate its Window automation proxy. Keep a known inert anchor open.
        (folder / "anchor.rtf").write_bytes(b"{\\rtf1 Layout inspection}")
        (folder / "input.docx").write_bytes(data)
        (folder / "input.docx").chmod(stat.S_IREAD)
        (folder / "request.json").write_text(json.dumps(vars(args)), encoding="utf-8")
        name = "RouterWord-" + uuid.uuid4().hex
        desktop = win32service.CreateDesktop(name, 0, win32con.GENERIC_ALL, None)
        job = win32job.CreateJobObject(None, name)
        try:
            limits = win32job.QueryInformationJobObject(job, win32job.JobObjectExtendedLimitInformation)
            limits["BasicLimitInformation"]["LimitFlags"] |= win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            win32job.SetInformationJobObject(job, win32job.JobObjectExtendedLimitInformation, limits)
            startup = win32process.STARTUPINFO()
            startup.lpDesktop = name
            startup.dwFlags = win32con.STARTF_USESHOWWINDOW
            startup.wShowWindow = win32con.SW_HIDE

            def launch(argv):
                process, thread, pid, _ = win32process.CreateProcess(
                    argv[0], subprocess.list2cmdline(argv), None, None, False,
                    win32con.CREATE_SUSPENDED | subprocess.CREATE_NO_WINDOW, None, temp, startup)
                try:
                    win32job.AssignProcessToJobObject(job, process)
                    win32process.ResumeThread(thread)
                except Exception:
                    win32process.TerminateProcess(process, 2)
                    process.Close()
                    raise
                finally:
                    thread.Close()
                return process, pid

            office, pid = launch([word, "/a", "/w", "/m", "/q", str(folder / "anchor.rtf")])
            try:
                worker, _ = launch([sys.executable, str(Path(__file__).resolve()), "--worker", str(pid)])
                try:
                    if win32event.WaitForSingleObject(worker, args.timeout * 1000) != win32event.WAIT_OBJECT_0:
                        raise Unsupported("word-timeout")
                    if not (folder / "result.json").is_file():
                        raise Unsupported("word-worker-unavailable")
                    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
                    result["sha256"] = hashlib.sha256(data).hexdigest()
                    return result
                finally:
                    worker.Close()
            finally:
                # Both handles and the job belong exclusively to this invocation.
                win32job.TerminateJobObject(job, 0)
                win32event.WaitForSingleObject(office, 5000)
                office.Close()
        finally:
            job.Close()
            desktop.CloseDesktop()


def run():
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        try:
            result = read_word(int(sys.argv[2]), json.loads(Path("request.json").read_text(encoding="utf-8")))
        except Exception as error:
            result = {"status": "unknown", "reason": str(error) if isinstance(error, Unsupported) else "word-readback-unavailable"}
        Path("result.json").write_text(json.dumps(result), encoding="utf-8")
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("--pages", type=int)
    parser.add_argument("--text")
    parser.add_argument("--text-page", type=int)
    parser.add_argument("--timeout", type=int, default=45)
    args = parser.parse_args()
    try:
        if os.name != "nt":
            raise Unsupported("windows-desktop-required")
        if (not 5 <= args.timeout <= 120 or any(v is not None and not 1 <= v <= 10000 for v in (args.pages, args.text_page))
                or (args.text_page is not None and not args.text)
                or (args.text is not None and (not args.text or len(args.text) > 200 or not args.text.isprintable()))):
            raise Unsupported("invalid-criteria")
        result = inspect(args)
    except Unsupported as error:
        result = {"status": "unknown", "reason": str(error)}
    except ImportError:
        result = {"status": "unknown", "reason": "pywin32-unavailable"}
    except (zipfile.BadZipFile, expat.ExpatError):
        result = {"status": "unknown", "reason": "invalid-docx-package"}
    except OSError:
        result = {"status": "unknown", "reason": "file-or-desktop-unavailable"}
    except Exception:
        result = {"status": "unknown", "reason": "word-readback-unavailable"}
    print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    return {"pass": 0, "fail": 1, "unknown": 2}[result["status"]]


if __name__ == "__main__":
    sys.exit(run())
