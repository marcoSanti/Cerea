# vLLM's stock image plus the audio libraries Voxtral needs.
#
# The model card says to install soundfile and soxr beside vLLM (mistral-common's
# `audio` extra); the stock image has neither, and the server fails at its first
# audio warm-up with "soundfile is not installed". That is the only change: the
# same vLLM, the same entrypoint. Built on your machine by `docker compose up --build`
# (see compose.gpu.example.yaml); nothing is pushed. The versions are pinned: the
# transitive soundfile and soxr too.
ARG VLLM_IMAGE=vllm/vllm-openai:v0.35.0
FROM ${VLLM_IMAGE}
RUN pip install --no-cache-dir "mistral-common[audio]==1.13.1" "soundfile==0.14.0" "soxr==1.2.0"
