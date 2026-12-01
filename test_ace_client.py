"""Unit tests for ace_client's pure logic (no ACE-Step server needed).
Run: python3 test_ace_client.py"""
import sys

sys.path.insert(0, ".")
from ace_client import validate_region, parse_result_file, _multipart

failures = []


def check(name, fn):
    try:
        fn()
        print(f"PASS {name}")
    except Exception as e:
        failures.append(name)
        print(f"FAIL {name}: {e}")


def expect_error(fn, needle):
    try:
        fn()
    except ValueError as e:
        assert needle in str(e), f"message {e!r} lacks {needle!r}"
        return
    raise AssertionError("expected ValueError, none raised")


def t_region_ok():
    assert validate_region(10, 20, 206.8) == (10.0, 20.0)
    assert validate_region("0", "3.5", 10) == (0.0, 3.5)


def t_region_end_past_track():
    expect_error(lambda: validate_region(10, 300, 206.8), "past the end")


def t_region_reversed():
    expect_error(lambda: validate_region(20, 10, 100), "after its start")


def t_region_too_long():
    expect_error(lambda: validate_region(0, 300, 400), "4 minutes")


def t_region_negative():
    expect_error(lambda: validate_region(-1, 5, 100), "before the track")


def t_parse_doc_example():
    # Shape copied from docs/en/API.md section 5.3 (result is a JSON string).
    result = ('[{"file": "/v1/audio?path=%2Ftmp%2Face%2Fout.wav", "wave": "", '
              '"status": 1, "metas": {"bpm": 120, "duration": 30}}]')
    assert parse_result_file(result) == "/v1/audio?path=%2Ftmp%2Face%2Fout.wav"


def t_parse_garbage():
    expect_error(lambda: parse_result_file("not json"), "could not read")
    expect_error(lambda: parse_result_file("[]"), "could not read")
    expect_error(lambda: parse_result_file('[{"wave": ""}]'), "could not read")


def t_multipart_shape():
    body, ctype = _multipart({"task_type": "repaint", "repainting_start": "10.000"},
                             "src_audio", "take.wav", b"RIFFfake")
    assert ctype.startswith("multipart/form-data; boundary=")
    assert b'name="task_type"' in body and b"repaint" in body
    assert b'name="src_audio"; filename="take.wav"' in body
    assert b"RIFFfake" in body
    boundary = ctype.split("boundary=")[1].encode()
    assert body.startswith(b"--" + boundary)
    assert body.rstrip().endswith(b"--" + boundary + b"--")


for name, fn in sorted({k: v for k, v in list(globals().items())
                        if k.startswith("t_")}.items()):
    check(name, fn)

print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
