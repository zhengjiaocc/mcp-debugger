import importlib.util
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

if sys.platform == 'win32':
    sys.modules.setdefault('fcntl', types.SimpleNamespace())
spec = importlib.util.spec_from_file_location('deploy', pathlib.Path(__file__).parents[1] / 'scripts/deploy.py')
deployment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployment)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.config = {'path': '/srv/mcp-debugger', 'container': 'mcp-debugger', 'port': '13100', 'origins': 'https://mcp.example.com'}
        self.image = 'registry.example.com/tools/mcp-debugger:' + 'a' * 40

    def test_configuration_and_immutable_tag_validation(self):
        _, origins = deployment.validate(self.config.copy(), self.image)
        self.assertEqual(origins, ['https://mcp.example.com'])
        for update in [{'path': '/srv/../etc'}, {'path': '/srv'}, {'container': '--privileged'}, {'port': '80'}, {'origins': 'https://mcp.example.com/path'}, {'origins': 'http://mcp.example.com'}]:
            with self.subTest(update=update), self.assertRaises(ValueError):
                deployment.validate({**self.config, **update}, self.image)
        with self.assertRaises(ValueError):
            deployment.validate(self.config.copy(), 'registry.example.com/tools/mcp-debugger:latest')

    def test_workflow_masks_deployment_details(self):
        import re
        root = pathlib.Path(__file__).parents[1]
        workflow = (root / '.github/workflows/ci.yml').read_text(encoding='utf-8')
        self.assertEqual(set(re.findall(r'vars\.([A-Z_]+)', workflow)), {'AUTO_DEPLOY'})
        for name in ['ALIYUN_REGISTRY', 'IMAGE_NAME', 'DEPLOY_HOST', 'DEPLOY_PORT',
                     'DEPLOY_USER', 'DEPLOY_PATH', 'DEPLOY_CONTAINER', 'DEPLOY_HOST_PORT',
                     'PUBLIC_ORIGINS', 'DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS']:
            self.assertIn('secrets.' + name, workflow)
        self.assertIn('::add-mask::', (root / 'scripts/deploy-ssh.sh').read_text(encoding='utf-8'))

    def test_failure_restores_previous_container(self):
        previous = {'HostConfig': {'PortBindings': {'3100/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '13100'}]}}}
        calls = []
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(deployment, 'run', side_effect=lambda *args: calls.append(args) or 'container-id'), \
                patch.object(deployment, 'inspect', return_value=previous), \
                patch.object(deployment, 'healthy', return_value=False), \
                self.assertRaisesRegex(RuntimeError, 'production checks'):
            deployment.deploy(self.config, self.image, pathlib.Path(directory), [self.config['origins']])
        self.assertIn(('docker', 'start', 'mcp-debugger'), calls)
        renamed = [args for args in calls if args[:2] == ('docker', 'rename')]
        self.assertEqual(len(renamed), 3)
        self.assertTrue(renamed[0][3].startswith('mcp-debugger-rollback-'))
        self.assertTrue(renamed[1][3].startswith('mcp-debugger-failed-'))
        self.assertEqual(renamed[2][3], 'mcp-debugger')

    def test_success_keeps_hardening_and_records_image(self):
        calls = []
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(deployment, 'run', side_effect=lambda *args: calls.append(args) or 'container-id'), \
                patch.object(deployment, 'inspect', side_effect=[None, {'Image': 'digest'}, {'Id': 'digest'}]), \
                patch.object(deployment, 'healthy', return_value=True):
            root = pathlib.Path(directory)
            deployment.deploy(self.config, self.image, root, [self.config['origins']])
            self.assertEqual((root / 'current-image').read_text().strip(), self.image)
        command = next(args for args in calls if args[:3] == ('docker', 'run', '-d'))
        for expected in ['127.0.0.1:13100:3100', '--read-only', '--cap-drop', 'no-new-privileges:true', 'MCP_PUBLIC_MODE=true']:
            self.assertIn(expected, command)
        self.assertFalse(any(args[:2] == ('docker', 'start') for args in calls))

    def test_existing_port_mismatch_never_stops_container(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(deployment, 'run') as run, \
                patch.object(deployment, 'inspect', return_value={'HostConfig': {'PortBindings': {}}}), \
                self.assertRaisesRegex(RuntimeError, 'ports differ'):
            deployment.deploy(self.config, self.image, pathlib.Path(directory), [self.config['origins']])
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args, ('docker', 'pull', self.image))


if __name__ == '__main__':
    unittest.main()
