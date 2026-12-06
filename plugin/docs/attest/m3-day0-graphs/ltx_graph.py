import json, urllib.request, time, sys

GRAPH = {
  "1":  {"class_type": "UNETLoader", "inputs": {"unet_name": "ltx-2.5-22b-distilled-transformer-nvfp4.safetensors", "weight_dtype": "default"}},
  "2":  {"class_type": "CLIPLoader", "inputs": {"clip_name": "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "type": "ltxv", "device": "default"}},
  "3":  {"class_type": "VAELoader", "inputs": {"vae_name": "ltx-2.5-video-vae-bf16.safetensors"}},
  "4":  {"class_type": "VAELoader", "inputs": {"vae_name": "ltx-2.5-audio-vae-bf16.safetensors"}},
  "5":  {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": "A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains"}},
  "6":  {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": "pc game, console game, video game, cartoon, childish, ugly"}},
  "7":  {"class_type": "LTXVConditioning", "inputs": {"positive": ["5", 0], "negative": ["6", 0], "frame_rate": 24.0}},
  "8":  {"class_type": "EmptyLTXVLatentVideo", "inputs": {"width": 512, "height": 512, "length": 49, "batch_size": 1}},
  "9":  {"class_type": "LTXVEmptyLatentAudio", "inputs": {"frames_number": 49, "frame_rate": 25.0, "batch_size": 1, "audio_vae": ["4", 0]}},
  "10": {"class_type": "LTXVConcatAVLatent", "inputs": {"video_latent": ["8", 0], "audio_latent": ["9", 0]}},
  "11": {"class_type": "LTXVDualCFGGuider", "inputs": {"model": ["1", 0], "positive": ["7", 0], "negative": ["7", 0], "video_cfg": 1.0, "audio_cfg": 1.0}},
  "12": {"class_type": "ManualSigmas", "inputs": {"sigmas": "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"}},
  "13": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler_ancestral"}},
  "14": {"class_type": "RandomNoise", "inputs": {"noise_seed": 42}},
  "15": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["14", 0], "guider": ["11", 0], "sampler": ["13", 0], "sigmas": ["12", 0], "latent_image": ["10", 0]}},
  "16": {"class_type": "LTXVSeparateAVLatent", "inputs": {"av_latent": ["15", 0]}},
  "17": {"class_type": "VAEDecodeTiled", "inputs": {"samples": ["16", 0], "vae": ["3", 0], "tile_size": 512, "overlap": 64, "temporal_size": 64, "temporal_overlap": 16}},
  "18": {"class_type": "LTXVAudioVAEDecode", "inputs": {"samples": ["16", 1], "audio_vae": ["4", 0]}},
  "19": {"class_type": "CreateVideo", "inputs": {"images": ["17", 0], "fps": 24.0, "audio": ["18", 0]}},
  "20": {"class_type": "SaveVideo", "inputs": {"video": ["19", 0], "filename_prefix": "m3_day0/ltx25_t2v_nvfp4_min", "format": "auto", "codec": "auto"}},
}

def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

def get(url):
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.loads(r.read())

t0 = time.time()
try:
    resp = post("http://127.0.0.1:8188/prompt", {"prompt": GRAPH, "client_id": "m3-day0-probe"})
except urllib.error.HTTPError as e:
    print("SUBMIT_FAILED", e.code); print(e.read().decode()[:3000]); sys.exit(1)
pid = resp.get("prompt_id")
print(f"SUBMITTED prompt_id={pid}", flush=True)

peak_used = 0; last_state = None
deadline = t0 + 1800
while time.time() < deadline:
    time.sleep(5)
    try:
        st = get("http://127.0.0.1:8188/system_stats")
        free = st["devices"][0]["vram_free"]; total = st["devices"][0]["vram_total"]
        used = total - free
        if used > peak_used: peak_used = used
        h = get(f"http://127.0.0.1:8188/history/{pid}")
        if h:
            entry = h.get(pid, {})
            print(f"DONE t={time.time()-t0:.1f}s status={json.dumps(entry.get('status', {}))}", flush=True)
            print("OUTPUTS:", json.dumps(entry.get("outputs", {}), ensure_ascii=False)[:800], flush=True)
            if entry.get("status", {}).get("status_str") != "success":
                print("NODE_ERRORS:", json.dumps(entry.get("status", {}).get("messages", []), ensure_ascii=False)[:2000], flush=True)
            print(f"PEAK_VRAM_USED={peak_used/2**30:.2f}GiB", flush=True)
            break
        q = get("http://127.0.0.1:8188/queue")
        state = f"running={len(q.get('queue_running', []))} pending={len(q.get('queue_pending', []))} vram_free={free/2**30:.1f}GiB"
        if state != last_state:
            print(f"t={time.time()-t0:.0f}s {state} peak={peak_used/2**30:.1f}GiB", flush=True)
            last_state = state
    except Exception as e:
        print(f"poll_err {type(e).__name__}: {e}", flush=True)
else:
    print("TIMEOUT_30MIN", flush=True)
