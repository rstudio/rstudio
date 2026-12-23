#!/usr/bin/env bash
set -euo pipefail

# Ubuntu 24 x86_64 GitHub runners normally use Azure. A slow mirror can
# deliver a trickle of data for an hour without hitting apt's idle timeout.
# Probe a full index (~1.4 MB) before apt-get update, so the same choice
# covers the installer, pak's system dependencies and Playwright.
probe() {
  local mirror=$1
  curl --fail --silent --show-error --max-time 4 --output /dev/null \
    --write-out "$mirror downloaded %{size_download} bytes in %{time_total}s\n" \
    "$mirror/dists/noble/main/binary-amd64/Packages.xz"
}

for sources in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do
  [[ -f "$sources" ]] || continue
  # Leave other mirrors, PPAs, suites and signature settings alone.
  azure=$(grep -Eom1 'https?://azure[.]archive[.]ubuntu[.]com/ubuntu' "$sources" || true)
  [[ -n "$azure" ]] || continue
  if probe "$azure"; then
    exit 0
  fi

  fallback=https://archive.ubuntu.com/ubuntu
  if probe "$fallback"; then
    echo "Using $fallback for Ubuntu packages"
    sudo sed -Ei "s|https?://azure[.]archive[.]ubuntu[.]com/ubuntu|$fallback|g" "$sources"
  else
    echo "::warning::Neither mirror completed the probe. Keeping the runner's APT configuration."
  fi
  exit 0
done
