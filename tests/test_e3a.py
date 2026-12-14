"""e3a 画布与舞台坐标兼容性。"""

import shutil
import subprocess
import unittest
from pathlib import Path

from test_mcp_server import BRIDGE


@unittest.skipUnless(shutil.which("node"), "e3a 行为测试需要 Node.js")
class E3ATest(unittest.TestCase):
    def test_projected_controls(self):
        fixture = Path(__file__).parent / "fixtures" / "e3a.cjs"
        result = subprocess.run(["node", str(fixture), str(BRIDGE)], capture_output=True,
                                encoding="utf-8", timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
