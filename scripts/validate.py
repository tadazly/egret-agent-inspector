#!/usr/bin/env python3
"""校验插件结构、版本一致性和 Skill 元数据。"""

import json
import py_compile
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "egret-agent-inspector"
PLUGIN = ROOT / "plugins" / NAME
SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


def load(path, errors):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        errors.append(f"{path.relative_to(ROOT)}: {e}")
        return {}


def versions():
    """返回各处声明的版本号，供校验和 set_version.py 复用。"""
    errors = []
    result = {
        "extension/manifest.json": load(PLUGIN / "extension" / "manifest.json", errors).get("version"),
        ".codex-plugin/plugin.json": load(PLUGIN / ".codex-plugin" / "plugin.json", errors).get("version"),
        ".claude-plugin/plugin.json": load(PLUGIN / ".claude-plugin" / "plugin.json", errors).get("version"),
        ".codebuddy-plugin/plugin.json": load(PLUGIN / ".codebuddy-plugin" / "plugin.json", errors).get("version"),
    }
    market = load(ROOT / ".claude-plugin" / "marketplace.json", errors)
    result[".claude-plugin/marketplace.json"] = next(
        (p.get("version") for p in market.get("plugins", []) if p.get("name") == NAME), None)
    return result, errors


def check_codex(errors):
    manifest = load(PLUGIN / ".codex-plugin" / "plugin.json", errors)
    if manifest.get("name") != NAME:
        errors.append(".codex-plugin/plugin.json: name mismatch")
    ui = manifest.get("interface", {})
    for field in ("displayName", "shortDescription", "longDescription", "developerName", "category", "websiteURL"):
        if not ui.get(field):
            errors.append(f".codex-plugin/plugin.json: interface.{field} is required")
    prompts = ui.get("defaultPrompt", [])
    if not prompts or len(prompts) > 3 or any(len(p) > 128 for p in prompts):
        errors.append(".codex-plugin/plugin.json: defaultPrompt must have 1-3 entries of <=128 chars")
    # Codex 专用配置不能叫 .mcp.json：WorkBuddy 会把插件根目录的 .mcp.json 和 mcp/*.json 合并进来并覆盖
    # 清单里的同名 server，而它在用户工作区启动 server，./scripts/start_mcp.js 这类相对路径就找不到了
    if manifest.get("mcpServers") != "./.codex-mcp.json":
        errors.append(".codex-plugin/plugin.json: mcpServers must reference ./.codex-mcp.json")
    for path in [PLUGIN / ".mcp.json", *sorted((PLUGIN / "mcp").glob("*.json"))]:
        if path.is_file():
            errors.append(f"{path.relative_to(PLUGIN).as_posix()}: Claude Code and WorkBuddy also load it; keep Codex MCP config in .codex-mcp.json")
    mcp = load(PLUGIN / ".codex-mcp.json", errors)
    server = mcp.get("mcpServers", {}).get(NAME, {})
    if not server:
        errors.append(f".codex-mcp.json: mcpServers.{NAME} is required")
    elif server.get("command") != "node" or server.get("args") != ["./scripts/start_mcp.js"]:
        errors.append(f".codex-mcp.json: mcpServers.{NAME} must use the cross-platform Node launcher")
    for arg in server.get("args", []):
        if arg.startswith("./") and not (PLUGIN / arg).is_file():
            errors.append(f".codex-mcp.json: missing {arg}")
    market = load(ROOT / ".agents" / "plugins" / "marketplace.json", errors)
    entry = next((p for p in market.get("plugins", []) if p.get("name") == NAME), None)
    if not entry or entry.get("source", {}).get("path") != f"./plugins/{NAME}":
        errors.append(".agents/plugins/marketplace.json: plugin entry missing or wrong path")


def check_launcher_manifest(directory, root_var, errors):
    """Claude Code 与 WorkBuddy 的清单都要用 bin/ 下的启动器启动 MCP server。"""
    manifest = load(PLUGIN / directory / "plugin.json", errors)
    if manifest.get("name") != NAME:
        errors.append(f"{directory}/plugin.json: name mismatch")
    # 插件 MCP 配置不分平台：命令名写死哪个解释器都有平台起不来（macOS 没有 python，
    # Windows 的 python3 常是商店占位程序），交给 bin/ 下的启动器按平台挑 Python
    command = f"${{{root_var}}}/bin/egret-mcp"
    server = manifest.get("mcpServers", {}).get(NAME, {})
    if server.get("command") != command or server.get("args"):
        errors.append(f"{directory}/plugin.json: MCP command must be {command} without args")
    return manifest


def check_claude(errors):
    check_launcher_manifest(".claude-plugin", "CLAUDE_PLUGIN_ROOT", errors)
    market = load(ROOT / ".claude-plugin" / "marketplace.json", errors)
    entry = next((p for p in market.get("plugins", []) if p.get("name") == NAME), None)
    if not entry or entry.get("source") != f"./plugins/{NAME}":
        errors.append(".claude-plugin/marketplace.json: plugin entry missing or wrong source")
    sh, cmd = PLUGIN / "bin" / "egret-mcp", PLUGIN / "bin" / "egret-mcp.cmd"
    sh_bytes = sh.read_bytes() if sh.is_file() else b""
    if not sh_bytes.startswith(b"#!/bin/sh\n") or b"\r" in sh_bytes:
        errors.append("bin/egret-mcp: must be a POSIX sh script with LF line endings")
    elif shutil.which("git"):
        mode = subprocess.run(["git", "ls-files", "-s", str(sh)], cwd=ROOT, capture_output=True, text=True).stdout
        if mode and not mode.startswith("100755"):
            errors.append("bin/egret-mcp: must be executable in git (git update-index --chmod=+x)")
    cmd_bytes = cmd.read_bytes() if cmd.is_file() else b""
    if not cmd_bytes.isascii() or b"\r\n" not in cmd_bytes or b"\n" in cmd_bytes.replace(b"\r\n", b""):
        errors.append("bin/egret-mcp.cmd: must be ASCII with CRLF line endings (cmd.exe reads it in the console code page)")


def check_codebuddy(errors):
    # WorkBuddy 优先读 .codebuddy-plugin/，有它就不再看 .claude-plugin/
    manifest = check_launcher_manifest(".codebuddy-plugin", "CODEBUDDY_PLUGIN_ROOT", errors)
    if manifest.get("skills") != "./skills":
        errors.append(".codebuddy-plugin/plugin.json: skills must be ./skills")


def check_skills(errors):
    skills = sorted(p for p in (PLUGIN / "skills").iterdir() if p.is_dir())
    if not skills:
        errors.append("skills/: no skills found")
    for skill in skills:
        text = (skill / "SKILL.md").read_text(encoding="utf-8") if (skill / "SKILL.md").is_file() else ""
        match = re.match(r"^---\n(.*?)\n---\n", text, re.S)
        meta = dict(re.findall(r"^(\w+):\s*(.+)$", match.group(1), re.M)) if match else {}
        if meta.get("name") != skill.name:
            errors.append(f"skills/{skill.name}: frontmatter name must equal directory name")
        if not meta.get("description"):
            errors.append(f"skills/{skill.name}: description is required")
        for link in re.findall(r"\]\(([^)#]+)(?:#[^)]*)?\)", text):
            if not link.startswith("http") and not (skill / link).exists():
                errors.append(f"skills/{skill.name}: broken link {link}")


def check_python(errors):
    for path in list((PLUGIN / "server").glob("*.py")) + list((PLUGIN / "scripts").glob("*.py")):
        try:
            py_compile.compile(str(path), doraise=True, cfile=None)
        except py_compile.PyCompileError as e:
            errors.append(str(e))


def check_node(errors):
    launcher = PLUGIN / "scripts" / "start_mcp.js"
    extension_files = ["mcp/pageAgent.js", "mcp/e3a.js", "mcp/bridge.js", "injectScripts.min.js",
                       "contentScripts.min.js", "devtoolinit.js", "ipt/panel/scripts/Loader.js"]
    node = shutil.which("node")
    if not launcher.is_file():
        errors.append("scripts/start_mcp.js: missing")
    elif not node:
        errors.append("node: required to launch Codex MCP server")
    elif subprocess.run([node, "--check", str(launcher)], capture_output=True).returncode:
        errors.append("scripts/start_mcp.js: syntax error")
    for name in extension_files:
        if node and subprocess.run([node, "--check", str(PLUGIN / "extension" / name)], capture_output=True).returncode:
            errors.append(f"extension/{name}: syntax error")


def check_ocr(errors):
    swift = PLUGIN / "scripts" / "ocr_macos.swift"
    powershell = PLUGIN / "scripts" / "ocr_windows.ps1"
    if not swift.is_file():
        errors.append("scripts/ocr_macos.swift: missing")
    if not powershell.is_file():
        errors.append("scripts/ocr_windows.ps1: missing")
    else:
        source = powershell.read_bytes()
        if not source.startswith(b"\xef\xbb\xbf") and not source.isascii():
            errors.append("scripts/ocr_windows.ps1: Windows PowerShell 5.1 requires UTF-8 BOM or ASCII-only source")
    xcrun = shutil.which("xcrun")
    if sys.platform == "darwin" and xcrun and subprocess.run(
            [xcrun, "swiftc", "-parse", str(swift)], capture_output=True).returncode:
        errors.append("scripts/ocr_macos.swift: syntax error")


def check_page_agent(errors):
    page = (PLUGIN / "extension" / "mcp" / "pageAgent.js").read_text(encoding="utf-8")
    bridge = (PLUGIN / "extension" / "mcp" / "bridge.js").read_text(encoding="utf-8")
    page_version = re.search(r'var VERSION = "([^"]+)"', page)
    bridge_version = re.search(r'const AGENT_VERSION = "([^"]+)"', bridge)
    if not page_version or not bridge_version or page_version.group(1) != bridge_version.group(1):
        errors.append("extension/mcp: pageAgent.js VERSION must match bridge.js AGENT_VERSION")


def main():
    found, errors = versions()
    values = set(found.values())
    if len(values) != 1 or not SEMVER.match(str(next(iter(values)))):
        errors.append("versions must be identical semver: " + json.dumps(found))
    check_codex(errors)
    check_claude(errors)
    check_codebuddy(errors)
    check_skills(errors)
    check_python(errors)
    check_node(errors)
    check_ocr(errors)
    check_page_agent(errors)
    if errors:
        print("validation failed:", *("- " + e for e in errors), sep="\n", file=sys.stderr)
        return 1
    print(f"validation passed ({NAME} {found['extension/manifest.json']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
