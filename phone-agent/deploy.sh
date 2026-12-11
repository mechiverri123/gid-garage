#!/bin/bash
# Puts this folder's agent.py and watch.py on the server and restarts Josh (a call in progress finishes first).
# Server: DigitalOcean 134.199.227.95, service "josh", keys in /opt/josh/.env. Logs: ssh in, then journalctl -u josh -f
set -e
cd "$(dirname "$0")"
SERVER=root@134.199.227.95; KEY="$HOME/.ssh/gid_server"
scp -q -i "$KEY" agent.py requirements.txt $SERVER:/opt/josh/
scp -q -i "$KEY" watch.py $SERVER:/opt/josh-watch/
ssh -i "$KEY" $SERVER 'systemctl restart josh-watch'
ssh -i "$KEY" $SERVER 'cd /opt/josh && sed -i "s/\r$//" agent.py requirements.txt && chown root:josh agent.py requirements.txt && chmod 640 agent.py && venv/bin/pip install -q -r requirements.txt && venv/bin/python -m py_compile agent.py && systemctl enable -q josh && systemctl restart josh && sleep 15 && systemctl is-active josh && journalctl -u josh -n 40 --no-pager -o cat | grep -o "registered worker" | tail -1'
