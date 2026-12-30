#!/usr/bin/env bash
set -euo pipefail

# Validate configured values before using them in remote shell commands.
[[ "$DEPLOY_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]
[[ "$DEPLOY_USER" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]]
[[ "$DEPLOY_PORT" =~ ^[0-9]{1,5}$ ]] && (( DEPLOY_PORT > 0 && DEPLOY_PORT <= 65535 ))
[[ "$DEPLOY_PATH" =~ ^/[a-zA-Z0-9_./-]+$ ]] && [[ "/$DEPLOY_PATH/" != *'/../'* ]]
[[ "$REGISTRY" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]
[[ "$IMAGE_NAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_./-]*$ ]]
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
[[ "$REGISTRY_USER" =~ ^[a-zA-Z0-9_@.+-]+$ ]]

install -d -m 700 ~/.ssh
key=$(mktemp ~/.ssh/mcp_deploy.XXXXXX)
known=$(mktemp ~/.ssh/mcp_known.XXXXXX)
trap 'rm -f "$key" "$known"' EXIT
printf '%s\n' "$DEPLOY_KEY" | tr -d '\r' > "$key"
chmod 600 "$key"
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$known"
options=(-i "$key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$known" -o ConnectTimeout=20)
remote="$DEPLOY_USER@$DEPLOY_HOST"
script="$DEPLOY_PATH/deploy-$GITHUB_SHA.py"
image="$REGISTRY/$IMAGE_NAME:$GITHUB_SHA"
config=$(python3 -c 'import os,json,base64; print(base64.b64encode(json.dumps({"path":os.environ["DEPLOY_PATH"],"container":os.environ["DEPLOY_CONTAINER"],"port":os.environ["DEPLOY_HOST_PORT"],"origins":os.environ["PUBLIC_ORIGINS"]}).encode()).decode())')
printf '::add-mask::%s\n' "$config"

ssh "${options[@]}" -p "$DEPLOY_PORT" "$remote" "umask 077; mkdir -p '$DEPLOY_PATH'"
scp "${options[@]}" -P "$DEPLOY_PORT" scripts/deploy.py "$remote:$script"
printf '%s' "$REGISTRY_PASSWORD" | ssh "${options[@]}" -p "$DEPLOY_PORT" "$remote" \
  "set -eu; umask 077; export DOCKER_CONFIG=\$(mktemp -d); trap 'rm -rf \"\$DOCKER_CONFIG\"' EXIT; docker login '$REGISTRY' --username '$REGISTRY_USER' --password-stdin >/dev/null; python3 '$script' --image '$image' --config-base64 '$config'"
