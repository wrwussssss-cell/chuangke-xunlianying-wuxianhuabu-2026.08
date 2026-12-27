"""Exercise the real Tela MP4 export offline with small synthetic clips."""
from array import array
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import tela_runner as tela


def tool(name):
    bundled = ROOT / "tools" / "ffmpeg" / "bin" / (name + ".exe")
    return str(bundled) if sys.platform == "win32" and bundled.is_file() else shutil.which(name)


FFMPEG, FFPROBE = tool("ffmpeg"), tool("ffprobe")


def run(command):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
    if result.returncode:
        raise AssertionError(result.stderr.decode("utf-8", "replace")[-1000:])
    return result.stdout


class ExportArgsTests(unittest.TestCase):
    def test_duration_uses_full_native_frame_count(self):
        for seconds in range(1, 16):
            args = tela.build_ffmpeg_export_args("ffmpeg", "native.mp4", "out.mp4", seconds)
            self.assertNotIn("-t", args)
            vf, af = args[args.index("-vf") + 1], args[args.index("-af") + 1]
            frames = tela.native_frames_for_seconds(seconds)
            self.assertIn(f"round(N*{24 * seconds - 1}/{frames - 1})", vf)
            if frames == 24 * seconds:
                self.assertNotIn("atempo", af)
            else:
                self.assertIn(f"atempo={frames / (24 * seconds):.12f}", af)


@unittest.skipUnless(FFMPEG and FFPROBE, "Requires FFmpeg and FFprobe")
class ExportMediaTests(unittest.TestCase):
    def check_export(self, seconds, *, frames=None, audio=True, crop=None):
        source = frames if frames is not None else tela.native_frames_for_seconds(seconds)
        duration = source / 24
        with tempfile.TemporaryDirectory() as folder:
            raw = str(Path(folder) / "native.mp4")
            output = str(Path(folder) / "export.mp4")
            # The first and last frames have distinct luminance. A short tone
            # lives only at the very end where the previous trim lost speech.
            video = (f"nullsrc=s=64x48:r=24:d={duration:.9f},"
                     f"geq=lum='if(eq(N,0),40,if(eq(N,{source - 1}),210,120))':cb=128:cr=128,"
                     f"trim=end_frame={source}")
            generate = [FFMPEG, "-v", "error", "-f", "lavfi", "-i", video]
            if audio:
                tone = (f"sine=frequency=440:sample_rate=32000:duration={duration:.9f},"
                        f"volume=enable='lt(t,{duration - .30:.9f})':volume=0")
                generate.extend(["-f", "lavfi", "-i", tone])
            run(generate + ["-c:v", "libx264", "-preset", "ultrafast", "-threads", "1",
                            "-c:a", "aac", raw])
            run(tela.build_ffmpeg_export_args(FFMPEG, raw, output, seconds, crop, native_frames=frames))
            streams = json.loads(run([FFPROBE, "-v", "error", "-show_streams",
                                      "-of", "json", output]))["streams"]
            self.assertEqual([s["codec_type"] for s in streams], ["video", "audio"] if audio else ["video"])
            track = streams[0]
            self.assertEqual((track["width"], track["height"]), crop or (64, 48))
            self.assertEqual(track["avg_frame_rate"], "24/1")
            self.assertEqual(int(track["nb_frames"]), round(seconds * 24))
            self.assertAlmostEqual(float(track["duration"]), seconds, places=5)
            read = [FFMPEG, "-v", "error", "-i", output]
            luma = run(read + ["-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
            self.assertLess(luma[0], 60)
            self.assertGreater(luma[-1], 190)
            if audio:
                self.assertAlmostEqual(float(streams[1]["duration"]), seconds, delta=0.001)
                pcm = array("h", run(read + ["-vn", "-ac", "1", "-ar", "32000", "-f", "s16le", "-"]))
                if sys.byteorder != "little":
                    pcm.byteswap()
                end = round(seconds * 32000)
                self.assertLess(max(map(abs, pcm[:1600])), 100)
                self.assertGreater(max(map(abs, pcm[end - 3200:end])), 1800)
                self.assertLess(max(map(abs, pcm)), 3700)
                # 150 ms of the marker should contain 66 cycles at 440 Hz.
                sample = pcm[end - 6720:end - 1920]
                rising = sum(a <= 0 < b for a, b in zip(sample, sample[1:]))
                self.assertAlmostEqual(rising, 66, delta=1)

    def test_preserves_tail_speech_and_endpoint_frames(self):
        for seconds in (13, 14):
            with self.subTest(seconds=seconds):
                self.check_export(seconds, crop=(56, 42))

    def test_silent_export(self):
        self.check_export(15, audio=False)

    def test_explicit_frame_count_and_no_retiming_needed(self):
        self.check_export(5, frames=120)

    def test_fractional_duration_on_frame_boundary(self):
        self.check_export(4.125)


if __name__ == "__main__":
    unittest.main()
