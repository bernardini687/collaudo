#!/bin/bash
# Base guard (PreToolUse, Bash): refuses what would escape the runner's commits, however it is spelled.
input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
cmd=${cmd//$'\\\n'/}

deny() {
  jq -nc --arg r "$1" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  exit 0
}

# Drop quoting and escapes (g"i"t, git\ commit), spell $IFS as a space, mark substitutions with $, and split into simple commands.
flat=$(printf '%s' "$cmd" | sed -E 's/\$\{?IFS\}?/ /g; s/`/$(/g' | tr -d "\"'\\\\" | tr ';&|(){}' '\n' | tr -s '\t ' ' ')

git_opts='(-[Cc] +[^ ]+|--(git-dir|work-tree|namespace|exec-path|config-env|super-prefix) +[^ ]+|-[^ ]+)'
git_re="(^|[^[:alnum:]_.-])git( +$git_opts)* +([[:alnum:]-]*\\\$[^ ]*|[[:alnum:]-]+)( .*)?\$"
gh_re='(^|[^[:alnum:]_.-])gh( |$)'
xargs_git_re='(^|[^[:alnum:]_.-])xargs( .*)? ([^ ]*/)?git( |$)'
paths_re=' -- +[^ ]'
alias_re='(^|[^[:alnum:]_.-])git .*alias\.'

while IFS= read -r line; do
  line=" ${line} "
  if [[ $line =~ $gh_re ]]; then
    deny "There is no GitHub access here. The work order is a local file."
  fi
  if [[ $line =~ $xargs_git_re ]]; then
    deny "git run through xargs can't be checked here. Run the git command directly."
  fi
  if [[ $line =~ $alias_re ]]; then
    deny "Git aliases can't be checked here. Run the git command by its own name."
  fi
  if [[ $line =~ $git_re ]]; then
    sub=${BASH_REMATCH[$((${#BASH_REMATCH[@]} - 2))]}
    rest=${BASH_REMATCH[$((${#BASH_REMATCH[@]} - 1))]}
    case $sub in
      *\$*)
        deny "git with a computed subcommand can't be checked here. Spell the subcommand out."
        ;;
      commit | commit-tree | push)
        deny "Commits and pushes are made by the Collaudo runner after this session. Leave your changes in the working tree."
        ;;
      rebase | merge | cherry-pick | revert | switch | pull | am | bisect | update-ref | symbolic-ref)
        deny "git $sub moves HEAD, and only the Collaudo runner does that. Leave your changes in the working tree."
        ;;
      reset)
        if [[ -n ${rest// /} && ! $rest =~ ^\ *(-q\ +)?--( |$) ]]; then
          deny "git reset moves HEAD or discards work. Only 'git reset' and 'git reset -- <file>' are allowed."
        fi
        ;;
      checkout)
        if [[ ! $rest =~ $paths_re ]]; then
          deny "Checking out a branch moves HEAD. Only 'git checkout -- <file>' is allowed."
        fi
        ;;
    esac
  fi
done <<<"$flat"
exit 0
