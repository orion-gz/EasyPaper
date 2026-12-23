"""venv_manager.py 순수 로직 테스트. 실제 venv 생성/실행 없이, 가짜
디렉터리 구조(bin/python 존재 여부)만으로 판단 분기를 검증한다."""
import os
import sys

import pytest

import venv_manager


def _make_fake_venv(base_dir):
    bin_dir = "Scripts" if sys.platform == "win32" else "bin"
    python_name = "python.exe" if sys.platform == "win32" else "python"
    os.makedirs(os.path.join(base_dir, bin_dir), exist_ok=True)
    python_path = os.path.join(base_dir, bin_dir, python_name)
    with open(python_path, "w") as f:
        f.write("")
    return python_path


def test_required_venv_for_engine():
    assert venv_manager.required_venv_for_engine("mineru") == venv_manager.MINERU_VENV
    for engine in ["pymupdf", "pdfplumber", "marker"]:
        assert venv_manager.required_venv_for_engine(engine) == venv_manager.DEFAULT_VENV


def test_restart_required_for_engine_false_when_target_venv_missing(tmp_path, monkeypatch):
    missing_venv = tmp_path / "does-not-exist"
    monkeypatch.setattr(venv_manager, "MINERU_VENV", str(missing_venv))
    # mineru venv가 아예 설치 전이면 재시작해봐야 의미 없다(폴백될 뿐)
    assert venv_manager.restart_required_for_engine("mineru") is False


def test_restart_required_for_engine_true_when_different_venv(tmp_path, monkeypatch):
    target_venv = tmp_path / "mineru-venv"
    target_venv.mkdir()
    _make_fake_venv(str(target_venv))
    monkeypatch.setattr(venv_manager, "MINERU_VENV", str(target_venv))
    monkeypatch.setattr(venv_manager, "current_venv_root", lambda: os.path.realpath(sys.prefix))

    assert venv_manager.restart_required_for_engine("mineru") is True


def test_restart_required_for_engine_false_when_already_active(tmp_path, monkeypatch):
    target_venv = tmp_path / "mineru-venv"
    target_venv.mkdir()
    _make_fake_venv(str(target_venv))
    monkeypatch.setattr(venv_manager, "MINERU_VENV", str(target_venv))
    monkeypatch.setattr(venv_manager, "current_venv_root", lambda: os.path.realpath(str(target_venv)))

    assert venv_manager.restart_required_for_engine("mineru") is False


@pytest.mark.parametrize(
    ("platform_name", "expected_parts"),
    [
        ("darwin", ("bin", "python")),
        ("linux", ("bin", "python")),
        ("win32", ("Scripts", "python.exe")),
    ],
)
def test_venv_python_is_platform_aware(monkeypatch, platform_name, expected_parts):
    monkeypatch.setattr(venv_manager.sys, "platform", platform_name)
    path = venv_manager.venv_python("/parser-venv")
    assert path == os.path.join("/parser-venv", *expected_parts)


def test_packaged_desktop_installs_outside_read_only_bundle(tmp_path, monkeypatch):
    app_data = tmp_path / "app-data"
    monkeypatch.setattr(venv_manager.sys, "frozen", True, raising=False)
    monkeypatch.setenv("EASYPAPER_DESKTOP", "1")
    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(app_data))

    command = venv_manager.parser_install_command("marker")

    assert venv_manager.is_packaged_desktop() is True
    assert command == [
        sys.executable,
        "--easypaper-install-pdf-parser",
        "marker",
    ]
    assert venv_manager.parser_packages_dir("marker") == str(
        app_data / "pdf-parser-packages" / "marker"
    )
    assert "-m" not in command


def test_packaged_installer_atomically_publishes_verified_package(tmp_path, monkeypatch):
    import pip._internal.cli.main as pip_cli

    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(tmp_path))

    def fake_pip_main(args):
        staging = args[args.index("--target") + 1]
        os.makedirs(os.path.join(staging, "pdfplumber"))
        return 0

    monkeypatch.setattr(pip_cli, "main", fake_pip_main)

    result = venv_manager.run_packaged_parser_installer(
        ["--easypaper-install-pdf-parser", "pdfplumber"]
    )

    assert result == 0
    assert venv_manager.is_parser_installed("pdfplumber") is True
    assert not list((tmp_path / "pdf-parser-packages").glob(".pdfplumber-install-*"))


def test_windows_frozen_installer_registers_distlib_resource_finder(monkeypatch):
    from pip._vendor import distlib
    from pip._vendor.distlib import resources

    class FakeFrozenLoader:
        pass

    loader_type = FakeFrozenLoader
    monkeypatch.setattr(venv_manager.sys, "platform", "win32")
    monkeypatch.setattr(venv_manager.sys, "frozen", True, raising=False)
    monkeypatch.setattr(distlib, "__loader__", loader_type())
    resources._finder_registry.pop(loader_type, None)

    try:
        venv_manager._register_windows_frozen_distlib_finder()
        assert resources._finder_registry[loader_type] is resources.ResourceFinder
    finally:
        resources._finder_registry.pop(loader_type, None)


@pytest.mark.parametrize("engine, module", [("marker", "marker"), ("mineru", "mineru")])
def test_packaged_installer_keeps_existing_package_when_upgrade_fails(
    tmp_path, monkeypatch, engine, module
):
    import pip._internal.cli.main as pip_cli

    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(tmp_path))
    existing = tmp_path / "pdf-parser-packages" / engine / module
    existing.mkdir(parents=True)

    monkeypatch.setattr(pip_cli, "main", lambda _args: 1)

    result = venv_manager.run_packaged_parser_installer(
        ["--easypaper-install-pdf-parser", engine]
    )

    assert result == 1
    assert existing.is_dir()
    assert not list((tmp_path / "pdf-parser-packages").glob(f".{engine}-install-*"))


def test_packaged_parser_activation_and_restart_decision(tmp_path, monkeypatch):
    app_data = tmp_path / "app-data"
    package_dir = app_data / "pdf-parser-packages" / "mineru"
    (package_dir / "mineru").mkdir(parents=True)

    monkeypatch.setattr(venv_manager.sys, "frozen", True, raising=False)
    monkeypatch.setenv("EASYPAPER_DESKTOP", "1")
    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(app_data))
    monkeypatch.setattr(venv_manager, "_active_engine", "pymupdf")

    assert venv_manager.restart_required_for_engine("mineru") is True

    original_path = list(sys.path)
    try:
        venv_manager.relaunch_into_required_venv("mineru")
        assert sys.path == original_path + [str(package_dir)]
        assert venv_manager.restart_required_for_engine("mineru") is False
        assert venv_manager.restart_required_for_engine("pymupdf") is True
    finally:
        sys.path[:] = original_path
        venv_manager._active_engine = "pymupdf"



@pytest.mark.parametrize("engine", ["pdfplumber", "marker", "mineru"])
def test_packaged_restart_preserves_bundled_dependencies(tmp_path, engine):
    """Fresh startup must not load incompatible pip --target dependencies."""
    import subprocess

    bundle = tmp_path / "bundle"
    bundle.mkdir()
    (bundle / "startup_dependency.py").write_text("SOURCE = 'bundle'\n")
    packages = tmp_path / "pdf-parser-packages" / engine
    module = venv_manager.PARSER_PACKAGES[engine][1]
    (packages / module).mkdir(parents=True)
    (packages / module / "__init__.py").write_text("AVAILABLE = True\n")
    (packages / "startup_hook.pth").write_text(
        "import sys; sys.exit('optional package hook ran during startup')\n"
    )
    (packages / "startup_dependency.py").write_text(
        "raise RuntimeError('incompatible parser dependency at startup')\n"
    )
    script = """
import sys
import venv_manager
sys.frozen = True
sys.path[:] = [p for p in sys.path if 'site-packages' not in p]
sys.path.insert(0, sys.argv[1])
venv_manager.relaunch_into_required_venv(sys.argv[2])
import startup_dependency
assert startup_dependency.SOURCE == 'bundle'
assert __import__(sys.argv[3]).AVAILABLE
assert not venv_manager.restart_required_for_engine(sys.argv[2])
"""
    env = dict(os.environ, EASYPAPER_DESKTOP="1", EASYPAPER_CONFIG_DIR=str(tmp_path))
    result = subprocess.run(
        [sys.executable, "-c", script, str(bundle), engine, module],
        cwd=os.path.dirname(venv_manager.__file__), env=env,
        capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, result.stderr


def test_packaged_installer_configures_windows_streams_as_utf8(monkeypatch):
    class FakeStream:
        def __init__(self):
            self.config = None
            self.output = []

        def reconfigure(self, **kwargs):
            self.config = kwargs

        def write(self, value):
            self.output.append(value)
            return len(value)

        def flush(self):
            return None

    stdout = FakeStream()
    stderr = FakeStream()
    monkeypatch.setattr(venv_manager.sys, "platform", "win32")
    monkeypatch.setattr(venv_manager.sys, "stdout", stdout)
    monkeypatch.setattr(venv_manager.sys, "stderr", stderr)

    result = venv_manager.run_packaged_parser_installer(
        ["--easypaper-install-pdf-parser", "unsupported"]
    )

    assert result == 2
    assert stdout.config == {"encoding": "utf-8", "errors": "replace"}
    assert stderr.config == {"encoding": "utf-8", "errors": "replace"}


@pytest.mark.parametrize("has_wheelhouse", [True, False])
def test_packaged_mineru_never_launches_source_builds(tmp_path, monkeypatch, has_wheelhouse):
    import pip._internal.cli.main as pip_cli
    from packaging.requirements import Requirement

    monkeypatch.setenv("EASYPAPER_CONFIG_DIR", str(tmp_path / "app-data"))
    monkeypatch.setattr(venv_manager, "_BACKEND_DIR", str(tmp_path / "bundle"))
    wheelhouse = tmp_path / "bundle" / "parser-wheels"
    if has_wheelhouse:
        wheelhouse.mkdir(parents=True)

    def fake_pip_main(args):
        assert "--only-binary=:all:" in args
        if has_wheelhouse:
            assert args[args.index("--find-links") + 1] == str(wheelhouse)
        else:
            assert "--find-links" not in args
        requirement = Requirement(args[-1])
        assert requirement.name == "mineru"
        assert requirement.extras == {"pipeline"}
        assert "2.7.6" in requirement.specifier
        assert "3.0.0" not in requirement.specifier
        os.makedirs(os.path.join(args[args.index("--target") + 1], "mineru"))
        return 0

    monkeypatch.setattr(pip_cli, "main", fake_pip_main)
    assert venv_manager.run_packaged_parser_installer(
        ["--easypaper-install-pdf-parser", "mineru"]
    ) == 0
    assert venv_manager.is_parser_installed("mineru")


def _marker_ocr_host(monkeypatch, *binaries, nvidia=False, **env):
    for name in ("SURYA_INFERENCE_URL", "SURYA_INFERENCE_BACKEND", "LLAMA_CPP_BINARY"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    found = {*binaries, *(["nvidia-smi"] if nvidia else [])}
    monkeypatch.setattr(venv_manager.shutil, "which", lambda name: f"/bin/{name}" if name in found else None)
    monkeypatch.setattr(venv_manager.os.path, "exists", lambda _path: False)
    return venv_manager.marker_ocr_missing_tool()


def test_marker_ocr_names_the_missing_tool(monkeypatch):
    assert _marker_ocr_host(monkeypatch) == "llama-server"
    assert _marker_ocr_host(monkeypatch, "llama-server") is None
    # surya serves the model from a vLLM container on NVIDIA machines.
    assert _marker_ocr_host(monkeypatch, "llama-server", nvidia=True) == "Docker"
    assert _marker_ocr_host(monkeypatch, "docker", nvidia=True) is None


def test_marker_ocr_honours_surya_settings(monkeypatch, tmp_path):
    binary = tmp_path / "my-llama"
    binary.write_text("")
    assert _marker_ocr_host(monkeypatch, SURYA_INFERENCE_URL="http://127.0.0.1:9/v1") is None
    assert _marker_ocr_host(monkeypatch, LLAMA_CPP_BINARY=str(binary)) is None
    assert _marker_ocr_host(monkeypatch, "llama-server", nvidia=True, SURYA_INFERENCE_BACKEND="llamacpp") is None
