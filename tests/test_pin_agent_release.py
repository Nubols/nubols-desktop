import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest import mock
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import pin_agent_release  # noqa: E402

REVISION = 'a' * 40


class PinAgentReleaseTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.pin = self.root / 'runtime.json'
        self.pin.write_text(json.dumps({'uiVersion': '1.0.0'}))

    def release(self, windows):
        folder = self.root / 'v1.2.3'
        folder.mkdir()
        version = {'version': '1.2.3', 'api_version': '1', 'build': {'revision': REVISION, 'dirty': False}}
        linux = f"#!/bin/sh\necho '{json.dumps(version)}'\n".encode()
        with tarfile.open(folder / pin_agent_release.ARCHIVE, 'w:gz') as tar:
            entry = tarfile.TarInfo('nubols')
            entry.size = len(linux)
            tar.addfile(entry, io.BytesIO(linux))
        with zipfile.ZipFile(folder / pin_agent_release.WINDOWS_ARCHIVE, 'w') as archive:
            archive.writestr('nubols.exe', windows)
        (folder / 'SHA256SUMS').write_text(''.join(
            f'{hashlib.sha256((folder / name).read_bytes()).hexdigest()}  {name}\n'
            for name in (pin_agent_release.ARCHIVE, pin_agent_release.WINDOWS_ARCHIVE)))
        return linux

    def run_pin(self):
        with mock.patch.object(pin_agent_release, 'PIN', self.pin), \
                mock.patch.object(sys, 'argv', ['pin', '1.2.3', '--source', str(self.root)]):
            pin_agent_release.main()
        return json.loads(self.pin.read_text())

    def test_records_both_binaries(self):
        windows = b'MZ ' + REVISION.encode()
        linux = self.release(windows)
        pin = self.run_pin()
        self.assertEqual(pin['runtimeSha256'], hashlib.sha256(linux).hexdigest())
        self.assertEqual(pin['windowsRuntimeSha256'], hashlib.sha256(windows).hexdigest())
        self.assertEqual((pin['uiVersion'], pin['agentRevision']), ('1.0.0', REVISION))

    def test_refuses_a_windows_binary_of_another_revision(self):
        self.release(b'MZ ' + b'b' * 40)
        with self.assertRaisesRegex(SystemExit, 'another revision'):
            self.run_pin()

    def test_refuses_a_changed_archive(self):
        self.release(b'MZ ' + REVISION.encode())
        (self.root / 'v1.2.3' / pin_agent_release.WINDOWS_ARCHIVE).write_bytes(b'changed')
        with self.assertRaisesRegex(SystemExit, 'checksum mismatch'):
            self.run_pin()


if __name__ == '__main__':
    unittest.main()
