#!/usr/bin/env python3
"""Antigravity CLI の利用枠だけを通常ユーザーの状態ファイルへ保存する。"""
import datetime
import json
import os
import pathlib
import subprocess
import tempfile

state_dir = pathlib.Path(os.environ.get('XDG_STATE_HOME', pathlib.Path.home() / '.local/state')) / 'status-hub'
state_dir.mkdir(parents=True, exist_ok=True)
observed = datetime.datetime.now(datetime.timezone.utc).isoformat()
result = {'observedAt': observed, 'status': 'error', 'windows': []}
try:
    command = os.environ.get('ANTIGRAVITY_CLI', str(pathlib.Path.home() / '.local/bin/agy'))
    with tempfile.TemporaryFile(mode='w+') as output:
        process = subprocess.run([command, 'usage', '--json'], stdout=output, stderr=subprocess.DEVNULL, timeout=60, check=False)
        if process.returncode != 0 or output.tell() > 1048576:
            raise ValueError('取得失敗')
        output.seek(0)
        data = json.load(output)
    if data.get('status') != 'SUCCESS' or data.get('command', {}).get('name') != 'usage':
        raise ValueError('取得失敗')
    groups = data['command']['data']['groups']
    windows = []
    for group in groups:
        for bucket in group['buckets']:
            fraction = bucket['remaining_fraction']
            if isinstance(fraction, bool) or not isinstance(fraction, (int, float)) or not 0 <= fraction <= 1:
                raise ValueError('残量が不正')
            name, window = group['name'], bucket['window']
            # 一度も使っていない枠には reset_time が無い
            reset = bucket.get('reset_time')
            if not all(isinstance(x, str) and 0 < len(x) <= 120 for x in (name, window)):
                raise ValueError('枠が不正')
            if reset is not None:
                if not isinstance(reset, str) or not 0 < len(reset) <= 120:
                    raise ValueError('枠が不正')
                datetime.datetime.fromisoformat(reset.replace('Z', '+00:00'))
            windows.append({'group': name, 'window': window, 'remaining': fraction, 'resetsAt': reset})
    if not windows or len(windows) > 30:
        raise ValueError('枠がありません')
    result.update(status='ok', windows=windows)
except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
    pass
fd, temp = tempfile.mkstemp(dir=state_dir, prefix='.antigravity-')
try:
    with os.fdopen(fd, 'w') as f:
        json.dump(result, f, ensure_ascii=True, separators=(',', ':'))
    os.replace(temp, state_dir / 'antigravity.json')
finally:
    if os.path.exists(temp):
        os.unlink(temp)
