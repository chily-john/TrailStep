#!/usr/bin/env bash
# Refresh the OpenViking index for the TrailStep repo in chunks.
#
# WHAT THIS SCRIPT DOES
#   * syncs CODE TREES ONLY (every workspace package root discovered from the
#     workspace declaration, plus scripts, .github, .changeset and AGENTS.md)
#     into viking://resources/trailstep/...
#   * NEVER writes to the canonical docs URI viking://resources/trailstep/docs
#   * offers a read-only export lane (--export-docs [path]) that snapshots the
#     canonical docs out of OpenViking into a local .ovpack file with `ov export`
#
# WIPE HAZARD (read before running anything similar by hand)
#   The canonical TrailStep documentation lives in OpenViking at
#   viking://resources/trailstep/docs/ - it does NOT live in this repository.
#   OpenViking's sync-to-existing behaviour DELETES entries that are absent from
#   the source, so importing a partial or empty local directory into that URI
#   would WIPE the canonical documentation. This script has no restore/import
#   path into the canonical docs URI; every write target is guarded below and
#   the only canonical-docs operation is a read-only `ov export`.
#
# SYMLINK TRAP (known issue, keep the ignore list intact)
#   A repo-root import fails with an IO Error when it walks the
#   .claude / .agents / .pi directories, because those can be symlinks into
#   the user's agent configuration. They are ALWAYS excluded below
#   (--ignore-dirs). If you change the ignore list, keep .claude, .agents
#   and .pi in it - and never import the repo root as a single unit.
#
# Usage: scripts/refresh-openviking-index.sh [--dry-run] [--export-docs [path]] [--help]
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

ROOT="viking://resources/trailstep"
CANONICAL_DOCS_URI="$ROOT/docs"
IGNORE="node_modules,dist,.git,.turbo,.trailstep,coverage,.next,.claude,.agents,.pi,.tmp,data,agent"
DEFAULT_EXPORT_PATH="trailstep-docs.ovpack"

DRY_RUN=0
EXPORT_DOCS=0
EXPORT_PATH=""
FAILED=0

usage() {
  sed -n '2,27p' "${BASH_SOURCE[0]}"
}

warn() {
  printf '\n!!! %s\n\n' "$*" >&2
}

note() {
  printf '%s\n' "$*"
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_ignored() {
  # The symlink trap: these directories must never be walked by an import.
  local missing=""
  for d in .claude .agents .pi; do
    case ",$IGNORE," in
      *",$d,"*) ;;
      *) missing="$missing $d" ;;
    esac
  done
  if [ -n "$missing" ]; then
    warn "REFUSING TO RUN: the ignore list is missing$missing.
Importing those directories can fail with an IO Error (they may be symlinks
into the user's agent configuration). Add them back to IGNORE in
scripts/refresh-openviking-index.sh before retrying."
    exit 1
  fi
}

guard_not_docs() {
  # Belt and braces: no write path may target the canonical docs URI, and the
  # in-repo docs directory (if it ever returns) must never be imported.
  local local_dir="$1" target="$2"
  case "$target" in
    "$CANONICAL_DOCS_URI" | "$CANONICAL_DOCS_URI/" | "$CANONICAL_DOCS_URI"/*)
      fail "REFUSING TO WRITE $local_dir -> $target.
$CANONICAL_DOCS_URI holds the canonical documentation. Syncing a local source
there would DELETE the canonical docs (OpenViking removes entries that are
missing from the source)."
      ;;
  esac
  case "$local_dir" in
    ./docs | ./docs/ | docs | docs/)
      fail "REFUSING TO SYNC $local_dir -> $target.
The in-repo docs directory must never be imported into OpenViking."
      ;;
  esac
}

# Run an OpenViking command, keep its real exit status, and report failure
# without masking anything through a `grep | head` pipeline.
run_ov() {
  local label="$1"
  shift
  local output status
  if output=$(timeout 900 "$@" 2>&1); then
    printf '%s\n' "$output"
    if printf '%s\n' "$output" | grep -Eq '"failed_files"[[:space:]]*:[[:space:]]*(\[[^][]*[^][:space:]]|[1-9])'; then
      warn "$label reported non-empty failed_files"
      FAILED=$((FAILED + 1))
      return 1
    fi
    return 0
  fi
  status=$?
  printf '%s\n' "$output" >&2
  warn "$label failed (exit $status)"
  FAILED=$((FAILED + 1))
  return 1
}

sync_dir() {
  local local_dir="$1" target="$2"
  guard_not_docs "$local_dir" "$target"
  note "--- syncing $local_dir -> $target"
  if [ "$DRY_RUN" -eq 1 ]; then
    return 0
  fi
  run_ov "add-resource $local_dir -> $target" \
    ov add-resource "$local_dir" --to "$target" --wait \
    --ignore-dirs "$IGNORE" --reason "TrailStep index refresh" || true
}

export_docs() {
  local path="${1:-$DEFAULT_EXPORT_PATH}"
  case "$path" in
    viking://*)
      fail "REFUSING TO EXPORT to a viking:// URI: $path (output must be a local .ovpack path)"
      ;;
  esac
  note "--- exporting $CANONICAL_DOCS_URI -> $path (read-only snapshot)"
  if [ "$DRY_RUN" -eq 1 ]; then
    note "    (dry run) would run: ov export $CANONICAL_DOCS_URI $path --wait true"
    return 0
  fi
  run_ov "export $CANONICAL_DOCS_URI -> $path" \
    ov export "$CANONICAL_DOCS_URI" "$path" --wait true || true
}

refresh_index() {
  require_ignored

  warn "The canonical documentation lives in OpenViking at $CANONICAL_DOCS_URI.
This script NEVER writes to that URI, because OpenViking's sync-to-existing
behaviour deletes entries that are missing from the source. To snapshot the
canonical docs for safekeeping, use the read-only export lane:
    scripts/refresh-openviking-index.sh --export-docs [path]

Also note the symlink trap: .claude / .agents / .pi must stay in the
--ignore-dirs list, otherwise an import can fail with an IO Error."

  note "=== refreshing code trees only ==="

  # workspace packages, discovered from the single workspace-layout reader
  local roots
  if ! roots="$(node "$REPO_ROOT/scripts/arch-inventory.ts" --workspace-roots)"; then
    fail "could not enumerate workspace package roots from $REPO_ROOT"
  fi
  while IFS= read -r workspace_root; do
    [ -n "$workspace_root" ] || continue
    sync_dir "./$workspace_root" "$ROOT/$workspace_root"
  done <<< "$roots"

  # other code trees
  sync_dir "./scripts" "$ROOT/scripts"
  sync_dir "./.github" "$ROOT/github"
  sync_dir "./.changeset" "$ROOT/changeset"

  # root files
  note "--- syncing root files"
  if [ "$DRY_RUN" -eq 1 ]; then
    note "    (dry run) would refresh ./AGENTS.md -> $ROOT/AGENTS.md"
  else
    # A single file cannot be re-imported onto an existing file resource
    # (add-resource treats the target as a directory), so refresh in place.
    guard_not_docs "./AGENTS.md" "$ROOT/AGENTS.md"
    run_ov "write $ROOT/AGENTS.md" \
      ov write "$ROOT/AGENTS.md" --from-file "./AGENTS.md" --wait || true
  fi

  if [ "$FAILED" -ne 0 ]; then
    note "=== FAILED: $FAILED operation(s) failed; the OpenViking index may be partial ==="
    exit 1
  fi
  note "=== DONE: refreshed code trees only; canonical docs untouched at $CANONICAL_DOCS_URI ==="
}

export_canonical_docs() {
  require_ignored
  export_docs "$EXPORT_PATH"
  if [ "$FAILED" -ne 0 ]; then
    note "=== FAILED: export did not complete ==="
    exit 1
  fi
  note "=== DONE: exported canonical docs (read-only) to ${EXPORT_PATH:-$DEFAULT_EXPORT_PATH} ==="
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --export-docs)
        EXPORT_DOCS=1
        if [ $# -gt 1 ] && [ "${2#-}" = "$2" ]; then
          EXPORT_PATH="$2"
          shift
        fi
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        printf 'unknown argument: %s\n' "$1" >&2
        exit 2
        ;;
    esac
    shift
  done

  cd "$REPO_ROOT"

  if ! command -v ov >/dev/null 2>&1; then
    warn "the 'ov' CLI is not on PATH; install OpenViking CLI before refreshing the index."
    exit 1
  fi

  if [ "$EXPORT_DOCS" -eq 1 ]; then
    export_canonical_docs
  else
    refresh_index
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
