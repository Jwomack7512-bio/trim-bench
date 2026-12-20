# Double-click this file to start Trim Bench (no console window).
# It opens the editor in its own app window and closes the helper when you close the window.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import trim_bench  # noqa: E402

trim_bench.main()
