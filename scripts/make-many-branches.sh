#!/usr/bin/env bash
# Make a repository with many refs, to measure the left panel (and `git for-each-ref`) with them.
# Usage: scripts/make-many-branches.sh <new folder> [branches] [tags] [remote branches]
#   defaults: 5000 local branches in nested folders, 2000 tags, 50 remote branches on "origin" (tracked by as many
#   local branches). Nothing is pushed or fetched: "origin" points at a path that does not exist.
set -euo pipefail

dir="${1:?usage: $0 <new folder> [branches] [tags] [remote branches]}"
branches="${2:-5000}"
tags="${3:-2000}"
remotes="${4:-50}"
commits=300

[[ -e "$dir" ]] && { echo "error: $dir already exists" >&2; exit 1; }
git init -q -b main "$dir"
cd "$dir"
git config user.name "Karen fixture"
git config user.email "fixture@example.invalid"

# a line of commits, made without touching the working tree
tree="$(git mktree </dev/null)"
parent=""
shas=()
for ((i = 1; i <= commits; i++)); do
  if [[ -n "$parent" ]]; then
    parent="$(GIT_AUTHOR_DATE="@$((1700000000 + i * 3600)) +0000" GIT_COMMITTER_DATE="@$((1700000000 + i * 3600)) +0000" git commit-tree "$tree" -p "$parent" -m "Commit $i")"
  else
    parent="$(GIT_AUTHOR_DATE="@1700000000 +0000" GIT_COMMITTER_DATE="@1700000000 +0000" git commit-tree "$tree" -m "Commit $i")"
  fi
  shas+=("$parent")
done
git update-ref refs/heads/main "$parent"
git reset -q --hard main

git remote add origin "/nonexistent/$(basename "$dir").git"

# branches in folders two and three levels deep (team/area/topic-n), each at some commit of the line
areas=(api ui db auth build docs infra perf i18n search)
teams=(alpha beta gamma delta epsilon feature fix chore release spike)
{
  for ((i = 0; i < branches; i++)); do
    team="${teams[$((i % ${#teams[@]}))]}"
    area="${areas[$(((i / ${#teams[@]}) % ${#areas[@]}))]}"
    if ((i % 3 == 0)); then name="$team/$area/topic-$i"; else name="$team/topic-$i"; fi
    echo "create refs/heads/$name ${shas[$((i % commits))]}"
  done
  for ((i = 0; i < tags; i++)); do
    echo "create refs/tags/v$((i / 100)).$((i % 100)).0 ${shas[$((i % commits))]}"
  done
  for ((i = 0; i < remotes; i++)); do
    echo "create refs/remotes/origin/shared/topic-$i ${shas[$(((i * 7) % commits))]}"
  done
} | git update-ref --stdin

# local branches tracking the remote ones, some ahead or behind, so `%(upstream:track)` has work to do
for ((i = 0; i < remotes; i++)); do
  git update-ref "refs/heads/shared/topic-$i" "${shas[$(((i * 7 + i % 5) % commits))]}"
  git config "branch.shared/topic-$i.remote" origin
  git config "branch.shared/topic-$i.merge" "refs/heads/shared/topic-$i"
done

echo "Made $dir: $branches + $remotes local branches, $tags tags, $remotes remote branches, $commits commits"
