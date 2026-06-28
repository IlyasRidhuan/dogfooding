#!/usr/bin/env bash
#
# Generate the contract Nargo.toml files from their *.template counterparts,
# pointing the Aztec dependencies at your local aztec-packages checkout.
#
# The generated Nargo.toml files are gitignored (they hold a machine-specific
# absolute path); the .template files are the source of truth in version control.
#
# Usage:
#   AZTEC_PACKAGES_PATH=/path/to/aztec-packages ./scripts/configure-nargo.sh
#   ./scripts/configure-nargo.sh /path/to/aztec-packages
#
# The path must be the root of an aztec-packages checkout that contains
# `noir-projects/aztec-nr` and `barretenberg/noir`.

set -euo pipefail

# Repo root = parent of this script's directory.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Path can come from $1 or $AZTEC_PACKAGES_PATH.
AZTEC_PACKAGES="${1:-${AZTEC_PACKAGES_PATH:-}}"

if [[ -z "$AZTEC_PACKAGES" ]]; then
  echo "error: no aztec-packages path given." >&2
  echo "  set AZTEC_PACKAGES_PATH or pass the path as the first argument, e.g.:" >&2
  echo "    AZTEC_PACKAGES_PATH=~/Code/aztec-packages ./scripts/configure-nargo.sh" >&2
  exit 1
fi

# Normalise to an absolute path (Nargo path deps must be absolute or repo-relative;
# we use absolute so the deps resolve from every package dir).
AZTEC_PACKAGES="$(cd "$AZTEC_PACKAGES" 2>/dev/null && pwd)" || {
  echo "error: aztec-packages path does not exist: $1${AZTEC_PACKAGES_PATH:-}" >&2
  exit 1
}

# Sanity-check the layout so we fail early instead of at compile time.
for sub in "noir-projects/aztec-nr/aztec" "barretenberg/noir/bb_proof_verification"; do
  if [[ ! -d "$AZTEC_PACKAGES/$sub" ]]; then
    echo "error: '$AZTEC_PACKAGES' does not look like an aztec-packages checkout" >&2
    echo "       (missing $sub)" >&2
    exit 1
  fi
done

echo "Using aztec-packages at: $AZTEC_PACKAGES"

count=0
while IFS= read -r -d '' template; do
  out="${template%.template}"
  sed "s|{{AZTEC_PACKAGES}}|$AZTEC_PACKAGES|g" "$template" > "$out"
  echo "  generated ${out#"$REPO_ROOT"/}"
  count=$((count + 1))
done < <(find "$REPO_ROOT" -name 'Nargo.toml.template' -not -path '*/node_modules/*' -not -path '*/target/*' -print0)

echo "Done — wrote $count Nargo.toml file(s)."
