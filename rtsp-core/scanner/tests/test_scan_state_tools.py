import pathlib
import tempfile
import unittest
from types import SimpleNamespace

from scan_state_tools import (
    collect_processed_ips_from_log,
    filter_remaining_ips,
    random_sample,
    sanitize_ranges_file,
)


class ScanStateToolsTests(unittest.TestCase):
    def test_collect_processed_ips_from_log_deduplicates(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            base = pathlib.Path(temp_dir)
            log_path = base / "scan.log"
            output_path = base / "processed.txt"
            log_path.write_text(
                "[*] Testando (1/3): 10.0.0.1\n"
                "[*] Testando (2/3): 10.0.0.2\n"
                "[*] Testando (3/3): 10.0.0.1\n",
                encoding="utf-8",
            )

            collect_processed_ips_from_log(
                SimpleNamespace(log_path=log_path, target_path=output_path)
            )

            self.assertEqual(output_path.read_text(encoding="utf-8"), "10.0.0.1\n10.0.0.2\n")

    def test_filter_remaining_ips_removes_processed_entries(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            base = pathlib.Path(temp_dir)
            ips_path = base / "ips.txt"
            processed_path = base / "processed.txt"
            remaining_path = base / "remaining.txt"
            ips_path.write_text("10.0.0.1\n10.0.0.2\n10.0.0.3\n", encoding="utf-8")
            processed_path.write_text("10.0.0.2\n", encoding="utf-8")

            filter_remaining_ips(
                SimpleNamespace(
                    ips_path=ips_path,
                    processed_path=processed_path,
                    remaining_path=remaining_path,
                )
            )

            self.assertEqual(
                remaining_path.read_text(encoding="utf-8"),
                "10.0.0.1\n10.0.0.3\n",
            )

    def test_sanitize_ranges_file_keeps_valid_cidrs(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            base = pathlib.Path(temp_dir)
            source_path = base / "ranges.txt"
            target_path = base / "clean.txt"
            source_path.write_text(
                "192.168.0.0/24\n"
                "invalid-range\n"
                "10.0.0.0/8\n"
                "192.168.0.0/24\n",
                encoding="utf-8",
            )

            sanitize_ranges_file(
                SimpleNamespace(source_path=source_path, target_path=target_path)
            )

            self.assertEqual(
                target_path.read_text(encoding="utf-8"),
                "192.168.0.0/24\n10.0.0.0/8\n",
            )

    def test_random_sample_creates_bounded_subset(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            base = pathlib.Path(temp_dir)
            source_path = base / "ips.txt"
            target_path = base / "sample.txt"
            source_path.write_text(
                "10.0.0.1\n10.0.0.2\n10.0.0.3\n10.0.0.4\n",
                encoding="utf-8",
            )

            random_sample(
                SimpleNamespace(
                    source_path=source_path,
                    target_path=target_path,
                    sample_size=2,
                )
            )

            sampled = [
                line.strip()
                for line in target_path.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(len(sampled), 2)
            self.assertTrue(set(sampled).issubset({"10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4"}))


if __name__ == "__main__":
    unittest.main()
