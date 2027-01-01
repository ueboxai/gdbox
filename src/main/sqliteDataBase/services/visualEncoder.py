"""One local SigLIP 2 encoder. The parent supplies bytes only, never a URL or a model id."""
import os
import sys
import io
import json
import base64
import warnings

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  TOKENIZERS_PARALLELISM="false", USE_TF="0", USE_FLAX="0")
import torch
from PIL import Image, ImageOps
from transformers import AutoImageProcessor, AutoModel, AutoTokenizer

Image.MAX_IMAGE_PIXELS = 20000000
warnings.simplefilter("error", Image.DecompressionBombWarning)
torch.set_num_threads(min(6, max(1, (os.cpu_count() or 4) // 2)))
device = "cuda" if torch.cuda.is_available() else "cpu"
root = sys.argv[1]
pictures = AutoImageProcessor.from_pretrained(root, local_files_only=True, trust_remote_code=False, use_fast=False)
# The slow tokenizer goes through sentencepiece, which cannot open a non-ASCII path on Windows.
tokenizer = AutoTokenizer.from_pretrained(root, local_files_only=True, trust_remote_code=False, use_fast=True)
model = AutoModel.from_pretrained(root, local_files_only=True, trust_remote_code=False,
                                 use_safetensors=True).eval().to(device)
if device == "cuda":
    model.half()

def picture(data):
    with Image.open(io.BytesIO(base64.b64decode(data, validate=True)),
                    formats=("PNG", "JPEG", "WEBP", "BMP", "GIF")) as image:
        if image.width * image.height > Image.MAX_IMAGE_PIXELS:
            raise ValueError("image dimensions")
        im = ImageOps.exif_transpose(image).convert("RGBA")
        canvas = Image.new("RGB", im.size, (127, 127, 127))
        canvas.paste(im, mask=im.getchannel("A"))
        return canvas

@torch.inference_mode()
def encode(request):
    text = request.get("text")
    if text:
        inputs = tokenizer([text], padding="max_length", truncation=True, max_length=64, return_tensors="pt")
        values = model.get_text_features(**inputs.to(device))
        slots = [0]
    else:
        images, slots = [], []
        for index, data in enumerate(request["images"]):
            try:
                images.append(picture(data))
                slots.append(index)
            except Exception:
                continue
        if not images:
            return [None] * len(request["images"])
        inputs = pictures(images=images, return_tensors="pt")
        values = model.get_image_features(pixel_values=inputs.pixel_values.to(device, dtype=model.dtype))
    if not torch.is_tensor(values):
        values = values.pooler_output
    vectors = torch.nn.functional.normalize(values.float(), dim=1).cpu()
    if vectors.shape[1] != 1024 or not torch.isfinite(vectors).all():
        raise ValueError("invalid embedding")
    result = [None] * (1 if text else len(request["images"]))
    for index, vector in zip(slots, vectors):
        result[index] = base64.b64encode(vector.numpy().astype("<f4").tobytes()).decode("ascii")
    return result

for line in sys.stdin.buffer:
    try:
        print(json.dumps(encode(json.loads(line))), flush=True)
    except Exception as error:
        print(json.dumps({"error": type(error).__name__}), flush=True)
