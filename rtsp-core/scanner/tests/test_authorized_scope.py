import sys
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from authorized_scope import in_scope, load_scope, main


class AuthorizedScopeTests(unittest.TestCase):
    def read_scope(self, text):
        with tempfile.TemporaryDirectory() as directory:
            scope_file = Path(directory) / "scope.txt"
            scope_file.write_text(text, encoding="utf-8-sig")
            return load_scope(scope_file)

    def test_accepts_only_ips_in_configured_cidrs(self):
        networks = self.read_scope("# Laboratório\n192.0.2.0/28 # Rede de teste\n192.0.2.0/28\n")
        self.assertEqual([str(network) for network in networks], ["192.0.2.0/28"])
        self.assertTrue(in_scope("192.0.2.15", networks))
        self.assertFalse(in_scope("192.0.2.16", networks))
        self.assertFalse(in_scope("camera.example", networks))
        self.assertFalse(in_scope(None, networks))

    def test_accepts_single_ips_without_including_adjacent_addresses(self):
        networks = self.read_scope("192.0.2.9\n192.0.2.9/32\n198.51.100.0/28")
        self.assertEqual([str(network) for network in networks], ["192.0.2.9/32", "198.51.100.0/28"])
        self.assertTrue(in_scope("192.0.2.9", networks))
        self.assertFalse(in_scope("192.0.2.10", networks))

    def test_rejects_empty_invalid_and_unrestricted_scopes(self):
        for value in (
            "# Sem alvos",
            "192.0.2.0/28\ninválido",
            "192.0.2.1/28",
            "192.0.2.1/",
            "192.0.2",
            "2001:db8::/32",
            "0.0.0.0/0",
            "0.0.0.0/1\n128.0.0.0/1",
        ):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    self.read_scope(value)

    def test_filters_prior_results_and_rejects_out_of_scope_streams(self):
        with tempfile.TemporaryDirectory() as directory:
            scope_file = Path(directory) / "scope.txt"
            scope_file.write_text("192.0.2.0/28\n", encoding="utf-8")

            output = StringIO()
            with (
                patch.object(sys, "argv", ["scope", "filter-ips", str(scope_file)]),
                patch.object(sys, "stdin", StringIO("192.0.2.9\n198.51.100.9\ninvalid\n")),
                redirect_stdout(output),
            ):
                main()
            self.assertEqual(output.getvalue(), "192.0.2.9\n")

            with (
                patch.object(sys, "argv", ["scope", "check-streams", str(scope_file)]),
                patch.object(sys, "stdin", StringIO("rtsp://198.51.100.9/lab\n")),
                redirect_stderr(StringIO()),
                self.assertRaises(SystemExit) as exit_info,
            ):
                main()
            self.assertEqual(exit_info.exception.code, 2)
