"""Server for the AR page: static files (no caching) plus a small API that creates new
World Labs (Marble) worlds from a phone, by text and/or photo.

usage: python serve.py <bind-address> <port>

API (all need the key printed at startup, stored in .token):
  POST /api/create  {"key", "prompt"?, "image"?: base64 JPEG/PNG, "ext"?}  -> {"id"}
  GET  /api/jobs?key=...                                                   -> [job, ...]
Finished worlds are copied into splats/ and listed in splats/worlds.json, which the page loads.

World generation runs image-blaster's generate-world.mjs (its .env holds the World Labs key);
Japanese descriptions are turned into an English scene prompt with Gemini (GEMINI_API_KEY).
"""
import base64
import functools
import http.server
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
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
BLASTER = os.environ.get("IMAGE_BLASTER_DIR") or os.path.join(os.path.dirname(HERE), "image-blaster")
SPLATS = os.path.join(HERE, "splats")
UPLOADS = os.path.join(HERE, "uploads")
WORLDS_JSON = os.path.join(SPLATS, "worlds.json")
TOKEN_FILE = os.path.join(HERE, ".token")
MAX_IMAGE_BYTES = 15 * 1024 * 1024
GEMINI_MODEL = "gemini-flash-latest"

jobs = {}            # id -> dict (in memory; finished worlds persist in worlds.json)
jobs_lock = threading.Lock()


def load_token():
    if os.path.exists(TOKEN_FILE):
        return open(TOKEN_FILE, encoding="utf-8").read().strip()
    token = secrets.token_urlsafe(9)
    with open(TOKEN_FILE, "w", encoding="utf-8") as f:
        f.write(token)
    return token


TOKEN = load_token()


def set_job(job_id, **kw):
    with jobs_lock:
        jobs[job_id].update(kw, updated=time.time())


def scene_prompt(user_text, has_image):
    """Turn the user's (often Japanese) description into an English Marble prompt."""
    key = os.environ.get("GEMINI_API_KEY")
    if not key or not user_text:
        return user_text
    instruction = (
        "Rewrite the user's request as a prompt for a 3D world generator (World Labs Marble). "
        "Write 2-4 English sentences describing one vivid scene: the main subject placed in front of "
        "the viewer, its surroundings, lighting, time of day, colors and mood. Photorealistic unless "
        "the user asks for a style. "
        + ("The user also gave a photo; the text only adds direction to it. " if has_image else "")
        + "Output only the prompt.\n\nUser request: " + user_text
    )
    body = json.dumps({"contents": [{"parts": [{"text": instruction}]}]}).encode()
    req = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent",
        data=body, headers={"Content-Type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.load(r)
        text = d["candidates"][0]["content"]["parts"][0]["text"].strip()
        return text or user_text
    except Exception as e:  # fall back to the raw text
        print("gemini failed:", e, flush=True)
        return user_text


def read_worlds():
    if os.path.exists(WORLDS_JSON):
        with open(WORLDS_JSON, encoding="utf-8") as f:
            return json.load(f)
    return []


def run_job(job_id, prompt, image_path, label):
    try:
        set_job(job_id, status="prompt", message="説明を英語の指示文に整えています")
        final_prompt = scene_prompt(prompt, image_path is not None)
        set_job(job_id, status="generating", message="World Labs で生成中（数分かかります）",
                prompt_en=final_prompt)
        cmd = ["node", ".claude/scripts/world/generate-world.mjs", "--world", job_id]
        if final_prompt:
            cmd += ["--prompt", final_prompt]
        if image_path:
            cmd += ["--image", image_path]
        p = subprocess.run(cmd, cwd=BLASTER, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=60 * 30)
        if p.returncode != 0:
            raise RuntimeError((p.stderr or p.stdout)[-600:])
        out = os.path.join(BLASTER, "worlds", job_id, "output", "world")
        with open(os.path.join(out, "0-world.json"), encoding="utf-8") as f:
            meta = json.load(f)["assets"]["splats"]["semantics_metadata"]
        for size in ("500k", "150k"):
            shutil.copyfile(os.path.join(out, f"0-world-{size}.spz"),
                            os.path.join(SPLATS, f"{job_id}-{size}.spz"))
        thumb = os.path.join(out, "0-world-thumbnail.webp")
        if os.path.exists(thumb):
            shutil.copyfile(thumb, os.path.join(SPLATS, f"{job_id}-thumb.webp"))
        entry = {
            "key": job_id, "label": label, "file": f"./splats/{job_id}-500k.spz",
            "groundPlaneOffset": meta.get("ground_plane_offset", 0),
            "metricScale": meta.get("metric_scale_factor", 1),
            "flipY": True, "auto": True, "prompt": prompt, "created": time.strftime("%Y-%m-%d %H:%M"),
        }
        with jobs_lock:
            worlds = read_worlds()
            worlds.append(entry)
            with open(WORLDS_JSON, "w", encoding="utf-8") as f:
                json.dump(worlds, f, ensure_ascii=False, indent=1)
        set_job(job_id, status="done", message="できました", world=entry)
    except Exception as e:
        print("job failed:", job_id, e, flush=True)
        set_job(job_id, status="failed", message=f"失敗しました: {str(e)[:300]}")


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path.startswith(("/.token", "/serve.py", "/uploads", "/.git")):
            return self.send_json(404, {"error": "not found"})
        if u.path == "/api/jobs":
            if parse_qs(u.query).get("key", [""])[0] != TOKEN:
                return self.send_json(403, {"error": "合言葉が違います"})
            with jobs_lock:
                lst = sorted(jobs.values(), key=lambda j: j["created"], reverse=True)
            return self.send_json(200, lst)
        return super().do_GET()

    def do_POST(self):
        if urlparse(self.path).path != "/api/create":
            return self.send_json(404, {"error": "not found"})
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_IMAGE_BYTES * 1.4:
            return self.send_json(413, {"error": "画像が大きすぎます"})
        try:
            req = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return self.send_json(400, {"error": "bad json"})
        if req.get("key") != TOKEN:
            return self.send_json(403, {"error": "合言葉が違います"})
        prompt = (req.get("prompt") or "").strip()[:500]
        image_b64 = req.get("image")
        if not prompt and not image_b64:
            return self.send_json(400, {"error": "説明か写真のどちらかが必要です"})
        with jobs_lock:
            if any(j["status"] not in ("done", "failed") for j in jobs.values()):
                return self.send_json(429, {"error": "いま別の景色を生成中です。終わってから試してください"})
        job_id = "w" + time.strftime("%m%d-%H%M%S")
        image_path = None
        if image_b64:
            ext = req.get("ext") if req.get("ext") in ("jpg", "png", "webp") else "jpg"
            raw = base64.b64decode(re.sub(r"^data:[^,]+,", "", image_b64))
            if len(raw) > MAX_IMAGE_BYTES:
                return self.send_json(413, {"error": "画像が大きすぎます"})
            os.makedirs(UPLOADS, exist_ok=True)
            image_path = os.path.join(UPLOADS, f"{job_id}.{ext}")
            with open(image_path, "wb") as f:
                f.write(raw)
        label = (prompt[:14] + ("…" if len(prompt) > 14 else "")) if prompt else "写真から作った世界"
        with jobs_lock:
            jobs[job_id] = {"id": job_id, "status": "queued", "message": "受付しました", "label": label,
                            "created": time.time(), "updated": time.time()}
        threading.Thread(target=run_job, args=(job_id, prompt, image_path, label), daemon=True).start()
        return self.send_json(200, {"id": job_id})


def main():
    bind, port = sys.argv[1], int(sys.argv[2])
    os.makedirs(SPLATS, exist_ok=True)
    print(f"AR page: http://{bind}:{port}/?key={TOKEN}", flush=True)
    handler = functools.partial(Handler, directory=HERE)
    http.server.ThreadingHTTPServer((bind, port), handler).serve_forever()


if __name__ == "__main__":
    main()
