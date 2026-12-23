#!/bin/sh
# Run explicitly as the host operator. Never called by the web application.
set -eu
runtime=${1:?Usage: build-cli-runtime.sh docker|systemd claude_code|codex OUTPUT}
provider=${2:?Missing provider}
output=${3:?Missing image tag or new absolute rootfs directory}
case "$provider" in
  claude_code) package='@anthropic-ai/claude-code@2.1.311' ;;
  codex) package='@openai/codex@0.165.0' ;;
  *) echo 'Supported build profiles: claude_code, codex' >&2; exit 2 ;;
esac
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$runtime" in
  docker)
    exec docker build --build-arg "CLI_PACKAGE=$package" -f "$script_dir/Dockerfile.cli" -t "$output" "$script_dir"
    ;;
  systemd)
    test "$(id -u)" = 0 || { echo 'Root is required to prepare a root filesystem.' >&2; exit 2; }
    case "$output" in /*) ;; *) echo 'Use an absolute rootfs path.' >&2; exit 2 ;; esac
    test ! -e "$output" && test ! -L "$output" || { echo 'Output must not already exist.' >&2; exit 2; }
    command -v debootstrap >/dev/null
    debootstrap --variant=minbase --include=ca-certificates trixie "$output" https://deb.debian.org/debian
    # apt, not debootstrap: only apt can work out what npm depends on.
    chroot "$output" apt-get update
    DEBIAN_FRONTEND=noninteractive chroot "$output" apt-get install -y --no-install-recommends nodejs npm python3
    chroot "$output" apt-get clean
    # npm needs /proc. Its mount namespace ends with it, so nothing stays mounted.
    unshare --mount sh -c 'mount -t proc proc "$1/proc" && exec chroot "$1" npm install --global "$2"' sh "$output" "$package"
    chroot "$output" npm cache clean --force
    mkdir -p "$output/home/user" "$output/opt/easypaper"
    cp "$script_dir/cli_stream_adapter.py" "$output/opt/easypaper/"
    echo "Prepared $output; set the provider rootfs in lab-runner.json."
    ;;
  *) echo 'Runtime must be docker or systemd.' >&2; exit 2 ;;
esac
