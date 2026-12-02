$ErrorActionPreference = "Stop"

Write-Host "Installing AETHERA Desktop Agent dependencies..." -ForegroundColor Cyan
python -m pip install --upgrade pip
python -m pip install uiautomation pywin32 fastapi uvicorn pydantic mss pillow rapidocr-onnxruntime torch transformers accelerate

Write-Host "Pre-caching local NLU model (Qwen/Qwen2.5-0.5B-Instruct)..." -ForegroundColor Cyan
python -c "import sys; sys.path.insert(0, '.'); from local_nlu import get_llm; get_llm(); print('Model cached locally.')"

Write-Host "AETHERA Desktop Agent setup complete! Run start_desktop_agent.bat to start." -ForegroundColor Green
