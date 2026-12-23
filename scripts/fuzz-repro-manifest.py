#!/usr/bin/env python3
"""Write provenance needed to reproduce one cargo-fuzz run."""
import argparse
import hashlib
import json
import pathlib
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--target', required=True)
parser.add_argument('--corpus', required=True)
parser.add_argument('--max-total-time', required=True, type=int)
parser.add_argument('--seed', type=int)
parser.add_argument('--output', required=True)
args = parser.parse_args()
corpus = pathlib.Path(args.corpus)
files = sorted(path for path in corpus.rglob('*') if path.is_file())
manifest = {
    'schema_version': 1,
    'target': args.target,
    'command': ['cargo', '+nightly', 'fuzz', 'run', args.target, args.corpus,
                '--', f'-max_total_time={args.max_total_time}'],
    'max_total_time_seconds': args.max_total_time,
    'seed': args.seed,
    'commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
    'rustc': subprocess.check_output(['rustc', '--version'], text=True).strip(),
    'cargo_fuzz': subprocess.check_output(['cargo', 'fuzz', '--version'], text=True).strip(),
    'corpus': [{'path': str(path), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()} for path in files],
}
output = pathlib.Path(args.output)
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps(manifest, indent=2) + '\n')
