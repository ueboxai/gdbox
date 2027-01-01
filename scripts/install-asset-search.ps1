# Optional local visual search. Run explicitly with uv installed. No application startup downloads.
$ErrorActionPreference = 'Stop'
$runtime = Join-Path $HOME '.gdbox/asset-search/runtime'
$python = Join-Path $runtime 'Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    uv venv --python 3.12 $runtime
    if ($LASTEXITCODE) { throw 'Could not create the dedicated Python environment.' }
}
uv pip install --python $python 'transformers==4.57.6' 'pillow>=11' 'sentencepiece>=0.2' 'torch==2.9.1' --torch-backend cpu
if ($LASTEXITCODE) { throw 'Unable to install the local encoder.' }
& $python -I -c "from huggingface_hub import snapshot_download; snapshot_download('google/siglip2-large-patch16-256',revision='787800c8990e6f058423089178e718139608408c',allow_patterns=['*.json','tokenizer.model','model.safetensors'])"
if ($LASTEXITCODE) { throw 'Could not cache the SigLIP 2 weights.' }
Write-Output 'Open Smart search in your local asset library and enable visual search.'
