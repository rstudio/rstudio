#!/usr/bin/env bash
set -euo pipefail

# The two halves of the os-apt-cache action (see action.yml) that move .deb
# files between apt's archive directory, which only root can write, and the
# directory the Actions cache saves and restores as the runner's own user.

archives=/var/cache/apt/archives
debs="$RUNNER_TEMP/apt-debs"

case "${1:-}" in
  restore)
    if [ -z "$RESTORED_KEY" ]; then
      echo "No cached packages; apt will download everything."
      exit 0
    fi

    echo "Restored $(find "$debs" -name '*.deb' | wc -l) packages ($(du -sh "$debs" | cut -f1)) from $RESTORED_KEY"
    sudo chown -R root:root "$debs"
    sudo find "$debs" -name '*.deb' -exec mv -t "$archives" {} +
    sudo rm -rf "$debs"
    echo "APT_DEBS_RESTORED_KEY=$RESTORED_KEY" >> "$GITHUB_ENV"
    ;;

  collect)
    # Drop the versions the archive no longer offers, which the restored set
    # would otherwise carry along forever.
    sudo apt-get autoclean -y

    names=$(find "$archives" -maxdepth 1 -name '*.deb' -printf '%f\n' | LC_ALL=C sort)
    if [ -z "$names" ]; then
      echo "::warning::No packages in $archives to cache. Has apt stopped keeping its downloads?"
      exit 0
    fi

    key="$KEY_PREFIX$(sha256sum <<< "$names" | cut -c1-16)"
    if [ "$key" = "${APT_DEBS_RESTORED_KEY:-}" ]; then
      echo "Unchanged since $key; nothing to save."
      exit 0
    fi

    mkdir -p "$debs"
    find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$debs" {} +
    echo "Saving $(wc -l <<< "$names") packages ($(du -sh "$debs" | cut -f1)) as $key"
    echo "key=$key" >> "$GITHUB_OUTPUT"
    ;;

  *)
    echo "usage: apt-debs.sh restore|collect" >&2
    exit 1
    ;;
esac
