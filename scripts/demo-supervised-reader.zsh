#!/bin/zsh
# Interactive by default. --test-owner is ONLY for the scripted WebKit journey.
# Always replace the live Bridge transport and use a disposable wt demo.
set -e
cd "${0:A:h:h}"
source scripts/wt.sh
case "${1:-}" in
  '') make reader; export GOFLAGS=-tags=sourcefixture ;;
  --test-owner) [[ -x bin/ori-reader-test ]] || { echo 'Run make reader-test first.' >&2; exit 1; }
    export GOFLAGS=-tags=sourcefixture,browserfixture ;;
  *) echo 'Usage: zsh scripts/demo-supervised-reader.zsh [--test-owner]' >&2; exit 2 ;;
esac
export ORI_DEMO_NO_CODEX=1 LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1 LM_STUDIO_MODEL=ori-discovery-test
wt demo 8981
