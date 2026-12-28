#!/usr/bin/env bash
# 出す先と版を決めて、GITHUB_OUTPUT の形で出す。main でもリリースのタグでもなければ断る
set -euo pipefail

case "$GITHUB_REF" in
  refs/heads/main)
    environment=development
    host=amizu-dev.kounoco.net
    version=${GITHUB_SHA::12}
    ;;
  refs/tags/*)
    version=${GITHUB_REF#refs/tags/}
    number='(0|[1-9][0-9]*)'
    if ! [[ "$version" =~ ^v$number\.$number\.$number$ ]]; then
      echo '::error::タグは vX.Y.Z の形にしてください' >&2
      exit 1
    fi
    if ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main; then
      echo '::error::タグのコミットが main に入っていません' >&2
      exit 1
    fi
    environment=production
    host=amizu.kounoco.net
    ;;
  *)
    echo '::error::main かタグからだけ出せます' >&2
    exit 1
    ;;
esac

printf '%s\n' "environment=$environment" "host=$host" "version=$version"
