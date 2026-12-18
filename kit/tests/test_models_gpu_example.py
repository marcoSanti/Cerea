"""The GPU local-models example (tools/models/compose.gpu.example.yaml).

Two vLLM servers on one card: static checks plus a compose resolve. It must resolve
beside the kit's compose.yaml and beside the CPU models example, publish no port,
keep its memory fractions under one card, pin its images, and hold no secret.
Standard library only.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = ROOT / "tools" / "models" / "compose.gpu.example.yaml"
CPU_EXAMPLE = ROOT / "tools" / "models" / "compose.override.example.yaml"
DOCKERFILE = ROOT / "tools" / "models" / "vllm-audio" / "Dockerfile"
README = (ROOT / "README.md").read_text(encoding="utf-8")
ENV_EXAMPLE = (ROOT / ".env.example").read_text(encoding="utf-8")


def _config(*overrides: Path) -> dict:
    env = re.sub(
        r"^([A-Z_]*(?:PASSWORD|SECRET|KEY|DIGEST)[A-Z_]*)=''$",
        r"\1='ci-placeholder'",
        ENV_EXAMPLE,
        flags=re.MULTILINE,
    )
    with tempfile.TemporaryDirectory(prefix="models-gpu-compose-") as tmp:
        envfile = Path(tmp) / "env"
        envfile.write_text(env, encoding="utf-8")
        # The project directory is the kit's, as for an operator (`-f compose.yaml -f ...`),
        # so the example's relative build path resolves.
        cmd = ["docker", "compose", "--project-directory", str(ROOT), "--env-file", str(envfile)]
        cmd += ["-f", str(ROOT / "compose.yaml")]
        for o in overrides:
            cmd += ["-f", str(o)]
        done = subprocess.run(cmd + ["config", "--format", "json"], capture_output=True, text=True, timeout=90, cwd=tmp)
    if done.returncode != 0 and "unknown shorthand flag" in done.stderr:
        raise unittest.SkipTest("docker compose too old for --format json")
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


class GpuExampleText(unittest.TestCase):
    def test_images_and_models_are_pinned(self):
        text = EXAMPLE.read_text(encoding="utf-8")
        self.assertNotIn(":latest", text)
        self.assertIn("vllm/vllm-openai:v", text)
        self.assertRegex(text, r"--revision=[0-9a-f]{40}")  # the community INT8 build, to a commit
        self.assertRegex(DOCKERFILE.read_text(encoding="utf-8"), r"vllm/vllm-openai:v\d+\.\d+\.\d+")
        self.assertNotIn("==*", DOCKERFILE.read_text(encoding="utf-8"))

    def test_no_published_port_no_socket_no_token(self):
        text = EXAMPLE.read_text(encoding="utf-8")
        self.assertNotRegex(text, r"(?m)^\s*ports:")
        self.assertNotIn("docker.sock", text)
        # An HF token, if one is ever needed, is read from the environment and only in a comment.
        self.assertNotRegex(text, r"(?m)^\s*HF_TOKEN:")
        self.assertNotRegex(text, r"hf_[A-Za-z0-9]{20,}")

    def test_readme_names_the_example_and_the_urls(self):
        for needle in (
            "tools/models/compose.gpu.example.yaml",
            "http://voxtral:8000/v1",
            "http://guardian:8000/v1",
            "granite-guardian-4",
        ):
            self.assertIn(needle, README)


@unittest.skipUnless(shutil.which("docker"), "needs docker compose")
class GpuExampleResolves(unittest.TestCase):
    def test_both_services_resolve_on_the_nvidia_runtime_unpublished_and_capped(self):
        model = _config(EXAMPLE)
        for name in ("voxtral", "guardian"):
            svc = model["services"][name]
            self.assertNotIn("ports", svc, name)
            self.assertEqual(svc["runtime"], "nvidia", name)
            self.assertTrue(svc.get("cpus"), name)
            self.assertTrue(svc.get("mem_limit"), name)
            self.assertEqual(svc["cap_drop"], ["ALL"], name)
            self.assertIn("no-new-privileges:true", svc["security_opt"], name)
            self.assertIn("healthcheck", svc, name)
            self.assertIn("local-models-hf", [v["source"] for v in svc["volumes"]], name)
        self.assertIn("local-models-hf", model["volumes"])
        # The guardian waits for voxtral to be healthy: each measures the free memory at start.
        dep = model["services"]["guardian"]["depends_on"]["voxtral"]
        self.assertEqual(dep["condition"], "service_healthy")

    def test_the_two_memory_fractions_leave_the_card_under_one(self):
        model = _config(EXAMPLE)
        total = 0.0
        for name in ("voxtral", "guardian"):
            command = model["services"][name]["command"]
            (fraction,) = [c.split("=", 1)[1] for c in command if c.startswith("--gpu-memory-utilization=")]
            total += float(fraction)
        self.assertLess(total, 1.0)

    def test_it_is_on_the_stacks_default_network_beside_the_gateway(self):
        model = _config(EXAMPLE)
        for name in ("voxtral", "guardian"):
            self.assertIn("default", model["services"][name]["networks"], name)
        self.assertIn("default", model["services"]["gateway"]["networks"])

    def test_merges_with_the_cpu_models_example(self):
        model = _config(CPU_EXAMPLE, EXAMPLE)
        for name in ("embed", "whisper", "voxtral", "guardian"):
            self.assertIn(name, model["services"])


if __name__ == "__main__":
    unittest.main()
