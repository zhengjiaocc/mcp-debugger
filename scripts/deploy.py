#!/usr/bin/env python3
"""Deploy a remote-only container, preserving the previous container for rollback."""
import argparse
import base64
import fcntl
import json
import os
import pathlib
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request


def run(*args):
    return subprocess.run(args, check=True, text=True, capture_output=True).stdout.strip()


def inspect(name):
    result = subprocess.run(['docker', 'inspect', name], text=True, capture_output=True)
    return json.loads(result.stdout)[0] if result.returncode == 0 else None


def validate(config, image):
    root = config['path']
    if not re.fullmatch(r'/[A-Za-z0-9_./-]+', root) or '..' in root.split('/'):
        raise ValueError('Deployment path must be an absolute path without parent traversal.')
    if len(pathlib.PurePosixPath(root).parts) < 3:
        raise ValueError('Use a dedicated application deployment directory.')
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}', config['container']):
        raise ValueError('Invalid container name.')
    config['port'] = int(config['port'])
    if not 1024 <= config['port'] <= 65535:
        raise ValueError('Host port must be between 1024 and 65535.')
    origins = config['origins'].split(',')
    for origin in origins:
        url = urllib.parse.urlsplit(origin)
        if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.path or url.query or url.fragment:
            raise ValueError('PUBLIC_ORIGINS must contain valid origins without paths.')
    if not any(origin.startswith('https://') for origin in origins):
        raise ValueError('At least one HTTPS origin is required.')
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/-]*:[a-f0-9]{40}', image):
        raise ValueError('Image must be tagged with the full commit SHA.')
    return pathlib.Path(root), origins


def healthy(config, origins, timeout=90):
    deadline = time.monotonic() + timeout
    base = f"http://127.0.0.1:{config['port']}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    headers = {'Host': urllib.parse.urlsplit(origins[0]).netloc, 'X-MCP-Debug': '1'}
    while time.monotonic() < deadline:
        state = inspect(config['container'])
        if state and not state['State']['Running']:
            return False
        try:
            with opener.open(urllib.request.Request(base + '/api/health', headers=headers), timeout=3) as response:
                result = json.load(response)
            with opener.open(urllib.request.Request(base + '/', headers=headers), timeout=3) as response:
                frontend = response.read().decode()
            for transport in ['stdio', 'demo']:
                request = urllib.request.Request(base + '/api/connect',
                    data=json.dumps({'transport': transport}).encode(),
                    headers={**headers, 'Content-Type': 'application/json'})
                try:
                    opener.open(request, timeout=3).close()
                    return False
                except urllib.error.HTTPError as error:
                    if error.code != 403:
                        return False
            if (result.get('status') == 'ok' and result.get('publicMode') is True
                    and 'MCP Debug' in frontend
                    and state['State'].get('Health', {}).get('Status') == 'healthy'):
                return True
        except Exception:
            pass
        time.sleep(2)
    return False


def deploy(config, image, root, origins):
    name = config['container']
    binding = f"127.0.0.1:{config['port']}:3100"
    run('docker', 'pull', image)
    previous = inspect(name)
    backup = None
    if previous:
        expected = {'3100/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(config['port'])}]}
        if previous['HostConfig'].get('PortBindings') != expected:
            raise RuntimeError('Existing container ports differ; refusing replacement.')
        backup = f'{name}-rollback-{time.time_ns()}'
        snapshot = root / (backup + '.json')
        snapshot.write_text(json.dumps(previous), encoding='utf-8')
        snapshot.chmod(0o600)
        run('docker', 'stop', '--time', '20', name)
        try:
            run('docker', 'rename', name, backup)
        except Exception:
            run('docker', 'start', name)
            raise
    try:
        container = run('docker', 'run', '-d', '--name', name, '--init', '--restart', 'unless-stopped',
            '-p', binding, '--read-only', '--tmpfs', '/tmp:size=32m,noexec,nosuid',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
            '--memory', '384m', '--cpus', '1', '--pids-limit', '80',
            '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3',
            '-e', 'HOST=0.0.0.0', '-e', 'PORT=3100', '-e', 'MCP_PUBLIC_MODE=true',
            '-e', 'PUBLIC_ORIGINS=' + ','.join(origins), image)
        if not healthy(config, origins):
            raise RuntimeError('New container failed production checks.')
        if inspect(name)['Image'] != inspect(image)['Id']:
            raise RuntimeError('Running container does not match the published image.')
        (root / 'current-image').write_text(image + '\n', encoding='utf-8')
        print(json.dumps({'container': container[:12], 'image': image, 'healthy': True, 'rollback': backup}))
    except Exception:
        if inspect(name):
            run('docker', 'stop', '--time', '5', name)
            run('docker', 'rename', name, f'{name}-failed-{time.time_ns()}')
        if backup:
            run('docker', 'rename', backup, name)
            run('docker', 'start', name)
        raise


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--config-base64', required=True)
    args = parser.parse_args()
    config = json.loads(base64.b64decode(args.config_base64, validate=True))
    root, origins = validate(config, args.image)
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / 'deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(config, args.image, root, origins)
