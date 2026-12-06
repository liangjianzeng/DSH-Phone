import json, urllib.request, time, sys

GRAPH = {
  "1":  {"class_type": "UNETLoader", "inputs": {"unet_name": "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "weight_dtype": "default"}},
  "2":  {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}},
  "3":  {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_video_vae_fp16.safetensors"}},
  "4":  {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}},
  "5":  {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "strength_model": 1.0}},
  "6":  {"class_type": "MiniMaxH3ImageToVideo", "inputs": {"clip": ["2", 0], "vae": ["3", 0],
        "prompt": "A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains",
        "width": 832, "height": 480, "length": 39}},
  "7":  {"class_type": "BasicGuider", "inputs": {"model": ["5", 0], "conditioning": ["6", 0]}},
  "8":  {"class_type": "BasicScheduler", "inputs": {"model": ["5", 0], "scheduler": "simple", "steps": 4, "denoise": 1.0}},
  "9":  {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
  "10": {"class_type": "RandomNoise", "inputs": {"noise_seed": 42}},
  "11": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["10", 0], "guider": ["7", 0], "sampler": ["9", 0], "sigmas": ["8", 0], "latent_image": ["6", 1]}},
  "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
  "13": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["11", 0], "vae": ["4", 0]}},
  "14": {"class_type": "CreateVideo", "inputs": {"images": ["12", 0], "fps": 24.0, "audio": ["13", 0]}},
  "15": {"class_type": "SaveVideo", "inputs": {"video": ["14", 0], "filename_prefix": "m3_day0/h3_t2v_min", "format": "auto", "codec": "auto"}},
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
    body = e.read().decode()
    print("SUBMIT_FAILED", e.code)
    print(body[:3000])
    sys.exit(1)
pid = resp.get("prompt_id")
print(f"SUBMITTED prompt_id={pid} t0={t0:.1f}", flush=True)

# 轮询：每 5s 记一次 /system_stats vram_free + /queue 状态，最长 30 分钟
peak_used = 0
last_state = None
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
            status = entry.get("status", {})
            print(f"DONE t={time.time()-t0:.1f}s status={json.dumps(status)}", flush=True)
            outs = entry.get("outputs", {})
            print("OUTPUTS:", json.dumps(outs, ensure_ascii=False)[:800], flush=True)
            print(f"PEAK_VRAM_USED={peak_used/2**30:.2f}GiB (total {total/2**30:.1f}GiB)", flush=True)
            break
        q = get("http://127.0.0.1:8188/queue")
        running = q.get("queue_running", []); pending = q.get("queue_pending", [])
        state = f"running={len(running)} pending={len(pending)} vram_free={free/2**30:.1f}GiB"
        if state != last_state:
            print(f"t={time.time()-t0:.0f}s {state} peak={peak_used/2**30:.1f}GiB", flush=True)
            last_state = state
    except Exception as e:
        print(f"poll_err {type(e).__name__}: {e}", flush=True)
else:
    print("TIMEOUT_30MIN", flush=True)
