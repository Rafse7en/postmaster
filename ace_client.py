"""ACE-Step v1.5 API client for Postmaster's repaint integration.

Talks to the ACE-Step REST API server (ace-step/ACE-Step-1.5, `acestep-api`,
default http://127.0.0.1:8001). Standard library only, like the engine.

Repaint flow (per the project's docs/en/API.md):
  POST /release_task   multipart: src_audio file, task_type=repaint,
                       repainting_start / repainting_end (seconds),
                       chunk_mask_mode=explicit, model=acestep-v15-turbo
  POST /query_result   {task_id_list: [...]} -> status 1 = succeeded,
                       result is a JSON string holding the audio file path
  GET  /v1/audio?path=...  downloads the repainted audio
  GET  /health         service check

ACE-Step code is Apache-2.0; the v1.5 weights are MIT licensed. This client
ships only integration code; model weights are downloaded by ACE-Step itself
on the machine that runs it.
"""
import json
import urllib.request
import urllib.error
import uuid

DEFAULT_BASE = "http://127.0.0.1:8001"
DEFAULT_MODEL = "acestep-v15-turbo"
MAX_REGION_SECONDS = 240.0  # ACE-Step generates up to 4 minutes per pass.


def validate_region(start, end, duration):
    """Return (start, end) as floats, or raise ValueError in plain words."""
    try:
        start = float(start)
        end = float(end)
        duration = float(duration)
    except (TypeError, ValueError):
        raise ValueError("Repaint region times must be numbers of seconds.")
    if duration <= 0:
        raise ValueError("Track duration is unknown, cannot repaint.")
    if start < 0:
        raise ValueError("Repaint region cannot start before the track.")
    if end <= start:
        raise ValueError("Repaint region end must be after its start.")
    if end > duration:
        raise ValueError("Repaint region cannot extend past the end of the track.")
    if end - start > MAX_REGION_SECONDS:
        raise ValueError("Repaint region is longer than 4 minutes, the ACE-Step per-pass limit.")
    if end - start < 0.1:
        raise ValueError("Repaint region is too short (under a tenth of a second).")
    return start, end


def parse_result_file(result_text):
    """Extract the audio file path from a query_result `result` JSON string."""
    try:
        items = json.loads(result_text)
        path = items[0]["file"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise ValueError("ACE-Step returned a result I could not read.")
    if not isinstance(path, str) or not path:
        raise ValueError("ACE-Step returned no audio file.")
    return path


def _multipart(fields, file_field, filename, file_bytes, content_type="audio/wav"):
    boundary = "----postmaster-" + uuid.uuid4().hex
    out = []
    for name, value in fields.items():
        out.append(f"--{boundary}\r\n".encode())
        out.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        out.append(f"{value}\r\n".encode())
    out.append(f"--{boundary}\r\n".encode())
    out.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'.encode()
    )
    out.append(f"Content-Type: {content_type}\r\n\r\n".encode())
    out.append(file_bytes)
    out.append(f"\r\n--{boundary}--\r\n".encode())
    return b"".join(out), f"multipart/form-data; boundary={boundary}"


class AceError(Exception):
    pass


class AceClient:
    def __init__(self, base=DEFAULT_BASE, api_key=None, timeout=30):
        self.base = base.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    def _request(self, method, path, body=None, content_type=None, timeout=None):
        req = urllib.request.Request(self.base + path, method=method, data=body)
        if content_type:
            req.add_header("Content-Type", content_type)
        if self.api_key:
            req.add_header("Authorization", f"Bearer {self.api_key}")
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            raise AceError(f"ACE-Step API answered HTTP {e.code} on {path}.")
        except (urllib.error.URLError, TimeoutError, OSError):
            raise AceError(
                "ACE-Step service is not reachable at "
                f"{self.base}. Start it with ace-step/start-ace-step.bat "
                "(see ACE-STEP-SETUP.md)."
            )

    def _json(self, method, path, payload=None, timeout=None):
        body = None
        content_type = None
        if payload is not None:
            body = json.dumps(payload).encode()
            content_type = "application/json"
        raw = self._request(method, path, body, content_type, timeout)
        try:
            data = json.loads(raw)
        except ValueError:
            raise AceError(f"ACE-Step API returned unreadable data on {path}.")
        if isinstance(data, dict) and data.get("error"):
            raise AceError(f"ACE-Step API error on {path}: {data['error']}")
        return data.get("data", data) if isinstance(data, dict) else data

    def health(self):
        try:
            data = self._json("GET", "/health", timeout=3)
            return isinstance(data, dict) and data.get("status") == "ok"
        except AceError:
            return False

    def release_repaint(self, wav_bytes, filename, start, end, prompt,
                        model=DEFAULT_MODEL, seed=None):
        fields = {
            "prompt": prompt or "",
            "task_type": "repaint",
            "repainting_start": f"{start:.3f}",
            "repainting_end": f"{end:.3f}",
            "chunk_mask_mode": "explicit",
            "model": model,
            "audio_format": "wav32",
            "batch_size": "1",
            "thinking": "false",
        }
        if seed is not None:
            fields["seed"] = str(int(seed))
            fields["use_random_seed"] = "false"
        body, content_type = _multipart(fields, "src_audio", filename, wav_bytes)
        raw = self._request("POST", "/release_task", body, content_type, timeout=120)
        try:
            data = json.loads(raw)
        except ValueError:
            raise AceError("ACE-Step API returned unreadable data on /release_task.")
        if isinstance(data, dict) and data.get("error"):
            raise AceError(f"ACE-Step API error on /release_task: {data['error']}")
        task = data.get("data", data) if isinstance(data, dict) else {}
        task_id = task.get("task_id")
        if not task_id:
            raise AceError("ACE-Step did not return a task id for the repaint.")
        return task_id

    def query(self, task_id):
        """Return (status, file_path_or_None): status 0 running, 1 done, 2 failed."""
        data = self._json("POST", "/query_result", {"task_id_list": [task_id]})
        if not data:
            raise AceError("ACE-Step returned no status for the repaint task.")
        entry = data[0]
        status = entry.get("status")
        if status == 1:
            return 1, parse_result_file(entry.get("result", ""))
        if status == 2:
            raise AceError("ACE-Step reported the repaint task as failed.")
        return 0, None

    def download(self, file_path):
        return self._request("GET", file_path, timeout=300)
