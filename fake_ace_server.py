"""TEST DOUBLE for the ACE-Step API. Not part of the product.

Implements just enough of the ACE-Step v1.5 API surface (docs/en/API.md) to
verify Postmaster's repaint plumbing end to end on a machine without a GPU:
  GET  /health          -> ok
  POST /release_task    -> records the multipart fields, returns a task id
  POST /query_result    -> status 1 with a result pointing at /v1/audio
  GET  /v1/audio?path=  -> serves a small generated WAV as the "repaint"

The received repaint fields are written to /tmp/fake-ace-last-request.json so
tests can assert Postmaster sent the right region. The real ACE-Step service
replaces this double unchanged: Postmaster only speaks the documented API.
"""
import json
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8011
OUT = Path("/tmp/fake-ace-output.wav")
if not OUT.exists():
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
         "-i", "sine=frequency=220:duration=12:sample_rate=48000",
         "-ac", "2", "-c:a", "pcm_f32le", str(OUT)], check=True)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, data, status=200):
        payload = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/health":
            return self.send_json({"data": {"status": "ok",
                                            "service": "ACE-Step API (test double)"},
                                   "code": 200, "error": None})
        if self.path.startswith("/v1/audio"):
            payload = OUT.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        return self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path == "/release_task":
            text = body.decode("utf-8", "replace")
            fields = {}
            for key in ("task_type", "repainting_start", "repainting_end",
                        "chunk_mask_mode", "model", "audio_format", "prompt"):
                marker = f'name="{key}"\r\n\r\n'
                if marker in text:
                    fields[key] = text.split(marker, 1)[1].split("\r\n", 1)[0]
            fields["src_audio_bytes"] = len(body)
            Path("/tmp/fake-ace-last-request.json").write_text(json.dumps(fields))
            return self.send_json({"data": {"task_id": "fake-task-1",
                                            "status": "queued", "queue_position": 1},
                                   "code": 200, "error": None})
        if self.path == "/query_result":
            result = json.dumps([{"file": "/v1/audio?path=fake-output.wav",
                                  "status": 1, "wave": ""}])
            return self.send_json({"data": [{"task_id": "fake-task-1", "status": 1,
                                             "result": result}],
                                   "code": 200, "error": None})
        return self.send_json({"error": "not found"}, 404)


if __name__ == "__main__":
    print(f"Fake ACE-Step test double on http://127.0.0.1:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
